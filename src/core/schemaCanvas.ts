// Холст схемы (0.7.0): узлы — медальоны на своих местах, связи — линии нужного вида, области — плавные
// контуры вокруг своих узлов (пересекаются), прикреплённое — карточками на полях, нитью к своему узлу.
// Как и холст карты, ничего не знает об Obsidian: его используют правка, вклейка в заметке и дашборд.
// Всё на одном листе: области и линии — в SVG (так их видит «Картинкой»), узлы и подписи — блоками HTML.

import { THREAD_MARK, echoLinkOf, threadLinksOf, withoutThreads } from "./binding";
import { LinePattern, LineWidth, Tone, sameName } from "./deco";
import { glyph } from "./icons";
import { InlineContext, renderInline } from "./inline";
import { MapDoc, MapNode, isPlaced } from "./model";
import { CanvasOptions, DoorInfo, EmbedInfo, Rect, SIZE_SCALE, doorIcon, doorOfNode, embedSize, fillEmbedEl, soleEmbed, sourceOfNode, toneVar } from "./render";
import { SourceInfo, SourceLink, fillSourceEl } from "./source";
import { SArea, SItem, SLink, SNode, SchemaModel, abbrOf, commonType, fieldValue, lensesOf, membersOf, readSchema, relOf } from "./schema";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface SchemaCanvasOptions extends InlineContext {
	/** правка (касания, выбор); во вклейке и на дашборде — false */
	interactive: boolean;
	doorOf?: (target: string) => DoorInfo | null;
	embedOf?: (target: string) => EmbedInfo | null;
	fillWindow?: (body: HTMLElement, target: string) => void;
	echoOf?: (target: string, id: string) => string | null;
	/** источник (0.12): что за ссылкой узла — книга, место в книге, сайт */
	sourceOf?: (link: SourceLink) => SourceInfo | null;
	/** холст снова на экране, пересборка ждёт */
	onShown?: () => void;
	/** узлы построены заново */
	onBuilt?: () => void;
	/** всё встало на места */
	onLaidOut?: () => void;
	/** вклейка и миниатюра: что видно — как запомнила правка этой схемы (линзы, спрятанные типы) */
	prefs?: () => { lens: string | null; lens2: string | null; hidden: string[]; field: string | null; attachments: boolean } | null;
}

/** что видно: линза, вторая линза (только контуры), спрятанные типы связей, поле у узлов вблизи, маршрут */
export interface SchemaView {
	lens: string | null;
	lens2: string | null;
	hidden: string[];
	field: string | null;
	/** прикреплённое на полях видно */
	attachments: boolean;
	/** поле, чьё значение стоит на узле издали (номер, буква); без него — первая буква подписи */
	far: string | null;
	/** маршрут: узлы по порядку (id карточек) и до какого шага дошли */
	route: { ids: number[]; step: number } | null;
}

export const DEFAULT_VIEW: SchemaView = { lens: null, lens2: null, hidden: [], field: null, far: null, attachments: true, route: null };

/** что видно на схеме: как запомнилось (линзы, спрятанные типы, поле), а впервые — первая линза и первое поле типа.
 *  Одно и то же у правки, вклейки в заметке и миниатюры на дашборде */
export function viewFor(m: SchemaModel, doc: MapDoc, prefs: { lens: string | null; lens2: string | null; hidden: string[]; field: string | null; far?: string | null; attachments: boolean } | null): SchemaView {
	const lenses = lensesOf(m);
	const known = (l: string | null) => (l && lenses.some((x) => sameName(x, l)) ? l : null);
	const type = commonType(m);
	const t = type ? doc.nodeTypes.find((x) => sameName(x.name, type)) : undefined;
	// издали — первое поле типа, если оно у всех узлов короткое (номер, буква), иначе первая буква подписи
	const first = t?.fields[0];
	const ofType = type ? m.nodes.filter((n) => n.type && sameName(n.type, type)) : [];
	const defFar = first && ofType.some((n) => fieldValue(n, first)) && ofType.every((n) => fieldValue(n, first).length <= 3) ? first : null;
	const defField = t?.fields.find((f) => !defFar || !sameName(f, defFar)) ?? null;
	return {
		...DEFAULT_VIEW,
		lens: prefs ? known(prefs.lens) : (lenses[0] ?? null),
		lens2: prefs ? known(prefs.lens2) : null,
		hidden: prefs?.hidden ?? [],
		field: prefs ? prefs.field : defField,
		far: prefs && prefs.far !== undefined ? prefs.far : defFar,
		attachments: prefs?.attachments ?? true,
	};
}

/** насколько близко: издали — буква или номер, ближе — имена, вплотную — и поле */
export type Detail = "far" | "mid" | "near";

export function detailAt(scale: number): Detail {
	return scale < 0.5 ? "far" : scale >= 0.95 ? "near" : "mid";
}

interface NodeEntry {
	it: SNode;
	el: HTMLElement;
	w: number;
	h: number;
	/** середина на холсте */
	cx: number;
	cy: number;
	/** круглый (медальон) — линии обрезаются по эллипсу */
	round: boolean;
	kind?: "window" | "picture";
	src?: string;
	/** источник (0.12) */
	source?: SourceInfo | null;
}

interface AttEntry {
	node: MapNode;
	owner: SItem | SLink;
	el: HTMLElement;
	w: number;
	h: number;
	x: number;
	y: number;
	side: 1 | -1;
	kind?: "window" | "picture";
	src?: string;
	/** источник (0.12) */
	source?: SourceInfo | null;
	/** видно сейчас: прикреплённое к спрятанному не рисуется */
	shown?: boolean;
}

interface AreaDraw {
	it: SArea;
	/** контур на холсте */
	pts: { x: number; y: number }[];
	path: SVGPathElement | null;
	label: HTMLElement;
	/** только контур (вторая линза) */
	ghost: boolean;
	lx: number;
	ly: number;
}

interface LinkDraw {
	l: SLink;
	path: SVGPathElement;
	arrows: SVGPathElement[];
	label: HTMLElement | null;
	/** точки на холсте: начало, середина (для подписи и касаний), конец */
	a: { x: number; y: number };
	m: { x: number; y: number };
	b: { x: number; y: number };
	c: { x: number; y: number } | null;
}

const PAD = 64;

/** точка на краю узла (эллипс или прямоугольник) в сторону точки t */
function edgeOf(e: { cx: number; cy: number; w: number; h: number; round: boolean }, tx: number, ty: number, gap = 2): { x: number; y: number } {
	const dx = tx - e.cx;
	const dy = ty - e.cy;
	if (!dx && !dy) return { x: e.cx, y: e.cy };
	if (e.round) {
		const a = e.w / 2 + gap;
		const b = e.h / 2 + gap;
		const k = 1 / Math.sqrt((dx * dx) / (a * a) + (dy * dy) / (b * b));
		return { x: e.cx + dx * k, y: e.cy + dy * k };
	}
	const sx = dx ? (e.w / 2 + gap) / Math.abs(dx) : Infinity;
	const sy = dy ? (e.h / 2 + gap) / Math.abs(dy) : Infinity;
	const s = Math.min(sx, sy);
	return { x: e.cx + dx * s, y: e.cy + dy * s };
}

/** выпуклая оболочка (монотонная цепь) */
function hull(points: { x: number; y: number }[]): { x: number; y: number }[] {
	const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
	if (p.length < 3) return p;
	const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const lower: { x: number; y: number }[] = [];
	for (const q of p) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
		lower.push(q);
	}
	const upper: { x: number; y: number }[] = [];
	for (let i = p.length - 1; i >= 0; i--) {
		const q = p[i];
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
		upper.push(q);
	}
	upper.pop();
	lower.pop();
	return [...lower, ...upper];
}

/** точка внутри многоугольника */
export function inPolygon(x: number, y: number, poly: { x: number; y: number }[]): boolean {
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[i];
		const b = poly[j];
		if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y || 1e-9) + a.x) inside = !inside;
	}
	return inside;
}

/** расстояние от точки до отрезка */
function segDist(px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len = dx * dx + dy * dy;
	const t = len ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len)) : 0;
	return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function lineWidth(w: LineWidth | undefined): number {
	return w === "thick" ? 3.4 : w === "thin" ? 1.3 : 2;
}

function dashOf(p: LinePattern | undefined, w: number): string {
	if (p === "dash") return `${(w * 3.4).toFixed(1)} ${(w * 2.6 + 1).toFixed(1)}`;
	if (p === "dot") return `0 ${(w * 2.4 + 2).toFixed(1)}`;
	return "";
}

function strokeColor(c: Tone | undefined): string {
	return c ? toneVar(c) : "var(--mappa-link-ink)";
}

export class SchemaCanvas {
	readonly stage: HTMLElement;
	/** области, линии, стрелки и нити к прикреплённому — один SVG (его видит «Картинкой») */
	readonly links: SVGSVGElement;
	doc: MapDoc | null = null;
	model: SchemaModel | null = null;
	width = 0;
	height = 0;
	/** где начало схемы (0, 0) на холсте */
	/** свёрнутое прикреплённое: id владельцев (узел, связь, область); только пока открыта правка */
	private folded = new Set<number>();
	/** «−» и «+N» у прикреплённого (только в правке) */
	private foldEls = new Map<number, HTMLElement>();
	/** множитель размера «−» и «+N» (1 / масштаб вида): только им, а не всему листу (см. setFoldScale) */
	private foldK = "1";
	/** середина фигуры по x (в точках схемы): прикреплённое правее — справа, левее — слева */
	private midX = 0;
	/** место сверху под стопку подписей областей */
	private labelRoom = 0;
	private fixingRoom = false;
	originX = 0;
	originY = 0;
	unit = 16;
	private nodes = new Map<number, NodeEntry>();
	private atts = new Map<number, AttEntry>();
	private areaDraws: AreaDraw[] = [];
	private linkDraws: LinkDraw[] = [];
	private view: SchemaView = { ...DEFAULT_VIEW };
	private sel: { ids: Set<number>; primary: number | null } = { ids: new Set(), primary: null };
	private targetId: number | null = null;
	private stale = false;
	private watcher: ResizeObserver | null = null;
	private detail: Detail = "mid";
	/** пока тянут узлы, начало координат стоит на месте: лист не прыгает под пальцем */
	private holdOrigin = false;
	private relayoutTimer: number | null = null;

	constructor(
		parent: HTMLElement,
		private readonly opts: SchemaCanvasOptions,
	) {
		const d = parent.ownerDocument;
		this.stage = d.createElement("div");
		this.stage.className = "mappa-stage mappa-schema";
		this.links = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
		this.links.classList.add("mappa-links", "mappa-sch-svg");
		this.links.setAttribute("aria-hidden", "true");
		this.stage.appendChild(this.links);
		parent.appendChild(this.stage);
		const Observer = d.defaultView?.ResizeObserver;
		if (Observer) {
			this.watcher = new Observer(() => {
				if (!this.stale || !this.isShown()) return;
				if (this.opts.onShown) this.opts.onShown();
				else this.rebuild();
			});
			this.watcher.observe(parent);
		}
	}

	destroy() {
		this.watcher?.disconnect();
		this.watcher = null;
		if (this.relayoutTimer !== null) window.clearTimeout(this.relayoutTimer);
	}

	isShown(): boolean {
		return this.stage.isConnected && this.stage.getClientRects().length > 0;
	}

	needsCatchUp(): boolean {
		return this.stale;
	}

	setDoc(doc: MapDoc): boolean {
		this.doc = doc;
		return this.rebuild();
	}

	setView(v: Partial<SchemaView>) {
		const was = this.view;
		this.view = { ...this.view, ...v };
		// линзы, спрятанные типы, поля и маршрут меняют то, что нарисовано; поле и выбор — только классы
		const geo = was.lens !== this.view.lens || was.lens2 !== this.view.lens2 || was.attachments !== this.view.attachments || was.hidden.join("|") !== this.view.hidden.join("|") || JSON.stringify(was.route) !== JSON.stringify(this.view.route);
		if (geo && this.model) this.relayout(false);
		else this.applyView();
	}

	get viewState(): SchemaView {
		return this.view;
	}

	// ── сборка ──

	rebuild(): boolean {
		const doc = this.doc;
		for (const e of this.nodes.values()) e.el.remove();
		for (const e of this.atts.values()) e.el.remove();
		for (const a of this.areaDraws) a.label.remove();
		for (const l of this.linkDraws) l.label?.remove();
		this.nodes.clear();
		this.atts.clear();
		this.areaDraws = [];
		this.linkDraws = [];
		this.links.replaceChildren();
		if (!doc) {
			this.model = null;
			return false;
		}
		const m = readSchema(doc);
		this.model = m;
		// доска (0.10): текст без рамки, окна и картинки — как есть
		this.stage.classList.toggle("is-board", doc.kind === "board");
		// вклейка и миниатюра показывают то же, что правка: запомненную или первую линзу
		if (!this.opts.interactive) this.view = viewFor(m, doc, this.opts.prefs?.() ?? null);
		const d = this.stage.ownerDocument;
		for (const n of m.nodes) {
			const el = d.createElement("div");
			this.stage.appendChild(el);
			const e: NodeEntry = { it: n, el, w: 0, h: 0, cx: 0, cy: 0, round: true };
			this.fillNode(e);
			this.nodes.set(n.id, e);
		}
		for (const it of [...m.nodes, ...m.areas, ...m.links]) {
			for (const a of it.attachments) {
				const el = d.createElement("div");
				this.stage.appendChild(el);
				const e: AttEntry = { node: a, owner: it, el, w: 0, h: 0, x: 0, y: 0, side: 1 };
				this.fillAtt(e);
				this.atts.set(a.id, e);
			}
		}
		for (const a of m.areas) {
			const label = d.createElement("div");
			label.className = "mappa-sch-area-label";
			label.dataset.id = String(a.id);
			label.textContent = a.label || "Область";
			label.style.setProperty("--mappa-tone", a.tone ? toneVar(a.tone) : "var(--mappa-muted)");
			this.stage.appendChild(label);
			this.areaDraws.push({ it: a, pts: [], path: null, label, ghost: false, lx: 0, ly: 0 });
		}
		for (const l of m.links) {
			const path = d.createElementNS(SVG_NS, "path") as SVGPathElement;
			path.classList.add("mappa-sch-link");
			path.dataset.id = String(l.id);
			let label: HTMLElement | null = null;
			if (l.label) {
				label = d.createElement("div");
				label.className = "mappa-sch-label";
				label.dataset.id = String(l.id);
				label.textContent = l.label;
				this.stage.appendChild(label);
			}
			this.linkDraws.push({ l, path, arrows: [], label, a: { x: 0, y: 0 }, m: { x: 0, y: 0 }, b: { x: 0, y: 0 }, c: null });
		}
		this.opts.onBuilt?.();
		return this.relayout(true);
	}

	/** узел-медальон: подпись, буква издали, поле вблизи, значки двери, двойника, нитей */
	private fillNode(e: NodeEntry) {
		const n = e.it;
		const node = n.node;
		const el = e.el;
		const d = el.ownerDocument;
		el.className = "mappa-node mappa-sch-node";
		el.dataset.id = String(n.id);
		el.dataset.kind = "node";
		el.replaceChildren();
		el.style.removeProperty("--mappa-src-mark");
		e.kind = undefined;
		e.src = undefined;
		e.round = true;
		// источник (0.12): книга, место в книге, сайт — карточкой, а не медальоном
		const source = sourceOfNode(node, this.opts.sourceOf);
		e.source = source;
		if (n.tone) {
			el.classList.add("has-tone");
			el.style.setProperty("--mappa-tone", toneVar(n.tone));
		} else el.style.removeProperty("--mappa-tone");
		// размер и начертание текста: `размер:крупно`, `жирно`, `курсив` (на доске — из «Стиля», 0.10)
		const size = node.deco.size;
		if (size && size !== "normal") {
			el.dataset.size = size;
			el.style.setProperty("--mappa-scale", String(SIZE_SCALE[size] ?? 1));
		} else {
			delete el.dataset.size;
			el.style.removeProperty("--mappa-scale");
		}
		if (node.deco.bold) el.classList.add("is-bold");
		if (node.deco.italic) el.classList.add("is-italic");
		if (node.deco.icon && !source) {
			const g = glyph(d, node.deco.icon, 16);
			if (g) {
				const ic = d.createElement("span");
				ic.className = "mappa-icon";
				ic.appendChild(g);
				el.appendChild(ic);
			}
		}
		const emb = soleEmbed(node.text);
		if (emb) {
			const got = fillEmbedEl(el, emb, this.opts, () => this.queueRelayout());
			e.kind = got.kind;
			e.src = got.src;
			e.round = false;
		}
		if (source) e.round = false;
		const t = d.createElement("span");
		t.className = "mappa-text";
		let text = node.text;
		delete el.dataset.echo;
		const echo = !emb ? echoLinkOf(text) : null;
		if (echo) {
			const now = this.opts.echoOf?.(echo.target, echo.id) ?? null;
			el.classList.add("is-echo");
			if (now === null) el.classList.add("is-echo-lost");
			el.dataset.echo = `${echo.target}#^${echo.id}`;
			text = now ?? (echo.alias || "…");
		}
		const threads = !emb && !echo ? threadLinksOf(text).length : 0;
		if (threads) text = withoutThreads(text);
		if (emb || source) {
			t.classList.add("mappa-embed-src");
			t.textContent = text;
		} else if (echo) renderInline(t, text.replace(/\[\[|\]\]/g, ""), this.opts);
		else if (text.trim()) renderInline(t, text, this.opts);
		else {
			t.classList.add("is-empty");
			t.textContent = " ";
		}
		el.appendChild(t);
		if (source) fillSourceEl(el, source);
		if (!emb && !source && !this.isBoard) {
			const ab = d.createElement("span");
			ab.className = "mappa-sch-abbr";
			ab.setAttribute("aria-hidden", "true");
			ab.textContent = abbrOf(n, this.view.far);
			el.appendChild(ab);
		}
		// нити в другие карты: и свои ✦ в тексте, и связи схемы туда
		const outer = threads || n.links.some((l) => !l.to);
		if (outer) {
			const mk = d.createElement("span");
			mk.className = "mappa-thread-mark";
			mk.textContent = THREAD_MARK;
			mk.title = "Нить к мысли другой карты";
			el.appendChild(mk);
			el.classList.add("has-threads");
		}
		if (echo) {
			const mk = d.createElement("span");
			mk.className = "mappa-echo-mark";
			mk.setAttribute("aria-hidden", "true");
			el.appendChild(mk);
		}
		delete el.dataset.door;
		const door = doorOfNode(node.text, this.opts.doorOf);
		if (door) {
			el.classList.add("is-door");
			el.dataset.door = door.target;
			const b = d.createElement("span");
			b.className = "mappa-door";
			b.appendChild(doorIcon(d));
			b.appendChild(d.createTextNode(String(door.info.count)));
			b.title = `Войти в «${door.info.title}» · ${door.info.count}`;
			el.appendChild(b);
		}
		if (n.attachments.length) el.classList.add("has-attachments");
		if (!source) el.setAttribute("aria-label", n.label || "Узел");
	}

	private get isBoard(): boolean {
		return this.doc?.kind === "board";
	}

	/** размер узла: окно и картинка — заданный уголком или обычный (свёрнутое окно — по шапке);
	 *  текст — ширина уголком (доска, 0.10), иначе сам */
	private sizeNode(e: NodeEntry) {
		const deco = e.it.node.deco;
		const s = e.el.style;
		if (e.kind) {
			const z = embedSize(e.kind, e.src, deco.box);
			s.width = `${z.w}px`;
			s.height = e.kind === "window" && deco.win === "folded" ? "" : `${z.h}px`;
			e.el.classList.toggle("is-folded", e.kind === "window" && deco.win === "folded");
		} else if (deco.box?.w) {
			s.width = `${deco.box.w}px`;
			s.maxWidth = "none";
		} else {
			s.width = "";
			s.maxWidth = "";
		}
	}

	private measureNode(e: NodeEntry) {
		e.w = e.el.offsetWidth;
		e.h = e.el.offsetHeight;
		// медальон: круг, пока подпись короткая; длинная — пилюля. На доске текст — прямоугольник
		e.round = !e.kind && !e.source && !this.isBoard && !e.it.node.deco.box?.w && Math.abs(e.w - e.h) < e.h * 0.9;
	}

	/** у узла новый размер (уголок, свернули окно): перемерить его одного и разложить заново */
	resizeNode(id: number): boolean {
		const e = this.nodes.get(id);
		if (!e) return false;
		this.sizeNode(e);
		this.measureNode(e);
		return this.relayout(false);
	}

	/** прикреплённое: окно, картинка, двойник, дверь или просто мысль — карточкой на полях */
	private fillAtt(e: AttEntry) {
		const node = e.node;
		const el = e.el;
		const d = el.ownerDocument;
		el.className = "mappa-node is-deep mappa-sch-att";
		el.dataset.id = String(node.id);
		el.dataset.kind = "att";
		el.replaceChildren();
		el.removeAttribute("aria-label");
		el.style.removeProperty("--mappa-src-mark");
		e.kind = undefined;
		e.src = undefined;
		const source = sourceOfNode(node, this.opts.sourceOf);
		e.source = source;
		const tone = toneOfOwner(e.owner);
		el.style.setProperty("--mappa-branch", tone ? toneVar(tone) : "var(--mappa-c5)");
		const emb = soleEmbed(node.text);
		if (emb) {
			const got = fillEmbedEl(el, emb, this.opts, () => this.queueRelayout());
			e.kind = got.kind;
			e.src = got.src;
		}
		const t = d.createElement("span");
		t.className = "mappa-text";
		let text = node.text;
		const echo = !emb ? echoLinkOf(text) : null;
		if (echo) {
			const now = this.opts.echoOf?.(echo.target, echo.id) ?? null;
			el.classList.add("is-echo");
			if (now === null) el.classList.add("is-echo-lost");
			el.dataset.echo = `${echo.target}#^${echo.id}`;
			text = now ?? (echo.alias || "…");
		}
		if (emb || source) {
			t.classList.add("mappa-embed-src");
			t.textContent = text;
		} else if (echo) renderInline(t, text.replace(/\[\[|\]\]/g, ""), this.opts);
		else renderInline(t, withoutThreads(text) || "…", this.opts);
		el.appendChild(t);
		if (source) fillSourceEl(el, source);
		if (echo) {
			const mk = d.createElement("span");
			mk.className = "mappa-echo-mark";
			mk.setAttribute("aria-hidden", "true");
			el.appendChild(mk);
		}
		delete el.dataset.door;
		const door = doorOfNode(node.text, this.opts.doorOf);
		if (door) {
			el.classList.add("is-door");
			el.dataset.door = door.target;
			const b = d.createElement("span");
			b.className = "mappa-door";
			b.appendChild(doorIcon(d));
			b.appendChild(d.createTextNode(String(door.info.count)));
			el.appendChild(b);
		}
		const more = node.children.length;
		if (more) {
			const f = d.createElement("span");
			f.className = "mappa-sch-more";
			f.textContent = `+${more}`;
			el.appendChild(f);
		}
	}

	private queueRelayout() {
		if (this.relayoutTimer !== null) return;
		this.relayoutTimer = window.setTimeout(() => {
			this.relayoutTimer = null;
			if (this.isShown()) this.relayout(true);
		}, 30);
	}

	// ── раскладка ──

	/** поставить всё по местам. measure — перемерить узлы и карточки; false — холст скрыт */
	relayout(measure = true): boolean {
		const m = this.model;
		if (!m) return false;
		if (measure) {
			const fs = parseFloat(getComputedStyle(this.stage).fontSize);
			this.unit = isFinite(fs) && fs > 0 ? fs : 16;
			let visible = false;
			// сначала все размеры, потом все замеры: одна раскладка браузера, а не по одной на узел
			for (const e of this.nodes.values()) this.sizeNode(e);
			for (const e of this.nodes.values()) {
				this.measureNode(e);
				if (e.w > 0) visible = true;
			}
			for (const e of this.atts.values()) {
				if (e.kind) {
					const s = embedSize(e.kind, e.src, e.node.deco.box);
					e.el.style.width = `${s.w}px`;
					e.el.style.height = `${s.h}px`;
				} else if (e.node.deco.box?.w) {
					e.el.style.width = `${e.node.deco.box.w}px`;
					e.el.style.maxWidth = "none";
				}
				// спрятанное (линзой, легендой) мерим тоже — покажут без новой раскладки
				const hid = e.el.style.display === "none";
				if (hid) e.el.style.display = "";
				e.w = e.el.offsetWidth;
				e.h = e.el.offsetHeight;
				if (hid) e.el.style.display = "none";
			}
			if (!visible && this.nodes.size) {
				this.stale = true;
				return false;
			}
		}
		this.stale = false;
		// места узлов в координатах схемы
		const pos = new Map<number, { x: number; y: number }>();
		for (const e of this.nodes.values()) pos.set(e.it.id, { x: e.it.node.pos?.x ?? e.it.x, y: e.it.node.pos?.y ?? e.it.y });
		// рамка фигуры (без полей)
		let x0 = Infinity;
		let y0 = Infinity;
		let x1 = -Infinity;
		let y1 = -Infinity;
		for (const e of this.nodes.values()) {
			const p = pos.get(e.it.id)!;
			x0 = Math.min(x0, p.x - e.w / 2);
			x1 = Math.max(x1, p.x + e.w / 2);
			y0 = Math.min(y0, p.y - e.h / 2);
			y1 = Math.max(y1, p.y + e.h / 2);
		}
		if (!isFinite(x0)) {
			x0 = y0 = 0;
			x1 = y1 = 1;
		}
		// прикреплённое — на полях: слева у узлов левой половины, справа у правой
		const midX = (x0 + x1) / 2;
		const anchors = new Map<SItem | SLink, { x: number; y: number }>();
		const anchorOf = (o: SItem | SLink): { x: number; y: number } => {
			let a = anchors.get(o);
			if (a) return a;
			if ("owner" in o) {
				const p = pos.get(o.owner.id);
				const q = o.to ? pos.get(o.to.id) : undefined;
				a = p && q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : (p ?? { x: midX, y: y0 });
			} else if (o.kind === "node") a = pos.get(o.id) ?? { x: midX, y: y0 };
			else {
				const ms = membersOf(m, o).map((n) => pos.get(n.id)).filter((p): p is { x: number; y: number } => !!p);
				a = ms.length ? { x: ms.reduce((s, p) => s + p.x, 0) / ms.length, y: ms.reduce((s, p) => s + p.y, 0) / ms.length } : { x: midX, y: y0 };
			}
			anchors.set(o, a);
			return a;
		};
		const gapX = this.unit * 3;
		this.midX = midX;
		const showAtt = this.view.attachments;
		// прикреплённое к спрятанному (область другой линзы, связь спрятанного типа) — тоже прячется
		const hiddenType = (t: string) => this.view.hidden.some((h) => sameName(h, t));
		const attShown = (e: AttEntry): boolean => {
			if (!showAtt) return false;
			const o = e.owner;
			if (this.folded.has(o.id)) return false;
			if ("owner" in o) return !hiddenType(o.type ?? "");
			return o.kind !== "area" || this.areaVisible(o);
		};
		const groups: { side: 1 | -1; owner: SItem | SLink; list: AttEntry[]; ay: number }[] = [];
		for (const e of this.atts.values()) {
			if (showAtt && !attShown(e)) continue;
			const a = anchorOf(e.owner);
			const side: 1 | -1 = a.x < midX - 1 ? -1 : 1;
			e.side = side;
			let g = groups.find((x) => x.owner === e.owner);
			if (!g) groups.push((g = { side, owner: e.owner, list: [], ay: a.y }));
			g.list.push(e);
		}
		for (const side of [1, -1] as const) {
			let floor = -Infinity;
			const col = groups.filter((g) => g.side === side).sort((a, b) => a.ay - b.ay);
			const colW = Math.max(0, ...col.flatMap((g) => g.list.map((e) => e.w)));
			for (const g of col) {
				const total = g.list.reduce((s, e) => s + e.h, 0) + (g.list.length - 1) * 8;
				let y = Math.max(floor, g.ay - total / 2);
				for (const e of g.list) {
					e.x = side > 0 ? x1 + gapX : x0 - gapX - e.w;
					// у левого края — по правому краю колонки, чтобы нити были одной длины
					if (side < 0) e.x = x0 - gapX - colW + (colW - e.w);
					e.y = y;
					y += e.h + 8;
				}
				floor = y + 10;
			}
		}
		// весь лист: фигура и поля
		let bx0 = x0;
		let by0 = y0;
		let bx1 = x1;
		let by1 = y1;
		if (showAtt) {
			for (const e of this.atts.values()) {
				if (!attShown(e)) continue;
				bx0 = Math.min(bx0, e.x);
				bx1 = Math.max(bx1, e.x + e.w);
				by0 = Math.min(by0, e.y);
				by1 = Math.max(by1, e.y + e.h);
			}
		}
		const pad = PAD + this.unit * 2;
		if (!this.holdOrigin || !this.width) {
			this.originX = Math.round(pad - bx0);
			this.originY = Math.round(pad + this.labelRoom - by0);
			this.width = Math.ceil(bx1 - bx0 + 2 * pad);
			this.height = Math.ceil(by1 - by0 + 2 * pad + this.labelRoom);
		} else {
			// тянут узел: лист только растёт (вправо и вниз), начало стоит
			this.width = Math.max(this.width, Math.ceil(bx1 + this.originX + pad));
			this.height = Math.max(this.height, Math.ceil(by1 + this.originY + pad));
		}
		const ox = this.originX;
		const oy = this.originY;
		this.stage.style.width = `${this.width}px`;
		this.stage.style.height = `${this.height}px`;
		this.links.setAttribute("width", String(this.width));
		this.links.setAttribute("height", String(this.height));
		this.links.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
		for (const e of this.nodes.values()) {
			const p = pos.get(e.it.id)!;
			e.cx = p.x + ox;
			e.cy = p.y + oy;
			e.el.style.left = `${Math.round((e.cx - e.w / 2) * 2) / 2}px`;
			e.el.style.top = `${Math.round((e.cy - e.h / 2) * 2) / 2}px`;
		}
		for (const e of this.atts.values()) {
			e.el.style.left = `${e.x + ox}px`;
			e.el.style.top = `${e.y + oy}px`;
			e.el.dataset.side = e.side > 0 ? "right" : "left";
			e.el.style.display = attShown(e) ? "" : "none";
			e.shown = attShown(e);
		}
		this.draw(anchorOf);
		this.opts.onLaidOut?.();
		return true;
	}

	/** области, линии, стрелки, нити к прикреплённому — заново по местам */
	private draw(anchorOf: (o: SItem | SLink) => { x: number; y: number }) {
		const m = this.model!;
		const d = this.stage.ownerDocument;
		const svg = this.links;
		svg.replaceChildren();
		const ox = this.originX;
		const oy = this.originY;
		// ── области ──
		const visibleAreas = this.areaDraws.filter((a) => this.areaVisible(a.it));
		const ring = new Map<SArea, number>();
		visibleAreas.forEach((a, i) => {
			let level = 0;
			for (let k = 0; k < i; k++) {
				const b = visibleAreas[k].it;
				if (b.members.some((x) => a.it.members.includes(x))) level = Math.max(level, (ring.get(b) ?? 0) + 1);
			}
			ring.set(a.it, level);
		});
		const usedLabels: Rect[] = [];
		for (const a of this.areaDraws) {
			const show = this.areaVisible(a.it);
			a.label.style.display = show ? "" : "none";
			a.path = null;
			if (!show) continue;
			a.ghost = this.areaGhost(a.it);
			const members = membersOf(m, a.it)
				.map((n) => this.nodes.get(n.id))
				.filter((e): e is NodeEntry => !!e);
			const gap = this.unit * 0.8 + (ring.get(a.it) ?? 0) * this.unit * 0.65;
			const pts: { x: number; y: number }[] = [];
			for (const e of members) {
				const rx = e.w / 2 + gap;
				const ry = e.h / 2 + gap;
				if (e.round) {
					for (let k = 0; k < 24; k++) {
						const t = (k / 24) * Math.PI * 2;
						pts.push({ x: e.cx + Math.cos(t) * rx, y: e.cy + Math.sin(t) * ry });
					}
					continue;
				}
				// карточка: углы скруглены четвертью окружности
				const r = Math.min(gap, rx, ry);
				for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
					const cx = e.cx + sx * (rx - r);
					const cy = e.cy + sy * (ry - r);
					for (let k = 0; k <= 4; k++) {
						const t = (k / 4) * (Math.PI / 2);
						pts.push({ x: cx + sx * Math.cos(t) * r, y: cy + sy * Math.sin(t) * r });
					}
				}
			}
			const label = a.label;
			if (!pts.length) {
				// пустая область: подпись там, где была бы, — чтобы её можно было найти и удалить
				label.style.left = `${ox}px`;
				label.style.top = `${oy}px`;
				a.pts = [];
				continue;
			}
			const h = hull(pts);
			a.pts = h;
			const p = d.createElementNS(SVG_NS, "path") as SVGPathElement;
			p.classList.add("mappa-sch-area");
			if (a.ghost) p.classList.add("is-ghost");
			p.dataset.id = String(a.it.id);
			p.style.setProperty("--mappa-tone", a.it.tone ? toneVar(a.it.tone) : "var(--mappa-muted)");
			p.setAttribute("d", `M${h.map((q) => `${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join("L")}Z`);
			svg.appendChild(p);
			a.path = p;
			// подпись — над контуром; занято — выше
			const top = h.reduce((best, q) => (q.y < best.y ? q : best), h[0]);
			const lw = label.offsetWidth || 80;
			const lh = label.offsetHeight || 18;
			let lx = top.x - lw / 2;
			let ly = top.y - lh - 2;
			for (let k = 0; k < 12; k++) {
				const hit = usedLabels.some((r) => lx < r.x + r.w && lx + lw > r.x && ly < r.y + r.h && ly + lh > r.y);
				if (!hit) break;
				ly -= lh + 2;
			}
			usedLabels.push({ x: lx, y: ly, w: lw, h: lh });
			a.lx = lx;
			a.ly = ly;
			label.style.left = `${Math.round(lx)}px`;
			label.style.top = `${Math.round(ly)}px`;
			label.classList.toggle("is-ghost", a.ghost);
		}
		// подписи областей встают стопкой над контуром: самой верхней должно хватить места на листе
		// (во вклейке и на картинке лист обрезан). Не хватает или лишнее — раскладка ещё раз, с местом сверху
		if (!this.holdOrigin && !this.fixingRoom) {
			const top = usedLabels.length ? Math.min(...usedLabels.map((r) => r.y)) : Infinity;
			const margin = this.unit;
			const next = top === Infinity ? 0 : Math.max(0, Math.ceil(this.labelRoom + margin - top));
			if (Math.abs(next - this.labelRoom) > 1) {
				this.labelRoom = next;
				this.fixingRoom = true;
				try {
					this.relayout(false);
				} finally {
					this.fixingRoom = false;
				}
				return;
			}
		}
		// ── связи ──
		const hidden = (t: string) => this.view.hidden.some((h) => sameName(h, t));
		const pairCount = new Map<string, number>();
		const pairIndex = new Map<SLink, number>();
		for (const ld of this.linkDraws) {
			if (!ld.l.to) continue;
			const k = [ld.l.owner.id, ld.l.to.id].sort((a, b) => a - b).join(":");
			pairIndex.set(ld.l, pairCount.get(k) ?? 0);
			pairCount.set(k, (pairCount.get(k) ?? 0) + 1);
		}
		const doc = this.doc!;
		for (const ld of this.linkDraws) {
			const l = ld.l;
			ld.arrows = [];
			const on = !!l.to && !hidden(l.type);
			if (ld.label) ld.label.style.display = on ? "" : "none";
			if (!on || !l.to) continue;
			const A = this.anchorEntry(l.owner, anchorOf);
			const B = this.anchorEntry(l.to, anchorOf);
			if (!A || !B) continue;
			const rel = relOf(doc.relTypes, l.type);
			const k = [l.owner.id, l.to.id].sort((a, b) => a - b).join(":");
			const many = pairCount.get(k) ?? 1;
			const idx = pairIndex.get(l) ?? 0;
			// несколько связей между одной парой — веером
			let bend = many > 1 ? (idx - (many - 1) / 2) * this.unit * 1.4 : 0;
			if (l.owner.id > l.to.id) bend = -bend;
			const mx = (A.cx + B.cx) / 2;
			const my = (A.cy + B.cy) / 2;
			const dist = Math.hypot(B.cx - A.cx, B.cy - A.cy) || 1;
			const nx = -(B.cy - A.cy) / dist;
			const ny = (B.cx - A.cx) / dist;
			const c = bend ? { x: mx + nx * bend * 2, y: my + ny * bend * 2 } : null;
			const a = edgeOf(A, c?.x ?? B.cx, c?.y ?? B.cy, 3);
			const b = edgeOf(B, c?.x ?? A.cx, c?.y ?? A.cy, 3);
			ld.a = a;
			ld.b = b;
			ld.c = c;
			ld.m = c ? { x: 0.25 * a.x + 0.5 * c.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * c.y + 0.25 * b.y } : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
			const w = lineWidth(rel.width);
			const color = strokeColor(rel.color);
			const p = ld.path;
			p.setAttribute("d", c ? `M${a.x.toFixed(1)} ${a.y.toFixed(1)}Q${c.x.toFixed(1)} ${c.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}` : `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
			p.style.stroke = color;
			p.style.strokeWidth = `${w}px`;
			const dash = dashOf(rel.pattern, w);
			if (dash) p.style.strokeDasharray = dash;
			else p.style.removeProperty("stroke-dasharray");
			svg.appendChild(p);
			const arrowAt = (tip: { x: number; y: number }, from: { x: number; y: number }) => {
				const ang = Math.atan2(tip.y - from.y, tip.x - from.x);
				const s = 5 + w * 2.2;
				const pa = { x: tip.x - Math.cos(ang - 0.42) * s, y: tip.y - Math.sin(ang - 0.42) * s };
				const pb = { x: tip.x - Math.cos(ang + 0.42) * s, y: tip.y - Math.sin(ang + 0.42) * s };
				const ar = d.createElementNS(SVG_NS, "path") as SVGPathElement;
				ar.classList.add("mappa-sch-arrow");
				ar.dataset.id = String(l.id);
				ar.setAttribute("d", `M${tip.x.toFixed(1)} ${tip.y.toFixed(1)}L${pa.x.toFixed(1)} ${pa.y.toFixed(1)}L${pb.x.toFixed(1)} ${pb.y.toFixed(1)}Z`);
				ar.style.fill = color;
				svg.appendChild(ar);
				ld.arrows.push(ar);
			};
			if (rel.arrow === "end" || rel.arrow === "both") arrowAt(b, c ?? a);
			if (rel.arrow === "both") arrowAt(a, c ?? b);
			if (ld.label) {
				const lw = ld.label.offsetWidth || 40;
				const lh = ld.label.offsetHeight || 16;
				ld.label.style.left = `${Math.round(ld.m.x - lw / 2)}px`;
				ld.label.style.top = `${Math.round(ld.m.y - lh / 2)}px`;
			}
		}
		// ── маршрут: молния по шагам ──
		const route = this.view.route;
		if (route && route.ids.length > 1) {
			const k = Math.min(route.step, route.ids.length - 1);
			for (let i = 0; i < k; i++) {
				const A = this.nodes.get(route.ids[i]);
				const B = this.nodes.get(route.ids[i + 1]);
				if (!A || !B) continue;
				const a = edgeOf(A, B.cx, B.cy, 5);
				const b = edgeOf(B, A.cx, A.cy, 5);
				const p = d.createElementNS(SVG_NS, "path") as SVGPathElement;
				p.classList.add("mappa-sch-route");
				p.setAttribute("d", `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
				svg.appendChild(p);
				const ang = Math.atan2(b.y - a.y, b.x - a.x);
				const s = 11;
				const ar = d.createElementNS(SVG_NS, "path") as SVGPathElement;
				ar.classList.add("mappa-sch-route-arrow");
				ar.setAttribute("d", `M${b.x.toFixed(1)} ${b.y.toFixed(1)}L${(b.x - Math.cos(ang - 0.45) * s).toFixed(1)} ${(b.y - Math.sin(ang - 0.45) * s).toFixed(1)}L${(b.x - Math.cos(ang + 0.45) * s).toFixed(1)} ${(b.y - Math.sin(ang + 0.45) * s).toFixed(1)}Z`);
				svg.appendChild(ar);
			}
		}
		// ── нити к прикреплённому на полях ──
		if (this.view.attachments) {
			for (const e of this.atts.values()) {
				if (!e.shown) continue;
				const o = e.owner;
				let from: { x: number; y: number };
				const tx = e.side > 0 ? e.x + ox : e.x + e.w + ox;
				const ty = e.y + e.h / 2 + oy;
				if ("owner" in o) {
					const ld = this.linkDraws.find((x) => x.l === o);
					from = ld && ld.l.to ? ld.m : { x: anchorOf(o).x + ox, y: anchorOf(o).y + oy };
				} else if (o.kind === "node") {
					const ne = this.nodes.get(o.id);
					from = ne ? edgeOf(ne, tx, ty, 2) : { x: anchorOf(o).x + ox, y: anchorOf(o).y + oy };
				} else {
					const ad = this.areaDraws.find((x) => x.it === o);
					const pts = ad?.pts ?? [];
					from = pts.length ? pts.reduce((best, q) => (e.side > 0 ? (q.x > best.x ? q : best) : q.x < best.x ? q : best), pts[0]) : { x: anchorOf(o).x + ox, y: anchorOf(o).y + oy };
				}
				const mid = (from.x + tx) / 2;
				const p = d.createElementNS(SVG_NS, "path") as SVGPathElement;
				p.classList.add("mappa-sch-branch");
				p.dataset.id = String(e.node.id);
				const tone = toneOfOwner(o);
				p.style.stroke = tone ? toneVar(tone) : "var(--mappa-c5)";
				p.setAttribute("d", `M${from.x.toFixed(1)} ${from.y.toFixed(1)}C${mid.toFixed(1)} ${from.y.toFixed(1)} ${mid.toFixed(1)} ${ty.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`);
				svg.appendChild(p);
			}
		}
		this.drawFolds(anchorOf);
		this.applyView();
	}

	/** «−» у начала веток прикреплённого (видно у выбранного), «+N» у свёрнутого — всегда */
	private drawFolds(anchorOf: (o: SItem | SLink) => { x: number; y: number }) {
		const keep = new Set<number>();
		if (this.opts.interactive && this.view.attachments && this.model) {
			const m = this.model;
			const hiddenType = (t: string) => this.view.hidden.some((h) => sameName(h, t));
			const owners: (SItem | SLink)[] = [...m.nodes, ...m.areas, ...m.links].filter((o) => o.attachments.length);
			for (const o of owners) {
				if ("owner" in o ? hiddenType(o.type ?? "") || !o.to : o.kind === "area" && !this.areaVisible(o)) continue;
				const a = anchorOf(o);
				const side: 1 | -1 = a.x < this.midX - 1 ? -1 : 1;
				let at: { x: number; y: number } | null = null;
				if ("owner" in o) {
					const ld = this.linkDraws.find((x) => x.l === o);
					at = ld ? ld.m : null;
				} else if (o.kind === "node") {
					const ne = this.nodes.get(o.id);
					at = ne ? edgeOf(ne, ne.cx + side * 10000, ne.cy, 2) : null;
				} else {
					const pts = this.areaDraws.find((x) => x.it === o)?.pts ?? [];
					at = pts.length ? pts.reduce((best, q) => (side > 0 ? (q.x > best.x ? q : best) : q.x < best.x ? q : best), pts[0]) : null;
				}
				if (!at) continue;
				keep.add(o.id);
				let el = this.foldEls.get(o.id);
				if (!el) {
					el = this.stage.ownerDocument.createElement("div");
					el.className = "mappa-sch-fold";
					el.dataset.owner = String(o.id);
					el.style.setProperty("--mappa-k", this.foldK);
					this.stage.appendChild(el);
					this.foldEls.set(o.id, el);
				}
				const folded = this.folded.has(o.id);
				const n = o.attachments.length;
				el.textContent = folded ? `+${n}` : "−";
				el.classList.toggle("is-folded", folded);
				el.dataset.side = side > 0 ? "right" : "left";
				el.title = folded ? `Развернуть прикреплённое (${n})` : "Свернуть прикреплённое";
				el.setAttribute("aria-label", el.title);
				el.style.left = `${at.x.toFixed(1)}px`;
				el.style.top = `${at.y.toFixed(1)}px`;
			}
		}
		for (const [id, el] of this.foldEls)
			if (!keep.has(id)) {
				el.remove();
				this.foldEls.delete(id);
			}
	}

	/** свернуть или развернуть прикреплённое владельца; true — теперь свёрнуто */
	toggleFold(ownerId: number): boolean {
		const now = !this.folded.has(ownerId);
		if (now) this.folded.add(ownerId);
		else this.folded.delete(ownerId);
		this.relayout(false);
		return now;
	}

	isFolded(ownerId: number): boolean {
		return this.folded.has(ownerId);
	}

	/** узел для конца связи; у области — её подпись */
	private anchorEntry(it: SItem, anchorOf: (o: SItem | SLink) => { x: number; y: number }): { cx: number; cy: number; w: number; h: number; round: boolean } | null {
		if (it.kind === "node") return this.nodes.get(it.id) ?? null;
		const ad = this.areaDraws.find((a) => a.it === it);
		if (ad && ad.label.style.display !== "none" && ad.pts.length) {
			const w = ad.label.offsetWidth || 60;
			const h = ad.label.offsetHeight || 16;
			return { cx: ad.lx + w / 2, cy: ad.ly + h / 2, w, h, round: false };
		}
		const a = anchorOf(it);
		return { cx: a.x + this.originX, cy: a.y + this.originY, w: 8, h: 8, round: true };
	}

	// ── что видно ──

	private sameLens(a: string | null, b: string | null): boolean {
		return !!a && !!b && sameName(a, b);
	}

	/** область видна: без линзы — всегда; с линзой — в своей линзе (или во второй, контуром); «Все» — все */
	areaVisible(a: SArea): boolean {
		if (!a.lens) return true;
		if (!this.view.lens && !this.view.lens2) return true;
		return this.sameLens(a.lens, this.view.lens) || this.sameLens(a.lens, this.view.lens2);
	}

	/** только контуром: вторая линза или «Все» */
	private areaGhost(a: SArea): boolean {
		if (!a.lens) return false;
		if (this.sameLens(a.lens, this.view.lens)) return false;
		return true;
	}

	/** классы по выбору, линзе, маршруту и близости — без перестройки */
	private applyView() {
		const m = this.model;
		if (!m) return;
		const st = this.stage;
		st.classList.toggle("lod-far", this.detail === "far");
		st.classList.toggle("lod-near", this.detail === "near");
		st.classList.toggle("has-lens", !!this.view.lens);
		const primary = this.sel.primary;
		const pItem = primary !== null ? m.byId.get(primary) ?? null : null;
		// узлы: цвет линзы, выбор, маршрут, поле вблизи
		const lensTone = new Map<number, string>();
		if (this.view.lens) {
			for (const a of m.areas) {
				if (!this.sameLens(a.lens, this.view.lens)) continue;
				for (const n of membersOf(m, a)) if (!lensTone.has(n.id)) lensTone.set(n.id, a.tone ? toneVar(a.tone) : "var(--mappa-muted)");
			}
		}
		const route = this.view.route;
		const routeAt = new Map<number, number>();
		if (route) route.ids.slice(0, route.step + 1).forEach((id, i) => routeAt.set(id, i));
		const field = this.view.field;
		const d = st.ownerDocument;
		for (const e of this.nodes.values()) {
			const el = e.el;
			const lt = lensTone.get(e.it.id);
			el.classList.toggle("is-lens", !!lt);
			if (lt) el.style.setProperty("--mappa-lens", lt);
			else el.style.removeProperty("--mappa-lens");
			el.classList.toggle("is-selected", this.sel.ids.has(e.it.id));
			el.classList.toggle("is-drop-target", this.targetId === e.it.id);
			const r = routeAt.get(e.it.id);
			el.classList.toggle("is-route", r !== undefined);
			el.classList.toggle("is-route-now", !!route && r === Math.min(route.step, route.ids.length - 1));
			let step = el.querySelector<HTMLElement>(":scope > .mappa-sch-step");
			if (r !== undefined) {
				if (!step) {
					step = d.createElement("span");
					step.className = "mappa-sch-step";
					el.appendChild(step);
				}
				step.textContent = String(r + 1);
			} else step?.remove();
			const ab = el.querySelector<HTMLElement>(":scope > .mappa-sch-abbr");
			if (ab) ab.textContent = abbrOf(e.it, this.view.far);
			let fv = el.querySelector<HTMLElement>(":scope > .mappa-sch-field");
			const value = field ? fieldValue(e.it, field) : "";
			if (value) {
				if (!fv) {
					fv = d.createElement("span");
					fv.className = "mappa-sch-field";
					el.appendChild(fv);
				}
				fv.textContent = value;
			} else fv?.remove();
		}
		// связи: у выбранного — яркие, остальные тише
		const hotLink = (l: SLink): boolean => {
			if (!pItem) return false;
			if (pItem === l) return true;
			if ("owner" in pItem) return false;
			return l.owner === pItem || l.to === pItem || (this.sel.ids.has(l.owner.id) && !!l.to && this.sel.ids.has(l.to.id));
		};
		const anySel = !!pItem;
		const routePairs = new Set<string>();
		if (route) for (let i = 0; i < Math.min(route.step, route.ids.length - 1); i++) routePairs.add([route.ids[i], route.ids[i + 1]].sort((a, b) => a - b).join(":"));
		for (const ld of this.linkDraws) {
			const hot = hotLink(ld.l);
			const onRoute = !!ld.l.to && routePairs.has([ld.l.owner.id, ld.l.to.id].sort((a, b) => a - b).join(":"));
			ld.path.classList.toggle("is-hot", hot);
			ld.path.classList.toggle("is-dim", anySel && !hot);
			ld.path.classList.toggle("is-selected", pItem === ld.l);
			ld.path.classList.toggle("is-route", onRoute);
			for (const a of ld.arrows) {
				a.classList.toggle("is-hot", hot);
				a.classList.toggle("is-dim", anySel && !hot);
			}
			if (ld.label) {
				ld.label.classList.toggle("is-hot", hot);
				ld.label.classList.toggle("is-selected", pItem === ld.l);
			}
		}
		for (const a of this.areaDraws) {
			const selected = pItem === a.it;
			a.label.classList.toggle("is-selected", selected);
			a.path?.classList.toggle("is-selected", selected);
		}
		for (const e of this.atts.values()) e.el.classList.toggle("is-selected", this.sel.ids.has(e.node.id) || primary === e.node.id);
		// «−» — у выбранного владельца и когда выбрано его прикреплённое
		const near = new Set<number>(this.sel.ids);
		if (primary !== null) near.add(primary);
		for (const e of this.atts.values()) if (near.has(e.node.id)) near.add(e.owner.id);
		for (const [id, el] of this.foldEls) el.classList.toggle("is-near", near.has(id));
	}

	setSelection(ids: Iterable<number>, primary: number | null) {
		this.sel = { ids: new Set(ids), primary };
		this.applyView();
	}

	/** узел под пальцем при протяжке связи — подсвечен */
	setTarget(id: number | null) {
		if (this.targetId === id) return;
		this.targetId = id;
		this.applyView();
	}

	/** масштаб поменялся: издали — буквы, вблизи — поля и подписи связей */
	setScale(scale: number) {
		const d = detailAt(scale);
		if (d === this.detail) return;
		this.detail = d;
		this.applyView();
	}

	/** «−» и «+N» у прикреплённого — одного размера на экране при любом масштабе. Множитель ставится им самим:
	 *  на весь лист он заставлял бы каждый кадр щипка пересчитывать стиль всех карточек — и карт в окнах доски */
	setFoldScale(k: string) {
		if (k === this.foldK) return;
		this.foldK = k;
		for (const f of this.foldEls.values()) f.style.setProperty("--mappa-k", k);
	}

	get detailNow(): Detail {
		return this.detail;
	}

	// ── перетаскивание ──

	/** тянут узлы: начало координат стоит, пока не отпустили */
	beginMove() {
		this.holdOrigin = true;
	}

	/** узлы на новых местах (поменяли pos у их пунктов) — перерисовать без перемера */
	moved() {
		this.relayout(false);
	}

	/** отпустили: лист снова по размеру схемы */
	endMove() {
		this.holdOrigin = false;
		this.relayout(false);
	}

	// ── где что ──

	elementOf(id: number): HTMLElement | null {
		return this.nodes.get(id)?.el ?? this.atts.get(id)?.el ?? this.areaDraws.find((a) => a.it.id === id)?.label ?? this.linkDraws.find((l) => l.l.id === id)?.label ?? null;
	}

	/** прямоугольник узла или карточки на холсте */
	rectOf(id: number): Rect | null {
		const n = this.nodes.get(id);
		if (n) return { x: n.cx - n.w / 2, y: n.cy - n.h / 2, w: n.w, h: n.h };
		const a = this.atts.get(id);
		if (a) return { x: a.x + this.originX, y: a.y + this.originY, w: a.w, h: a.h };
		const ar = this.areaDraws.find((x) => x.it.id === id);
		if (ar && ar.pts.length) {
			const xs = ar.pts.map((p) => p.x);
			const ys = ar.pts.map((p) => p.y);
			return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
		}
		const ld = this.linkDraws.find((x) => x.l.id === id);
		if (ld && ld.l.to) return { x: ld.m.x - 8, y: ld.m.y - 8, w: 16, h: 16 };
		return null;
	}

	centerOf(id: number): { x: number; y: number } | null {
		const r = this.rectOf(id);
		return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null;
	}

	/** точка холста → координаты схемы */
	toSchema(x: number, y: number): { x: number; y: number } {
		return { x: x - this.originX, y: y - this.originY };
	}

	/** узел под точкой холста (с запасом для пальца) */
	nodeAt(x: number, y: number, slop = 6, skip?: (n: SNode) => boolean): SNode | null {
		let best: SNode | null = null;
		let bd = Infinity;
		for (const e of this.nodes.values()) {
			if (skip?.(e.it)) continue;
			const dx = Math.max(Math.abs(x - e.cx) - e.w / 2, 0);
			const dy = Math.max(Math.abs(y - e.cy) - e.h / 2, 0);
			const dd = dx + dy;
			if (dd <= slop && dd < bd) {
				bd = dd;
				best = e.it;
			}
		}
		return best;
	}

	/** что можно выбрать стрелками (1.0): узлы и видимое прикреплённое — id и место на холсте */
	reachable(): { id: number; r: Rect }[] {
		const out: { id: number; r: Rect }[] = [];
		for (const [id, e] of this.nodes) out.push({ id, r: { x: e.cx - e.w / 2, y: e.cy - e.h / 2, w: e.w, h: e.h } });
		if (this.view.attachments)
			for (const [id, e] of this.atts) if (e.shown !== false) out.push({ id, r: { x: e.x + this.originX, y: e.y + this.originY, w: e.w, h: e.h } });
		return out;
	}

	/** карточка прикреплённого под точкой */
	attAt(x: number, y: number, slop = 4): MapNode | null {
		if (!this.view.attachments) return null;
		for (const e of this.atts.values()) {
			if (e.shown === false) continue;
			const ex = e.x + this.originX;
			const ey = e.y + this.originY;
			if (x >= ex - slop && x <= ex + e.w + slop && y >= ey - slop && y <= ey + e.h + slop) return e.node;
		}
		return null;
	}

	/** владелец прикреплённого */
	ownerOfAtt(id: number): SItem | SLink | null {
		return this.atts.get(id)?.owner ?? null;
	}

	/** связь под точкой (у линии или у подписи) */
	linkAt(x: number, y: number, slop = 10): SLink | null {
		let best: SLink | null = null;
		let bd = Infinity;
		for (const ld of this.linkDraws) {
			if (!ld.l.to || ld.path.parentNode !== this.links) continue;
			let dd: number;
			if (ld.c) {
				// кривая: по нескольким отрезкам
				dd = Infinity;
				let prev = ld.a;
				for (let k = 1; k <= 8; k++) {
					const t = k / 8;
					const q = { x: (1 - t) * (1 - t) * ld.a.x + 2 * (1 - t) * t * ld.c.x + t * t * ld.b.x, y: (1 - t) * (1 - t) * ld.a.y + 2 * (1 - t) * t * ld.c.y + t * t * ld.b.y };
					dd = Math.min(dd, segDist(x, y, prev, q));
					prev = q;
				}
			} else dd = segDist(x, y, ld.a, ld.b);
			const lab = ld.label;
			if (lab && lab.style.display !== "none" && getComputedStyle(lab).visibility !== "hidden") {
				const lx = parseFloat(lab.style.left);
				const ly = parseFloat(lab.style.top);
				if (x >= lx - 4 && x <= lx + lab.offsetWidth + 4 && y >= ly - 4 && y <= ly + lab.offsetHeight + 4) dd = 0;
			}
			if (dd <= slop && dd < bd) {
				bd = dd;
				best = ld.l;
			}
		}
		return best;
	}

	/** область под точкой: по подписи */
	areaAt(x: number, y: number, slop = 6): SArea | null {
		for (const a of this.areaDraws) {
			if (a.label.style.display === "none") continue;
			const w = a.label.offsetWidth;
			const h = a.label.offsetHeight;
			if (x >= a.lx - slop && x <= a.lx + w + slop && y >= a.ly - slop && y <= a.ly + h + slop) return a.it;
		}
		return null;
	}

	/** узлы внутри многоугольника (координаты холста) */
	nodesIn(poly: { x: number; y: number }[]): SNode[] {
		return [...this.nodes.values()].filter((e) => inPolygon(e.cx, e.cy, poly)).map((e) => e.it);
	}

	/** узлы внутри прямоугольника */
	nodesInRect(r: Rect): SNode[] {
		return [...this.nodes.values()].filter((e) => e.cx >= r.x && e.cx <= r.x + r.w && e.cy >= r.y && e.cy <= r.y + r.h).map((e) => e.it);
	}

	/** все узлы на холсте: середина и размер (для направляющих при переносе) */
	nodeBoxes(): { id: number; cx: number; cy: number; w: number; h: number }[] {
		return [...this.nodes.values()].map((e) => ({ id: e.it.id, cx: e.cx, cy: e.cy, w: e.w, h: e.h }));
	}

	/** все видимые карточки (узлы и прикреплённое) — для плашек нитей */
	cardRects(): Rect[] {
		const out: Rect[] = [];
		for (const e of this.nodes.values()) out.push({ x: e.cx - e.w / 2, y: e.cy - e.h / 2, w: e.w, h: e.h });
		if (this.view.attachments) for (const e of this.atts.values()) if (e.shown !== false) out.push({ x: e.x + this.originX, y: e.y + this.originY, w: e.w, h: e.h });
		return out;
	}

	afterFonts(cb: () => void) {
		const fonts = this.stage.ownerDocument.fonts;
		if (!fonts || fonts.status !== "loading") return;
		void fonts.ready.then(cb);
	}

	/** окна заметок могли поменяться — начало заметки заново */
	refreshWindows() {
		if (!this.opts.fillWindow) return;
		const refill = (el: HTMLElement, text: string) => {
			const body = el.querySelector<HTMLElement>(":scope > .mappa-win-body");
			const emb = soleEmbed(text);
			// окно, которое правят прямо на доске, не перерисовывать: там курсор (0.7.2, 0.10)
			if (body?.classList.contains("is-live")) return;
			if (body && emb && !el.classList.contains("is-missing")) this.opts.fillWindow!(body, emb.target);
		};
		for (const e of this.nodes.values()) if (e.kind === "window") refill(e.el, e.it.node.text);
		for (const e of this.atts.values()) if (e.kind === "window") refill(e.el, e.node.text);
	}

	hasEmbeds(): boolean {
		for (const e of this.nodes.values()) if (e.kind || e.source) return true;
		for (const e of this.atts.values()) if (e.kind || e.source) return true;
		return false;
	}

	/** что за источник у узла или прикреплённого (0.12); null — не источник */
	sourceOf(id: number): SourceInfo | null {
		return this.nodes.get(id)?.source ?? this.atts.get(id)?.source ?? null;
	}

	kindOf(id: number): "window" | "picture" | null {
		return this.nodes.get(id)?.kind ?? this.atts.get(id)?.kind ?? null;
	}
}

/** цвет того, к чему прикреплено: узел или область — свой, связь — нет */
function toneOfOwner(o: SItem | SLink): Tone | null {
	return "owner" in o ? null : o.tone;
}

/** холст карты или схемы — то, что нужно вклейке, дашборду и «Картинкой» */
export function isSchemaDoc(doc: MapDoc | null | undefined): boolean {
	return isPlaced(doc?.kind);
}

export type { CanvasOptions };
