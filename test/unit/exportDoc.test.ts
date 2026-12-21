import { strFromU8, unzipSync } from "fflate";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { PngWriter } from "../../src/core/exportImage";
import { exportsFor, mapMarkdown, mapOpml, mapXmind, mapXmindContent, pngToPdf } from "../../src/core/exportDoc";
import { importMap } from "../../src/core/importer";
import { parseList, serializeDoc } from "../../src/core/parse";

const win = new Window();
const parseXml = (t: string) => new win.DOMParser().parseFromString(t, "application/xml") as unknown as Document;
const back = (name: string, data: Uint8Array) => importMap(name, data, { parseXml, useTab: true });

const MAP = [
	"- Путь воина",
	"\t- Тело %%@> цвет:киноварь%%",
	"\t\t- держит удар %%@пояснение%%",
	"\t\t- [ ] Бокс %%@значок:звезда%%",
	"\t\t- [x] Бег",
	"\t- Дух %%@< форма:овал жирно область:лазурь%%",
	"\t\t- [Плотин](https://ru.wikipedia.org/wiki/Плотин)",
	"\t\t- [[Эннеады]]",
	"- На полях %%@свободно 300,-200%%",
];

describe("выгрузка Markdown (1.0)", () => {
	it("центр — заголовком, ветки — списком без пометок; пояснения курсивом; задачи и ссылки на сайты как есть, ссылки Obsidian — подписью", () => {
		const md = mapMarkdown(parseList(MAP));
		expect(md).toBe(
			[
				"# Путь воина",
				"",
				"- Тело",
				"\t- *держит удар*",
				"\t- [ ] Бокс",
				"\t- [x] Бег",
				"- Дух",
				"\t- [Плотин](https://ru.wikipedia.org/wiki/Плотин)",
				"\t- Эннеады",
				"- На полях",
				"",
			].join("\n"),
		);
		expect(md).not.toContain("%%");
	});

	it("придуманный центр — заголовок карты; нумерованный список нумеруется заново", () => {
		const doc = parseList(["- Первое", "- Второе", "\t1. а", "\t2. б"], { title: "Без центра" });
		expect(mapMarkdown(doc)).toBe(["# Без центра", "", "- Первое", "- Второе", "\t1. а", "\t2. б", ""].join("\n"));
	});

	it("ссылки Obsidian — подписью: в хранилище выгрузка не добавляет обратных ссылок", () => {
		const doc = parseList(["- Центр", "\t- читаю [[Плотин — Эннеады|Эннеады]] и [[Ямвлих#О мистериях]]", "\t- ![[Эскиз.png]]", "\t- #тег остаётся"]);
		expect(mapMarkdown(doc).split("\n").slice(2, 5)).toEqual(["- читаю Эннеады и Ямвлих > О мистериях", "- Эскиз.png", "- #тег остаётся"]);
	});

	it("многострочная мысль — строки продолжения под пунктом", () => {
		const doc = parseList(["- Центр", "\t- первая строка", "\t  вторая строка"]);
		const md = mapMarkdown(doc).split("\n");
		expect(md[2]).toBe("- первая строка");
		expect(md[3]).toBe("\tвторая строка");
	});
});

describe("выгрузка OPML (1.0)", () => {
	it("ветки, пояснения, задачи и ссылки — и обратно импортом той же картой", () => {
		const xml = mapOpml(parseList(MAP));
		expect(xml).toContain('<outline text="Путь воина">');
		expect(xml).toContain('_note="держит удар"');
		expect(xml).toContain('<outline text="Бокс" _status="unchecked"/>');
		expect(xml).toContain('type="link" url="https://ru.wikipedia.org/wiki/Плотин"');
		const r = back("Путь воина.opml", new TextEncoder().encode(xml));
		expect(r.format).toBe("OPML");
		const lines = serializeDoc(r.maps[0].doc);
		expect(lines).toEqual([
			"- Путь воина",
			"\t- Тело",
			"\t\t- держит удар %%@пояснение%%",
			"\t\t- [ ] Бокс",
			"\t\t- [x] Бег",
			"\t- Дух",
			"\t\t- [Плотин](https://ru.wikipedia.org/wiki/Плотин)",
			"\t\t- Эннеады",
			"\t- На полях",
		]);
	});

	it("кавычки, угловые скобки и амперсанд не ломают XML", () => {
		const doc = parseList(["- «A & B» — 1 < 2", '\t- кавычки "так"']);
		const r = back("x.opml", new TextEncoder().encode(mapOpml(doc)));
		expect(r.maps[0].title).toBe("«A & B» — 1 < 2");
		expect(r.maps[0].doc.root.children[0].text).toBe('кавычки "так"');
	});
});

describe("выгрузка XMind (1.0)", () => {
	let n = 0;
	const newId = () => `id${++n}`;

	it("zip с content.json: стороны, свободные блоки, пояснения, задачи, значки, цвета, области", () => {
		const doc = parseList(MAP);
		const z = unzipSync(mapXmind(doc, { newId }));
		expect(Object.keys(z).sort()).toEqual(["content.json", "manifest.json", "metadata.json"]);
		const sheet = JSON.parse(strFromU8(z["content.json"]))[0];
		const root = sheet.rootTopic;
		expect(root.title).toBe("Путь воина");
		expect(root.extensions[0].content[0]).toEqual({ name: "right-number", content: "1" });
		expect(root.children.attached.map((t: { title: string }) => t.title)).toEqual(["Тело", "Дух"]);
		expect(root.children.detached[0]).toMatchObject({ title: "На полях", position: { x: 300, y: -200 } });
		const telo = root.children.attached[0];
		expect(telo.notes.plain.content).toBe("держит удар");
		expect(telo.style.properties["border-line-color"]).toBe("#C0392B");
		expect(telo.children.attached[0].markers).toEqual([{ markerId: "task-start" }, { markerId: "star-red" }]);
		const duh = root.children.attached[1];
		expect(duh.style.properties["shape-class"]).toBe("org.xmind.topicShape.ellipserect");
		expect(duh.boundaries[0].range).toBe("master");
		expect(duh.children.attached[0].href).toBe("https://ru.wikipedia.org/wiki/Плотин");
	});

	it("обратно импортом: та же карта — ветки, стороны, пояснения, задачи, значок, цвет, область, свободный блок", () => {
		const r = back("Путь воина.xmind", mapXmind(parseList(MAP), { newId }));
		expect(r.format).toBe("XMind");
		const lines = serializeDoc(r.maps[0].doc);
		expect(lines).toEqual([
			"- Путь воина",
			"\t- Тело %%@> цвет:киноварь%%",
			"\t\t- держит удар %%@пояснение%%",
			"\t\t- [ ] Бокс %%@значок:звезда%%",
			"\t\t- [x] Бег",
			"\t- Дух %%@< форма:овал жирно область:лазурь%%",
			"\t\t- [Плотин](https://ru.wikipedia.org/wiki/Плотин)",
			"\t\t- Эннеады",
			"- На полях %%@свободно 300,-200%%",
		]);
	});

	it("стороны — как на экране, если их не записывали", () => {
		const doc = parseList(["- Центр", "\t- А", "\t- Б", "\t- В"]);
		const sheet = mapXmindContent(doc, { newId, sideOf: (n) => (n.text === "Б" ? -1 : 1) })[0] as { rootTopic: { children: { attached: { title: string }[] }; extensions: { content: { content: string }[] }[] } };
		expect(sheet.rootTopic.children.attached.map((t) => t.title)).toEqual(["А", "В", "Б"]);
		expect(sheet.rootTopic.extensions[0].content[0].content).toBe("2");
	});
});

describe("выгрузка PDF (1.0)", () => {
	const png = (w: number, h: number) => {
		const p = new PngWriter(w, h);
		const rgba = new Uint8ClampedArray(w * h * 4);
		for (let i = 0; i < w * h; i++) rgba.set([200, 180, 140, 255], i * 4);
		p.rows(rgba, h);
		return p.finish();
	};

	it("одна страница с картинкой как есть; таблица смещений верна", () => {
		const pdf = pngToPdf(png(40, 20), { title: "Путь воина", width: 300, height: 150 });
		const text = new TextDecoder("latin1").decode(pdf);
		expect(text.startsWith("%PDF-1.4\n")).toBe(true);
		expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
		expect(text).toContain("/MediaBox [0 0 300 150]");
		expect(text).toContain("/Width 40 /Height 20 /ColorSpace /DeviceRGB");
		expect(text).toContain("/Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 40");
		// startxref указывает на «xref», а каждая запись — на «N 0 obj»
		const start = Number(/startxref\n(\d+)/.exec(text)![1]);
		expect(text.slice(start, start + 4)).toBe("xref");
		const rows = text.slice(start).split("\n").slice(3, 9);
		rows.forEach((row, i) => {
			const off = Number(row.slice(0, 10));
			expect(text.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
			expect(row.length).toBe(19);
		});
		// заголовок — UTF-16 с меткой порядка
		expect(text).toContain("/Title <FEFF041F");
	});

	it("размер страницы — от картинки, но не больше 200 дюймов", () => {
		const text = new TextDecoder("latin1").decode(pngToPdf(png(10, 5), { width: 30000, height: 15000 }));
		expect(text).toContain("/MediaBox [0 0 14400 7200]");
	});

	it("не PNG — понятная ошибка", () => {
		expect(() => pngToPdf(new Uint8Array([1, 2, 3]))).toThrow(/не PNG/);
	});
});

describe("что выгружать", () => {
	it("у древа — всё, у схемы и доски — картинкой и PDF", () => {
		expect(exportsFor("map").map((e) => e.kind)).toEqual(["png", "pdf", "md", "opml", "xmind"]);
		expect(exportsFor("schema").map((e) => e.kind)).toEqual(["png", "pdf"]);
		expect(exportsFor("board").map((e) => e.kind)).toEqual(["png", "pdf"]);
	});
});

describe("структуры веток в XMind (1.1)", () => {
	let k = 0;
	const newId = () => `s${++k}`;
	it("линия времени и обе стороны — структурой темы и обратно; у центра обе стороны не пишутся", () => {
		const doc = parseList(["- Христианство", "\t- Века %%@ветки:время%%", "\t\t- I век", "\t\t- II век", "\t- Люди %%@вниз ветки:обе%%", "\t\t- Ориген"]);
		const sheet = mapXmindContent(doc, { newId })[0] as { rootTopic: { structureClass: string; children: { attached: { title: string; structureClass?: string }[] } } };
		expect(sheet.rootTopic.structureClass).toBe("org.xmind.ui.map.unbalanced");
		expect(sheet.rootTopic.children.attached.map((t) => t.structureClass)).toEqual(["org.xmind.ui.timeline.horizontal", "org.xmind.ui.map.unbalanced"]);
		const r = back("Христианство.xmind", mapXmind(doc, { newId }));
		expect(serializeDoc(r.maps[0].doc)).toEqual(["- Христианство", "\t- Века %%@ветки:время%%", "\t\t- I век", "\t\t- II век", "\t- Люди %%@ветки:обе%%", "\t\t- Ориген"]);
	});
	it("линия времени у центра", () => {
		const doc = parseList(["- Путь %%@ветки:время%%", "\t- детство", "\t- школа"]);
		const sheet = mapXmindContent(doc, { newId })[0] as { rootTopic: { structureClass: string; extensions?: unknown } };
		expect(sheet.rootTopic.structureClass).toBe("org.xmind.ui.timeline.horizontal");
		expect(sheet.rootTopic.extensions).toBeUndefined();
	});
});

describe("линия времени вниз в XMind (1.3)", () => {
	let k = 0;
	const newId = () => `v${++k}`;
	it("вертикальной линией времени и обратно", () => {
		const doc = parseList(["- Путь", "\t- Годы %%@ветки:время ось:вниз%%", "\t\t- детство", "\t\t- школа"]);
		const sheet = mapXmindContent(doc, { newId })[0] as { rootTopic: { children: { attached: { structureClass?: string }[] } } };
		expect(sheet.rootTopic.children.attached[0].structureClass).toBe("org.xmind.ui.timeline.vertical");
		const r = back("Путь.xmind", mapXmind(doc, { newId }));
		expect(serializeDoc(r.maps[0].doc)).toEqual(["- Путь", "\t- Годы %%@ветки:время ось:вниз%%", "\t\t- детство", "\t\t- школа"]);
	});
});

describe("рыбья кость и таблица в XMind (1.2)", () => {
	let k = 0;
	const newId = () => `f${++k}`;
	it("структурой темы и обратно", () => {
		const doc = parseList(["- Причины", "\t- Кость %%@ветки:рыба%%", "\t\t- люди", "\t- План %%@ветки:таблица%%", "\t\t- Тело", "\t\t\t- бокс"]);
		const sheet = mapXmindContent(doc, { newId })[0] as { rootTopic: { children: { attached: { structureClass?: string }[] } } };
		expect(sheet.rootTopic.children.attached.map((t) => t.structureClass)).toEqual(["org.xmind.ui.fishbone.leftHeaded", "org.xmind.ui.treetable"]);
		const r = back("Причины.xmind", mapXmind(doc, { newId }));
		expect(serializeDoc(r.maps[0].doc)).toEqual(["- Причины", "\t- Кость %%@ветки:рыба%%", "\t\t- люди", "\t- План %%@ветки:таблица%%", "\t\t- Тело", "\t\t\t- бокс"]);
	});
});
