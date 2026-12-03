// Приоткрытая дверь (0.6.2): у выбранной двери рядом настоящие карточки первых веток вложенного древа — с названиями,
// настоящего размера, только для чтения. Остальные карточки плавно раздвигаются, сама дверь стоит на месте.
// Пока выбрана не сама дверь, а карточка выше по её ветке, рядом бледные контуры: чем ближе, тем ярче.
// Всё это только на экране: в заметку, историю отмены и картинки ничего не попадает.

import { MapDoc, MapNode } from "./model";
import { MapCanvas } from "./render";

/** сколько шагов от выбранной карточки вниз по ветке до двери, на которых ещё видно «росток» */
export const PEEK_REACH = 3;

/** насколько видны контуры по расстоянию до двери: 0 — сама дверь (настоящие карточки), 1 — следующая в ветке, … */
export function ghostLevel(distance: number): number {
	if (distance <= 0) return 1;
	if (distance === 1) return 0.55;
	if (distance === 2) return 0.34;
	if (distance === 3) return 0.2;
	return 0;
}

export interface PeekWish {
	door: MapNode;
	target: string;
	/** 0 — выбрана сама дверь; иначе число шагов от выбранной вниз по ветке */
	distance: number;
}

/** какую дверь приоткрывать: выбранную, если она дверь-лист; иначе ближайшую дверь-лист в её ветке (не дальше трёх шагов).
 *  У центра ветка — вся карта: «ростков» он не показывает. Братья двери расстояние не уменьшают: их ветка дверь не освещает */
export function peekWish(sel: MapNode | null, targetOf: (n: MapNode) => string | null): PeekWish | null {
	if (!sel || sel.isNote) return null;
	const branches = (n: MapNode) => (n.collapsed ? [] : n.children.filter((c) => !c.isNote));
	const leaf = (n: MapNode) => !n.children.some((c) => !c.isNote);
	if (!sel.isRoot) {
		const t = targetOf(sel);
		if (t && leaf(sel)) return { door: sel, target: t, distance: 0 };
	}
	if (sel.isRoot) return null;
	let level = branches(sel);
	for (let d = 1; d <= PEEK_REACH && level.length; d++) {
		for (const c of level) {
			const t = targetOf(c);
			if (t && leaf(c)) return { door: c, target: t, distance: d };
		}
		level = level.flatMap(branches);
	}
	return null;
}

export interface Pt {
	x: number;
	y: number;
}

/** что редактор даёт приоткрытой двери */
export interface PeekHost {
	canvas: MapCanvas;
	selected(): MapNode | null;
	/** можно ли сейчас: не правим текст, не тянем, не летим */
	allowed(): boolean;
	targetOf(node: MapNode): string | null;
	/** вложенное древо за дверью (свежий разбор, можно менять) */
	doorDoc(target: string): MapDoc | null;
	reduceMotion(): boolean;
	/** выполнить fn и оставить карточку на её месте экрана, сдвинув ещё на by (экранные px); «+» не пересчитываем — см. rest */
	holdWhile(node: MapNode, fn: () => void, by: Pt | null): void;
	/** всё улеглось (или ничего не движется): подпереть «+» и прочее, что пропускали на ходу */
	rest(): void;
	/** на сколько экранных px сдвинуть карту, чтобы дверь и приоткрытое были видны; box — рамка приоткрытого от угла двери (на холсте) */
	revealShift(door: MapNode, box: { x: number; y: number; w: number; h: number }): Pt;
}

const OPEN_MS = 340;
const CLOSE_MS = 240;

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class PeekView {
	private cur: { doorId: number; target: string; solid: boolean } | null = null;
	private raf = 0;
	private token = 0;
	/** куда идёт текущая анимация раздвигания; null — стоит */
	private goal: number | null = null;
	/** дойти до конца сразу (палец тронул карту) */
	private fin: (() => void) | null = null;
	/** закрываем: приоткрытое гаснет, остальное возвращается на места */
	private closing = false;

	constructor(private readonly host: PeekHost) {}

	/** id двери, рядом с которой сейчас настоящие карточки (раздвинуты больше чем наполовину); иначе null */
	solidDoorId(): number | null {
		return this.cur?.solid && this.host.canvas.peekAmountNow > 0.5 ? this.cur.doorId : null;
	}

	/** карточки приоткрытого сейчас есть на холсте (хоть бледные контуры, хоть настоящие) */
	isOpen(): boolean {
		return !!this.cur;
	}

	/** приоткрытое занимает место рядом с дверью: раскрыто, раскрывается или закрывается («+» у двери в это время прячется) */
	active(): boolean {
		return !!this.cur && (this.cur.solid || this.closing || this.raf !== 0 || this.host.canvas.peekAmountNow > 0);
	}

	/** привести показанное к тому, что нужно сейчас (вызывать при любой смене выбора и состояния) */
	sync() {
		const host = this.host;
		const want = host.allowed() ? peekWish(host.selected(), (n) => host.targetOf(n)) : null;
		const cur = this.cur;
		if (cur && (!want || want.door.id !== cur.doorId || want.target !== cur.target || !host.canvas.hasPeek(cur.doorId))) {
			// уже закрываем — доведём, а потом посмотрим, что нужно
			if (!this.closing) this.close();
			return;
		}
		if (!want) return;
		if (!cur) {
			const doc = host.doorDoc(want.target);
			if (!doc) return;
			// до появления карточки невидимы; потом плавно проявляются
			host.canvas.setPeekState({ solid: false, level: 0, amount: 0 });
			if (!host.canvas.setPeek(want.door.id, doc)) return;
			this.cur = { doorId: want.door.id, target: want.target, solid: false };
			void host.canvas.stage.offsetWidth;
		}
		const now = this.cur!;
		const solid = want.distance === 0;
		now.solid = solid;
		host.canvas.setPeekState({ solid, level: ghostLevel(want.distance) });
		this.move(want.door, solid ? 1 : 0);
		if (!this.raf) host.rest();
	}

	/** вложенное древо поменялось — приоткрытое строится заново на месте */
	refresh() {
		const cur = this.cur;
		if (!cur || this.closing) return;
		const want = peekWish(this.host.selected(), (n) => this.host.targetOf(n));
		if (!want || want.door.id !== cur.doorId) return;
		const doc = this.host.doorDoc(cur.target);
		if (doc) this.host.canvas.setPeek(cur.doorId, doc);
		else this.close();
	}

	/** палец тронул карту: движение, что идёт, доходит до конца сразу — не спорит с рукой */
	settle() {
		for (let i = 0; i < 3 && this.raf; i++) {
			const fin = this.fin;
			cancelAnimationFrame(this.raf);
			this.raf = 0;
			fin?.();
		}
	}

	/** убрать приоткрытое сразу, без плавности (дверь удалили, карту закрывают, влёт) */
	drop() {
		this.stop();
		this.token++;
		this.closing = false;
		if (this.cur) this.host.canvas.setPeek(null);
		this.cur = null;
		this.host.rest();
	}

	/** плавно закрыть: остальные карточки возвращаются, приоткрытое гаснет; потом смотрим, что нужно теперь */
	private close() {
		const cur = this.cur;
		if (!cur) return;
		const host = this.host;
		const token = ++this.token;
		this.stop();
		this.closing = true;
		host.canvas.setPeekState({ level: 0 });
		const finish = () => {
			if (token !== this.token) return;
			this.closing = false;
			host.canvas.setPeek(null);
			this.cur = null;
			this.sync();
			// закрылось насовсем (а не сразу открылось другое): «+» у двери снова на месте
			if (!this.raf) host.rest();
		};
		const door = this.doorNode(cur.doorId);
		if (!door || host.canvas.peekAmountNow <= 0) return finish();
		if (host.reduceMotion()) {
			host.holdWhile(door, () => host.canvas.setPeekState({ amount: 0 }), null);
			return finish();
		}
		this.run(door, 0, CLOSE_MS, false, finish);
	}

	private doorNode(id: number): MapNode | null {
		const sel = this.host.selected();
		if (sel && sel.id === id) return sel;
		// дверь не выбрана (выбрали выше по ветке или в другом месте): она всё равно на холсте
		return this.host.canvas.visibleNodes().find((n) => n.id === id) ?? null;
	}

	/** довести раздвинутость до to (0 или 1) */
	private move(door: MapNode, to: 0 | 1) {
		const host = this.host;
		const from = host.canvas.peekAmountNow;
		if (this.raf && this.goal === to) return;
		this.closing = false;
		this.token++;
		if (from === to) return this.stop();
		if (host.reduceMotion()) {
			this.stop();
			const info = to === 1 ? host.canvas.peekBox() : null;
			host.holdWhile(door, () => host.canvas.setPeekState({ amount: to }), info ? host.revealShift(door, info.box) : null);
			return;
		}
		this.run(door, to, to === 1 ? OPEN_MS : CLOSE_MS, to === 1, null);
	}

	private stop() {
		if (this.raf) cancelAnimationFrame(this.raf);
		this.raf = 0;
		this.goal = null;
		this.fin = null;
	}

	/** кадры: остальные раздвигаются, дверь стоит на месте экрана (и, если надо, плавно уезжает в кадр) */
	private run(door: MapNode, to: number, ms: number, reveal: boolean, done: (() => void) | null) {
		this.stop();
		this.goal = to;
		const host = this.host;
		const from = host.canvas.peekAmountNow;
		const token = this.token;
		const span = ms * (0.4 + 0.6 * Math.abs(to - from));
		const t0 = performance.now();
		let shift: Pt | null = null;
		let prev = 0;
		const frame = (t: number) => {
			if (reveal && !shift) {
				// считаем в первом кадре: к этому времени выбор и «видимость» уже поправили вид
				const info = host.canvas.peekBox();
				shift = info ? host.revealShift(door, info.box) : { x: 0, y: 0 };
			}
			const u = ease(t);
			const k = u - prev;
			prev = u;
			host.holdWhile(door, () => host.canvas.setPeekState({ amount: from + (to - from) * u }), shift && k ? { x: shift.x * k, y: shift.y * k } : null);
		};
		const end = () => {
			this.goal = null;
			this.fin = null;
			host.rest();
			done?.();
		};
		const step = (now: number) => {
			this.raf = 0;
			if (token !== this.token) return;
			const t = Math.max(0, Math.min(1, (now - t0) / span));
			frame(t);
			if (t < 1) this.raf = requestAnimationFrame(step);
			else end();
		};
		this.fin = () => {
			if (token !== this.token) return;
			frame(1);
			end();
		};
		this.raf = requestAnimationFrame(step);
	}
}
