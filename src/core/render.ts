// Отрисовка карты: карточки — блоки HTML поверх одного SVG с плавными ветками.
// Холст ничего не знает об Obsidian: его используют и вклейка в заметке, и правка во весь экран.

import { InlineContext, renderInline, wikilinksOf } from "./inline";
import { LNode, layoutMap } from "./layout";
import { MapDoc, MapNode } from "./model";

const SVG_NS = "http://www.w3.org/2000/svg";
export const BRANCH_COLORS = 6;

/** дверь: мысль ведёт в отдельное древо — заметку со своей картой */
export interface DoorInfo {
	/** сколько мыслей в том древе */
	count: number;
	/** центр того древа */
	title: string;
}

export interface CanvasOptions extends InlineContext {
	/** значки свёртки и выбор карточек (правка); во вклейке — false */
	interactive: boolean;
	/** ведёт ли ссылка [[…]] в отдельное древо */
	doorOf?: (target: string) => DoorInfo | null;
}

const DOOR_ICON = ["M1.5 4.5h9v8h-9z", "M4.5 4.5v-3h9v8h-3"];

/** значок двери: колода из двух листов — за карточкой лежит целое древо */
export function doorIcon(d: Document, size = 11): SVGSVGElement {
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 15 14");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(Math.round((size * 14) / 15)));
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-door-icon");
	for (const dd of DOOR_ICON) {
		const p = d.createElementNS(SVG_NS, "path");
		p.setAttribute("d", dd);
		svg.appendChild(p);
	}
	return svg;
}

/** первая ссылка мысли, которая ведёт в отдельное древо */
export function doorOfText(text: string, doorOf: CanvasOptions["doorOf"]): { target: string; info: DoorInfo } | null {
	if (!doorOf) return null;
	for (const l of wikilinksOf(text)) {
		const info = doorOf(l.target);
		if (info) return { target: l.target, info };
	}
	return null;
}

interface Entry {
	node: MapNode;
	el: HTMLElement;
	ln: LNode;
}

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export function branchColor(node: MapNode): string {
	const b = node.branch;
	if (!b) return "var(--mappa-ink)";
	return `var(--mappa-c${(b.index % BRANCH_COLORS) + 1})`;
}

export class MapCanvas {
	readonly stage: HTMLElement;
	private readonly svg: SVGSVGElement;
	private entries = new Map<number, Entry>();
	private rootLn: LNode | null = null;
	doc: MapDoc | null = null;
	width = 0;
	height = 0;
	/** где центр карты на холсте — чтобы вид не прыгал, когда карта растёт влево или вверх */
	originX = 0;
	originY = 0;
	unit = 16;
	/** выбранная карточка подсвечивается (правка) */
	selectedId: number | null = null;

	constructor(
		parent: HTMLElement,
		private readonly opts: CanvasOptions,
	) {
		const d = parent.ownerDocument;
		this.stage = d.createElement("div");
		this.stage.className = "mappa-stage";
		this.svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
		this.svg.classList.add("mappa-links");
		this.svg.setAttribute("aria-hidden", "true");
		this.stage.appendChild(this.svg);
		parent.appendChild(this.stage);
	}

	setDoc(doc: MapDoc): boolean {
		this.doc = doc;
		return this.rebuild();
	}

	/** пересобрать карточки (поменялась структура) и разложить; false — холст ещё не на экране */
	rebuild(): boolean {
		for (const e of this.entries.values()) e.el.remove();
		this.entries.clear();
		this.rootLn = null;
		if (!this.doc) return false;
		const build = (node: MapNode): LNode => {
			const el = this.stage.ownerDocument.createElement("div");
			this.stage.appendChild(el);
			const ln: LNode = {
				id: node.id,
				depth: node.depth,
				w: 0,
				h: 0,
				children: [],
				pos: node.pos,
				flag: node.parent?.isRoot ? node.side : null,
				cx: 0,
				cy: 0,
				x: 0,
				y: 0,
				side: 0,
			};
			this.entries.set(node.id, { node, el, ln });
			this.fill(el, node);
			if (!node.collapsed) ln.children = node.children.map(build);
			return ln;
		};
		this.rootLn = build(this.doc.root);
		return this.relayout();
	}

	private fill(el: HTMLElement, node: MapNode) {
		const depth = node.depth;
		el.className = "mappa-node " + (depth === 0 ? "is-root" : depth === 1 ? "is-l1" : "is-deep");
		el.dataset.id = String(node.id);
		el.dataset.depth = String(depth);
		el.style.setProperty("--mappa-branch", branchColor(node));
		if (depth === 0 && this.doc?.virtual) el.classList.add("is-virtual");
		if (node.task !== null) el.classList.add("is-task");
		if (node.task !== null && node.task !== " ") el.classList.add("is-done");
		if (node.children.length) el.classList.add("has-children");
		if (node.collapsed && node.children.length) el.classList.add("is-collapsed");
		if (node.pos) el.classList.add("is-placed");
		if (node.id === this.selectedId) el.classList.add("is-selected");
		while (el.firstChild) el.removeChild(el.firstChild);
		const d = el.ownerDocument;
		if (node.task !== null) {
			const c = d.createElement("span");
			c.className = "mappa-check";
			c.dataset.task = node.task;
			el.appendChild(c);
		}
		const t = d.createElement("span");
		t.className = "mappa-text";
		const text = depth === 0 && this.doc?.virtual ? this.doc.title : node.text;
		if (text.trim()) renderInline(t, text, this.opts);
		else {
			t.classList.add("is-empty");
			t.textContent = " ";
		}
		el.appendChild(t);
		delete el.dataset.door;
		const door = depth > 0 ? doorOfText(node.text, this.opts.doorOf) : null;
		if (door) {
			el.classList.add("is-door");
			el.dataset.door = door.target;
			const b = d.createElement("span");
			b.className = "mappa-door";
			b.appendChild(doorIcon(d));
			b.appendChild(d.createTextNode(String(door.info.count)));
			const label = `Войти в древо «${door.info.title}» · ${door.info.count}`;
			b.setAttribute("aria-label", label);
			b.title = label;
			el.appendChild(b);
		}
		if (depth > 0 && node.children.length && (this.opts.interactive || node.collapsed)) {
			const f = d.createElement("span");
			f.className = "mappa-fold";
			f.textContent = node.collapsed ? `+${node.countDescendants()}` : "−";
			f.setAttribute("aria-label", node.collapsed ? "Развернуть ветку" : "Свернуть ветку");
			el.appendChild(f);
		}
	}

	/** обновить одну карточку без пересборки всей карты */
	refreshNode(node: MapNode) {
		const e = this.entries.get(node.id);
		if (!e) return;
		this.fill(e.el, node);
		e.ln.pos = node.pos;
		e.ln.flag = node.parent?.isRoot ? node.side : null;
		if (e.ln.side) e.el.dataset.side = e.ln.side > 0 ? "right" : "left";
	}

	setSelected(id: number | null) {
		if (this.selectedId !== null) this.entries.get(this.selectedId)?.el.classList.remove("is-selected");
		this.selectedId = id;
		if (id !== null) this.entries.get(id)?.el.classList.add("is-selected");
	}

	/** пока карточку тянут: сдвиг её ветки от своего места (без замеров, каждый кадр) */
	setDrag(id: number, delta: { x: number; y: number } | null) {
		const e = this.entries.get(id);
		if (!e) return;
		e.ln.drag = delta;
		this.relayout(false);
	}

	/** заново разложить; measure — заново измерить карточки. false — холст скрыт и мерить нечего */
	relayout(measure = true): boolean {
		if (!this.rootLn) return false;
		if (measure) {
			const fs = parseFloat(getComputedStyle(this.stage).fontSize);
			this.unit = isFinite(fs) && fs > 0 ? fs : 16;
			let visible = false;
			for (const e of this.entries.values()) {
				e.ln.w = e.el.offsetWidth;
				e.ln.h = e.el.offsetHeight;
				if (e.ln.w > 0) visible = true;
			}
			if (!visible) return false;
		}
		const res = layoutMap(this.rootLn, { unit: this.unit, padding: Math.round(this.unit * 1.25) });
		this.width = res.width;
		this.height = res.height;
		this.originX = res.originX;
		this.originY = res.originY;
		for (const e of this.entries.values()) {
			e.el.style.left = `${e.ln.x}px`;
			e.el.style.top = `${e.ln.y}px`;
			if (e.ln.side) e.el.dataset.side = e.ln.side > 0 ? "right" : "left";
			else delete e.el.dataset.side;
		}
		this.stage.style.width = `${this.width}px`;
		this.stage.style.height = `${this.height}px`;
		this.drawLinks();
		return true;
	}

	private drawLinks() {
		while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
		this.svg.setAttribute("width", String(this.width));
		this.svg.setAttribute("height", String(this.height));
		this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
		const d = this.svg.ownerDocument;
		for (const e of this.entries.values()) {
			const p = e.ln;
			for (const c of p.children) {
				const child = this.entries.get(c.id)!;
				const right = c.side >= 0;
				const x0 = right ? p.x + p.w : p.x;
				const y0 = p.cy;
				const x1 = right ? c.x : c.x + c.w;
				const y1 = c.cy;
				const mx = (x0 + x1) / 2;
				const path = d.createElementNS(SVG_NS, "path");
				path.setAttribute("d", `M${x0} ${y0}C${mx} ${y0} ${mx} ${y1} ${x1} ${y1}`);
				const w = p.depth === 0 ? 3 : p.depth === 1 ? 2 : 1.5;
				path.setAttribute("style", `stroke:${branchColor(child.node)};stroke-width:${w}px`);
				this.svg.appendChild(path);
			}
		}
	}

	elementOf(id: number): HTMLElement | null {
		return this.entries.get(id)?.el ?? null;
	}

	rectOf(id: number): Rect | null {
		const e = this.entries.get(id);
		if (!e) return null;
		return { x: e.ln.x, y: e.ln.y, w: e.ln.w, h: e.ln.h };
	}

	/** центр карточки на холсте */
	centerOf(id: number): { x: number; y: number } | null {
		const e = this.entries.get(id);
		return e ? { x: e.ln.cx, y: e.ln.cy } : null;
	}

	/** с какой стороны от центра (родителя) стоит карточка: 1 — справа, -1 — слева, 0 — центр */
	sideOf(id: number): 1 | -1 | 0 {
		return this.entries.get(id)?.ln.side ?? 0;
	}

	/** карточка под точкой холста (с запасом в несколько px для пальца) */
	nodeAt(x: number, y: number, slop = 6, skip?: (n: MapNode) => boolean): MapNode | null {
		let best: MapNode | null = null;
		let bestDist = Infinity;
		for (const e of this.entries.values()) {
			if (skip?.(e.node)) continue;
			const { x: nx, y: ny, w, h } = e.ln;
			if (x < nx - slop || x > nx + w + slop || y < ny - slop || y > ny + h + slop) continue;
			const dx = Math.max(nx - x, 0, x - (nx + w));
			const dy = Math.max(ny - y, 0, y - (ny + h));
			const dist = dx + dy;
			if (dist < bestDist) {
				bestDist = dist;
				best = e.node;
			}
		}
		return best;
	}

	/** шрифты темы подгружаются, когда текст впервые на экране: перемерить после загрузки */
	afterFonts(cb: () => void) {
		const fonts = this.stage.ownerDocument.fonts;
		if (!fonts || fonts.status !== "loading") return;
		void fonts.ready.then(cb);
	}

	visibleNodes(): MapNode[] {
		return [...this.entries.values()].map((e) => e.node);
	}
}
