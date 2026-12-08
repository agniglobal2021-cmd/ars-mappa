// Панель у выбранного (0.8): короткий ряд кнопок рядом с выбранной карточкой, как во Freeform и Figma.
// Палец не едет через весь iPad к ряду внизу, а внизу экрана остаётся место карте и клавиатуре.
// Панель встаёт над карточкой (или под ней, если сверху тесно), не закрывает саму карточку, её «+»
// и, по возможности, соседей, и не уходит за край видимой части экрана (над клавиатурой).
// Модуль не знает про карту: ему дают кнопки, прямоугольник карточки и препятствия.

import { el, touchedRecently, watchTouches } from "./dom";

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface BarItem {
	key: string;
	label: string;
	/** подсказка и название для VoiceOver */
	title: string;
	action: () => void;
	disabled?: boolean;
	/** нажата (например, «Стиль», пока открыт ряд оформления) */
	on?: boolean;
	/** главное действие — жирным */
	cta?: boolean;
}

/** где встать панели размером w×h у карточки card: видимая часть bounds, «+» и соседи — obstacles.
 *  prefer — откуда начинать (над карточкой или под ней); null — не на чем встать (карточка за краем).
 *  Сначала над и под карточкой; если там соседи (колонка веток плотная), — сбоку (1.0): закрытого соседа
 *  не коснуться, касание попало бы в кнопку панели */
export function placeBar(
	card: Box,
	size: { w: number; h: number },
	bounds: Box,
	obstacles: { hard: Box[]; soft: Box[] },
	prefer: "above" | "below" = "above",
	gap = 8,
): { x: number; y: number; side: "above" | "below" | "right" | "left" } | null {
	const m = 6;
	const minX = bounds.x + m;
	const maxX = bounds.x + bounds.w - size.w - m;
	const minY = bounds.y + m;
	const maxY = bounds.y + bounds.h - size.h - m;
	if (maxX < minX || maxY < minY) return null;
	// карточка целиком за краем видимой части — панели не на что показывать
	if (card.x + card.w < bounds.x || card.x > bounds.x + bounds.w || card.y + card.h < bounds.y || card.y > bounds.y + bounds.h) return null;
	const clampX = (x: number) => Math.max(minX, Math.min(maxX, x));
	const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
	const overlap = (a: Box, b: Box) => {
		const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
		const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
		return w > 0 && h > 0 ? w * h : 0;
	};
	type Side = "above" | "below" | "right" | "left";
	const cands: { x: number; y: number; want: { x: number; y: number }; side: Side; pen: number }[] = [];
	// над и под: по середине карточки, по её левому и правому краю
	const xs = [card.x + card.w / 2 - size.w / 2, card.x, card.x + card.w - size.w];
	const vert: { y: number; side: Side }[] = [
		{ y: card.y - gap - size.h, side: "above" },
		{ y: card.y + card.h + gap, side: "below" },
	];
	if (prefer === "below") vert.reverse();
	vert.forEach((v, order) => xs.forEach((x, i) => cands.push({ x: clampX(x), y: clampY(v.y), want: { x, y: v.y }, side: v.side, pen: i * 4 + order * 40 })));
	// сбоку: по середине карточки, по верху и по низу — чуть хуже, чем над или под.
	// Сбоку у карточки «+»: панель — за ним
	const ys = [card.y + card.h / 2 - size.h / 2, card.y, card.y + card.h - size.h];
	let rx = card.x + card.w + gap;
	let lx = card.x - gap - size.w;
	for (const o of obstacles.hard) {
		if (o.y >= card.y + card.h || o.y + o.h <= card.y) continue;
		if (o.x >= card.x + card.w - 2 && o.x < rx + size.w) rx = Math.max(rx, o.x + o.w + gap);
		if (o.x + o.w <= card.x + 2 && o.x + o.w > lx) lx = Math.min(lx, o.x - gap - size.w);
	}
	// за «+» — дальше от карточки: чуть хуже, чем вплотную с другой стороны
	const horiz: { x: number; side: Side; far: number }[] = [
		{ x: rx, side: "right", far: rx - (card.x + card.w + gap) },
		{ x: lx, side: "left", far: card.x - gap - size.w - lx },
	];
	horiz.forEach((h, order) => ys.forEach((y, i) => cands.push({ x: clampX(h.x), y: clampY(y), want: { x: h.x, y }, side: h.side, pen: 90 + i * 4 + order * 12 + h.far * 0.5 })));
	let best: { x: number; y: number; side: Side } | null = null;
	let bestCost = Infinity;
	for (const c of cands) {
		const r = { x: c.x, y: c.y, w: size.w, h: size.h };
		// карточку и её «+» не закрывать никогда; соседа — лучше ни краешком: закрытое не коснуться
		let cost = overlap(r, card) * 50;
		for (const o of obstacles.hard) cost += overlap(r, o) * 50;
		for (const o of obstacles.soft) {
			const a = overlap(r, o);
			if (a > 0) cost += 1500 + a * 3;
		}
		// прижали к краю экрана — дальше от карточки, чуть хуже
		cost += (Math.abs(c.y - c.want.y) + Math.abs(c.x - c.want.x) * 0.5) * 2 + c.pen;
		if (cost < bestCost) {
			bestCost = cost;
			best = { x: c.x, y: c.y, side: c.side };
		}
	}
	return best;
}

export class SelBar {
	readonly el: HTMLElement;
	private keys = "";
	private buttons = new Map<string, HTMLButtonElement>();

	constructor(parent: HTMLElement) {
		const d = parent.ownerDocument;
		watchTouches(d);
		this.el = el(d, "div", "mappa-selbar");
		this.el.setAttribute("role", "toolbar");
		this.el.setAttribute("aria-label", "Действия с выбранным");
		this.el.style.display = "none";
		// касания панели не двигают карту и не снимают выбор
		this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
		this.el.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
		parent.appendChild(this.el);
	}

	get visible(): boolean {
		return this.el.style.display !== "none";
	}

	/** кнопки панели. Кнопки живут дольше одного выбора: та же кнопка переиспользуется, а не строится заново —
	 *  иначе «щелчок», который браузер шлёт следом за касанием, попал бы в новую кнопку на том же месте */
	setItems(items: BarItem[]) {
		const d = this.el.ownerDocument;
		const order: HTMLButtonElement[] = [];
		this.actions.clear();
		for (const it of items) {
			let b = this.buttons.get(it.key);
			if (!b) {
				b = el(d, "button", `mappa-btn mappa-selbar-btn mappa-selbar-${it.key}`);
				b.type = "button";
				b.dataset.key = it.key;
				this.bindButton(b, it.key);
				this.buttons.set(it.key, b);
			}
			if (b.textContent !== it.label) b.textContent = it.label;
			this.actions.set(it.key, it.action);
			b.disabled = !!it.disabled;
			b.classList.toggle("is-on", !!it.on);
			b.classList.toggle("mod-cta", !!it.cta);
			b.setAttribute("aria-pressed", it.on ? "true" : "false");
			b.setAttribute("aria-label", it.title);
			b.title = it.title;
			order.push(b);
		}
		const keys = items.map((i) => i.key).join("|");
		if (keys !== this.keys) {
			this.keys = keys;
			this.el.replaceChildren(...order);
		}
	}

	private actions = new Map<string, () => void>();
	/** когда кнопку нажали пальцем: «щелчок», который браузер шлёт следом, — не второе нажатие */
	private lastTouch = 0;

	/** касание кнопки: не забирает фокус у поля правки (клавиатура остаётся), срабатывает на отпускании.
	 *  Щелчок мышью или с клавиатуры — тоже, но не следом за касанием: панель могла переехать, и щелчок
	 *  попал бы в другую её кнопку */
	private bindButton(b: HTMLButtonElement, key: string) {
		let pressed: number | null = null;
		const release = () => {
			pressed = null;
			b.classList.remove("is-pressed");
		};
		b.addEventListener("pointerdown", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (b.disabled) return;
			pressed = e.pointerId;
			b.classList.add("is-pressed");
		});
		b.addEventListener("mousedown", (e) => e.preventDefault());
		b.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
		b.addEventListener("pointerup", (e) => {
			e.stopPropagation();
			if (pressed !== e.pointerId) return release();
			release();
			const r = b.getBoundingClientRect();
			if (e.clientX < r.left - 12 || e.clientX > r.right + 12 || e.clientY < r.top - 12 || e.clientY > r.bottom + 12) return;
			if (b.disabled) return;
			this.lastTouch = Date.now();
			this.actions.get(key)?.();
		});
		b.addEventListener("pointercancel", release);
		b.addEventListener("pointerleave", release);
		b.addEventListener("click", (e) => {
			e.stopPropagation();
			// касание было не по этой кнопке, а она въехала под палец (ряд «Стиль» спрятался) — не нажимать
			if (Date.now() - this.lastTouch < 700 || b.disabled || touchedRecently(b.ownerDocument)) return;
			this.actions.get(key)?.();
		});
	}

	/** поставить у карточки; docked — внизу видимой части (iPhone: карточки мелкие, панель у карточки закрыла бы
	 *  соседей, а низ экрана под большим пальцем); false — места нет, панель спрятана */
	place(card: Box, bounds: Box, obstacles: { hard: Box[]; soft: Box[] }, prefer: "above" | "below", docked = false): boolean {
		if (!this.keys) return this.hide(), false;
		this.el.style.display = "";
		this.el.classList.toggle("is-docked", docked);
		const size = { w: this.el.offsetWidth, h: this.el.offsetHeight };
		if (docked) {
			const off = card.x + card.w < bounds.x || card.x > bounds.x + bounds.w || card.y + card.h < bounds.y || card.y > bounds.y + bounds.h;
			if (off || size.w > bounds.w) return this.hide(), false;
			const x = bounds.x + (bounds.w - size.w) / 2;
			const y = bounds.y + bounds.h - size.h - 8;
			this.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
			this.el.dataset.side = "dock";
			return true;
		}
		const at = placeBar(card, size, bounds, obstacles, prefer);
		if (!at) {
			this.hide();
			return false;
		}
		this.el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
		this.el.dataset.side = at.side;
		return true;
	}

	hide() {
		this.el.style.display = "none";
	}

	/** прямоугольник панели в координатах родителя (для проверок) */
	box(): Box | null {
		if (!this.visible) return null;
		const p = this.el.parentElement?.getBoundingClientRect();
		const r = this.el.getBoundingClientRect();
		if (!p) return null;
		return { x: r.left - p.left, y: r.top - p.top, w: r.width, h: r.height };
	}
}
