import { describe, expect, it } from "vitest";
import { indexText } from "../../src/core/catalog";
import { wikilinksOf } from "../../src/core/inline";
import { parseList, serializeDoc } from "../../src/core/parse";

describe("ссылки в мысли", () => {
	it("находит [[ссылки]] и подписи, вставки пропускает", () => {
		expect(wikilinksOf("[[Фехтование]] как **[[Молитва|молитва]]** и ![[картинка.png]]")).toEqual([
			{ target: "Фехтование", alias: null },
			{ target: "Молитва", alias: "молитва" },
		]);
		expect(wikilinksOf("просто текст")).toEqual([]);
	});
});

describe("ветка отдельной картой", () => {
	const doc = parseList(["- Путь воина", "\t- Тело %%@<%%", "\t\t- Стрельба", "\t\t\t- лицензия", "\t\t\t- тир %%@40,30%%", "\t\t- Бокс"]);
	const strelba = doc.root.children[0].children[0];

	it("узел становится центром, всё, что на нём, — с ним", () => {
		const sub = doc.extract(strelba);
		expect(serializeDoc(sub)).toEqual(["- Стрельба", "\t- лицензия", "\t- тир %%@40,30%%"]);
		expect(sub.virtual).toBe(false);
	});

	it("исходная карта не меняется", () => {
		doc.extract(strelba);
		expect(serializeDoc(doc)).toEqual(["- Путь воина", "\t- Тело %%@<%%", "\t\t- Стрельба", "\t\t\t- лицензия", "\t\t\t- тир %%@40,30%%", "\t\t- Бокс"]);
	});

	it("ветка первого уровня теряет свою сторону", () => {
		expect(serializeDoc(doc.extract(doc.root.children[0]))[0]).toBe("- Тело");
	});

	it("пробелы вместо табов сохраняются, отступ сверху — нет", () => {
		const d = parseList(["  - Центр", "      - Ветка", "          - лист"]);
		expect(serializeDoc(d.extract(d.root.children[0]))).toEqual(["- Ветка", "    - лист"]);
	});
});

describe("карты в тексте заметки", () => {
	it("заметка-карта: центр, мысли, ссылки, отдельная", () => {
		const text = "---\nтеги: карта\n---\n%% карта %%\n- Путь воина\n\t- Тело\n\t\t- [[Фехтование]]\n\t\t- [[Стрельба|стрелять]] и бегать\n";
		const [m] = indexText("Карты/Путь воина.md", "Путь воина", text, true);
		expect(m.title).toBe("Путь воина");
		expect(m.count).toBe(4);
		expect(m.standalone).toBe(true);
		expect(m.links).toEqual([
			{ target: "Фехтование", path: [0, 0] },
			{ target: "Стрельба", path: [0, 1] },
		]);
		expect(m.texts.map((t) => t.text)).toEqual(["Путь воина", "Тело", "Фехтование", "стрелять и бегать"]);
	});

	it("карта внутри заметки с текстом — не отдельная; придуманный центр не считается", () => {
		const text = "# Сера\n\nТекст заметки.\n\n%% карта %%\n- горит\n- душа вещи\n";
		const [m] = indexText("Сера.md", "Сера", text, true);
		expect([m.title, m.count, m.standalone]).toEqual(["Сера", 2, false]);
	});

	it("без карты — пусто", () => {
		expect(indexText("a.md", "a", "- просто список\n%% комментарий %%", true)).toEqual([]);
	});
});
