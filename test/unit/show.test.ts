import { describe, expect, it } from "vitest";
import { parseList } from "../../src/core/parse";
import { SHOW_PAD, frameView, mapShowOrder, readingOrder } from "../../src/core/show";

describe("«Показ» (1.0): порядок шагов", () => {
	it("древо — центр, потом ветки вглубь по порядку; пояснения не шаги", () => {
		const doc = parseList(["- Путь", "\t- Тело", "\t\t- держит удар %%@пояснение%%", "\t\t- Бокс", "\t\t- Бег", "\t- Дух", "\t\t- Плотин", "\t- Душа"]);
		expect(mapShowOrder(doc.root).map((n) => n.text)).toEqual(["Путь", "Тело", "Бокс", "Бег", "Дух", "Плотин", "Душа"]);
	});

	it("свёрнутое не раскрывается; чего нет на экране — не шаг", () => {
		const doc = parseList(["- Путь", "\t- Тело", "\t\t- Бокс", "\t- Дух", "\t\t- Плотин"]);
		doc.root.children[0].collapsed = true;
		expect(mapShowOrder(doc.root).map((n) => n.text)).toEqual(["Путь", "Тело", "Дух", "Плотин"]);
		expect(mapShowOrder(doc.root, (n) => n.text !== "Дух").map((n) => n.text)).toEqual(["Путь", "Тело"]);
	});

	it("доска — рядами сверху вниз, в ряду слева направо", () => {
		const r = (id: string, x: number, y: number, w = 100, h = 60) => ({ id, r: { x, y, w, h } });
		const items = [r("справа внизу", 400, 300), r("слева вверху", 0, 0), r("справа вверху", 400, 10), r("посередине вверху", 200, 30), r("слева внизу", 0, 320)];
		expect(readingOrder(items).map((x) => x.id)).toEqual(["слева вверху", "посередине вверху", "справа вверху", "слева внизу", "справа внизу"]);
	});

	it("высокое окно слева и столбик справа — окно, потом столбик сверху вниз", () => {
		const r = (id: string, x: number, y: number, w: number, h: number) => ({ id, r: { x, y, w, h } });
		const items = [r("третий", 520, 260, 120, 50), r("окно", 0, 0, 440, 300), r("первый", 520, 20, 120, 50), r("второй", 524, 140, 120, 50)];
		expect(readingOrder(items).map((x) => x.id)).toEqual(["окно", "первый", "второй", "третий"]);
	});
});

describe("«Показ»: кадр", () => {
	it("карточка — посередине над панелью, не крупнее предела", () => {
		const v = frameView([{ x: 100, y: 100, w: 100, h: 40 }], 1000, 700, { min: 0.25, max: 1.6 })!;
		expect(v.scale).toBe(1.6);
		const cx = v.tx + 150 * v.scale;
		const cy = v.ty + 120 * v.scale;
		expect(cx).toBeCloseTo(500);
		expect(cy).toBeCloseTo(SHOW_PAD.top + (700 - SHOW_PAD.top - SHOW_PAD.bottom) / 2);
	});

	it("большое — целиком в кадре, но не мельче предела", () => {
		const v = frameView([{ x: 0, y: 0, w: 3000, h: 400 }], 1000, 700, { min: 0.25, max: 1.6 })!;
		expect(v.scale).toBeCloseTo((1000 - SHOW_PAD.x * 2) / 3000);
		const tiny = frameView([{ x: 0, y: 0, w: 30000, h: 400 }], 1000, 700, { min: 0.25, max: 1.6 })!;
		expect(tiny.scale).toBe(0.25);
		expect(frameView([], 1000, 700, { min: 0.25, max: 1.6 })).toBeNull();
	});
});
