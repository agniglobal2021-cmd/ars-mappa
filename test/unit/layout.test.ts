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

describe("как стоят ветки (1.1)", () => {
	const all = (r: LNode): LNode[] => [r, ...r.children.flatMap(all)];
	const clear = (r: LNode) => {
		const list = all(r);
		for (const p of list)
			for (const q of list) {
				if (p === q) continue;
				const overlap = p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
				expect(overlap, `${p.id} и ${q.id}`).toBe(false);
			}
	};

	it("линия времени: ветки по очереди над осью и под ней, слева направо, их ветки — вдоль оси", () => {
		const k = [10, 11, 12, 13].map((id) => n(id, 2, [n(id * 10, 3)]));
		const A = n(2, 1, k, { kids: "timeline" });
		const root = n(1, 0, [A, n(3, 1)]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(A.arr).toBe("timeline");
		expect(A.tl).toBeTruthy();
		const ay = A.by! + A.tl!.ay;
		expect(k.map((c) => c.lane)).toEqual([-1, 1, -1, 1]);
		expect(k[0].y + k[0].h).toBeLessThan(ay);
		expect(k[1].y).toBeGreaterThan(ay);
		for (let i = 1; i < k.length; i++) expect(k[i].cx).toBeGreaterThan(k[i - 1].cx);
		expect(k.map((c) => c.inDir)).toEqual(["up", "down", "up", "down"]);
		expect(k.every((c) => c.dir === "right" && c.children[0].cx > c.cx)).toBe(true);
		// ось — до хвоста за последней веткой
		expect(A.bx! + A.tl!.d1).toBeGreaterThan(k[3].cx);
		clear(root);
	});

	it("линия времени у центра; влево у ветки слева", () => {
		const k = [10, 11, 12].map((id) => n(id, 1));
		const root = n(1, 0, k, { kids: "timeline" });
		layoutMap(root, { unit: 16, padding: 20 });
		expect(root.arr).toBe("timeline");
		expect(k.every((c) => c.cx > root.cx)).toBe(true);
		const kl = [20, 21].map((id) => n(id, 2));
		const L = n(2, 1, kl, { kids: "timeline", own: "left" });
		const r2 = n(1, 0, [L]);
		layoutMap(r2, { unit: 16, padding: 20 });
		expect(kl[0].cx).toBeLessThan(L.cx);
		expect(kl[1].cx).toBeLessThan(kl[0].cx);
	});

	it("в обе стороны — у ветки вниз; у ветки сбоку — линия сверху, ветки с её стороны висят ниже (1.2)", () => {
		const k = [10, 11, 12, 13].map((id) => n(id, 2));
		const D = n(2, 1, k, { kids: "both", own: "down" });
		const root = n(1, 0, [D]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(D.arr).toBe("both");
		expect(k.filter((c) => c.cx > D.cx).length).toBe(2);
		expect(k.filter((c) => c.cx < D.cx).length).toBe(2);
		clear(root);
		const k2 = [20, 21, 22, 23].map((id) => n(id, 2));
		const S = n(3, 1, k2, { kids: "both" });
		const r2 = n(1, 0, [S]);
		layoutMap(r2, { unit: 16, padding: 20 });
		expect(S.arr).toBe("both");
		expect(S.topIn).toBe(true);
		expect(S.inDir).toBe("down");
		const back = k2.filter((c) => c.cx < S.cx);
		expect(back.length).toBe(2);
		// ветки со стороны линии — не выше верха карточки: линия к ней проходит над ними
		expect(back.every((c) => c.y >= S.y - 0.5)).toBe(true);
		clear(r2);
		// «столбиком» — в обе стороны нельзя: там линия приходит слева
		const k3 = [30, 31].map((id) => n(id, 2));
		const C = n(4, 1, k3, { kids: "both", own: "column" });
		layoutMap(n(1, 0, [C]), { unit: 16, padding: 20 });
		expect(C.arr).toBe("auto");
	});

	it("рыбья кость: рёбра парами над хребтом и под ним, ветка — на конце ребра, впереди его начала (1.2)", () => {
		const k = [10, 11, 12, 13, 14].map((id) => n(id, 2, id === 10 ? [n(100, 3), n(101, 3)] : []));
		const F = n(2, 1, k, { kids: "fishbone" });
		const root = n(1, 0, [F]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(F.arr).toBe("fishbone");
		expect(F.fish).toBeTruthy();
		const ay = F.by! + F.fish!.ay;
		expect(k.map((c) => c.lane)).toEqual([-1, 1, -1, 1, -1]);
		expect(k[0].rib).toBe(k[1].rib);
		expect(k[2].rib!).toBeGreaterThan(k[0].rib!);
		for (const c of k) {
			const foot = F.bx! + c.rib!;
			// угол карточки — впереди основания ребра
			expect(c.x).toBeGreaterThan(foot);
			if (c.lane! < 0) expect(c.by! + c.bh! / 2).toBeLessThan(ay);
			else expect(c.by! - c.bh! / 2).toBeGreaterThan(ay);
		}
		// вся ветка над хребтом — не задевает его
		const sub = [k[0], ...k[0].children];
		expect(sub.every((c) => c.y + c.h < ay)).toBe(true);
		expect(F.bx! + F.fish!.d1).toBeGreaterThan(k[4].x);
		clear(root);
	});

	it("сторона оси (1.3): записанная у ветки — её; остальные чередуются от соседа; «все снизу» у оси", () => {
		const k = [10, 11, 12, 13].map((id) => n(id, 2));
		k[1].laneOwn = "first";
		const A = n(2, 1, k, { kids: "timeline" });
		const root = n(1, 0, [A]);
		layoutMap(root, { unit: 16, padding: 20 });
		// 10 — первая, над осью; 11 — записана над; 12 — напротив 11; 13 — напротив 12
		expect(k.map((c) => c.lane)).toEqual([-1, -1, 1, -1]);
		const ay = A.by! + A.tl!.ay;
		expect(k[1].y + k[1].h).toBeLessThan(ay);
		// две подряд над осью — не налезают, идут дальше по оси
		expect(k[1].x).toBeGreaterThan(k[0].x + k[0].w);
		clear(root);
		const k2 = [20, 21, 22].map((id) => n(id, 2));
		k2[2].laneOwn = "first";
		const B = n(3, 1, k2, { kids: "timeline", axisOpt: { side: "second" } });
		const r2 = n(1, 0, [B]);
		layoutMap(r2, { unit: 16, padding: 20 });
		expect(k2.map((c) => c.lane)).toEqual([1, 1, -1]);
		expect(k2.slice(0, 2).every((c) => c.y > B.by! + B.tl!.ay)).toBe(true);
		expect(k2[1].x).toBeGreaterThan(k2[0].x + k2[0].w);
	});

	it("шаг оси (1.3): плотнее — короче, просторнее — длиннее; ось влево — ветки по порядку влево", () => {
		const len = (step?: "tight" | "loose") => {
			const k = [10, 11, 12, 13].map((id) => n(id, 2));
			const A = n(2, 1, k, { kids: "timeline", axisOpt: step ? { step } : null });
			layoutMap(n(1, 0, [A]), { unit: 16, padding: 20 });
			return k[3].cx - k[0].cx;
		};
		expect(len("tight")).toBeLessThan(len());
		expect(len("loose")).toBeGreaterThan(len());
		const k = [10, 11, 12].map((id) => n(id, 2));
		const L = n(2, 1, k, { kids: "timeline", axisOpt: { dir: "left" } });
		layoutMap(n(1, 0, [L]), { unit: 16, padding: 20 });
		expect(L.tl!.s).toBe(-1);
		expect(k[0].cx).toBeLessThan(L.cx);
		expect(k[1].cx).toBeLessThan(k[0].cx);
		expect(k[2].cx).toBeLessThan(k[1].cx);
	});

	it("ось вниз (1.3): ветки слева и справа от оси сверху вниз; у ветки сбоку линия входит сверху", () => {
		const k = [10, 11, 12, 13].map((id) => n(id, 2, [n(id * 10, 3)]));
		const V = n(2, 1, k, { kids: "timeline", axisOpt: { dir: "down" } });
		const root = n(1, 0, [V]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(V.tl!.vert).toBe(true);
		expect(k.map((c) => c.lane)).toEqual([-1, 1, -1, 1]);
		// по очереди слева и справа от оси, каждая — ниже предыдущей и ниже карточки
		for (const c of k) {
			if (c.lane! < 0) expect(c.x + c.w).toBeLessThan(V.bx!);
			else expect(c.x).toBeGreaterThan(V.bx!);
			expect(c.y).toBeGreaterThan(V.by! + V.bh! / 2);
		}
		for (let i = 1; i < k.length; i++) expect(k[i].cy).toBeGreaterThan(k[i - 1].cy);
		expect(k.map((c) => c.inDir)).toEqual(["left", "right", "left", "right"]);
		// их ветки растут от оси в свою сторону
		expect(k[0].children[0].cx).toBeLessThan(k[0].cx);
		expect(k[1].children[0].cx).toBeGreaterThan(k[1].cx);
		// ветки слева — со стороны, откуда пришла линия: она входит сверху
		expect(V.topIn).toBe(true);
		expect(V.inDir).toBe("down");
		// ось — до хвоста за последней веткой
		expect(V.by! + V.tl!.d1).toBeGreaterThan(k[3].cy);
		clear(root);
		// все справа — линия входит сбоку, как обычно
		const k2 = [20, 21].map((id) => n(id, 2));
		const W = n(3, 1, k2, { kids: "timeline", axisOpt: { dir: "down", side: "second" } });
		layoutMap(n(1, 0, [W]), { unit: 16, padding: 20 });
		expect(k2.every((c) => c.lane === 1 && c.x > W.bx!)).toBe(true);
		expect(W.topIn).toBe(false);
		expect(k2[1].y).toBeGreaterThan(k2[0].y + k2[0].h);
	});

	it("рыбья кость (1.3): в пару — только соседи с разных сторон; все под хребтом — рёбра друг за другом", () => {
		const k = [10, 11, 12, 13].map((id) => n(id, 2));
		k[0].laneOwn = "first";
		k[1].laneOwn = "first";
		const F = n(2, 1, k, { kids: "fishbone" });
		layoutMap(n(1, 0, [F]), { unit: 16, padding: 20 });
		expect(k.map((c) => c.lane)).toEqual([-1, -1, 1, -1]);
		expect(k[1].rib!).toBeGreaterThan(k[0].rib!);
		expect(k[2].rib).toBe(k[1].rib);
		expect(k[3].rib!).toBeGreaterThan(k[2].rib!);
		const k2 = [20, 21, 22].map((id) => n(id, 2));
		const G = n(3, 1, k2, { kids: "fishbone", axisOpt: { side: "second" } });
		layoutMap(n(1, 0, [G]), { unit: 16, padding: 20 });
		expect(k2.every((c) => c.lane === 1)).toBe(true);
		expect(k2[1].rib!).toBeGreaterThan(k2[0].rib!);
		expect(k2[1].x).toBeGreaterThan(k2[0].x);
	});

	it("таблица: заголовки — столбцами под карточкой, их ветки — строками ниже строки заголовков, сетка вокруг (1.2)", () => {
		const h1 = n(10, 2, [n(100, 3), n(101, 3), n(102, 3)]);
		const h2 = n(11, 2, [n(110, 3)], { h: 50 });
		const h3 = n(12, 2);
		const T = n(2, 1, [h1, h2, h3], { kids: "table" });
		const root = n(1, 0, [T]);
		layoutMap(root, { unit: 16, padding: 20 });
		expect(T.arr).toBe("table");
		expect([h1, h2, h3].every((h) => h.cell)).toBe(true);
		expect(h1.children.every((c) => c.bare)).toBe(true);
		const tb = T.tb!;
		const top = T.by! + tb.y0;
		const yh = T.by! + tb.yh;
		expect(tb.cols.length).toBe(4);
		expect(h1.y).toBeGreaterThan(top);
		expect(h2.x).toBeGreaterThan(h1.x + h1.w);
		// строки — ниже черты заголовков, даже под низким заголовком; друг под другом, вровень слева
		for (const c of [...h1.children, ...h2.children]) expect(c.y).toBeGreaterThan(yh);
		expect(h1.children[1].y).toBeGreaterThan(h1.children[0].y + h1.children[0].h);
		expect(Math.abs(h1.children[0].x - h1.x)).toBeLessThan(0.6);
		expect(T.by! + tb.y1).toBeGreaterThan(h1.children[2].y + h1.children[2].h);
		expect([h1, h2, h3].map((h) => h.inDir)).toEqual(["down", "down", "down"]);
		clear(root);
	});

	it("таблица внутри «рукой»: всё в таблице стоит само, «рукой» сверху её не берёт (1.2)", () => {
		const row = n(100, 3, [n(1000, 4)]);
		const h = n(10, 2, [row]);
		const T = n(2, 1, [h], { kids: "table" });
		const root = n(1, 0, [T], { kids: "manual" });
		layoutMap(root, { unit: 16, padding: 20 });
		expect(T.arr).toBe("table");
		expect(h.arr).toBe("auto");
		expect(row.bare).toBe(true);
		expect(row.arr).toBe("auto");
	});

	it("«рукой» переходит вниз по древу, «по порядку» глубже его останавливает", () => {
		const deep = n(30, 3);
		const B = n(3, 2, [deep], { kids: "auto" });
		const A = n(2, 1, [B]);
		const root = n(1, 0, [A], { kids: "manual" });
		layoutMap(root, { unit: 16, padding: 20 });
		expect(root.arr).toBe("manual");
		expect(A.arr).toBe("manual");
		expect(B.arr).toBe("auto");
		expect(deep.arr).toBe("auto");
	});

	it("линия к поставленной рукой — с ближней стороны: сбоку, если есть место; прямо под родителем — снизу", () => {
		const side = n(2, 1, [], { pos: { x: 200, y: 160 } });
		const under = n(3, 1, [], { pos: { x: 10, y: 150 } });
		const left = n(4, 1, [], { pos: { x: -220, y: -40 } });
		const root = n(1, 0, [side, under, left], { kids: "manual" });
		layoutMap(root, { unit: 16, padding: 20 });
		expect([side.inDir, under.inDir, left.inDir]).toEqual(["right", "down", "left"]);
	});
});
