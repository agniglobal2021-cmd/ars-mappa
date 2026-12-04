import { describe, expect, it } from "vitest";
import { collectionKey, mapProps } from "../../src/core/props";

describe("0.6.3: свойства карты для дашборда", () => {
	it("обложка, закрепление, коллекции списком", () => {
		const p = mapProps(['---', 'обложка: "[[Работа (обложка).jpg]]"', "закреплено: true", "коллекции:", '  - "Работа"', "  - Магия", "  - магия", "---", "%% карта %%", "- Работа"].join("\n"));
		expect(p).toEqual({ cover: "Работа (обложка).jpg", pinned: true, collections: ["Работа", "Магия"] });
	});
	it("коллекции в строку, нет свойств — пусто", () => {
		expect(mapProps("---\nколлекции: [Работа, «Тело»]\nзакреплено: false\n---\n").collections).toEqual(["Работа", "«Тело»"]);
		expect(mapProps("%% карта %%\n- А")).toEqual({ cover: null, pinned: false, collections: [] });
		expect(mapProps("---\nколлекции: Одна\n---\n").collections).toEqual(["Одна"]);
	});
	it("имя коллекции без регистра и ё", () => {
		expect(collectionKey(" Ёлки  Палки ")).toBe(collectionKey("елки палки"));
	});
});
