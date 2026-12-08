// «Показ» (1.0): карта, схема или доска по шагам во весь экран. Здесь — то, что общее у всех трёх:
// порядок шагов, кадр (куда смотреть и насколько крупно), плавный перелёт и управление: касание справа
// или свайп влево — дальше, касание слева или свайп вправо — назад; стрелки, пробел, Return, Esc;
// внизу — «‹», «3 / 12 · подпись», «›», «Закончить». Сами карточки показывают редакторы.

import { bindTap, el } from "./dom";
import { MapNode } from "./model";
import { Rect } from "./render";

// ── порядок шагов ──

/** древо — сверху вниз и вглубь: центр, первая ветка и всё под ней, вторая… Пояснения — вместе со своей
 *  мыслью, свёрнутое — не раскрывается (что спрятал, то и не показывается) */
export function mapShowOrder(root: MapNode, shown: (n: MapNode) => boolean = () => true): MapNode[] {
	const out: MapNode[] = [];
	const walk = (n: MapNode) => {
		if (!shown(n)) return;
		out.push(n);
		if (n.collapsed) return;
		for (const c of n.children) if (!c.isNote) walk(c);
	};
	walk(root);
	return out;
}

/** доска и схема без маршрута — как читают страницу: рядами сверху вниз, в ряду — слева направо.
 *  Ряд — то, что стоит серединой в полосе первого (самого верхнего) элемента ряда */
export function readingOrder<T extends { r: Rect }>(items: T[]): T[] {
	const sorted = [...items].sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x);
	const rows: T[][] = [];
	let row: T[] = [];
	let bottom = -Infinity;
	for (const it of sorted) {
		const cy = it.r.y + it.r.h / 2;
		if (row.length && cy <= bottom) row.push(it);
		else {
			if (row.length) rows.push(row);
			row = [it];
			bottom = it.r.y + it.r.h;
		}
	}
	if (row.length) rows.push(row);
	// в ряду — по столбцам, в столбце — сверху вниз
	return rows.flatMap((r) => r.sort((a, b) => Math.round(a.r.x / 60) - Math.round(b.r.x / 60) || a.r.y - b.r.y));
}

// ── кадр и перелёт ──

export interface View {
	tx: number;
	ty: number;
	scale: number;
}

/** поля кадра: снизу — место под панелью показа */
export const SHOW_PAD = { x: 40, top: 40, bottom: 96 };

/** вид, в котором прямоугольники (в координатах холста) — посередине экрана, крупно, но не крупнее max */
export function frameView(rects: Rect[], vw: number, vh: number, o: { min: number; max: number }): View | null {
	if (!rects.length || !vw || !vh) return null;
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (const r of rects) {
		x0 = Math.min(x0, r.x);
		y0 = Math.min(y0, r.y);
		x1 = Math.max(x1, r.x + r.w);
		y1 = Math.max(y1, r.y + r.h);
	}
	const w = Math.max(1, x1 - x0);
	const h = Math.max(1, y1 - y0);
	const room = { w: Math.max(40, vw - SHOW_PAD.x * 2), h: Math.max(40, vh - SHOW_PAD.top - SHOW_PAD.bottom) };
	const scale = Math.max(o.min, Math.min(o.max, room.w / w, room.h / h));
	const cx = (x0 + x1) / 2;
	const cy = (y0 + y1) / 2;
	return { scale, tx: vw / 2 - cx * scale, ty: SHOW_PAD.top + room.h / 2 - cy * scale };
}

/** плавный перелёт: масштаб — по степени, середина — по прямой (как «Выше» и двери); вернёт «остановить» */
export function flyView(from: View, to: View, ms: number, vw: number, vh: number, apply: (v: View) => void, alive: () => boolean): () => void {
	if (ms <= 0) {
		apply(to);
		return () => {};
	}
	const cx = vw / 2;
	const cy = vh / 2;
	const c0 = { x: (cx - from.tx) / from.scale, y: (cy - from.ty) / from.scale };
	const c1 = { x: (cx - to.tx) / to.scale, y: (cy - to.ty) / to.scale };
	const t0 = performance.now();
	let stop = false;
	const step = (now: number) => {
		if (stop || !alive()) return;
		const t = Math.min(1, (now - t0) / ms);
		const u = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
		const sc = from.scale * Math.pow(to.scale / from.scale, u);
		apply({ scale: sc, tx: cx - (c0.x + (c1.x - c0.x) * u) * sc, ty: cy - (c0.y + (c1.y - c0.y) * u) * sc });
		if (t < 1) requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
	return () => {
		stop = true;
	};
}

// ── управление ──

export interface ShowHost {
	/** показать шаг i (из total) */
	step(i: number): void;
	/** подпись шага — внизу */
	label(i: number): string;
	/** показ закончен: вернуть всё, как было */
	end(): void;
}

export class ShowControls {
	private at = 0;
	private readonly layer: HTMLElement;
	private readonly bar: HTMLElement;
	private readonly count: HTMLElement;
	private readonly text: HTMLElement;
	private readonly prevBtn: HTMLButtonElement;
	private readonly nextBtn: HTMLButtonElement;
	private readonly offKey: () => void;
	private down: { id: number; x: number; y: number } | null = null;
	private closed = false;

	constructor(
		parent: HTMLElement,
		readonly total: number,
		private readonly host: ShowHost,
	) {
		const d = parent.ownerDocument;
		this.layer = el(d, "div", "mappa-show-layer");
		this.layer.setAttribute("aria-hidden", "true");
		this.layer.addEventListener("pointerdown", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (!e.isPrimary) return;
			this.down = { id: e.pointerId, x: e.clientX, y: e.clientY };
		});
		this.layer.addEventListener("pointerup", (e) => {
			e.stopPropagation();
			const p = this.down;
			this.down = null;
			if (!p || p.id !== e.pointerId) return;
			const dx = e.clientX - p.x;
			const dy = e.clientY - p.y;
			// свайп: влево — дальше, вправо — назад
			if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) return dx < 0 ? this.next() : this.prev();
			if (Math.hypot(dx, dy) > 12) return;
			const r = this.layer.getBoundingClientRect();
			if (e.clientX < r.left + r.width * 0.3) this.prev();
			else this.next();
		});
		this.layer.addEventListener("pointercancel", () => (this.down = null));
		this.layer.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
		this.layer.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
		this.layer.addEventListener("contextmenu", (e) => e.preventDefault());

		this.bar = el(d, "div", "mappa-show-bar");
		this.bar.setAttribute("role", "toolbar");
		this.bar.setAttribute("aria-label", "Показ");
		this.bar.addEventListener("pointerdown", (e) => e.stopPropagation());
		const btn = (label: string, title: string, fn: () => void, cls = "") => {
			const b = el(d, "button", `mappa-btn mappa-show-btn ${cls}`.trim(), label);
			b.type = "button";
			b.title = title;
			b.setAttribute("aria-label", title);
			bindTap(b, fn);
			this.bar.appendChild(b);
			return b;
		};
		this.prevBtn = btn("‹", "Назад", () => this.prev());
		const mid = el(d, "div", "mappa-show-mid");
		this.count = el(d, "div", "mappa-show-count");
		this.text = el(d, "div", "mappa-show-label");
		this.text.setAttribute("aria-live", "polite");
		mid.append(this.count, this.text);
		this.bar.appendChild(mid);
		this.nextBtn = btn("›", "Дальше", () => this.next(), "mod-cta");
		btn("Закончить", "Закончить показ", () => this.close(), "mappa-show-end");
		parent.append(this.layer, this.bar);

		const key = (e: KeyboardEvent) => {
			if (this.closed || e.metaKey || e.ctrlKey || e.altKey) return;
			const k = e.key;
			let used = true;
			if (k === "ArrowRight" || k === "ArrowDown" || k === " " || k === "Enter" || k === "PageDown") this.next();
			else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || k === "Backspace") this.prev();
			else if (k === "Home") this.go(0);
			else if (k === "End") this.go(this.total - 1);
			else if (k === "Escape") this.close();
			else used = false;
			if (used) {
				e.preventDefault();
				e.stopPropagation();
			}
		};
		d.addEventListener("keydown", key, true);
		this.offKey = () => d.removeEventListener("keydown", key, true);
		this.nextBtn.focus({ preventScroll: true });
	}

	get index(): number {
		return this.at;
	}

	get isOpen(): boolean {
		return !this.closed;
	}

	go(i: number) {
		if (this.closed) return;
		this.at = Math.max(0, Math.min(this.total - 1, i));
		this.host.step(this.at);
		this.render();
	}

	next() {
		if (this.at < this.total - 1) this.go(this.at + 1);
	}

	prev() {
		if (this.at > 0) this.go(this.at - 1);
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.offKey();
		this.layer.remove();
		this.bar.remove();
		this.host.end();
	}

	private render() {
		this.count.textContent = `${this.at + 1} / ${this.total}`;
		this.text.textContent = this.host.label(this.at);
		this.prevBtn.disabled = this.at === 0;
		this.nextBtn.disabled = this.at >= this.total - 1;
	}
}
