import { describe, expect, it } from "vitest";
import {
	Sheet,
	Stroke,
	grownSize,
	hitsStroke,
	isSheetText,
	mergeSheets,
	movedStroke,
	newSheet,
	parseSheet,
	serializeSheet,
	simplify,
	strokeOutline,
	strokesInLasso,
	widthAt,
} from "../../src/core/sheet";

const line = (id: string, x0: number, y0: number, x1: number, y1: number, n = 5, p = 0.5): Stroke => {
	const pts: number[] = [];
	for (let i = 0; i < n; i++) pts.push(x0 + ((x1 - x0) * i) / (n - 1), y0 + ((y1 - y0) * i) / (n - 1), p);
	return { id, tool: "pen", pigment: "ink", size: 3.6, pts };
};
const sheetOf = (...strokes: Stroke[]): Sheet => ({ ...newSheet(), strokes });

describe("рукописный лист (0.11): файл", () => {
	it("лист → SVG → лист: штрихи, пигменты, нажатие, размер", () => {
		const s: Sheet = {
			...newSheet(1200, 800),
			strokes: [
				{ id: "a1b2c3", tool: "pen", pigment: "red", size: 3.6, pts: [10, 20, 0.31, 15.26, 22.04, 0.62, 30, 40, 0.9] },
				{ id: "zz0001", tool: "marker", pigment: "ochre", size: 20, pts: [100, 100, 0.5, 300, 110, 0.5] },
				{ id: "dot001", tool: "pen", pigment: "ink", size: 2.2, pts: [500, 500, 0.4] },
			],
		};
		const text = serializeSheet(s);
		expect(text.startsWith('<svg xmlns="http://www.w3.org/2000/svg" data-mappa="лист" data-v="1" width="1200" height="800" viewBox="0 0 1200 800">')).toBe(true);
		// без плагина: линия постоянной толщины, цвет пигмента, своя тёмная тема
		expect(text).toContain('<path id="a1b2c3" class="pen red" data-size="3.6" stroke-width="');
		expect(text).toContain('d="M10 20L15.3 22 30 40" data-p="31 62 90"/>');
		expect(text).toContain('<path id="zz0001" class="marker ochre" data-size="20" stroke-width="20" d="M100 100L300 110"/>');
		expect(text).toContain('d="M500 500L500 500" data-p="40"/>');
		expect(text).toContain(".red{stroke:#8a2a1a}");
		expect(text).toContain("@media (prefers-color-scheme:dark){");
		expect(isSheetText(text)).toBe(true);
		const back = parseSheet(text)!;
		expect([back.w, back.h, back.extra]).toEqual([1200, 800, []]);
		expect(back.strokes.map((x) => [x.id, x.tool, x.pigment, x.size])).toEqual([
			["a1b2c3", "pen", "red", 3.6],
			["zz0001", "marker", "ochre", 20],
			["dot001", "pen", "ink", 2.2],
		]);
		expect(back.strokes[0].pts).toEqual([10, 20, 0.31, 15.3, 22, 0.62, 30, 40, 0.9]);
		expect(back.strokes[1].pts).toEqual([100, 100, 0.5, 300, 110, 0.5]);
		// записанный второй раз — тот же текст
		expect(serializeSheet(back)).toBe(text);
	});

	it("обычный SVG — не лист; чужое внутри листа сохраняется", () => {
		expect(isSheetText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>')).toBe(false);
		expect(parseSheet("<svg><rect/></svg>")).toBe(null);
		const text = [
			'<svg xmlns="http://www.w3.org/2000/svg" data-mappa="лист" width="600" height="400">',
			"<style>.x{}</style>",
			'<rect x="10" y="10" width="50" height="50" fill="gold"/>',
			'<path id="a1" class="pen ink" data-size="3" d="M1 1L5 5" data-p="50 60"/>',
			'<path d="M0 0L9 9" stroke="red"/>',
			"</svg>",
		].join("\n");
		const s = parseSheet(text)!;
		expect([s.w, s.h, s.strokes.length]).toEqual([600, 400, 1]);
		expect(s.extra).toEqual(['<rect x="10" y="10" width="50" height="50" fill="gold"/>', '<path d="M0 0L9 9" stroke="red"/>']);
		const again = serializeSheet(s);
		expect(again).toContain('<rect x="10" y="10" width="50" height="50" fill="gold"/>\n<path d="M0 0L9 9" stroke="red"/>');
		expect(again).not.toContain(".x{}");
	});
});

describe("рукописный лист: штрих", () => {
	it("упрощение: прямая — две точки, угол и скачок нажатия — остаются", () => {
		const straight = line("a", 0, 0, 100, 0, 21).pts;
		expect(simplify(straight).length / 3).toBe(2);
		const corner = [0, 0, 0.5, 50, 0, 0.5, 100, 0, 0.5, 100, 50, 0.5, 100, 100, 0.5];
		expect(simplify(corner)).toEqual([0, 0, 0.5, 100, 0, 0.5, 100, 100, 0.5]);
		const press = [0, 0, 0.2, 50, 0, 0.9, 100, 0, 0.2];
		expect(simplify(press).length / 3).toBe(3);
	});

	it("толщина пера — от нажатия; у маркера — своя", () => {
		const pen = { tool: "pen" as const, size: 4 };
		expect(widthAt(pen, 0.1)).toBeLessThan(widthAt(pen, 0.5));
		expect(widthAt(pen, 0.5)).toBeLessThan(widthAt(pen, 1));
		expect(widthAt({ tool: "marker", size: 20 }, 0.1)).toBe(20);
	});

	it("очертание — замкнутый путь; точка — кружок", () => {
		const d = strokeOutline(line("a", 0, 0, 100, 40, 8));
		expect(d.startsWith("M")).toBe(true);
		expect(d.endsWith("Z")).toBe(true);
		expect((d.match(/A/g) ?? []).length).toBe(2);
		const dot = strokeOutline({ id: "d", tool: "pen", pigment: "ink", size: 4, pts: [10, 10, 0.5] });
		expect(dot).toMatch(/^M[\d.]+ 10a[\d.]+ [\d.]+ 0 1 0 [\d.]+ 0a/);
	});

	it("ластик касается штриха; лассо берёт обведённые", () => {
		const a = line("a", 0, 0, 100, 0);
		expect(hitsStroke(a, 50, 3, 2)).toBe(true);
		expect(hitsStroke(a, 50, 12, 2)).toBe(false);
		// концы — по рамке штриха с толщиной и радиусом ластика
		expect(hitsStroke(a, -3, 0, 2)).toBe(true);
		expect(hitsStroke(a, 103, 0, 2)).toBe(true);
		expect(hitsStroke(a, 130, 0, 2)).toBe(false);
		expect(hitsStroke(a, 50, -30, 2)).toBe(false);
		const s = sheetOf(a, line("b", 0, 100, 100, 100));
		const box = [-10, -10, 110, -10, 110, 20, -10, 20];
		expect(strokesInLasso(s, box)).toEqual(["a"]);
		expect(strokesInLasso(s, [-10, -10, 110, -10, 110, 120, -10, 120])).toEqual(["a", "b"]);
	});

	it("лист растёт у правого и нижнего края", () => {
		const s = newSheet(1200, 800);
		expect(grownSize(s, line("a", 100, 100, 300, 300))).toEqual({ w: 1200, h: 800 });
		expect(grownSize(s, line("a", 100, 100, 1190, 300))).toEqual({ w: 1800, h: 800 });
		expect(grownSize(s, line("a", 100, 100, 300, 790))).toEqual({ w: 1200, h: 1200 });
	});
});

describe("рукописный лист: слияние правок с другого устройства", () => {
	const a = line("aaaaaa", 0, 0, 100, 0);
	const b = line("bbbbbb", 0, 50, 100, 50);
	const c = line("cccccc", 0, 100, 100, 100);
	const ids = (s: Sheet) => s.strokes.map((x) => x.id);

	it("новые штрихи с обеих сторон — все", () => {
		const base = sheetOf(a);
		const m = mergeSheets(base, sheetOf(a, b), sheetOf(a, c));
		expect(ids(m)).toEqual(["aaaaaa", "cccccc", "bbbbbb"]);
	});

	it("убранный с одной стороны — убран", () => {
		const base = sheetOf(a, b);
		expect(ids(mergeSheets(base, sheetOf(a), sheetOf(a, b, c)))).toEqual(["aaaaaa", "cccccc"]);
		expect(ids(mergeSheets(base, sheetOf(a, b, c), sheetOf(b)))).toEqual(["bbbbbb", "cccccc"]);
	});

	it("поправленный с одной стороны и убранный с другой — остаётся поправленным", () => {
		const base = sheetOf(a, b);
		const moved = movedStroke(a, 10, 10);
		const m1 = mergeSheets(base, sheetOf(b), sheetOf(moved, b));
		expect(m1.strokes.find((x) => x.id === "aaaaaa")?.pts[0]).toBe(10);
		const m2 = mergeSheets(base, sheetOf(moved, b), sheetOf(b));
		expect(m2.strokes.find((x) => x.id === "aaaaaa")?.pts[0]).toBe(10);
	});

	it("поправленный с обеих сторон — наш; размер — больший", () => {
		const base = sheetOf(a);
		const ours = { ...sheetOf(movedStroke(a, 5, 0)), w: 1800 };
		const theirs = { ...sheetOf({ ...a, pigment: "blue" as const }), h: 1200 };
		const m = mergeSheets(base, ours, theirs);
		expect([m.strokes[0].pts[0], m.strokes[0].pigment, m.w, m.h]).toEqual([5, "ink", 1800, 1200]);
	});
});
