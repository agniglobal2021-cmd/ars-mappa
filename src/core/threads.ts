// Нити между мыслями (0.6.4): ссылка [[Карта#^id|✦]] в тексте карточки.
// В том же древе — тонкая дуга пунктиром со стрелкой (в обе стороны — ⇄, одна дуга со стрелками на концах).
// В другое древо — дуга к плашке у правого края экрана: «Магия · 3»; касание плашки — туда.
// У выбранной карточки её нити золотые, остальные тише. «Связи»: тихо / ярко / спрятать.
// Слой лежит поверх карты в координатах экрана: дуги и плашки не мельчают при щипке.
// Модуль не знает про Obsidian: что с чем связано, говорит хост.

export type ThreadMode = "quiet" | "bright" | "hidden";
export const THREAD_MODES: ThreadMode[] = ["quiet", "bright", "hidden"];
export const THREAD_MODE_LABEL: Record<ThreadMode, string> = { quiet: "тихо", bright: "ярко", hidden: "спрятаны" };

/** что с чем связано на открытой карте (id карточек — этой карты) */
export interface ThreadData {
	/** нити внутри древа: от карточки к карточке */
	inner: { from: number; to: number }[];
	/** нити в другие деревья (свои — "out") и из них сюда ("in") */
	outer: { node: number; key: string; tree: string; dir: "out" | "in"; go: () => void }[];
}

export interface ThreadView {
	/** прямоугольник карточки на экране (внутри слоя), null — карточки не видно */
	rectOf(id: number): { x: number; y: number; w: number; h: number } | null;
	element(id: number): HTMLElement | null;
	selected(): number | null;
	/** все видимые карточки на экране — плашки встают так, чтобы их не закрывать */
	cards(): { x: number; y: number; w: number; h: number }[];
}

const SVG_NS = "http://www.w3.org/2000/svg";
const PLAQUE_H = 30;
const PLAQUE_GAP = 6;

/** точка на краю прямоугольника по направлению к точке (tx, ty) */
function edge(r: { x: number; y: number; w: number; h: number }, tx: number, ty: number): { x: number; y: number } {
	const cx = r.x + r.w / 2;
	const cy = r.y + r.h / 2;
	const dx = tx - cx;
	const dy = ty - cy;
	if (!dx && !dy) return { x: cx, y: cy };
	const sx = dx ? r.w / 2 / Math.abs(dx) : Infinity;
	const sy = dy ? r.h / 2 / Math.abs(dy) : Infinity;
	const s = Math.min(sx, sy);
	return { x: cx + dx * s, y: cy + dy * s };
}

export class ThreadLayer {
	readonly el: HTMLElement;
	private readonly svg: SVGSVGElement;
	private readonly plaques: HTMLElement;
	private data: ThreadData = { inner: [], outer: [] };
	private mode: ThreadMode = "quiet";

	constructor(
		parent: HTMLElement,
		private readonly view: ThreadView,
	) {
		const d = parent.ownerDocument;
		this.el = d.createElement("div");
		this.el.className = "mappa-threads is-quiet";
		this.svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
		this.svg.classList.add("mappa-threads-svg");
		this.svg.setAttribute("aria-hidden", "true");
		const defs = d.createElementNS(SVG_NS, "defs");
		for (const [id, cls] of [
			["mappa-arrow", "is-plain"],
			["mappa-arrow-hot", "is-hot"],
		]) {
			const m = d.createElementNS(SVG_NS, "marker");
			m.setAttribute("id", id);
			m.setAttribute("viewBox", "0 0 10 10");
			m.setAttribute("refX", "9");
			m.setAttribute("refY", "5");
			m.setAttribute("markerWidth", "7");
			m.setAttribute("markerHeight", "7");
			m.setAttribute("orient", "auto-start-reverse");
			const p = d.createElementNS(SVG_NS, "path");
			p.setAttribute("d", "M0 1L9 5L0 9z");
			p.setAttribute("class", `mappa-thread-arrow ${cls}`);
			m.appendChild(p);
			defs.appendChild(m);
		}
		this.svg.appendChild(defs);
		this.el.appendChild(this.svg);
		this.plaques = d.createElement("div");
		this.plaques.className = "mappa-thread-plaques";
		this.el.appendChild(this.plaques);
		parent.appendChild(this.el);
	}

	get has(): boolean {
		return this.data.inner.length > 0 || this.data.outer.length > 0;
	}

	setData(data: ThreadData) {
		this.data = data;
	}

	setMode(mode: ThreadMode) {
		this.mode = mode;
		this.el.classList.toggle("is-quiet", mode === "quiet");
		this.el.classList.toggle("is-bright", mode === "bright");
		this.el.classList.toggle("is-hidden", mode === "hidden");
	}

	/** звёздочка у карточек, куда ведут нити (у своих нитей она уже есть) */
	private markIncoming() {
		const ids = new Set<number>();
		for (const t of this.data.inner) ids.add(t.to);
		for (const o of this.data.outer) if (o.dir === "in") ids.add(o.node);
		for (const id of ids) {
			const el = this.view.element(id);
			if (!el || el.querySelector(":scope > .mappa-thread-mark")) continue;
			const m = el.ownerDocument.createElement("span");
			m.className = "mappa-thread-mark is-in";
			m.textContent = "✦";
			m.setAttribute("aria-label", "Сюда ведёт нить");
			m.title = "Сюда ведёт нить";
			el.appendChild(m);
			el.classList.add("has-threads");
		}
	}

	/** нарисовать дуги и плашки по нынешним местам карточек */
	draw() {
		const d = this.el.ownerDocument;
		this.markIncoming();
		const svg = this.svg;
		while (svg.childNodes.length > 1) svg.removeChild(svg.lastChild!);
		this.plaques.replaceChildren();
		this.el.style.display = this.has ? "" : "none";
		if (!this.has || this.mode === "hidden") return;
		const w = this.el.clientWidth;
		const h = this.el.clientHeight;
		svg.setAttribute("width", String(w));
		svg.setAttribute("height", String(h));
		svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
		const sel = this.view.selected();
		const touches = (ids: number[]) => sel !== null && ids.includes(sel);
		const anyHot = sel !== null && (this.data.inner.some((t) => touches([t.from, t.to])) || this.data.outer.some((o) => o.node === sel));
		/** дуга; стрелка на конце (end) и/или в начале (start) */
		const path = (dd: string, hot: boolean, start: boolean, end: boolean) => {
			const p = d.createElementNS(SVG_NS, "path");
			p.setAttribute("d", dd);
			p.setAttribute("class", `mappa-thread${hot ? " is-hot" : anyHot ? " is-dim" : ""}`);
			const m = `url(#${hot ? "mappa-arrow-hot" : "mappa-arrow"})`;
			if (end) p.setAttribute("marker-end", m);
			if (start) p.setAttribute("marker-start", m);
			svg.appendChild(p);
		};

		// внутри древа: пара — одна дуга; если нити в обе стороны — стрелки на обоих концах
		const seen = new Set<string>();
		for (const t of this.data.inner) {
			if (t.from === t.to) continue;
			const key = t.from < t.to ? `${t.from}:${t.to}` : `${t.to}:${t.from}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const both = this.data.inner.some((x) => x.from === t.to && x.to === t.from);
			const a = this.view.rectOf(t.from);
			const b = this.view.rectOf(t.to);
			if (!a || !b) continue;
			const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
			const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
			const dist = Math.hypot(bc.x - ac.x, bc.y - ac.y) || 1;
			// изгиб — в сторону, вверх: дуга не ложится на линии веток
			let nx = -(bc.y - ac.y) / dist;
			let ny = (bc.x - ac.x) / dist;
			if (ny > 0) {
				nx = -nx;
				ny = -ny;
			}
			const bend = Math.min(90, dist * 0.3 + 18);
			const c = { x: (ac.x + bc.x) / 2 + nx * bend, y: (ac.y + bc.y) / 2 + ny * bend };
			const s = edge(a, c.x, c.y);
			const e = edge(b, c.x, c.y);
			path(`M${s.x.toFixed(1)} ${s.y.toFixed(1)}Q${c.x.toFixed(1)} ${c.y.toFixed(1)} ${e.x.toFixed(1)} ${e.y.toFixed(1)}`, touches([t.from, t.to]), both, true);
			// ⇄ — значок посередине дуги: связь в обе стороны
			if (both) {
				const mx = 0.25 * s.x + 0.5 * c.x + 0.25 * e.x;
				const my = 0.25 * s.y + 0.5 * c.y + 0.25 * e.y;
				const tx = d.createElementNS(SVG_NS, "text");
				tx.setAttribute("x", mx.toFixed(1));
				tx.setAttribute("y", my.toFixed(1));
				tx.setAttribute("class", `mappa-thread-both${touches([t.from, t.to]) ? " is-hot" : anyHot ? " is-dim" : ""}`);
				tx.textContent = "⇄";
				svg.appendChild(tx);
			}
		}

		// в другие деревья: плашка на дерево у правого края, по высоте — посередине своих карточек
		const groups = new Map<string, { tree: string; items: ThreadData["outer"]; ys: number[] }>();
		for (const o of this.data.outer) {
			const r = this.view.rectOf(o.node);
			let g = groups.get(o.key);
			if (!g) groups.set(o.key, (g = { tree: o.tree, items: [], ys: [] }));
			g.items.push(o);
			if (r) g.ys.push(r.y + r.h / 2);
		}
		const list = [...groups.values()].map((g) => ({ ...g, y: g.ys.length ? g.ys.reduce((s, v) => s + v, 0) / g.ys.length : h / 2 }));
		list.sort((a, b) => a.y - b.y);
		// плашки не налезают друг на друга, на кнопку «Связи» вверху, на карточки и не уходят за край
		const cards = this.view.cards();
		const PW = Math.min(170, w * 0.42);
		const covers = (y: number) => cards.some((r) => r.x + r.w > w - 8 - PW && r.y < y + PLAQUE_H / 2 + 4 && r.y + r.h > y - PLAQUE_H / 2 - 4);
		let floor = 48;
		for (const g of list) {
			const lo = floor + PLAQUE_H / 2;
			const hi = h - 8 - PLAQUE_H / 2;
			let y = Math.max(lo, Math.min(hi, g.y));
			if (covers(y)) {
				// ближайшее свободное место выше или ниже
				for (let k = 1; k < 60; k++) {
					const down = y + k * 8;
					const up = y - k * 8;
					if (down <= hi && !covers(down)) {
						y = down;
						break;
					}
					if (up >= lo && !covers(up)) {
						y = up;
						break;
					}
				}
			}
			g.y = y;
			floor = g.y + PLAQUE_H / 2 + PLAQUE_GAP;
		}
		for (const g of list) {
			const hot = sel !== null && g.items.some((o) => o.node === sel);
			const b = d.createElement("button");
			b.type = "button";
			b.className = `mappa-thread-plaque${hot ? " is-hot" : anyHot ? " is-dim" : ""}`;
			const n = new Set(g.items.map((o) => o.node)).size;
			b.textContent = `${g.tree} · ${n}`;
			b.title = `Нити в древо «${g.tree}» — перейти`;
			b.style.top = `${(g.y - PLAQUE_H / 2).toFixed(1)}px`;
			const go = g.items.find((o) => o.node === sel) ?? g.items[0];
			// своё касание: карта под плашкой ловит касания и гасит «click»
			let down: { id: number; x: number; y: number } | null = null;
			let fired = 0;
			const fire = () => {
				if (Date.now() - fired < 500) return;
				fired = Date.now();
				go.go();
			};
			b.addEventListener("pointerdown", (e) => {
				e.stopPropagation();
				down = { id: e.pointerId, x: e.clientX, y: e.clientY };
			});
			b.addEventListener("pointerup", (e) => {
				e.stopPropagation();
				const s = down;
				down = null;
				if (s && s.id === e.pointerId && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 12) fire();
			});
			for (const t of ["touchstart", "touchend", "mousedown"]) b.addEventListener(t, (e) => e.stopPropagation());
			b.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				fire();
			});
			this.plaques.appendChild(b);
			const pw = b.offsetWidth || 90;
			const px = w - 8 - pw;
			for (const o of g.items) {
				const r = this.view.rectOf(o.node);
				if (!r) continue;
				// от края карточки, обращённого к плашке (карточка может стоять и правее её левого края)
				const s = r.x + r.w < px - 4 ? { x: r.x + r.w, y: r.y + r.h / 2 } : edge(r, px, g.y);
				const mid = Math.max(s.x + 24, (s.x + px) / 2);
				const dd = `M${s.x.toFixed(1)} ${s.y.toFixed(1)}C${mid.toFixed(1)} ${s.y.toFixed(1)} ${mid.toFixed(1)} ${g.y.toFixed(1)} ${(px - 2).toFixed(1)} ${g.y.toFixed(1)}`;
				// своя нить — стрелка к плашке; чужая — стрелка к карточке
				path(dd, o.node === sel, o.dir === "in", o.dir === "out");
			}
		}
	}

	destroy() {
		this.el.remove();
	}
}
