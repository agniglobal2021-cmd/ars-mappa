import { describe, expect, it } from "vitest";
import { BOARD_MARKER_TEXT, findMapBlocks, parseMapAt, replaceMapBlock, serializeDoc, splitLines } from "../../src/core/parse";
import { readSchema } from "../../src/core/schema";
import { isPlaced, kindName } from "../../src/core/model";

const BOARD = [
	"# Как я учусь",
	"",
	BOARD_MARKER_TEXT,
	"- Как я учусь %%@0,0 размер:заголовок%%",
	"- ![[Путь воина]] %%@420,-60 ширина:640 высота:420%%",
	"- ![[Древо жизни]] %%@-700,80 ширина:560 высота:560%%",
	"- ![[Текущие заказы]] %%@420,420 ширина:360 высота:260%%",
	"- ![[Эскиз.png]] %%@-260,-380 ширина:300%%",
	"\t- [[#^b7k2qa|✦ откуда идея]]",
	"- Свободная мысль %%@0,300 цвет:охра жирно%% ^b7k2qa",
	"",
	"Текст после доски.",
].join("\n");

describe("доска (0.10): разбор и запись", () => {
	it("метка «доска» — вид board, тот же движок, что у схемы", () => {
		const blocks = findMapBlocks(splitLines(BOARD));
		expect(blocks.map((b) => [b.kind, b.version])).toEqual([["board", 1]]);
		const got = parseMapAt(BOARD, 0, { fallbackTitle: "Как я учусь" })!;
		expect(got.doc.kind).toBe("board");
		expect(isPlaced(got.doc.kind)).toBe(true);
		expect(kindName("board")).toBe("Доска");
		// корень — сама доска, элементы — пункты первого уровня, у каждого своё место
		expect(got.doc.root.children.map((n) => [n.text, n.pos])).toEqual([
			["Как я учусь", { x: 0, y: 0 }],
			["![[Путь воина]]", { x: 420, y: -60 }],
			["![[Древо жизни]]", { x: -700, y: 80 }],
			["![[Текущие заказы]]", { x: 420, y: 420 }],
			["![[Эскиз.png]]", { x: -260, y: -380 }],
			["Свободная мысль", { x: 0, y: 300 }],
		]);
		const war = got.doc.root.children[1];
		expect(war.deco.box).toEqual({ w: 640, h: 420 });
		expect(got.doc.root.children[4].deco.box).toEqual({ w: 300 });
		expect(got.doc.root.children[0].deco.size).toBe("title");
		const free = got.doc.root.children[5];
		expect(free.deco.bold).toBe(true);
		expect(free.bid).toBe("b7k2qa");
	});

	it("нить от картинки к мысли — связь доски", () => {
		const doc = parseMapAt(BOARD, 0, { fallbackTitle: "Как я учусь" })!.doc;
		const m = readSchema(doc);
		expect(m.nodes.length).toBe(6);
		expect(m.links.length).toBe(1);
		expect(m.links[0].owner.label).toContain("Эскиз");
		expect(m.links[0].to?.label).toBe("Свободная мысль");
	});

	it("записанная и прочитанная снова — те же строки; текст вокруг на месте", () => {
		const once = serializeDoc(parseMapAt(BOARD, 0, { fallbackTitle: "Как я учусь" })!.doc);
		// строки списка; метку держит сама заметка
		expect(once[0]).toBe("- Как я учусь %%@0,0 размер:заголовок%%");
		expect(once).toContain("- ![[Путь воина]] %%@420,-60 ширина:640 высота:420%%");
		const next = replaceMapBlock(BOARD, 0, once)!;
		expect(next.startsWith("# Как я учусь\n\n%% доска %%\n")).toBe(true);
		expect(next.endsWith("\n\nТекст после доски.")).toBe(true);
		const twice = serializeDoc(parseMapAt(next, 0, { fallbackTitle: "Как я учусь" })!.doc);
		expect(twice).toEqual(once);
	});

	it("размер уголком и свёрнутое окно — в пометке", () => {
		const doc = parseMapAt(BOARD, 0, { fallbackTitle: "Как я учусь" })!.doc;
		const orders = doc.root.children[3];
		orders.deco.box = { w: 400, h: 300 };
		orders.deco.win = "folded";
		orders.pos = { x: 440, y: 400 };
		const lines = serializeDoc(doc);
		expect(lines).toContain("- ![[Текущие заказы]] %%@440,400 ширина:400 высота:300 окно:свёрнуто%%");
		const again = parseMapAt(replaceMapBlock(BOARD, 0, lines)!, 0, {})!.doc.root.children[3];
		expect(again.deco.box).toEqual({ w: 400, h: 300 });
		expect(again.deco.win).toBe("folded");
	});

	it("новая доска: имя заголовком посередине", () => {
		const text = `${BOARD_MARKER_TEXT}\n- Новая доска %%@0,0 размер:заголовок%%\n`;
		const got = parseMapAt(text, 0, { fallbackTitle: "Новая доска" })!;
		expect(got.doc.kind).toBe("board");
		expect(serializeDoc(got.doc)).toEqual(["- Новая доска %%@0,0 размер:заголовок%%"]);
	});
});
