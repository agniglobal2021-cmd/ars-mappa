// Проверка в Chromium на размерах iPhone и iPad: касания, клавиатура, вклейка, режим редактирования.
// Запуск: npm run e2e. Снимки — в test/e2e/out/.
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
const pageUrl = pathToFileURL(path.join(here, "page.html")).href;

const TRIA = ["- Tria prima", "\t- Сера", "\t\t- душа", "\t\t- то, что горит", "\t- Ртуть", "\t\t- дух", "\t\t- течёт и связывает", "\t- Соль", "\t\t- тело", "\t\t- остаётся после огня"].join("\n");

const devices = {
	iphone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, body: "is-mobile is-phone" },
	ipad: { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, body: "is-mobile is-tablet" },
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

async function open(device, theme = "light") {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: d.isMobile, hasTouch: d.hasTouch });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(pageUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate(() => document.fonts.ready);
	const cdp = await ctx.newCDPSession(page);
	return { page, ctx, cdp, errors };
}

/** центр узла по тексту */
async function nodeCenter(page, text) {
	return page.evaluate((t) => {
		const el = [...document.querySelectorAll(".mappa-editor .mappa-node, .mappa-figure .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === t);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
	}, text);
}

async function buttonCenter(page, label) {
	return page.evaluate((l) => {
		const b = [...document.querySelectorAll(".mappa-btn")].find((x) => (l === "" ? x.getAttribute("aria-label") === "Отменить" : x.textContent === l));
		if (!b) return null;
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled };
	}, label);
}

async function tapNode(page, text) {
	const c = await nodeCenter(page, text);
	if (!c) throw new Error(`нет узла «${text}»`);
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(60);
}

async function tapButton(page, label) {
	const c = await buttonCenter(page, label);
	if (!c) throw new Error(`нет кнопки «${label}»`);
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(60);
}

async function touch(cdp, type, points) {
	await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
}

const state = (page) =>
	page.evaluate(() => ({
		selected: document.querySelector(".mappa-editor .mappa-node.is-selected .mappa-text")?.textContent ?? null,
		editing: (() => {
			const i = document.querySelector(".mappa-input");
			return i ? getComputedStyle(i).display !== "none" : false;
		})(),
		focused: document.activeElement?.classList.contains("mappa-input") ?? false,
		value: document.querySelector(".mappa-input")?.value ?? null,
		serialized: window.editorApi ? window.serialize() : null,
		changes: window.changes.length,
		events: [...window.events],
	}));

// ── 1. вклейка в заметке ──
console.log("1. вклейка в заметке (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate((l) => window.mountFigure(l), TRIA);
	await page.waitForSelector(".mappa-figure .mappa-node");
	await page.waitForTimeout(150);
	const info = await page.evaluate(() => {
		const fig = document.querySelector(".mappa-figure");
		const box = fig.querySelector(".mappa-static");
		return {
			nodes: fig.querySelectorAll(".mappa-node").length,
			paths: fig.querySelectorAll(".mappa-links path").length,
			h: box.getBoundingClientRect().height,
			w: box.getBoundingClientRect().width,
			cap: fig.querySelector(".mappa-caption").textContent,
			rootFont: getComputedStyle(fig.querySelector(".mappa-node.is-root")).fontFamily,
		};
	});
	eq(info.nodes, 10, "все 10 мыслей на карте");
	check(info.paths >= 12, `линии нарисованы (${info.paths})`);
	check(info.h > 150 && info.h < 600, `высота вклейки разумная (${info.h})`);
	eq(info.cap, "КартаTria prima", "подпись «Карта · Tria prima»");
	check(/Ars Gothic/.test(info.rootFont), `центр готикой (${info.rootFont})`);
	await page.screenshot({ path: path.join(out, "1-figure-ipad-light.png") });
	const c = await nodeCenter(page, "Ртуть");
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(50);
	eq((await state(page)).events, ["open"], "касание вклейки открывает правку");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	const { page, ctx } = await open("iphone", "dark");
	await page.evaluate((l) => window.mountFigure(l), TRIA);
	await page.waitForSelector(".mappa-figure .mappa-node");
	await page.waitForTimeout(150);
	await page.screenshot({ path: path.join(out, "1-figure-iphone-dark.png") });
	await ctx.close();
}

// ── 2. правка: новая карта, Return, + Ветка ──
console.log("2. новая карта: печать, Return, «+ Ветка» (iPhone, светлая)");
{
	const { page, ctx, errors } = await open("iphone", "light");
	await page.evaluate(() => window.mountEditor("- Новая карта", { editRoot: true, selectRootText: true }));
	await page.waitForSelector(".mappa-editor .mappa-node");
	let s = await state(page);
	check(s.editing && s.focused, "центр сразу в правке, поле в фокусе");
	const sel = await page.evaluate(() => {
		const i = document.querySelector(".mappa-input");
		return [i.selectionStart, i.selectionEnd];
	});
	eq(sel, [0, 11], "текст центра выделен — печать заменит его");
	await page.keyboard.type("Tria prima");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Сера");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Ртуть");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Соль");
	await tapButton(page, "+ Ветка");
	s = await state(page);
	check(s.editing && s.focused, "после «+ Ветка» снова печатаем, поле не потеряло фокус");
	await page.keyboard.type("тело");
	await page.keyboard.press("Enter");
	await page.keyboard.type("остаётся после огня");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	s = await state(page);
	check(!s.editing, "Return на пустой новой мысли заканчивает правку");
	eq(s.serialized, ["- Tria prima", "\t- Сера", "\t- Ртуть", "\t- Соль", "\t\t- тело", "\t\t- остаётся после огня"], "список в заметке");
	const last = await page.evaluate(() => window.changes[window.changes.length - 1]);
	eq(last, s.serialized, "последнее, что ушло в заметку, — без пустой мысли");
	await page.screenshot({ path: path.join(out, "2-editor-iphone-light.png") });

	// касание выбирает, второе касание — правка, «Изменить»
	await tapNode(page, "Ртуть");
	s = await state(page);
	check(s.selected === "Ртуть" && !s.editing, "касание выбирает мысль");
	await tapNode(page, "Ртуть");
	s = await state(page);
	check(s.editing && s.value === "Ртуть", "второе касание — правка");
	await page.keyboard.type(" — дух");
	// касание пустого места заканчивает правку
	await page.touchscreen.tap(30, 400);
	await page.waitForTimeout(60);
	s = await state(page);
	check(!s.editing && s.serialized.includes("\t- Ртуть — дух"), "касание мимо записывает правку");

	// Tab с клавиатуры iPad: уровень вправо
	await tapNode(page, "Соль");
	await tapNode(page, "Соль");
	await page.keyboard.press("Tab");
	s = await state(page);
	check(s.serialized.includes("\t\t- Соль"), "Tab — уровень глубже");
	await page.keyboard.press("Shift+Tab");
	s = await state(page);
	check(s.serialized.includes("\t- Соль"), "Shift+Tab — уровень выше");
	await page.keyboard.press("Escape");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 3. удалить, отменить, свернуть ──
console.log("3. удалить, отменить, свернуть (iPad, тёмная)");
{
	const { page, ctx, errors } = await open("ipad", "dark");
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	await page.screenshot({ path: path.join(out, "3-editor-ipad-dark.png") });
	await tapNode(page, "Соль");
	await tapButton(page, "Удалить");
	let s = await state(page);
	check(!s.serialized.some((l) => l.includes("Соль") || l.includes("тело")), "ветка «Соль» удалена со всем, что на ней");
	await tapButton(page, "");
	s = await state(page);
	eq(s.serialized, TRIA.split("\n"), "отмена вернула ветку");
	// свернуть «Сера»
	await tapNode(page, "Сера");
	const fold = await page.evaluate(() => {
		const el = [...document.querySelectorAll(".mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "Сера");
		const r = el.querySelector(".mappa-fold").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await page.touchscreen.tap(fold.x, fold.y);
	await page.waitForTimeout(60);
	const folded = await page.evaluate(() => ({
		nodes: document.querySelectorAll(".mappa-editor .mappa-node").length,
		badge: document.querySelector(".mappa-node.is-collapsed .mappa-fold")?.textContent,
	}));
	eq(folded, { nodes: 8, badge: "+2" }, "ветка свёрнута, на ней «+2»");
	s = await state(page);
	eq(s.serialized, TRIA.split("\n"), "свёртка не трогает заметку");
	await page.screenshot({ path: path.join(out, "3-folded-ipad-dark.png") });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 4. перенос ветки долгим касанием, щипок ──
console.log("4. перенос ветки и щипок (iPad, светлая)");
{
	const { page, ctx, cdp, errors } = await open("ipad", "light");
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	const from = await nodeCenter(page, "душа");
	const to = await nodeCenter(page, "Ртуть");
	await touch(cdp, "touchStart", [from]);
	await page.waitForTimeout(550);
	const dragging = await page.evaluate(() => !!document.querySelector(".mappa-ghost"));
	check(dragging, "долгое касание поднимает ветку");
	for (let i = 1; i <= 8; i++) {
		await touch(cdp, "touchMove", [{ x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 }]);
		await page.waitForTimeout(16);
	}
	const target = await page.evaluate(() => document.querySelector(".mappa-node.is-drop-target .mappa-text")?.textContent ?? null);
	eq(target, "Ртуть", "под пальцем подсвечена «Ртуть»");
	await page.screenshot({ path: path.join(out, "4-drag-ipad-light.png") });
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(80);
	let s = await state(page);
	eq(
		s.serialized,
		["- Tria prima", "\t- Сера", "\t\t- то, что горит", "\t- Ртуть", "\t\t- дух", "\t\t- течёт и связывает", "\t\t- душа", "\t- Соль", "\t\t- тело", "\t\t- остаётся после огня"],
		"«душа» переехала к «Ртути»",
	);
	// протяжка без удержания двигает карту, а не ветку
	const before = await page.evaluate(() => document.querySelector(".mappa-editor .mappa-stage").style.transform);
	const a = await nodeCenter(page, "тело");
	await touch(cdp, "touchStart", [a]);
	for (let i = 1; i <= 6; i++) {
		await touch(cdp, "touchMove", [{ x: a.x - i * 15, y: a.y - i * 5 }]);
		await page.waitForTimeout(16);
	}
	await touch(cdp, "touchEnd", []);
	const after = await page.evaluate(() => document.querySelector(".mappa-editor .mappa-stage").style.transform);
	check(before !== after, "протяжка двигает карту");
	s = await state(page);
	check(s.serialized.includes("\t\t- тело"), "…и не трогает ветки");
	// щипок
	const scaleOf = (t) => parseFloat(/scale\(([\d.]+)\)/.exec(t)[1]);
	const s0 = scaleOf(after);
	await touch(cdp, "touchStart", [{ x: 500, y: 400 }, { x: 600, y: 400 }]);
	for (let i = 1; i <= 6; i++) {
		await touch(cdp, "touchMove", [{ x: 500 - i * 20, y: 400 }, { x: 600 + i * 20, y: 400 }]);
		await page.waitForTimeout(16);
	}
	await touch(cdp, "touchEnd", []);
	const s1 = scaleOf(await page.evaluate(() => document.querySelector(".mappa-editor .mappa-stage").style.transform));
	check(s1 > s0 * 1.5, `щипок увеличивает (${s0.toFixed(2)} → ${s1.toFixed(2)})`);
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5. ссылки, задачи, придуманный центр ──
console.log("5. источники: ссылки и задачи (iPhone, тёмная)");
{
	const { page, ctx, errors } = await open("iphone", "dark");
	const SRC = ["- [ ] [[Юнг — Психология и алхимия]]", "- [x] **Элиаде** — Кузнецы и алхимики", "- [ ] [[Нет такой]]", "\t- [Глава 3 · 42%](obsidian://ars-reader?book=abc&at=x)"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), SRC);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	const info = await page.evaluate(() => ({
		root: document.querySelector(".mappa-node.is-root .mappa-text").textContent,
		checks: document.querySelectorAll(".mappa-check").length,
		done: document.querySelectorAll(".mappa-node.is-done").length,
		unresolved: document.querySelectorAll("a.internal-link.is-unresolved").length,
	}));
	eq(info, { root: "Заметка", checks: 3, done: 1, unresolved: 1 }, "задачи, сделанное и бледная ссылка на несуществующую заметку");
	await page.screenshot({ path: path.join(out, "5-sources-iphone-dark.png") });
	// касание ссылки: первое выбирает мысль, второе открывает ссылку
	const link = await page.evaluate(() => {
		const a = document.querySelector("a.internal-link:not(.is-unresolved)");
		const r = a.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await page.touchscreen.tap(link.x, link.y);
	await page.waitForTimeout(400);
	await page.touchscreen.tap(link.x, link.y);
	await page.waitForTimeout(60);
	const s = await state(page);
	eq(s.events, ["link:in:Юнг — Психология и алхимия"], "ссылка открывается вторым касанием");
	// центр придуманный: «Изменить» недоступно
	await tapNode(page, "Заметка");
	const edit = await buttonCenter(page, "Изменить");
	check(edit.disabled, "придуманный центр не правится");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 6. режим редактирования заметки (CodeMirror 6) ──
console.log("6. режим редактирования: вклейка вместо строк, курсор показывает текст (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	const NOTE = ["Все вещи состоят из трёх начал.", "", "%% карта %%", TRIA, "", "## Три начала", "Текст после."].join("\n");
	await page.evaluate((t) => window.mountLive(t), NOTE);
	await page.waitForSelector(".mappa-widget .mappa-node");
	await page.waitForTimeout(150);
	let info = await page.evaluate(() => ({
		widgets: document.querySelectorAll(".mappa-widget").length,
		rawVisible: [...document.querySelectorAll(".cm-line")].some((l) => l.textContent.includes("%% карта %%") || l.textContent.includes("душа")),
		after: [...document.querySelectorAll(".cm-line")].some((l) => l.textContent.includes("Три начала")),
	}));
	eq(info, { widgets: 1, rawVisible: false, after: true }, "строки карты заменены вклейкой, остальной текст на месте");
	await page.screenshot({ path: path.join(out, "6-live-preview-ipad-light.png") });
	// кнопка «Показать списком»
	const btn = await page.evaluate(() => {
		const b = document.querySelector('.mappa-action[aria-label="Показать списком"]');
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await page.touchscreen.tap(btn.x, btn.y);
	await page.waitForTimeout(100);
	info = await page.evaluate(() => ({
		widgets: document.querySelectorAll(".mappa-widget").length,
		rawVisible: [...document.querySelectorAll(".cm-line")].some((l) => l.textContent.includes("душа")),
	}));
	eq(info, { widgets: 0, rawVisible: true }, "«Показать списком» открывает список текстом");
	// курсор ушёл — вклейка вернулась, с правкой
	await page.evaluate(() => {
		const v = window.live;
		v.dispatch({ changes: { from: v.state.doc.line(9).to, insert: "\n\t\t- новая мысль" } });
		v.dispatch({ selection: { anchor: v.state.doc.length } });
	});
	await page.waitForTimeout(150);
	info = await page.evaluate(() => ({
		widgets: document.querySelectorAll(".mappa-widget").length,
		hasNew: [...document.querySelectorAll(".mappa-widget .mappa-text")].some((t) => t.textContent === "новая мысль"),
	}));
	eq(info, { widgets: 1, hasNew: true }, "курсор ушёл — снова карта, уже с новой мыслью");
	// касание карты открывает правку
	const c = await nodeCenter(page, "Сера");
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(60);
	eq((await state(page)).events, ["open:0"], "касание вклейки открывает правку этой карты");
	// карта в самом начале заметки: курсор в начале без фокуса — всё равно карта
	await page.evaluate(() => window.mountLive("%% карта %%\n- Новая карта\n"));
	await page.waitForTimeout(150);
	let top = await page.evaluate(() => document.querySelectorAll(".mappa-widget").length);
	eq(top, 1, "заметка-карта открывается картой, а не текстом");
	await page.evaluate(() => window.live.focus());
	await page.waitForTimeout(80);
	top = await page.evaluate(() => document.querySelectorAll(".mappa-widget").length);
	eq(top, 0, "курсор в карте с фокусом — видно текст");
	await page.evaluate(() => window.live.contentDOM.blur());
	await page.waitForTimeout(80);
	top = await page.evaluate(() => document.querySelectorAll(".mappa-widget").length);
	eq(top, 1, "фокус ушёл — снова карта");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nпроверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
