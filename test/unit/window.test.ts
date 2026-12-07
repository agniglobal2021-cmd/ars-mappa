import { describe, expect, it } from "vitest";
import { decoTokens, parseMarks } from "../../src/core/deco";
import { keepFrontmatter, previewLines, renderPreview, toggleTaskLine } from "../../src/core/preview";
import { WindowRegistry } from "../../src/core/windows";

describe("0.7.2: окно свёрнуто до шапки", () => {
	it("пометка окно:свёрнуто читается и пишется", () => {
		expect(parseMarks("окно:свёрнуто").deco.win).toBe("folded");
		expect(parseMarks("окно:свернуто ширина:320").deco).toMatchObject({ win: "folded", box: { w: 320 } });
		expect(decoTokens({ win: "folded", box: { w: 320 } })).toEqual(["ширина:320", "окно:свёрнуто"]);
		expect(decoTokens({})).toEqual([]);
	});
	it("незнакомое значение не теряется", () => {
		const m = parseMarks("окно:настежь");
		expect(m.deco.win).toBeUndefined();
		expect(decoTokens(m.deco)).toEqual(["окно:настежь"]);
	});
});

describe("0.7.2: пункт чек-листа касанием", () => {
	const text = "---\nстатус: в работе\n---\n# Заказы\n\n- [ ] Puffco — эскиз\n- [x] Волчок — принт\n```\n- [ ] в коде\n```\n\t1. [ ] вложенный\n";
	it("у пункта в окне — номер строки во всём тексте", () => {
		const tasks = previewLines(text).filter((l) => l.kind === "task");
		expect(tasks.map((t) => [t.text, t.line])).toEqual([
			["Puffco — эскиз", 5],
			["Волчок — принт", 6],
		]);
		const el = document.createElement("div");
		renderPreview(el, text);
		expect([...el.querySelectorAll<HTMLElement>(".mappa-pv-mark[data-line]")].map((m) => m.dataset.line)).toEqual(["5", "6"]);
	});
	it("отметить и снять — только эта строка", () => {
		const on = toggleTaskLine(text, 5)!;
		expect(on.split("\n")[5]).toBe("- [x] Puffco — эскиз");
		expect(on.replace("- [x] Puffco", "- [ ] Puffco")).toBe(text);
		expect(toggleTaskLine(text, 6)!.split("\n")[6]).toBe("- [ ] Волчок — принт");
		expect(toggleTaskLine(text, 10)!.split("\n")[10]).toBe("\t1. [x] вложенный");
	});
	it("строка уже не пункт — ничего", () => {
		expect(toggleTaskLine(text, 3)).toBeNull();
		expect(toggleTaskLine(text, 99)).toBeNull();
	});
	it("переводы строк Windows остаются", () => {
		expect(toggleTaskLine("- [ ] a\r\n- [ ] b", 1)).toBe("- [ ] a\r\n- [x] b");
	});
});

describe("0.7.2: правка из окна не теряет свойства", () => {
	it("редактор со свойствами — как есть", () => {
		expect(keepFrontmatter("---\nа: 1\n---\nтекст", "---\nа: 2\n---\nновый")).toBe("---\nа: 2\n---\nновый");
	});
	it("редактор без свойств — свойства прежние", () => {
		expect(keepFrontmatter("---\nа: 1\n---\nтекст", "новый")).toBe("---\nа: 1\n---\nновый");
		expect(keepFrontmatter("текст", "новый")).toBe("новый");
	});
});

describe("0.7.2: виды окон", () => {
	type F = { ext: string; type?: string };
	const md = { id: "markdown", accepts: (f: F) => f.ext === "md", mount: () => {} };
	const any = { id: "file", accepts: () => true, mount: () => {} };
	it("порядок: подключённые плагинами, потом встроенные", () => {
		const r = new WindowRegistry<F, null>([md, any]);
		expect(r.pick({ ext: "md" }, null)?.id).toBe("markdown");
		const projects = { id: "projects", accepts: (f: F) => f.type === "проект", mount: () => {} };
		const off = r.register(projects);
		expect(r.pick({ ext: "md", type: "проект" }, null)?.id).toBe("projects");
		expect(r.pick({ ext: "md" }, null)?.id).toBe("markdown");
		expect(r.pick({ ext: "canvas" }, null)?.id).toBe("file");
		off();
		expect(r.pick({ ext: "md", type: "проект" }, null)?.id).toBe("markdown");
	});
	it("последний подключённый — первым; ошибка в чужом виде — не его файл", () => {
		const r = new WindowRegistry<F, null>([md]);
		r.register({ id: "a", accepts: () => true, mount: () => {} });
		r.register({
			id: "broken",
			accepts: () => {
				throw new Error("упал");
			},
			mount: () => {},
		});
		r.register({ id: "b", accepts: (f: F) => f.ext === "md", mount: () => {} });
		expect(r.pick({ ext: "md" }, null)?.id).toBe("b");
		expect(r.pick({ ext: "png" }, null)?.id).toBe("a");
	});
	it("без accepts или mount — отказ", () => {
		const r = new WindowRegistry<F, null>();
		expect(() => r.register({ id: "x" } as never)).toThrow();
	});
});
