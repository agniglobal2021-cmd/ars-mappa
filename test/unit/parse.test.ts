import { describe, expect, it } from "vitest";
import { findMapBlocks, parseList, parseMapAt, replaceMapBlock, serializeDoc, splitLines } from "../../src/core/parse";

const note = [
	"---",
	"Тема: Алхимия",
	"---",
	"Все вещи, учил Парацельс, состоят из трёх начал.",
	"",
	"%% карта %%",
	"- Tria prima",
	"\t- Сера",
	"\t\t- душа",
	"\t\t- то, что горит",
	"\t- Ртуть",
	"\t\t- дух",
	"\t\t- течёт и связывает",
	"\t- Соль",
	"\t\t- тело",
	"\t\t- остаётся после огня",
	"",
	"## Три начала",
	"- **Сера** — душа",
];

describe("findMapBlocks", () => {
	it("находит список под `%% карта %%` и не берёт следующий список", () => {
		const blocks = findMapBlocks(note);
		expect(blocks).toEqual([{ index: 0, markerLine: 5, startLine: 6, listStart: 6, endLine: 15, kind: "map", version: 1 }]);
	});

	it("регистр и пробелы в метке не важны, пустая строка между меткой и списком допустима", () => {
		const lines = ["%%КАРТА%%", "", "- a", "  - b", "text after", "", "%%  Карта %%", "- c"];
		const b = findMapBlocks(lines);
		expect(b.map((x) => [x.markerLine, x.startLine, x.endLine])).toEqual([
			[0, 2, 4],
			[6, 7, 7],
		]);
	});

	it("метка без списка — не карта; метка в блоке кода — не карта", () => {
		expect(findMapBlocks(["%% карта %%", "просто текст", "- a"])).toEqual([]);
		expect(findMapBlocks(["```", "%% карта %%", "- a", "```", "- b"])).toEqual([]);
		expect(findMapBlocks(["---", "%% карта %%", "- a", "---", "x"])).toEqual([]);
	});

	it("список кончается на заголовке и после пустой строки с обычным абзацем", () => {
		expect(findMapBlocks(["%% карта %%", "- a", "# H"])[0].endLine).toBe(1);
		expect(findMapBlocks(["%% карта %%", "- a", "", "Абзац"])[0].endLine).toBe(1);
		expect(findMapBlocks(["%% карта %%", "- a", "", "- b", "", "    продолжение b", "", "конец"])[0].endLine).toBe(5);
	});
});

describe("parseList / serializeDoc", () => {
	it("один пункт верхнего уровня — корень", () => {
		const r = parseMapAt(note.join("\n"), 0)!;
		expect(r.doc.virtual).toBe(false);
		expect(r.doc.root.text).toBe("Tria prima");
		expect(r.doc.root.children.map((c) => c.text)).toEqual(["Сера", "Ртуть", "Соль"]);
		expect(r.doc.root.children[1].children.map((c) => c.text)).toEqual(["дух", "течёт и связывает"]);
		expect(r.doc.style.useTab).toBe(true);
	});

	it("несколько пунктов верхнего уровня — корень по заголовку над картой", () => {
		const text = ["# Источники", "%% карта %%", "- [ ] [[Юнг — Психология и алхимия]]", "- [x] Элиаде", "\t- Кузнецы и алхимики"].join("\n");
		const r = parseMapAt(text, 0, { fallbackTitle: "Заметка" })!;
		expect(r.doc.virtual).toBe(true);
		expect(r.doc.rootLabel()).toBe("Источники");
		expect(r.doc.root.children[0].task).toBe(" ");
		expect(r.doc.root.children[0].text).toBe("[[Юнг — Психология и алхимия]]");
		expect(r.doc.root.children[1].task).toBe("x");
		expect(serializeDoc(r.doc)).toEqual(["- [ ] [[Юнг — Психология и алхимия]]", "- [x] Элиаде", "\t- Кузнецы и алхимики"]);
	});

	it("без заголовка корень называется именем заметки", () => {
		const r = parseMapAt("%% карта %%\n- a\n- b", 0, { fallbackTitle: "Моя заметка" })!;
		expect(r.doc.rootLabel()).toBe("Моя заметка");
	});

	it("запись без правок возвращает те же строки: табы", () => {
		const r = parseMapAt(note.join("\n"), 0)!;
		expect(serializeDoc(r.doc)).toEqual(note.slice(6, 16));
	});

	it("запись без правок: пробелы по 2 и по 4, нумерация, продолжения строк, пустые строки", () => {
		const cases = [
			["- a", "  - b", "    - c", "  - d"],
			["- a", "    - b", "        - c"],
			["1. a", "2. b", "   - c", "   - d", "3. e"],
			["- a", "  продолжение a", "  - b", "", "  - c", "  хвост a"],
			["* a", "* b", "", "* c"],
			["- [ ] a", "\t- [x] b", "\t- [/] c"],
		];
		for (const lines of cases) {
			const doc = parseList(lines, { fallbackTitle: "T" });
			expect(serializeDoc(doc), lines.join(" | ")).toEqual(lines);
		}
	});

	it("вложенность по правилам Markdown: один пробел — не вложенный пункт", () => {
		const doc = parseList(["- a", " - b"], { fallbackTitle: "T" });
		expect(doc.virtual).toBe(true);
		expect(doc.root.children.map((c) => c.text)).toEqual(["a", "b"]);
	});

	it("ленивое продолжение без отступа принадлежит пункту", () => {
		const lines = ["%% карта %%", "- a", "\t- b", "хвост без отступа", "", "Абзац"];
		const b = findMapBlocks(lines)[0];
		expect(b.endLine).toBe(3);
		const doc = parseList(lines.slice(b.startLine, b.endLine + 1));
		expect(doc.root.children[0].extra[0].text).toBe("хвост без отступа");
	});
});

describe("правка и запись", () => {
	it("новые пункты наследуют маркер и отметку задачи, нумерация пересчитывается", () => {
		const doc = parseList(["- Тема", "\t1. первый", "\t2. второй", "\t\t- [ ] книга"]);
		const first = doc.root.children[0];
		doc.addSiblingAfter(first).text = "вставлен";
		const book = doc.root.children[2].children[0];
		doc.addSiblingAfter(book).text = "ещё книга";
		expect(serializeDoc(doc)).toEqual(["- Тема", "\t1. первый", "\t2. вставлен", "\t3. второй", "\t\t- [ ] книга", "\t\t- [ ] ещё книга"]);
	});

	it("перенос ветки со всем, что на ней; потомка в себя перенести нельзя", () => {
		const doc = parseList(["- R", "\t- A", "\t\t- a1", "\t- B"]);
		const [A, B] = doc.root.children;
		expect(doc.move(A, A.children[0], 0)).toBe(false);
		expect(doc.move(A, B, 0)).toBe(true);
		expect(serializeDoc(doc)).toEqual(["- R", "\t- B", "\t\t- A", "\t\t\t- a1"]);
	});

	it("уровень вправо и влево", () => {
		const doc = parseList(["- R", "\t- A", "\t- B"]);
		const B = doc.root.children[1];
		expect(doc.indent(B)).toBe(true);
		expect(serializeDoc(doc)).toEqual(["- R", "\t- A", "\t\t- B"]);
		expect(doc.outdent(B)).toBe(true);
		expect(serializeDoc(doc)).toEqual(["- R", "\t- A", "\t- B"]);
	});

	it("пробелы: вложенность под нумерованным пунктом не меньше ширины маркера", () => {
		const doc = parseList(["1. a", "  - b"], { fallbackTitle: "T" });
		// «  - b» при маркере «1. » — не вложенный (нужно 3 пробела): два пункта верхнего уровня
		expect(doc.root.children.length).toBe(2);
		const d2 = parseList(["- R", "  - a"]);
		d2.root.children[0].marker = "1.";
		d2.addChild(d2.root.children[0]).text = "b";
		expect(serializeDoc(d2)).toEqual(["- R", "  1. a", "     - b"]);
	});

	it("удаление последнего пункта придуманного корня оставляет карту живой", () => {
		const r = parseMapAt("## Мысли\n%% карта %%\n- a", 0)!;
		// один пункт — это корень; делаем придуманный корень вручную
		const doc = parseList(["- a", "- b"], { title: "Мысли" });
		doc.remove(doc.root.children[0]);
		doc.remove(doc.root.children[0]);
		expect(serializeDoc(doc)).toEqual(["- Мысли"]);
		expect(r.doc.root.text).toBe("a");
	});

	it("replaceMapBlock меняет только нужную карту", () => {
		const text = ["%% карта %%", "- a", "", "между", "", "%% карта %%", "- b", "\t- c", "", "после"].join("\n");
		const out = replaceMapBlock(text, 1, ["- b", "\t- c", "\t- d"])!;
		expect(splitLines(out)).toEqual(["%% карта %%", "- a", "", "между", "", "%% карта %%", "- b", "\t- c", "\t- d", "", "после"]);
		expect(replaceMapBlock(text, 5, ["- x"])).toBeNull();
	});

	it("CRLF сохраняется", () => {
		const out = replaceMapBlock("x\r\n%% карта %%\r\n- a\r\n\r\ny", 0, ["- b"])!;
		expect(out).toBe("x\r\n%% карта %%\r\n- b\r\n\r\ny");
	});

	it("clone сохраняет id и не делит узлы", () => {
		const doc = parseList(["- R", "\t- A"]);
		const c = doc.clone();
		expect(c.root.children[0].id).toBe(doc.root.children[0].id);
		c.root.children[0].text = "изменено";
		expect(doc.root.children[0].text).toBe("A");
		expect(c.root.children[0].parent).toBe(c.root);
	});
});

import { findMapBlocks as blocksOf, listTopAt, mapInsertion } from "../../src/core/parse";

function apply(lines: string[], ins: ReturnType<typeof mapInsertion>): string[] {
	const text = lines.join("\n");
	const offset = (p: { line: number; ch: number }) => lines.slice(0, p.line).reduce((s, l) => s + l.length + 1, 0) + p.ch;
	return (text.slice(0, offset(ins.from)) + ins.text + text.slice(offset(ins.to))).split("\n");
}

describe("вставка карты в заметку", () => {
	it("курсор на строке текста: карта после неё, с пустыми строками вокруг", () => {
		const lines = ["Абзац", "Следующий абзац"];
		const ins = mapInsertion(lines, 0, "Новая карта");
		const out = apply(lines, ins);
		expect(out).toEqual(["Абзац", "", "%% карта %%", "- Новая карта", "", "Следующий абзац"]);
		expect(out[ins.markerLine]).toBe("%% карта %%");
		expect(blocksOf(out)[0].endLine).toBe(3);
	});

	it("курсор на пустой строке между абзацами", () => {
		const lines = ["Абзац", "", "Дальше"];
		const ins = mapInsertion(lines, 1, "Тема");
		const out = apply(lines, ins);
		expect(out).toEqual(["Абзац", "", "%% карта %%", "- Тема", "", "Дальше"]);
		expect(out[ins.markerLine]).toBe("%% карта %%");
	});

	it("пустая заметка и конец заметки", () => {
		expect(apply([""], mapInsertion([""], 0, "Т"))).toEqual(["%% карта %%", "- Т", ""]);
		const lines = ["Последняя строка"];
		expect(apply(lines, mapInsertion(lines, 0, "Т"))).toEqual(["Последняя строка", "", "%% карта %%", "- Т", ""]);
	});
});

describe("«Сделать список картой»", () => {
	it("находит верх списка, в том числе через пустые строки", () => {
		const lines = ["Текст", "", "- a", "\t- b", "", "- c", "  продолжение", "", "После"];
		expect(listTopAt(lines, 6)).toBe(2);
		expect(listTopAt(lines, 3)).toBe(2);
		expect(listTopAt(lines, 0)).toBeNull();
	});

	it("список, который уже карта, не трогает", () => {
		const lines = ["%% карта %%", "- a", "\t- b"];
		expect(listTopAt(lines, 2)).toBeNull();
	});
});

describe("раскладка карточек в строках списка", () => {
	it("сторона и сдвиг читаются из комментария и пишутся обратно", () => {
		const lines = ["- Tria prima", "\t- Сера %%@<%%", "\t\t- душа %%@40,-25%%", "\t- [ ] Ртуть %%@>%%", "\t- Соль %%@-180,60%%"];
		const doc = parseList(lines);
		const [sera, rtut, sol] = doc.root.children;
		expect(sera.text).toBe("Сера");
		expect(sera.side).toBe(-1);
		expect(sera.children[0].pos).toEqual({ x: 40, y: -25 });
		expect(rtut.task).toBe(" ");
		expect(rtut.text).toBe("Ртуть");
		expect(rtut.side).toBe(1);
		expect(sol.pos).toEqual({ x: -180, y: 60 });
		expect(serializeDoc(doc)).toEqual(lines);
	});

	it("сторона пишется только у веток первого уровня, сдвиг округляется", () => {
		const doc = parseList(["- R", "\t- A", "\t\t- a"]);
		const A = doc.root.children[0];
		A.side = -1;
		A.children[0].side = 1;
		A.children[0].pos = { x: 10.6, y: -3.2 };
		expect(serializeDoc(doc)).toEqual(["- R", "\t- A %%@<%%", "\t\t- a %%@11,-3%%"]);
	});

	it("«Выровнять» убирает сдвиги, но оставляет стороны; перенос к другому родителю сбрасывает сдвиг", () => {
		const doc = parseList(["- R", "\t- A %%@<%%", "\t- B %%@100,20%%", "\t\t- b %%@5,5%%"]);
		expect(doc.hasManualPositions()).toBe(true);
		const [A, B] = doc.root.children;
		doc.move(B.children[0], A, 0);
		expect(A.children[0].pos).toBeNull();
		expect(doc.clearPositions()).toBe(true);
		// у ветки первого уровня остаётся сторона, где она стояла
		expect(serializeDoc(doc)).toEqual(["- R", "\t- A %%@<%%", "\t\t- b", "\t- B %%@>%%"]);
	});

	it("чужие комментарии в тексте пункта не трогаются", () => {
		const doc = parseList(["- R", "\t- мысль %%мой комментарий%%"]);
		expect(doc.root.children[0].text).toBe("мысль %%мой комментарий%%");
		expect(doc.root.children[0].pos).toBeNull();
	});
});

describe("направления, свободные блоки, ветвление", () => {
	it("направление и «свободно» читаются и пишутся обратно без потерь", () => {
		const src = [
			"- Центр",
			"\t- Вниз %%@вниз ветвление:уступом%%",
			"\t\t- Внук %%@столбиком%%",
			"\t- Справа %%@>%%",
			"\t\t- Вверх %%@вверх%%",
			"- Свободный %%@свободно 120,-80%%",
			"\t- его ветка",
			"- Ещё свободный %%@свободно влево%%",
		];
		const doc = parseList(src, { title: "Т" });
		expect(doc.virtual).toBe(false);
		const [down, right, free, free2] = doc.root.children;
		expect(down.dir).toBe("down");
		expect(down.deco.fork).toBe("elbow");
		expect(down.children[0].dir).toBe("column");
		expect(right.side).toBe(1);
		expect(right.children[0].dir).toBe("up");
		expect(free.free).toBe(true);
		expect(free.pos).toEqual({ x: 120, y: -80 });
		expect(free.children[0].free).toBe(false);
		expect(free2.free).toBe(true);
		expect(free2.dir).toBe("left");
		expect(serializeDoc(doc)).toEqual(src);
	});

	it("только свободные блоки рядом с одним пунктом — центр остаётся центром", () => {
		const doc = parseList(["- Центр", "- Плавает %%@свободно%%"], { title: "Т" });
		expect(doc.root.text).toBe("Центр");
		expect(doc.root.children.map((c) => c.free)).toEqual([true]);
	});

	it("перенос к карточке делает свободный блок веткой; «Выровнять» оставляет направления", () => {
		const doc = parseList(["- Центр", "\t- А %%@вниз 10,40%%", "- Плавает %%@свободно 5,5%%"], { title: "Т" });
		const [a, f] = doc.root.children;
		doc.move(f, a, 0);
		expect(f.free).toBe(false);
		doc.tidy();
		expect(a.pos).toBeNull();
		expect(a.dir).toBe("down");
		expect(serializeDoc(doc)).toEqual(["- Центр", "\t- А %%@вниз%%", "\t\t- Плавает"]);
	});
});

describe("как стоят ветки: пометка «ветки:» (1.1)", () => {
	it("читается и пишется обратно; рядом с направлением и ветвлением; у центра тоже", () => {
		const lines = ["- Путь %%@ветки:рукой%%", "\t- Века %%@вниз ветвление:уступом ветки:время%%", "\t\t- I век %%@40,-60%%", "\t- Люди %%@ветки:обе%%", "\t- Дела %%@ветки:порядок%%", "\t- Причины %%@ветки:рыба%%", "\t- План %%@ветки:таблица%%"];
		const doc = parseList(lines, { title: "Т" });
		expect(doc.root.deco.kids).toBe("manual");
		expect(doc.root.children[0].deco.kids).toBe("timeline");
		expect(doc.root.children[0].dir).toBe("down");
		expect(doc.root.children[1].deco.kids).toBe("both");
		expect(doc.root.children[2].deco.kids).toBe("auto");
		expect(doc.root.children[3].deco.kids).toBe("fishbone");
		expect(doc.root.children[4].deco.kids).toBe("table");
		expect(serializeDoc(doc)).toEqual(lines);
	});
	it("незнакомое значение — сохраняется как есть", () => {
		const doc = parseList(["- Центр", "\t- А %%@ветки:спиралью%%"], { title: "Т" });
		expect(doc.root.children[0].deco.kids).toBeUndefined();
		expect(serializeDoc(doc)).toEqual(["- Центр", "\t- А %%@ветки:спиралью%%"]);
	});
});

describe("ось линии времени и сторона ветки: «ось:» и «сторона:» (1.3)", () => {
	it("читаются и пишутся обратно", () => {
		const lines = [
			"- Православие",
			"\t- Соборы %%@ветки:время ось:влево,под,просторно%%",
			"\t\t- I Собор %%@сторона:над%%",
			"\t\t- II Собор",
			"\t- Причины %%@ветки:рыба ось:плотно%%",
			"\t\t- люди %%@сторона:под%%",
		];
		const doc = parseList(lines, { title: "Т" });
		const tl = doc.root.children[0];
		expect(tl.deco.axis).toEqual({ dir: "left", side: "second", step: "loose" });
		expect(tl.children[0].deco.lane).toBe("first");
		expect(tl.children[1].deco.lane).toBeUndefined();
		expect(doc.root.children[1].deco.axis).toEqual({ step: "tight" });
		expect(doc.root.children[1].children[0].deco.lane).toBe("second");
		expect(serializeDoc(doc)).toEqual(lines);
	});
	it("у оси вниз стороны пишутся словами «слева» и «справа»", () => {
		const lines = ["- Путь", "\t- Годы %%@ветки:время ось:вниз,справа%%", "\t\t- детство %%@сторона:слева%%", "\t\t- школа"];
		const doc = parseList(lines, { title: "Т" });
		expect(doc.root.children[0].deco.axis).toEqual({ dir: "down", side: "second" });
		expect(doc.root.children[0].children[0].deco.lane).toBe("first");
		expect(serializeDoc(doc)).toEqual(lines);
		// «над» у оси вниз — то же, что «слева»
		const d2 = parseList(["- Путь", "\t- Годы %%@ветки:время ось:вниз%%", "\t\t- детство %%@сторона:над%%"], { title: "Т" });
		expect(serializeDoc(d2)).toEqual(["- Путь", "\t- Годы %%@ветки:время ось:вниз%%", "\t\t- детство %%@сторона:слева%%"]);
	});
	it("незнакомое значение — сохраняется как есть", () => {
		const doc = parseList(["- Центр", "\t- А %%@ветки:время ось:кругом%%"], { title: "Т" });
		expect(doc.root.children[0].deco.axis).toBeUndefined();
		expect(serializeDoc(doc)).toEqual(["- Центр", "\t- А %%@ветки:время ось:кругом%%"]);
	});
});
