import { describe, expect, it } from "vitest";
import { PREAMBLE, outlineDocLines, outlineFromLines, outlineLines, outlineShape, parseOutline, writeOutline } from "../../src/core/outline";
import { serializeDoc } from "../../src/core/parse";

const NOTE = [
	"---",
	'Книга: "[[Лев Толстой — Война и мир]]"',
	"---",
	"## Том 1",
	"",
	"- **Салон Анны Павловны**",
	"\t- Князь Василий",
	"\t- Пьер — неловкий %%@40,10%%",
	"- **Пьер** ^k3x9qa",
	"",
	"# Том 2. Глава \\*1\\*",
	"",
	"## Эпилог",
	"",
].join("\n");

const labels = (doc: ReturnType<typeof parseOutline>) => doc!.root.children.map((c) => [c.text, c.children.map((k) => k.text)]);

describe("конспект картой", () => {
	it("главы — ветки, пункты — глубже; центр — книга", () => {
		const doc = parseOutline(NOTE, "Война и мир")!;
		expect(doc.outline).toBe(true);
		expect(doc.virtual).toBe(true);
		expect(doc.rootLabel()).toBe("Война и мир");
		expect(labels(doc)).toEqual([
			["Том 1", ["**Салон Анны Павловны**", "**Пьер**"]],
			["Том 2. Глава \\*1\\*", []],
			["Эпилог", []],
		]);
		const salon = doc.root.children[0].children[0];
		expect(salon.children.map((k) => k.text)).toEqual(["Князь Василий", "Пьер — неловкий"]);
		expect(salon.children[1].pos).toEqual({ x: 40, y: 10 });
		expect(doc.root.children[0].children[1].bid).toBe("k3x9qa");
	});

	it("ничего не меняли — запись даёт тот же конспект", () => {
		const doc = parseOutline(NOTE, "Война и мир")!;
		expect(writeOutline(doc, NOTE)).toBe(NOTE);
		// через строки слияния — тоже
		expect(writeOutline(outlineFromLines(serializeDoc(doc), "Война и мир"), NOTE)).toBe(NOTE);
	});

	it("правка: пункт в другую главу, новая глава — заголовок, переименованная глава — новым заголовком", () => {
		const doc = parseOutline(NOTE, "Война и мир")!;
		const [t1, t2] = doc.root.children;
		const pierre = t1.children.pop()!;
		pierre.parent = t2;
		t2.children.push(pierre);
		const n = doc.addChild(doc.root);
		n.text = "Том 3";
		doc.root.children[2].text = "Эпилог, часть первая";
		const out = writeOutline(doc, NOTE);
		expect(out).toBe(
			[
				"---",
				'Книга: "[[Лев Толстой — Война и мир]]"',
				"---",
				"## Том 1",
				"",
				"- **Салон Анны Павловны**",
				"\t- Князь Василий",
				"\t- Пьер — неловкий %%@40,10%%",
				"",
				"# Том 2. Глава \\*1\\*",
				"",
				"- **Пьер** ^k3x9qa",
				"",
				"## Эпилог, часть первая",
				"",
				"## Том 3",
				"",
			].join("\n"),
		);
	});

	it("у главы нет пометок: место, стиль и id главы в заголовок не пишутся", () => {
		const doc = parseOutline(NOTE, "Война и мир")!;
		const t1 = doc.root.children[0];
		t1.side = -1;
		t1.deco = { color: "red" };
		t1.bid = "zz11zz";
		expect(writeOutline(doc, NOTE).split("\n")[3]).toBe("## Том 1");
	});

	it("пункты до первой главы — ветка «Вне глав», и обратно — до первой главы", () => {
		const text = ["- мысль до глав", "", "## Глава 1", "- пункт", ""].join("\n");
		const doc = parseOutline(text, "Книга")!;
		expect(labels(doc)).toEqual([
			[PREAMBLE, ["мысль до глав"]],
			["Глава 1", ["пункт"]],
		]);
		expect(writeOutline(doc, text)).toBe(["- мысль до глав", "", "## Глава 1", "", "- пункт", ""].join("\n"));
	});

	it("не только списки — карта не открывается: абзац, заголовок поглубже, код", () => {
		expect(outlineShape("## Г\n- п\n\nАбзац текста\n").problem).toEqual({ line: 3, text: "Абзац текста" });
		expect(outlineShape("## Г\n### Подглава\n").problem?.line).toBe(1);
		expect(outlineShape("## Г\n```\nx\n```\n").problem?.line).toBe(1);
		expect(outlineShape("## Г\n> цитата\n").problem?.line).toBe(1);
		expect(parseOutline("## Г\nАбзац\n", "К")).toBeNull();
		// продолжение пункта с отступом — часть списка
		expect(outlineShape("## Г\n- пункт\n  ещё строка пункта\n").problem).toBeNull();
		expect(outlineLines("## Г\nАбзац\n", "К")).toBeNull();
	});

	it("одна глава и пустой конспект — строки слияния не путаются", () => {
		const one = "## Глава\n- а\n- б\n";
		const doc = parseOutline(one, "К")!;
		const back = outlineFromLines(outlineDocLines(doc), "К");
		expect(back.root.children.map((c) => c.text)).toEqual(["Глава"]);
		expect(back.root.children[0].children.map((c) => c.text)).toEqual(["а", "б"]);
		expect(writeOutline(back, one)).toBe("## Глава\n\n- а\n- б\n");
		expect(outlineDocLines(parseOutline("---\nКнига: x\n---\n", "К")!)).toEqual([]);
		expect(writeOutline(outlineFromLines([], "К"), "---\nКнига: x\n---\n")).toBe("---\nКнига: x\n---\n");
	});
});
