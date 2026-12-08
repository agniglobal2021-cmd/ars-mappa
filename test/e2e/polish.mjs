// 1.0 «Шлифовка» на стенде: клавиатура iPad (карта, схема, доска), панель у выбранной карточки,
// выгрузка, «Показ». Настоящий плагин на классах «как в Obsidian». Запуск: npm run e2e (после sources.mjs).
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
const MAP = `${DIR}/Путь.md`;
const SCHEMA = `${DIR}/Древо.md`;
const BOARD = `${DIR}/Стол.md`;

const VAULT = {
	[MAP]: ["%% карта %%", "- Путь", "\t- Тело %%@>%%", "\t\t- Сила", "\t\t- Бокс", "\t\t- Фехтование", "\t- Дух %%@>%%", "\t- Душа %%@<%%", ""].join("\n"),
	[SCHEMA]: ["%% схема %%", "- Кетер %%@0,0%%", "- Хокма %%@220,140%%", "- Бина %%@-220,140%%", "- Тиферет %%@0,320%%", ""].join("\n"),
	[BOARD]: ["%% доска %%", "- Чтение %%@0,0%%", "- Письмо %%@360,0%%", "- Счёт %%@0,240%%", ""].join("\n"),
};

async function open(device, theme, vault = VAULT) {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), vault);
	await page.evaluate(() => {
		window.__ed = () => window.app.workspace.activeLeaf?.view?.mappa?.session?.editor ?? null;
	});
	return { page, ctx, errors, cdp: await ctx.newCDPSession(page) };
}

const text = (page, p) => page.evaluate((p) => window.fileText(p), p);
const settle = (page, ms = 500) => page.waitForTimeout(ms);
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
async function openTab(page, p) {
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), p);
	await page.waitForFunction((p) => window.app.workspace.activeLeaf?.view?.file?.path === p && !!window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-editor"), p, { timeout: 3000 });
	await settle(page, 400);
}
/** карточка карты по тексту: центр на экране */
const card = (page, t) =>
	page.evaluate((t) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const n = [...c.querySelectorAll(".mappa-node")].find((x) => x.querySelector(":scope > .mappa-text")?.textContent === t);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
	}, t);
const selected = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		return c.querySelector(".mappa-node.is-selected > .mappa-text")?.textContent ?? null;
	});
/** выбрать карточку касанием (уже выбранную не трогать: второе касание — правка) */
const tapCard = async (page, t) => {
	if ((await selected(page)) === t) return;
	await tap(page, await card(page, t), t);
};
const press = async (page, key, ms = 120) => {
	await page.keyboard.press(key);
	await page.waitForTimeout(ms);
};
const mapLines = async (page) => (await text(page, MAP)).split("\n");
const hint = (page) => page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-hint")?.textContent ?? "");

const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const run = (id) => !only.length || only.includes(id);
const combo = process.env.COMBO ?? "";
const themeName = (t) => (t === "light" ? "светлая" : "тёмная");

// ── K1. Клавиатура iPad на карте: стрелки по местам, ⌘⇧↑↓, ⌘↑↓, ⇧Tab, ⌘Z / ⇧⌘Z / ⌘Y, Escape ──
for (const [device, theme] of run("K1") ? [["ipad", "light"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`K1. клавиатура на карте: стрелки, порядок, свернуть, отменить и вернуть (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	await openTab(page, MAP);
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 300);

	// ничего не выбрано — стрелка выбирает центр
	await page.evaluate(() => window.__ed().select(null));
	await page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").focus());
	await press(page, "ArrowDown");
	eq(await selected(page), "Путь", "ничего не выбрано — стрелка выбирает центр");
	await press(page, "ArrowLeft");
	eq(await selected(page), "Душа", "← от центра — ветка слева");
	await press(page, "ArrowRight");
	eq(await selected(page), "Путь", "→ от левой ветки — назад к центру");
	await press(page, "ArrowRight");
	check(["Тело", "Дух"].includes(await selected(page)), `→ от центра — ветка справа (${await selected(page)})`);

	await tapCard(page, "Тело");
	await press(page, "ArrowRight");
	eq(await selected(page), "Бокс", "→ от «Тело» — средняя из его веток");
	await press(page, "ArrowDown");
	eq(await selected(page), "Фехтование", "↓ — соседка ниже");
	await press(page, "ArrowUp");
	await press(page, "ArrowUp");
	eq(await selected(page), "Сила", "↑↑ — соседка выше и ещё выше");
	await press(page, "ArrowLeft");
	eq(await selected(page), "Тело", "← — назад к родителю");
	await press(page, "ArrowDown");
	eq(await selected(page), "Дух", "↓ от «Тело» — «Дух» под ним");

	// ⌘⇧↓ — ветка ниже среди соседей; ⌘Z — отменить; ⇧⌘Z и ⌘Y — вернуть
	await tapCard(page, "Сила");
	await press(page, "Meta+Shift+ArrowDown", 600);
	let l = await mapLines(page);
	eq(l.slice(3, 6), ["\t\t- Бокс", "\t\t- Сила", "\t\t- Фехтование"], "⌘⇧↓ — «Сила» ниже «Бокс»");
	eq(await selected(page), "Сила", "выбранной осталась «Сила»");
	await press(page, "Meta+z", 600);
	l = await mapLines(page);
	eq(l.slice(3, 6), ["\t\t- Сила", "\t\t- Бокс", "\t\t- Фехтование"], "⌘Z — как было");
	await press(page, "Meta+Shift+z", 600);
	l = await mapLines(page);
	eq(l.slice(3, 6), ["\t\t- Бокс", "\t\t- Сила", "\t\t- Фехтование"], "⇧⌘Z — вернул отменённое");
	await press(page, "Meta+z", 300);
	await press(page, "Meta+y", 600);
	l = await mapLines(page);
	eq(l.slice(3, 6), ["\t\t- Бокс", "\t\t- Сила", "\t\t- Фехтование"], "⌘Y — тоже вернуть");
	await press(page, "Meta+Shift+z", 200);
	check(/Возвращать нечего/.test(await hint(page)), `вернуть больше нечего — так и сказано (${await hint(page)})`);
	await press(page, "Meta+Shift+ArrowDown", 200);
	await press(page, "Meta+Shift+ArrowDown", 200);
	check(/Ниже некуда/.test(await hint(page)), `последняя — ниже некуда (${await hint(page)})`);
	await press(page, "Meta+Shift+ArrowUp", 600);
	l = await mapLines(page);
	eq(l.slice(3, 6), ["\t\t- Бокс", "\t\t- Сила", "\t\t- Фехтование"], "⌘⇧↑ — снова выше «Фехтование»");
	// новая правка после отмены — вернуть уже нечего
	await press(page, "Meta+z", 300);
	await press(page, "Meta+Shift+ArrowUp", 600);
	await press(page, "Meta+Shift+z", 300);
	check(/Возвращать нечего/.test(await hint(page)), "после новой правки отменённое не возвращается");

	// ⌘⇧↓ у ветки первого уровня — среди веток своей стороны: «Тело» ниже «Дух», «Душа» слева не в счёт
	await tapCard(page, "Тело");
	await press(page, "Meta+Shift+ArrowDown", 600);
	l = await mapLines(page);
	eq(
		l.filter((x) => /^\t- /.test(x)),
		["\t- Дух %%@>%%", "\t- Тело %%@>%%", "\t- Душа %%@<%%"],
		"⌘⇧↓ у «Тело» — ниже «Дух» на своей стороне",
	);
	const sides = await page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const at = (t) => [...c.querySelectorAll(".mappa-node")].find((x) => x.querySelector(":scope > .mappa-text")?.textContent === t)?.getBoundingClientRect();
		const root = at("Путь");
		return { telo: at("Тело").left > root.right, duh: at("Дух").left > root.right, tbelow: at("Тело").top > at("Дух").top };
	});
	eq(sides, { telo: true, duh: true, tbelow: true }, "на экране: обе справа, «Тело» под «Дух»");
	await press(page, "Meta+z", 600);

	// ⌘↑ — свернуть, ⌘↓ — развернуть
	await tapCard(page, "Тело");
	await press(page, "Meta+ArrowUp", 300);
	check(!(await card(page, "Бокс")), "⌘↑ — ветки «Тело» свёрнуты");
	await press(page, "Meta+ArrowUp", 300);
	check(!(await card(page, "Бокс")), "⌘↑ ещё раз — так и свёрнуто");
	await press(page, "Meta+ArrowDown", 300);
	check(!!(await card(page, "Бокс")), "⌘↓ — развёрнуто");

	// ⇧Tab у выбранной (без правки) — на уровень выше
	await tapCard(page, "Фехтование");
	await press(page, "Shift+Tab", 600);
	l = await mapLines(page);
	check(l.some((x) => /^\t- Фехтование( %%@[<>]%%)?$/.test(x)), `⇧Tab — «Фехтование» веткой первого уровня (${JSON.stringify(l)})`);
	eq(await selected(page), "Фехтование", "выбранной осталась «Фехтование»");
	await press(page, "Meta+z", 600);
	check((await mapLines(page)).includes("\t\t- Фехтование"), "⌘Z — снова под «Тело»");

	// Escape: сперва снять выбор
	await tapCard(page, "Бокс");
	await press(page, "Escape");
	eq(await selected(page), null, "Escape — выбор снят");

	// «?» — строка «Клавиатура» на iPad
	await tapButton(page, "Жесты");
	const help = await page.evaluate(() => [...document.querySelectorAll(".mappa-help-row .mappa-help-what")].map((x) => x.textContent));
	check(help.includes("Клавиатура"), `«?» на iPad — строка «Клавиатура» (${JSON.stringify(help)})`);
	await page.screenshot({ path: path.join(out, `p-k1-help-${device}-${theme}.png`) });
	await tapButton(page, "Понятно");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── K2. Клавиатура iPad на схеме и доске: стрелки, ⇧ и стрелки, Return, пробел, ⌘Z / ⇧⌘Z ──
/** узел схемы или доски по подписи: центр на экране */
const sNode = (page, t) =>
	page.evaluate((t) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const n = [...c.querySelectorAll(".mappa-sch-node, .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === t);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, t);
const sSelected = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		return c.querySelector(".mappa-sch-editor .mappa-node.is-selected .mappa-text, .mappa-sch-editor .mappa-sch-node.is-selected .mappa-text")?.textContent ?? null;
	});
const tapMode = async (page, mode) =>
	tap(
		page,
		await page.evaluate((m) => {
			const r = window.app.workspace.activeLeaf.containerEl.querySelector(`.mappa-sch-mode[data-mode="${m}"]`)?.getBoundingClientRect();
			return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
		}, mode),
		mode,
	);
const focusViewport = (page) => page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport")?.focus());

for (const [device, theme] of run("K2") ? [["ipad", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`K2. клавиатура на схеме и доске: стрелки, сдвиг, Return, пробел (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	await openTab(page, SCHEMA);
	await tapButton(page, "Вся схема на экране");
	await settle(page, 200);
	await tapMode(page, "select");
	await tap(page, await sNode(page, "Кетер"), "Кетер");
	eq(await sSelected(page), "Кетер", "касание выбирает «Кетер»");
	await press(page, "ArrowDown");
	eq(await sSelected(page), "Тиферет", "↓ — «Тиферет» под ним");
	await press(page, "ArrowUp");
	await press(page, "ArrowRight");
	eq(await sSelected(page), "Хокма", "↑ и → — «Хокма» справа");
	await press(page, "ArrowLeft");
	await press(page, "ArrowLeft");
	eq(await sSelected(page), "Бина", "←← — через «Кетер» к «Бине»");

	// ⇧ и стрелки — сдвиг на шаг сетки; подряд — одна отмена
	await press(page, "Shift+ArrowLeft", 80);
	await press(page, "Shift+ArrowLeft", 80);
	await press(page, "Shift+ArrowUp", 600);
	let t = await text(page, SCHEMA);
	check(t.includes("- Бина %%@-240,130%%"), `⇧←←↑ — «Бина» на два шага левее и шаг выше (${JSON.stringify(t)})`);
	eq(await sSelected(page), "Бина", "выбранной осталась «Бина»");
	await press(page, "Meta+z", 600);
	t = await text(page, SCHEMA);
	check(t.includes("- Бина %%@-220,140%%"), "⌘Z — весь сдвиг отменён одним разом");
	await press(page, "Meta+Shift+z", 600);
	t = await text(page, SCHEMA);
	check(t.includes("- Бина %%@-240,130%%"), "⇧⌘Z — сдвиг вернулся");

	// пробел — подпись; Return — свойства (открывать нечего)
	await press(page, "Space", 200);
	check(await page.evaluate(() => !!document.querySelector(".mappa-sch-editor .mappa-input")), "пробел — правка подписи");
	await page.keyboard.type("а");
	await press(page, "Escape", 600);
	t = await text(page, SCHEMA);
	check(/- Бина ?а %%@-240,130%%/.test(t) || t.includes("- а %%@-240,130%%"), `правка записана (${JSON.stringify(t)})`);
	await focusViewport(page);
	await press(page, "Enter", 300);
	check(await page.evaluate(() => !!document.querySelector(".mappa-map-view .mappa-sch-sheet")), "Return у простого узла — «Свойства»");
	await press(page, "Escape", 200);
	check(await page.evaluate(() => !document.querySelector(".mappa-map-view .mappa-sch-sheet")), "Escape — свойства закрыты");

	// «Смотреть»: ⇧ и стрелки не двигают
	await tapMode(page, "look");
	await focusViewport(page);
	await press(page, "Shift+ArrowRight", 300);
	check(/Сдвигать — в «Выборе»/.test(await hint(page)), `в «Смотреть» сдвиг не делается — так и сказано (${await hint(page)})`);

	// доска: стрелки и сдвиг так же
	await openTab(page, BOARD);
	await tapButton(page, "Вся доска на экране");
	await settle(page, 200);
	await tapMode(page, "select");
	await tap(page, await sNode(page, "Чтение"), "Чтение");
	await press(page, "ArrowRight");
	eq(await sSelected(page), "Письмо", "доска: → — «Письмо» справа");
	await press(page, "ArrowLeft");
	await press(page, "ArrowDown");
	eq(await sSelected(page), "Счёт", "доска: ← и ↓ — «Счёт» внизу");
	await press(page, "Shift+ArrowRight", 600);
	t = await text(page, BOARD);
	check(/- Счёт %%@10,240%%/.test(t), `доска: ⇧→ — на шаг правее (${JSON.stringify(t)})`);
	await press(page, "Meta+z", 600);
	check((await text(page, BOARD)).includes("- Счёт %%@0,240%%"), "доска: ⌘Z — на месте");
	await page.screenshot({ path: path.join(out, `p-k2-board-${device}-${theme}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── P1. Панель у выбранной карточки не закрывает соседей (столбик плотный — панель сбоку) ──
const WEEK = `${DIR}/Седмица.md`;
const WEEK_TEXT = ["%% карта %%", "- Седмица", "\t- Дни %%@>%%", ...["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"].map((d) => `\t\t- ${d}`), "\t- Свет %%@<%%", ""].join("\n");
/** панель у выбранной и карточки, которые она задевает */
const barCover = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const bar = c.querySelector(".mappa-selbar");
		if (!bar || bar.style.display === "none") return null;
		const b = bar.getBoundingClientRect();
		const hit = [...c.querySelectorAll(".mappa-node")]
			.filter((n) => !n.classList.contains("is-selected"))
			.filter((n) => {
				const r = n.getBoundingClientRect();
				return r.width && Math.min(b.right, r.right) - Math.max(b.left, r.left) > 1 && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 1;
			})
			.map((n) => n.querySelector(":scope > .mappa-text")?.textContent);
		return { side: bar.dataset.side, hit };
	});
for (const [device, theme] of run("P1") ? [["ipad", "light"], ["ipad", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`P1. панель у выбранной не закрывает соседей (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme, { ...VAULT, [WEEK]: WEEK_TEXT });
	await openTab(page, WEEK);
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 300);
	for (const day of ["Четверг", "Вторник", "Суббота"]) {
		await tapCard(page, day);
		await settle(page, 200);
		const b = await barCover(page);
		check(!!b, `«${day}» выбран — панель видна`);
		eq(b?.hit, [], `панель у «${day}» не закрывает соседей (встала: ${b?.side})`);
	}
	await page.screenshot({ path: path.join(out, `p-p1-dense-${device}-${theme}.png`) });
	// просторно — как раньше, над карточкой
	await tapCard(page, "Свет");
	await settle(page, 200);
	const b = await barCover(page);
	eq([b?.side, b?.hit], ["above", []], "у одинокой карточки панель над ней, как раньше");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── E1. «Выгрузить»: лист форматов; Markdown, OPML, XMind (и обратно импортом), PDF, PNG ──
const FILES = "06 Other/Archive/Files";
const fileBytes = (page, p) => page.evaluate((p) => {
	const b = window.app.vault.binary.get(p);
	return b ? [...b] : null;
}, p);
const activePath = (page) => page.evaluate(() => window.app.workspace.activeLeaf?.view?.file?.path ?? window.app.workspace.activeLeaf?.getViewState().state?.file ?? null);
const backToMap = (page, p) =>
	page.evaluate((p) => {
		const leaf = window.app.workspace.leaves.find((l) => l.view?.file?.path === p && l.view.getViewType() === "mappa-map");
		window.app.workspace.setActiveLeaf(leaf, { focus: true });
	}, p);
const exportItems = (page) => page.evaluate(() => [...document.querySelectorAll(".mappa-export-item .mappa-export-label")].map((x) => x.textContent));
const { unzipSync, strFromU8 } = require("fflate");
for (const [device, theme] of run("E1") ? [["ipad", "light"], ["iphone", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`E1. «Выгрузить»: Markdown, OPML, XMind, PDF, PNG (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await openTab(page, MAP);
	const EXPORT = "Выгрузить: картинка, PDF, Markdown, OPML, XMind";
	check(!(await button(page, "Сохранить картинкой (PNG)")), "вверху «Выгрузить» вместо «Картинкой»");
	await tapButton(page, EXPORT);
	eq(await exportItems(page), ["Картинкой — PNG", "PDF", "Markdown", "OPML", "XMind"], "лист «Выгрузить»: PNG, PDF, Markdown, OPML, XMind");
	await page.screenshot({ path: path.join(out, `p-e1-sheet-${tag}.png`) });
	// касание мимо листа — закрыть
	await page.touchscreen.tap(6, devices[device].viewport.height - 6);
	await settle(page, 150);
	eq(await exportItems(page), [], "касание мимо листа закрывает его");
	await tapButton(page, EXPORT);
	await press(page, "Escape");
	eq(await exportItems(page), [], "Escape закрывает лист");

	// Markdown — заметкой, сразу во вкладке
	await tapButton(page, EXPORT);
	await tapButton(page, "Markdown");
	await settle(page, 600);
	const MD = `${FILES}/Путь (карта).md`;
	eq(await text(page, MD), "# Путь\n\n- Тело\n\t- Сила\n\t- Бокс\n\t- Фехтование\n- Дух\n- Душа\n", "Markdown: заголовок и список без пометок Mappa");
	eq(await activePath(page), MD, "Markdown открыт во вкладке");
	await backToMap(page, MAP);
	await settle(page, 300);

	// OPML — файлом во вложениях, вкладка остаётся на карте
	await tapButton(page, EXPORT);
	await tapButton(page, "OPML");
	await settle(page, 500);
	const OPML = `${FILES}/Путь (карта).opml`;
	const opml = (await text(page, OPML)) || new TextDecoder().decode(Uint8Array.from((await fileBytes(page, OPML)) ?? []));
	check(opml.includes('<opml version="2.0">') && opml.includes('<outline text="Путь">') && opml.includes('<outline text="Фехтование"/>'), `OPML записан (${opml.slice(0, 120)})`);
	eq(await activePath(page), MAP, "после OPML — та же карта на экране");
	eq(await hint(page), `OPML: ${OPML}`, "внизу — где лежит файл");

	// XMind — zip с content.json; стороны — как на экране; импорт возвращает ту же карту
	await tapButton(page, EXPORT);
	await tapButton(page, "XMind");
	await settle(page, 500);
	const XM = `${FILES}/Путь (карта).xmind`;
	const xb = await fileBytes(page, XM);
	check(!!xb && xb[0] === 80 && xb[1] === 75, "XMind — zip");
	const sheet = JSON.parse(strFromU8(unzipSync(Uint8Array.from(xb ?? []))["content.json"]))[0];
	eq(
		[sheet.rootTopic.title, sheet.rootTopic.extensions[0].content[0].content, sheet.rootTopic.children.attached.map((t) => t.title)],
		["Путь", "2", ["Тело", "Дух", "Душа"]],
		"XMind: центр, две ветки справа, «Душа» слева",
	);
	await page.evaluate(async (p) => window.plugin.importFile(new File([window.app.vault.binary.get(p)], "Путь.xmind")), XM);
	await settle(page, 500);
	const back = await page.evaluate(() => window.filePaths().filter((p) => /^03 Resources\/Карты\/Путь \d+\.md$/.test(p)));
	eq(back.length, 1, `импорт выгруженного XMind — новая карта (${back})`);
	eq(
		(await text(page, back[0]))?.split("\n"),
		["%% карта %%", "- Путь", "\t- Тело %%@>%%", "\t\t- Сила", "\t\t- Бокс", "\t\t- Фехтование", "\t- Дух %%@>%%", "\t- Душа %%@<%%", ""],
		"импорт выгруженного XMind — та же карта, стороны на месте",
	);
	await page.evaluate(() => document.querySelector(".modal-container .modal-close-button, .mappa-import-report button")?.click());
	await page.evaluate(() => [...document.querySelectorAll(".modal-container")].forEach((m) => m.remove()));
	await backToMap(page, MAP);
	await settle(page, 300);

	// PDF — одна страница с картинкой карты, открыт во вкладке
	await tapButton(page, EXPORT);
	await tapButton(page, "PDF");
	await page.waitForFunction(() => /^PDF: /.test(window.app.workspace.leaves.map((l) => l.containerEl.querySelector(".mappa-hint")?.textContent ?? "").join("|").split("|").find((t) => t.startsWith("PDF")) ?? ""), null, { timeout: 15000 }).catch(() => {});
	await settle(page, 400);
	const PDF = `${FILES}/Путь (карта).pdf`;
	const pb = await fileBytes(page, PDF);
	const head = pb ? String.fromCharCode(...pb.slice(0, 8)) : "";
	eq(head, "%PDF-1.4", "PDF записан");
	const pdfText = pb ? Buffer.from(pb).toString("latin1") : "";
	check(/\/Subtype \/Image \/Width \d+ \/Height \d+/.test(pdfText) && /\/MediaBox \[0 0 [\d.]+ [\d.]+\]/.test(pdfText) && /%%EOF\n$/.test(pdfText), "PDF: страница с картинкой");
	// на стенде просмотрщика PDF нет — новая вкладка пустая (в Obsidian — сам PDF)
	eq(await page.evaluate(() => window.app.workspace.activeLeaf?.view?.getViewType()), "empty", "PDF открыт новой вкладкой");
	await backToMap(page, MAP);
	await settle(page, 300);

	// PNG — как раньше «Картинкой»
	await tapButton(page, EXPORT);
	await tapButton(page, "Картинкой — PNG");
	await page.waitForFunction((p) => !!window.app.vault.binary.get(p), `${FILES}/Путь (карта).png`, { timeout: 15000 }).catch(() => {});
	const png = await page.evaluate(() => window.fileBytes("06 Other/Archive/Files/Путь (карта).png"));
	eq(png?.head, [137, 80, 78, 71, 13, 10, 26, 10], "PNG — как раньше «Картинкой»");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── E2. «Выгрузить» у схемы и доски: картинкой и PDF ──
for (const [device, theme] of run("E2") ? [["ipad", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`E2. «Выгрузить» у схемы и доски: PNG и PDF (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	await openTab(page, SCHEMA);
	await tapButton(page, "Выгрузить: картинка, PDF");
	eq(await exportItems(page), ["Картинкой — PNG", "PDF"], "у схемы: картинкой и PDF");
	await tapButton(page, "PDF");
	await page.waitForFunction((p) => !!window.app.vault.binary.get(p), `${FILES}/Древо (схема).pdf`, { timeout: 15000 }).catch(() => {});
	eq((await page.evaluate(() => window.fileBytes("06 Other/Archive/Files/Древо (схема).pdf")))?.head.slice(0, 5), [37, 80, 68, 70, 45], "схема: «Древо (схема).pdf»");
	await openTab(page, BOARD);
	await tapButton(page, "Выгрузить: картинка, PDF");
	eq(await exportItems(page), ["Картинкой — PNG", "PDF"], "у доски: картинкой и PDF");
	await tapButton(page, "Картинкой — PNG");
	await page.waitForFunction((p) => !!window.app.vault.binary.get(p), `${FILES}/Стол (доска).png`, { timeout: 15000 }).catch(() => {});
	check(!!(await page.evaluate(() => window.fileBytes("06 Other/Archive/Files/Стол (доска).png"))), "доска: «Стол (доска).png»");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── W1. «Показ» карты: по шагам во весь экран, касания, свайп, клавиши; после — как было ──
const show = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const ed = c.querySelector(".mappa-editor");
		const bar = c.querySelector(".mappa-show-bar");
		const r = ed?.getBoundingClientRect();
		return {
			on: !!ed?.classList.contains("is-showing"),
			count: bar?.querySelector(".mappa-show-count")?.textContent ?? null,
			label: bar?.querySelector(".mappa-show-label")?.textContent ?? null,
			shown: [...c.querySelectorAll(".mappa-stage > .mappa-node:not(.is-later)")].map((n) => n.querySelector(":scope > .mappa-text")?.textContent),
			current: c.querySelector(".mappa-node.is-current > .mappa-text")?.textContent ?? null,
			top: !!c.querySelector(".mappa-top")?.offsetParent,
			full: !!r && Math.round(r.width) === window.innerWidth && Math.round(r.height) === window.innerHeight,
		};
	});
for (const [device, theme] of run("W1") ? [["ipad", "light"], ["iphone", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`W1. «Показ» карты: шаги, касания, свайп, клавиши (${device}, ${themeName(theme)})`);
	const { page, ctx, errors, cdp } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await openTab(page, MAP);
	await page.evaluate(() => window.__ed()?.fit(false));
	await settle(page, 200);
	await tapCard(page, "Дух");
	const before = await text(page, MAP);
	if (device === "ipad") await tapButton(page, "Показ: карта по шагам во весь экран");
	else {
		check(!(await button(page, "Показ: карта по шагам во весь экран")), "на iPhone «Показа» вверху нет — он в меню вкладки");
		await page.evaluate(() => window.command("show-map"));
	}
	await settle(page, 700);
	let w = await show(page);
	eq([w.on, w.full, w.top, w.count, w.label, w.shown, w.current], [true, true, false, "1 / 8", "Путь", ["Путь"], "Путь"], "«Показ»: во весь окно, без кнопок; шаг 1 — только центр");
	await page.screenshot({ path: path.join(out, `p-w1-step1-${tag}.png`) });
	await press(page, "ArrowRight", 700);
	w = await show(page);
	eq([w.count, w.label, w.shown], ["2 / 8", "Тело", ["Путь", "Тело"]], "→ — вторая мысль, она и центр");
	// касание справа — дальше
	const vp = devices[device].viewport;
	await tap(page, { x: vp.width * 0.8, y: vp.height * 0.4 }, "справа");
	await settle(page, 700);
	w = await show(page);
	eq([w.count, w.label, w.current], ["3 / 8", "Сила", "Сила"], "касание справа — дальше: «Сила»");
	const box = await card(page, "Сила");
	check(!!box && box.x > vp.width * 0.2 && box.x < vp.width * 0.8 && box.y > 40 && box.y < vp.height - 96, `текущая мысль — на экране, над панелью (${JSON.stringify(box)})`);
	await page.screenshot({ path: path.join(out, `p-w1-step3-${tag}.png`) });
	// касание слева — назад; свайп влево — дальше, вправо — назад
	await tap(page, { x: vp.width * 0.1, y: vp.height * 0.4 }, "слева");
	await settle(page, 600);
	eq((await show(page)).count, "2 / 8", "касание слева — назад");
	const swipe = async (dx) => {
		const y = vp.height * 0.45;
		const x0 = vp.width / 2 - dx / 2;
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
		for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (dx * i) / 6, y }] });
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		await settle(page, 650);
	};
	await swipe(-160);
	eq((await show(page)).count, "3 / 8", "свайп влево — дальше");
	await swipe(160);
	eq((await show(page)).count, "2 / 8", "свайп вправо — назад");
	await press(page, "End", 700);
	w = await show(page);
	eq([w.count, w.label, w.shown.length], ["8 / 8", "Вся карта", 7], "End — в конце вся карта");
	await press(page, "Home", 600);
	eq((await show(page)).count, "1 / 8", "Home — снова первый шаг");
	// «Закончить» (Escape) — как было: кнопки, все карточки, выбранная «Дух»
	if (device === "ipad") await press(page, "Escape", 400);
	else await tapButton(page, "Закончить показ");
	w = await show(page);
	eq([w.on, w.top, w.shown.length], [false, true, 7], "показ закончен — кнопки и все карточки на месте");
	eq(await selected(page), "Дух", "выбрана та же карточка, что до показа");
	eq(await text(page, MAP), before, "показ в заметку не пишет");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── W2. «Показ» доски (рядами) и схемы (по маршруту) ──
const ROUTE_SCHEMA = `${DIR}/Молния.md`;
const ROUTE_TEXT = ["%% схема %%", "%%маршруты", "Молния: ^ket ^bin ^tif", "%%", "- Кетер %%@0,0%% ^ket", "- Хокма %%@220,140%% ^cho", "- Бина %%@-220,140%% ^bin", "- Тиферет %%@0,320%% ^tif", ""].join("\n");
const sShow = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const bar = c.querySelector(".mappa-show-bar");
		return {
			on: !!c.querySelector(".mappa-editor.is-showing"),
			count: bar?.querySelector(".mappa-show-count")?.textContent ?? null,
			label: bar?.querySelector(".mappa-show-label")?.textContent ?? null,
			route: c.querySelectorAll(".mappa-sch-svg path.mappa-sch-route").length,
		};
	});
for (const [device, theme] of run("W2") ? [["ipad", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`W2. «Показ» доски и схемы с маршрутом (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme, { ...VAULT, [ROUTE_SCHEMA]: ROUTE_TEXT });
	await openTab(page, BOARD);
	await tapButton(page, "Показ: доска по шагам во весь экран");
	await settle(page, 700);
	let w = await sShow(page);
	eq([w.on, w.count, w.label], [true, "1 / 4", "Чтение"], "доска: шаг 1 — «Чтение» (сверху слева)");
	eq(await sSelected(page), "Чтение", "текущее — отмечено");
	await press(page, "ArrowRight", 650);
	eq([(await sShow(page)).label, await sSelected(page)], ["Письмо", "Письмо"], "→ — «Письмо» справа");
	await press(page, "Space", 650);
	eq((await sShow(page)).label, "Счёт", "пробел — «Счёт» в нижнем ряду");
	await press(page, "Enter", 650);
	eq([(await sShow(page)).label, await sSelected(page)], ["Вся доска", null], "Return — в конце вся доска");
	await page.screenshot({ path: path.join(out, `p-w2-board-${device}-${theme}.png`) });
	await press(page, "Escape", 400);
	eq((await sShow(page)).on, false, "Escape — показ закончен");

	await openTab(page, ROUTE_SCHEMA);
	await tapButton(page, "Показ: схема по шагам во весь экран");
	await settle(page, 700);
	w = await sShow(page);
	eq([w.count, w.label], ["1 / 4", "Кетер"], "схема с маршрутом — по маршруту: «Кетер»");
	await press(page, "ArrowRight", 650);
	w = await sShow(page);
	eq(w.label, "Бина", "дальше по маршруту — «Бина», не «Хокма»");
	check(w.route >= 1, "пройденный путь маршрута подсвечен");
	await page.screenshot({ path: path.join(out, `p-w2-route-${device}-${theme}.png`) });
	await press(page, "Escape", 400);
	w = await sShow(page);
	eq([w.on, w.route], [false, 0], "после показа маршрут не подсвечен");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nшлифовка: проверок пройдено: ${passed}, не прошло: ${failures.length}`);
if (failures.length) process.exit(1);
