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
		editing: (() => {
			const i = document.querySelector(".mappa-input");
			return i ? getComputedStyle(i).display !== "none" : false;
		})(),
		focused: document.activeElement?.classList.contains("mappa-input") ?? false,
		value: document.querySelector(".mappa-input")?.value ?? null,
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

await browser.close();
console.log(`\nпроверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
