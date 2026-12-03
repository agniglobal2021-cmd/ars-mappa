import { strToU8, zipSync } from "fflate";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { ImportError, escapeText, importMap, nearestTone } from "../../src/core/importer";
import { plainText } from "../../src/core/inline";
import { parseList, serializeDoc } from "../../src/core/parse";

const win = new Window();
const parseXml = (t: string) => new win.DOMParser().parseFromString(t, "application/xml") as unknown as Document;
const run = (name: string, data: Uint8Array) => importMap(name, data, { parseXml, useTab: true });
const lines = (r: ReturnType<typeof run>, i = 0) => serializeDoc(r.maps[i].doc);

describe("текст из чужих карт не ломает список", () => {
	it("разметка и начало строки экранируются, видно то же, что было", () => {
		const cases = ["1. Введение", "- не пункт", "> не цитата", "# не заголовок", "#тег", "a*b*c", "100% и %%", "[[не ссылка]]", "[x] не задача", "snake_case и _курсив_", "цена $5 и $10", "C:\\путь\\к", "==не выделение=="];
		for (const c of cases) {
			const t = escapeText(c);
			const doc = parseList(["- Центр", `\t- ${t}`]);
			const n = doc.root.children[0];
			expect(n.children.length, c).toBe(0);
			expect(n.task, c).toBe(null);
			expect(plainText(n.text), c).toBe(c);
		}
		expect(escapeText("1. Введение")).toBe("1\\. Введение");
		expect(escapeText("строка\nдругая")).toBe("строка другая");
	});

	it("цвет — ближайший пигмент палитры, белое — без цвета", () => {
		expect(["#E74C3C", "#F39C12", "#F1C40F", "#2ECC71", "#3498DB", "#9B59B6", "#6D4C41", "#7F8C8D", "#FFFFFF", "#fafafa", "rgba(0,0,0,0)"].map(nearestTone)).toEqual([
			"red",
			"orange",
			"ochre",
			"green",
			"blue",
			"purple",
			"brown",
			"gray",
			undefined,
			undefined,
			undefined,
		]);
	});
});

describe("XMind (новый, content.json)", () => {
	const sheet = {
		id: "s1",
		title: "Лист 1",
		rootTopic: {
			id: "r",
			title: "Путь воина",
			children: {
				attached: [
					{
						id: "a",
						title: "Тело",
						style: { properties: { "svg:fill": "#E74C3C", "fo:font-weight": "bold" } },
						markers: [{ markerId: "priority-1" }, { markerId: "smiley-laugh" }],
						notes: { plain: { content: "Дыхание.\n\n- не пункт" } },
						labels: ["практика"],
						children: {
							attached: [{ id: "a1", title: "Фехтование", href: "xmind:#abc" }, { id: "a2", title: "Бокс", image: { src: "xap:resources/1.png" } }],
							callout: [{ id: "c1", title: "держи спину" }],
						},
						boundaries: [{ id: "b1", range: "(0,0)", title: "Клинок" }, { id: "b2", range: "(0,1)" }],
						// граница над всеми ветками темы — область под самой темой
					},
					{ id: "b", title: "Дух", href: "https://example.org/молитва", style: { properties: { "shape-class": "org.xmind.topicShape.ellipserect", "line-pattern": "dash", "line-color": "#2980B9" } } },
					{ id: "c", title: "Душа", markers: [{ markerId: "task-done" }] },
				],
				detached: [{ id: "f", title: "Свободная мысль", position: { x: 40, y: 260 }, children: { attached: [{ id: "f1", title: "её ветка" }] } }],
			},
			summaries: [{ id: "sum", range: "(0,1)", topicId: "x" }],
			// граница над двумя ветками из трёх — так области в Mappa не бывает
			boundaries: [{ id: "b3", range: "(0,1)", title: "Тело и дух" }],
		},
		relationships: [{ id: "r1" }, { id: "r2" }],
	};
	const file = zipSync({ "content.json": strToU8(JSON.stringify([sheet, { id: "s2", rootTopic: { id: "r2", title: "Второй лист" } }])), "metadata.json": strToU8("{}"), "resources/1.png": new Uint8Array([1, 2, 3]) });

	it("темы, вложенность, заметки, выноски, ссылки, цвета, формы, линии, значки, задачи, области", () => {
		const r = run("Путь.xmind", file);
		expect(r.format).toBe("XMind");
		expect(r.maps.map((m) => m.title)).toEqual(["Путь воина", "Второй лист"]);
		expect(lines(r)).toEqual([
			"- Путь воина",
			"\t- Тело %%@цвет:киноварь жирно значок:важно область%%",
			"\t\t- Дыхание. %%@пояснение:свёрнуто%%",
			"",
			"\t\t\t\\- не пункт",
			"",
			"\t\t\tМетки: практика",
			"\t\t- держи спину %%@пояснение%%",
			"\t\t- Фехтование %%@область:«Клинок»%%",
			"\t\t- Бокс",
			"\t- [Дух](https://example.org/молитва) %%@форма:овал линия:пунктир,лазурь%%",
			"\t- [x] Душа",
			"- Свободная мысль %%@свободно 40,260%%",
			"\t- её ветка",
		]);
		expect(lines(r, 1)).toEqual(["- Второй лист"]);
	});

	it("говорит, что пропущено", () => {
		const r = run("Путь.xmind", file);
		expect(r.skipped).toEqual([
			"стрелки между темами — 2",
			"картинки — 1",
			"итоги (скобки над несколькими темами) — 1",
			"области на несколько веток сразу — 1 (в Mappa область — под одной веткой)",
			"ссылки на другие темы внутри файла — 1",
			"значки без пары в Mappa — 1: smiley-laugh",
		]);
		expect(r.count).toBe(9);
	});
});

describe("XMind 8 (content.xml)", () => {
	const content = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:svg="http://www.w3.org/2000/svg" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink" version="2.0">
<sheet id="s1"><topic id="r" structure-class="org.xmind.ui.map.unbalanced"><title>Алхимия</title>
<children><topics type="attached">
<topic id="a" style-id="st1"><title>Сера</title><notes><plain>горит</plain></notes><marker-refs><marker-ref marker-id="symbol-question"/></marker-refs></topic>
<topic id="b" xlink:href="https://ru.wikipedia.org/wiki/Ртуть"><title>Ртуть</title><xhtml:img xhtml:src="xap:attachments/a.png"/></topic>
</topics><topics type="detached"><topic id="d"><position svg:x="-120" svg:y="-90"/><title>Плавает</title></topic></topics></children>
<boundaries><boundary id="bb" range="(1,1)" style-id="st2"><title>Металл</title></boundary></boundaries>
</topic><relationships><relationship id="rel" end1="a" end2="b"/></relationships><title>Лист</title></sheet></xmap-content>`;
	const styles = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<xmap-styles xmlns="urn:xmind:xmap:xmlns:style:2.0" xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:svg="http://www.w3.org/2000/svg" version="2.0">
<automatic-styles><style id="st1" type="topic"><topic-properties svg:fill="#F1C40F" shape-class="org.xmind.topicShape.underline"/></style>
<style id="st2" type="boundary"><boundary-properties svg:fill="#2ECC71"/></style></automatic-styles></xmap-styles>`;
	const file = zipSync({ "content.xml": strToU8(content), "styles.xml": strToU8(styles), "META-INF/manifest.xml": strToU8("<manifest/>") });

	it("темы, стили из styles.xml, граница-область, отчёт", () => {
		const r = run("Алхимия.xmind", file);
		expect(lines(r)).toEqual([
			"- Алхимия",
			"\t- Сера %%@цвет:охра форма:текст значок:вопрос%%",
			"\t\t- горит %%@пояснение%%",
			"\t- [Ртуть](https://ru.wikipedia.org/wiki/Ртуть) %%@область:ярь«Металл»%%",
			"- Плавает %%@свободно -120,-90%%",
		]);
		expect(r.skipped).toEqual(["стрелки между темами — 1", "картинки — 1"]);
	});
});

describe("OPML и FreeMind", () => {
	it("OPML из MindNode: несколько тем верхнего уровня — центр по заголовку, заметки — пояснениями", () => {
		const opml = `<?xml version="1.0" encoding="utf-8"?>
<opml version="2.0"><head><title>Книги</title></head><body>
<outline text="Юнг" _note="Психология и алхимия"><outline text="Mysterium Coniunctionis"/></outline>
<outline text="Элиаде" _status="checked"/>
<outline text="Сайт" type="link" url="https://example.org"/>
</body></opml>`;
		const r = run("Книги.opml", strToU8(opml));
		expect(r.format).toBe("OPML");
		expect(lines(r)).toEqual(["- Книги", "\t- Юнг", "\t\t- Психология и алхимия %%@пояснение%%", "\t\t- Mysterium Coniunctionis", "\t- [x] Элиаде", "\t- [Сайт](https://example.org)"]);
		expect(r.skipped).toEqual([]);
	});

	it("FreeMind: стороны, значки, облако-область, заметки, стрелки", () => {
		const mm = `<map version="1.0.1">
<node TEXT="Tria prima" COLOR="#000000">
<node TEXT="Сера" POSITION="right" BACKGROUND_COLOR="#ffcc99" STYLE="bubble"><icon BUILTIN="idea"/><edge COLOR="#990000" WIDTH="4"/>
<richcontent TYPE="NOTE"><html><head></head><body><p>душа</p><p>то, что горит</p></body></html></richcontent>
<arrowlink DESTINATION="ID_2"/></node>
<node TEXT="Соль" POSITION="left"><cloud COLOR="#ccffcc"/><node COLOR="#000000"><richcontent TYPE="NODE"><html><body><p><b>тело</b></p></body></html></richcontent></node></node>
</node></map>`;
		const r = run("Tria.mm", strToU8(mm));
		expect(r.format).toBe("FreeMind");
		expect(lines(r)).toEqual([
			"- Tria prima",
			"\t- Сера %%@> цвет:сурик форма:овал значок:идея линия:толстая,киноварь%%",
			"\t\t- душа %%@пояснение:свёрнуто%%",
			"\t\t\tто, что горит",
			"\t- Соль %%@< область:ярь%%",
			"\t\t- тело",
		]);
		expect(r.skipped).toEqual(["стрелки между темами — 1"]);
	});

	it("незнакомый или испорченный файл — понятная ошибка", () => {
		expect(() => run("заметка.txt", strToU8("просто текст"))).toThrow(ImportError);
		expect(() => run("карта.xmind", new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow(ImportError);
		expect(() => run("карта.opml", strToU8("<opml><body><outline text='a'></body>"))).toThrow(ImportError);
	});
});

describe("0.4.1: пустые темы и центр без названия", () => {
	it("центр без названия — по имени файла, пустые темы не переносятся и попадают в отчёт", () => {
		const src = `<?xml version="1.0"?><opml version="2.0"><body><outline text=""><outline text="   "/><outline text="Один"/><outline text=""><outline text="внутри"/></outline></outline></body></opml>`;
		const r = run("Мой план.opml", strToU8(src));
		expect(r.maps[0].title).toBe("Мой план");
		expect(lines(r)).toEqual(["- Мой план", "\t- Один", "\t- ", "\t\t- внутри"]);
		expect(r.skipped).toContain("пустые темы без текста — 1");
	});
});
