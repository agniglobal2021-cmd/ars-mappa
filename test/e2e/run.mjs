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
fs.rmSync(out, { recursive: true, force: true });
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

/** карточка по тексту: центр и размеры на экране */
async function nodeBox(page, text) {
	return page.evaluate((t) => {
		const el = [...document.querySelectorAll(".mappa-editor .mappa-node, .mappa-figure .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === t);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
	}, text);
}

async function buttonBox(page, label) {
	return page.evaluate((l) => {
		const b = [...document.querySelectorAll(".mappa-btn")].find((x) => x.textContent === l || x.getAttribute("aria-label") === l);
		if (!b) return null;
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled };
	}, label);
}

async function handleBox(page, side) {
	return page.evaluate((s) => {
		const h = document.querySelector(`.mappa-handle[data-side="${s}"]`);
		if (!h) return null;
		const r = h.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, side);
}

/** пустое место карты рядом с точкой: подальше от карточек, «+», подсказки и краёв */
async function emptyPoint(page, near) {
	return page.evaluate(([nx, ny]) => {
		const vp = document.querySelector(".mappa-viewport").getBoundingClientRect();
		const blocks = [...document.querySelectorAll(".mappa-editor .mappa-node, .mappa-handle, .mappa-hint")]
			.map((e) => e.getBoundingClientRect())
			.filter((r) => r.width > 0 && r.height > 0);
		const m = 36;
		let best = null;
		let bd = Infinity;
		for (let y = vp.top + 70; y < vp.bottom - 70; y += 8)
			for (let x = vp.left + 70; x < vp.right - 70; x += 8) {
				if (blocks.some((r) => x > r.left - m && x < r.right + m && y > r.top - m && y < r.bottom + m)) continue;
				const dd = Math.hypot(x - nx, y - ny);
				if (dd < bd) {
					bd = dd;
					best = { x, y };
				}
			}
		return best;
	}, [near.x, near.y]);
}

async function tapNode(page, text) {
	const c = await nodeBox(page, text);
	if (!c) throw new Error(`нет карточки «${text}»`);
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(60);
}

/** вся карта на экране, как после щипка: на iPhone карта открывается крупно (0.4.1), часть за краем */
async function showAll(page, min = 0) {
	await page.evaluate((m) => {
		const e = window.session?.editor ?? window.editorApi;
		if (!e) return;
		e.fit(false);
		// не мельче m — как раньше открывалась карта (у крошечных карточек «i» ложится на середину)
		if (e.scale < m) {
			e.scale = m;
			e.centerOn(e.doc.root);
		}
	}, min);
	await page.waitForTimeout(50);
}

async function tapButton(page, label) {
	const c = await buttonBox(page, label);
	if (!c) throw new Error(`нет кнопки «${label}»`);
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(60);
}

async function touch(cdp, type, points) {
	await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
}

/** провести пальцем от точки к точке (палец остаётся на экране) */
async function slide(page, cdp, from, to, steps = 10) {
	await touch(cdp, "touchStart", [from]);
	for (let i = 1; i <= steps; i++) {
		await touch(cdp, "touchMove", [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
		await page.waitForTimeout(16);
	}
}

/** все «+» целиком на экране карты */
const handlesOnScreen = (page) =>
	page.evaluate(() => {
		const vp = document.querySelector(".mappa-viewport").getBoundingClientRect();
		const hs = [...document.querySelectorAll(".mappa-handle")].map((h) => h.getBoundingClientRect());
		return hs.length > 0 && hs.every((r) => r.left >= vp.left && r.right <= vp.right && r.top >= vp.top && r.bottom <= vp.bottom);
	});

const stageTransform = (page) => page.evaluate(() => document.querySelector(".mappa-editor .mappa-stage").style.transform);

const state = (page) =>
	page.evaluate(() => ({
		selected: document.querySelector(".mappa-editor .mappa-node.is-selected .mappa-text")?.textContent ?? null,
		editing: !!document.querySelector(".mappa-input"),
		focused: document.activeElement?.classList.contains("mappa-input") ?? false,
		value: document.querySelector(".mappa-input")?.textContent ?? null,
		serialized: window.editorApi ? window.serialize() : null,
		handles: [...document.querySelectorAll(".mappa-handle")].map((h) => h.dataset.side),
		events: [...window.events],
	}));

// ── 1. вклейка в заметке ──
console.log("1. вклейка в заметке: карточки в обе стороны (iPad, светлая)");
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
			cap: fig.querySelector(".mappa-caption").textContent,
			rootFont: getComputedStyle(fig.querySelector(".mappa-node.is-root")).fontFamily,
		};
	});
	eq(info.nodes, 10, "все 10 мыслей на карте");
	eq(info.paths, 9, "по ветке на каждую мысль");
	check(info.h > 150 && info.h < 520, `высота вклейки разумная (${info.h})`);
	eq(info.cap, "КартаTria prima", "подпись «Карта · Tria prima»");
	check(/Ars Gothic/.test(info.rootFont), `центр готикой (${info.rootFont})`);
	const root = await nodeBox(page, "Tria prima");
	const [sera, rtut, sol, telo] = await Promise.all(["Сера", "Ртуть", "Соль", "тело"].map((t) => nodeBox(page, t)));
	check(sera.x > root.x && rtut.x > root.x && sol.x < root.x && telo.x < sol.x, "две ветки справа, одна слева, внуки уходят в свою сторону");
	await page.screenshot({ path: path.join(out, "1-figure-ipad-light.png") });
	await page.touchscreen.tap(rtut.x, rtut.y);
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

// ── 2. новая карта: печать, Return, + Ветка, Выровнять ──
console.log("2. новая карта: печать, Return, «+ Ветка», «Выровнять» (iPhone, светлая)");
{
	const { page, ctx, errors } = await open("iphone", "light");
	await page.evaluate(() => window.mountEditor("- Новая карта", { editRoot: true, selectRootText: true }));
	await page.waitForSelector(".mappa-editor .mappa-node");
	let s = await state(page);
	check(s.editing && s.focused, "центр сразу в правке, поле в фокусе");
	const sel = await page.evaluate(() => document.getSelection().toString());
	eq(sel, "Новая карта", "текст центра выделен — печать заменит его");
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
	eq(
		s.serialized,
		["- Tria prima", "\t- Сера %%@>%%", "\t- Ртуть %%@>%%", "\t- Соль %%@>%%", "\t\t- тело", "\t\t- остаётся после огня"],
		"Return кладёт мысли столбиком на ту же сторону",
	);
	const last = await page.evaluate(() => window.changes[window.changes.length - 1]);
	eq(last, s.serialized, "последнее, что ушло в заметку, — без пустой мысли");
	check(await handlesOnScreen(page), "после правки «+» у выбранной карточки на экране");
	await page.screenshot({ path: path.join(out, "2-chain-iphone-light.png") });

	await tapButton(page, "Выровнять и показать всю карту");
	s = await state(page);
	eq(s.serialized, ["- Tria prima", "\t- Сера", "\t- Ртуть", "\t- Соль", "\t\t- тело", "\t\t- остаётся после огня"], "«Выровнять» убирает стороны — ветки делятся поровну");
	const sol = await nodeBox(page, "Соль");
	const root = await nodeBox(page, "Tria prima");
	check(sol.x < root.x, "после «Выровнять» «Соль» слева от центра");
	check(await handlesOnScreen(page), "вся карта на экране вместе с «+» выбранной карточки");
	await page.screenshot({ path: path.join(out, "2-aligned-iphone-light.png") });

	// касание выбирает, у выбранной — «+», второе касание — правка
	await tapNode(page, "Ртуть");
	s = await state(page);
	check(s.selected === "Ртуть" && !s.editing, "касание выбирает карточку");
	eq(s.handles, ["right"], "у выбранной карточки справа «+»");
	await tapNode(page, "Ртуть");
	s = await state(page);
	check(s.editing && s.value === "Ртуть", "второе касание — правка");
	await page.keyboard.type(" — дух");
	const empty = await emptyPoint(page, { x: 0, y: 0 });
	await page.touchscreen.tap(empty.x, empty.y);
	await page.waitForTimeout(60);
	s = await state(page);
	check(!s.editing && s.serialized.includes("\t- Ртуть — дух"), "касание мимо записывает правку");

	// Tab с клавиатуры iPad
	await tapNode(page, "тело");
	await tapNode(page, "тело");
	await page.keyboard.press("Shift+Tab");
	s = await state(page);
	check(s.serialized.includes("\t- тело %%@<%%"), "Shift+Tab — ветка первого уровня, на той же стороне");
	await page.keyboard.press("Tab");
	s = await state(page);
	check(s.serialized.includes("\t\t- тело"), "Tab — снова уровень глубже");
	await page.keyboard.press("Escape");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 3. «+» у карточек и двойное касание ──
console.log("3. «+» по бокам и двойное касание пустого места (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	let s = await state(page);
	eq(s.handles, ["right", "left"], "у центра «+» справа и слева");
	const left = await handleBox(page, "left");
	await page.touchscreen.tap(left.x, left.y);
	await page.waitForTimeout(80);
	s = await state(page);
	check(s.editing && s.focused, "«+» слева — новая карточка сразу в правке");
	await page.keyboard.type("Меркурий");
	await page.keyboard.press("Escape");
	s = await state(page);
	eq(
		s.serialized,
		["- Tria prima", "\t- Сера %%@>%%", "\t\t- душа", "\t\t- то, что горит", "\t- Ртуть %%@>%%", "\t\t- дух", "\t\t- течёт и связывает", "\t- Соль %%@<%%", "\t\t- тело", "\t\t- остаётся после огня", "\t- Меркурий %%@<%%"],
		"новая ветка слева, остальные не перепрыгнули",
	);
	const merc = await nodeBox(page, "Меркурий");
	const root = await nodeBox(page, "Tria prima");
	check(merc.x < root.x, "«Меркурий» слева от центра");

	// у карточки глубже — один «+» со своей стороны
	await tapNode(page, "тело");
	s = await state(page);
	eq(s.handles, ["left"], "у карточки слева «+» тоже слева");
	await page.screenshot({ path: path.join(out, "3-handles-ipad-light.png") });
	const h = await handleBox(page, "left");
	await page.touchscreen.tap(h.x, h.y);
	await page.waitForTimeout(80);
	await page.keyboard.type("кость");
	await page.keyboard.press("Escape");
	s = await state(page);
	check(s.serialized.includes("\t\t\t- кость"), "«+» у «тело» — мысль от неё");

	// двойное касание пустого места — новая карточка там
	const spot = await emptyPoint(page, { x: 980, y: 640 });
	await page.touchscreen.tap(spot.x, spot.y);
	await page.waitForTimeout(120);
	await page.touchscreen.tap(spot.x, spot.y);
	await page.waitForTimeout(120);
	s = await state(page);
	check(s.editing, "двойное касание пустого места — новая карточка в правке");
	await page.keyboard.type("Азот");
	await page.keyboard.press("Escape");
	s = await state(page);
	const azot = s.serialized.find((l) => l.includes("Азот"));
	check(!!azot && /^\t- Азот %%@-?\d+,-?\d+%%$/.test(azot), `«Азот» записан вместе с местом (${azot})`);
	const box = await nodeBox(page, "Азот");
	check(Math.abs(box.x - spot.x) < 4 && Math.abs(box.y - spot.y) < 4, "карточка там, где коснулись");
	await page.screenshot({ path: path.join(out, "3-double-tap-ipad-light.png") });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 4. удалить, отменить, свернуть ──
console.log("4. удалить, отменить, свернуть (iPad, тёмная)");
{
	const { page, ctx, errors } = await open("ipad", "dark");
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	await page.screenshot({ path: path.join(out, "4-editor-ipad-dark.png") });
	await tapNode(page, "Соль");
	await tapButton(page, "Удалить");
	let s = await state(page);
	check(!s.serialized.some((l) => l.includes("Соль") || l.includes("тело")), "ветка «Соль» удалена со всем, что на ней");
	const [r4, rt4] = await Promise.all([nodeBox(page, "Tria prima"), nodeBox(page, "Ртуть")]);
	check(rt4.x > r4.x, "остальные ветки не перепрыгнули на освободившуюся сторону");
	await tapButton(page, "Отменить");
	s = await state(page);
	eq(s.serialized, TRIA.split("\n"), "отмена вернула ветку");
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
	await page.screenshot({ path: path.join(out, "4-folded-ipad-dark.png") });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5. тянуть карточки ──
console.log("5. тянуть карточки: в пустое место, на карточку, в колонку; карта и щипок (iPad, светлая)");
{
	const { page, ctx, cdp, errors } = await open("ipad", "light");
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);

	// в пустое место: карточка остаётся там, её ветка едет с ней
	const telo = await nodeBox(page, "тело");
	const target = { x: telo.x - 60, y: telo.y + 150 };
	await slide(page, cdp, telo, target);
	const live = await page.evaluate(() => ({
		dragging: document.querySelector(".mappa-node.is-dragging .mappa-text")?.textContent ?? null,
		hint: document.querySelector(".mappa-hint").textContent,
	}));
	check(live.dragging === "тело" && live.hint.startsWith("На карточку"), "карточка едет за пальцем сразу, без удержания");
	await page.screenshot({ path: path.join(out, "5-drag-free-ipad-light.png") });
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(80);
	let s = await state(page);
	const teloLine = s.serialized.find((l) => l.includes("тело"));
	check(/^\t\t- тело %%@-?\d+,-?\d+%%$/.test(teloLine), `в пустом месте — место записано (${teloLine})`);
	const after = await nodeBox(page, "тело");
	check(Math.abs(after.x - target.x) < 4 && Math.abs(after.y - target.y) < 4, "карточка осталась под пальцем");

	// на другую карточку — стала её веткой
	const dusha = await nodeBox(page, "душа");
	const rtut = await nodeBox(page, "Ртуть");
	await slide(page, cdp, dusha, rtut);
	const tgt = await page.evaluate(() => document.querySelector(".mappa-node.is-drop-target .mappa-text")?.textContent ?? null);
	eq(tgt, "Ртуть", "под пальцем подсвечена «Ртуть»");
	await page.screenshot({ path: path.join(out, "5-drag-onto-ipad-light.png") });
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(80);
	s = await state(page);
	const iR = s.serialized.indexOf("\t- Ртуть");
	eq(s.serialized.slice(iR, iR + 4), ["\t- Ртуть", "\t\t- дух", "\t\t- течёт и связывает", "\t\t- душа"], "«душа» переехала к «Ртути»");

	// в колонку соседей — встала по порядку
	const sera = await nodeBox(page, "Сера");
	const rt = await nodeBox(page, "Ртуть");
	await slide(page, cdp, sera, { x: sera.x, y: rt.y + rt.h + 30 });
	const line = await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-drop-line")).display);
	eq(line, "block", "видно черту, где встанет карточка");
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(80);
	s = await state(page);
	eq(
		s.serialized.filter((l) => /^\t- /.test(l)),
		["\t- Ртуть %%@>%%", "\t- Сера %%@>%%", "\t- Соль %%@<%%"],
		"«Сера» встала под «Ртуть», стороны записаны, ничего не перепрыгнуло",
	);
	const sera2 = await nodeBox(page, "Сера");
	const rt2 = await nodeBox(page, "Ртуть");
	check(sera2.y > rt2.y && Math.abs(sera2.x - sera.x) < 30, "и на экране «Сера» под «Ртутью»");

	// по пустому месту — двигается карта
	const before = await stageTransform(page);
	const p0 = await emptyPoint(page, { x: 1080, y: 160 });
	await slide(page, cdp, p0, { x: p0.x - 100, y: p0.y + 60 }, 6);
	await touch(cdp, "touchEnd", []);
	const moved = await stageTransform(page);
	check(before !== moved, "протяжка по пустому месту двигает карту");
	const s2 = await state(page);
	eq(s2.serialized, s.serialized, "…и не трогает карточки");

	// щипок
	const scaleOf = (t) => parseFloat(/scale\(([\d.]+)\)/.exec(t)[1]);
	const s0 = scaleOf(moved);
	await touch(cdp, "touchStart", [
		{ x: 500, y: 500 },
		{ x: 600, y: 500 },
	]);
	for (let i = 1; i <= 6; i++) {
		await touch(cdp, "touchMove", [
			{ x: 500 - i * 20, y: 500 },
			{ x: 600 + i * 20, y: 500 },
		]);
		await page.waitForTimeout(16);
	}
	await touch(cdp, "touchEnd", []);
	const s1 = scaleOf(await stageTransform(page));
	check(s1 > s0 * 1.5, `щипок увеличивает (${s0.toFixed(2)} → ${s1.toFixed(2)})`);
	eq((await state(page)).serialized, s.serialized, "щипок не трогает карточки");

	// отмена переноса
	await tapButton(page, "Отменить");
	s = await state(page);
	eq(s.serialized.filter((l) => /^\t- /.test(l)), ["\t- Сера", "\t- Ртуть", "\t- Соль"], "отмена вернула порядок");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 6. ссылки, задачи, придуманный центр ──
console.log("6. источники: ссылки и задачи (iPhone, тёмная)");
{
	const { page, ctx, errors } = await open("iphone", "dark");
	const SRC = ["- [ ] [[Юнг — Психология и алхимия]]", "- [x] **Элиаде** — Кузнецы и алхимики", "- [ ] [[Нет такой]]", "\t- [Глава 3 · 42%](obsidian://ars-reader?book=abc&at=x)"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), SRC);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	await showAll(page);
	const info = await page.evaluate(() => ({
		root: document.querySelector(".mappa-node.is-root .mappa-text").textContent,
		checks: document.querySelectorAll(".mappa-check").length,
		done: document.querySelectorAll(".mappa-node.is-done").length,
		unresolved: document.querySelectorAll("a.internal-link.is-unresolved").length,
	}));
	eq(info, { root: "Заметка", checks: 3, done: 1, unresolved: 1 }, "задачи, сделанное и бледная ссылка на несуществующую заметку");
	await page.screenshot({ path: path.join(out, "6-sources-iphone-dark.png") });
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
	await tapNode(page, "Заметка");
	const edit = await buttonBox(page, "Изменить");
	check(edit.disabled, "придуманный центр не правится");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 7. режим редактирования заметки (CodeMirror 6) ──
console.log("7. режим редактирования: вклейка вместо строк, текст только по кнопке (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	const NOTE = ["Все вещи состоят из трёх начал.", "", "%% карта %%", TRIA, "", "## Три начала", "Текст после."].join("\n");
	await page.evaluate((t) => window.mountLive(t), NOTE);
	await page.waitForSelector(".mappa-widget .mappa-node");
	await page.waitForTimeout(150);
	const count = () => page.evaluate(() => document.querySelectorAll(".mappa-widget").length);
	const rawVisible = () => page.evaluate(() => [...document.querySelectorAll(".cm-line")].some((l) => l.textContent.includes("душа")));
	eq([await count(), await rawVisible()], [1, false], "строки карты заменены вклейкой");
	await page.screenshot({ path: path.join(out, "7-live-preview-ipad-light.png") });

	// курсор в списке (так его ставит iPad при касании рядом) — карта остаётся картой
	await page.evaluate(() => {
		const v = window.live;
		v.focus();
		v.dispatch({ selection: { anchor: v.state.doc.line(5).to } });
	});
	await page.waitForTimeout(80);
	eq([await count(), await rawVisible()], [1, false], "курсор в карте не раскрывает текст");

	// касание карты — правка
	const c = await nodeBox(page, "Сера");
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(60);
	eq((await state(page)).events, ["open:0"], "касание вклейки открывает правку этой карты");

	// кнопка «Показать списком»
	const btn = await page.evaluate(() => {
		const b = document.querySelector('.mappa-action[aria-label="Показать списком"]');
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await page.touchscreen.tap(btn.x, btn.y);
	await page.waitForTimeout(100);
	eq([await count(), await rawVisible()], [0, true], "«Показать списком» открывает список текстом");
	eq((await state(page)).events, ["open:0"], "…и не открывает правку");

	// печать в списке — он остаётся текстом; курсор ушёл — снова карта, уже с новой мыслью
	await page.evaluate(() => {
		const v = window.live;
		const at = v.state.doc.line(9).to;
		v.dispatch({ changes: { from: at, insert: "\n\t\t- новая мысль" }, selection: { anchor: at + 15 } });
	});
	await page.waitForTimeout(60);
	eq(await count(), 0, "пока печатаю в списке — он текстом");
	await page.evaluate(() => window.live.dispatch({ selection: { anchor: window.live.state.doc.length } }));
	await page.waitForTimeout(150);
	const hasNew = await page.evaluate(() => [...document.querySelectorAll(".mappa-widget .mappa-text")].some((t) => t.textContent === "новая мысль"));
	eq([await count(), hasNew], [1, true], "курсор ушёл — снова карта, уже с новой мыслью");

	// заметка, которая начинается с карты
	await page.evaluate(() => window.mountLive("%% карта %%\n- Новая карта\n"));
	await page.waitForTimeout(150);
	eq(await count(), 1, "заметка-карта открывается картой");
	await page.evaluate(() => window.live.focus());
	await page.waitForTimeout(80);
	eq(await count(), 1, "фокус с курсором в начале заметки — всё равно карта");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 8. двери между деревьями ──
const NOTES = {
	"Путь воина": ["- Путь воина", "\t- Дух", "\t\t- молитва", "\t- Душа", "\t\t- воля", "\t- Тело", "\t\t- Боевые искусства", "\t\t\t- [[Фехтование]]", "\t\t\t- Бокс", "\t\t\t- Стрельба", "\t\t\t\t- лицензия", "\t\t\t\t- тир по субботам", "\t\t- сон и еда"],
	"Фехтование": ["- Фехтование", "\t- Лихтенауэр", "\t\t- пять ударов", "\t- Мейер", "\t- Тренировки"],
	"Герметизм": ["- Герметизм", "\t- Изумрудная скрижаль", "\t- Дисциплина тела", "\t\t- [[Фехтование]] как молитва"],
};

const tree = (page) =>
	page.evaluate(() => ({
		title: document.querySelector(".mappa-editor .mappa-title")?.textContent ?? null,
		crumbs: [...document.querySelectorAll(".mappa-editor .mappa-crumb")].map((b) => b.textContent),
		entrancesLabel: document.querySelector(".mappa-entrances")?.style.display === "none" ? null : document.querySelector(".mappa-entrances-label")?.textContent ?? null,
		entrances: [...document.querySelectorAll(".mappa-entrance")].map((b) => b.textContent),
		doors: [...document.querySelectorAll(".mappa-editor .mappa-node.is-door")].map((n) => `${n.querySelector(".mappa-text").textContent}:${n.querySelector(".mappa-door").textContent}`),
		selected: document.querySelector(".mappa-editor .mappa-node.is-selected .mappa-text")?.textContent ?? null,
		treeBtn: [...document.querySelectorAll(".mappa-btn")].find((b) => b.classList.contains("mappa-tree-btn"))?.textContent ?? null,
		editors: document.querySelectorAll(".mappa-editor").length,
	}));

async function tapSel(page, sel) {
	const c = await page.evaluate((q) => {
		const e = typeof q === "string" ? document.querySelector(q) : null;
		if (!e) return null;
		const r = e.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, sel);
	if (!c) throw new Error(`нет ${sel}`);
	await page.touchscreen.tap(c.x, c.y);
}

async function tapText(page, sel, text) {
	const c = await page.evaluate(([q, t]) => {
		const e = [...document.querySelectorAll(q)].find((x) => x.textContent === t);
		if (!e) return null;
		const r = e.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, [sel, text]);
	if (!c) throw new Error(`нет «${text}» (${sel})`);
	await page.touchscreen.tap(c.x, c.y);
}

console.log("8. двери: войти в древо, путь назад, вырастить ветку (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate((n) => (window.notes = JSON.parse(JSON.stringify(n))), NOTES);
	await page.evaluate(() => window.mountSession("Путь воина"));
	await page.waitForSelector(".mappa-editor .mappa-node.is-door");
	await page.waitForTimeout(100);
	let t = await tree(page);
	eq(t.doors, ["Фехтование:5"], "ссылка на древо — дверь с числом мыслей за ней");
	eq([t.title, t.crumbs, t.entrancesLabel], ["Путь воина", [], null], "в корневом древе нет пути и входов");
	await page.screenshot({ path: path.join(out, "8-doors-ipad-light.png") });

	// значок колоды — сразу внутрь
	await tapSel(page, ".mappa-editor .mappa-node.is-door .mappa-door");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Фехтование");
	await page.waitForTimeout(80);
	t = await tree(page);
	eq(t.crumbs, ["Путь воина", "Тело", "Боевые искусства"], "путь сверху: древо и мысли до двери");
	eq([t.entrancesLabel, t.entrances], ["Ещё входит в", ["Герметизм"]], "видно, из какого ещё древа сюда ведёт дверь");
	eq(t.editors, 1, "на экране одно древо");
	await page.screenshot({ path: path.join(out, "8-inside-ipad-light.png") });

	// мысль в этом древе пишется в его заметку
	await tapNode(page, "Мейер");
	const h = await handleBox(page, (await nodeBox(page, "Мейер")).x > (await nodeBox(page, "Фехтование")).x ? "right" : "left");
	await page.touchscreen.tap(h.x, h.y);
	await page.waitForTimeout(60);
	await page.keyboard.type("Йоахим");
	await tapText(page, ".mappa-crumb", "Тело");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Путь воина");
	await page.waitForTimeout(80);
	const notes = await page.evaluate(() => window.notes);
	check(notes["Фехтование"].includes("\t\t- Йоахим"), "новая мысль записана в заметку «Фехтование»");
	t = await tree(page);
	eq([t.selected, t.crumbs], ["Тело", []], "звено «Тело» — назад, выбрана эта мысль");
	eq(t.doors, ["Фехтование:6"], "у двери уже 6 мыслей");

	// вырастить ветку в отдельное древо
	await tapNode(page, "Стрельба");
	eq((await tree(page)).treeBtn, "В древо", "у обычной карточки — «В древо»");
	await tapButton(page, "В древо");
	await page.waitForFunction(() => document.querySelectorAll(".mappa-editor .mappa-node.is-door").length === 2);
	await page.waitForTimeout(80);
	const grown = await page.evaluate(() => ({ note: window.notes["Стрельба"], list: window.serialize() }));
	eq(grown.note, ["- Стрельба", "\t- лицензия", "\t- тир по субботам"], "ветка ушла в свою заметку со всем, что на ней");
	check(grown.list.includes("\t\t\t- [[Стрельба]]") && !grown.list.some((l) => l.includes("лицензия")), "карточка стала ссылкой-дверью, ветки на ней нет");
	t = await tree(page);
	eq([t.selected, t.treeBtn], ["Стрельба", "Войти"], "у двери кнопка «Войти»");
	await page.screenshot({ path: path.join(out, "8-grown-ipad-light.png") });

	// отмена возвращает ветку и убирает заметку
	await tapButton(page, "Отменить");
	await page.waitForTimeout(450);
	const undone = await page.evaluate(() => ({ note: window.notes["Стрельба"] ?? null, list: window.serialize(), events: window.events }));
	check(undone.note === null && undone.events.includes("ungrow:Стрельба"), "отмена убирает созданную заметку");
	check(undone.list.includes("\t\t\t\t- лицензия"), "…и возвращает ветку на место");

	// войти через «Войти», выйти по входу из другого древа
	await tapNode(page, "Фехтование");
	await tapButton(page, "Войти");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Фехтование");
	await tapText(page, ".mappa-entrance", "Герметизм");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Герметизм");
	await page.waitForTimeout(80);
	t = await tree(page);
	eq([t.selected, t.crumbs], ["Фехтование как молитва", []], "вход ведёт в то древо, к его двери; путь начинается заново");
	// ссылка-дверь в выбранной карточке — тоже внутрь, а не закрыть карту
	const link = await page.evaluate(() => {
		const a = document.querySelector(".mappa-editor .mappa-node.is-selected a.internal-link");
		const r = a.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await page.touchscreen.tap(link.x, link.y);
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Фехтование");
	await page.waitForTimeout(80);
	t = await tree(page);
	eq(t.crumbs, ["Герметизм", "Дисциплина тела"], "ссылка-дверь ведёт внутрь, путь — через «Дисциплина тела»");
	check(!(await page.evaluate(() => window.events.some((e) => e.startsWith("link:")))), "карта не закрылась ради ссылки");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

console.log("8б. двери на iPhone (тёмная): путь сверху в узком окне");
{
	const { page, ctx, errors } = await open("iphone", "dark");
	await page.evaluate((n) => (window.notes = JSON.parse(JSON.stringify(n))), NOTES);
	await page.evaluate(() => window.mountSession("Путь воина", { selectPath: [2, 0, 0] }));
	await page.waitForSelector(".mappa-editor .mappa-node.is-door.is-selected");
	await page.waitForTimeout(100);
	const vis = await page.evaluate(() => {
		const n = document.querySelector(".mappa-editor .mappa-node.is-selected").getBoundingClientRect();
		const vp = document.querySelector(".mappa-viewport").getBoundingClientRect();
		return n.left >= vp.left && n.right <= vp.right && n.top >= vp.top && n.bottom <= vp.bottom;
	});
	check(vis, "открылось на выбранной двери — она на экране");
	const bottom = await page.evaluate(() => {
		const bar = document.querySelector(".mappa-bottom").getBoundingClientRect();
		return [...document.querySelectorAll(".mappa-bottom .mappa-btn")].every((b) => {
			const r = b.getBoundingClientRect();
			return r.left >= bar.left && r.right <= bar.right && b.scrollWidth <= b.clientWidth + 1;
		});
	});
	check(bottom, "все кнопки внизу помещаются на iPhone");
	await page.screenshot({ path: path.join(out, "8-door-iphone-dark.png") });
	await tapButton(page, "Войти");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Фехтование");
	await page.waitForTimeout(100);
	const head = await page.evaluate(() => {
		const title = document.querySelector(".mappa-editor .mappa-title").getBoundingClientRect();
		const done = [...document.querySelectorAll(".mappa-top .mappa-btn")].map((b) => b.getBoundingClientRect());
		const top = document.querySelector(".mappa-top").getBoundingClientRect();
		return { titleW: title.width, overlap: done.some((r) => r.left < title.right && r.right > title.left), fits: done.every((r) => r.right <= top.right + 1) };
	});
	check(head.titleW > 40 && !head.overlap && head.fits, `путь и название помещаются в узкую шапку (${JSON.stringify(head)})`);
	await page.screenshot({ path: path.join(out, "8-inside-iphone-dark.png") });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 9. дашборд «Карты» ──
const BOARD_NOTES = {
	...NOTES,
	"Заметка о сере": ["- Сера", "\t- горит", "\t- душа вещи"],
};

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`9. дашборд «Карты» (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, cdp, errors } = await open(device, theme);
	await page.evaluate((n) => (window.notes = JSON.parse(JSON.stringify(n))), BOARD_NOTES);
	await page.evaluate(() => window.mountBoard());
	await page.waitForSelector(".mappa-tile .mappa-node");
	await page.waitForTimeout(200);
	const info = await page.evaluate(() => ({
		tiles: [...document.querySelectorAll(".mappa-tile")].map((t) => t.querySelector(".mappa-tile-title").textContent),
		chips: [...document.querySelectorAll(".mappa-chip")].map((c) => c.textContent),
		from: [...document.querySelectorAll(".mappa-tile")].find((t) => t.querySelector(".mappa-tile-title").textContent === "Фехтование").querySelector(".mappa-tile-from").textContent,
		count: document.querySelector(".mappa-board-count").textContent,
		thumbsInside: [...document.querySelectorAll(".mappa-tile-thumb")].every((th) => {
			const r = th.getBoundingClientRect();
			return [...th.querySelectorAll(".mappa-node")].every((n) => {
				const b = n.getBoundingClientRect();
				return b.left >= r.left - 1 && b.right <= r.right + 1 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1;
			});
		}),
		doorsInThumbs: document.querySelectorAll(".mappa-tile .mappa-node.is-door").length,
	}));
	eq(info.tiles, ["Путь воина", "Фехтование", "Герметизм", "Сера"], "все карты, свежие сверху");
	eq(info.chips, ["Все4", "Деревья2", "Ветви1", "В заметках1"], "деревья, ветви и карты в заметках");
	check(info.from.includes("«Путь воина»") && info.from.includes("«Герметизм»"), `у ветви видно, из каких деревьев в неё ведут двери (${info.from})`);
	eq(info.count, "4 карты", "сколько карт");
	check(info.thumbsInside, "миниатюры целиком в своих рамках");
	eq(info.doorsInThumbs, 2, "двери видны и на миниатюрах");
	await page.screenshot({ path: path.join(out, `9-board-${device}-${theme}.png`) });

	// поиск по мыслям: нашлась карта, касание открывает её на этой мысли
	await page.fill(".mappa-board-search", "лихтен");
	await page.waitForTimeout(80);
	const found = await page.evaluate(() => [...document.querySelectorAll(".mappa-tile")].map((t) => [t.querySelector(".mappa-tile-title").textContent, t.querySelector(".mappa-tile-found").textContent]));
	eq(found, [["Фехтование", "нашлось: Лихтенауэр"]], "поиск находит мысль внутри карты");
	if (device === "ipad") await page.screenshot({ path: path.join(out, `9-board-search-${device}-${theme}.png`) });
	await tapSel(page, ".mappa-tile");
	await page.waitForTimeout(60);
	eq(await page.evaluate(() => window.events), ["open:Фехтование:0"], "карта открывается на найденной мысли");

	await page.fill(".mappa-board-search", "");
	await tapText(page, ".mappa-chip", "Ветви1");
	await page.waitForTimeout(60);
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-tile-title")].map((t) => t.textContent)), ["Фехтование"], "«Ветви» — деревья, в которые ведут двери");
	await tapText(page, ".mappa-chip", "Все4");
	await page.waitForTimeout(60);
	// долгое касание — меню, а не открыть
	const tile = await page.evaluate(() => {
		const r = document.querySelector(".mappa-tile-thumb").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await page.evaluate(() => (window.events = []));
	await touch(cdp, "touchStart", [tile]);
	await page.waitForTimeout(700);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(100);
	eq(await page.evaluate(() => window.events), ["menu:Путь воина"], "долгое касание — меню, карта не открывается");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 10. старый styles.css на устройстве ──
console.log("10. на устройстве остался старый styles.css — плагин ставит свои стили (iPad, тёмная)");
{
	const oldCss = fs.readFileSync(path.join(here, "fixtures/styles-0.1.0.css"), "utf8");
	const newCss = fs.readFileSync(path.join(here, "../../styles.css"), "utf8");
	for (const [label, css, want] of [
		["старый файл", oldCss, "styles.css устарел — стоят встроенные"],
		["файла нет", null, "styles.css не загружен — стоят встроенные"],
		["свежий файл", newCss, "из styles.css, свежие"],
	]) {
		const { page, ctx, errors } = await open("ipad", "dark");
		const state = await page.evaluate((c) => window.styleGuard(c), css);
		eq(state, want, `${label}: ${want}`);
		await page.evaluate(() => window.mountEditor("- Новая карта\n\t- Сера\n\t- Ртуть\n\t- Соль"));
		await page.waitForTimeout(150);
		const look = await page.evaluate(() => {
			const n = document.querySelector(".mappa-node.is-l1");
			const h = document.querySelector(".mappa-handle");
			const cs = getComputedStyle(n);
			return { card: cs.borderTopStyle === "solid" && cs.backgroundColor !== "rgba(0, 0, 0, 0)", handleAbs: h ? getComputedStyle(h).position === "absolute" : false, styles: document.querySelectorAll("style").length };
		});
		check(look.card && look.handleAbs, `${label}: карточки и «+» как в 0.3 (${JSON.stringify(look)})`);
		if (label === "старый файл") await page.screenshot({ path: path.join(out, "10-old-css-fixed-ipad-dark.png") });
		eq(errors, [], `${label}: без ошибок в консоли`);
		await ctx.close();
	}
}

// ── 11. настоящий плагин на классах «как в Obsidian» ──
const appUrl = pathToFileURL(path.join(here, "app/page.html")).href;
const VAULT = {
	"03 Resources/Карты/Путь воина.md": "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Боевые искусства\n\t\t\t- [[Фехтование]]\n\t\t\t- Бокс\n\t- Дух\n",
	"03 Resources/Карты/Фехтование.md": "%% карта %%\n- Фехтование\n\t- Мейер\n\t- Лихтенауэр\n",
	"Сера.md": "# Сера\n\nТекст.\n\n%% карта %%\n- горит\n- душа вещи\n",
};
for (const [device, theme] of [
	["ipad", "dark"],
	["iphone", "light"],
]) {
	console.log(`11. настоящий плагин: дашборд, новая карта, карта с дашборда (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), VAULT);
	eq(await page.evaluate(() => window.ownFields()), { MapModal: ["mappa"], ImportReport: ["mappa"], MapView: ["mappa"], MapsView: ["mappa"] }, "у окон и вкладок Mappa нет своих полей с именами, как у Obsidian");

	// дашборд с левой панели
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-tile .mappa-node", { timeout: 5000 }).catch(() => {});
	await page.waitForTimeout(200);
	const board = await page.evaluate(() => {
		const b = document.querySelector(".mappa-board");
		const r = b?.getBoundingClientRect();
		return {
			visible: !!r && r.width > 100 && r.height > 100 && !!b.closest(".workspace-leaf")?.isConnected,
			tiles: [...document.querySelectorAll(".mappa-tile-title")].map((t) => t.textContent),
			note: window.fileText("01 Permanent Notes/010 Карты.md"),
		};
	});
	check(board.visible, "дашборд виден на вкладке");
	eq([...board.tiles].sort(), ["Путь воина", "Сера", "Фехтование"], "на дашборде все три карты");
	check((board.note ?? "").startsWith("```base"), "заметка-дашборд создана с базой для жизни без плагина");
	await page.screenshot({ path: path.join(out, `11-board-real-${device}-${theme}.png`) });

	// касание миниатюры отдельной карты — она открывается во вкладке, сразу картой
	await tapText(page, ".mappa-tile-title", "Путь воина");
	await page.waitForSelector(".mappa-map-view .mappa-editor", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(150);
	const tabEd = await page.evaluate(() => ({
		tab: !!document.querySelector(".workspace-leaf-content[data-type='mappa-map'] .mappa-map-view .mappa-editor"),
		modal: !!document.querySelector(".mappa-modal"),
		root: document.querySelector(".mappa-map-view .mappa-node.is-root .mappa-text")?.textContent ?? null,
		doors: document.querySelectorAll(".mappa-map-view .mappa-node.is-door").length,
		done: [...document.querySelectorAll(".mappa-map-view .mappa-btn")].some((b) => b.textContent === "Готово"),
	}));
	eq(tabEd, { tab: true, modal: false, root: "Путь воина", doors: 1, done: false }, "отдельная карта открывается во вкладке правкой карты, без «Готово»");
	await page.screenshot({ path: path.join(out, `11-map-tab-${device}-${theme}.png`) });

	// правка во вкладке ложится в заметку
	await tapNode(page, "Дух");
	await tapNode(page, "Дух");
	await page.keyboard.type(" и душа");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(600);
	const saved = await page.evaluate(() => window.fileText("03 Resources/Карты/Путь воина.md"));
	check(/\t- Дух и душа( %%@[<>]%%)?\n/.test(saved), `правка во вкладке записана в заметку (${JSON.stringify(saved)})`);

	// заметку поменяли снаружи (синхронизация) — карта перечитывается
	await page.evaluate(async () => {
		const f = window.app.vault.getAbstractFileByPath("03 Resources/Карты/Путь воина.md");
		const t = window.fileText(f.path);
		await window.app.vault.modify(f, t.replace(/(\t- Дух и душа[^\n]*\n)/, "$1\t\t- Слово\n"));
		window.app.workspace.getLeavesOfType("mappa-map")[0].view.setViewData(window.fileText(f.path), false);
	});
	await page.waitForTimeout(300);
	check(!!(await nodeBox(page, "Слово")), "изменение с другого устройства видно на карте");

	// «Открыть как заметку»
	await page.evaluate(async () => {
		const leaf = window.app.workspace.getLeavesOfType("mappa-map")[0];
		await window.plugin.openMapNoteAsText(leaf, leaf.view.file);
	});
	await page.waitForTimeout(150);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType()), "markdown", "«Открыть как заметку» показывает заметку");

	// карта внутри заметки с текстом — правкой поверх
	await page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-maps")[0]));
	await page.waitForTimeout(200);
	await tapText(page, ".mappa-tile-title", "Сера");
	await page.waitForSelector(".mappa-modal .mappa-editor", { timeout: 3000 }).catch(() => {});
	eq(await page.evaluate(() => document.querySelector(".mappa-modal .mappa-node.is-root .mappa-text")?.textContent ?? null), "Сера", "карта внутри заметки открывается правкой поверх");
	await tapButton(page, "Готово");
	await page.waitForTimeout(150);
	check(!(await page.evaluate(() => !!document.querySelector(".mappa-modal"))), "«Готово» закрывает правку");

	// «Новая карта» с левой панели: сразу правка центра, после «Готово» — карта во вкладке
	await page.evaluate(() => window.ribbon("Новая карта"));
	await page.waitForTimeout(150);
	const fresh = await page.evaluate(() => ({
		modal: !!document.querySelector(".mappa-modal .mappa-editor"),
		focused: document.activeElement?.classList.contains("mappa-input") ?? false,
	}));
	eq(fresh, { modal: true, focused: true }, "«Новая карта» сразу открывает правку центра");
	await page.keyboard.type("Стрельба");
	await page.waitForTimeout(450);
	await tapButton(page, "Готово");
	await page.waitForTimeout(600);
	const after = await page.evaluate(() => ({
		paths: window.filePaths(),
		text: window.fileText("03 Resources/Карты/Стрельба.md"),
		tab: window.app.workspace.activeLeaf.view.getViewType(),
		tabFile: window.app.workspace.activeLeaf.view.file?.path ?? null,
	}));
	check(after.paths.includes("03 Resources/Карты/Стрельба.md") && !after.paths.some((p) => /Новая карта/.test(p)), `новая карта стала заметкой «Стрельба» (${after.paths.join(", ")})`);
	eq(after.text, "%% карта %%\n- Стрельба\n", "в заметке — центр карты");
	eq([after.tab, after.tabFile], ["mappa-map", "03 Resources/Карты/Стрельба.md"], "после «Готово» новая карта открыта во вкладке картой");

	// нетронутая новая карта не остаётся
	await page.evaluate(() => window.ribbon("Новая карта"));
	await page.waitForTimeout(150);
	await tapButton(page, "Готово");
	await page.waitForTimeout(500);
	const untouched = await page.evaluate(() => window.filePaths());
	check(!untouched.some((p) => /Новая карта/.test(p)), "нетронутая новая карта удаляется");

	// дашборд узнал о новой карте
	await page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-maps")[0]));
	await page.waitForTimeout(700);
	const tiles2 = await page.evaluate(() => [...document.querySelectorAll(".mappa-tile-title")].map((t) => t.textContent));
	check(tiles2.includes("Стрельба"), `новая карта появилась на дашборде (${tiles2.join(", ")})`);

	await page.evaluate(() => window.command("check-dashboard"));
	const note = await page.evaluate(() => window.notices[window.notices.length - 1]);
	check(/стили: styles\.css не загружен — стоят встроенные/.test(note) && /доска: \d+×\d+/.test(note), `«Проверить дашборд» видит доску и стили (${note.replace(/\n/g, " | ")})`);
	check(!errors.some((e) => /Failed to open view/.test(e)), "вкладки открываются без ошибок");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 12. ввод: печать прямо в карточке, со стилями полей Obsidian для мобильных и темой Ars Memoria ──
// Было (0.3.3): поле поверх карточки получало рамку и фон от темы, текст уходил на вторую строку,
// и видно было только последние буквы. Проверяем, что всё напечатанное видно в карточке целиком.
const mobileForms = path.join(here, "fixtures/obsidian-mobile-forms.css");
/** всё ли напечатанное видно: ничего не прокручено и не обрезано, поле — сам текст карточки */
const typingView = (page) =>
	page.evaluate(() => {
		const f = document.querySelector(".mappa-input");
		if (!f) return null;
		const card = f.closest(".mappa-node");
		const fr = f.getBoundingClientRect();
		const cr = card.getBoundingClientRect();
		const cs = getComputedStyle(f);
		return {
			value: f.textContent,
			inCard: !!card && card.classList.contains("is-editing"),
			clipped: f.scrollHeight > f.clientHeight + 1 || f.scrollWidth > f.clientWidth + 1,
			inside: fr.left >= cr.left - 0.5 && fr.right <= cr.right + 0.5 && fr.top >= cr.top - 0.5 && fr.bottom <= cr.bottom + 0.5,
			border: cs.borderTopWidth,
			bg: cs.backgroundColor,
		};
	});
for (const [device, theme, tab] of [
	["ipad", "light", false],
	["ipad", "dark", true],
	["iphone", "light", true],
	["iphone", "dark", false],
]) {
	console.log(`12. ввод: весь текст виден, пока печатаю (${device}, ${theme === "light" ? "светлая" : "тёмная"}, ${tab ? "вкладка" : "окно"})`);
	const { page, ctx, errors } = await open(device, theme);
	await page.addStyleTag({ path: mobileForms });
	await page.evaluate(([l, t]) => window.mountEditor(l, { tab: t }), [TRIA, tab]);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	if (device === "iphone") await showAll(page);
	await tapNode(page, "дух");
	await tapNode(page, "дух");
	let v = await typingView(page);
	check(!!v && v.inCard && v.value === "дух" && !v.clipped && v.inside, `правка — в самой карточке, текст виден целиком (${JSON.stringify(v)})`);
	eq([v?.border, v?.bg], ["0px", "rgba(0, 0, 0, 0)"], "у текста в правке нет рамки и фона поля");
	const typed = " течёт и связывает всё на свете";
	const bad = [];
	for (const ch of typed) {
		await page.keyboard.type(ch);
		const now = await typingView(page);
		if (!now || now.clipped || !now.inside) bad.push(`${JSON.stringify(now?.value)}: ${JSON.stringify(now)}`);
	}
	v = await typingView(page);
	eq(v?.value, "дух" + typed, "напечатанное встаёт по порядку, курсор не прыгает");
	check(bad.length === 0, `после каждой буквы весь текст виден (${bad.slice(0, 2).join(" | ")})`);
	await page.screenshot({ path: path.join(out, `12-typing-${device}-${theme}-${tab ? "tab" : "modal"}.png`) });
	await page.keyboard.press("Escape");
	let s = await state(page);
	check(!s.editing && s.serialized.includes("\t\t- дух" + typed), "правка записана в список");
	const card = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-text")].some((t) => t.textContent === "дух течёт и связывает всё на свете" && !t.isContentEditable));
	check(card, "после правки карточка снова обычная, с тем же текстом");

	// новая мысль, начатая с пробела, и длинная — растёт вместе с текстом
	await tapNode(page, "Сера");
	const h = await handleBox(page, (await nodeBox(page, "Сера")).x > (await nodeBox(page, "Tria prima")).x ? "right" : "left");
	await page.touchscreen.tap(h.x, h.y);
	await page.waitForTimeout(80);
	v = await typingView(page);
	check(!!v && v.value === "" && v.inCard, "новая мысль — пустая карточка в правке");
	const long = " пусть будет длинная мысль на несколько строк карточки";
	for (const ch of long) await page.keyboard.type(ch);
	v = await typingView(page);
	eq(v?.value, long, "новая мысль с пробела — буквы по порядку");
	const lines = await page.evaluate(() => {
		const f = document.querySelector(".mappa-input");
		return Math.round(f.offsetHeight / parseFloat(getComputedStyle(f).lineHeight));
	});
	check(lines >= 2 && !v.clipped && v.inside, `длинная мысль переносится, карточка растёт вместе с ней (${lines} строки)`);
	await page.keyboard.press("Enter");
	s = await state(page);
	check(s.editing && s.value === "" && s.serialized.some((l) => l.includes("пусть будет длинная мысль")), "Return — следующая мысль, длинная записана");
	await page.keyboard.press("Escape");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 13. оформление: панель «Оформить», стили, цвета, линии, пояснения, области ──
/** кнопка панели «Оформить» по надписи или подписи для чтения с экрана */
async function tapFmt(page, label) {
	const c = await page.evaluate((l) => {
		const b = [...document.querySelectorAll(".mappa-fmt-cat, .mappa-fmt-opt")].find((x) => x.textContent.trim() === l || x.getAttribute("aria-label") === l || x.title === l);
		if (!b) return null;
		b.scrollIntoView({ inline: "center", block: "nearest" });
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled };
	}, label);
	if (!c) throw new Error(`нет кнопки «${label}» в панели «Оформить»`);
	await page.touchscreen.tap(c.x, c.y);
	await page.waitForTimeout(70);
}
async function fmtCat(page, name) {
	await tapFmt(page, (await page.evaluate(() => document.querySelector(".mappa-fmt-cat").textContent.trim())));
	await tapFmt(page, name);
}
/** выбрать карточку: сначала снять выбор касанием пустого места — на iPhone «+» выбранной карточки
 *  стоит вплотную к соседям, и касание соседа попало бы в «+» */
async function pick(page, text) {
	const e = await emptyPoint(page, { x: 0, y: 0 });
	await page.touchscreen.tap(e.x, e.y);
	await page.waitForTimeout(420);
	await tapNode(page, text);
}
const cardOf = (page, text) =>
	page.evaluate((t) => {
		const el = [...document.querySelectorAll(".mappa-editor .mappa-node, .mappa-figure .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === t);
		if (!el) return null;
		const cs = getComputedStyle(el);
		return { cls: el.className, shape: el.dataset.shape ?? null, icon: el.querySelector(".mappa-icon")?.dataset.icon ?? null, bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, tone: el.style.getPropertyValue("--mappa-tone") };
	}, text);

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`13. оформление: стиль, цвет, линия, текст, пояснение, область (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await open(device, theme);
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	if (device === "iphone") await showAll(page, 0.5);
	await pick(page, "Сера");
	await tapButton(page, "Оформить");
	const row = await page.evaluate(() => {
		const f = document.querySelector(".mappa-format");
		const r = f.getBoundingClientRect();
		const tops = [...f.querySelectorAll(".mappa-fmt-cat, .mappa-fmt-opt")].map((b) => Math.round(b.getBoundingClientRect().top));
		return { visible: r.height > 0, h: r.height, oneLine: new Set(tops).size === 1, pressed: document.querySelector(".mappa-format-btn").getAttribute("aria-pressed") };
	});
	check(row.visible && row.oneLine && row.h < 60 && row.pressed === "true", `панель «Оформить» — один тонкий ряд (${JSON.stringify(row)})`);
	if (device === "iphone") {
		const scrolls = await page.evaluate(() => {
			const o = document.querySelector(".mappa-fmt-opts");
			return o.scrollWidth > o.clientWidth;
		});
		check(scrolls, "на iPhone ряд листается, а не переносится");
	}

	// стиль одним касанием
	await tapFmt(page, "Стиль «Вопрос»");
	let s = await state(page);
	eq(s.serialized[1], "\t- Сера %%@стиль:Вопрос%%", "«Стиль → Вопрос» — пометка рядом с мыслью");
	let c = await cardOf(page, "Сера");
	check(c.cls.includes("has-tone") && c.shape === "oval" && c.icon === "вопрос", `карточка стала «Вопросом»: цвет, овал, значок (${JSON.stringify(c)})`);
	const dashed = await page.evaluate(() => document.querySelectorAll('.mappa-editor .mappa-links path[data-pattern="dash"]').length);
	eq(dashed, 3, "у ветки «Вопроса» линии пунктиром — к ней и ко всему на ней");

	// свой цвет поверх стиля, потом «Обновить стиль» — перекрасились все с этим стилем
	await fmtCat(page, "Цвет");
	await tapFmt(page, "лазурь");
	s = await state(page);
	eq(s.serialized[1], "\t- Сера %%@стиль:Вопрос цвет:лазурь%%", "свой цвет поверх стиля");
	await pick(page, "Соль");
	await fmtCat(page, "Стиль");
	await tapFmt(page, "Стиль «Вопрос»");
	await pick(page, "Сера");
	await tapFmt(page, "Обновить «Вопрос»");
	s = await state(page);
	eq(s.serialized.slice(0, 5), ["%%стили", "Вопрос: цвет:лазурь форма:овал значок:вопрос линия:пунктир", "%%", "- Tria prima", "\t- Сера %%@стиль:Вопрос%%"], "«Обновить «Вопрос»» — стиль описан в начале карты, у мысли только имя стиля");
	const blue = await page.evaluate(() => ["Сера", "Соль"].map((t) => [...document.querySelectorAll(".mappa-editor .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === t).style.getPropertyValue("--mappa-tone")));
	eq(blue, ["var(--mappa-t-blue)", "var(--mappa-t-blue)"], "обе карточки со стилем перекрасились");

	// линия, текст
	await pick(page, "Ртуть");
	await fmtCat(page, "Линия");
	await tapFmt(page, "Точки");
	await tapFmt(page, "Толще");
	await fmtCat(page, "Текст");
	await tapFmt(page, "Жирный");
	s = await state(page);
	check(s.serialized.includes("\t- **Ртуть** %%@линия:точки,толстая%%"), `точки и толще у ветки, жирный текстом Markdown (${s.serialized.find((l) => l.includes("Ртуть"))})`);
	const dots = await page.evaluate(() => document.querySelectorAll('.mappa-editor .mappa-links path[data-pattern="dot"]').length);
	eq(dots, 3, "точками — линия к «Ртути» и к её веткам");

	// пояснение: наклейка без линии, сворачивается в «i»
	const paths0 = await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-links path:not(.mappa-note-line)").length);
	await pick(page, "Соль");
	await fmtCat(page, "Пояснение");
	await tapFmt(page, "＋ Пояснение");
	s = await state(page);
	check(s.editing && s.focused, "«＋ Пояснение» — сразу печатать");
	await page.keyboard.type("остаётся, когда огонь погас");
	await page.keyboard.press("Escape");
	s = await state(page);
	const iSol = s.serialized.findIndex((l) => l.startsWith("\t- Соль"));
	eq(s.serialized[iSol + 1], "\t\t- остаётся, когда огонь погас %%@пояснение%%", "пояснение — подпункт с пометкой, первым под мыслью");
	const note = await page.evaluate(() => {
		const n = [...document.querySelectorAll(".mappa-editor .mappa-node.is-note")][0];
		const sol = [...document.querySelectorAll(".mappa-editor .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === "Соль");
		const a = n.getBoundingClientRect();
		const b = sol.getBoundingClientRect();
		return { below: a.top >= b.bottom - 1, near: a.top - b.bottom < 20, paths: document.querySelectorAll(".mappa-editor .mappa-links path:not(.mappa-note-line)").length, threads: document.querySelectorAll(".mappa-editor .mappa-links path.mappa-note-line").length };
	});
	check(note.below && note.near, "наклейка висит под своей карточкой");
	// 0.4.2: к пояснению — тонкая пунктирная нить, а не линия ветки
	eq([note.paths, note.threads], [paths0, 1], "к наклейке нет линии ветки, только пунктирная нить");
	// после Escape пояснение выбрано: «i» под ним сворачивает
	await tapSel(page, ".mappa-editor .mappa-node.is-note .mappa-note-fold");
	await page.waitForTimeout(80);
	s = await state(page);
	check(s.serialized[iSol + 1].endsWith("%%@пояснение:свёрнуто%%"), "«i» у пояснения сворачивает его — и это записано");
	const folded = await page.evaluate(() => ({ notes: document.querySelectorAll(".mappa-editor .mappa-node.is-note").length, badge: !!document.querySelector(".mappa-editor .mappa-note-badge") }));
	eq(folded, { notes: 0, badge: true }, "свёрнутое пояснение — значок «i» у карточки");
	await tapSel(page, ".mappa-editor .mappa-note-badge");
	await page.waitForTimeout(80);
	eq(await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-node.is-note").length), 1, "касание «i» разворачивает пояснение");

	// область под веткой с подписью
	await pick(page, "Сера");
	await fmtCat(page, "Область");
	await tapFmt(page, "Область: охра");
	await tapFmt(page, "Подпись…");
	await page.keyboard.type("Огонь");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(80);
	s = await state(page);
	eq(s.serialized.find((l) => l.startsWith("\t- Сера")), "\t- Сера %%@стиль:Вопрос область:охра«Огонь»%%", "область с подписью — пометкой у мысли");
	const area = await page.evaluate(() => {
		const a = document.querySelector(".mappa-editor .mappa-area");
		const r = a.getBoundingClientRect();
		const inside = ["Сера", "душа", "то, что горит"].every((t) => {
			const n = [...document.querySelectorAll(".mappa-editor .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === t).getBoundingClientRect();
			return n.left >= r.left && n.right <= r.right && n.top >= r.top && n.bottom <= r.bottom;
		});
		const others = [...document.querySelectorAll(".mappa-editor .mappa-node")].filter((x) => !["Сера", "душа", "то, что горит"].includes(x.querySelector(".mappa-text")?.textContent)).every((x) => {
			const n = x.getBoundingClientRect();
			return n.right <= r.left || n.left >= r.right || n.bottom <= r.top || n.top >= r.bottom;
		});
		return { label: a.querySelector(".mappa-area-label")?.textContent, inside, others };
	});
	eq(area, { label: "Огонь", inside: true, others: true }, "область — под всей веткой «Сера» и не накрывает соседей");
	await page.screenshot({ path: path.join(out, `13-format-${device}-${theme}.png`) });
	await tapButton(page, "Отменить");
	s = await state(page);
	eq(s.serialized.find((l) => l.startsWith("\t- Сера")), "\t- Сера %%@стиль:Вопрос область:охра%%", "«Отменить» снимает последнее оформление");
	await tapButton(page, "Оформить");
	eq(await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-format")).display), "none", "повторное касание «Оформить» прячет панель");

	// та же карта во вклейке (режим чтения и редактирования заметки)
	const list = (await state(page)).serialized.join("\n");
	await page.evaluate((l) => window.mountFigure(l), list);
	await page.waitForSelector(".mappa-figure .mappa-node");
	await page.waitForTimeout(150);
	const fig = await page.evaluate(() => ({
		tones: document.querySelectorAll(".mappa-figure .mappa-node.has-tone").length,
		notes: document.querySelectorAll(".mappa-figure .mappa-node.is-note").length,
		areas: document.querySelectorAll(".mappa-figure .mappa-area").length,
		dots: document.querySelectorAll('.mappa-figure .mappa-links path[data-pattern="dot"]').length,
		strong: !!document.querySelector(".mappa-figure .mappa-node strong"),
		inside: (() => {
			const box = document.querySelector(".mappa-static").getBoundingClientRect();
			return [...document.querySelectorAll(".mappa-figure .mappa-node, .mappa-figure .mappa-area")].every((n) => {
				const r = n.getBoundingClientRect();
				return r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
			});
		})(),
	}));
	eq(fig, { tones: 2, notes: 1, areas: 1, dots: 3, strong: true, inside: true }, "во вклейке то же оформление, всё в рамке");
	await page.screenshot({ path: path.join(out, `13-figure-${device}-${theme}.png`) });

	// режим редактирования заметки: стили и пометки — внутри вклейки, текстом их не видно
	await page.evaluate((l) => window.mountLive(["Текст до.", "", "%% карта %%", l, "", "Текст после."].join("\n")), list);
	await page.waitForSelector(".mappa-widget .mappa-node");
	await page.waitForTimeout(150);
	const live = await page.evaluate(() => ({
		widgets: document.querySelectorAll(".mappa-widget").length,
		raw: [...document.querySelectorAll(".cm-line")].some((l) => /%%стили|%%@/.test(l.textContent)),
		tones: document.querySelectorAll(".mappa-widget .mappa-node.has-tone").length,
		area: !!document.querySelector(".mappa-widget .mappa-area"),
	}));
	eq(live, { widgets: 1, raw: false, tones: 2, area: true }, "в режиме редактирования — та же карта, пометок и стилей текстом не видно");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 14. импорт карты: кнопка на дашборде, выбор файла, новая карта, отчёт о пропущенном ──
const { zipSync, strToU8 } = require(path.join(here, "../../node_modules/fflate"));
const XMIND = zipSync({
	"content.json": strToU8(
		JSON.stringify([
			{
				id: "s1",
				rootTopic: {
					id: "r",
					title: "Фехтование",
					children: {
						attached: [
							{ id: "a", title: "Лихтенауэр", notes: { plain: { content: "пять тайных ударов" } }, style: { properties: { "svg:fill": "#E74C3C" } }, markers: [{ markerId: "symbol-question" }] },
							{ id: "b", title: "Мейер", href: "https://example.org/meyer", children: { attached: [{ id: "b1", title: "1570" }] } },
						],
						detached: [{ id: "f", title: "Где взять меч" }],
					},
				},
				relationships: [{ id: "rel" }],
			},
		]),
	),
});
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`14. импорт карты из XMind (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), VAULT);
	check(await page.evaluate(() => !!window.app.commands.get("import-map")), "есть команда «Импорт карты»");
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-board-import", { timeout: 5000 });
	const btn = await page.evaluate(() => {
		const b = document.querySelector(".mappa-board-import");
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: b.textContent, fits: b.scrollWidth <= b.clientWidth + 1 };
	});
	check(btn.text === "Импорт карты" && btn.fits, `на дашборде кнопка «Импорт карты» (${JSON.stringify(btn)})`);
	await page.screenshot({ path: path.join(out, `14-board-import-${device}-${theme}.png`) });
	const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 3000 }), page.touchscreen.tap(btn.x, btn.y)]);
	check(!chooser.isMultiple(), "касание открывает выбор одного файла");
	await chooser.setFiles({ name: "Фехтование.xmind", mimeType: "application/octet-stream", buffer: Buffer.from(XMIND) });
	await page.waitForSelector(".mappa-import-report", { timeout: 5000 }).catch(() => {});
	const rep = await page.evaluate(() => ({
		title: document.querySelector(".mappa-import-report .modal-title")?.textContent ?? null,
		items: [...document.querySelectorAll(".mappa-import-report li")].map((li) => li.textContent),
		note: window.fileText("03 Resources/Карты/Фехтование 2.md"),
		inputs: document.querySelectorAll('input[type="file"]').length,
	}));
	eq(rep.title, "Импорт карты", "после выбора файла — окно с отчётом");
	eq(rep.items, ["стрелки между темами — 1", "свободные темы без родителя — 1: «Где взять меч»"], "в отчёте — что не перенесено");
	eq(
		rep.note,
		"%% карта %%\n- Фехтование\n\t- Лихтенауэр %%@цвет:киноварь значок:вопрос%%\n\t\t- пять тайных ударов %%@пояснение%%\n\t- [Мейер](https://example.org/meyer)\n\t\t- 1570\n",
		"новая карта в папке карт (имя по центру, «Фехтование» уже было — «Фехтование 2»)",
	);
	eq(rep.inputs, 0, "поле выбора файла убрано");
	await page.screenshot({ path: path.join(out, `14-import-report-${device}-${theme}.png`) });
	await tapText(page, ".mappa-import-report button", "Открыть карту");
	await page.waitForSelector(".mappa-map-view .mappa-editor", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(150);
	const opened = await page.evaluate(() => ({
		file: window.app.workspace.activeLeaf.view.file?.path ?? null,
		root: document.querySelector(".mappa-map-view .mappa-node.is-root .mappa-text")?.textContent ?? null,
		note: !!document.querySelector(".mappa-map-view .mappa-node.is-note"),
		tone: !!document.querySelector(".mappa-map-view .mappa-node.has-tone"),
	}));
	eq(opened, { file: "03 Resources/Карты/Фехтование 2.md", root: "Фехтование", note: true, tone: true }, "«Открыть карту» — новая карта во вкладке, с пояснением и цветом");
	await page.screenshot({ path: path.join(out, `14-imported-map-${device}-${theme}.png`) });

	// не карта — понятное сообщение, заметок не прибавилось
	const before = await page.evaluate(() => window.filePaths().length);
	await page.evaluate(() => window.plugin.importFile(new File(["просто текст"], "заметка.txt")));
	await page.waitForTimeout(100);
	const after = await page.evaluate(() => ({ n: window.filePaths().length, notice: window.notices[window.notices.length - 1] }));
	check(after.n === before && /не похож на карту XMind, OPML или FreeMind/.test(after.notice), `незнакомый файл — сообщение, без новой заметки (${after.notice})`);

	// несколько листов XMind — несколько карт: в отчёте каждая — кнопкой
	const TWO = zipSync({
		"content.json": strToU8(
			JSON.stringify([
				{ id: "s1", title: "Лист 1", rootTopic: { id: "r1", title: "Меч", children: { attached: [{ id: "a", title: "клинок" }] } } },
				{ id: "s2", title: "Лист 2", rootTopic: { id: "r2", title: "", children: { attached: [{ id: "b", title: "щит" }, { id: "c", title: " " }] } } },
			]),
		),
	});
	await page.evaluate((bytes) => window.plugin.importFile(new File([new Uint8Array(bytes)], "Оружие.xmind")), [...TWO]);
	await page.waitForSelector(".mappa-import-report .mappa-import-map", { timeout: 5000 }).catch(() => {});
	const multi = await page.evaluate(() => ({
		maps: [...document.querySelectorAll(".mappa-import-report .mappa-import-map")].map((b) => b.textContent),
		items: [...document.querySelectorAll(".mappa-import-report li")].map((li) => li.textContent),
		open: [...document.querySelectorAll(".mappa-import-report button")].some((b) => b.textContent === "Открыть карту"),
	}));
	eq(multi, { maps: ["Меч", "Оружие"], items: ["пустые темы без текста — 1"], open: false }, "два листа — две карты кнопками; центр без названия — по имени файла; пустая тема не перенесена");
	await page.screenshot({ path: path.join(out, `14-import-multi-${device}-${theme}.png`) });
	await tapText(page, ".mappa-import-report .mappa-import-map", "Оружие");
	await page.waitForTimeout(200);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view.file?.path ?? null), "03 Resources/Карты/Оружие.md", "касание названия открывает эту карту");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 15. 0.4.1: мелкие баги и улучшения ──
/** все «+» на экране и пересекаются ли они (с запасом 3 px) с другими карточками */
const handleOverlaps = (page) =>
	page.evaluate(() => {
		const sel = document.querySelector(".mappa-editor .mappa-node.is-selected");
		const cards = [...document.querySelectorAll(".mappa-editor .mappa-node")].filter((n) => n !== sel).map((n) => [n.querySelector(".mappa-text").textContent, n.getBoundingClientRect()]);
		const hit = [];
		for (const h of document.querySelectorAll(".mappa-handle")) {
			const r = h.getBoundingClientRect();
			const m = 3;
			for (const [t, c] of cards) if (r.left - m < c.right && c.left < r.right + m && r.top - m < c.bottom && c.top < r.bottom + m) hit.push(t);
		}
		return hit;
	});
const contrast = (fg, bg) => {
	const lum = (s) => {
		const m = s.match(/[\d.]+/g).map(Number);
		const v = s.startsWith("color(") ? m.slice(0, 3).map((x) => x * 255) : m.slice(0, 3);
		const f = (x) => ((x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
		return 0.2126 * f(v[0]) + 0.7152 * f(v[1]) + 0.0722 * f(v[2]);
	};
	const a = lum(fg);
	const b = lum(bg);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

for (const [device, theme] of [
	["iphone", "light"],
	["iphone", "dark"],
	["ipad", "light"],
]) {
	console.log(`15. 0.4.1: «+», крупная карта на iPhone, подсказка, заливка, отмены поверх стиля (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await open(device, theme);
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(150);

	// на iPhone карта открывается читаемой: не мельче 0.8, центр посередине
	if (device === "iphone") {
		const v = await page.evaluate(() => {
			const t = document.querySelector(".mappa-editor .mappa-node.is-l1 .mappa-text");
			const root = document.querySelector(".mappa-editor .mappa-node.is-root").getBoundingClientRect();
			const vp = document.querySelector(".mappa-viewport").getBoundingClientRect();
			return { scale: window.editorApi.scale, font: parseFloat(getComputedStyle(t).fontSize) * window.editorApi.scale, centered: Math.abs(root.left + root.width / 2 - (vp.left + vp.width / 2)) < 2 };
		});
		check(v.scale >= 0.8 && v.font >= 11 && v.centered, `на iPhone карта открывается читаемой, центр посередине (${JSON.stringify(v)})`);
		await page.screenshot({ path: path.join(out, `15-open-${device}-${theme}.png`) });
	}

	// «+» не ложится на соседние карточки — и крупно, и когда вся карта на экране
	for (const scale of device === "iphone" ? ["крупно", "вся карта"] : ["вся карта"]) {
		if (scale === "вся карта") await showAll(page);
		const bad = [];
		for (const t of ["Tria prima", "Сера", "Ртуть", "Соль", "душа", "тело"]) {
			const c = await page.evaluate((x) => {
				const n = [...document.querySelectorAll(".mappa-editor .mappa-node")].find((e) => e.querySelector(".mappa-text")?.textContent === x);
				const r = n.getBoundingClientRect();
				const vp = document.querySelector(".mappa-viewport").getBoundingClientRect();
				return r.right > vp.left && r.left < vp.right ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
			}, t);
			if (!c) continue;
			await page.evaluate(() => window.editorApi.select(null));
			await page.touchscreen.tap(c.x, c.y);
			await page.waitForTimeout(60);
			const s = await state(page);
			if (s.selected !== t) bad.push(`${t}: выбралась «${s.selected}»`);
			const hit = await handleOverlaps(page);
			if (hit.length) bad.push(`${t}: «+» на ${hit.join(", ")}`);
		}
		eq(bad, [], `«+» выбранной карточки не закрывает соседей (${scale})`);
	}
	await page.screenshot({ path: path.join(out, `15-plus-${device}-${theme}.png`) });

	// касание соседа рядом с выбранной попадает в соседа, а не в «+»
	await pick(page, "Соль");
	await tapNode(page, "тело");
	await page.waitForTimeout(60);
	let s = await state(page);
	check(s.selected === "тело" && !s.editing && s.serialized.length === 10, `касание «тело» рядом с выбранной «Соль» выбирает «тело» (${s.selected}, строк ${s.serialized.length})`);

	// залитые карточки читаются: контраст текста не меньше 4.5 во всех восьми цветах
	const tones = ["киноварь", "сурик", "охра", "ярь", "лазурь", "пурпур", "сепия", "сажа"];
	const PAL = ["- Палитра", ...tones.map((t) => `\t- ${t} %%@цвет:${t} заливка:сплошная%%`)].join("\n");
	await page.evaluate((l) => window.mountEditor(l), PAL);
	await page.waitForTimeout(120);
	const cols = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-node.is-solid")].map((n) => [n.querySelector(".mappa-text").textContent, getComputedStyle(n).color, getComputedStyle(n).backgroundColor]));
	const weak = cols.map(([t, fg, bg]) => [t, contrast(fg, bg)]).filter(([, k]) => k < 4.5).map(([t, k]) => `${t} ${k.toFixed(1)}`);
	check(cols.length === 8 && !weak.length, `на залитых карточках текст читается (контраст ≥ 4.5): ${weak.join(", ") || "все"}`);
	const branchTone = await page.evaluate(() => {
		const n = [...document.querySelectorAll(".mappa-editor .mappa-node")].find((e) => e.querySelector(".mappa-text")?.textContent === "охра");
		return n.style.getPropertyValue("--mappa-branch");
	});
	eq(branchTone, "var(--mappa-t-ochre)", "цвет карточки первого уровня красит её ветку");
	await page.screenshot({ path: path.join(out, `15-solid-${device}-${theme}.png`) });

	// пустая новая карта: подсказка «Тема карты» помещается в карточку
	await page.evaluate(() => window.mountEditor("- Новая карта", { editRoot: true, selectRootText: true }));
	await page.waitForTimeout(120);
	await page.keyboard.press("Backspace");
	await page.waitForTimeout(80);
	const ph = await page.evaluate(() => {
		const f = document.querySelector(".mappa-input");
		const card = f.closest(".mappa-node").getBoundingClientRect();
		const cs = getComputedStyle(f, "::before");
		const span = document.createElement("span");
		span.textContent = cs.content.replace(/^"|"$/g, "");
		span.style.cssText = `position:absolute;white-space:nowrap;font:${cs.font};letter-spacing:${cs.letterSpacing}`;
		document.body.appendChild(span);
		const w = span.getBoundingClientRect().width * window.editorApi.scale;
		span.remove();
		const fr = f.getBoundingClientRect();
		return { text: span.textContent, need: Math.round(w), field: Math.round(fr.width), inCard: fr.left >= card.left && fr.right <= card.right };
	});
	check(ph.text === "Тема карты" && ph.field >= ph.need - 1 && ph.inCard, `подсказка «Тема карты» помещается в карточку (${JSON.stringify(ph)})`);
	await page.keyboard.type("Путь");
	await page.waitForTimeout(40);
	check(await page.evaluate(() => document.querySelector(".mappa-input").style.minWidth === ""), "когда печатаешь — подсказки и её ширины нет");

	// отмены поверх стиля: «Обычно», «Без значка», «Толще» второй раз, «Цвет ветки»
	const OVR = ["%%стили", "Мой: цвет:лазурь линия:охра", "%%", "- Центр", "\t- раздел %%@стиль:Раздел%%", "\t- идея %%@стиль:Идея%%", "\t- мой %%@стиль:Мой%%", "\t\t- лист"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), OVR);
	await page.waitForTimeout(120);
	if (device === "iphone") await showAll(page, 0.5);
	await pick(page, "раздел");
	await tapButton(page, "Оформить");
	await fmtCat(page, "Форма");
	await tapFmt(page, "Обычно");
	await fmtCat(page, "Линия");
	await tapFmt(page, "Толще");
	await pick(page, "идея");
	await fmtCat(page, "Значок");
	await tapFmt(page, "Без значка");
	await pick(page, "мой");
	await fmtCat(page, "Линия");
	await tapFmt(page, "Цвет ветки");
	s = await state(page);
	eq(s.serialized.slice(4, 7), ["\t- раздел %%@стиль:Раздел размер:обычно линия:обычная%%", "\t- идея %%@стиль:Идея значок:пусто%%", "\t- мой %%@стиль:Мой линия:ветки%%"], "«Обычно», «Толще» второй раз, «Без значка», «Цвет ветки» поверх стиля — отмены записаны");
	const vis = await page.evaluate(() => {
		const byText = (t) => [...document.querySelectorAll(".mappa-editor .mappa-node")].find((e) => e.querySelector(".mappa-text")?.textContent === t);
		return { size: byText("раздел").dataset.size ?? null, icon: !!byText("идея").querySelector(".mappa-icon"), branch: byText("мой").style.getPropertyValue("--mappa-branch") !== "var(--mappa-t-ochre)" };
	});
	eq(vis, { size: null, icon: false, branch: true }, "и на карте: обычный размер, без значка, цвет ветки");
	const on = await page.evaluate(() => document.querySelector('.mappa-fmt-opt[aria-label="Цвет ветки"]').classList.contains("is-on"));
	check(on, "«Цвет ветки» отмечен как выбранный");

	// новый стиль с занятым именем — вопрос; одна кнопка «Готово» на экране
	await fmtCat(page, "Стиль");
	await tapFmt(page, "＋ Новый стиль");
	await page.keyboard.type("Вопрос");
	const btns = await page.evaluate(() => ({
		done: [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Готово" && b.offsetParent).length,
		save: !!document.querySelector(".mappa-format .mappa-fmt-opt") && [...document.querySelectorAll(".mappa-format .mappa-fmt-opt")].some((b) => b.textContent === "Сохранить"),
	}));
	eq(btns, { done: 1, save: true }, "в поле имени — «Сохранить», «Готово» на экране одно (закрыть карту)");
	await tapFmt(page, "Сохранить");
	const q = await page.evaluate(() => document.querySelector(".mappa-fmt-question")?.textContent ?? null);
	eq(q, "Стиль «Вопрос» уже есть. Заменить его?", "занятое имя — вопрос, а не молчаливая замена");
	s = await state(page);
	check(!s.serialized.some((l) => l.startsWith("Вопрос:")), "пока не ответил — ничего не заменено");
	await tapFmt(page, "Отмена");
	check(await page.evaluate(() => document.querySelector(".mappa-fmt-input")?.value === "Вопрос"), "«Отмена» — снова поле с тем же именем");
	await page.keyboard.press("Escape");

	// свой стиль: переименовать, удалить
	await tapFmt(page, "Переименовать «Мой»");
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.type("Лазурный");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(60);
	s = await state(page);
	eq([s.serialized[1], s.serialized[6]], ["Лазурный: цвет:лазурь линия:охра", "\t- мой %%@стиль:Лазурный линия:ветки%%"], "«Переименовать» — новое имя и в начале карты, и у мыслей");
	await tapFmt(page, "Удалить «Лазурный»");
	await tapFmt(page, "Удалить");
	s = await state(page);
	eq(s.serialized.slice(0, 4), ["- Центр", "\t- раздел %%@стиль:Раздел размер:обычно линия:обычная%%", "\t- идея %%@стиль:Идея значок:пусто%%", "\t- мой %%@линия:ветки%%"], "«Удалить» — стиля нет ни в начале карты, ни у мыслей");

	// скопировать и вставить оформление
	await pick(page, "идея");
	await tapFmt(page, "Скопировать оформление");
	await pick(page, "лист");
	await tapFmt(page, "Вставить оформление");
	s = await state(page);
	eq(s.serialized[4], "\t\t- лист %%@стиль:Идея значок:пусто%%", "«Вставить оформление» — стиль и вид как у образца");

	// подпись области: начал печатать, коснулся другой карточки — подпись сохранилась у первой
	await pick(page, "раздел");
	await fmtCat(page, "Область");
	await tapFmt(page, "Область: охра");
	await tapFmt(page, "Подпись…");
	await page.keyboard.type("Утро");
	await tapNode(page, "идея");
	await page.waitForTimeout(80);
	s = await state(page);
	eq([s.selected, s.serialized[1]], ["идея", "\t- раздел %%@стиль:Раздел размер:обычно линия:обычная область:охра«Утро»%%"], "подпись сохраняется у своей карточки, когда коснулся другой");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

console.log("15. 0.4.1: пояснения, «+N», «В древо», двери (iPhone, светлая)");
{
	const { page, ctx, errors } = await open("iphone", "light");
	await page.evaluate(() => window.mountEditor("- Центр\n\t- мысль\n\t\t- заметка %%@пояснение%%\n\t\t- ветка"));
	await page.waitForTimeout(120);
	// двойной Return в пояснении — конец правки
	await tapNode(page, "заметка");
	await tapNode(page, "заметка");
	await page.keyboard.press("End");
	await page.keyboard.type(" первая");
	await page.keyboard.press("Enter");
	await page.keyboard.type("вторая");
	let hint = await page.evaluate(() => document.querySelector(".mappa-hint")?.textContent ?? "");
	check(/Return на пустой строке — готово/.test(hint), `подсказка при правке пояснения (${hint})`);
	await page.keyboard.press("Enter");
	let s = await state(page);
	check(s.editing, "первый Return в пояснении — новая строка");
	await page.keyboard.press("Enter");
	s = await state(page);
	eq([s.editing, s.selected?.startsWith("заметка первая"), s.serialized.slice(2, 4)], [false, true, ["\t\t- заметка первая %%@пояснение%%", "\t\t\tвторая"]], "второй Return на пустой строке — правка закончена, пустой строки нет");
	// «+N» — без пояснений
	await pick(page, "мысль");
	await tapSel(page, ".mappa-editor .mappa-node.is-selected .mappa-fold");
	await page.waitForTimeout(80);
	eq(await page.evaluate(() => document.querySelector(".mappa-editor .mappa-fold")?.textContent), "+1", "«+N» у свёрнутой ветки считает только мысли");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}
{
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate(() => {
		window.notes = { Путь: ["- Путь", "\t- [[Бокс]] %%@форма:текст%%", "\t- Сон %%@область:ярь%%", "\t\t- рано", "\t\t- пояснение %%@пояснение%%"], Бокс: ["- Бокс", "\t- джеб"] };
		window.mountSession("Путь");
	});
	await page.waitForSelector(".mappa-editor .mappa-node.is-door");
	await page.waitForTimeout(150);
	const door = await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-editor .mappa-node.is-door")).boxShadow);
	check(door !== "none" && door.split("px").length > 8, "дверь формой «текст» осталась колодой");
	await tapNode(page, "пояснение");
	const tree = await page.evaluate(() => document.querySelector(".mappa-tree-btn").disabled);
	check(tree, "«В древо» у пояснения недоступна");
	await tapNode(page, "Сон");
	await tapButton(page, "В древо");
	await page.waitForTimeout(400);
	const notes = await page.evaluate(() => window.notes);
	eq([notes["Путь"][2], notes["Сон"]?.[0]], ["\t- [[Сон]]", "- Сон %%@область:ярь%%"], "«В древо»: область уходит с веткой в новое древо, на двери её нет");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 16. 0.4.2: кнопки вверху, фон, «Фокус», тихие пояснения ──
const WAR = ["- Путь воина", "\t- Тело %%@стиль:Раздел%%", "\t\t- бокс", "\t\t\t- джеб", "\t\t- фехтование", "\t\t\t- держать дистанцию %%@пояснение%%", "\t\t\t- длинный меч", "\t\t\t- сабля", "\t- Дух %%@цвет:лазурь%%", "\t\t- молитва", "\t- Разум %%@<%%", "\t\t- логика", "\t- Ремесло %%@<%%", "\t\t- рисунок"].join("\n");
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`16. 0.4.2: кнопки вверху, фон, «Фокус», тихие пояснения (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await open(device, theme);
	await page.evaluate((l) => window.mountEditor(l), WAR);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(150);
	if (device === "iphone") await showAll(page, 0.5);

	// кнопки вверху: пиксельный значок маской; на iPad с названием, на iPhone — только значок, название карты не обрезано
	const top = await page.evaluate(() => {
		const bs = [...document.querySelectorAll(".mappa-top .mappa-top-btn")];
		const title = document.querySelector(".mappa-editor .mappa-title");
		return {
			names: bs.map((b) => b.querySelector(".mappa-top-label").textContent),
			icons: bs.every((b) => {
				const p = b.querySelector(".mappa-pix");
				const cs = getComputedStyle(p);
				const mask = cs.maskImage || cs.webkitMaskImage;
				return mask && mask !== "none" && p.getBoundingClientRect().width === 18 && cs.backgroundColor !== "rgba(0, 0, 0, 0)";
			}),
			labels: bs.map((b) => getComputedStyle(b.querySelector(".mappa-top-label")).display !== "none"),
			titleFits: title.scrollWidth <= title.clientWidth + 1,
		};
	});
	eq(top.names, ["Выровнять", "Фокус", "Отменить", "Списком"], "вверху «Выровнять», «Фокус», «Отменить», «Списком»");
	check(top.icons, "у каждой кнопки вверху виден пиксельный значок");
	eq(top.labels, device === "iphone" ? [false, false, false, false] : [true, true, true, true], device === "iphone" ? "на iPhone вверху только значки" : "на iPad вверху значки с названиями");
	check(top.titleFits, "название «Путь воина» помещается целиком");

	// фон: шум и сетка точек; сетка едет вместе с картой
	const g0 = await page.evaluate(() => {
		const grid = document.querySelector(".mappa-editor .mappa-grid");
		const grain = document.querySelector(".mappa-editor .mappa-grain");
		return { size: grid.style.backgroundSize, pos: grid.style.backgroundPosition, grain: getComputedStyle(grain).animationName, image: getComputedStyle(grid).backgroundImage.startsWith("radial-gradient") };
	});
	check(g0.image && /px/.test(g0.size) && g0.grain === "mappa-grain", `под картой сетка точек и мерцающий шум (${JSON.stringify(g0)})`);
	const vp = await page.evaluate(() => { const r = document.querySelector(".mappa-viewport").getBoundingClientRect(); return { x: r.left + 30, y: r.top + 40 }; });
	const cdp = await ctx.newCDPSession(page);
	await touch(cdp, "touchStart", [vp]);
	for (let i = 1; i <= 5; i++) await touch(cdp, "touchMove", [{ x: vp.x + i * 5, y: vp.y + i * 3 }]);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(60);
	const g1 = await page.evaluate(() => {
		const e = window.editorApi;
		const grid = document.querySelector(".mappa-editor .mappa-grid");
		const step = parseFloat(grid.style.backgroundSize);
		const ox = e.tx + e.canvas.originX * e.scale;
		const want = ((ox % step) + step) % step - step / 2;
		return { moved: grid.style.backgroundPosition, ok: Math.abs(parseFloat(grid.style.backgroundPosition) - want) < 0.2 };
	});
	check(g1.moved !== g0.pos && g1.ok, `сетка едет вместе с картой (${g0.pos} → ${g1.moved})`);
	await page.screenshot({ path: path.join(out, `16-ground-${device}-${theme}.png`) });

	// «Выровнять» — подсказка внизу, что произошло
	await tapButton(page, "Выровнять и показать всю карту");
	eq(await page.evaluate(() => document.querySelector(".mappa-hint").textContent), "Выровнено: ветки поровну, вся карта на экране", "после «Выровнять» внизу сказано, что сделано");
	if (device === "iphone") await showAll(page, 0.5);

	// пояснения тише: полупрозрачные, к ним пунктирная нить; выбранное — яркое
	const quiet = () =>
		page.evaluate(() => {
			const n = document.querySelector(".mappa-editor .mappa-node.is-note");
			return { opacity: getComputedStyle(n).opacity, thread: !!document.querySelector(".mappa-editor .mappa-links path.mappa-note-line"), shadow: getComputedStyle(n).boxShadow };
		});
	let q = await quiet();
	check(q.opacity === "0.55" && q.thread && q.shadow === "none", `пояснение полупрозрачное, без тени, к нему пунктирная нить (${JSON.stringify(q)})`);
	await pick(page, "держать дистанцию");
	await page.waitForTimeout(260);
	q = await quiet();
	eq(q.opacity, "1", "выбранное пояснение — яркое");

	// «Фокус»: ветка выбранной и путь к центру яркие, остальное приглушено; фокус идёт за выбором
	await pick(page, "фехтование");
	await tapButton(page, "Фокус на выбранной ветке");
	await page.waitForTimeout(260);
	const dim = () =>
		page.evaluate(() => {
			const all = [...document.querySelectorAll(".mappa-editor .mappa-node")];
			const t = (n) => n.querySelector(".mappa-text").textContent;
			return {
				bright: all.filter((n) => !n.classList.contains("is-dim")).map(t).sort(),
				dimLines: document.querySelectorAll(".mappa-editor .mappa-links path.is-dim").length,
				pressed: document.querySelector('.mappa-top-btn[aria-label="Фокус на выбранной ветке"]').getAttribute("aria-pressed"),
				opacity: getComputedStyle(all.find((n) => t(n) === "Дух")).opacity,
			};
		});
	let f = await dim();
	eq(f.bright, ["Путь воина", "Тело", "держать дистанцию", "длинный меч", "сабля", "фехтование"], "«Фокус»: яркие выбранная ветка и путь к центру");
	check(f.pressed === "true" && f.dimLines > 0 && f.opacity === "0.2", `остальное приглушено, кнопка нажата (${JSON.stringify(f)})`);
	await page.screenshot({ path: path.join(out, `16-focus-${device}-${theme}.png`) });
	// касание приглушённой карточки — фокус на ней
	await pick(page, "Дух");
	f = await dim();
	eq(f.bright, ["Дух", "Путь воина", "молитва"], "касание другой карточки — фокус на её ветке");
	await tapButton(page, "Фокус на выбранной ветке");
	f = await dim();
	check(f.bright.length === 14 && f.dimLines === 0 && f.pressed === "false", "второе касание «Фокус» — всё снова яркое");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

console.log("16. 0.4.2: касание середины выбранного пояснения на мелкой карте — правка, а не свёртка (iPhone)");
{
	const { page, ctx, errors } = await open("iphone", "light");
	await page.evaluate(() => window.mountEditor("- Tria prima\n\t- Сера\n\t\t- душа\n\t- Соль\n\t\t- кратко %%@пояснение%%\n\t\t- тело\n\t\t- кристалл\n\t- Ртуть\n\t\t- дух"));
	await page.waitForTimeout(120);
	await showAll(page);
	const scale = (await page.evaluate(() => window.editorApi.scale)).toFixed(2);
	for (const t of ["Соль", "кратко"]) {
		await pick(page, t);
		const before = (await state(page)).serialized.join("\n");
		await tapNode(page, t);
		await page.waitForTimeout(80);
		const s = await state(page);
		check(s.editing && s.serialized.join("\n") === before, `второе касание середины выбранной «${t}» — правка, ничего не свернулось (масштаб ${scale})`);
		await page.keyboard.press("Escape");
	}
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nпроверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
