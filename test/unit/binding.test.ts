import { describe, expect, it } from "vitest";
import {
	appendBlockId,
	blockLinksOf,
	boundTasks,
	branchCounts,
	carryIds,
	chainOf,
	insertTask,
	isOpenStatus,
	linkLabel,
	newBlockId,
	nodeLink,
	pathLabel,
	rewriteBlockLinks,
	rewriteBlockRefs,
	setTaskStatus,
	taskLine,
} from "../../src/core/binding";
import { indexText } from "../../src/core/catalog";
import { importMap } from "../../src/core/importer";
import { parseList, parseMapAt, serializeDoc } from "../../src/core/parse";

const MAP = ["- Путь воина", "\t- Тело %%@>%%", "\t\t- Противостояние", "\t\t\t- Бокс ^box001", "\t\t\t- Фехтование %%@120,-40 стиль:Вопрос%% ^fen002", "\t- Дух %%@<%%"];

describe("id узла в строке карты", () => {
	it("читается после пометок и записывается обратно на то же место", () => {
		const doc = parseList(MAP);
		const box = doc.byPath([0, 0, 0])!;
		const fen = doc.byPath([0, 0, 1])!;
		expect(box.text).toBe("Бокс");
		expect(box.bid).toBe("box001");
		expect(fen.text).toBe("Фехтование");
		expect(fen.bid).toBe("fen002");
		expect(fen.pos).toEqual({ x: 120, y: -40 });
		expect(fen.deco.style).toBe("Вопрос");
		expect(serializeDoc(doc)).toEqual(MAP);
	});

	it("id, написанный до пометок, тоже id; пустая мысль с id не теряет его", () => {
		const doc = parseList(["- Центр", "\t- Бокс ^abc123 %%@>%%", "\t- ^zz9"]);
		expect(doc.root.children[0].bid).toBe("abc123");
		expect(doc.root.children[0].side).toBe(1);
		expect(doc.root.children[1].bid).toBe("zz9");
		expect(doc.root.children[1].text).toBe("");
		expect(serializeDoc(doc)).toEqual(["- Центр", "\t- Бокс %%@>%% ^abc123", "\t- ^zz9"]);
	});

	it("задача и номер — тоже узлы с id; «x^2» без пробела — не id", () => {
		const doc = parseList(["- Центр", "\t- [ ] купить перчатки ^t1", "\t- формула x^2"]);
		expect(doc.root.children[0].task).toBe(" ");
		expect(doc.root.children[0].bid).toBe("t1");
		expect(doc.root.children[1].bid).toBe(null);
		expect(doc.root.children[1].text).toBe("формула x^2");
	});

	it("строка пункта известна — с блоком стилей и без", () => {
		const doc = parseList(["%%стили", "Тезис: жирно", "%%", "- Центр", "\t- Бокс"]);
		expect(doc.root.srcLine).toBe(3);
		expect(doc.root.children[0].srcLine).toBe(4);
		const parsed = parseMapAt(["# Х", "", "%% карта %%", ...MAP].join("\n"), 0)!;
		expect(parsed.block.startLine + parsed.doc.byPath([0, 0, 0])!.srcLine).toBe(6);
	});

	it("переживает перенос пальцем, «Отвязать», «В древо», копию для отмены", () => {
		const doc = parseList(MAP);
		const box = doc.byPath([0, 0, 0])!;
		doc.move(box, doc.root, 0);
		expect(doc.root.children[0].bid).toBe("box001");
		box.free = true;
		box.pos = { x: 10, y: 10 };
		const again = parseList(serializeDoc(doc));
		expect([...again.walk()].find((n) => n.text === "Бокс")!.bid).toBe("box001");
		expect(doc.clone().find(box.id)!.bid).toBe("box001");
		const tree = parseList(MAP).extract(parseList(MAP).byPath([0])!);
		const t2 = parseList(MAP);
		const sub = t2.extract(t2.byPath([0])!);
		expect(sub.root.text).toBe("Тело");
		expect([...sub.walk()].map((n) => n.bid).filter(Boolean)).toEqual(["box001", "fen002"]);
		expect(serializeDoc(sub)).toContain("\t\t- Бокс ^box001");
		expect(tree.root.text).toBe("Тело");
	});

	it("отмена не снимает поставленный id", () => {
		const doc = parseList(["- Центр", "\t- Бокс"]);
		const before = doc.clone();
		doc.root.children[0].bid = "new001";
		carryIds(doc, before);
		expect(before.root.children[0].bid).toBe("new001");
	});

	it("импорт: тема с id в конце сохраняет id", () => {
		const opml = `<?xml version="1.0"?><opml version="2.0"><body><outline text="Путь"><outline text="Бокс ^box001"/></outline></body></opml>`;
		const r = importMap("путь.opml", new TextEncoder().encode(opml), {
			parseXml: (t) => new DOMParser().parseFromString(t, "application/xml"),
			useTab: true,
		});
		const n = r.maps[0].doc.root.children[0];
		expect(n.text).toBe("Бокс");
		expect(n.bid).toBe("box001");
		expect(serializeDoc(r.maps[0].doc)).toEqual(["- Путь", "\t- Бокс ^box001"]);
	});
});

describe("новый id", () => {
	it("шесть знаков, первая — буква, занятые пропускаются", () => {
		const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.1, 0.2, 0.3, 0.4, 0.5];
		let i = 0;
		const id = newBlockId((x) => x === "aaaaaa", () => seq[i++ % seq.length]);
		expect(id).toMatch(/^[a-z][a-z0-9]{5}$/);
		expect(id).not.toBe("aaaaaa");
		expect(appendBlockId("\t- Бокс %%@>%%  ", "q1w2e3")).toBe("\t- Бокс %%@>%% ^q1w2e3");
	});
});

describe("ссылки и задачи", () => {
	it("ссылка на узел и строка задачи", () => {
		expect(nodeLink("Путь воина", "box001", "**Бокс** | [x]")).toBe("[[Путь воина#^box001|Бокс x]]");
		expect(linkLabel("")).toBe("узел");
		expect(taskLine("", "[[К#^a|Б]]")).toBe("- [ ] [[К#^a|Б]]");
		expect(taskLine("  купить  перчатки ", "[[К#^a|Б]]")).toBe("- [ ] купить перчатки [[К#^a|Б]]");
	});

	it("находит блок-ссылки — вики и Markdown", () => {
		const l = blockLinksOf("- [ ] x [[Путь воина#^box001|Бокс]] и [тут](03%20Resources/Карты/Путь.md#^fen002) и [[Заметка#Раздел]]");
		expect(l.map((k) => [k.target, k.id, k.alias])).toEqual([
			["Путь воина", "box001", "Бокс"],
			["03 Resources/Карты/Путь.md", "fen002", "тут"],
		]);
	});

	it("задачи заметки со ссылками на узлы: текст без ссылки, статус", () => {
		const note = [
			"# 03 декабря 2026",
			"- [ ] купить перчатки [[Путь воина#^box001|Бокс]]",
			"- [x] сделано [[Путь воина#^box001|Бокс]]",
			"- [ ] без узла",
			"```",
			"- [ ] в коде [[Путь воина#^box001]]",
			"```",
			"\t- [/] начал [[Путь#^fen002]] ^own1",
		].join("\n");
		const t = boundTasks(note);
		expect(t.map((x) => [x.line, x.status, x.text, x.links.map((k) => k.id)])).toEqual([
			[1, " ", "купить перчатки", ["box001"]],
			[2, "x", "сделано", ["box001"]],
			[7, "/", "начал", ["fen002"]],
		]);
		expect(t.filter((x) => isOpenStatus(x.status)).length).toBe(2);
		expect(setTaskStatus(note, 1, true)!.split("\n")[1]).toBe("- [x] купить перчатки [[Путь воина#^box001|Бокс]]");
		expect(setTaskStatus(note, 0, true)).toBe(null);
	});

	it("задача ложится в раздел «Задачи», а без него — в конец заметки", () => {
		const withSection = ["# День", "## Задачи", "- [ ] старая", "", "## Заметки", "текст"].join("\n");
		expect(insertTask(withSection, "- [ ] новая").split("\n")).toEqual(["# День", "## Задачи", "- [ ] старая", "- [ ] новая", "", "## Заметки", "текст"]);
		expect(insertTask("# День\nтекст\n\n", "- [ ] новая")).toBe("# День\nтекст\n- [ ] новая\n");
		expect(insertTask("", "- [ ] новая")).toBe("- [ ] новая\n");
	});

	it("переписывает ссылки на переехавшие узлы и не трогает остальные", () => {
		const text = "- [ ] a [[Путь воина#^box001|Бокс]]\n- ![[Путь воина#^box001]]\n- [[Путь воина#^other]]\n- [b](Путь%20воина.md#^box001)";
		const res = rewriteBlockLinks(text, (target, id) => (id === "box001" ? "Бокс" : null));
		expect(res.count).toBe(3);
		expect(res.text).toBe("- [ ] a [[Бокс#^box001|Бокс]]\n- ![[Бокс#^box001]]\n- [[Путь воина#^other]]\n- [b](%D0%91%D0%BE%D0%BA%D1%81#^box001)");
	});

	it("переписывает и id: центр вложенного древа стал дверью", () => {
		const text = "- [[Вложенное#^root01|Центр]] и [[Вложенное#^a00001]] и ![[Вложенное#^root01]]";
		const res = rewriteBlockRefs(text, (target, id) => (id === "root01" ? { target: "Родитель", id: "door01" } : id === "a00001" ? { target: "Родитель" } : null));
		expect(res.count).toBe(3);
		expect(res.text).toBe("- [[Родитель#^door01|Центр]] и [[Родитель#^a00001]] и ![[Родитель#^door01]]");
		// ничего не поменялось — ничего не считается
		expect(rewriteBlockRefs(text, (target, id) => ({ target, id })).count).toBe(0);
	});
});

describe("путь и счётчики", () => {
	it("плашка — два последних звена", () => {
		const doc = parseList(MAP);
		expect(chainOf(doc, doc.byPath([0, 0, 0])!)).toEqual(["Путь воина", "Тело", "Противостояние", "Бокс"]);
		expect(pathLabel(chainOf(doc, doc.byPath([0, 0, 0])!))).toBe("Противостояние › Бокс");
		expect(pathLabel(chainOf(doc, doc.root))).toBe("Путь воина");
		const virt = parseList(["- А", "- Б"], { title: "Заголовок" });
		expect(chainOf(virt, virt.root.children[1])).toEqual(["Заголовок", "Б"]);
	});

	it("счётчик по ветке, задача с двумя узлами одной ветки — один раз", () => {
		const doc = parseList(MAP);
		const tasks: Record<string, string[]> = { box001: ["d:1", "d:2"], fen002: ["d:2", "d:3"] };
		const counts = branchCounts(doc, (n) => (n.bid ? (tasks[n.bid] ?? []) : []));
		const id = (p: number[]) => doc.byPath(p)!.id;
		expect(counts.get(id([0, 0, 0]))).toBe(2);
		expect(counts.get(id([0, 0, 1]))).toBe(2);
		expect(counts.get(id([0, 0]))).toBe(3);
		expect(counts.get(doc.root.id)).toBe(3);
		expect(counts.has(id([1]))).toBe(false);
	});

	it("указатель знает узлы, их строки, id и путь", () => {
		const text = ["# Карта", "%% карта %%", ...MAP, "", "## Дальше", "- [ ] не карта"].join("\n");
		const [m] = indexText("Путь.md", "Путь", text, true);
		const box = m.nodes.find((n) => n.bid === "box001")!;
		expect(box.line).toBe(5);
		expect(box.chain).toEqual(["Путь воина", "Тело", "Противостояние", "Бокс"]);
		expect(m.nodes.length).toBe(6);
	});
});
