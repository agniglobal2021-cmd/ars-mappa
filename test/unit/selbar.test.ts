import { describe, expect, it } from "vitest";
import { openedAt } from "../../src/core/board";
import { placeBar } from "../../src/core/selbar";

const screen = { x: 0, y: 0, w: 1000, h: 700 };
const size = { w: 240, h: 48 };
const none = { hard: [], soft: [] };

describe("панель у выбранного (0.8): где встать", () => {
	it("над карточкой, по её середине", () => {
		const card = { x: 400, y: 300, w: 200, h: 40 };
		const p = placeBar(card, size, screen, none)!;
		expect(p.side).toBe("above");
		expect(p.x).toBe(380);
		expect(p.y + size.h).toBeLessThanOrEqual(card.y);
	});

	it("у верхнего края — под карточкой", () => {
		const card = { x: 400, y: 20, w: 200, h: 40 };
		const p = placeBar(card, size, screen, none)!;
		expect(p.side).toBe("below");
		expect(p.y).toBeGreaterThanOrEqual(card.y + card.h);
	});

	it("не уходит за край экрана", () => {
		const card = { x: 940, y: 300, w: 60, h: 40 };
		const p = placeBar(card, size, screen, none)!;
		expect(p.x + size.w).toBeLessThanOrEqual(screen.w);
		expect(p.x).toBeGreaterThanOrEqual(0);
	});

	it("над клавиатурой: видимая часть меньше — панель в ней", () => {
		const visible = { x: 0, y: 0, w: 1000, h: 380 };
		const card = { x: 400, y: 330, w: 200, h: 40 };
		const p = placeBar(card, size, visible, none)!;
		expect(p.y + size.h).toBeLessThanOrEqual(visible.h);
		expect(p.side).toBe("above");
	});

	it("не ложится на «+» и значки (жёсткие препятствия)", () => {
		const card = { x: 400, y: 300, w: 200, h: 40 };
		const plus = { x: 380, y: 240, w: 240, h: 50 };
		const p = placeBar(card, size, screen, { hard: [plus], soft: [] })!;
		const over = Math.min(p.x + size.w, plus.x + plus.w) > Math.max(p.x, plus.x) && Math.min(p.y + size.h, plus.y + plus.h) > Math.max(p.y, plus.y);
		expect(over).toBe(false);
	});

	it("карточка за краем — панели не на чем встать", () => {
		const card = { x: 1200, y: 300, w: 200, h: 40 };
		expect(placeBar(card, size, screen, none)).toBeNull();
	});

	it("можно начать снизу (ветки растут вверх)", () => {
		const card = { x: 400, y: 300, w: 200, h: 40 };
		expect(placeBar(card, size, screen, none, "below")!.side).toBe("below");
	});
});

describe("«Недавние» на главном экране: когда открывали", () => {
	it("сегодня — со временем", () => {
		const now = new Date(2026, 11, 8, 18, 30).getTime();
		const t = new Date(2026, 11, 8, 9, 5).getTime();
		expect(openedAt(t, now)).toBe("открыта сегодня в 9:05");
	});

	it("раньше — днём", () => {
		const now = new Date(2026, 11, 8, 18, 30).getTime();
		const t = new Date(2026, 11, 7, 21, 0).getTime();
		expect(openedAt(t, now)).toMatch(/^открыта /);
		expect(openedAt(t, now)).not.toContain("сегодня");
	});
});

describe("панель у выбранного (1.0): соседей не закрывает", () => {
	it("плотная колонка веток — панель сбоку, а не на соседе снизу или сверху", () => {
		const card = { x: 400, y: 300, w: 200, h: 60 };
		const above = { x: 400, y: 230, w: 220, h: 60 };
		const below = { x: 400, y: 370, w: 180, h: 44 };
		const plus = { x: 606, y: 315, w: 30, h: 30 };
		const p = placeBar(card, size, screen, { hard: [plus], soft: [above, below] })!;
		const r = { x: p.x, y: p.y, w: size.w, h: size.h };
		const hits = (o: { x: number; y: number; w: number; h: number }) => Math.min(r.x + r.w, o.x + o.w) > Math.max(r.x, o.x) && Math.min(r.y + r.h, o.y + o.h) > Math.max(r.y, o.y);
		expect([hits(above), hits(below), hits(plus), hits(card)]).toEqual([false, false, false, false]);
		expect(p.side).toBe("left");
	});

	it("место над карточкой свободно — как раньше, над ней", () => {
		const card = { x: 400, y: 300, w: 200, h: 40 };
		const far = { x: 100, y: 100, w: 100, h: 40 };
		expect(placeBar(card, size, screen, { hard: [], soft: [far] })!.side).toBe("above");
	});
});
