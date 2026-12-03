import { describe, expect, it } from "vitest";
import { graftAt, replaceWikilink } from "../../src/core/graft";
import { MapDoc } from "../../src/core/model";
import { parseList, serializeDoc } from "../../src/core/parse";

/** карта из строк списка (и блока стилей, если он есть) */
const doc = (lines: string[], title = "Заметка") => parseList(lines, { title });
const lines = (d: MapDoc) => serializeDoc(d);

describe("«Влить»: ветки вложенного древа становятся ветками двери", () => {
	it("дверь становится обычной карточкой, ветки — на месте по порядку", () => {
		const parent = doc(["- Путь", "\t- Добродетели [[Кардинальные]]", "\t- Пороки"]);
		const nested = doc(["- Кардинальные", "\t- Мудрость", "\t\t- Знание", "\t- Мужество", "\t- Умеренность"]);
		const door = parent.byPath([0])!;
		graftAt(parent, door, nested, "Кардинальные");
		expect(lines(parent)).toEqual(["- Путь", "\t- Добродетели Кардинальные", "\t\t- Мудрость", "\t\t\t- Знание", "\t\t- Мужество", "\t\t- Умеренность", "\t- Пороки"]);
	});

	it("вложенную карту не трогает", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t- а %%@>%%", "\t- б %%@<%%"]);
		const before = lines(nested);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(lines(nested)).toEqual(before);
		expect(nested.root.children).toHaveLength(2);
		expect(nested.root.children[0].parent).toBe(nested.root);
	});

	it("«В древо» и обратно: то же дерево, если не было мест и сторон", () => {
		const text = ["- Путь", "\t- Добродетели", "\t\t- Мудрость", "\t\t\t- Знание", "\t\t- Мужество", "\t- Пороки"];
		const whole = doc(text);
		const sub = whole.extract(whole.byPath([0])!);
		// ветка ушла: на её месте дверь
		const back = doc(text);
		const door = back.byPath([0])!;
		door.text = "[[Добродетели]]";
		door.children = [];
		graftAt(back, door, sub, "Добродетели");
		expect(lines(back)).toEqual(text);
	});

	it("с подписью ссылки: остаётся подпись, а не название центра", () => {
		const parent = doc(["- Путь", "\t- [[Кардинальные|Четыре добродетели]]"]);
		const nested = doc(["- Кардинальные добродетели", "\t- Мудрость"]);
		graftAt(parent, parent.byPath([0])!, nested, "Кардинальные");
		expect(lines(parent)).toEqual(["- Путь", "\t- Четыре добродетели", "\t\t- Мудрость"]);
	});

	it("без подписи: название центра вложенного древа; текст вокруг ссылки остаётся", () => {
		const parent = doc(["- Путь", "\t- см. [[Кардинальные]] подробно"]);
		const nested = doc(["- Четыре добродетели", "\t- Мудрость"]);
		graftAt(parent, parent.byPath([0])!, nested, "Кардинальные");
		expect(parent.byPath([0])!.text).toBe("см. Четыре добродетели подробно");
	});

	it("у придуманного центра — все верхние пункты становятся ветками, а название — заголовок", () => {
		const parent = doc(["- Путь", "\t- [[Список]]"]);
		const nested = doc(["- один", "- два", "\t- два-один", "- три"], "Мой список");
		expect(nested.virtual).toBe(true);
		graftAt(parent, parent.byPath([0])!, nested, "Список");
		expect(lines(parent)).toEqual(["- Путь", "\t- Мой список", "\t\t- один", "\t\t- два", "\t\t\t- два-один", "\t\t- три"]);
	});

	it("пустое древо: дверь — просто карточка с названием", () => {
		const parent = doc(["- Путь", "\t- [[Пустое]]"]);
		const nested = doc(["- Пустое"]);
		graftAt(parent, parent.byPath([0])!, nested, "Пустое");
		expect(lines(parent)).toEqual(["- Путь", "\t- Пустое"]);
	});

	it("ссылка в коде или со знаком «!» дверью не считается", () => {
		expect(replaceWikilink("`[[Х]]` и [[Х|да]]", "Х", (a) => `<${a}>`)).toBe("`[[Х]]` и <да>");
		expect(replaceWikilink("![[Х]] и [[Х]]", "Х", () => "Ы")).toBe("![[Х]] и Ы");
		expect(replaceWikilink("текст [[Другая]]", "Х", () => "Ы")).toBeNull();
		expect(replaceWikilink("\\[[Х]]", "Х", () => "Ы")).toBeNull();
	});

	it("у веток первого уровня снимаются сторона и место, глубже всё как было", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t- а %%@> вниз цвет:охра%%", "\t\t- аа %%@40,-10 значок:ключ%%", "\t- б %%@120,-40%%", "\t- в %%@<%%"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(lines(parent)).toEqual(["- Путь", "\t- Д Х", "\t\t- а %%@вниз цвет:охра%%", "\t\t\t- аа %%@40,-10 значок:ключ%%", "\t\t- б", "\t\t- в"]);
	});

	it("свободные блоки — обычные ветки в конце, без «свободно» и места", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t- а", "- Заметка рядом %%@свободно 300,200%%", "- ещё блок %%@свободно%%"]);
		expect(nested.root.children.map((c) => c.free)).toEqual([false, true, true]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(lines(parent)).toEqual(["- Путь", "\t- Д Х", "\t\t- а", "\t\t- Заметка рядом", "\t\t- ещё блок"]);
		expect(parent.byPath([0, 1])!.free).toBe(false);
	});

	it("у двери уже есть свои ветки: вложенные встают после них", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]", "\t\t- моя"]);
		const nested = doc(["- Х", "\t- чужая"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(lines(parent)).toEqual(["- Путь", "\t- Д Х", "\t\t- моя", "\t\t- чужая"]);
	});

	it("новые узлы — со своими номерами, повторов нет", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]", "\t- Рядом"]);
		const nested = doc(["- Х", "\t- а", "\t\t- б"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		const ids = [...parent.walk()].map((n) => n.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const n of parent.walk()) if (n.parent) expect(n.parent.children).toContain(n);
		// узлы родительской карты помнят, что они не из файла: строки пока нет
		expect(parent.byPath([0, 0])!.srcLine).toBe(-1);
	});

	it("нумерованный список и многострочные пояснения переезжают как были", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t1. первое", "\t2. [ ] задача", "\t3. третье %%@пояснение%%", "\t\tвторая строка"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(lines(parent)).toEqual(["- Путь", "\t- Д Х", "\t\t1. первое", "\t\t2. [ ] задача", "\t\t3. третье %%@пояснение%%", "\t\t\tвторая строка"]);
	});
});

describe("«Влить»: оформление центра и самой двери", () => {
	it("оформление центра переходит на дверь, где у неё своего нет", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]] %%@цвет:лазурь%%"]);
		const nested = doc(["- Х %%@цвет:охра значок:ключ вниз%%", "\t- а"]);
		const door = parent.byPath([0])!;
		graftAt(parent, door, nested, "Х");
		// цвет у двери свой — остаётся; значок и направление — от центра
		expect(door.deco.color).toBe("blue");
		expect(door.deco.icon).toBe("ключ");
		expect(door.dir).toBe("down");
	});

	it("область центра становится областью двери, если у двери её не было", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х %%@область:охра«Школы»%%", "\t- а"]);
		const door = parent.byPath([0])!;
		graftAt(parent, door, nested, "Х");
		expect(door.deco.area).toEqual({ color: "ochre", label: "Школы" });
		expect(door.deco.area).not.toBe(nested.root.deco.area);
	});

	it("незнакомые пометки центра не теряются, но и не повторяются", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]] %%@будущее:1%%"]);
		const nested = doc(["- Х %%@будущее:1 другое:2%%", "\t- а"]);
		const door = parent.byPath([0])!;
		graftAt(parent, door, nested, "Х");
		expect(door.deco.unknown).toEqual(["будущее:1", "другое:2"]);
	});

	it("строки-продолжения и задача центра переходят к двери", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- [x] Х", "  примечание", "\t- а"]);
		const door = parent.byPath([0])!;
		graftAt(parent, door, nested, "Х");
		expect(door.task).toBe("x");
		expect(door.extra.map((e) => e.text)).toEqual(["примечание"]);
		expect(lines(parent)).toEqual(["- Путь", "\t- [x] Д Х", "\t\tпримечание", "\t\t- а"]);
	});

	it("пояснение с ветками — уже обычная карточка", () => {
		const parent = doc(["- Путь", "\t- [[Х]] %%@пояснение%%"]);
		const nested = doc(["- Х", "\t- а"]);
		const door = parent.byPath([0])!;
		expect(door.isNote).toBe(true);
		graftAt(parent, door, nested, "Х");
		expect(door.deco.note).toBeUndefined();
		expect(door.isNote).toBe(false);
	});
});

describe("«Влить»: id узлов", () => {
	it("у двери своего id нет — она берёт id центра, остальные переезжают как есть", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х ^root01", "\t- а ^a00001", "\t\t- б ^b00002", "\t- в"]);
		const door = parent.byPath([0])!;
		const res = graftAt(parent, door, nested, "Х");
		expect(door.bid).toBe("root01");
		expect([...res.moved].sort()).toEqual(["a00001", "b00002", "root01"]);
		expect(res.renamed.size).toBe(0);
		expect(lines(parent)).toEqual(["- Путь", "\t- Д Х ^root01", "\t\t- а ^a00001", "\t\t\t- б ^b00002", "\t\t- в"]);
	});

	it("у двери свой id — он остаётся, ссылки на id центра переписываются на него", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]] ^door01"]);
		const nested = doc(["- Х ^root01", "\t- а ^a00001"]);
		const door = parent.byPath([0])!;
		const res = graftAt(parent, door, nested, "Х");
		expect(door.bid).toBe("door01");
		expect([...res.renamed]).toEqual([["root01", "door01"]]);
		expect([...res.moved]).toEqual(["a00001"]);
	});

	it("одинаковый id у двери и центра — ничего не меняется", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]] ^same01"]);
		const nested = doc(["- Х ^same01", "\t- а"]);
		const res = graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(res.renamed.size).toBe(0);
		expect(res.moved.size).toBe(0);
		expect(res.dropped.size).toBe(0);
	});

	it("id, который уже есть в родительской карте, у вложенного узла снимается", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]", "\t- Рядом ^dup001"]);
		const nested = doc(["- Х", "\t- а ^dup001", "\t- б ^b00002"]);
		const res = graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect([...res.dropped]).toEqual(["dup001"]);
		expect([...res.moved]).toEqual(["b00002"]);
		const ids = [...parent.walk()].map((n) => n.bid).filter(Boolean);
		expect(ids.sort()).toEqual(["b00002", "dup001"]);
		expect(parent.byPath([1])!.bid).toBe("dup001");
		expect(parent.byPath([0, 0])!.bid).toBeNull();
	});

	it("id центра занят в родительской карте — дверь остаётся без id", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]", "\t- Рядом ^root01"]);
		const nested = doc(["- Х ^root01", "\t- а"]);
		const door = parent.byPath([0])!;
		const res = graftAt(parent, door, nested, "Х");
		expect(door.bid).toBeNull();
		expect([...res.dropped]).toEqual(["root01"]);
	});

	it("у придуманного центра id нет — двери ничего не достаётся", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- а ^a00001", "- б"], "Х");
		const door = parent.byPath([0])!;
		graftAt(parent, door, nested, "Х");
		expect(door.bid).toBeNull();
		expect(parent.byPath([0, 0])!.bid).toBe("a00001");
	});
});

describe("«Влить»: стили вложенного древа", () => {
	const MARK = "%%стили";

	it("стиль, которого в родительской карте нет, переезжает", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc([MARK, "Тезис: цвет:лазурь жирно", "%%", "- Х", "\t- а %%@стиль:Тезис%%"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles.map((s) => s.name)).toEqual(["Тезис"]);
		expect(lines(parent)).toEqual([MARK, "Тезис: цвет:лазурь жирно", "%%", "- Путь", "\t- Д Х", "\t\t- а %%@стиль:Тезис%%"]);
	});

	it("такой же стиль в обеих картах — не дублируется", () => {
		const parent = doc([MARK, "Тезис: цвет:лазурь жирно", "%%", "- Путь", "\t- Д [[Х]]"]);
		const nested = doc([MARK, "тезис: цвет:лазурь жирно", "%%", "- Х", "\t- а %%@стиль:тезис%%"]);
		const res = graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles).toHaveLength(1);
		expect(res.restyled.size).toBe(0);
	});

	it("то же имя, другое описание — переезжает под именем «Имя 2», ветки ссылаются на него", () => {
		const parent = doc([MARK, "Тезис: цвет:красный", "%%", "- Путь", "\t- Д [[Х]]", "\t- Своя %%@стиль:Тезис%%"]);
		const nested = doc([MARK, "Тезис: цвет:лазурь", "%%", "- Х %%@стиль:Тезис%%", "\t- а %%@стиль:Тезис%%", "\t\t- б %%@стиль:Тезис%%"]);
		const res = graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles.map((s) => s.name)).toEqual(["Тезис", "Тезис 2"]);
		expect(parent.styles[1].look.color).toBe("blue");
		expect([...res.restyled]).toEqual([["Тезис", "Тезис 2"]]);
		expect(parent.byPath([0, 0])!.deco.style).toBe("Тезис 2");
		expect(parent.byPath([0, 0, 0])!.deco.style).toBe("Тезис 2");
		// стиль центра перешёл на дверь — уже под новым именем; а у «Своя» — прежний
		expect(parent.byPath([0])!.deco.style).toBe("Тезис 2");
		expect(parent.byPath([1])!.deco.style).toBe("Тезис");
	});

	it("«Тезис 2» уже занят — берётся «Тезис 3»", () => {
		const parent = doc([MARK, "Тезис: цвет:красный", "Тезис 2: цвет:ярь", "%%", "- Путь", "\t- Д [[Х]]"]);
		const nested = doc([MARK, "Тезис: цвет:лазурь", "%%", "- Х", "\t- а %%@стиль:Тезис%%"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles.map((s) => s.name)).toEqual(["Тезис", "Тезис 2", "Тезис 3"]);
		expect(parent.byPath([0, 0])!.deco.style).toBe("Тезис 3");
	});

	it("встроенный стиль: у вложенного — как задумано, у родительской переопределён — вид сохраняется отдельным стилем", () => {
		const parent = doc([MARK, "Вопрос: цвет:ярь", "%%", "- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t- а %%@стиль:Вопрос%%"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles.map((s) => s.name)).toEqual(["Вопрос", "Вопрос 2"]);
		expect(parent.styles[1].look.icon).toBe("вопрос");
		expect(parent.byPath([0, 0])!.deco.style).toBe("Вопрос 2");
	});

	it("встроенный стиль в обеих картах без переопределений — ничего не добавляется", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t- а %%@стиль:Вопрос%%"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles).toHaveLength(0);
		expect(parent.byPath([0, 0])!.deco.style).toBe("Вопрос");
	});

	it("неиспользуемый стиль вложенного древа переезжает, если ему ничто не мешает", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc([MARK, "Запас: цвет:сепия", "%%", "- Х", "\t- а"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles.map((s) => s.name)).toEqual(["Запас"]);
	});

	it("неиспользуемый стиль, имя которого занято, остаётся во вложенном", () => {
		const parent = doc([MARK, "Запас: цвет:красный", "%%", "- Путь", "\t- Д [[Х]]"]);
		const nested = doc([MARK, "Запас: цвет:сепия", "%%", "- Х", "\t- а"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles.map((s) => s.name)).toEqual(["Запас"]);
		expect(parent.styles[0].look.color).toBe("red");
	});

	it("стиль, которого нет и во вложенном, не придумывается", () => {
		const parent = doc(["- Путь", "\t- Д [[Х]]"]);
		const nested = doc(["- Х", "\t- а %%@стиль:Нет-такого%%"]);
		graftAt(parent, parent.byPath([0])!, nested, "Х");
		expect(parent.styles).toHaveLength(0);
		expect(parent.byPath([0, 0])!.deco.style).toBe("Нет-такого");
	});
});

describe("«Влить»: что получается в заметке", () => {
	it("получившийся список читается обратно в то же дерево", () => {
		const parent = doc(["- Путь", "\t- Добродетели [[Кардинальные]]", "\t- Пороки"]);
		const nested = doc([
			"%%стили",
			"Тезис: цвет:лазурь",
			"%%",
			"- Кардинальные %%@цвет:охра%% ^r00001",
			"\t- Мудрость %%@> стиль:Тезис%% ^m00002",
			"\t\t- Знание",
			"\t- Мужество %%@<%%",
			"- Рядом %%@свободно 10,20%%",
		]);
		graftAt(parent, parent.byPath([0])!, nested, "Кардинальные");
		const text = lines(parent);
		const again = parseList(text, { title: "Заметка" });
		expect(lines(again)).toEqual(text);
		expect(text).toEqual([
			"%%стили",
			"Тезис: цвет:лазурь",
			"%%",
			"- Путь",
			"\t- Добродетели Кардинальные %%@цвет:охра%% ^r00001",
			"\t\t- Мудрость %%@стиль:Тезис%% ^m00002",
			"\t\t\t- Знание",
			"\t\t- Мужество",
			"\t\t- Рядом",
			"\t- Пороки",
		]);
	});
});
