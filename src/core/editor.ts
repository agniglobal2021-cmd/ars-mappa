// Правка карты во весь экран — пальцем и с клавиатуры, как в приложениях карт мыслей.
// Касание — выбрать карточку, второе касание — править, Return — следующая мысль рядом.
// «+» у выбранной карточки — новая мысль от неё. Карточку тянут пальцем: ветка едет следом;
// отпустил на другой карточке — стала её веткой, в колонке — встала по порядку, в пустом месте — осталась там.
// Один палец по пустому месту двигает карту, два — масштаб. Двойное касание пустого места — новая карточка там.
// Этот модуль не знает про Obsidian: всё внешнее приходит через EditorHost.

import { plainText } from "./inline";
import { gapX } from "./layout";
import { MapDoc, MapNode } from "./model";
import { DoorInfo, MapCanvas, Rect, doorIcon } from "./render";

export interface EditorHost {
	/** карта изменилась — записать в заметку */
	onChange(doc: MapDoc): void;
	/** «Готово» */
	onDone(): void;
	/** «Текстом»: закрыть и показать список в заметке */
	onShowText?(): void;
	/** касание ссылки в выбранной карточке */
	onOpenLink(href: string, internal: boolean): void;
	linkExists?(target: string): boolean;
	/** ведёт ли ссылка [[…]] в отдельное древо */
	doorOf?(target: string): DoorInfo | null;
	/** войти в древо за дверью */
	onOpenDoor?(target: string, node: MapNode): void;
	/** «Вырастить в отдельное древо»: заметка из ветки; link — чем станет текст карточки, token — для отмены */
	onGrow?(node: MapNode, doc: MapDoc): Promise<{ link: string; token: string } | null>;
	/** отменили «Вырастить» — убрать созданную заметку, если её не трогали */
	onUndoGrow?(token: string): void;
	/** касание звена пути над картой */
	onTrail?(index: number): void;
}

/** звено пути над картой: прошлое древо или мысль в нём */
export interface TrailItem {
	label: string;
	/** звено — древо (а не мысль внутри него) */
	tree?: boolean;
}

export interface EditorOptions {
	/** новая карта: сразу печатать центр */
	editRoot?: boolean;
	/** выделить текст центра при открытии, чтобы печать заменила его */
	selectRootText?: boolean;
	/** какую мысль выбрать при открытии (путь индексов от центра) */
	selectPath?: number[] | null;
	/** карта открыта во вкладке, а не окном поверх: без «Готово» */
	inTab?: boolean;
}

interface HistoryEntry {
	doc: MapDoc;
	/** этим шагом ветку вырастили в заметку — при отмене её убирают */
	grown?: string;
}

type Gesture =
	| { kind: "none" }
	| { kind: "pending"; id: number; x0: number; y0: number; tx0: number; ty0: number; node: MapNode | null; target: Element | null }
	| { kind: "pan"; id: number; x0: number; y0: number; tx0: number; ty0: number }
	| { kind: "pinch"; d0: number; s0: number; mx0: number; my0: number; tx0: number; ty0: number }
	| { kind: "drag"; id: number; node: MapNode; grabX: number; grabY: number; startX: number; startY: number };

type Drop =
	| { kind: "child"; target: MapNode; side: 1 | -1 }
	| { kind: "column"; parent: MapNode; side: 1 | -1; y: number }
	| { kind: "free"; parent: MapNode; x: number; y: number }
	| { kind: "none" };

const MOVE_SLOP = 8;
const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;
const HISTORY_LIMIT = 100;
const SVG_NS = "http://www.w3.org/2000/svg";

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
	const e = doc.createElement(tag);
	if (cls) e.className = cls;
	if (text !== undefined) e.textContent = text;
	return e;
}

const ICONS: Record<string, string[]> = {
	undo: ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
	align: ["M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", "M8 12h8", "M12 8v8"],
	text: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
};

function icon(doc: Document, name: string, size = 20): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-svg-icon");
	for (const d of ICONS[name]) {
		const p = doc.createElementNS(SVG_NS, "path");
		p.setAttribute("d", d);
		svg.appendChild(p);
	}
	return svg;
}

/** кнопка, которая не забирает фокус у поля правки: клавиатура на iPhone и iPad остаётся открытой */
function bindTap(b: HTMLElement, action: () => void) {
	let pressed: number | null = null;
	let fired = 0;
	const disabled = () => (b as HTMLButtonElement).disabled === true;
	b.addEventListener("pointerdown", (e) => {
		e.preventDefault();
		e.stopPropagation();
		if (disabled()) return;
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
		e.stopPropagation();
		if (pressed !== e.pointerId) return release();
		release();
		const r = b.getBoundingClientRect();
		if (e.clientX < r.left - 12 || e.clientX > r.right + 12 || e.clientY < r.top - 12 || e.clientY > r.bottom + 12) return;
		if (disabled()) return;
		fired = Date.now();
		action();
	});
	b.addEventListener("pointercancel", release);
	b.addEventListener("pointerleave", release);
	b.addEventListener("click", (e) => {
		e.stopPropagation();
		if (Date.now() - fired > 700 && !disabled()) action();
	});
}

export class MapEditor {
	readonly el: HTMLElement;
	private readonly viewport: HTMLElement;
	private readonly canvas: MapCanvas;
	private readonly input: HTMLTextAreaElement;
	private readonly titleEl: HTMLElement;
	private readonly trailEl: HTMLElement;
	private readonly entrancesEl: HTMLElement;
	private readonly hintEl: HTMLElement;
	private readonly dropLine: HTMLElement;
	private readonly handles: HTMLElement;
	private readonly buttons: Record<string, HTMLButtonElement> = {};
	private doc: MapDoc;
	private selected: MapNode | null = null;
	private editing: MapNode | null = null;
	private editIsNew = false;
	private editSnapshot: MapDoc | null = null;
	private history: HistoryEntry[] = [];
	private growing = false;
	private tx = 0;
	private ty = 0;
	private scale = 1;
	private gesture: Gesture = { kind: "none" };
	private pointers = new Map<number, { x: number; y: number; type: string }>();
	private lastTap = { t: 0, x: 0, y: 0 };
	private dropTargetEl: HTMLElement | null = null;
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
		if (!opts.inTab) this.buttons.done = this.button(top, "Готово", "mappa-btn mod-cta", () => this.done());
		// путь над картой: из какого древа и через какие мысли пришли сюда
		const heading = el(d, "div", "mappa-heading");
		this.trailEl = el(d, "div", "mappa-trail");
		this.titleEl = el(d, "div", "mappa-title");
		heading.append(this.trailEl, this.titleEl);
		top.appendChild(heading);
		this.buttons.align = this.button(top, "", "mappa-btn mappa-icon-btn", () => this.alignAndFit(), "Выровнять и показать всю карту", "align");
		this.buttons.undo = this.button(top, "", "mappa-btn mappa-icon-btn", () => this.undo(), "Отменить", "undo");
		if (host.onShowText) this.buttons.text = this.button(top, "", "mappa-btn mappa-icon-btn", () => this.showText(), "Показать списком в заметке", "text");
		this.el.appendChild(top);

		this.viewport = el(d, "div", "mappa-viewport");
		this.viewport.tabIndex = -1;
		this.el.appendChild(this.viewport);
		this.canvas = new MapCanvas(this.viewport, {
			interactive: true,
			linkExists: host.linkExists,
			doorOf: host.doorOf ? (t) => host.doorOf!(t) : undefined,
		});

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

		this.handles = el(d, "div", "mappa-handles");
		this.viewport.appendChild(this.handles);

		this.hintEl = el(d, "div", "mappa-hint");
		this.viewport.appendChild(this.hintEl);

		// в какие ещё деревья ведут двери сюда
		this.entrancesEl = el(d, "div", "mappa-entrances");
		this.entrancesEl.style.display = "none";
		this.viewport.appendChild(this.entrancesEl);

		const bottom = el(d, "div", "mappa-bar mappa-bottom");
		this.buttons.child = this.button(bottom, "+ Ветка", "mappa-btn", () => this.addChild(), "Новая мысль от выбранной");
		this.buttons.sibling = this.button(bottom, "+ Рядом", "mappa-btn", () => this.addSibling(), "Новая мысль рядом с выбранной");
		this.buttons.edit = this.button(bottom, "Изменить", "mappa-btn", () => this.editSelected());
		if (host.onGrow || host.onOpenDoor) this.buttons.tree = this.button(bottom, "В древо", "mappa-btn mappa-tree-btn", () => this.treeAction(), "Вырастить в отдельное древо");
		this.buttons.remove = this.button(bottom, "Удалить", "mappa-btn mod-warning", () => this.removeSelected());
		this.el.appendChild(bottom);

		parent.appendChild(this.el);
		this.bindViewport();
		this.bindInput();
	}

	/** первый показ: вызывать, когда редактор уже на экране */
	start() {
		this.canvas.setDoc(this.doc);
		this.fit(true);
		const want = this.opts.selectPath ? this.doc.byPath(this.opts.selectPath) : null;
		this.select(want ?? this.doc.root);
		if (want && !want.isRoot) this.centerOn(want);
		this.updateChrome();
		if (this.opts.editRoot && !this.doc.virtual) this.startEdit(this.doc.root, { selectAll: !!this.opts.selectRootText });
		else this.viewport.focus({ preventScroll: true });
		this.canvas.afterFonts(() => !this.destroyed && this.relayoutKeeping(this.selected ?? this.doc.root));
	}

	get map(): MapDoc {
		return this.doc;
	}

	/** путь выбранной мысли от центра; null — ничего не выбрано */
	selectedPath(): number[] | null {
		return this.selected ? this.doc.pathOf(this.selected) : null;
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

	private button(bar: HTMLElement, label: string, cls: string, action: () => void, title?: string, iconName?: string): HTMLButtonElement {
		const b = el(bar.ownerDocument, "button", cls, label);
		b.type = "button";
		if (title) {
			b.setAttribute("aria-label", title);
			b.title = title;
		}
		if (iconName) b.appendChild(icon(bar.ownerDocument, iconName));
		bindTap(b, action);
		bar.appendChild(b);
		return b;
	}

	private updateChrome() {
		const sel = this.selected;
		this.titleEl.textContent = plainText(this.doc.rootLabel()) || "Карта";
		this.buttons.undo.disabled = this.history.length === 0;
		this.buttons.edit.disabled = !sel || (sel.isRoot && this.doc.virtual);
		this.buttons.remove.disabled = !sel || sel.isRoot;
		const door = sel ? this.doorTarget(sel) : null;
		const tree = this.buttons.tree;
		if (tree) {
			const label = door ? "Войти" : "В древо";
			if (tree.textContent !== label) tree.textContent = label;
			const title = door ? "Войти в древо за этой дверью" : "Вырастить в отдельное древо";
			tree.setAttribute("aria-label", title);
			tree.title = title;
			tree.disabled = !sel || sel.isRoot || (door ? !this.host.onOpenDoor : !this.host.onGrow || !plainText(sel.text)) || this.growing;
		}
		let hint = "";
		if (this.gesture.kind === "drag") hint = "На карточку — станет её веткой · в колонку — встанет по порядку · в пустое место — останется там";
		else if (this.editing) hint = "";
		else if (!sel) hint = "Коснись карточки — выберешь, ещё раз — правка. Двойное касание пустого места — новая карточка";
		else if (sel.isRoot) hint = "«+» по бокам — новая ветка. Карточки тяни пальцем";
		else if (door) hint = "За этой карточкой — отдельное древо: коснись значка колоды или «Войти»";
		else hint = "«+» — новая мысль от этой. Тяни карточку — поедет с веткой";
		this.hintEl.textContent = hint;
		this.placeHandles();
	}

	// ── «+» у выбранной карточки ──

	private handleButtons: { b: HTMLButtonElement; side: 1 | -1 }[] = [];
	private handlesFor: number | null = null;

	/** кнопки «+» строятся при смене выбора, а при движении карты только переезжают */
	private placeHandles() {
		const sel = this.selected;
		const show = !!sel && !this.editing && this.gesture.kind !== "drag" && this.gesture.kind !== "pinch";
		const key = show && sel ? sel.id : null;
		if (key !== this.handlesFor || (sel && this.handleButtons.length !== (sel.isRoot ? 2 : 1))) {
			this.handlesFor = key;
			while (this.handles.firstChild) this.handles.removeChild(this.handles.firstChild);
			this.handleButtons = [];
			if (key !== null && sel) {
				const sides: (1 | -1)[] = sel.isRoot ? [1, -1] : [this.canvas.sideOf(sel.id) === -1 ? -1 : 1];
				for (const side of sides) {
					const b = el(this.handles.ownerDocument, "button", "mappa-handle", "+");
					b.type = "button";
					const label = sel.isRoot ? (side > 0 ? "Новая ветка справа" : "Новая ветка слева") : "Новая мысль от этой";
					b.setAttribute("aria-label", label);
					b.title = label;
					b.dataset.side = side > 0 ? "right" : "left";
					const node = sel;
					bindTap(b, () => this.addChild(node, side));
					this.handles.appendChild(b);
					this.handleButtons.push({ b, side });
				}
			}
		}
		if (key === null || !sel) return;
		const r = this.screenRect(sel);
		if (!r) return;
		const branch = this.canvas.elementOf(sel.id)?.style.getPropertyValue("--mappa-branch") || "var(--mappa-ink)";
		const { size, gap } = this.handleSize();
		for (const h of this.handleButtons) {
			if (!sel.isRoot) h.side = this.canvas.sideOf(sel.id) === -1 ? -1 : 1;
			h.b.dataset.side = h.side > 0 ? "right" : "left";
			h.b.style.setProperty("--mappa-branch", branch);
			h.b.style.width = h.b.style.height = `${size}px`;
			h.b.style.fontSize = `${Math.round(size * 0.68)}px`;
			h.b.style.left = `${h.side > 0 ? r.x + r.w + gap : r.x - gap}px`;
			h.b.style.top = `${r.y + r.h / 2}px`;
		}
	}

	/** «+» мельче, когда карта мельче: иначе на iPhone он ложится на соседние карточки */
	private handleSize(scale = this.scale): { size: number; gap: number } {
		return {
			size: Math.round(Math.max(26, Math.min(32, 44 * scale))),
			gap: Math.round(Math.max(4, Math.min(10, 14 * scale))),
		};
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

	/** текст поля → скрытый текст карточки, чтобы она была нужной ширины; поле ложится поверх */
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
		const s = this.input.style;
		s.left = `${r.x + textEl.offsetLeft - 1}px`;
		s.top = `${r.y + textEl.offsetTop}px`;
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
		if (this.selected) this.ensureVisible(this.selected);
	}

	private editSelected() {
		if (this.selected) this.startEdit(this.selected);
	}

	// ── двери: мысль, за которой отдельное древо ──

	/** куда ведёт дверь этой карточки ([[ссылка]]); null — не дверь */
	doorTarget(node: MapNode): string | null {
		return this.canvas.elementOf(node.id)?.dataset.door ?? null;
	}

	/** путь над картой: звенья — прошлые деревья и мысли, через которые пришли */
	setTrail(items: TrailItem[]) {
		const t = this.trailEl;
		while (t.firstChild) t.removeChild(t.firstChild);
		this.el.classList.toggle("has-trail", items.length > 0);
		items.forEach((item, i) => {
			const b = el(t.ownerDocument, "button", "mappa-crumb" + (item.tree ? " is-tree" : " is-via"), item.label || "…");
			b.type = "button";
			b.title = item.label;
			bindTap(b, () => this.host.onTrail?.(i));
			t.appendChild(b);
			t.appendChild(el(t.ownerDocument, "span", "mappa-crumb-sep", "›"));
		});
		// последнее звено пути и название — у правого края, если путь длинный
		t.scrollLeft = t.scrollWidth;
	}

	/** в какие ещё деревья ведут двери сюда */
	setEntrances(label: string, items: string[], onTap: (i: number) => void) {
		const box = this.entrancesEl;
		while (box.firstChild) box.removeChild(box.firstChild);
		box.style.display = items.length ? "" : "none";
		if (!items.length) return;
		box.appendChild(el(box.ownerDocument, "span", "mappa-entrances-label", label));
		items.forEach((text, i) => {
			const b = el(box.ownerDocument, "button", "mappa-entrance", text);
			b.type = "button";
			b.title = `Открыть древо «${text}»`;
			b.prepend(doorIcon(box.ownerDocument, 12));
			bindTap(b, () => onTap(i));
			box.appendChild(b);
		});
	}

	/** двери могли появиться или исчезнуть (заметки создали, переименовали) — перерисовать карточки */
	refreshDoors() {
		if (this.destroyed || this.editing || this.gesture.kind !== "none") return;
		this.rebuildKeeping(this.selected ?? this.doc.root);
		this.updateChrome();
	}

	private openDoor(node: MapNode) {
		const target = this.doorTarget(node);
		if (!target || !this.host.onOpenDoor) return;
		this.flush();
		this.host.onOpenDoor(target, node);
	}

	/** кнопка «В древо» / «Войти» */
	private treeAction() {
		const sel = this.selected;
		if (!sel || sel.isRoot) return;
		if (this.editing) this.commitEdit();
		if (!sel.parent) return;
		if (this.doorTarget(sel)) return this.openDoor(sel);
		void this.grow(sel);
	}

	/** «Вырастить в отдельное древо»: ветка уходит в свою заметку, карточка становится дверью */
	private async grow(node: MapNode) {
		if (!this.host.onGrow || this.growing || !plainText(node.text)) return;
		this.growing = true;
		this.updateChrome();
		const snapshot = this.doc.clone();
		const doc = this.doc;
		let res: { link: string; token: string } | null = null;
		try {
			res = await this.host.onGrow(node, doc);
		} catch (err) {
			console.error("Mappa: вырастить древо", err);
		} finally {
			this.growing = false;
		}
		if (!res) return this.updateChrome();
		// пока заметка создавалась, карту закрыли или карточку убрали — заметка не нужна
		if (this.destroyed || this.doc !== doc || !doc.find(node.id)) {
			this.host.onUndoGrow?.(res.token);
			if (!this.destroyed) this.updateChrome();
			return;
		}
		if (this.editing) this.commitEdit();
		node.text = res.link;
		node.children = [];
		node.extra = [];
		node.tail = [];
		node.collapsed = false;
		this.pushHistory(snapshot, res.token);
		this.rebuildKeeping(node);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	// ── стороны веток первого уровня ──

	/** записать стороны всех веток первого уровня такими, какими они видны сейчас — чтобы ничего не перепрыгнуло */
	private freezeRootSides() {
		for (const c of this.doc.root.children) {
			if (c.pos) continue;
			const s = this.canvas.sideOf(c.id);
			c.side = s === -1 ? -1 : 1;
		}
	}

	/** поставить карточку в списке среди соседей своей стороны — по высоте, где её отпустили */
	private placeAmong(parent: MapNode, node: MapNode, y: number) {
		const i = parent.children.indexOf(node);
		if (i >= 0) parent.children.splice(i, 1);
		const sideOf = (n: MapNode): number => {
			if (!parent.isRoot) return 0;
			if (n.pos) return n.pos.x < 0 ? -1 : 1;
			return (n.side ?? this.canvas.sideOf(n.id)) === -1 ? -1 : 1;
		};
		const mine = sideOf(node);
		const same = parent.children.filter((c) => sideOf(c) === mine);
		const below = same.find((c) => (this.canvas.centerOf(c.id)?.y ?? Infinity) > y);
		let index: number;
		if (below) index = parent.children.indexOf(below);
		else if (same.length) index = parent.children.indexOf(same[same.length - 1]) + 1;
		else index = parent.isRoot && mine === 1 ? 0 : parent.children.length;
		parent.children.splice(index, 0, node);
		node.parent = parent;
		node.blankBefore = 0;
		if (parent.children[0]) parent.children[0].blankBefore = 0;
	}

	private sideWithFewer(): 1 | -1 {
		let r = 0;
		let l = 0;
		for (const c of this.doc.root.children) {
			const s = c.pos ? (c.pos.x < 0 ? -1 : 1) : this.canvas.sideOf(c.id);
			if (s === -1) l++;
			else r++;
		}
		return l < r ? -1 : 1;
	}

	// ── новые мысли ──

	/** пустая новая мысль, которую ещё не начали печатать */
	private editingBlankNew(): MapNode | null {
		const cur = this.editing;
		return cur && this.editIsNew && this.input.value.trim() === "" ? cur : null;
	}

	private addChild(parentArg?: MapNode, side?: 1 | -1) {
		const blank = this.editingBlankNew();
		if (blank && !parentArg) {
			// как Tab в списке: пустая новая мысль уходит на уровень глубже
			if (blank.parent && !blank.parent.isRoot && this.doc.indent(blank)) {
				this.rebuildKeeping(blank.parent);
				this.startEdit(blank, { isNew: true, snapshot: this.editSnapshot ?? undefined });
			}
			return;
		}
		this.commitEdit();
		const parent = parentArg ?? this.selected ?? this.doc.root;
		const snapshot = this.doc.clone();
		let n: MapNode;
		if (parent.isRoot) {
			const s = side ?? this.sideWithFewer();
			this.freezeRootSides();
			n = this.doc.addChild(parent);
			n.side = s;
		} else {
			n = this.doc.addChild(parent);
		}
		this.rebuildKeeping(parent);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private addSibling() {
		if (this.editingBlankNew()) return;
		this.commitEdit();
		const ref = this.selected ?? this.doc.root;
		if (ref.isRoot) return this.addChild(ref);
		const snapshot = this.doc.clone();
		if (ref.parent?.isRoot) this.freezeRootSides();
		const n = this.doc.addSiblingAfter(ref);
		if (ref.parent?.isRoot) n.side = ref.pos ? (ref.pos.x < 0 ? -1 : 1) : ref.side ?? 1;
		this.rebuildKeeping(ref);
		this.startEdit(n, { isNew: true, snapshot });
	}

	/** двойное касание пустого места: новая карточка ровно там */
	private addAt(stageX: number, stageY: number) {
		this.commitEdit();
		const root = this.doc.root;
		const rc = this.canvas.centerOf(root.id);
		if (!rc) return;
		const snapshot = this.doc.clone();
		this.freezeRootSides();
		const n = this.doc.addChild(root);
		n.pos = { x: Math.round(stageX - rc.x), y: Math.round(stageY - rc.y) };
		n.side = null;
		this.placeAmong(root, n, stageY);
		this.rebuildKeeping(root);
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
		// остальные ветки остаются на своих сторонах — ничего не перепрыгивает
		if (parent.isRoot) this.freezeRootSides();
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

	/** «Выровнять»: карточки на свои места, ветки поровну справа и слева, вся карта на экране */
	private alignAndFit() {
		this.commitEdit();
		if (this.doc.needsTidy()) {
			this.pushHistory(this.doc.clone());
			this.doc.tidy();
			this.canvas.rebuild();
			this.changed();
		}
		this.fit(false);
		this.updateChrome();
	}

	private pushHistory(snapshot: MapDoc, grown?: string) {
		this.history.push({ doc: snapshot, grown });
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
		this.restore(prev.doc, true);
		if (prev.grown) this.host.onUndoGrow?.(prev.grown);
	}

	private restore(snapshot: MapDoc, wasWritten: boolean) {
		const selId = this.selected?.id ?? null;
		const before = this.anchorPoint(this.doc.root);
		this.doc = snapshot;
		this.canvas.setDoc(this.doc);
		this.holdAt(this.doc.root, before);
		const sel = (selId !== null && this.doc.find(selId)) || this.doc.root;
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

	// ── раскладка с привязкой: карточка остаётся на месте экрана ──

	private screenRect(node: MapNode): Rect | null {
		const r = this.canvas.rectOf(node.id);
		if (!r) return null;
		return { x: this.tx + r.x * this.scale, y: this.ty + r.y * this.scale, w: r.w * this.scale, h: r.h * this.scale };
	}

	/** точка, за которую карточка держится на экране, пока карта перестраивается.
	 *  Ветка — за край к родителю и верх: справа растёт вправо и вниз, слева — влево и вниз.
	 *  Центр и поставленная рукой — за середину: они стоят серединой. */
	private anchorPoint(node: MapNode): { x: number; y: number } | null {
		const r = this.screenRect(node);
		if (!r) return null;
		if (node.isRoot || node.pos) return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
		return { x: this.canvas.sideOf(node.id) === -1 ? r.x + r.w : r.x, y: r.y };
	}

	/** сдвинуть вид так, чтобы карточка осталась на месте экрана */
	private holdAt(anchor: MapNode, before: { x: number; y: number } | null) {
		const after = before ? this.anchorPoint(anchor) : null;
		if (before && after) {
			this.tx += before.x - after.x;
			this.ty += before.y - after.y;
		}
	}

	private keep(anchor: MapNode | null, fn: () => void) {
		const before = anchor ? this.anchorPoint(anchor) : null;
		fn();
		if (anchor) this.holdAt(anchor, before);
		this.applyTransform();
		if (this.editing) this.placeInput();
	}

	private rebuildKeeping(anchor: MapNode | null) {
		this.keep(anchor, () => this.canvas.rebuild());
		this.canvas.setSelected(this.selected?.id ?? null);
		this.placeHandles();
	}

	private relayoutKeeping(anchor: MapNode | null, rebuild = false) {
		this.keep(anchor, () => (rebuild ? this.canvas.rebuild() : this.canvas.relayout()));
		this.placeHandles();
	}

	// ── вид ──

	private applyTransform() {
		this.canvas.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
		this.placeHandles();
	}

	/** вся карта на экране; first — при открытии: не мельче половины, центр карты посередине */
	fit(first: boolean) {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const w = this.canvas.width;
		const h = this.canvas.height;
		if (!vw || !vh || !w || !h) return;
		const pad = 16;
		const scaleFor = (bw: number) => Math.min(1, (vw - pad * 2) / bw, (vh - pad * 2) / h);
		// в кадр входят вся карта и «+» у выбранной карточки
		let x0 = 0;
		let x1 = w;
		let s = scaleFor(w);
		const sel = this.editing ? null : this.selected;
		const sr = sel ? this.canvas.rectOf(sel.id) : null;
		if (sel && sr) {
			const { size, gap } = this.handleSize(s);
			const out = (size + gap) / s;
			const side = sel.isRoot ? 0 : this.canvas.sideOf(sel.id) === -1 ? -1 : 1;
			if (side >= 0) x1 = Math.max(x1, sr.x + sr.w + out);
			if (side <= 0) x0 = Math.min(x0, sr.x - out);
			s = scaleFor(x1 - x0);
		}
		this.scale = first ? Math.max(0.5, s) : Math.max(MIN_SCALE, s);
		const bw = x1 - x0;
		if (bw * this.scale <= vw && h * this.scale <= vh) {
			this.tx = (vw - bw * this.scale) / 2 - x0 * this.scale;
			this.ty = (vh - h * this.scale) / 2;
		} else {
			const rc = this.canvas.centerOf(this.doc.root.id)!;
			this.tx = vw / 2 - rc.x * this.scale;
			this.ty = vh / 2 - rc.y * this.scale;
		}
		this.applyTransform();
	}

	/** карточка посередине экрана (открыли карту на этой мысли) */
	private centerOn(node: MapNode) {
		const c = this.canvas.centerOf(node.id);
		if (!c) return;
		this.tx = this.viewport.clientWidth / 2 - c.x * this.scale;
		this.ty = this.viewport.clientHeight / 2 - c.y * this.scale;
		this.applyTransform();
		this.ensureVisible(node);
	}

	/** сдвинуть карту, чтобы карточка была видна (с учётом клавиатуры);
	 *  у выбранной, но не правящейся — вместе с её «+» */
	private ensureVisible(node: MapNode) {
		const box = this.screenRect(node);
		if (!box) return;
		const r = { ...box };
		if (!this.editing && this.selected === node) {
			const { size, gap } = this.handleSize();
			const out = size + gap;
			const side = node.isRoot ? 0 : this.canvas.sideOf(node.id) === -1 ? -1 : 1;
			if (side >= 0) r.w += out;
			if (side <= 0) {
				r.x -= out;
				r.w += out;
			}
		}
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const m = this.editing ? 28 : 12;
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
		if ((e.target as Element).closest?.(".mappa-handle")) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.preventDefault();
		try {
			this.viewport.setPointerCapture(e.pointerId);
		} catch {
			/* в старых WebView захвата может не быть */
		}
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		if (this.pointers.size === 2 && this.gesture.kind !== "drag") {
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
		this.gesture = { kind: "pending", id: e.pointerId, x0: e.clientX, y0: e.clientY, tx0: this.tx, ty0: this.ty, node, target: e.target as Element };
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
				const slop = e.pointerType === "mouse" ? 4 : MOVE_SLOP;
				if (Math.hypot(dx, dy) < slop) return;
				// по карточке — тянем карточку, по пустому месту и по центру — двигаем карту
				if (g.node && !g.node.isRoot && !g.target?.closest?.(".mappa-fold, .mappa-door")) {
					this.startDrag(g.node, g.x0, g.y0, g.id);
					this.moveDrag(e.clientX, e.clientY);
					return;
				}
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
			this.finishDrag(e.clientX, e.clientY);
			return;
		}
		if (g.kind === "pending" && e.pointerId === g.id) {
			this.gesture = { kind: "none" };
			this.tap(e, g.node, g.target);
			return;
		}
		if (this.pointers.size === 0) this.gesture = { kind: "none" };
	}

	private onCancel(e: PointerEvent) {
		this.pointers.delete(e.pointerId);
		if (this.gesture.kind === "drag") this.cancelDrag();
		if (this.pointers.size === 0) this.gesture = { kind: "none" };
	}

	private tap(e: PointerEvent, node: MapNode | null, target: Element | null) {
		const now = Date.now();
		const fold = target?.closest?.(".mappa-fold");
		if (fold && node) {
			this.toggleFold(node);
			return;
		}
		// значок колоды — сразу в древо за дверью
		if (node && target?.closest?.(".mappa-door") && this.doorTarget(node)) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			if (this.editing) this.stopEditing();
			this.select(node);
			this.openDoor(node);
			return;
		}
		if (!node) {
			const dbl = now - this.lastTap.t < 350 && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 30;
			this.lastTap = { t: now, x: e.clientX, y: e.clientY };
			if (dbl) {
				this.lastTap = { t: 0, x: 0, y: 0 };
				const p = this.toStage(e.clientX, e.clientY);
				this.addAt(p.x, p.y);
				return;
			}
			if (this.editing) this.stopEditing();
			else this.select(null);
			return;
		}
		this.lastTap = { t: 0, x: 0, y: 0 };
		if (this.editing) {
			if (this.editing === node) return;
			// печатаем дальше уже в другой карточке — клавиатура не прячется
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
				// ссылка-дверь ведёт в древо, не закрывая карту
				if (internal && href && href === this.doorTarget(node)) return this.openDoor(node);
				if (href) this.host.onOpenLink(href, internal);
				return;
			}
			this.startEdit(node);
			return;
		}
		this.select(node);
		// карточка у края — подвинуть чуть-чуть, чтобы её «+» не уехал за экран
		this.ensureVisible(node);
	}

	// ── карточку тянут ──

	private startDrag(node: MapNode, clientX: number, clientY: number, pointerId: number) {
		if (this.editing) this.stopEditing();
		this.select(node);
		const c = this.canvas.centerOf(node.id);
		if (!c) return;
		const p = this.toStage(clientX, clientY);
		this.gesture = { kind: "drag", id: pointerId, node, grabX: p.x - c.x, grabY: p.y - c.y, startX: c.x, startY: c.y };
		this.canvas.elementOf(node.id)?.classList.add("is-dragging");
		this.updateChrome();
	}

	private moveDrag(clientX: number, clientY: number) {
		const g = this.gesture;
		if (g.kind !== "drag") return;
		const p = this.toStage(clientX, clientY);
		this.canvas.setDrag(g.node.id, { x: p.x - g.grabX - g.startX, y: p.y - g.grabY - g.startY });
		if (this.editing) this.placeInput();
		this.setDrop(this.computeDrop(g.node, p.x, p.y, p.x - g.grabX, p.y - g.grabY));
		const l = this.local(clientX, clientY);
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const edge = 40;
		const dx = l.x < edge ? 8 : l.x > vw - edge ? -8 : 0;
		const dy = l.y < edge ? 8 : l.y > vh - edge ? -8 : 0;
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
				if (pt) this.moveDrag(pt.x, pt.y);
				this.autoPanRaf = requestAnimationFrame(step);
			};
			this.autoPanRaf = requestAnimationFrame(step);
		}
	}

	/** куда ляжет карточка: px,py — палец; cx,cy — где окажется центр карточки */
	private computeDrop(node: MapNode, px: number, py: number, cx: number, cy: number): Drop {
		const skip = (n: MapNode) => n === node || node.isAncestorOf(n);
		// на другую карточку — станет её веткой
		const target = this.canvas.nodeAt(px, py, 2 / this.scale, skip);
		if (target) {
			const tc = this.canvas.centerOf(target.id)!;
			const side: 1 | -1 = target.isRoot ? (px < tc.x ? -1 : 1) : this.canvas.sideOf(target.id) === -1 ? -1 : 1;
			if (target !== node.parent || target.isRoot) return { kind: "child", target, side };
		}
		const parent = node.parent!;
		const pc = this.canvas.centerOf(parent.id);
		const pr = this.canvas.rectOf(parent.id);
		const nr = this.canvas.rectOf(node.id);
		if (!pc || !pr || !nr) return { kind: "none" };
		// почти не сдвинули — ничего не меняем
		const g = this.gesture;
		if (g.kind === "drag" && Math.hypot(cx - g.startX, cy - g.startY) < 12) return { kind: "none" };
		// в колонку соседей — встанет по порядку
		const side: 1 | -1 = parent.isRoot ? (cx < pc.x ? -1 : 1) : this.canvas.sideOf(parent.id) === -1 ? -1 : 1;
		const columnX = pc.x + side * (pr.w / 2 + gapX(parent.depth, this.canvas.unit) + nr.w / 2);
		const sameSide = parent.isRoot || side === (cx < pc.x ? -1 : 1);
		if (sameSide && Math.abs(cx - columnX) < Math.max(nr.w / 2, 40)) return { kind: "column", parent, side, y: cy };
		// в пустое место — останется там
		return { kind: "free", parent, x: cx, y: cy };
	}

	private setDrop(drop: Drop) {
		this.dropTargetEl?.classList.remove("is-drop-target");
		this.dropTargetEl = null;
		this.dropLine.style.display = "none";
		if (drop.kind === "child") {
			this.dropTargetEl = this.canvas.elementOf(drop.target.id);
			this.dropTargetEl?.classList.add("is-drop-target");
		} else if (drop.kind === "column") {
			const g = this.gesture;
			if (g.kind !== "drag") return;
			const nr = this.canvas.rectOf(g.node.id);
			if (!nr) return;
			// черта там, где встанет карточка
			const s = this.dropLine.style;
			s.display = "block";
			s.left = `${nr.x}px`;
			s.width = `${nr.w}px`;
			s.top = `${nr.y + nr.h + 3}px`;
		}
	}

	private finishDrag(clientX: number, clientY: number) {
		const g = this.gesture;
		if (g.kind !== "drag") return;
		const p = this.toStage(clientX, clientY);
		const drop = this.computeDrop(g.node, p.x, p.y, p.x - g.grabX, p.y - g.grabY);
		const node = g.node;
		this.cleanupDrag();
		this.gesture = { kind: "none" };
		if (drop.kind === "none") {
			this.canvas.setDrag(node.id, null);
			this.applyTransform();
			return;
		}
		const snapshot = this.doc.clone();
		if (drop.kind === "child") {
			const t = drop.target;
			if (!this.doc.canMove(node, t)) return this.cancelDrag();
			if (t.isRoot || node.parent?.isRoot) this.freezeRootSides();
			this.doc.move(node, t, t.children.length);
			node.pos = null;
			if (t.isRoot) {
				node.side = drop.side;
				this.placeAmong(t, node, p.y);
			} else node.side = null;
		} else if (drop.kind === "column") {
			const parent = drop.parent;
			if (parent.isRoot) this.freezeRootSides();
			node.pos = null;
			if (parent.isRoot) node.side = drop.side;
			this.placeAmong(parent, node, drop.y);
		} else {
			const parent = drop.parent;
			const pc = this.canvas.centerOf(parent.id)!;
			if (parent.isRoot) this.freezeRootSides();
			node.pos = { x: Math.round(drop.x - pc.x), y: Math.round(drop.y - pc.y) };
			if (parent.isRoot) node.side = null;
			this.placeAmong(parent, node, drop.y);
		}
		this.pushHistory(snapshot);
		// оставленная в пустом месте карточка — под пальцем; встроенная в ветку — карта стоит на месте
		const anchor = drop.kind === "free" ? node : this.doc.root;
		const before = this.anchorPoint(anchor);
		this.canvas.setDrag(node.id, null);
		this.canvas.rebuild();
		this.holdAt(anchor, before);
		this.applyTransform();
		this.canvas.setSelected(node.id);
		this.select(node);
		this.changed();
	}

	private cancelDrag() {
		const g = this.gesture;
		this.cleanupDrag();
		if (g.kind === "drag") this.canvas.setDrag(g.node.id, null);
		this.gesture = { kind: "none" };
		this.applyTransform();
		this.updateChrome();
	}

	private cleanupDrag() {
		this.setDrop({ kind: "none" });
		this.autoPan = null;
		for (const n of this.canvas.visibleNodes()) this.canvas.elementOf(n.id)?.classList.remove("is-dragging");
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
				if (node.parent.isRoot || node.parent.parent?.isRoot) this.freezeRootSides();
				if (k.shiftKey ? this.doc.outdent(node) : this.doc.indent(node)) {
					if (node.parent?.isRoot) node.side = this.canvas.sideOf(node.id) === -1 ? -1 : 1;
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
				if (node.parent?.isRoot) this.freezeRootSides();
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
		if (node.isRoot) return this.addChild(node);
		const snapshot = this.doc.clone();
		if (node.parent?.isRoot) this.freezeRootSides();
		const n = this.doc.addSiblingAfter(node);
		if (node.parent?.isRoot) n.side = node.pos ? (node.pos.x < 0 ? -1 : 1) : node.side ?? 1;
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
			const side = this.canvas.sideOf(sel.id);
			const outward = side === -1 ? "ArrowLeft" : "ArrowRight";
			const inward = side === -1 ? "ArrowRight" : "ArrowLeft";
			if (sel.isRoot) {
				const kids = sel.children.filter((c) => (this.canvas.sideOf(c.id) === -1) === (e.key === "ArrowLeft"));
				if (e.key === "ArrowLeft" || e.key === "ArrowRight") next = kids[0] ?? null;
			} else if (e.key === inward) next = sel.parent;
			else if (e.key === outward) next = !sel.collapsed ? sel.children[0] ?? null : null;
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
