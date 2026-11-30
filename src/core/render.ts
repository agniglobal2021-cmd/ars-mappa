// Отрисовка карты: узлы — блоки HTML поверх одного SVG с линиями-уступами.
// Холст ничего не знает об Obsidian: его используют и вклейка в заметке, и правка во весь экран.

import { InlineContext, renderInline } from "./inline";
import { LNode, gapX, layoutTree } from "./layout";
import { MapDoc, MapNode } from "./model";

const SVG_NS = "http://www.w3.org/2000/svg";
export const BRANCH_COLORS = 6;

export interface CanvasOptions extends InlineContext {
	/** значки свёртки и выбор узлов (правка); во вклейке — false */
	interactive: boolean;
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

/** где линия касается узла: у корня — середина, у остальных — середина подчёркивания */
function anchorY(ln: LNode): number {
	if (ln.depth === 0) return ln.y + ln.h / 2;
	return ln.y + ln.h - (ln.depth === 1 ? 1 : 0.5);
}

export class MapCanvas {
	readonly stage: HTMLElement;
	private readonly svg: SVGSVGElement;
	private entries = new Map<number, Entry>();
	private rootLn: LNode | null = null;
	doc: MapDoc | null = null;
	width = 0;
	height = 0;
	unit = 16;
	/** выбранный узел подсвечивается (правка) */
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

	/** пересобрать узлы (поменялась структура) и разложить; false — холст ещё не на экране */
	rebuild(): boolean {
		for (const e of this.entries.values()) e.el.remove();
		this.entries.clear();
		this.rootLn = null;
		if (!this.doc) return false;
		const build = (node: MapNode): LNode => {
			const el = this.stage.ownerDocument.createElement("div");
			this.stage.appendChild(el);
			const ln: LNode = { id: node.id, depth: node.depth, w: 0, h: 0, children: [], x: 0, y: 0, blockH: 0, childrenH: 0 };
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
		if (node.children.length && (this.opts.interactive || node.collapsed)) {
			const f = d.createElement("span");
			f.className = "mappa-fold";
			f.textContent = node.collapsed ? `+${node.countDescendants()}` : "−";
			f.setAttribute("aria-label", node.collapsed ? "Развернуть ветку" : "Свернуть ветку");
			el.appendChild(f);
		}
	}

	/** обновить один узел без пересборки всей карты */
	refreshNode(node: MapNode) {
		const e = this.entries.get(node.id);
		if (e) this.fill(e.el, node);
	}

	setSelected(id: number | null) {
		if (this.selectedId !== null) this.entries.get(this.selectedId)?.el.classList.remove("is-selected");
		this.selectedId = id;
		if (id !== null) this.entries.get(id)?.el.classList.add("is-selected");
	}

	/** заново измерить узлы и разложить; false — холст скрыт и мерить нечего */
	relayout(): boolean {
		if (!this.rootLn) return false;
		const fs = parseFloat(getComputedStyle(this.stage).fontSize);
		this.unit = isFinite(fs) && fs > 0 ? fs : 16;
		let visible = false;
		for (const e of this.entries.values()) {
			e.ln.w = e.el.offsetWidth;
			e.ln.h = e.el.offsetHeight;
			if (e.ln.w > 0) visible = true;
		}
		if (!visible) return false;
		const res = layoutTree(this.rootLn, { unit: this.unit, padding: Math.round(this.unit * 0.75) });
		this.width = res.width;
		this.height = res.height;
		for (const e of this.entries.values()) {
			e.el.style.left = `${e.ln.x}px`;
			e.el.style.top = `${e.ln.y}px`;
		}
		this.stage.style.width = `${this.width}px`;
		this.stage.style.height = `${this.height}px`;
		this.drawLinks();
		return true;
	}

	private path(d: string, color: string, width: number) {
		const p = this.svg.ownerDocument.createElementNS(SVG_NS, "path");
		p.setAttribute("d", d);
		p.setAttribute("style", `stroke:${color};stroke-width:${width}px`);
		this.svg.appendChild(p);
	}

	private drawLinks() {
		while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
		this.svg.setAttribute("width", String(this.width));
		this.svg.setAttribute("height", String(this.height));
		this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
		for (const e of this.entries.values()) {
			const p = e.ln;
			if (!p.children.length) continue;
			const px = p.x + p.w;
			const py = anchorY(p);
			const sx = Math.round((px + gapX(p.depth, this.unit) / 2) * 2) / 2;
			const ys = p.children.map(anchorY);
			const top = Math.min(py, ...ys);
			const bottom = Math.max(py, ...ys);
			const own = p.depth === 0 ? "var(--mappa-ink)" : branchColor(e.node);
			this.path(`M${px} ${py}H${sx}`, own, p.depth <= 1 ? 2 : 1);
			if (bottom - top > 0.5) this.path(`M${sx} ${top}V${bottom}`, own, p.depth === 0 ? 2 : 1);
			for (const c of p.children) {
				const child = this.entries.get(c.id)!;
				this.path(`M${sx} ${anchorY(c)}H${c.x}`, branchColor(child.node), p.depth === 0 ? 2 : 1);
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

	/** узел под точкой холста (с запасом в несколько px для пальца) */
	nodeAt(x: number, y: number, slop = 6): MapNode | null {
		let best: MapNode | null = null;
		let bestDist = Infinity;
		for (const e of this.entries.values()) {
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
