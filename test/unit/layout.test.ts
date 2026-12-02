import { describe, expect, it } from "vitest";
import { LNode, layoutMap, rootSides } from "../../src/core/layout";

function n(id: number, depth: number, children: LNode[] = [], extra: Partial<LNode> = {}): LNode {
	return { id, depth, w: 80, h: 30, children, pos: null, flag: null, cx: 0, cy: 0, x: 0, y: 0, side: 0, ...extra };
}

describe("стороны веток первого уровня", () => {
	it("без записанных сторон: первая половина справа, остальные слева", () => {
		const kids = [1, 2, 3, 4, 5].map(() => ({ pos: null, flag: null }));
		expect(rootSides(kids)).toEqual([1, 1, 1, -1, -1]);
	});

	it("записанные стороны и сдвиги не перепрыгивают", () => {
		expect(
			rootSides([
				{ pos: null, flag: -1 },
				{ pos: { x: 40 }, flag: null },
				{ pos: null, flag: null },
				{ pos: { x: -10 }, flag: 1 },
			]),
		).toEqual([-1, 1, 1, -1]);
	});
});

describe("раскладка", () => {
	it("центр посередине, ветки справа и слева, внуки уходят в свою сторону", () => {
		const a1 = n(5, 2);
		const A = n(2, 1, [a1]);
		const B = n(3, 1);
		const C = n(4, 1);
		const root = n(1, 0, [A, B, C]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(A.cx).toBeGreaterThan(root.cx);
		expect(B.cx).toBeGreaterThan(root.cx);
		expect(C.cx).toBeLessThan(root.cx);
		expect(a1.cx).toBeGreaterThan(A.cx);
		expect(A.cy).toBeLessThan(B.cy);
		expect(C.side).toBe(-1);
		// ничего не наползает друг на друга
		const all = [root, A, B, C, a1];
		for (const p of all)
			for (const q of all) {
				if (p === q) continue;
				const overlap = p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
				expect(overlap, `${p.id} и ${q.id}`).toBe(false);
			}
	});

	it("сдвинутая карточка стоит, где поставили, ветка едет с ней, соседи смыкаются", () => {
		const b1 = n(6, 2);
		const A = n(2, 1);
		const B = n(3, 1, [b1], { pos: { x: -200, y: 120 } });
		const C = n(4, 1);
		const root = n(1, 0, [A, B, C]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(B.cx - root.cx).toBe(-200);
		expect(B.cy - root.cy).toBe(120);
		expect(B.side).toBe(-1);
		expect(b1.cx).toBeLessThan(B.cx);
		// без B справа и слева по одной ветке, обе на уровне центра
		expect(A.cx).toBeGreaterThan(root.cx);
		expect(C.cx).toBeLessThan(root.cx);
		expect(A.cy).toBe(root.cy);
	});

	it("пока карточку тянут, едет только её ветка", () => {
		const a1 = n(5, 2);
		const A = n(2, 1, [a1]);
		const B = n(3, 1);
		const root = n(1, 0, [A, B]);
		layoutMap(root, { unit: 16, padding: 20 });
		const before = { A: [A.cx, A.cy], a1: [a1.cx, a1.cy], B: [B.cx, B.cy] };
		A.drag = { x: 30, y: -40 };
		layoutMap(root, { unit: 16, padding: 200 });
		const shift = (p: LNode, q: number[]) => [Math.round(p.cx - q[0]), Math.round(p.cy - q[1])];
		const base = shift(B, before.B);
		expect(shift(A, before.A)).toEqual([base[0] + 30, base[1] - 40]);
		expect(shift(a1, before.a1)).toEqual([base[0] + 30, base[1] - 40]);
	});
});
