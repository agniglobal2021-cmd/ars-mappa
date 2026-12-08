import { describe, expect, it } from "vitest";
import {
	authorNames,
	cardMarks,
	domainOf,
	excerpt,
	fallbackInfo,
	fillSourceEl,
	parsePlaceUri,
	placeText,
	shelfLine,
	soleSource,
	toneOfHighlight,
	webTitle,
} from "../../src/core/source";
import { MapNode } from "../../src/core/model";
import { sourceOfNode } from "../../src/core/render";

const URI = "obsidian://ars-reader?book=a1b2c3&at=epubcfi%28%2F6%2F14%21%2F4%2F2%2C%2F1%3A0%2C%2F1%3A42%29";

describe("источники: ссылка мысли", () => {
	it("книга — одна ссылка на заметку, без раздела и блока", () => {
		expect(soleSource("[[Лев Толстой — Война и мир]]")).toEqual({ kind: "card", target: "Лев Толстой — Война и мир", alias: null });
		expect(soleSource("  [[Книги/Толстой — Война и мир|Война и мир]] ")).toEqual({ kind: "card", target: "Книги/Толстой — Война и мир", alias: "Война и мир" });
		// двойник, раздел, вставка, текст вокруг — не источник
		expect(soleSource("[[Магия#^k3x9qa|Дисциплина]]")).toBeNull();
		expect(soleSource("[[Война и мир#Глава 1]]")).toBeNull();
		expect(soleSource("![[Война и мир]]")).toBeNull();
		expect(soleSource("Идея из [[Война и мир]]")).toBeNull();
		expect(soleSource("Просто мысль")).toBeNull();
	});

	it("место в книге — ссылка Читальни; нить ✦ не мешает", () => {
		const s = soleSource(`[«Он вошёл в комнату…»](${URI})`);
		expect(s).toEqual({ kind: "place", book: "a1b2c3", at: "epubcfi(/6/14!/4/2,/1:0,/1:42)", label: "«Он вошёл в комнату…»", uri: URI });
		expect(soleSource(URI)?.kind).toBe("place");
		expect(soleSource(`[Глава 3 · 42%](${URI}) [[Магия#^r7tq2m|✦]]`)?.kind).toBe("place");
		// без места — не источник
		expect(soleSource("[x](obsidian://ars-reader?book=a1b2c3)")).toBeNull();
		expect(parsePlaceUri("obsidian://open?vault=x")).toBeNull();
	});

	it("сайт — адрес или ссылка с подписью; скобки в адресе", () => {
		expect(soleSource("https://ru.wikipedia.org/wiki/Каббала")).toEqual({ kind: "web", url: "https://ru.wikipedia.org/wiki/Каббала", label: "" });
		expect(soleSource("[Статья](https://example.com/a?b=1)")).toEqual({ kind: "web", url: "https://example.com/a?b=1", label: "Статья" });
		expect(soleSource("[Каббала](https://en.wikipedia.org/wiki/Kabbalah_(disambiguation))")?.kind).toBe("web");
		expect(soleSource("<https://example.com>")?.kind).toBe("web");
		expect(soleSource("ftp://example.com")).toBeNull();
		expect(soleSource("Смотри https://example.com")).toBeNull();
		expect(domainOf("https://www.Example.com:8080/path")).toBe("example.com");
		expect(webTitle("https://ru.wikipedia.org/wiki/%D0%9A%D0%B0%D0%B1%D0%B1%D0%B0%D0%BB%D0%B0")).toBe("ru.wikipedia.org › Каббала");
		expect(webTitle("https://example.com/")).toBe("example.com");
	});

	it("мысль-источник на место: подпись — начало цитаты, без разметки", () => {
		const t = placeText(URI, "Он вошёл в [комнату] и увидел, что свеча догорела, а за окном уже светало.", "Глава 3 · 42%");
		expect(t.startsWith("[«Он вошёл в (комнату) и увидел, что свеча догорела, а за")).toBe(true);
		expect(t.endsWith(`…»](${URI})`)).toBe(true);
		expect(soleSource(t)?.kind).toBe("place");
		expect(placeText(URI, "", "Глава 3 · 42%")).toBe(`[Глава 3 · 42%](${URI})`);
		expect(excerpt("коротко")).toBe("коротко");
	});
});

describe("источники: карточка книги Читальни", () => {
	const card = [
		"---",
		"Название: Война и мир",
		"---",
		"",
		"## Выделения",
		"",
		`> [!quote|зелёный] [Глава 3 · 42%](${URI})`,
		"> Он вошёл в комнату и увидел,",
		"> что свеча \\*догорела\\*.",
		">",
		"> Почему свеча — третий раз за главу?",
		"",
		"> [!quote] [Глава 5 · 60%](obsidian://ars-reader?book=a1b2c3&at=epubcfi%28%2F6%2F20%29)",
		"> Без заметки.",
		"",
		"## Закладки",
		"",
		"- [Глава 1 · 3%](obsidian://ars-reader?book=a1b2c3&at=epubcfi%28%2F6%2F4%29) «Всё смешалось в доме…»",
		"- просто строка",
	].join("\n");

	it("выделения и закладки — как пишет Читальня", () => {
		const m = cardMarks(card);
		expect(m.highlights).toHaveLength(2);
		expect(m.highlights[0]).toMatchObject({
			at: "epubcfi(/6/14!/4/2,/1:0,/1:42)",
			color: "зелёный",
			text: "Он вошёл в комнату и увидел,\nчто свеча *догорела*.",
			note: "Почему свеча — третий раз за главу?",
			label: "Глава 3 · 42%",
		});
		expect(m.highlights[1]).toMatchObject({ color: "", note: "", text: "Без заметки." });
		expect(m.bookmarks).toEqual([
			{ at: "epubcfi(/6/4)", uri: "obsidian://ars-reader?book=a1b2c3&at=epubcfi%28%2F6%2F4%29", label: "Глава 1 · 3%", excerpt: "Всё смешалось в доме…" },
		]);
		expect(cardMarks("без разделов").highlights).toEqual([]);
	});

	it("цвет выделения — пигментом, авторы — именами, полка — словами", () => {
		expect(toneOfHighlight("жёлтый")).toBe("ochre");
		expect(toneOfHighlight("Зелёный")).toBe("green");
		expect(toneOfHighlight("синий")).toBe("blue");
		expect(toneOfHighlight("розовый")).toBe("red");
		expect(toneOfHighlight("фиолетовый")).toBe("purple");
		expect(authorNames(["[[Лев Толстой]]", "[[Авторы/Фёдор Достоевский|Ф. Достоевский]]"])).toBe("Лев Толстой, Ф. Достоевский");
		expect(authorNames("Мэнли Холл")).toBe("Мэнли Холл");
		expect(shelfLine({ kind: "book", title: "x", status: "читаю", progress: 41.6 })).toBe("читаю · 42%");
		expect(shelfLine({ kind: "book", title: "x", status: "дочитал", progress: 100 })).toBe("дочитал");
		expect(shelfLine({ kind: "book", title: "x", status: "не начал" })).toBe("не начал");
	});
});

describe("источники: карточка на карте", () => {
	it("книга — обложка (нарисованная), название, автор, полка; правка — сырая ссылка", () => {
		const el = document.createElement("div");
		fillSourceEl(el, { kind: "book", title: "Война и мир", author: "Лев Толстой", status: "читаю", progress: 42 });
		expect(el.classList.contains("is-source")).toBe(true);
		expect(el.classList.contains("is-src-book")).toBe(true);
		expect(el.querySelector(".mappa-src-cover.is-drawn .mappa-src-letter")?.textContent).toBe("В");
		expect(el.querySelector(".mappa-src-title")?.textContent).toBe("Война и мир");
		expect(el.querySelector(".mappa-src-shelf")?.textContent).toBe("читаю · 42%");
		expect(el.getAttribute("aria-label")).toBe("Книга: Война и мир · Лев Толстой");
		// в карточке нет своего .mappa-text: правку ведёт сырой текст мысли
		expect(el.querySelector(".mappa-text")).toBeNull();
	});

	it("место — лента, цитата маркером, заметка, книга и глава", () => {
		const el = document.createElement("div");
		fillSourceEl(el, { kind: "place", mark: "highlight", title: "Война и мир", quote: "Он вошёл", note: "Почему?", where: "Глава 3 · 42%", color: "green" });
		expect(el.style.getPropertyValue("--mappa-src-mark")).toBe("var(--mappa-t-green)");
		expect(el.querySelector(".mappa-src-ribbon svg")).not.toBeNull();
		expect(el.querySelector(".mappa-src-hl")?.textContent).toBe("«Он вошёл»");
		expect(el.querySelector(".mappa-src-note")?.textContent).toBe("Почему?");
		expect(el.querySelector(".mappa-src-meta")?.textContent).toBe("Война и мир · Глава 3 · 42%");
	});

	it("без плагина: сайт — сам по себе, место — бледное, книга — не источник", () => {
		expect(fallbackInfo({ kind: "web", url: "https://example.com/a", label: "" })).toEqual({ kind: "web", title: "a", domain: "example.com" });
		expect(fallbackInfo({ kind: "web", url: "https://example.com/", label: "" })).toEqual({ kind: "web", title: "example.com", domain: "example.com" });
		expect(fallbackInfo({ kind: "place", book: "x", at: "y", label: "«Он вошёл»", uri: "" })).toMatchObject({ kind: "place", quote: "Он вошёл", lost: true });
		expect(fallbackInfo({ kind: "card", target: "Война и мир", alias: null })).toBeNull();
		const n = new MapNode("[[Война и мир]]");
		const root = new MapNode("Центр");
		n.parent = root;
		root.children.push(n);
		expect(sourceOfNode(n, undefined)).toBeNull();
		expect(sourceOfNode(n, () => ({ kind: "book", title: "Война и мир" }))?.kind).toBe("book");
		// центр и пояснение — не источники
		expect(sourceOfNode(root, () => ({ kind: "book", title: "x" }))).toBeNull();
	});
});
