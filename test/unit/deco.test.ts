import { describe, expect, it } from "vitest";
import { decoTokens, effectiveStyles, parseMarks, plainLook, resolveLook, toggleWrap, tokenize, wrapsOf } from "../../src/core/deco";
import { editText, splitNote } from "../../src/core/model";
import { findMapBlocks, parseList, parseMapAt, replaceMapBlock, serializeDoc } from "../../src/core/parse";

describe("пометки оформления %%@…%%", () => {
	it("старые метки места читаются как раньше", () => {
		expect(parseMarks(">")).toMatchObject({ side: 1, pos: null });
		expect(parseMarks("<")).toMatchObject({ side: -1 });
		expect(parseMarks("120,-40")).toMatchObject({ pos: { x: 120, y: -40 } });
	});

	it("слова оформления: стиль, цвет, форма, размер, значок, линия, пояснение, область", () => {
		const p = parseMarks("> стиль:«Мой стиль» цвет:охра заливка:сплошная форма:овал размер:крупно жирно значок:книга линия:пунктир,толстая,киноварь пояснение:свёрнуто область:лазурь«Тело и дух»");
		expect(p.side).toBe(1);
		expect(p.deco).toEqual({
			style: "Мой стиль",
			color: "ochre",
			solid: true,
			shape: "oval",
			size: "big",
			bold: true,
			icon: "книга",
			linePattern: "dash",
			lineWidth: "thick",
			lineColor: "red",
			note: "folded",
			area: { color: "blue", label: "Тело и дух" },
		});
	});

	it("незнакомые слова сохраняются как есть", () => {
		const doc = parseList(["- Центр", "\t- мысль %%@> будущее:слово цвет:ярь%%"]);
		expect(doc.root.children[0].deco).toEqual({ color: "green", unknown: ["будущее:слово"] });
		expect(serializeDoc(doc)).toEqual(["- Центр", "\t- мысль %%@> цвет:ярь будущее:слово%%"]);
	});

	it("кавычки «…» держат пробелы вместе", () => {
		expect(tokenize("стиль:«Мой стиль» цвет:охра")).toEqual(["стиль:«Мой стиль»", "цвет:охра"]);
	});

	it("оформление у центра, у пункта без текста и вместе с местом — туда и обратно без потерь", () => {
		const src = ["- Путь воина %%@цвет:сепия форма:овал%%", "\t- Тело %%@< стиль:Раздел%%", "\t\t- Бокс %%@40,-20 значок:огонь%%", "\t\t- %%@цвет:киноварь%%", "\t\t\t- задача %%@пояснение%%"];
		expect(serializeDoc(parseList(src))).toEqual(src);
	});

	it("знакомые слова пишутся в одном порядке и одним написанием", () => {
		const doc = parseList(["- a %%@линия:киноварь,точки значок:Книга цвет:Лазурит стиль:Вопрос%%"]);
		expect(serializeDoc(doc)).toEqual(["- a %%@стиль:Вопрос цвет:лазурь значок:книга линия:точки,киноварь%%"]);
	});
});

describe("стили карты", () => {
	const note = ["# Путь", "", "%% карта %%", "%%стили", "Вопрос: цвет:сурик форма:текст", "Тезис: цвет:ярь жирно значок:звезда", "%%", "- Центр", "\t- зачем? %%@стиль:вопрос%%", "", "Текст."];

	it("блок стилей под `%% карта %%` входит в карту", () => {
		const [b] = findMapBlocks(note);
		expect(b).toEqual({ index: 0, markerLine: 2, startLine: 3, listStart: 7, endLine: 8, kind: "map", version: 1 });
	});

	it("стили читаются, свой «Вопрос» заменяет встроенный, мысль берёт стиль без учёта регистра", () => {
		const { doc } = parseMapAt(note.join("\n"), 0)!;
		expect(doc.styles.map((s) => s.name)).toEqual(["Вопрос", "Тезис"]);
		const all = effectiveStyles(doc.styles);
		expect(all.map((s) => s.name)).toEqual(["Раздел", "Вопрос", "Источник", "Идея", "Тезис"]);
		const look = resolveLook(doc.root.children[0].deco, all);
		expect(look).toMatchObject({ color: "orange", shape: "text" });
		expect(look.icon).toBeUndefined();
	});

	it("карта со стилями записывается обратно целиком; без своих стилей блок исчезает", () => {
		const { doc } = parseMapAt(note.join("\n"), 0)!;
		expect(serializeDoc(doc)).toEqual(note.slice(3, 9));
		doc.styles = [];
		const next = replaceMapBlock(note.join("\n"), 0, serializeDoc(doc))!;
		expect(next.split("\n")).toEqual(["# Путь", "", "%% карта %%", "- Центр", "\t- зачем? %%@стиль:Вопрос%%".replace("Вопрос", "вопрос"), "", "Текст."]);
	});

	it("незакрытый блок стилей — не карта (ничего не потерять)", () => {
		expect(findMapBlocks(["%% карта %%", "%%стили", "Вопрос: цвет:охра", "- a"])).toEqual([]);
	});

	it("свой стиль своей мысли сам по себе: своё поверх стиля", () => {
		const doc = parseList(["- a %%@стиль:Идея цвет:лазурь%%"]);
		expect(resolveLook(doc.root.deco, effectiveStyles([]))).toEqual({ color: "blue", icon: "идея" });
	});
});

describe("жирный, курсив, зачёркнутый, выделение на весь текст", () => {
	it("включаются и выключаются, не мешая друг другу", () => {
		let t = "Мысль";
		t = toggleWrap(t, "strong");
		expect(t).toBe("**Мысль**");
		t = toggleWrap(t, "em");
		expect(t).toBe("**_Мысль_**");
		expect([...wrapsOf(t)].sort()).toEqual(["em", "strong"]);
		t = toggleWrap(t, "strong");
		expect(t).toBe("_Мысль_");
		t = toggleWrap(t, "mark");
		t = toggleWrap(t, "del");
		expect(t).toBe("_==~~Мысль~~==_");
		t = toggleWrap(toggleWrap(toggleWrap(t, "em"), "mark"), "del");
		expect(t).toBe("Мысль");
	});

	it("жирный кусками — весь текст становится жирным без вложенных звёздочек", () => {
		expect(toggleWrap("о **мече** и **щите**", "strong")).toBe("**о мече и щите**");
		expect(wrapsOf("*а* и *б*").size).toBe(0);
	});
});

describe("многострочные пояснения", () => {
	it("строки пояснения — строки-продолжения пункта, пункт-подобные строки защищены", () => {
		const { text, extra } = splitNote("Первая\n\nвторая\n- не пункт\n");
		expect(text).toBe("Первая");
		expect(extra).toEqual([
			{ text: "вторая", blankBefore: 1 },
			{ text: "\\- не пункт", blankBefore: 0 },
		]);
		const doc = parseList(["- Центр", "\t- Мысль", "\t\t- Первая %%@пояснение%%"]);
		const note = doc.root.children[0].children[0];
		note.text = text;
		note.extra = extra;
		const lines = serializeDoc(doc);
		expect(lines).toEqual(["- Центр", "\t- Мысль", "\t\t- Первая %%@пояснение%%", "", "\t\t\tвторая", "\t\t\t\\- не пункт"]);
		const again = parseList(lines).root.children[0].children[0];
		expect(again.children.length).toBe(0);
		expect(editText(again, true)).toBe("Первая\n\nвторая\n- не пункт");
	});
});

describe("0.4.1: отмены поверх стиля и прощённые ошибки записи", () => {
	it("«обычно», «пусто», «обычная», «ветки» читаются и пишутся обратно", () => {
		const m = parseMarks("стиль:Раздел размер:обычно значок:пусто линия:обычная,ветки");
		expect(m.deco).toMatchObject({ style: "Раздел", size: "normal", icon: "", lineWidth: "normal", lineColor: "branch" });
		expect(m.deco.unknown).toBeUndefined();
		const doc = parseList(["- Центр", "\t- мысль %%@стиль:Раздел размер:обычно значок:пусто линия:обычная,ветки%%"]);
		expect(serializeDoc(doc)[1]).toBe("\t- мысль %%@стиль:Раздел размер:обычно значок:пусто линия:обычная,ветки%%");
	});

	it("отмена побеждает стиль, а в новый стиль не попадает", () => {
		const styles = effectiveStyles([]);
		const look = resolveLook(parseMarks("стиль:Вопрос значок:пусто").deco, styles);
		expect(look.icon).toBe("");
		expect(look.shape).toBe("oval");
		expect(plainLook({ ...look, size: "normal", lineColor: "branch", solid: false, shape: "frame" })).toEqual({ color: "red", linePattern: "dash" });
	});

	it("значок «нет» — это значок, а не отмена", () => {
		expect(parseMarks("значок:нет").deco.icon).toBe("нет");
	});

	it("область с лишним двоеточием перед подписью рисуется", () => {
		expect(parseMarks("область:охра:«Утро»").deco.area).toEqual({ color: "ochre", label: "Утро" });
		expect(parseMarks("область:охра«Утро»").deco.area).toEqual({ color: "ochre", label: "Утро" });
	});

	it("«+N» у свёрнутой ветки — без пояснений", () => {
		const doc = parseList(["- Центр", "\t- мысль", "\t\t- пояснение %%@пояснение%%", "\t\t- ветка", "\t\t\t- лист"]);
		expect(doc.root.children[0].countDescendants()).toBe(2);
	});
});

describe("0.6.3: размер уголком — ширина и высота", () => {
	it("читает и пишет ширину и высоту", () => {
		const m = parseMarks("> ширина:360 высота:240 цвет:охра");
		expect(m.deco.box).toEqual({ w: 360, h: 240 });
		expect(m.deco.unknown).toBeUndefined();
		expect(decoTokens(m.deco)).toEqual(["цвет:охра", "ширина:360", "высота:240"]);
	});
	it("только ширина — у обычной мысли", () => {
		const m = parseMarks("ширина:200");
		expect(m.deco.box).toEqual({ w: 200 });
		expect(decoTokens(m.deco)).toEqual(["ширина:200"]);
	});
	it("за пределами — подрезается, мусор — незнакомое слово", () => {
		expect(parseMarks("ширина:5").deco.box).toEqual({ w: 80 });
		expect(parseMarks("высота:9999").deco.box).toEqual({ h: 1200 });
		const bad = parseMarks("ширина:широко");
		expect(bad.deco.box).toBeUndefined();
		expect(bad.deco.unknown).toEqual(["ширина:широко"]);
	});
	it("строка карты сохраняет размер при разборе и записи", () => {
		const doc = parseList(["- Центр", "\t- ![[Заказы]] %%@> ширина:320 высота:200%%"], { title: "Т", defaultUseTab: true });
		const n = doc.root.children[0];
		expect(n.deco.box).toEqual({ w: 320, h: 200 });
		expect(serializeDoc(doc).join("\n")).toContain("- ![[Заказы]] %%@> ширина:320 высота:200%%");
	});
});
