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

describe("пояснения и области", () => {
	const box = (a: LNode) => ({ x0: a.cx - a.w / 2, x1: a.cx + a.w / 2, y0: a.cy - a.h / 2, y1: a.cy + a.h / 2 });
	const overlap = (a: { x0: number; x1: number; y0: number; y1: number }, b: { x0: number; x1: number; y0: number; y1: number }) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

	it("пояснение висит под карточкой, ветки начинаются правее него", () => {
		const note = n(9, 2, [], { w: 200, h: 40 });
		const kid = n(5, 2);
		const A = n(2, 1, [kid], { notes: [note] });
		const B = n(3, 1);
		const root = n(1, 0, [A, B, n(4, 1)]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(note.cy).toBeGreaterThan(A.cy + A.h / 2);
		expect(note.cx - note.w / 2).toBeCloseTo(A.cx - A.w / 2);
		expect(kid.cx - kid.w / 2).toBeGreaterThan(note.cx + note.w / 2);
		// соседняя ветка не наползает на пояснение
		expect(overlap(box(note), box(B))).toBe(false);
	});

	it("область охватывает ветку с подписью и раздвигает соседей", () => {
		const a1 = n(5, 2);
		const a2 = n(6, 2);
		const A = n(2, 1, [a1, a2], { area: { label: true } });
		const B = n(3, 1);
		const C = n(7, 1);
		const root = n(1, 0, [A, B, C, n(4, 1)]);
		layoutMap(root, { unit: 16, padding: 20 });
		const ar = A.areaBox!;
		const r = { x0: ar.x, x1: ar.x + ar.w, y0: ar.y, y1: ar.y + ar.h };
		for (const c of [A, a1, a2]) {
			const b = box(c);
			expect(b.x0 >= r.x0 && b.x1 <= r.x1 && b.y0 >= r.y0 && b.y1 <= r.y1).toBe(true);
		}
		for (const c of [B, C, root]) expect(overlap(box(c), r)).toBe(false);
		// подпись — над карточками
		expect(Math.min(...[A, a1, a2].map((c) => box(c).y0)) - r.y0).toBeGreaterThan(16);
	});
});

describe("направления веток, блоки, свободные", () => {
	const box = (a: LNode) => ({ x0: a.cx - a.w / 2, x1: a.cx + a.w / 2, y0: a.cy - a.h / 2, y1: a.cy + a.h / 2 });
	const noOverlap = (all: LNode[]) => {
		for (const p of all)
			for (const q of all) {
				if (p === q) continue;
				const a = box(p);
				const b = box(q);
				expect(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1, `${p.id} и ${q.id}`).toBe(false);
			}
	};

	it("пояснения — вплотную под карточкой, той же ширины; ветки выходят из середины блока", () => {
		const note = n(9, 2, [], { w: 160, h: 40 });
		const kid = n(5, 2);
		const A = n(2, 1, [kid], { notes: [note], w: 80 });
		const root = n(1, 0, [A]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(note.cy - note.h / 2).toBeCloseTo(A.cy + A.h / 2);
		expect(note.w).toBe(A.w);
		expect(A.w).toBe(160);
		// единственная ветка — на уровне середины блока, а не карточки
		expect(kid.cy).toBeCloseTo(A.by!);
		expect(A.by!).toBeCloseTo((A.cy - A.h / 2 + note.cy + note.h / 2) / 2);
	});

	it("«Вниз»: ветки в ряд под карточкой, слева направо; внуки тоже вниз", () => {
		const g = n(8, 3);
		const a1 = n(5, 2, [g]);
		const a2 = n(6, 2);
		const a3 = n(7, 2);
		const A = n(2, 1, [a1, a2, a3], { own: "down" });
		const root = n(1, 0, [A, n(3, 1), n(4, 1)]);
		layoutMap(root, { unit: 16, padding: 20 });
		for (const c of [a1, a2, a3]) {
			expect(c.cy - c.h / 2).toBeGreaterThan(A.cy + A.h / 2);
			expect(c.dir).toBe("down");
		}
		expect(a1.cx).toBeLessThan(a2.cx);
		expect(a2.cx).toBeLessThan(a3.cx);
		expect(a1.cy).toBe(a3.cy);
		expect(g.cy).toBeGreaterThan(a1.cy);
		expect(g.dir).toBe("down");
		noOverlap([root, A, a1, a2, a3, g, ...root.children]);
	});

	it("«Вверх»: ветки над карточкой; «Столбиком»: друг под другом с отступом", () => {
		const u1 = n(5, 2);
		const u2 = n(6, 2);
		const A = n(2, 1, [u1, u2], { own: "up" });
		const c1 = n(8, 2);
		const c2 = n(9, 2);
		const B = n(3, 1, [c1, c2], { own: "column" });
		const root = n(1, 0, [A, B]);
		layoutMap(root, { unit: 16, padding: 20 });
		for (const c of [u1, u2]) expect(c.cy + c.h / 2).toBeLessThan(A.cy - A.h / 2);
		expect(c1.cy - c1.h / 2).toBeGreaterThan(B.cy + B.h / 2);
		expect(c2.cy).toBeGreaterThan(c1.cy);
		expect(c1.cx - c1.w / 2).toBeGreaterThan(B.cx - B.w / 2);
		expect(c1.cx).toBe(c2.cx);
		noOverlap([root, A, B, u1, u2, c1, c2]);
	});

	it("назад к родителю ветка не поворачивает: остаётся, как растёт родитель", () => {
		const a1 = n(5, 2, [], { own: "left" });
		const A = n(2, 1, [a1], { flag: 1 });
		const d1 = n(6, 2, [], { own: "up" });
		const D = n(3, 1, [d1], { own: "down" });
		const root = n(1, 0, [A, D]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(a1.dir).toBe("right");
		expect(d1.dir).toBe("down");
	});

	it("у центра «Вниз» — ветка под центром, стороны остальных не меняются", () => {
		const A = n(2, 1, [], { flag: 1 });
		const B = n(3, 1, [], { flag: -1 });
		const C = n(4, 1, [n(6, 2)], { own: "down" });
		const root = n(1, 0, [A, B, C]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(C.cy - C.h / 2).toBeGreaterThan(root.cy + root.h / 2);
		expect(A.side).toBe(1);
		expect(B.side).toBe(-1);
		noOverlap([root, A, B, C, ...C.children]);
	});

	it("свободный блок стоит, где оставили; без места — под картой; его ветки растут от него", () => {
		const f1 = n(7, 2);
		const F = n(5, 1, [f1], { free: true, pos: { x: 300, y: -200 } });
		const G = n(6, 1, [], { free: true });
		const A = n(2, 1);
		const root = n(1, 0, [A, F, G]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(F.cx - root.cx).toBe(300);
		expect(F.cy - root.cy).toBe(-200);
		expect(f1.cx).toBeGreaterThan(F.cx);
		expect(G.cy - G.h / 2).toBeGreaterThan(Math.max(root.cy + root.h / 2, A.cy + A.h / 2));
		// свободный блок не занимает места справа у центра
		expect(A.cy).toBe(root.cy);
	});
});
