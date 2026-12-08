// 0.12 «Источники» на стенде: настоящий плагин, карточки книг Читальни в хранилище, Читальня — заглушкой
// (что у неё попросили открыть). iPad и iPhone, светлая и тёмная тема. Запуск: npm run e2e (после sheet.mjs).
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
let playwright;
try {
	playwright = require("playwright");
} catch {
	playwright = require("/opt/npm-tools/node_modules/playwright");
}
const { chromium } = playwright;

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
fs.mkdirSync(out, { recursive: true });
const appUrl = pathToFileURL(path.join(here, "app/page.html")).href;

const devices = {
	iphone: { viewport: { width: 390, height: 844 }, body: "is-mobile is-phone" },
	ipad: { viewport: { width: 1180, height: 820 }, body: "is-mobile is-tablet" },
};

const failures = [];
let passed = 0;
function check(cond, msg) {
	if (cond) passed++;
	else {
		failures.push(msg);
		console.log("  ✗ " + msg);
	}
}
function eq(a, b, msg) {
	const ok = JSON.stringify(a) === JSON.stringify(b);
	if (!ok) msg += `\n      ожидалось: ${JSON.stringify(b)}\n      получено:  ${JSON.stringify(a)}`;
	check(ok, msg);
}

const browser = await chromium.launch({
	executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined,
	headless: true,
});

const DIR = "03 Resources/Карты";
const MAP = `${DIR}/Путь воина.md`;
const BOARD = `${DIR}/Чтение.md`;
const SCHEMA = `${DIR}/Древо жизни.md`;
const BOOKS = "03 Resources/Литература/Книги";
const WAR = `${BOOKS}/Лев Толстой — Война и мир.md`;
const HALL = `${BOOKS}/Мэнли Холл — Тайные учения всех времён.md`;
const OUTLINE = "03 Resources/Литература/Конспекты/Лев Толстой — Война и мир (конспект).md";
const FILES = "06 Other/Archive/Files";
const COVER = `${FILES}/Лев Толстой — Война и мир (обложка).png`;
const EPUB = "06 Other/Books/Лев Толстой — Война и мир.epub";
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const place = (book, cfi) => `obsidian://ars-reader?book=${enc(book)}&at=${enc(cfi)}`;
const CFI1 = "epubcfi(/6/14!/4/2,/1:0,/1:42)";
const CFI2 = "epubcfi(/6/20!/4/8,/1:3,/1:40)";
const CFI3 = "epubcfi(/6/4!/4/2/1:0)";
const HL1 = place("a1b2c3", CFI1);
const HL2 = place("a1b2c3", CFI2);
const BM1 = place("a1b2c3", CFI3);
const WIKI = "https://ru.wikipedia.org/wiki/%D0%9A%D0%B0%D0%B1%D0%B1%D0%B0%D0%BB%D0%B0";

const card = (status, progress, note) =>
	[
		"---",
		"Название: Война и мир",
		"Автор:",
		'  - "[[Лев Толстой]]"',
		`Статус: ${status}`,
		`Прогресс: ${progress}`,
		'Обложка: "[[Лев Толстой — Война и мир (обложка).png]]"',
		'Файл: "[[Лев Толстой — Война и мир.epub]]"',
		"Формат: epub",
		"Отпечаток: a1b2c3",
		'Конспект: "[[Лев Толстой — Война и мир (конспект)]]"',
		"---",
		"![[Лев Толстой — Война и мир (обложка).png|180]]",
		"",
		"## Выделения",
		"",
		`> [!quote|зелёный] [Том 1, часть 1 · 4%](${HL1})`,
		"> Он вошёл в комнату и увидел, что свеча догорела.",
		">",
		`> ${note}`,
		"",
		`> [!quote|розовый] [Том 1, часть 2 · 9%](${HL2})`,
		"> Всё, что я знаю, я знаю потому, что люблю.",
		"",
		"## Закладки",
		"",
		`- [Том 1 · 1%](${BM1}) «Eh bien, mon prince. Gênes et Lucques…»`,
		"",
	].join("\n");

const VAULT = {
	[MAP]: ["%% карта %%", "- Путь воина", "\t- Тело", "\t\t- [[Лев Толстой — Война и мир]]", `\t\t- [«Он вошёл в комнату…»](${HL1})`, `\t\t- ${WIKI}`, "\t\t- [[Тренировки]]", "\t- Дух", ""].join("\n"),
	[WAR]: card("читаю", 42, "Почему свеча — третий раз за главу?"),
	[HALL]: ["---", "Название: Тайные учения всех времён", "Автор:", '  - "[[Мэнли Холл]]"', "Статус: дочитал", "Прогресс: 100", 'Файл: "[[Мэнли Холл — Тайные учения.pdf]]"', "Отпечаток: d4e5f6", "---", ""].join("\n"),
	[OUTLINE]: ["---", 'Книга: "[[Лев Толстой — Война и мир]]"', "---", "## Том 1", "", "- **Салон Анны Павловны**", "\t- Князь Василий", "- **Пьер**", "", "## Том 2", ""].join("\n"),
	"Тренировки.md": "Утро — бег.\n",
	[BOARD]: "%% доска %%\n- Чтение %%@0,0 размер:заголовок%%\n",
	[SCHEMA]: "%% схема %%\n- Кетер %%@0,0%%\n- Хокма %%@200,120%%\n",
};

async function open(device, theme) {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	// Читальня — заглушка: запоминает, что у неё попросили; window.open — тоже
	await page.evaluate(() => {
		window.__calls = [];
		window.__plugins = {
			"ars-reader": {
				openPlace: async (book, at) => window.__calls.push(`place:${book}:${at}`),
				openBook: async (f) => window.__calls.push(`book:${f.path}`),
			},
		};
		window.open = (u) => {
			window.__calls.push(`open:${u}`);
			return null;
		};
		window.__ed = () => window.app.workspace.activeLeaf?.view?.mappa?.session?.editor ?? null;
	});
	await page.evaluate((v) => window.boot(v), VAULT);
	// обложка — настоящая картинка, файл книги — какой-нибудь
	await page.evaluate(
		async ([cover, epub]) => {
			const c = document.createElement("canvas");
			c.width = 60;
			c.height = 90;
			const g = c.getContext("2d");
			g.fillStyle = "#7d2416";
			g.fillRect(0, 0, 60, 90);
			g.fillStyle = "#efe3c8";
			g.fillRect(8, 30, 44, 8);
			const blob = await new Promise((r) => c.toBlob(r, "image/png"));
			for (const dir of ["06 Other", "06 Other/Archive", "06 Other/Archive/Files", "06 Other/Books"]) if (!window.app.vault.getAbstractFileByPath(dir)) await window.app.vault.createFolder(dir);
			await window.app.vault.createBinary(cover, await blob.arrayBuffer());
			await window.app.vault.createBinary(epub, new Uint8Array([80, 75, 3, 4]).buffer);
		},
		[COVER, EPUB],
	);
	await page.waitForTimeout(400);
	return { page, ctx, errors, cdp: await ctx.newCDPSession(page) };
}

const text = (page, p) => page.evaluate((p) => window.fileText(p), p);
const settle = (page, ms = 500) => page.waitForTimeout(ms);
const calls = (page) => page.evaluate(() => window.__calls.splice(0));
async function tap(page, p, what = "") {
	if (!p) throw new Error(`нечего коснуться: ${what}`);
	await page.touchscreen.tap(p.x, p.y);
	await page.waitForTimeout(140);
}
const button = (page, label, scope = "") =>
	page.evaluate(
		([l, sc]) => {
			const b = [...document.querySelectorAll(`${sc} button`)].find((x) => (x.getAttribute("aria-label") === l || x.textContent.trim() === l) && x.offsetParent && !x.disabled);
			if (!b) return null;
			const r = b.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		},
		[label, scope],
	);
const tapButton = async (page, label, scope = "") => tap(page, await button(page, label, scope), label);
const buttons = (page, scope) => page.evaluate((sc) => [...document.querySelectorAll(`${sc} button`)].filter((b) => b.offsetParent).map((b) => b.textContent.trim()), scope);

/** карточки активной вкладки: по сырому тексту мысли */
const cards = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		return [...c.querySelectorAll(".mappa-stage > .mappa-node")].map((n) => {
			const r = n.getBoundingClientRect();
			const q = (s) => n.querySelector(s)?.textContent ?? null;
			const img = n.querySelector(".mappa-src-cover img");
			return {
				id: n.dataset.id,
				raw: n.querySelector(":scope > .mappa-text")?.textContent ?? null,
				source: n.classList.contains("is-source"),
				kind: ["book", "place", "web"].find((k) => n.classList.contains(`is-src-${k}`)) ?? null,
				lost: n.classList.contains("is-src-lost"),
				title: q(".mappa-src-title"),
				meta: q(".mappa-src-meta"),
				shelf: q(".mappa-src-shelf"),
				quote: q(".mappa-src-hl"),
				note: q(".mappa-src-note"),
				mark: n.style.getPropertyValue("--mappa-src-mark"),
				cover: img ? (img.complete && img.naturalWidth > 0 ? "img" : "loading") : n.querySelector(".mappa-src-cover.is-drawn") ? "drawn" : null,
				tone: n.classList.contains("has-tone") ? n.style.getPropertyValue("--mappa-tone") : null,
				label: n.getAttribute("aria-label"),
				selected: n.classList.contains("is-selected"),
				round: n.classList.contains("is-round"),
				x: r.left + r.width / 2,
				y: r.top + r.height / 2,
				w: r.width,
				h: r.height,
			};
		});
	});
const cardBy = async (page, raw) => (await cards(page)).find((c) => c.raw === raw) ?? null;
/** точка пустого места карты: там нет ни карточек, ни кнопок */
const emptySpot = (page) =>
	page.evaluate(() => {
		const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport");
		const r = vp.getBoundingClientRect();
		for (let y = r.top + 40; y < r.bottom - 40; y += 24)
			for (let x = r.left + 30; x < r.right - 30; x += 24) {
				const el = document.elementFromPoint(x, y);
				if (el && (el === vp || el.classList.contains("mappa-stage") || el.closest("svg.mappa-links"))) return { x, y };
			}
		return null;
	});
const hint = (page) => page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-hint")?.textContent ?? "");
const linkPattern = (page, id) =>
	page.evaluate((id) => {
		const p = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-links path")].find((x) => (x.dataset.ids ?? "").split(",").includes(String(id)));
		return p ? p.dataset.pattern ?? "solid" : null;
	}, id);
const pickerItems = (page) =>
	page.evaluate(() => [...document.querySelectorAll(".mappa-source-picker .suggestion-item")].map((x) => x.textContent));
async function pickSource(page, query, nth = 0) {
	await page.waitForSelector(".mappa-source-picker .prompt-input", { timeout: 3000 });
	await page.fill(".mappa-source-picker .prompt-input", query);
	await page.waitForTimeout(120);
	const got = await pickerItems(page);
	await page.click(`.mappa-source-picker .suggestion-item >> nth=${nth}`);
	await page.waitForTimeout(600);
	return got;
}

const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const run = (id) => !only.length || only.includes(id);
const combo = process.env.COMBO ?? "";
const themeName = (t) => (t === "light" ? "светлая" : "тёмная");

// ── S1. Карта: книга, цитата, сайт — свои карточки; касание открывает; «Прикрепить → Источник…» ──
for (const [device, theme] of run("S1") ? [["ipad", "light"], ["iphone", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`S1. источники на карте: книга, цитата, сайт; открыть; прикрепить (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), MAP);
	await page.waitForSelector(".mappa-map-view .mappa-editor", { timeout: 3000 });
	await settle(page, 400);
	// вся карта на экране (на iPhone карта открывается крупно)
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 400);
	const RAW_BOOK = "[[Лев Толстой — Война и мир]]";
	const RAW_PLACE = `[«Он вошёл в комнату…»](${HL1})`;
	let book = await cardBy(page, RAW_BOOK);
	let hl = await cardBy(page, RAW_PLACE);
	const web = await cardBy(page, WIKI);
	const plain = await cardBy(page, "Тренировки");
	eq([book?.source, book?.kind, book?.title, book?.meta, book?.shelf, book?.cover], [true, "book", "Война и мир", "Лев Толстой", "читаю · 42%", "img"], "книга — корешок: обложка, название, автор, полка и прогресс");
	eq(book?.label, "Книга: Война и мир · Лев Толстой", "у книги подпись для экранного чтения");
	eq([hl?.kind, hl?.quote, hl?.note, hl?.meta, hl?.mark], ["place", "«Он вошёл в комнату и увидел, что свеча догорела.»", "Почему свеча — третий раз за главу?", "Война и мир · Том 1, часть 1 · 4%", "var(--mappa-t-green)"], "цитата — закладка зелёным: слова из карточки книги, заметка к ним, книга и место");
	eq([web?.kind, web?.title, web?.meta], ["web", "Каббала", "ru.wikipedia.org"], "сайт — имя страницы по адресу и домен");
	eq([plain?.source], [false], "ссылка на обычную заметку — не источник");
	eq([book?.tone, hl?.tone, web?.tone], ["var(--mappa-t-blue)", "var(--mappa-t-blue)", "var(--mappa-t-blue)"], "источники — в стиле «Источник» (лазурь)");
	eq(await linkPattern(page, book.id), "dot", "линия к источнику — точками");
	await page.screenshot({ path: path.join(out, `s1-map-${tag}.png`) });

	// касание — выбрать, ещё касание — открыть: книга с места чтения
	await tap(page, book, "книга");
	await settle(page, 400);
	check((await hint(page)).startsWith("Книга: ещё касание — читать"), `подсказка у выбранной книги (${await hint(page)})`);
	await tap(page, await cardBy(page, RAW_BOOK), "книга ещё раз");
	await settle(page, 300);
	eq(await calls(page), [`book:${EPUB}`], "ещё касание — Читальня открывает книгу");
	// цитата — книга на этом месте
	hl = await cardBy(page, RAW_PLACE);
	await tap(page, hl, "цитата");
	await settle(page, 400);
	check((await hint(page)).startsWith("Цитата: ещё касание — книга на этом месте"), "подсказка у выбранной цитаты");
	await tap(page, await cardBy(page, RAW_PLACE), "цитата ещё раз");
	await settle(page, 300);
	eq(await calls(page), [`place:a1b2c3:${CFI1}`], "ещё касание — книга на месте цитаты");
	// сайт — страница
	// панель у выбранной цитаты закрывает соседей снизу — сначала снять выбор касанием пустого места
	await tap(page, await emptySpot(page), "пустое место");
	await tap(page, await cardBy(page, WIKI), "сайт");
	// выбранная карточка у края — карта чуть подвинется: касаться, когда встала
	await settle(page, 400);
	await tap(page, await cardBy(page, WIKI), "сайт ещё раз");
	await settle(page, 300);
	eq(await calls(page), [`open:${WIKI}`], "ещё касание — страница сайта");

	// «⋯» у книги: читать, карточка, конспект картой, изменить ссылку
	await tap(page, await cardBy(page, RAW_BOOK), "книга");
	await tapButton(page, "⋯");
	await settle(page, 200);
	const menu = await buttons(page, ".mappa-map-view .mappa-sheet");
	check(["Читать", "Карточка книги", "Конспект картой", "Изменить ссылку"].every((x) => menu.includes(x)), `в «⋯» у книги — «Читать», «Карточка книги», «Конспект картой», «Изменить ссылку» (${JSON.stringify(menu)})`);
	await tapButton(page, "Карточка книги", ".mappa-map-view .mappa-sheet");
	await settle(page, 400);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view?.file?.path ?? null), WAR, "«Карточка книги» — заметка книги во вкладке");
	await page.evaluate(() => window.app.workspace.activeLeaf.history?.back?.());
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), MAP);
	await page.waitForSelector(".mappa-map-view .mappa-editor", { timeout: 3000 });
	await settle(page, 400);
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 400);

	// «Прикрепить → Источник…» у «Дух»: пусто — книги (читаю — сверху); «свеча» — цитата
	await tap(page, await cardBy(page, "Дух"), "Дух");
	await tapButton(page, "⋯");
	await tapButton(page, "Источник…", ".mappa-map-view .mappa-sheet");
	await page.waitForSelector(".mappa-source-picker .suggestion-item", { timeout: 3000 });
	const books = await pickerItems(page);
	eq(books.length, 2, `пусто — только книги (${JSON.stringify(books)})`);
	check(books[0]?.includes("Война и мир") && books[1]?.includes("Тайные учения"), `книга, которую читаю, — первой (${JSON.stringify(books)})`);
	const found = await pickSource(page, "люблю");
	check(found.length === 1 && found[0].includes("Всё, что я знаю, я знаю потому, что люблю"), `«люблю» — цитата из выделений (${JSON.stringify(found)})`);
	const RAW_NEW = `[«Всё, что я знаю, я знаю потому, что люблю.»](${HL2})`;
	check((await text(page, MAP)).includes(`\t\t- ${RAW_NEW}`), "под «Дух» — мысль-источник: подпись — цитата, ссылка — место в книге");
	const fresh = await cardBy(page, RAW_NEW);
	eq([fresh?.kind, fresh?.mark, fresh?.selected], ["place", "var(--mappa-t-red)", true], "новая цитата — закладка розовым (киноварью), выбрана");
	// адрес сайта прямо в поиске
	await tap(page, await cardBy(page, "Дух"), "Дух");
	await tapButton(page, "⋯");
	await tapButton(page, "Источник…", ".mappa-map-view .mappa-sheet");
	const site = await pickSource(page, "https://example.com/hermetica");
	eq(site, ["◎Сайт · example.com › hermetica"], "набрал адрес — «Сайт»");
	check((await text(page, MAP)).includes("\t\t- https://example.com/hermetica"), "сайт — адресом под узлом");

	// карточку книги поправили (Читальня записала полку и заметку) — карта догнала
	await page.evaluate(([p, t]) => window.app.vault.modify(window.app.vault.getAbstractFileByPath(p), t), [WAR, card("дочитал", 100, "Свеча — знак конца.")]);
	await settle(page, 1200);
	book = await cardBy(page, RAW_BOOK);
	hl = await cardBy(page, RAW_PLACE);
	eq([book?.shelf, hl?.note], ["дочитал", "Свеча — знак конца."], "полка и заметка к цитате — новые, сами");

	// «Изменить ссылку»: сырая ссылка в карточке, поправил — обычная мысль
	await tap(page, await cardBy(page, WIKI), "сайт");
	await tapButton(page, "⋯");
	await tapButton(page, "Изменить ссылку", ".mappa-map-view .mappa-sheet");
	await settle(page, 200);
	const editing = await page.evaluate(() => {
		const n = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-node.is-editing");
		return n ? { raw: getComputedStyle(n.querySelector(":scope > .mappa-text")).display, body: n.querySelector(".mappa-src-body") ? getComputedStyle(n.querySelector(".mappa-src-body")).display : null } : null;
	});
	eq(editing, { raw: "block", body: "none" }, "правка источника — видна сырая ссылка");
	await page.keyboard.press("Escape");
	await settle(page, 200);

	// «Картинкой» — с обложкой и цитатами, без ошибок
	await page.evaluate(() => window.__ed()?.saveImage?.());
	await settle(page, 1500);
	check((await page.evaluate(() => window.filePaths())).length > 0, "«Картинкой» прошло");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── S2. Доска и схема: «＋ Добавить → Источник…», источник на полях схемы; касание открывает ──
for (const [device, theme] of run("S2") ? [["ipad", "dark"], ["iphone", "light"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`S2. источники на доске и схеме (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), BOARD);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor.is-board", { timeout: 3000 });
	await settle(page, 300);
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	const addBox = await page.evaluate(() => {
		const b = [...document.querySelectorAll(".mappa-map-view .mappa-add-item")].find((x) => x.firstChild.textContent === "Источник…");
		const s = b?.closest(".mappa-add-sheet")?.getBoundingClientRect();
		const r = b?.getBoundingClientRect();
		return r && s ? { x: r.left + r.width / 2, y: r.top + r.height / 2, inside: r.bottom <= s.bottom + 1 } : null;
	});
	check(addBox?.inside, "«Источник…» виден в листе «Добавить» без прокрутки");
	await tap(page, addBox, "Источник…");
	await pickSource(page, "тайные");
	check(/- \[\[Мэнли Холл — Тайные учения всех времён\]\] %%@-?\d+,-?\d+%%/.test(await text(page, BOARD)), "на доске — ссылка на карточку книги со своим местом");
	const hall = await cardBy(page, "[[Мэнли Холл — Тайные учения всех времён]]");
	eq([hall?.kind, hall?.title, hall?.meta, hall?.shelf, hall?.cover, hall?.selected], ["book", "Тайные учения всех времён", "Мэнли Холл", "дочитал", "drawn", true], "книга на доске — карточкой, обложка нарисована (своей нет), выбрана");
	check(hall && hall.w > 120 && hall.w < 300, `карточка книги — не текст во всю ширину (${hall?.w})`);
	check((await hint(page)).startsWith("Источник на доске. Ещё касание — открыть"), `сначала — «Источник на доске» (${await hint(page)})`);
	await settle(page, 2800);
	check((await hint(page)).startsWith("Книга: ещё касание"), `потом — подсказка у книги (${await hint(page)})`);
	await page.screenshot({ path: path.join(out, `s2-board-${tag}.png`) });
	// файла книги в хранилище нет — ещё касание открывает карточку книги
	await tap(page, hall, "книга ещё раз");
	await settle(page, 400);
	eq([await calls(page), await page.evaluate(() => window.app.workspace.activeLeaf.view?.file?.path ?? null)], [[], HALL], "файла книги нет — ещё касание открывает карточку книги");

	// схема: «Свойства» узла → «Прикрепить → Источник…» — на полях; касание — книга на месте
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), SCHEMA);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor:not(.is-board)", { timeout: 3000 });
	await settle(page, 400);
	const keter = await page.evaluate(() => {
		const n = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-sch-node")].find((x) => x.querySelector(":scope > .mappa-text")?.textContent === "Кетер");
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await tap(page, keter, "Кетер");
	await tapButton(page, "Свойства");
	await settle(page, 200);
	await tapButton(page, "Источник…", ".mappa-map-view .mappa-sch-sheet");
	await pickSource(page, "свеча");
	check((await text(page, SCHEMA)).includes(`\t- [«Он вошёл в комнату и увидел, что свеча догорела.»](${HL1})`), "у «Кетер» — прикреплённая цитата");
	// лист свойств закрыть, схему — целиком на экран: прикреплённое на полях видно
	await tapButton(page, "Закрыть", ".mappa-map-view .mappa-sch-sheet");
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 500);
	const att = (await cards(page)).find((c) => c.kind === "place");
	eq([att?.quote, att?.mark], ["«Он вошёл в комнату и увидел, что свеча догорела.»", "var(--mappa-t-green)"], "на полях — закладка зелёным с цитатой");
	await tap(page, att, "цитата на полях");
	await tap(page, (await cards(page)).find((c) => c.kind === "place"), "цитата ещё раз");
	await settle(page, 300);
	eq(await calls(page), [`place:a1b2c3:${CFI1}`], "ещё касание — книга на месте цитаты");
	await page.screenshot({ path: path.join(out, `s2-schema-${tag}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── S3. «Конспект картой»: главы — ветки, пункты — глубже; правка ложится в конспект; не только списки — заметкой ──
for (const [device, theme] of run("S3") ? [["ipad", "light"], ["iphone", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`S3. конспект картой (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), MAP);
	await page.waitForSelector(".mappa-map-view .mappa-editor", { timeout: 3000 });
	await settle(page, 400);
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 400);
	// у книги «⋯» → «Конспект картой» — поверх карты
	await tap(page, await cardBy(page, "[[Лев Толстой — Война и мир]]"), "книга");
	await tapButton(page, "⋯");
	await tapButton(page, "Конспект картой", ".mappa-map-view .mappa-sheet");
	await page.waitForSelector(".mappa-modal .mappa-editor .mappa-node", { timeout: 3000 });
	await settle(page, 500);
	const outline = () =>
		page.evaluate(() => {
			const ed = document.querySelector(".mappa-modal .mappa-editor");
			const nodes = [...ed.querySelectorAll(".mappa-stage > .mappa-node")].map((n) => {
				const r = n.getBoundingClientRect();
				return { text: n.querySelector(":scope > .mappa-text")?.textContent ?? "", depth: +n.dataset.depth, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
			});
			return { title: ed.querySelector(".mappa-title")?.textContent ?? "", nodes, hint: ed.querySelector(".mappa-hint")?.textContent ?? "" };
		});
	let o = await outline();
	eq(o.title, "Война и мир", "центр — название книги");
	eq(o.nodes.filter((n) => n.depth === 1).map((n) => n.text), ["Том 1", "Том 2"], "главы — ветки первого уровня");
	eq(o.nodes.filter((n) => n.depth === 2).map((n) => n.text), ["Салон Анны Павловны", "Пьер"], "тезисы — глубже (жирные)");
	eq(o.nodes.filter((n) => n.depth === 3).map((n) => n.text), ["Князь Василий"], "пункты тезиса — ещё глубже");
	// во весь экран — на iPhone и iPad вся карта на экране
	await page.evaluate(() => document.querySelector(".mappa-modal .mappa-editor") && window.app.workspace && 0);
	const tom2 = (await outline()).nodes.find((n) => n.text === "Том 2");
	await tap(page, tom2, "Том 2");
	check((await outline()).hint.startsWith("Глава — заголовок конспекта"), `подсказка у главы (${(await outline()).hint})`);
	await tapButton(page, "Стиль", ".mappa-modal");
	await settle(page, 150);
	check((await outline()).hint.startsWith("Глава — заголовок конспекта: оформлять можно пункты"), "«Стиль» у главы — объяснение, а не оформление");
	await settle(page, 2700);
	// «+ Ветка» у главы — пункт в неё; печатаю прямо в карточке
	await tapButton(page, "+ Ветка", ".mappa-modal");
	await page.keyboard.type("Наташа на балу");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await settle(page, 900);
	eq(await text(page, OUTLINE), ["---", 'Книга: "[[Лев Толстой — Война и мир]]"', "---", "## Том 1", "", "- **Салон Анны Павловны**", "\t- Князь Василий", "- **Пьер**", "", "## Том 2", "", "- Наташа на балу", ""].join("\n"), "новый пункт — в конспекте под «Том 2», главы — заголовками как были");
	// конспект поправили снаружи (Читальня дописала мысль) — карта догоняет, своё не теряет
	await page.evaluate((p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		return window.app.vault.modify(f, window.app.vault.data.get(p).replace("- **Пьер**", "- **Пьер**\n- Андрей у Аустерлица"));
	}, OUTLINE);
	await settle(page, 1200);
	o = await outline();
	check(o.nodes.some((n) => n.text === "Андрей у Аустерлица" && n.depth === 2), "правка конспекта снаружи — на карте");
	await page.screenshot({ path: path.join(out, `s3-outline-${tag}.png`) });
	// «Готово» — назад к карте
	await tapButton(page, "Готово", ".mappa-modal");
	await settle(page, 400);
	check(!(await page.$(".mappa-modal .mappa-editor")), "«Готово» — конспект закрылся");
	check(!!(await page.$(".mappa-map-view .mappa-editor")), "карта — на месте, под ним");
	// команда «Конспект картой» с карточки книги
	await page.evaluate(async (p) => window.app.workspace.getLeaf(false).openFile(window.app.vault.getAbstractFileByPath(p)), WAR);
	await settle(page, 300);
	await page.evaluate(() => window.command("outline-map"));
	await page.waitForSelector(".mappa-modal .mappa-editor .mappa-node", { timeout: 3000 }).catch(() => {});
	check(!!(await page.$(".mappa-modal .mappa-editor")), "команда «Конспект картой» из карточки книги");
	// «Списком» — сам конспект текстом
	await tapButton(page, "Списком", ".mappa-modal");
	await settle(page, 500);
	eq([!!(await page.$(".mappa-modal .mappa-editor")), await page.evaluate(() => window.app.workspace.activeLeaf.view?.file?.path ?? null)], [false, OUTLINE], "«Списком» — конспект заметкой");
	// в конспекте абзац — картой не открывается, открывается заметка
	await page.evaluate((p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		return window.app.vault.modify(f, window.app.vault.data.get(p) + "\nПросто абзац мыслей.\n");
	}, OUTLINE);
	await settle(page, 300);
	await page.evaluate(() => window.command("outline-map"));
	await settle(page, 500);
	check(!(await page.$(".mappa-modal .mappa-editor")), "абзац в конспекте — картой не открылся");
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view?.file?.path ?? null), OUTLINE, "вместо карты — сам конспект");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nисточники: проверок пройдено: ${passed}, не прошло: ${failures.length}`);
if (failures.length) process.exit(1);
