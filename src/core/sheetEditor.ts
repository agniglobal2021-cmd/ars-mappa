// Рукописный лист во весь экран (0.11): Apple Pencil рисует, палец двигает лист, двумя — крупнее.
// Перо (нажатие), маркер, ластик (штрих целиком), лассо (сдвинуть, перекрасить, убрать), «Отменить» и «Вернуть».
// Без Pencil (iPhone) рисует палец — переключатель «Пальцем». Модуль не знает про Obsidian:
// лист приходит и уходит через host, запись и слияние — забота плагина.

import { bindTap, el } from "./dom";
import {
	PIGMENTS,
	Pigment,
	SIZES,
	Sheet,
	SheetTool,
	Stroke,
	boundsOf,
	grownSize,
	hitsStroke,
	movedStroke,
	quantize,
	simplify,
	strokeId,
	strokeOutline,
	strokesInLasso,
} from "./sheet";

const SVG_NS = "http://www.w3.org/2000/svg";

export type SheetToolId = SheetTool | "eraser" | "lasso";

export interface SheetPrefs {
	tool: SheetToolId;
	pigment: Pigment;
	/** толщина: «тонко», «средне», «толсто» — 0, 1, 2 — у пера и маркера своя */
	size: { pen: number; marker: number };
	/** рисует ли палец; null — сам: рисует, пока Pencil не встречался */
	finger: boolean | null;
	/** Pencil уже встречался на этом устройстве */
	pencil: boolean;
}

export const DEFAULT_SHEET_PREFS: SheetPrefs = { tool: "pen", pigment: "ink", size: { pen: 1, marker: 1 }, finger: null, pencil: false };

export interface SheetEditorHost {
	title: string;
	/** записать лист (плагин сольёт с файлом, если его поменяли снаружи) */
	save(sheet: Sheet): void;
	/** «Готово» */
	onDone(): void;
	prefs: SheetPrefs;
	savePrefs(p: SheetPrefs): void;
}

/** очертания штрихов: один раз на штрих (штрихи не меняются — меняется лист) */
const outlines = new WeakMap<Stroke, string>();
export function outlineOf(s: Stroke): string {
	let d = outlines.get(s);
	if (d === undefined) {
		d = strokeOutline(s);
		outlines.set(s, d);
	}
	return d;
}

/** путь штриха для показа: заливка очертания, цвет — пигмент темы */
export function strokeEl(d: Document, s: Stroke): SVGPathElement {
	const p = d.createElementNS(SVG_NS, "path") as SVGPathElement;
	p.setAttribute("d", outlineOf(s));
	p.setAttribute("class", `mappa-stroke is-${s.tool} pg-${s.pigment}`);
	p.dataset.id = s.id;
	return p;
}

/** весь лист картинкой SVG (окно на карте и доске, миниатюра) */
export function sheetSvg(d: Document, sheet: Sheet): SVGSVGElement {
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", `0 0 ${sheet.w} ${sheet.h}`);
	svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
	svg.setAttribute("class", "mappa-sk-art");
	svg.setAttribute("role", "img");
	for (const s of sheet.strokes) svg.appendChild(strokeEl(d, s));
	return svg;
}

const TOOLS: { id: SheetToolId; label: string; icon: string; hint: string }[] = [
	{ id: "pen", label: "Перо", icon: "pen", hint: "Перо: сильнее нажим — толще линия" },
	{ id: "marker", label: "Маркер", icon: "marker", hint: "Маркер: широкий, полупрозрачный" },
	{ id: "eraser", label: "Ластик", icon: "eraser", hint: "Ластик: проведи по штриху — он уйдёт целиком" },
	{ id: "lasso", label: "Лассо", icon: "lasso", hint: "Лассо: обведи — потом тяни, перекрась или убери" },
];

type Gesture =
	| { kind: "none" }
	| { kind: "draw"; id: number; pts: number[]; tool: SheetTool; touch: boolean; t0: number; len: number }
	| { kind: "erase"; id: number; gone: Set<string>; x: number; y: number }
	| { kind: "lasso"; id: number; poly: number[] }
	| { kind: "drag"; id: number; x0: number; y0: number; dx: number; dy: number }
	| { kind: "pan"; id: number; x: number; y: number; tx0: number; ty0: number }
	| { kind: "pinch"; d0: number; s0: number; mx0: number; my0: number; tx0: number; ty0: number };

export class SheetEditor {
	readonly el: HTMLElement;
	private readonly view: HTMLElement;
	private readonly page: HTMLElement;
	private readonly svg: SVGSVGElement;
	private readonly strokesG: SVGGElement;
	private readonly live: SVGPathElement;
	private readonly lassoEl: SVGPathElement;
	private readonly selEl: SVGRectElement;
	private readonly hintEl: HTMLElement;
	private readonly undoBtn: HTMLButtonElement;
	private readonly redoBtn: HTMLButtonElement;
	private readonly toolBtns = new Map<SheetToolId, HTMLButtonElement>();
	private readonly fingerBtn: HTMLButtonElement;
	private readonly paintRow: HTMLElement;
	private readonly selRow: HTMLElement;
	private sheet: Sheet;
	private past: Sheet[] = [];
	private future: Sheet[] = [];
	private readonly prefs: SheetPrefs;
	/** что на экране: id штриха → путь */
	private shown = new Map<string, { s: Stroke; el: SVGPathElement }>();
	private selection = new Set<string>();
	private s = 1;
	private tx = 0;
	private ty = 0;
	private gesture: Gesture = { kind: "none" };
	private pointers = new Map<number, { x: number; y: number; type: string }>();
	/** Pencil касался только что: ладонь, которая легла следом, не двигает лист */
	private penAt = 0;
	private saveTimer: number | null = null;
	private dirty = false;
	private raf = 0;
	private flashTimer = 0;
	private flashText = "";
	private destroyed = false;
	private readonly ro: ResizeObserver | null = null;

	constructor(
		parent: HTMLElement,
		sheet: Sheet,
		private readonly host: SheetEditorHost,
	) {
		this.sheet = sheet;
		this.prefs = { ...DEFAULT_SHEET_PREFS, ...host.prefs, size: { ...DEFAULT_SHEET_PREFS.size, ...host.prefs.size } };
		const d = parent.ownerDocument;
		this.el = el(d, "div", "mappa-sk-ed");
		this.el.tabIndex = -1;

		// сверху: «Готово», имя листа, «Отменить», «Вернуть»
		const top = el(d, "div", "mappa-sk-top");
		const done = this.button(top, "Готово", "mappa-btn mod-cta mappa-sk-done", () => this.done(), "Готово — назад, лист сохранён");
		done.dataset.role = "done";
		top.appendChild(el(d, "div", "mappa-sk-name", host.title));
		this.undoBtn = this.iconButton(top, "undo", "Отменить", () => this.undo());
		this.redoBtn = this.iconButton(top, "redo", "Вернуть", () => this.redo());
		this.el.appendChild(top);

		// лист
		this.view = el(d, "div", "mappa-sk-view");
		this.page = el(d, "div", "mappa-sk-page");
		this.svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
		this.svg.setAttribute("class", "mappa-sk-svg");
		this.strokesG = d.createElementNS(SVG_NS, "g") as SVGGElement;
		this.selEl = d.createElementNS(SVG_NS, "rect") as SVGRectElement;
		this.selEl.setAttribute("class", "mappa-sk-sel");
		this.live = d.createElementNS(SVG_NS, "path") as SVGPathElement;
		this.lassoEl = d.createElementNS(SVG_NS, "path") as SVGPathElement;
		this.lassoEl.setAttribute("class", "mappa-sk-lasso");
		this.svg.append(this.strokesG, this.selEl, this.live, this.lassoEl);
		this.page.appendChild(this.svg);
		this.view.appendChild(this.page);
		this.hintEl = el(d, "div", "mappa-sk-hint");
		this.hintEl.setAttribute("aria-live", "polite");
		this.view.appendChild(this.hintEl);
		this.el.appendChild(this.view);

		// снизу: инструменты, «Пальцем»; пигменты и толщина (или, когда обведено лассо, — что с обведённым)
		const tools = el(d, "div", "mappa-sk-tools");
		const row1 = el(d, "div", "mappa-sk-row");
		for (const t of TOOLS) {
			const b = this.iconButton(row1, t.icon, t.label, () => this.setTool(t.id), true);
			b.dataset.tool = t.id;
			this.toolBtns.set(t.id, b);
		}
		row1.appendChild(el(d, "span", "mappa-sk-gap"));
		this.fingerBtn = this.iconButton(row1, "finger", "Пальцем", () => this.toggleFinger(), true);
		this.fingerBtn.dataset.role = "finger";
		tools.appendChild(row1);
		this.paintRow = el(d, "div", "mappa-sk-row mappa-sk-paint");
		tools.appendChild(this.paintRow);
		this.selRow = el(d, "div", "mappa-sk-row mappa-sk-selrow");
		tools.appendChild(this.selRow);
		this.el.appendChild(tools);
		parent.appendChild(this.el);

		this.bind();
		this.renderPaint();
		this.renderSheet();
		this.updateChrome();
		if (typeof ResizeObserver !== "undefined") {
			let first = true;
			this.ro = new ResizeObserver(() => {
				if (first) {
					first = false;
					return this.fit();
				}
				this.clamp();
				this.applyTransform();
			});
			this.ro.observe(this.view);
		}
		this.fit();
		this.el.focus({ preventScroll: true });
	}

	// ── кнопки ──

	private button(bar: HTMLElement, label: string, cls: string, fn: () => void, title: string): HTMLButtonElement {
		const b = el(bar.ownerDocument, "button", cls, label);
		b.type = "button";
		b.title = title;
		b.setAttribute("aria-label", title);
		bindTap(b, fn);
		bar.appendChild(b);
		return b;
	}

	private iconButton(bar: HTMLElement, icon: string, label: string, fn: () => void, withLabel = false): HTMLButtonElement {
		const d = bar.ownerDocument;
		const b = this.button(bar, "", "mappa-btn mappa-sk-btn", fn, label);
		b.append(el(d, "span", `mappa-pix mappa-pix-${icon}`));
		if (withLabel) b.append(el(d, "span", "mappa-sk-label", label));
		return b;
	}

	/** пигменты и толщина; у ластика и лассо — подсказка вместо них */
	private renderPaint() {
		const d = this.el.ownerDocument;
		const row = this.paintRow;
		row.replaceChildren();
		const t = this.prefs.tool;
		if (t === "eraser" || t === "lasso") {
			row.appendChild(el(d, "span", "mappa-sk-note", t === "eraser" ? "Ластик убирает штрих целиком" : "Обведи штрихи — потом тяни, перекрась или убери"));
			return;
		}
		for (const p of PIGMENTS) {
			const b = this.button(row, "", "mappa-btn mappa-sk-swatch", () => this.setPigment(p.id), p.name);
			b.dataset.pigment = p.id;
			b.classList.toggle("is-on", this.prefs.pigment === p.id);
			b.setAttribute("aria-pressed", String(this.prefs.pigment === p.id));
		}
		row.appendChild(el(d, "span", "mappa-sk-gap"));
		const names = ["тонко", "средне", "толсто"];
		const cur = this.prefs.size[t];
		names.forEach((n, i) => {
			const b = this.button(row, "", "mappa-btn mappa-sk-size", () => this.setSize(i), n);
			b.dataset.size = String(i);
			b.classList.toggle("is-on", cur === i);
			b.setAttribute("aria-pressed", String(cur === i));
			const dot = el(d, "span", "mappa-sk-dot");
			const px = Math.round(3 + i * 4 + (t === "marker" ? 3 : 0));
			dot.style.width = dot.style.height = `${px}px`;
			b.appendChild(dot);
		});
	}

	/** что делать с обведённым */
	private renderSel() {
		const d = this.el.ownerDocument;
		const row = this.selRow;
		row.replaceChildren();
		if (!this.selection.size) return;
		row.appendChild(el(d, "span", "mappa-sk-note", `Обведено: ${this.selection.size}`));
		for (const p of PIGMENTS) {
			const b = this.button(row, "", "mappa-btn mappa-sk-swatch", () => this.recolorSelection(p.id), `Перекрасить: ${p.name}`);
			b.dataset.pigment = p.id;
		}
		row.appendChild(el(d, "span", "mappa-sk-gap"));
		this.button(row, "Убрать", "mappa-btn mappa-sk-act", () => this.removeSelection(), "Убрать обведённое");
		this.button(row, "Снять", "mappa-btn mappa-sk-act", () => this.clearSelection(), "Снять обводку");
	}

	private updateChrome() {
		const t = this.prefs.tool;
		for (const [id, b] of this.toolBtns) {
			b.classList.toggle("is-on", id === t);
			b.setAttribute("aria-pressed", String(id === t));
		}
		const finger = this.fingerDraws();
		this.fingerBtn.classList.toggle("is-on", finger);
		this.fingerBtn.setAttribute("aria-pressed", String(finger));
		this.undoBtn.disabled = !this.past.length;
		this.redoBtn.disabled = !this.future.length;
		this.el.classList.toggle("has-selection", this.selection.size > 0);
		this.el.dataset.tool = t;
		this.hintEl.textContent = this.hint();
	}

	private hint(): string {
		if (this.flashText) return this.flashText;
		const g = this.gesture.kind;
		if (g === "drag") return "Тяни — обведённое едет";
		if (this.selection.size) return "Тяни обведённое — сдвинуть. Ниже — перекрасить или убрать";
		const tool = TOOLS.find((x) => x.id === this.prefs.tool)!;
		return this.fingerDraws() ? `${tool.hint}. Рисует палец; двумя пальцами — двигать и крупнее` : `${tool.hint}. Рисует Pencil; палец двигает лист, двумя — крупнее`;
	}

	private flash(text: string) {
		this.flashText = text;
		window.clearTimeout(this.flashTimer);
		this.flashTimer = window.setTimeout(() => {
			this.flashText = "";
			if (!this.destroyed) this.updateChrome();
		}, 2400);
		this.updateChrome();
	}

	// ── настройки рисования ──

	private fingerDraws(): boolean {
		return this.prefs.finger ?? !this.prefs.pencil;
	}

	private setTool(t: SheetToolId) {
		if (t !== "lasso") this.clearSelection(false);
		this.prefs.tool = t;
		this.host.savePrefs({ ...this.prefs });
		this.renderPaint();
		this.updateChrome();
	}

	private setPigment(p: Pigment) {
		this.prefs.pigment = p;
		this.host.savePrefs({ ...this.prefs });
		this.renderPaint();
		this.updateChrome();
	}

	private setSize(i: number) {
		const t = this.prefs.tool;
		if (t !== "pen" && t !== "marker") return;
		this.prefs.size = { ...this.prefs.size, [t]: i };
		this.host.savePrefs({ ...this.prefs });
		this.renderPaint();
	}

	private toggleFinger() {
		this.prefs.finger = !this.fingerDraws();
		this.host.savePrefs({ ...this.prefs });
		this.updateChrome();
		this.flash(this.prefs.finger ? "Рисует палец; двумя пальцами — двигать лист" : "Рисует Pencil; палец двигает лист");
	}

	// ── лист на экране ──

	private renderSheet() {
		const sh = this.sheet;
		this.page.style.width = `${sh.w}px`;
		this.page.style.height = `${sh.h}px`;
		this.svg.setAttribute("viewBox", `0 0 ${sh.w} ${sh.h}`);
		this.svg.setAttribute("width", String(sh.w));
		this.svg.setAttribute("height", String(sh.h));
		const d = this.el.ownerDocument;
		const keep = new Set<string>();
		let prev: Element | null = null;
		for (const s of sh.strokes) {
			keep.add(s.id);
			let got = this.shown.get(s.id);
			if (!got || got.s !== s) {
				const e = strokeEl(d, s);
				if (got) got.el.replaceWith(e);
				got = { s, el: e };
				this.shown.set(s.id, got);
			}
			got.el.classList.toggle("is-selected", this.selection.has(s.id));
			got.el.removeAttribute("transform");
			// порядок — как в листе: новые сверху
			const want: ChildNode | null = prev ? prev.nextSibling : this.strokesG.firstChild;
			if (want !== got.el) this.strokesG.insertBefore(got.el, want);
			prev = got.el;
		}
		for (const [id, got] of this.shown)
			if (!keep.has(id)) {
				got.el.remove();
				this.shown.delete(id);
			}
		this.drawSelection();
	}

	private drawSelection(dx = 0, dy = 0) {
		const picked = this.sheet.strokes.filter((s) => this.selection.has(s.id));
		const b = boundsOf(picked);
		if (!b) {
			this.selEl.setAttribute("width", "0");
			this.selEl.setAttribute("height", "0");
			return;
		}
		const pad = 6 / this.s;
		this.selEl.setAttribute("x", String(b.x0 - pad + dx));
		this.selEl.setAttribute("y", String(b.y0 - pad + dy));
		this.selEl.setAttribute("width", String(b.x1 - b.x0 + 2 * pad));
		this.selEl.setAttribute("height", String(b.y1 - b.y0 + 2 * pad));
		this.selEl.style.strokeWidth = `${1.5 / this.s}px`;
		this.selEl.style.strokeDasharray = `${6 / this.s} ${4 / this.s}`;
	}

	/** весь лист на экране */
	fit() {
		const vw = this.view.clientWidth;
		const vh = this.view.clientHeight;
		if (!vw || !vh) return;
		const m = 16;
		this.s = Math.max(0.05, Math.min((vw - 2 * m) / this.sheet.w, (vh - 2 * m) / this.sheet.h, 3));
		this.tx = (vw - this.sheet.w * this.s) / 2;
		this.ty = (vh - this.sheet.h * this.s) / 2;
		this.applyTransform();
	}

	/** лист не уезжает за экран целиком */
	private clamp() {
		const vw = this.view.clientWidth;
		const vh = this.view.clientHeight;
		const w = this.sheet.w * this.s;
		const h = this.sheet.h * this.s;
		const keep = 80;
		this.tx = Math.min(vw - keep, Math.max(keep - w, this.tx));
		this.ty = Math.min(vh - keep, Math.max(keep - h, this.ty));
	}

	private applyTransform() {
		this.page.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.s})`;
		if (this.selection.size) this.drawSelection();
	}

	private zoomAt(x: number, y: number, s: number) {
		const ns = Math.max(0.1, Math.min(8, s));
		this.tx = x - ((x - this.tx) * ns) / this.s;
		this.ty = y - ((y - this.ty) * ns) / this.s;
		this.s = ns;
		this.clamp();
		this.applyTransform();
	}

	private local(e: { clientX: number; clientY: number }) {
		const r = this.view.getBoundingClientRect();
		return { x: e.clientX - r.left, y: e.clientY - r.top };
	}

	private toSheet(e: { clientX: number; clientY: number }) {
		const p = this.local(e);
		return { x: (p.x - this.tx) / this.s, y: (p.y - this.ty) / this.s };
	}

	// ── касания ──

	private bind() {
		const v = this.view;
		v.addEventListener("pointerdown", (e) => this.onDown(e));
		v.addEventListener("pointermove", (e) => this.onMove(e));
		v.addEventListener("pointerup", (e) => this.onUp(e, false));
		v.addEventListener("pointercancel", (e) => this.onUp(e, true));
		v.addEventListener("lostpointercapture", (e) => this.pointers.has(e.pointerId) && this.onUp(e, true));
		// касание не листает и не выделяет текст под листом; лупа iPad не появляется
		v.addEventListener("touchstart", (e) => e.cancelable && e.preventDefault(), { passive: false });
		v.addEventListener("touchmove", (e) => e.cancelable && e.preventDefault(), { passive: false });
		v.addEventListener("contextmenu", (e) => e.preventDefault());
		v.addEventListener(
			"wheel",
			(e) => {
				e.preventDefault();
				const p = this.local(e);
				if (e.ctrlKey || e.metaKey) this.zoomAt(p.x, p.y, this.s * Math.exp(-e.deltaY * 0.01));
				else {
					this.tx -= e.deltaX;
					this.ty -= e.deltaY;
					this.clamp();
					this.applyTransform();
				}
			},
			{ passive: false },
		);
		this.el.addEventListener("keydown", (e) => {
			const mod = e.metaKey || e.ctrlKey;
			if (mod && e.key.toLowerCase() === "z") {
				e.preventDefault();
				if (e.shiftKey) this.redo();
				else this.undo();
			} else if ((e.key === "Backspace" || e.key === "Delete") && this.selection.size) {
				e.preventDefault();
				this.removeSelection();
			}
		});
	}

	private isDrawer(e: PointerEvent): boolean {
		if (e.pointerType === "pen" || e.pointerType === "mouse") return true;
		return this.fingerDraws();
	}

	private onDown(e: PointerEvent) {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		const now = performance.now();
		if (e.pointerType === "pen") {
			this.penAt = now;
			if (!this.prefs.pencil) {
				this.prefs.pencil = true;
				this.host.savePrefs({ ...this.prefs });
				this.updateChrome();
			}
			// ладонь легла раньше пера: её сдвиг отменяется, рисует перо
			if (this.gesture.kind === "pan" || this.gesture.kind === "pinch") this.gesture = { kind: "none" };
			for (const [id, p] of this.pointers) if (p.type === "touch") this.pointers.delete(id);
		} else if (e.pointerType === "touch") {
			// перо рисует — пальцы и ладонь молчат; ладонь сразу после пера — тоже
			const g = this.gesture;
			if ((g.kind !== "none" && "id" in g && this.pointers.get(g.id)?.type === "pen") || now - this.penAt < 350) return;
		}
		try {
			this.view.setPointerCapture(e.pointerId);
		} catch {
			/* нечего захватить */
		}
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		const touches = [...this.pointers.values()].filter((p) => p.type === "touch");
		if (e.pointerType === "touch" && touches.length === 2) {
			// второй палец — щипок; штрих пальцем, только что начатый, отменяется
			const g = this.gesture;
			if (g.kind === "draw" && g.touch) this.cancelLive();
			if (g.kind === "erase" || g.kind === "lasso") this.cancelLive();
			const [a, b] = touches;
			const mid = this.local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
			this.gesture = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.s, mx0: mid.x, my0: mid.y, tx0: this.tx, ty0: this.ty };
			return;
		}
		if (this.gesture.kind !== "none") return;
		if (!this.isDrawer(e)) {
			this.gesture = { kind: "pan", id: e.pointerId, x: e.clientX, y: e.clientY, tx0: this.tx, ty0: this.ty };
			return;
		}
		const p = this.toSheet(e);
		const tool = this.prefs.tool;
		if (tool === "lasso") {
			if (this.selection.size && this.inSelection(p.x, p.y)) {
				this.gesture = { kind: "drag", id: e.pointerId, x0: p.x, y0: p.y, dx: 0, dy: 0 };
				this.updateChrome();
				return;
			}
			this.clearSelection(false);
			this.gesture = { kind: "lasso", id: e.pointerId, poly: [p.x, p.y] };
			this.drawLasso();
			return;
		}
		if (tool === "eraser") {
			this.gesture = { kind: "erase", id: e.pointerId, gone: new Set(), x: p.x, y: p.y };
			this.eraseAt(p.x, p.y);
			return;
		}
		this.gesture = { kind: "draw", id: e.pointerId, pts: [p.x, p.y, this.pressure(e)], tool, touch: e.pointerType === "touch", t0: performance.now(), len: 0 };
		this.queueLive();
	}

	/** нажатие: у Pencil — настоящее; мышь и палец — среднее */
	private pressure(e: PointerEvent): number {
		if (e.pointerType !== "pen") return 0.5;
		return e.pressure > 0 ? e.pressure : 0.5;
	}

	private onMove(e: PointerEvent) {
		const pt = this.pointers.get(e.pointerId);
		if (!pt) return;
		pt.x = e.clientX;
		pt.y = e.clientY;
		const g = this.gesture;
		if (g.kind === "pinch") {
			const touches = [...this.pointers.values()].filter((p) => p.type === "touch");
			if (touches.length < 2) return;
			const [a, b] = touches;
			const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			const mid = this.local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
			const ns = Math.max(0.1, Math.min(8, (g.s0 * dist) / g.d0));
			this.tx = mid.x - ((g.mx0 - g.tx0) * ns) / g.s0;
			this.ty = mid.y - ((g.my0 - g.ty0) * ns) / g.s0;
			this.s = ns;
			this.clamp();
			this.applyTransform();
			return;
		}
		if (!("id" in g) || g.id !== e.pointerId) return;
		if (g.kind === "pan") {
			this.tx = g.tx0 + (e.clientX - g.x);
			this.ty = g.ty0 + (e.clientY - g.y);
			this.clamp();
			this.applyTransform();
			return;
		}
		// у Pencil точек больше, чем кадров: берём все (у Safari 18.2 и новее)
		const evs = e.pointerType === "pen" && typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		const list = evs.length ? evs : [e];
		for (const ev of list) {
			const p = this.toSheet(ev);
			if (g.kind === "draw") {
				const n = g.pts.length;
				const lx = g.pts[n - 3];
				const ly = g.pts[n - 2];
				const step = Math.hypot(p.x - lx, p.y - ly);
				if (step < 0.4 / this.s) continue;
				// мягко: точка подтягивается к пальцу, дрожь руки не видна
				const k = g.touch ? 0.6 : 0.8;
				g.pts.push(lx + (p.x - lx) * k, ly + (p.y - ly) * k, this.pressure(ev.pointerType ? ev : e));
				g.len += step;
			} else if (g.kind === "erase") {
				// быстрый взмах — между событиями тоже стирается: шаг в полрадиуса
				const step = 4 / this.s;
				const n = Math.min(60, Math.ceil(Math.hypot(p.x - g.x, p.y - g.y) / step));
				for (let i = 1; i <= n; i++) this.eraseAt(g.x + ((p.x - g.x) * i) / n, g.y + ((p.y - g.y) * i) / n);
				g.x = p.x;
				g.y = p.y;
			}
			else if (g.kind === "lasso") g.poly.push(p.x, p.y);
			else if (g.kind === "drag") {
				g.dx = p.x - g.x0;
				g.dy = p.y - g.y0;
			}
		}
		if (g.kind === "draw") this.queueLive();
		else if (g.kind === "lasso") this.drawLasso();
		else if (g.kind === "drag") this.dragSelection(g.dx, g.dy);
	}

	private onUp(e: PointerEvent, cancel: boolean) {
		const had = this.pointers.delete(e.pointerId);
		try {
			this.view.releasePointerCapture(e.pointerId);
		} catch {
			/* уже отпущен */
		}
		if (e.pointerType === "pen") this.penAt = performance.now();
		const g = this.gesture;
		if (g.kind === "pinch") {
			if ([...this.pointers.values()].filter((p) => p.type === "touch").length < 2) this.gesture = { kind: "none" };
			return;
		}
		if (!had || !("id" in g) || g.id !== e.pointerId) return;
		this.gesture = { kind: "none" };
		if (g.kind === "pan") return;
		if (g.kind === "draw") {
			if (cancel) return this.cancelLive();
			// последняя точка — где перо поднялось
			const p = this.toSheet(e);
			const n = g.pts.length;
			if (Math.hypot(p.x - g.pts[n - 3], p.y - g.pts[n - 2]) > 0.4 / this.s) g.pts.push(p.x, p.y, g.pts[n - 1]);
			return this.commitStroke(g.pts, g.tool);
		}
		if (g.kind === "erase") {
			if (cancel || !g.gone.size) {
				for (const id of g.gone) this.shown.get(id)?.el.classList.remove("is-gone");
				return this.updateChrome();
			}
			this.commit({ ...this.sheet, strokes: this.sheet.strokes.filter((s) => !g.gone.has(s.id)) });
			return this.flash(g.gone.size === 1 ? "Штрих стёрт" : `Стёрто штрихов: ${g.gone.size}`);
		}
		if (g.kind === "lasso") {
			this.lassoEl.setAttribute("d", "");
			if (cancel) return;
			const ids = strokesInLasso(this.sheet, g.poly);
			if (!ids.length) return this.flash("Внутри ничего нет");
			this.selection = new Set(ids);
			this.renderSheet();
			this.renderSel();
			return this.updateChrome();
		}
		if (g.kind === "drag") {
			if (cancel || (!g.dx && !g.dy)) {
				this.renderSheet();
				return this.updateChrome();
			}
			const strokes = this.sheet.strokes.map((s) => (this.selection.has(s.id) ? movedStroke(s, g.dx, g.dy) : s));
			this.commit({ ...this.sheet, strokes });
		}
	}

	private queueLive() {
		if (this.raf) return;
		this.raf = window.requestAnimationFrame(() => {
			this.raf = 0;
			const g = this.gesture;
			if (g.kind !== "draw") return;
			const s: Stroke = { id: "live", tool: g.tool, pigment: this.prefs.pigment, size: this.sizeNow(g.tool), pts: g.pts };
			this.live.setAttribute("d", strokeOutline(s));
			this.live.setAttribute("class", `mappa-stroke is-${s.tool} pg-${s.pigment} is-live`);
		});
	}

	private cancelLive() {
		if (this.raf) window.cancelAnimationFrame(this.raf);
		this.raf = 0;
		this.live.setAttribute("d", "");
		this.lassoEl.setAttribute("d", "");
		const g = this.gesture;
		if (g.kind === "erase") for (const id of g.gone) this.shown.get(id)?.el.classList.remove("is-gone");
		this.gesture = { kind: "none" };
	}

	private sizeNow(tool: SheetTool): number {
		return SIZES[tool][Math.max(0, Math.min(2, this.prefs.size[tool]))];
	}

	private commitStroke(raw: number[], tool: SheetTool) {
		if (this.raf) window.cancelAnimationFrame(this.raf);
		this.raf = 0;
		const pts = quantize(simplify(raw, 0.3 / Math.max(this.s, 0.5)), tool);
		const stroke: Stroke = { id: strokeId(new Set(this.sheet.strokes.map((s) => s.id))), tool, pigment: this.prefs.pigment, size: this.sizeNow(tool), pts };
		const size = grownSize(this.sheet, stroke);
		const next: Sheet = { ...this.sheet, w: size.w, h: size.h, strokes: [...this.sheet.strokes, stroke] };
		this.commit(next);
		this.live.setAttribute("d", "");
		if (size.w !== this.past[this.past.length - 1]?.w || size.h !== this.past[this.past.length - 1]?.h) this.flash("Лист стал больше");
	}

	private eraseAt(x: number, y: number) {
		const g = this.gesture;
		if (g.kind !== "erase") return;
		const r = 9 / this.s;
		for (const s of this.sheet.strokes) {
			if (g.gone.has(s.id) || !hitsStroke(s, x, y, r)) continue;
			g.gone.add(s.id);
			this.shown.get(s.id)?.el.classList.add("is-gone");
		}
	}

	private drawLasso() {
		const g = this.gesture;
		if (g.kind !== "lasso") return;
		const p = g.poly;
		let d = `M${p[0]} ${p[1]}`;
		for (let i = 2; i < p.length; i += 2) d += `L${p[i].toFixed(1)} ${p[i + 1].toFixed(1)}`;
		this.lassoEl.setAttribute("d", d + "Z");
		this.lassoEl.style.strokeWidth = `${1.5 / this.s}px`;
		this.lassoEl.style.strokeDasharray = `${5 / this.s} ${4 / this.s}`;
	}

	private inSelection(x: number, y: number): boolean {
		const b = boundsOf(this.sheet.strokes.filter((s) => this.selection.has(s.id)));
		const pad = 12 / this.s;
		return !!b && x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
	}

	private dragSelection(dx: number, dy: number) {
		for (const id of this.selection) this.shown.get(id)?.el.setAttribute("transform", `translate(${dx} ${dy})`);
		this.drawSelection(dx, dy);
	}

	private recolorSelection(p: Pigment) {
		if (!this.selection.size) return;
		this.commit({ ...this.sheet, strokes: this.sheet.strokes.map((s) => (this.selection.has(s.id) ? { ...s, pigment: p } : s)) });
	}

	private removeSelection() {
		if (!this.selection.size) return;
		const n = this.selection.size;
		const gone = new Set(this.selection);
		this.selection.clear();
		this.commit({ ...this.sheet, strokes: this.sheet.strokes.filter((s) => !gone.has(s.id)) });
		this.renderSel();
		this.flash(n === 1 ? "Штрих убран" : `Убрано штрихов: ${n}`);
	}

	private clearSelection(redraw = true) {
		if (!this.selection.size) return;
		this.selection.clear();
		this.renderSel();
		if (redraw) {
			this.renderSheet();
			this.updateChrome();
		}
	}

	// ── история и запись ──

	private commit(next: Sheet) {
		this.past.push(this.sheet);
		if (this.past.length > 200) this.past.shift();
		this.future = [];
		this.setSheet(next);
	}

	private setSheet(next: Sheet) {
		this.sheet = next;
		// обведённое, которого больше нет, — не обведено
		for (const id of [...this.selection]) if (!next.strokes.some((s) => s.id === id)) this.selection.delete(id);
		this.renderSheet();
		this.renderSel();
		this.updateChrome();
		this.queueSave();
	}

	undo() {
		const prev = this.past.pop();
		if (!prev) return this.flash("Отменять нечего");
		this.future.push(this.sheet);
		this.setSheet(prev);
	}

	redo() {
		const next = this.future.pop();
		if (!next) return this.flash("Возвращать нечего");
		this.past.push(this.sheet);
		this.setSheet(next);
	}

	private queueSave() {
		this.dirty = true;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => this.flush(), 700);
	}

	/** записать сейчас, если есть что */
	flush() {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (!this.dirty) return;
		this.dirty = false;
		this.host.save(this.sheet);
	}

	/** лист поменяли снаружи (слияние, другое устройство): показать, не теряя своей истории */
	replace(sheet: Sheet) {
		if (this.destroyed) return;
		this.sheet = sheet;
		for (const id of [...this.selection]) if (!sheet.strokes.some((s) => s.id === id)) this.selection.delete(id);
		this.renderSheet();
		this.renderSel();
		this.updateChrome();
	}

	get current(): Sheet {
		return this.sheet;
	}

	private done() {
		this.flush();
		this.host.onDone();
	}

	destroy() {
		if (this.destroyed) return;
		this.flush();
		this.destroyed = true;
		this.ro?.disconnect();
		window.clearTimeout(this.flashTimer);
		if (this.raf) window.cancelAnimationFrame(this.raf);
		this.el.remove();
	}
}
