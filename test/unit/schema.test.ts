import { describe, expect, it } from "vitest";
import { threadLinksOf, withoutThreads } from "../../src/core/binding";
import { parseMarks } from "../../src/core/deco";
import { findMapBlocks, markerKind, parseMapAt, serializeDoc, splitLines } from "../../src/core/parse";
import {
	abbrOf,
	addArea,
	addLink,
	addNode,
	areasOf,
	fieldsFor,
	lensesOf,
	linkOf,
	linksAt,
	membersOf,
	readSchema,
	removeItem,
	routeNodes,
	setField,
	setLinkLabel,
} from "../../src/core/schema";
import { parseRelLines, parseRouteLines, parseTypeLines, relLines, routeLines, typeLines } from "../../src/core/schemaFormat";
import { viewFor } from "../../src/core/schemaCanvas";
import { blankTemplate } from "../../src/core/schemaTemplate";
import { familyTemplate, sefirotTemplate } from "../fixtures/schemaTemplates";

const parseText = (text: string) => parseMapAt(text, 0, { fallbackTitle: "Микрокосм" })!;

describe("схема: метка и блоки в начале", () => {
	it("метка «%% схема %%» — схема, «%% карта %%» — карта", () => {
		expect(markerKind("%% схема %%")).toBe("schema");
		expect(markerKind("  %%схема%%")).toBe("schema");
		expect(markerKind("%% карта %%")).toBe("map");
		expect(markerKind("%% картa %%")).toBe(null);
	});

	it("блоки связей, типов и маршрутов в любом порядке", () => {
		const text = ["%% схема %%", "%%маршруты", "Молния: ^a ^b", "%%", "%%связи", "путь: линия:тонкая", "%%", "%%типы", "Сефира: Номер, Имя Бога", "%%", "- А %%@0,0%% ^a", "- Б %%@0,100%% ^b"].join("\n");
		const blocks = findMapBlocks(splitLines(text));
		expect(blocks.length).toBe(1);
		expect(blocks[0].kind).toBe("schema");
		expect(blocks[0].listStart).toBe(10);
		const { doc } = parseText(text);
		expect(doc.kind).toBe("schema");
		expect(doc.virtual).toBe(true);
		expect(doc.root.children.map((n) => n.text)).toEqual(["А", "Б"]);
		expect(doc.relTypes).toEqual([{ name: "путь", arrow: "none", width: "thin" }]);
		expect(doc.nodeTypes).toEqual([{ name: "Сефира", fields: ["Номер", "Имя Бога"] }]);
		expect(doc.routes).toEqual([{ name: "Молния", ids: ["a", "b"] }]);
		// строки пунктов считаются от начала строк карты (с блоками)
		expect(doc.root.children[0].srcLine).toBe(9);
	});

	it("одна строка в схеме — узел, а не центр", () => {
		const { doc } = parseText(["%% схема %%", "- Один %%@10,20%%"].join("\n"));
		expect(doc.virtual).toBe(true);
		expect(doc.title).toBe("Микрокосм");
		expect(doc.root.children[0].pos).toEqual({ x: 10, y: 20 });
		expect(serializeDoc(doc)).toEqual(["- Один %%@10,20%%"]);
	});

	it("типы связей: линия, цвет, стрелки — туда и обратно", () => {
		const lines = ["путь: линия:тонкая", "эманирует: стрелка цвет:охра", "уравновешивает: линия:пунктир цвет:киноварь обе", "соответствует: точки", "своё: что-то"];
		const types = parseRelLines(lines);
		expect(types.map((t) => [t.name, t.arrow, t.pattern ?? null, t.color ?? null])).toEqual([
			["путь", "none", null, null],
			["эманирует", "end", null, "ochre"],
			["уравновешивает", "both", "dash", "red"],
			["соответствует", "none", "dot", null],
			["своё", "none", null, null],
		]);
		expect(relLines(types)).toEqual([
			"%%связи",
			"путь: линия:тонкая",
			"эманирует: цвет:охра стрелка",
			"уравновешивает: линия:пунктир цвет:киноварь обе",
			"соответствует: линия:точки",
			"своё: что-то",
			"%%",
		]);
		expect(parseRelLines(relLines(types).slice(1, -1))).toEqual(types);
	});

	it("типы узлов и маршруты — туда и обратно", () => {
		const types = parseTypeLines(["Сефира: Номер, Имя Бога,  , Номер", "Путь: Буква"]);
		expect(types).toEqual([
			{ name: "Сефира", fields: ["Номер", "Имя Бога"] },
			{ name: "Путь", fields: ["Буква"] },
		]);
		expect(typeLines(types)).toEqual(["%%типы", "Сефира: Номер, Имя Бога", "Путь: Буква", "%%"]);
		const routes = parseRouteLines(["Молния: ^ket ^cho, ^bin ^bad!"]);
		expect(routes).toEqual([{ name: "Молния", ids: ["ket", "cho", "bin"] }]);
		expect(routeLines(routes)).toEqual(["%%маршруты", "Молния: ^ket ^cho ^bin", "%%"]);
	});

	it("пометки схемы: тип, связь, узлы, линза, пара", () => {
		const p = parseMarks("0,120 тип:Сефира пара:^bin связь:путь узлы:^a,^b линза:Души");
		expect(p.pos).toEqual({ x: 0, y: 120 });
		expect(p.deco.ntype).toBe("Сефира");
		expect(p.deco.pair).toBe("bin");
		expect(p.deco.rel).toBe("путь");
		expect(p.deco.members).toEqual(["a", "b"]);
		expect(p.deco.lens).toBe("Души");
		expect(parseMarks("связь").deco.rel).toBe("");
		expect(parseMarks("тип:«Часть души»").deco.ntype).toBe("Часть души");
	});

	it("карта с теми же блоками по-прежнему карта, и стили на месте", () => {
		const text = ["%% карта %%", "%%стили", "Мой: цвет:охра", "%%", "- Центр", "\t- Ветка %%@стиль:Мой%%"].join("\n");
		const { doc, block } = parseText(text);
		expect(block.kind).toBe("map");
		expect(doc.kind).toBe("map");
		expect(doc.virtual).toBe(false);
		expect(doc.styles.map((s) => s.name)).toEqual(["Мой"]);
		expect(serializeDoc(doc)).toEqual(["%%стили", "Мой: цвет:охра", "%%", "- Центр", "\t- Ветка %%@стиль:Мой%%"]);
	});
});

describe("схема: заготовка «Древо сефирот»", () => {
	const text = sefirotTemplate({ daat: true, areas: true });

	it("10 сефир и Даат, 22 пути, типы, маршрут «Молния», области с линзами", () => {
		const { doc } = parseText(text);
		const m = readSchema(doc);
		expect(m.nodes.map((n) => n.label)).toEqual(["Кетер", "Хокма", "Бина", "Хесед", "Гвура", "Тиферет", "Нецах", "Ход", "Йесод", "Малхут", "Даат"]);
		expect(m.links.length).toBe(22);
		expect(m.links.every((l) => l.to && l.type === "путь")).toBe(true);
		const p13 = m.links.find((l) => l.label === "13 · ג")!;
		expect([p13.owner.label, p13.to!.label]).toEqual(["Кетер", "Тиферет"]);
		expect(fieldsFor(doc.nodeTypes, "Путь", p13.fields).map((f) => `${f.name}=${f.value}`)).toEqual(["Буква=Гимель", "Аркан=II Верховная Жрица", "Соответствие=Луна"]);
		expect(doc.nodeTypes.map((t) => t.name)).toEqual(["Сефира", "Путь"]);
		const route = routeNodes(m, doc.routes[0]);
		expect(route.map((n) => n.label)).toEqual(["Кетер", "Хокма", "Бина", "Хесед", "Гвура", "Тиферет", "Нецах", "Ход", "Йесод", "Малхут"]);
		expect(lensesOf(m)).toEqual(["Лики", "Души", "Столпы"]);
		const tif = m.nodes.find((n) => n.label === "Тиферет")!;
		expect(areasOf(m, tif).map((a) => a.label)).toEqual(["Зеир Анпин", "Руах", "Столп Равновесия"]);
		expect(linksAt(m, tif).length).toBe(8);
		const ruach = m.areas.find((a) => a.label === "Руах")!;
		expect(membersOf(m, ruach).map((n) => n.label)).toEqual(["Хесед", "Гвура", "Тиферет", "Нецах", "Ход", "Йесод"]);
		expect(abbrOf(tif, "Номер")).toBe("6");
		expect(abbrOf(tif)).toBe("Т");
		expect(abbrOf(m.nodes.find((n) => n.label === "Даат")!)).toBe("Д");
		const cho = m.nodes.find((n) => n.label === "Хокма")!;
		expect([cho.x, cho.y, cho.pair, cho.type]).toEqual([200, 110, "bin", "Сефира"]);
	});

	it("записывается слово в слово", () => {
		const { doc } = parseText(text);
		expect(["%% схема %%", ...serializeDoc(doc), ""].join("\n")).toBe(text);
	});

	it("без Даата и областей — только древо; занятые id получают «-2»", () => {
		const t = sefirotTemplate({ taken: (id) => id === "ket" || id === "p13" });
		const m = readSchema(parseText(t).doc);
		expect(m.nodes.length).toBe(10);
		expect(m.areas.length).toBe(0);
		expect(m.nodes[0].bid).toBe("ket-2");
		expect(m.links.find((l) => l.label.startsWith("13"))!.bid).toBe("p13-2");
		expect(t).toContain("Молния: ^ket-2 ^cho");
		expect(m.links.every((l) => l.to)).toBe(true);
	});

	it("пустая схема — один узел", () => {
		const m = readSchema(parseText(blankTemplate()).doc);
		expect(m.nodes.map((n) => [n.label, n.x, n.y])).toEqual([["Узел", 0, 0]]);
	});
});

describe("схема: заготовка «Родословная» и подпись издали", () => {
	const text = familyTemplate();

	it("семь человек, девять связей двух типов, линии и поколения — областями", () => {
		const { doc } = parseText(text);
		const m = readSchema(doc);
		expect(m.nodes.map((n) => n.label)).toEqual(["Дед по отцу", "Бабка по отцу", "Дед по матери", "Бабка по матери", "Отец", "Мать", "Я"]);
		expect(m.nodes.every((n) => n.type === "Человек")).toBe(true);
		expect(m.links.length).toBe(9);
		expect(m.links.every((l) => l.to)).toBe(true);
		expect(m.links.filter((l) => l.type === "родитель").length).toBe(6);
		expect(m.links.filter((l) => l.type === "брак").length).toBe(3);
		expect(doc.relTypes.map((t) => t.name)).toEqual(["родитель", "брак"]);
		expect(doc.nodeTypes.map((t) => [t.name, t.fields.join(",")])).toEqual([["Человек", "Годы жизни,Место,Занятие"]]);
		expect(lensesOf(m)).toEqual(["Линии", "Поколения"]);
		const me = m.nodes.find((n) => n.label === "Я")!;
		expect(areasOf(m, me).map((a) => a.label)).toEqual(["Я"]);
		const father = m.nodes.find((n) => n.label === "Отец")!;
		expect(areasOf(m, father).map((a) => a.label)).toEqual(["Линия отца", "Родители"]);
		expect(routeNodes(m, doc.routes[0]).map((n) => n.label)).toEqual(["Я", "Отец", "Дед по отцу", "Бабка по отцу", "Мать", "Дед по матери", "Бабка по матери"]);
	});

	it("записывается слово в слово; занятые id получают «-2»", () => {
		const { doc } = parseText(text);
		expect(["%% схема %%", ...serializeDoc(doc), ""].join("\n")).toBe(text);
		const t = familyTemplate({ taken: (id) => id === "ja" });
		expect(readSchema(parseText(t).doc).nodes.find((n) => n.label === "Я")!.bid).toBe("ja-2");
	});

	it("издали — первая буква; поле «Номер» ничем не особое", () => {
		const m = readSchema(parseText(text).doc);
		expect(m.nodes.map((n) => abbrOf(n))).toEqual(["Д", "Б", "Д", "Б", "О", "М", "Я"]);
		const doc = parseText(text).doc;
		const v = viewFor(readSchema(doc), doc, null);
		expect([v.far, v.field, v.lens]).toEqual([null, "Годы жизни", "Линии"]);
	});

	it("у сефирот издали номер — первое короткое поле типа, вблизи — следующее; своё поле можно выбрать", () => {
		const doc = parseText(sefirotTemplate({ areas: true })).doc;
		const m = readSchema(doc);
		const v = viewFor(m, doc, null);
		expect([v.far, v.field]).toEqual(["Номер", "Имя Бога"]);
		const tif = m.nodes.find((n) => n.label === "Тиферет")!;
		expect(abbrOf(tif, v.far)).toBe("6");
		expect(abbrOf(tif, "Планета")).toBe("Сол");
		expect(abbrOf(tif, null)).toBe("Т");
		// запомненное, без «издали» (из 0.7.0), — по умолчанию; с «издали» — как запомнено
		const old = { lens: null, lens2: null, hidden: [], field: "Архангел", attachments: true };
		expect(viewFor(m, doc, old).far).toBe("Номер");
		expect(viewFor(m, doc, { ...old, far: null }).far).toBe(null);
		expect(viewFor(m, doc, { ...old, far: "Планета" }).far).toBe("Планета");
	});

	it("своё поле с длинными значениями издали не берётся", () => {
		const doc = parseText(["%% схема %%", "%%типы", "Книга: Автор, Год", "%%", "- Идиот %%@0,0 тип:Книга%%", "\t- Автор:: Достоевский", "- Бесы %%@100,0 тип:Книга%%", "\t- Автор:: Достоевский"].join("\n")).doc;
		const v = viewFor(readSchema(doc), doc, null);
		expect([v.far, v.field]).toEqual([null, "Автор"]);
	});
});

describe("схема: правка", () => {
	const base = () => parseText(["%% схема %%", "- А %%@0,0%% ^a", "\t- Номер:: 1", "\t- ![[Заметка]]", "- Б %%@0,100%% ^b", "- В %%@100,0 пара:^a%% ^c"].join("\n")).doc;

	it("поле: поставить, поменять, убрать; новое — после полей, до прикреплённого", () => {
		const doc = base();
		const a = doc.root.children[0];
		expect(setField(a, "Имя Бога", "Эхейе")).toBe(true);
		expect(a.children.map((c) => c.text)).toEqual(["Номер:: 1", "Имя Бога:: Эхейе", "![[Заметка]]"]);
		expect(setField(a, "номер", "2")).toBe(true);
		expect(a.children[0].text).toBe("Номер:: 2");
		expect(setField(a, "Номер", "2")).toBe(false);
		expect(setField(a, "Номер", " ")).toBe(true);
		expect(a.children.map((c) => c.text)).toEqual(["Имя Бога:: Эхейе", "![[Заметка]]"]);
		expect(setField(a, "Нет такого", "")).toBe(false);
	});

	it("связь: пункт со ссылкой ✦ и типом; подпись; читается обратно", () => {
		const doc = base();
		const a = doc.root.children[0];
		const l = addLink(a, "", "b", "эманирует", "к Б");
		expect(l.text).toBe("[[#^b|✦ к Б]]");
		expect(serializeDoc(doc)[2]).toBe("\t- [[#^b|✦ к Б]] %%@связь:эманирует%%");
		const m = readSchema(doc);
		expect(m.links.map((x) => [x.owner.label, x.to?.label, x.type, x.label])).toEqual([["А", "Б", "эманирует", "к Б"]]);
		setLinkLabel(m.links[0], "");
		expect(l.text).toBe("[[#^b|✦]]");
		// связь без пометки — ссылка ✦ одна во всём пункте
		expect(linkOf(Object.assign(l, { deco: {} }))).toEqual({ target: "", id: "b", label: "" });
		// а обычная ссылка на узел — двойник, не связь
		l.text = "[[Магия#^b|Дисциплина]]";
		expect(linkOf(l)).toBe(null);
		// нить с подписью — нить: в тексте карточки её не видно
		expect(threadLinksOf("Бокс [[Магия#^r7|✦ символ]]").length).toBe(1);
		expect(withoutThreads("Бокс [[Магия#^r7|✦ символ]]")).toBe("Бокс");
	});

	it("узел и область: новые пункты; убрать узел — и связи к нему, и из областей, маршрутов и пар", () => {
		const doc = base();
		const n = addNode(doc, "Г", 50.4, 49.6);
		n.bid = "d";
		const area = addArea(doc, "Руах", ["a", "d", "a"], "green", "Души");
		expect(serializeDoc(doc).slice(-2)).toEqual(["- Г %%@50,50%% ^d", "- Руах %%@область:ярь узлы:^a,^d линза:Души%%"]);
		const n2 = addNode(doc, "Д", 0, 0);
		expect(doc.root.children.indexOf(n2)).toBe(doc.root.children.indexOf(area) - 1);
		addLink(doc.root.children[1], "", "a", "путь");
		doc.routes = [{ name: "М", ids: ["a", "b"] }];
		removeItem(doc, doc.root.children[0]);
		const m = readSchema(doc);
		expect(m.nodes.map((x) => x.label)).toEqual(["Б", "В", "Г", "Д"]);
		expect(m.links.length).toBe(0);
		expect(m.areas[0].members).toEqual(["d"]);
		expect(doc.routes[0].ids).toEqual(["b"]);
		expect(m.nodes[1].pair).toBe(null);
	});
});
