// Правка карты во весь экран — пальцем и с клавиатуры.
// Касание — выбрать мысль, второе касание — править, Return — следующая мысль рядом.
// Удержание и протяжка переносит ветку со всем, что на ней. Один палец двигает карту, два — масштаб.
// Этот модуль не знает про Obsidian: всё внешнее приходит через EditorHost.

import { plainText } from "./inline";
import { MapDoc, MapNode } from "./model";
import { MapCanvas, Rect } from "./render";

export interface EditorHost {
	/** карта изменилась — записать в заметку */
	onChange(doc: MapDoc): void;
	/** «Готово» */
	onDone(): void;
	/** «Текстом»: закрыть и показать список в заметке */
	onShowText?(): void;
	/** касание ссылки в выбранной мысли */
	onOpenLink(href: string, internal: boolean): void;
	linkExists?(target: string): boolean;
}

export interface EditorOptions {
	/** новая карта: сразу печатать центр */
	editRoot?: boolean;
	/** выделить текст центра при открытии, чтобы печать заменила его */
	selectRootText?: boolean;
}

type Gesture =
	| { kind: "none" }
	| { kind: "pending"; id: number; x0: number; y0: number; tx0: number; ty0: number; node: MapNode | null; target: Element | null; t0: number }
	| { kind: "pan"; id: number; x0: number; y0: number; tx0: number; ty0: number }
	| { kind: "pinch"; d0: number; s0: number; mx0: number; my0: number; tx0: number; ty0: number }
	| { kind: "drag"; id: number; node: MapNode; offX: number; offY: number };

interface Drop {
	parent: MapNode;
	index: number;
	ref: MapNode;
	where: "child" | "before" | "after";
}

const LONG_PRESS_MS = 420;
const MOVE_SLOP = 8;
const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;
const HISTORY_LIMIT = 100;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
	const e = doc.createElement(tag);
	if (cls) e.className = cls;
	if (text !== undefined) e.textContent = text;
	return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function undoIcon(doc: Document): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", "20");
	svg.setAttribute("height", "20");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-svg-icon");
	for (const d of ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"]) {
		const p = doc.createElementNS(SVG_NS, "path");
		p.setAttribute("d", d);
		svg.appendChild(p);
	}
	return svg;
}

export class MapEditor {
	readonly el: HTMLElement;
	private readonly viewport: HTMLElement;
	private readonly canvas: MapCanvas;
	private readonly input: HTMLTextAreaElement;
	private readonly titleEl: HTMLElement;
	private readonly hintEl: HTMLElement;
	private readonly dropLine: HTMLElement;
	private readonly buttons: Record<string, HTMLButtonElement> = {};
	private doc: MapDoc;
	private selected: MapNode | null = null;
	private editing: MapNode | null = null;
	private editIsNew = false;
	private editSnapshot: MapDoc | null = null;
	private history: MapDoc[] = [];
	private tx = 0;
	private ty = 0;
	private scale = 1;
	private gesture: Gesture = { kind: "none" };
	private pointers = new Map<number, { x: number; y: number; type: string }>();
	private longTimer: number | null = null;
	private lastTap = { t: 0, x: 0, y: 0 };
	private ghost: HTMLElement | null = null;
	private drop: Drop | null = null;
	private autoPan: { dx: number; dy: number } | null = null;
	private autoPanRaf: number | null = null;
	private committing = false;
	private destroyed = false;
	private cleanups: (() => void)[] = [];
	/** сколько раз карта менялась — модалке, чтобы понять, трогали ли новую карту */
	changes = 0;

	constructor(
		parent: HTMLElement,
		doc: MapDoc,
		private readonly host: EditorHost,
		private readonly opts: EditorOptions = {},
	) {
		this.doc = doc;
		const d = parent.ownerDocument;
		this.el = el(d, "div", "mappa-editor");

		const top = el(d, "div", "mappa-bar mappa-top");
		this.buttons.done = this.button(top, "Готово", "mappa-btn mod-cta", () => this.done());
		this.titleEl = el(d, "div", "mappa-title");
		top.appendChild(this.titleEl);
		this.buttons.undo = this.button(top, "", "mappa-btn mappa-icon-btn", () => this.undo(), "Отменить");
		this.buttons.undo.appendChild(undoIcon(d));
		if (host.onShowText) this.buttons.text = this.button(top, "Текстом", "mappa-btn", () => this.showText(), "Показать списком в заметке");
		this.el.appendChild(top);

		this.viewport = el(d, "div", "mappa-viewport");
		this.viewport.tabIndex = -1;
		this.el.appendChild(this.viewport);
		this.canvas = new MapCanvas(this.viewport, { interactive: true, linkExists: host.linkExists });

		this.input = el(d, "textarea", "mappa-input");
		this.input.rows = 1;
		this.input.setAttribute("enterkeyhint", "next");
		this.input.setAttribute("autocapitalize", "sentences");
		this.input.setAttribute("aria-label", "Текст мысли");
		this.input.spellcheck = true;
		this.input.style.display = "none";
		this.canvas.stage.appendChild(this.input);

		this.dropLine = el(d, "div", "mappa-drop-line");
		this.dropLine.style.display = "none";
		this.canvas.stage.appendChild(this.dropLine);

		this.hintEl = el(d, "div", "mappa-hint");
		this.viewport.appendChild(this.hintEl);

		const bottom = el(d, "div", "mappa-bar mappa-bottom");
		this.buttons.child = this.button(bottom, "+ Ветка", "mappa-btn", () => this.addChild(), "Новая ветка от выбранной мысли");
		this.buttons.sibling = this.button(bottom, "+ Рядом", "mappa-btn", () => this.addSibling(), "Новая мысль рядом с выбранной");
		this.buttons.edit = this.button(bottom, "Изменить", "mappa-btn", () => this.editSelected());
		this.buttons.remove = this.button(bottom, "Удалить", "mappa-btn mod-warning", () => this.removeSelected());
		this.el.appendChild(bottom);

		parent.appendChild(this.el);
		this.bindViewport();
		this.bindInput();
	}

	/** первый показ: вызывать, когда редактор уже на экране */
	start() {
		this.canvas.setDoc(this.doc);
		this.fitInitial();
		this.select(this.doc.root);
		this.updateChrome();
		if (this.opts.editRoot && !this.doc.virtual) this.startEdit(this.doc.root, { selectAll: !!this.opts.selectRootText });
		else this.viewport.focus({ preventScroll: true });
		this.canvas.afterFonts(() => !this.destroyed && this.relayoutKeeping(this.selected));
	}

	get map(): MapDoc {
		return this.doc;
	}

	get isEditing(): boolean {
		return this.editing !== null;
	}

	/** карта без недописанной новой мысли — то, что можно записывать в заметку */
	committedDoc(): MapDoc {
		if (this.editing && this.editIsNew && this.editSnapshot) return this.editSnapshot;
		return this.doc;
	}

	destroy() {
		this.destroyed = true;
		this.clearLongPress();
		if (this.autoPanRaf !== null) cancelAnimationFrame(this.autoPanRaf);
		for (const c of this.cleanups) c();
		this.el.remove();
	}

	/** закончить правку текста (перед закрытием) */
	flush() {
		if (this.editing) this.commitEdit();
	}

	/** размер области изменился (клавиатура, поворот) */
	onResize() {
		this.applyTransform();
		if (this.editing) this.ensureVisible(this.editing);
	}

	// ── кнопки ──

	private button(bar: HTMLElement, label: string, cls: string, action: () => void, title?: string): HTMLButtonElement {
		const b = el(bar.ownerDocument, "button", cls, label);
		b.type = "button";
		if (title) {
			b.setAttribute("aria-label", title);
			b.title = title;
		}
		let pressed: number | null = null;
		let fired = 0;
		// кнопки не забирают фокус у поля: клавиатура на iPhone и iPad остаётся открытой
		b.addEventListener("pointerdown", (e) => {
			e.preventDefault();
			if (b.disabled) return;
			pressed = e.pointerId;
			b.classList.add("is-pressed");
		});
		b.addEventListener("mousedown", (e) => e.preventDefault());
		b.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
		const release = () => {
			pressed = null;
			b.classList.remove("is-pressed");
		};
		b.addEventListener("pointerup", (e) => {
			if (pressed !== e.pointerId) return release();
			release();
			const r = b.getBoundingClientRect();
			if (e.clientX < r.left - 10 || e.clientX > r.right + 10 || e.clientY < r.top - 10 || e.clientY > r.bottom + 10) return;
			if (b.disabled) return;
			fired = Date.now();
			action();
		});
		b.addEventListener("pointercancel", release);
		b.addEventListener("pointerleave", release);
		b.addEventListener("click", () => {
			if (Date.now() - fired > 700 && !b.disabled) action();
		});
		bar.appendChild(b);
		return b;
	}

	private updateChrome() {
		const sel = this.selected;
		this.titleEl.textContent = plainText(this.doc.rootLabel()) || "Карта";
		this.buttons.undo.disabled = this.history.length === 0;
		this.buttons.edit.disabled = !sel || (sel.isRoot && this.doc.virtual);
		this.buttons.remove.disabled = !sel || sel.isRoot;
		let hint = "";
		if (this.editing) hint = "";
		else if (!sel) hint = "Коснись мысли, чтобы выбрать. Второе касание — правка";
		else if (sel.isRoot) hint = "«+ Ветка» — новая мысль от центра. Второе касание — правка";
		else hint = "Удержи и тяни — ветка переедет со всем, что на ней";
		this.hintEl.textContent = hint;
	}

	// ── выбор и правка ──

	private select(node: MapNode | null) {
		this.selected = node;
		this.canvas.setSelected(node ? node.id : null);
		this.updateChrome();
	}

	private startEdit(node: MapNode, o: { selectAll?: boolean; isNew?: boolean; snapshot?: MapDoc } = {}) {
		if (node.isRoot && this.doc.virtual) return;
		if (this.editing && this.editing !== node) this.commitEdit();
		this.editing = node;
		this.editIsNew = !!o.isNew;
		this.editSnapshot = o.snapshot ?? this.doc.clone();
		this.select(node);
		const nodeEl = this.canvas.elementOf(node.id);
		nodeEl?.classList.add("is-editing");
		this.input.value = node.text;
		this.input.placeholder = node.isRoot ? "Тема карты" : "Мысль";
		this.input.className = "mappa-input " + (node.depth === 0 ? "is-root" : node.depth === 1 ? "is-l1" : "is-deep");
		this.input.style.display = "block";
		this.syncEditText();
		this.focusInput();
		const len = this.input.value.length;
		if (o.selectAll) this.input.setSelectionRange(0, len);
		else this.input.setSelectionRange(len, len);
		this.ensureVisible(node);
		this.updateChrome();
	}

	/** фокус в поле: сразу и ещё раз на touchend — так iOS точно покажет клавиатуру */
	private focusInput() {
		this.input.focus({ preventScroll: true });
		const d = this.el.ownerDocument;
		const again = () => {
			d.removeEventListener("touchend", again, true);
			if (this.editing && d.activeElement !== this.input) this.input.focus({ preventScroll: true });
		};
		d.addEventListener("touchend", again, true);
		window.setTimeout(() => d.removeEventListener("touchend", again, true), 800);
	}

	/** текст поля → скрытый текст узла, чтобы узел был нужной ширины; поле ложится поверх */
	private syncEditText() {
		const node = this.editing;
		if (!node) return;
		const nodeEl = this.canvas.elementOf(node.id);
		const textEl = nodeEl?.querySelector(".mappa-text") as HTMLElement | null;
		if (!nodeEl || !textEl) return;
		textEl.textContent = this.input.value || this.input.placeholder;
		textEl.classList.remove("is-empty");
		this.keep(node, () => this.canvas.relayout());
	}

	private placeInput() {
		const node = this.editing;
		if (!node) return;
		const r = this.canvas.rectOf(node.id);
		const nodeEl = this.canvas.elementOf(node.id);
		const textEl = nodeEl?.querySelector(".mappa-text") as HTMLElement | null;
		if (!r || !textEl) return;
		const x = r.x + textEl.offsetLeft;
		const y = r.y + textEl.offsetTop;
		const s = this.input.style;
		s.left = `${x}px`;
		s.top = `${y}px`;
		s.width = `${Math.max(textEl.offsetWidth + 6, 40)}px`;
		s.height = `${textEl.offsetHeight}px`;
	}

	private commitEdit(): void {
		const node = this.editing;
		if (!node || this.committing) return;
		this.committing = true;
		try {
			const value = this.input.value.replace(/\s*\n\s*/g, " ").replace(/\s+$/, "");
			this.editing = null;
			this.input.style.display = "none";
			this.canvas.elementOf(node.id)?.classList.remove("is-editing");
			const snapshot = this.editSnapshot;
			this.editSnapshot = null;
			if (value.trim() === "" && this.editIsNew && node.parent && node.children.length === 0) {
				// пустая новая мысль исчезает, как пустой пункт в списке
				const parent = node.parent;
				const prev = parent.children[node.index - 1] ?? null;
				this.doc.remove(node);
				this.relayoutKeeping(prev ?? parent, true);
				this.select(prev ?? parent);
				this.ensureVisible(prev ?? parent);
				return;
			}
			if (value.trim() === "" && node.isRoot) {
				this.canvas.refreshNode(node);
				this.relayoutKeeping(node);
				if (this.editIsNew && snapshot) this.pushHistory(snapshot);
				return;
			}
			if (value !== node.text || this.editIsNew) {
				if (snapshot) this.pushHistory(snapshot);
				node.text = value;
				this.canvas.refreshNode(node);
				this.relayoutKeeping(node);
				this.changed();
			} else {
				this.canvas.refreshNode(node);
				this.relayoutKeeping(node);
			}
		} finally {
			this.committing = false;
			this.editIsNew = false;
			this.updateChrome();
		}
	}

	private stopEditing() {
		this.commitEdit();
		if (this.el.ownerDocument.activeElement === this.input) this.input.blur();
		this.viewport.focus({ preventScroll: true });
	}

	private editSelected() {
		if (this.selected) this.startEdit(this.selected);
	}

	/** пустая новая мысль, которую ещё не начали печатать */
	private editingBlankNew(): MapNode | null {
		const cur = this.editing;
		return cur && this.editIsNew && this.input.value.trim() === "" ? cur : null;
	}

	private addChild() {
		const blank = this.editingBlankNew();
		if (blank) {
			// как Tab в списке: пустая новая мысль уходит на уровень глубже
			if (blank.parent && this.doc.indent(blank)) {
				this.rebuildKeeping(blank.parent);
				this.startEdit(blank, { isNew: true, snapshot: this.editSnapshot ?? undefined });
			}
			return;
		}
		this.commitEdit();
		const parent = this.selected ?? this.doc.root;
		const snapshot = this.doc.clone();
		const n = this.doc.addChild(parent);
		this.rebuildKeeping(parent);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private addSibling() {
		if (this.editingBlankNew()) return;
		this.commitEdit();
		const ref = this.selected ?? this.doc.root;
		const snapshot = this.doc.clone();
		const n = this.doc.addSiblingAfter(ref);
		this.rebuildKeeping(ref.parent ?? ref);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private removeSelected() {
		const node = this.selected;
		if (!node || !node.parent) return;
		if (this.editing) {
			this.commitEdit();
			if (!node.parent) return;
		}
		const parent = node.parent;
		const i = node.index;
		this.pushHistory(this.doc.clone());
		this.doc.remove(node);
		const next = parent.children[i - 1] ?? parent.children[i] ?? parent;
		this.rebuildKeeping(next);
		this.select(next);
		this.changed();
		if (this.el.ownerDocument.activeElement === this.input) this.input.blur();
	}

	private toggleFold(node: MapNode) {
		if (!node.children.length) return;
		this.commitEdit();
		node.collapsed = !node.collapsed;
		if (node.collapsed && this.selected && node.isAncestorOf(this.selected)) this.select(node);
		this.rebuildKeeping(node);
	}

	private pushHistory(snapshot: MapDoc) {
		this.history.push(snapshot);
		if (this.history.length > HISTORY_LIMIT) this.history.shift();
	}

	private undo() {
		const node = this.editing;
		if (node) {
			const wasNew = this.editIsNew;
			const snap = this.editSnapshot;
			const typed = this.input.value !== node.text;
			this.editing = null;
			this.editIsNew = false;
			this.editSnapshot = null;
			this.input.style.display = "none";
			if (this.el.ownerDocument.activeElement === this.input) this.input.blur();
			if (wasNew && snap) return this.restore(snap, false);
			this.canvas.elementOf(node.id)?.classList.remove("is-editing");
			this.canvas.refreshNode(node);
			this.relayoutKeeping(node);
			// сначала отменяется то, что напечатано сейчас
			if (typed) return this.updateChrome();
		}
		const prev = this.history.pop();
		if (!prev) return this.updateChrome();
		this.restore(prev, true);
	}

	private restore(snapshot: MapDoc, wasWritten: boolean) {
		const selId = this.selected?.id ?? null;
		const anchorId = this.selected?.parent?.id ?? this.doc.root.id;
		const before = this.screenRect(this.doc.find(anchorId) ?? this.doc.root);
		this.doc = snapshot;
		this.canvas.setDoc(this.doc);
		const anchor = this.doc.find(anchorId);
		const after = anchor ? this.screenRect(anchor) : null;
		if (before && after) {
			this.tx += before.x - after.x;
			this.ty += before.y - after.y;
		}
		const sel = (selId !== null && this.doc.find(selId)) || anchor || this.doc.root;
		this.applyTransform();
		this.select(sel);
		this.ensureVisible(sel);
		if (wasWritten) this.changed();
		else this.updateChrome();
	}

	private changed() {
		this.changes++;
		this.updateChrome();
		this.host.onChange(this.committedDoc());
	}

	private done() {
		this.flush();
		this.host.onDone();
	}

	private showText() {
		this.flush();
		this.host.onShowText?.();
	}

	// ── раскладка с привязкой: узел остаётся на месте экрана ──

	private screenRect(node: MapNode): Rect | null {
		const r = this.canvas.rectOf(node.id);
		if (!r) return null;
		return { x: this.tx + r.x * this.scale, y: this.ty + r.y * this.scale, w: r.w * this.scale, h: r.h * this.scale };
	}

	private keep(anchor: MapNode | null, fn: () => void) {
		const before = anchor ? this.screenRect(anchor) : null;
		fn();
		if (anchor && before) {
			const after = this.screenRect(anchor);
			if (after) {
				this.tx += before.x - after.x;
				this.ty += before.y - after.y;
			}
		}
		this.applyTransform();
		if (this.editing) this.placeInput();
	}

	private rebuildKeeping(anchor: MapNode | null) {
		this.keep(anchor, () => this.canvas.rebuild());
		this.canvas.setSelected(this.selected?.id ?? null);
	}

	private relayoutKeeping(anchor: MapNode | null, rebuild = false) {
		this.keep(anchor, () => (rebuild ? this.canvas.rebuild() : this.canvas.relayout()));
	}

	// ── вид ──

	private applyTransform() {
		this.canvas.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
	}

	private fitInitial() {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const w = this.canvas.width;
		const h = this.canvas.height;
		if (!vw || !vh || !w || !h) return;
		const pad = 16;
		const fit = Math.min((vw - pad * 2) / w, (vh - pad * 2) / h);
		this.scale = Math.max(0.5, Math.min(1, fit));
		if (w * this.scale <= vw) this.tx = (vw - w * this.scale) / 2;
		else this.tx = pad;
		if (h * this.scale <= vh) this.ty = (vh - h * this.scale) / 2;
		else {
			const root = this.canvas.rectOf(this.doc.root.id)!;
			this.ty = vh / 2 - (root.y + root.h / 2) * this.scale;
		}
		this.applyTransform();
	}

	fit() {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const w = this.canvas.width;
		const h = this.canvas.height;
		if (!vw || !vh || !w || !h) return;
		const pad = 16;
		this.scale = Math.max(MIN_SCALE, Math.min(1, (vw - pad * 2) / w, (vh - pad * 2) / h));
		this.tx = (vw - w * this.scale) / 2;
		this.ty = (vh - h * this.scale) / 2;
		this.applyTransform();
	}

	/** сдвинуть карту, чтобы узел был виден (с учётом клавиатуры) */
	private ensureVisible(node: MapNode) {
		const r = this.screenRect(node);
		if (!r) return;
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const m = 24;
		let dx = 0;
		let dy = 0;
		if (r.x + r.w > vw - m) dx = vw - m - (r.x + r.w);
		if (r.x + dx < m) dx = m - r.x;
		if (r.y + r.h > vh - m) dy = vh - m - (r.y + r.h);
		if (r.y + dy < m) dy = m - r.y;
		if (dx || dy) {
			this.tx += dx;
			this.ty += dy;
			this.applyTransform();
		}
	}

	private toStage(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.viewport.getBoundingClientRect();
		return { x: (clientX - r.left - this.tx) / this.scale, y: (clientY - r.top - this.ty) / this.scale };
	}

	private local(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.viewport.getBoundingClientRect();
		return { x: clientX - r.left, y: clientY - r.top };
	}

	private zoomAt(localX: number, localY: number, nextScale: number) {
		const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
		const sx = (localX - this.tx) / this.scale;
		const sy = (localY - this.ty) / this.scale;
		this.scale = s;
		this.tx = localX - sx * s;
		this.ty = localY - sy * s;
		this.applyTransform();
	}

	// ── касания ──

	private bindViewport() {
		const v = this.viewport;
		const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
			target.addEventListener(type, fn as EventListener, o);
			this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, o));
		};
		on(v, "pointerdown", (e) => this.onDown(e));
		on(v, "pointermove", (e) => this.onMove(e));
		on(v, "pointerup", (e) => this.onUp(e));
		on(v, "pointercancel", (e) => this.onCancel(e));
		on(
			v,
			"touchstart",
			(e) => {
				e.stopPropagation();
				if (e.target !== this.input) e.preventDefault();
			},
			{ passive: false },
		);
		// жесты Obsidian (свайп боковой панели) не должны ловить движения по карте
		on(v, "touchmove", (e) => e.stopPropagation(), { passive: true });
		on(v, "touchend", (e) => e.stopPropagation());
		on(
			v,
			"wheel",
			(e) => {
				e.preventDefault();
				const p = this.local(e.clientX, e.clientY);
				if (e.ctrlKey || e.metaKey) this.zoomAt(p.x, p.y, this.scale * Math.exp(-e.deltaY * 0.01));
				else {
					this.tx -= e.deltaX;
					this.ty -= e.deltaY;
					this.applyTransform();
				}
			},
			{ passive: false },
		);
		on(v, "keydown", (e) => this.onViewportKey(e));
		on(v, "contextmenu", (e) => e.preventDefault());
	}

	private onDown(e: PointerEvent) {
		if (e.target === this.input) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.preventDefault();
		try {
			this.viewport.setPointerCapture(e.pointerId);
		} catch {
			/* в старых WebView захвата может не быть */
		}
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		if (this.pointers.size === 2 && this.gesture.kind !== "drag") {
			this.clearLongPress();
			const [a, b] = [...this.pointers.values()];
			const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
			this.gesture = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.scale, mx0: mid.x, my0: mid.y, tx0: this.tx, ty0: this.ty };
			return;
		}
		if (this.pointers.size > 1) return;
		const p = this.toStage(e.clientX, e.clientY);
		const hitEl = (e.target as Element).closest?.(".mappa-node") as HTMLElement | null;
		const hitId = hitEl?.dataset.id ? Number(hitEl.dataset.id) : NaN;
		const node = (isFinite(hitId) ? this.doc.find(hitId) : null) ?? this.canvas.nodeAt(p.x, p.y, e.pointerType === "mouse" ? 2 : 8);
		this.gesture = { kind: "pending", id: e.pointerId, x0: e.clientX, y0: e.clientY, tx0: this.tx, ty0: this.ty, node, target: e.target as Element, t0: Date.now() };
		if (node && !node.isRoot && !(e.target as Element).closest?.(".mappa-fold")) {
			this.longTimer = window.setTimeout(() => {
				this.longTimer = null;
				const g = this.gesture;
				if (g.kind === "pending" && g.node === node) this.startDrag(node, g.x0, g.y0, g.id);
			}, LONG_PRESS_MS);
		}
	}

	private onMove(e: PointerEvent) {
		const pt = this.pointers.get(e.pointerId);
		if (!pt) return;
		pt.x = e.clientX;
		pt.y = e.clientY;
		const g = this.gesture;
		if (g.kind === "pinch" && this.pointers.size >= 2) {
			const [a, b] = [...this.pointers.values()];
			const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
			const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, (g.s0 * d) / g.d0));
			const sx = (g.mx0 - g.tx0) / g.s0;
			const sy = (g.my0 - g.ty0) / g.s0;
			this.scale = s;
			this.tx = mid.x - sx * s;
			this.ty = mid.y - sy * s;
			this.applyTransform();
			return;
		}
		if (g.kind === "drag" && e.pointerId === g.id) {
			this.moveDrag(e.clientX, e.clientY);
			return;
		}
		if ((g.kind === "pending" || g.kind === "pan") && e.pointerId === g.id) {
			const dx = e.clientX - g.x0;
			const dy = e.clientY - g.y0;
			if (g.kind === "pending") {
				const slop = e.pointerType === "mouse" ? 3 : MOVE_SLOP;
				if (Math.hypot(dx, dy) < slop) return;
				this.clearLongPress();
				this.gesture = { kind: "pan", id: g.id, x0: g.x0, y0: g.y0, tx0: g.tx0, ty0: g.ty0 };
			}
			this.tx = g.tx0 + dx;
			this.ty = g.ty0 + dy;
			this.applyTransform();
		}
	}

	private onUp(e: PointerEvent) {
		const g = this.gesture;
		this.pointers.delete(e.pointerId);
		try {
			this.viewport.releasePointerCapture(e.pointerId);
		} catch {
			/* нечего отпускать */
		}
		if (g.kind === "pinch") {
			if (this.pointers.size === 1) {
				const [id, p] = [...this.pointers.entries()][0];
				this.gesture = { kind: "pan", id, x0: p.x, y0: p.y, tx0: this.tx, ty0: this.ty };
			} else if (this.pointers.size === 0) this.gesture = { kind: "none" };
			return;
		}
		if (g.kind === "drag" && e.pointerId === g.id) {
			this.finishDrag();
			this.gesture = { kind: "none" };
			return;
		}
		if (g.kind === "pending" && e.pointerId === g.id) {
			this.clearLongPress();
			this.gesture = { kind: "none" };
			this.tap(e, g.node, g.target);
			return;
		}
		if (this.pointers.size === 0) this.gesture = { kind: "none" };
	}

	private onCancel(e: PointerEvent) {
		this.pointers.delete(e.pointerId);
		this.clearLongPress();
		if (this.gesture.kind === "drag") this.cancelDrag();
		if (this.pointers.size === 0) this.gesture = { kind: "none" };
	}

	private clearLongPress() {
		if (this.longTimer !== null) {
			window.clearTimeout(this.longTimer);
			this.longTimer = null;
		}
	}

	private tap(e: PointerEvent, node: MapNode | null, target: Element | null) {
		const now = Date.now();
		const fold = target?.closest?.(".mappa-fold");
		if (fold && node) {
			this.toggleFold(node);
			return;
		}
		if (!node) {
			const dbl = now - this.lastTap.t < 320 && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 24;
			this.lastTap = { t: now, x: e.clientX, y: e.clientY };
			if (this.editing) this.stopEditing();
			else this.select(null);
			if (dbl) this.fit();
			return;
		}
		this.lastTap = { t: 0, x: 0, y: 0 };
		if (this.editing) {
			if (this.editing === node) return;
			// печатаем дальше уже в другой мысли — клавиатура не прячется
			this.commitEdit();
			if (node.isRoot && this.doc.virtual) {
				this.stopEditing();
				this.select(node);
			} else this.startEdit(node);
			return;
		}
		if (this.selected === node) {
			const link = target?.closest?.("a") as HTMLAnchorElement | null;
			if (link) {
				const internal = link.classList.contains("internal-link");
				const href = internal ? link.dataset.href ?? link.getAttribute("href") ?? "" : link.getAttribute("href") ?? "";
				if (href) this.host.onOpenLink(href, internal);
				return;
			}
			this.startEdit(node);
			return;
		}
		this.select(node);
	}

	// ── перенос ветки ──

	private startDrag(node: MapNode, clientX: number, clientY: number, pointerId: number) {
		if (this.editing) this.stopEditing();
		this.select(node);
		const nodeEl = this.canvas.elementOf(node.id);
		const r = this.screenRect(node);
		if (!nodeEl || !r) return;
		const p = this.local(clientX, clientY);
		const ghost = nodeEl.cloneNode(true) as HTMLElement;
		ghost.classList.add("mappa-ghost");
		ghost.classList.remove("is-selected");
		ghost.style.left = "0px";
		ghost.style.top = "0px";
		ghost.style.transformOrigin = "0 0";
		this.viewport.appendChild(ghost);
		this.ghost = ghost;
		nodeEl.classList.add("is-dragging");
		this.gesture = { kind: "drag", id: pointerId, node, offX: p.x - r.x, offY: p.y - r.y };
		this.moveDrag(clientX, clientY);
		this.hintEl.textContent = "Отпусти на мысли — станет её веткой; у верхнего или нижнего края — встанет рядом";
	}

	private moveDrag(clientX: number, clientY: number) {
		const g = this.gesture;
		if (g.kind !== "drag" || !this.ghost) return;
		const p = this.local(clientX, clientY);
		this.ghost.style.transform = `translate(${p.x - g.offX}px, ${p.y - g.offY}px) scale(${this.scale})`;
		this.setDrop(this.computeDrop(g.node, clientX, clientY));
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const edge = 36;
		const dx = p.x < edge ? 8 : p.x > vw - edge ? -8 : 0;
		const dy = p.y < edge ? 8 : p.y > vh - edge ? -8 : 0;
		this.autoPan = dx || dy ? { dx, dy } : null;
		if (this.autoPan && this.autoPanRaf === null) {
			const step = () => {
				this.autoPanRaf = null;
				const a = this.autoPan;
				const gg = this.gesture;
				if (!a || gg.kind !== "drag") return;
				this.tx += a.dx;
				this.ty += a.dy;
				this.applyTransform();
				const pt = this.pointers.get(gg.id);
				if (pt) this.setDrop(this.computeDrop(gg.node, pt.x, pt.y));
				this.autoPanRaf = requestAnimationFrame(step);
			};
			this.autoPanRaf = requestAnimationFrame(step);
		}
	}

	private computeDrop(node: MapNode, clientX: number, clientY: number): Drop | null {
		const p = this.toStage(clientX, clientY);
		let best: { n: MapNode; r: Rect; dist: number } | null = null;
		for (const n of this.canvas.visibleNodes()) {
			if (n === node || node.isAncestorOf(n)) continue;
			const r = this.canvas.rectOf(n.id);
			if (!r) continue;
			const slop = 14 / this.scale;
			if (p.x < r.x - slop || p.x > r.x + r.w + slop * 3 || p.y < r.y - slop || p.y > r.y + r.h + slop) continue;
			const dist = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)) + Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
			if (!best || dist < best.dist) best = { n, r, dist };
		}
		if (!best) return null;
		const { n: ref, r } = best;
		if (!ref.parent || p.x > r.x + r.w) return { parent: ref, index: ref.children.length, ref, where: "child" };
		const rel = (p.y - r.y) / r.h;
		if (rel < 0.28) return { parent: ref.parent, index: ref.index, ref, where: "before" };
		if (rel > 0.78) return { parent: ref.parent, index: ref.index + 1, ref, where: "after" };
		return { parent: ref, index: ref.children.length, ref, where: "child" };
	}

	private setDrop(drop: Drop | null) {
		if (this.drop?.where === "child") this.canvas.elementOf(this.drop.ref.id)?.classList.remove("is-drop-target");
		this.drop = drop;
		this.dropLine.style.display = "none";
		if (!drop) return;
		if (drop.where === "child") {
			this.canvas.elementOf(drop.ref.id)?.classList.add("is-drop-target");
			return;
		}
		const r = this.canvas.rectOf(drop.ref.id);
		if (!r) return;
		const s = this.dropLine.style;
		s.display = "block";
		s.left = `${r.x}px`;
		s.width = `${r.w}px`;
		s.top = `${drop.where === "before" ? r.y - 3 : r.y + r.h + 2}px`;
	}

	private finishDrag() {
		const g = this.gesture;
		const drop = this.drop;
		this.cleanupDrag();
		if (g.kind !== "drag" || !drop) return;
		const node = g.node;
		if (!this.doc.canMove(node, drop.parent)) return;
		if (drop.parent === node.parent && (drop.index === node.index || drop.index === node.index + 1)) return;
		this.pushHistory(this.doc.clone());
		this.doc.move(node, drop.parent, drop.index);
		this.rebuildKeeping(drop.ref);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	private cancelDrag() {
		this.cleanupDrag();
		this.gesture = { kind: "none" };
	}

	private cleanupDrag() {
		this.setDrop(null);
		this.autoPan = null;
		this.ghost?.remove();
		this.ghost = null;
		for (const n of this.canvas.visibleNodes()) this.canvas.elementOf(n.id)?.classList.remove("is-dragging");
		this.updateChrome();
	}

	// ── клавиатура ──

	private bindInput() {
		const inp = this.input;
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
			inp.addEventListener(type, fn as EventListener);
			this.cleanups.push(() => inp.removeEventListener(type, fn as EventListener));
		};
		on("input", () => {
			if (inp.value.includes("\n")) {
				// клавиатура вставила перенос вместо нажатия Return
				inp.value = inp.value.replace(/\n/g, "");
				this.onEnter();
				return;
			}
			this.syncEditText();
		});
		on("beforeinput", (e) => {
			const ie = e as InputEvent;
			if (ie.inputType === "insertLineBreak" || ie.inputType === "insertParagraph") {
				e.preventDefault();
				this.onEnter();
			}
		});
		on("keydown", (e) => {
			const k = e as KeyboardEvent;
			if (k.isComposing) return;
			if (k.key === "Enter" && !k.shiftKey) {
				k.preventDefault();
				this.onEnter();
			} else if (k.key === "Tab") {
				k.preventDefault();
				const node = this.editing;
				if (!node) return;
				this.commitEdit();
				if (!node.parent) return this.startEdit(node);
				const snapshot = this.doc.clone();
				if (k.shiftKey ? this.doc.outdent(node) : this.doc.indent(node)) {
					this.pushHistory(snapshot);
					this.rebuildKeeping(node);
					this.changed();
				}
				this.startEdit(node);
			} else if (k.key === "Escape") {
				k.preventDefault();
				k.stopPropagation();
				this.stopEditing();
			} else if (k.key === "Backspace" && inp.value === "" && this.editing?.parent && this.editing.children.length === 0) {
				k.preventDefault();
				const node = this.editing;
				const prevVisible = this.previousVisible(node);
				const wasNew = this.editIsNew;
				const snap = this.editSnapshot;
				this.editing = null;
				this.input.style.display = "none";
				if (!wasNew) this.pushHistory(snap ?? this.doc.clone());
				this.doc.remove(node);
				this.rebuildKeeping(prevVisible);
				if (!wasNew) this.changed();
				this.startEdit(prevVisible);
			}
		});
		on("blur", () => {
			// клавиатуру спрятали или коснулись мимо — правка заканчивается
			window.setTimeout(() => {
				if (this.destroyed) return;
				if (this.editing && this.el.ownerDocument.activeElement !== this.input) this.commitEdit();
			}, 0);
		});
	}

	private previousVisible(node: MapNode): MapNode {
		const parent = node.parent!;
		const i = node.index;
		if (i === 0) return parent;
		let n = parent.children[i - 1];
		while (!n.collapsed && n.children.length) n = n.children[n.children.length - 1];
		return n;
	}

	private onEnter() {
		const node = this.editing;
		if (!node) return;
		if (this.input.value.trim() === "" && this.editIsNew) {
			// Return на пустой новой мысли — конец цепочки
			this.stopEditing();
			return;
		}
		this.commitEdit();
		const snapshot = this.doc.clone();
		const n = node.isRoot ? this.doc.addChild(node) : this.doc.addSiblingAfter(node);
		this.rebuildKeeping(node);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private onViewportKey(e: KeyboardEvent) {
		// клавиши из поля правки сюда только всплывают — их уже обработали
		if (this.editing || e.target === this.input) return;
		const sel = this.selected;
		const mod = e.metaKey || e.ctrlKey;
		if (mod && e.key.toLowerCase() === "z") {
			e.preventDefault();
			this.undo();
			return;
		}
		if (e.key === "Tab") {
			e.preventDefault();
			this.addChild();
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (sel && !sel.isRoot) this.addSibling();
			else this.addChild();
		} else if (e.key === "F2" || e.key === " ") {
			e.preventDefault();
			this.editSelected();
		} else if (e.key === "Delete" || e.key === "Backspace") {
			e.preventDefault();
			this.removeSelected();
		} else if (e.key.startsWith("Arrow") && sel) {
			e.preventDefault();
			let next: MapNode | null = null;
			if (e.key === "ArrowLeft") next = sel.parent;
			else if (e.key === "ArrowRight") next = !sel.collapsed ? sel.children[0] ?? null : null;
			else if (e.key === "ArrowUp") next = sel.parent?.children[sel.index - 1] ?? null;
			else if (e.key === "ArrowDown") next = sel.parent?.children[sel.index + 1] ?? null;
			if (next) {
				this.select(next);
				this.ensureVisible(next);
			}
		} else if (e.key === "Escape") {
			e.preventDefault();
			this.done();
		}
	}
}
