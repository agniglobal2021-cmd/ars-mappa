import { describe, expect, it } from "vitest";
import { linkDisplay, parseInline, plainText, renderInline, rewriteWikilinks, sanitizeFileName } from "../../src/core/inline";

describe("parseInline", () => {
	it("жирный, курсив, зачёркнутый, выделение, код", () => {
		expect(parseInline("**Сера** — *душа*")).toEqual([
			{ t: "strong", c: [{ t: "text", v: "Сера" }] },
			{ t: "text", v: " — " },
			{ t: "em", c: [{ t: "text", v: "душа" }] },
		]);
		expect(parseInline("~~было~~ ==стало== `x*y`").map((n) => n.t)).toEqual(["del", "text", "mark", "text", "code"]);
	});

	it("ссылки на заметки, с подписью и встраивание", () => {
		expect(parseInline("[[Юнг — Психология и алхимия|Юнг]] и ![[схема.png]]")).toEqual([
			{ t: "wikilink", target: "Юнг — Психология и алхимия", alias: "Юнг", embed: false },
			{ t: "text", v: " и " },
			{ t: "wikilink", target: "схема.png", alias: null, embed: true },
		]);
	});

	it("ссылки на сайты и ссылки Читальни", () => {
		const n = parseInline("[Глава 3 · 42%](obsidian://ars-reader?book=abc&at=epubcfi(/6/4)) и https://noeasy.xyz.");
		expect(n[0]).toEqual({ t: "link", href: "obsidian://ars-reader?book=abc&at=epubcfi(/6/4)", c: [{ t: "text", v: "Глава 3 · 42%" }] });
		expect(n[2]).toEqual({ t: "link", href: "https://noeasy.xyz", c: [{ t: "text", v: "https://noeasy.xyz" }] });
	});

	it("незакрытая разметка и подчёркивание внутри слова остаются текстом", () => {
		expect(plainText("2*3 = 6, snake_case_name, **не закрыт")).toBe("2*3 = 6, snake_case_name, **не закрыт");
	});

	it("вложенное выделение", () => {
		const a = parseInline("**жирный *курсив* жирный**");
		expect(a.length).toBe(1);
		expect(a[0].t).toBe("strong");
		expect((a[0] as { c: { t: string }[] }).c.map((n) => n.t)).toEqual(["text", "em", "text"]);
		expect(plainText("*курсив **жирный** курсив*")).toBe("курсив жирный курсив");
		expect(parseInline("*курсив **жирный** курсив*")[0].t).toBe("em");
	});

	it("теги, но не номера", () => {
		expect(parseInline("#алхимия #1").map((n) => n.t)).toEqual(["tag", "text"]);
	});
});

describe("plainText и имена файлов", () => {
	it("текст без разметки", () => {
		expect(plainText("**Tria** *prima* [[Сера|сера]] [[Папка/Ртуть#Свойства]]")).toBe("Tria prima сера Ртуть > Свойства");
		expect(linkDisplay("Книги/Автор — Название.md")).toBe("Автор — Название");
	});

	it("имя файла без запрещённых знаков", () => {
		expect(sanitizeFileName("Сера: душа / дух? [[x]]")).toBe("Сера душа дух x");
		expect(sanitizeFileName("   ")).toBe("");
		expect(sanitizeFileName("Конец.")).toBe("Конец");
	});
});

describe("renderInline", () => {
	it("собирает DOM без исполнения HTML", () => {
		const el = document.createElement("span");
		renderInline(el, "<img src=x onerror=alert(1)> **жирный** [[Заметка]]", { linkExists: () => false });
		expect(el.querySelector("img")).toBeNull();
		expect(el.textContent).toBe("<img src=x onerror=alert(1)> жирный Заметка");
		const a = el.querySelector("a.internal-link") as HTMLAnchorElement;
		expect(a.dataset.href).toBe("Заметка");
		expect(a.classList.contains("is-unresolved")).toBe(true);
		expect(el.querySelector("strong")!.textContent).toBe("жирный");
	});
});

describe("rewriteWikilinks", () => {
	it("переписывает ссылки на нужную заметку, остальные и вставки не трогает", () => {
		const text = "см. [[Старая]] и [[Старая|подпись]], ![[Старая]], [[Другая]] и [[Старая#Раздел]]";
		const res = rewriteWikilinks(text, (l) => (l.embed || l.target !== "Старая" ? null : `[[Новая#^id1|${l.alias ?? l.target}]]`));
		expect(res.count).toBe(2);
		expect(res.text).toBe("см. [[Новая#^id1|Старая]] и [[Новая#^id1|подпись]], ![[Старая]], [[Другая]] и [[Старая#Раздел]]");
	});

	it("код, блоки кода и защищённые скобки ссылками не считаются", () => {
		const text = "`[[Старая]]` и \\[[Старая]] и\n```\n[[Старая]]\n```\nа вот [[Старая]]";
		const seen: string[] = [];
		const res = rewriteWikilinks(text, (l) => {
			seen.push(l.raw);
			return "[[Х]]";
		});
		expect(seen).toEqual(["[[Старая]]"]);
		expect(res.text.endsWith("а вот [[Х]]")).toBe(true);
		expect(res.text.startsWith("`[[Старая]]` и \\[[Старая]]")).toBe(true);
	});

	it("без ссылок текст возвращается как есть", () => {
		expect(rewriteWikilinks("просто текст", () => "x")).toEqual({ text: "просто текст", count: 0 });
	});
});
