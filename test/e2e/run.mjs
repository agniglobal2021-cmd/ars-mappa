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
	// кнопка может ехать вместе с картой (панель у выбранного, плавный сдвиг над клавиатурой) — дождаться, пока встанет
	let last = null;
	for (let i = 0; i < 12; i++) {
		const box = await page.evaluate((l) => {
			const b = [...document.querySelectorAll(".mappa-btn")].find((x) => (x.textContent === l || x.getAttribute("aria-label") === l) && x.getClientRects().length > 0);
			if (!b) return null;
			const r = b.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled };
		}, label);
		if (!box) return null;
		if (last && Math.abs(last.x - box.x) < 0.5 && Math.abs(last.y - box.y) < 0.5) return box;
		last = box;
		await page.waitForTimeout(40);
	}
	return last;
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
		const blocks = [...document.querySelectorAll(".mappa-editor .mappa-node, .mappa-handle, .mappa-hint, .mappa-selbar, .mappa-help-btn")]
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

/** точка карточки, которую видно (0.8: панель у выбранного может лечь на соседнюю карточку) — как палец, мимо панели.
 *  Карточки могут ехать (приоткрытая дверь раздвигает соседей) — ждём, пока встанут */
async function visiblePoint(page, text, scopeSel = null) {
	let last = null;
	for (let i = 0; i < 15; i++) {
		const p = await pointOnce(page, text, scopeSel);
		if (!p) return null;
		if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) return p;
		last = p;
		await page.waitForTimeout(50);
	}
	return last;
}
async function pointOnce(page, text, scopeSel) {
	return page.evaluate(([t, scope]) => {
		const root = scope ? (window.app?.workspace.activeLeaf?.containerEl ?? document) : document;
		const sel = scope ?? ".mappa-editor .mappa-node, .mappa-figure .mappa-node";
		const el = [...root.querySelectorAll(sel)].find((n) => n.querySelector(".mappa-text")?.textContent === t);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		const pts = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.15, 0.3], [0.85, 0.3], [0.15, 0.7], [0.85, 0.7]];
		// значок колоды, «−» и «i» — свои кнопки; карточку касаются подальше от них
		// (Chromium «доводит» касание до ближайшей кнопки в пределах пальца)
		const badges = [...el.querySelectorAll(".mappa-door, .mappa-fold, .mappa-note-badge")].map((b) => b.getBoundingClientRect()).filter((b) => b.width && b.height);
		const away = (x, y) => Math.min(Infinity, ...badges.map((b) => Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom))));
		let best = null;
		for (const [fx, fy] of pts) {
			const x = r.left + r.width * fx;
			const y = r.top + r.height * fy;
			const hit = document.elementFromPoint(x, y);
			if (!hit || !el.contains(hit) || hit.closest(".mappa-door, .mappa-fold, .mappa-note-badge")) continue;
			const d = away(x, y);
			// первая точка не у значка — она и есть (середина, если можно)
			if (d > 20) return { x, y };
			if (!best || d > best.d + 2) best = { x, y, d };
		}
		if (best) return { x: best.x, y: best.y };
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, [text, scopeSel]);
}

async function tapNode(page, text) {
	const c = await visiblePoint(page, text);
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

/** действие с выбранной карточкой (0.8): на панели у выбранного, а нет там — в «⋯» */
async function act(page, label) {
	let c = await buttonBox(page, label);
	if (!c) {
		await tapButton(page, "⋯");
		await page.waitForTimeout(80);
		c = await buttonBox(page, label);
	}
	if (!c) throw new Error(`нет «${label}» ни на панели, ни в «⋯»`);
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
	check(!!azot && /^- Азот %%@свободно -?\d+,-?\d+%%$/.test(azot), `«Азот» — свободный блок, записан вместе с местом (${azot})`);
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
	await act(page, "Удалить");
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

	// в пустое место (1.1): у древа по порядку карточка там не остаётся — подсказка говорит, где можно
	const telo = await nodeBox(page, "тело");
	const s00 = await state(page);
	const target = await emptyPoint(page, { x: telo.x - 90, y: telo.y + 160 });
	await slide(page, cdp, telo, target);
	const live = await page.evaluate(() => ({
		dragging: document.querySelector(".mappa-node.is-dragging .mappa-text")?.textContent ?? null,
		hint: document.querySelector(".mappa-hint").textContent,
	}));
	check(live.dragging === "тело" && live.hint.startsWith("Здесь не встанет") && live.hint.includes("«Рукой»"), `карточка едет за пальцем сразу, без удержания; подсказка — что будет (${live.hint})`);
	await page.screenshot({ path: path.join(out, "5-drag-free-ipad-light.png") });
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(80);
	let s = await state(page);
	eq(s.serialized, s00.serialized, "в пустом месте древа по порядку — ничего не поменялось, направление не повернулось");
	const after = await nodeBox(page, "тело");
	check(Math.abs(after.x - telo.x) < 2 && Math.abs(after.y - telo.y) < 2, "карточка вернулась на своё место");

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

// ── 5б. «Рукой» (1.1) ──
console.log("5б. 1.1: «Рукой» — где отпустил, там и стоит; соседи не сдвигаются; направляющие; новая ветка никого не толкает (iPad, светлая)");
{
	const { page, ctx, cdp, errors } = await open("ipad", "light");
	await page.evaluate((l) => window.mountEditor(l), TRIA);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	const names = ["Сера", "душа", "то, что горит", "Ртуть", "дух", "течёт и связывает", "Соль", "тело", "остаётся после огня"];
	/** места карточек от центра карты — так сравнение не зависит от сдвига вида */
	const places = () =>
		page.evaluate((list) => {
			// места в раскладке, все сразу: вид может плавно ехать, а выбранная карточка нарисована чуть вдавленной
			const ed = window.editorApi;
			const walk = (n, t) => (n.text === t ? n : n.children.map((c) => walk(c, t)).find(Boolean));
			const box = (t) => ed.canvas.centerOf(walk(ed.doc.root, t).id);
			const r = box("Tria prima");
			const out = {};
			for (const n of list) {
				const b = box(n);
				out[n] = { x: b.x - r.x, y: b.y - r.y };
			}
			return out;
		}, names);
	const same = (a, b, skip = []) => names.filter((n) => !skip.includes(n)).every((n) => Math.abs(a[n].x - b[n].x) < 1.5 && Math.abs(a[n].y - b[n].y) < 1.5);
	const p0 = await places();
	await pick(page, "Tria prima");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	const kidsOpts = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-opt")].filter((b) => b.querySelector(".mappa-kids-glyph")).map((b) => b.textContent.trim()));
	eq(kidsOpts, ["В обе стороны", "Линия времени", "Рыбья кость", "Таблица", "Рукой"], "у центра в «Структуре» — как стоят ветки, с образцами картинкой");
	await tapFmt(page, "Рукой");
	await page.waitForTimeout(150);
	let s = await state(page);
	eq(s.serialized[0], "- Tria prima %%@ветки:рукой%%", "«Рукой» у центра записано");
	check(s.serialized.slice(1).every((l) => /%%@-?\d+,-?\d+%%$/.test(l)), `у каждой ветки записано её место (${JSON.stringify(s.serialized)})`);
	check(same(p0, await places()), "включили «Рукой» — ничего не прыгнуло");
	await tapButton(page, "Стиль");
	await page.waitForTimeout(80);

	// карточка — ровно где отпустили, соседи на местах, направление не меняется
	const p1 = await places();
	const s1 = await state(page);
	const from = await nodeBox(page, "тело");
	const to = await emptyPoint(page, { x: from.x - 50, y: from.y + 170 });
	await slide(page, cdp, from, to);
	const hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(hint.startsWith("Встанет здесь"), `подсказка: встанет здесь (${hint})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(100);
	s = await state(page);
	const at = await nodeBox(page, "тело");
	check(Math.abs(at.x - to.x) < 9 && Math.abs(at.y - to.y) < 9, `карточка там, где отпустили (${Math.round(at.x)},${Math.round(at.y)} при пальце ${to.x},${to.y})`);
	check(same(p1, await places(), ["тело"]), "соседи и всё остальное не сдвинулись");
	const changedLines = s.serialized.filter((l, i) => l !== s1.serialized[i]);
	check(changedLines.length === 1 && /^\t\t- тело %%@-?\d+,-?\d+%%$/.test(changedLines[0]), `поменялась одна строка — место «тело», без «вниз» и прочего (${JSON.stringify(changedLines)})`);
	const edge = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "тело").dataset.side);
	check(edge === "down" || edge === "left" || edge === "right", `кромка — с той стороны, откуда пришла линия (${edge})`);
	await page.screenshot({ path: path.join(out, "5b-manual-ipad-light.png") });

	// направляющая: почти под серединой центра — притянуло ровно под неё, пока тянешь видна черта
	await page.touchscreen.tap((await emptyPoint(page, { x: 0, y: 0 })).x, (await emptyPoint(page, { x: 0, y: 0 })).y);
	await page.waitForTimeout(420);
	const rt = await nodeBox(page, "Tria prima");
	const sol = await visiblePoint(page, "Соль");
	const sp = await page.evaluate(() => window.editorApi.scale);
	const spot = await emptyPoint(page, { x: rt.x, y: rt.y + rt.h / 2 + 90 });
	await slide(page, cdp, sol, { x: rt.x + 3 * sp, y: spot.y });
	const guide = await page.evaluate(() => [...document.querySelectorAll(".mappa-guide")].some((g) => getComputedStyle(g).display === "block"));
	check(guide, "пока тянешь, видна направляющая");
	// «Соль» с ветками — край карты слева: пока её тянут, карта не съезжает, карточка под пальцем
	const solLive = await nodeBox(page, "Соль");
	const rtLive = await nodeBox(page, "Tria prima");
	check(Math.abs(solLive.x - (rt.x + 3 * sp)) < 9 && Math.abs(solLive.y - spot.y) < 9 && Math.abs(rtLive.x - rt.x) < 0.5, `ветка у края карты едет под пальцем, карта стоит (${Math.round(solLive.x)},${Math.round(solLive.y)}; центр ${rtLive.x.toFixed(1)} был ${rt.x.toFixed(1)})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(100);
	const sol2 = await nodeBox(page, "Соль");
	check(Math.abs(sol2.x - rt.x) < 1.6, `«Соль» встала ровно под серединой центра (${sol2.x.toFixed(1)} и ${rt.x.toFixed(1)})`);
	const guideOff = await page.evaluate(() => [...document.querySelectorAll(".mappa-guide")].every((g) => getComputedStyle(g).display === "none"));
	check(guideOff, "отпустил — направляющей нет");

	// новая ветка «рукой» — рядом с соседками и ни на кого не налезает; остальные на местах
	const p2 = await places();
	await pick(page, "Соль");
	await tapButton(page, "+ Ветка");
	await page.keyboard.type("пепел");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(120);
	s = await state(page);
	const ash = s.serialized.find((l) => l.includes("пепел"));
	check(/^\t\t- пепел %%@-?\d+,-?\d+%%$/.test(ash ?? ""), `у новой ветки сразу своё место (${ash})`);
	const p3 = await places();
	const movedBy = names.filter((n) => Math.abs(p3[n].x - p2[n].x) >= 1.5 || Math.abs(p3[n].y - p2[n].y) >= 1.5).map((n) => `${n} ${Math.round(p3[n].x - p2[n].x)},${Math.round(p3[n].y - p2[n].y)}`);
	eq(movedBy, [], "новая ветка никого не сдвинула");
	const overlap = await page.evaluate(() => {
		const rs = [...document.querySelectorAll(".mappa-editor .mappa-node")].map((n) => n.getBoundingClientRect());
		const a = [...document.querySelectorAll(".mappa-editor .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "пепел").getBoundingClientRect();
		return rs.filter((r) => r !== a && !(r.left === a.left && r.top === a.top) && r.left < a.right && a.left < r.right && r.top < a.bottom && a.top < r.bottom).length;
	});
	eq(overlap, 0, "новая ветка ни на кого не налезла");

	// пока печатаешь, карточка растёт от родителя: край к нему стоит на месте
	await pick(page, "пепел");
	const solB = await nodeBox(page, "Соль");
	const ashB = await nodeBox(page, "пепел");
	const towardLeft = ashB.x < solB.x;
	await tapNode(page, "пепел");
	await page.keyboard.press("End");
	await page.keyboard.type(" и зола, что остаётся");
	await page.waitForTimeout(80);
	const ashC = await page.evaluate(() => document.querySelector(".mappa-editor .mappa-node.is-editing").getBoundingClientRect().toJSON());
	const nearEdge0 = towardLeft ? ashB.x + ashB.w / 2 : ashB.x - ashB.w / 2;
	const nearEdge1 = towardLeft ? ashC.right : ashC.left;
	check(Math.abs(nearEdge1 - nearEdge0) < 2, `растёт от родителя: ближний край на месте (${nearEdge0.toFixed(1)} → ${nearEdge1.toFixed(1)})`);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(80);

	// «По порядку» — места стираются, ветки снова встают сами
	await pick(page, "Tria prima");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	await tapFmt(page, "В обе стороны");
	await page.waitForTimeout(120);
	s = await state(page);
	check(s.serialized.every((l) => !/%%@-?\d+,-?\d+/.test(l)) && s.serialized[0] === "- Tria prima", `«По порядку» — мест нет, пометка снята (${JSON.stringify(s.serialized)})`);
	await tapButton(page, "Отменить");
	s = await state(page);
	eq(s.serialized[0], "- Tria prima %%@ветки:рукой%%", "«Отменить» вернул «Рукой» с местами");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5в. линия времени и «в обе стороны» у ветки (1.1) ──
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`5в. 1.1: линия времени и «в обе стороны» у ветки (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, cdp, errors } = await open(device, theme);
	const AGES = ["- Христианство", "\t- Века", "\t\t- I век", "\t\t\t- апостолы", "\t\t- II век", "\t\t- IV век", "\t\t\t- Никея", "\t\t- XI век", "\t- Люди %%@вниз%%", "\t\t- Ориген", "\t\t- Августин", "\t\t- Афанасий", "\t\t- Иероним"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), AGES);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	await showAll(page);
	await pick(page, "Века");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	const both = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-opt")].find((b) => b.textContent.trim() === "В обе стороны")?.disabled);
	eq(both, false, "у ветки сбоку «В обе стороны» можно (1.2): линия к ней придёт сверху");
	const kidsOpts = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-opt")].filter((b) => b.querySelector(".mappa-kids-glyph")).map((b) => b.textContent.trim()));
	eq(kidsOpts, ["По порядку", "В обе стороны", "Линия времени", "Рыбья кость", "Таблица", "Рукой"], "у ветки — все структуры с образцами");
	await tapFmt(page, "Линия времени");
	await page.waitForTimeout(120);
	let s = await state(page);
	eq(lineOf(s, "Века"), "\t- Века %%@ветки:время%%", "«Линия времени» записано у «Века»");
	await showAll(page);
	const ax = await page.evaluate(() => {
		const ed = window.editorApi;
		const n = ed.doc.root.children[0];
		return ed.canvas.axisOf(n.id);
	});
	const ages = await Promise.all(["I век", "II век", "IV век", "XI век"].map((t) => geo(page, t)));
	const sc = await page.evaluate(() => window.editorApi.scale);
	check(!!ax, "у «Века» — ось");
	const ay = ax ? ax.y : 0;
	// rect у geo — на холсте
	check(ages[0].rect.y + ages[0].rect.h < ay && ages[1].rect.y > ay && ages[2].rect.y + ages[2].rect.h < ay && ages[3].rect.y > ay, "ветки по очереди: над осью, под ней, над, под");
	check(ages.every((a, i) => i === 0 || a.rect.x + a.rect.w / 2 > ages[i - 1].rect.x + ages[i - 1].rect.w / 2), "по порядку слева направо");
	const sides = ages.map((a) => a.el);
	eq(sides, ["up", "down", "up", "down"], "кромка — с той стороны, откуда приходит линия от оси");
	const dots = await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-links path.mappa-tl-dot").length);
	eq(dots, 4, "на оси — точка у каждой ветки");
	await page.screenshot({ path: path.join(out, `5v-timeline-${device}-${theme}.png`) });

	// перенести «XI век» в начало оси
	await tapButton(page, "Стиль");
	await page.waitForTimeout(60);
	const xi = await nodeBox(page, "XI век");
	const first = await nodeBox(page, "I век");
	await slide(page, cdp, xi, { x: first.x - first.w * 0.6 - 10 * sc, y: first.y + 6 });
	const hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(hint.startsWith("Встанет над осью"), `подсказка: встанет над осью (${hint})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(100);
	s = await state(page);
	const order = s.serialized.filter((l) => /^\t\t- [IVX]+ век/.test(l)).map((l) => l.trim().slice(2));
	// 1.3: встал с той стороны оси, куда отпустили (над ней), соседи — со своих сторон
	eq(order, ["XI век %%@сторона:над%%", "I век %%@сторона:над%%", "II век %%@сторона:под%%", "IV век %%@сторона:над%%"], "«XI век» встал первым на оси, над ней; соседи не перескочили");

	// «В обе стороны» у «Люди» (ветка вниз — линия приходит сверху)
	await pick(page, "Люди");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	await tapFmt(page, "В обе стороны");
	await page.waitForTimeout(120);
	s = await state(page);
	eq(lineOf(s, "Люди"), "\t- Люди %%@вниз ветки:обе%%", "«В обе стороны» записано у «Люди»");
	const ppl = await geo(page, "Люди");
	const four = await Promise.all(["Ориген", "Августин", "Афанасий", "Иероним"].map((t) => geo(page, t)));
	const right = four.filter((k) => k.rect.x > ppl.rect.x + ppl.rect.w).length;
	const left = four.filter((k) => k.rect.x + k.rect.w < ppl.rect.x).length;
	eq([right, left], [2, 2], "ветки «Люди» — поровну справа и слева");
	await page.screenshot({ path: path.join(out, `5v-both-${device}-${theme}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5д. рыбья кость, таблица, «в обе стороны» у ветки сбоку (1.2) ──
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`5д. 1.2: рыбья кость, таблица, «в обе стороны» у ветки сбоку (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, cdp, errors } = await open(device, theme);
	const L = ["- Выручка", "\t- Причины", "\t\t- Люди", "\t\t\t- текучка", "\t\t- Методы", "\t\t- Машины", "\t\t- Среда", "\t- План %%@<%%", "\t\t- Тело", "\t\t\t- бокс", "\t\t\t- бег", "\t\t- Дух", "\t\t\t- молитва", "\t- Разум", "\t\t- логика", "\t\t- риторика", "\t\t- грамматика"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), L);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	await showAll(page);

	// рыбья кость у «Причины»
	await pick(page, "Причины");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	await tapFmt(page, "Рыбья кость");
	await page.waitForTimeout(120);
	let s = await state(page);
	eq(lineOf(s, "Причины"), "\t- Причины %%@ветки:рыба%%", "«Рыбья кость» записано у «Причины»");
	const ax = await page.evaluate(() => {
		const ed = window.editorApi;
		return ed.canvas.axisOf(ed.doc.root.children[0].id);
	});
	const ribs = await Promise.all(["Люди", "Методы", "Машины", "Среда"].map((t) => geo(page, t)));
	check(!!ax, "у «Причины» — хребет");
	check(ribs[0].rect.y + ribs[0].rect.h < ax.y && ribs[1].rect.y > ax.y && ribs[2].rect.y + ribs[2].rect.h < ax.y && ribs[3].rect.y > ax.y, "рёбра парами: над хребтом, под ним, над, под");
	eq(ribs.map((r) => r.el), ["up", "down", "up", "down"], "кромка — со стороны ребра");
	const ribPaths = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-links path:not(.mappa-trunk)")].filter((p) => /^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/.test(p.getAttribute("d"))).length);
	check(ribPaths >= 4, `рёбра — прямыми наискосок (${ribPaths})`);
	await page.screenshot({ path: path.join(out, `5d-fishbone-${device}-${theme}.png`) });

	// таблица у «План»
	await pick(page, "План");
	await fmtCat(page, "Структура");
	await tapFmt(page, "Таблица");
	await page.waitForTimeout(120);
	s = await state(page);
	eq(lineOf(s, "План"), "\t- План %%@< ветки:таблица%%", "«Таблица» записано у «План»");
	const plan = await geo(page, "План");
	const [telo, duh] = await Promise.all(["Тело", "Дух"].map((t) => geo(page, t)));
	const [boks, beg, mol] = await Promise.all(["бокс", "бег", "молитва"].map((t) => geo(page, t)));
	check(telo.rect.y > plan.rect.y + plan.rect.h && Math.abs(telo.rect.y - duh.rect.y) < 1, "столбцы — в ряд под карточкой");
	check(boks.rect.y > telo.rect.y + telo.rect.h && beg.rect.y > boks.rect.y + boks.rect.h && Math.abs(boks.rect.x - telo.rect.x) < 1, "строки — под заголовком, друг под другом, вровень");
	eq([boks.el, mol.el, telo.el], [null, null, "down"], "у строк кромки нет, у заголовков — сверху");
	const grid = await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-links path.mappa-grid").length);
	eq(grid, 1, "сетка таблицы — одним путём");
	await page.screenshot({ path: path.join(out, `5d-table-${device}-${theme}.png`) });

	// строку — в другой столбец: на заголовок «Дух»
	await tapButton(page, "Стиль");
	await page.waitForTimeout(60);
	const from = await visiblePoint(page, "бег");
	const to = await visiblePoint(page, "Дух");
	await slide(page, cdp, from, to);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(120);
	s = await state(page);
	const iD = s.serialized.indexOf("\t\t- Дух");
	eq(s.serialized.slice(iD, iD + 3), ["\t\t- Дух", "\t\t\t- молитва", "\t\t\t- бег"], "«бег» переехал строкой в столбец «Дух»");

	// «В обе стороны» у ветки сбоку: линия приходит сверху, ветки с её стороны — ниже линии
	await pick(page, "Разум");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	await tapFmt(page, "В обе стороны");
	await page.waitForTimeout(120);
	s = await state(page);
	eq(lineOf(s, "Разум"), "\t- Разум %%@ветки:обе%%", "«В обе стороны» записано у ветки сбоку");
	const raz = await geo(page, "Разум");
	const kids = await Promise.all(["логика", "риторика", "грамматика"].map((t) => geo(page, t)));
	const back = kids.filter((k) => k.rect.x + k.rect.w < raz.rect.x);
	check(back.length >= 1 && back.every((k) => k.rect.y >= raz.rect.y - 0.5), `ветки со стороны линии висят ниже верха «Разум» (${back.length})`);
	eq(raz.el, "down", "кромка у «Разум» — сверху, откуда пришла линия");
	const end = await page.evaluate((id) => {
		const p = [...document.querySelectorAll(".mappa-editor .mappa-links path")].find((x) => (x.dataset.ids ?? "").split(",").includes(String(id)) && !x.classList.contains("mappa-trunk"));
		return p?.getAttribute("d") ?? null;
	}, raz.id);
	const trunkD = await page.evaluate((id) => [...document.querySelectorAll(".mappa-editor .mappa-links path.mappa-trunk")].map((x) => x.getAttribute("d")).find((d) => d && d.includes("")) ?? null, raz.id);
	const r0 = raz.block;
	const enters = [end, trunkD].filter(Boolean).some((d) => {
		const nums = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
		return nums.some(([x, y]) => Math.abs(x - (r0.x + r0.w / 2)) < 1.5 && Math.abs(y - r0.y) < 2.5);
	});
	check(enters, "линия входит в «Разум» сверху посередине");
	await page.screenshot({ path: path.join(out, `5d-sideboth-${device}-${theme}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5ж. линия времени: сторона оси у каждой ветки, ось вниз, шаг; карточка не отрывается от оси (1.3) ──
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`5ж. 1.3: сторона оси, ось вниз, шаг; карточка не отрывается (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, cdp, errors } = await open(device, theme);
	const CC = ["I Вселенский Собор (325 г.)", "II Вселенский Собор (385 г.)", "III Вселенский Собор (431 г.)", "IV Вселенский Собор (451 г.)", "V Вселенский Собор (553 г.)", "VI Вселенский Собор (680-681 г.)"];
	const SOB = ["- Православие", "\t- Вселенские Соборы %%@ветки:время%%", ...CC.map((t) => `\t\t- ${t}`)].join("\n");
	await page.evaluate((l) => window.mountEditor(l, { tab: true }), SOB);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(150);
	await showAll(page);
	/** у каждой карточки высота в раскладке — как у неё на экране, и линия от оси доходит до её края */
	const attached = () =>
		page.evaluate(() => {
			const ed = window.editorApi;
			const bad = [];
			for (const n of ed.canvas.visibleNodes()) {
				const r = ed.canvas.rectOf(n.id);
				const el = ed.canvas.elementOf(n.id);
				if (r && el && Math.abs(r.h - el.offsetHeight) > 0.5) bad.push(`${n.text}: ${r.h} ≠ ${el.offsetHeight}`);
			}
			const tl = ed.doc.root.children[0];
			const ax = ed.canvas.axisOf(tl.id);
			const ds = [...document.querySelectorAll(".mappa-editor .mappa-links path")].map((p) => [...(p.getAttribute("d") ?? "").matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]));
			for (const c of tl.children) {
				const b = ed.canvas.blockOf(c.id);
				const lane = ed.canvas.laneOf(c.id);
				if (!b || !lane || !ax) continue;
				// точка касания: у оси вдоль — край карточки к оси посередине
				const pt = ax.vert ? [lane < 0 ? b.x + b.w : b.x, b.y + b.h / 2] : [b.x + b.w / 2, lane < 0 ? b.y + b.h : b.y];
				const near = ds.some((pts) => pts.some(([x, y]) => Math.abs(x - pt[0]) < 1.6 && Math.abs(y - pt[1]) < 1.6));
				if (!near) bad.push(`линия не доходит до «${c.text}»`);
			}
			return bad;
		});
	eq(await attached(), [], "все карточки на своих местах, линии от оси доходят до каждой");

	// переставить на оси, как на iPad: VI — между III и IV, потом V — между II и III
	await tapButton(page, "Готово").catch(() => {});
	// переставить — тянуть по самой оси: карточка остаётся со своей стороны, встаёт между соседями
	// (на карточку соседа — стала бы его веткой, 1.4.1)
	const onAxisY = () =>
		page.evaluate(() => {
			const ed = window.editorApi;
			const ax = ed.canvas.axisOf(ed.doc.root.children[0].id);
			const vr = document.querySelector(".mappa-viewport").getBoundingClientRect();
			return vr.top + ed.ty + ax.y * ed.scale;
		});
	const dragTo = async (t, between) => {
		const a = await nodeBox(page, t);
		const [l, r] = await Promise.all(between.map((x) => nodeBox(page, x)));
		await slide(page, cdp, a, { x: (l.x + r.x) / 2, y: await onAxisY() });
		await page.waitForTimeout(60);
		await touch(cdp, "touchEnd", []);
		await page.waitForTimeout(160);
	};
	await dragTo(CC[5], [CC[2], CC[3]]);
	await dragTo(CC[4], [CC[1], CC[2]]);
	let s = await state(page);
	const order = () => s.serialized.filter((l) => l.startsWith("\t\t- ")).map((l) => l.trim().slice(2).replace(/ %%.*$/, ""));
	eq(order().map((t) => t.split(" ")[0]), ["I", "II", "V", "III", "VI", "IV"], "переставились по оси");
	eq(await attached(), [], "после перестановок ни одна карточка не оторвалась от оси (баг с iPad)");
	const lanes = () => page.evaluate(() => { const ed = window.editorApi; return ed.doc.root.children[0].children.map((c) => ed.canvas.laneOf(c.id)); });
	// переставленные остались со своих сторон: VI — под осью, V — над; соседи не перескочили
	eq(await lanes(), [-1, 1, -1, -1, 1, 1], "каждая — с той стороны оси, где её отпустили, соседи не перескочили");

	// карточку — с другой стороны оси: тянем «I» вниз, в пустое место сразу под осью
	const i1 = await nodeBox(page, CC[0]);
	const axisY = await onAxisY();
	const u = await page.evaluate(() => window.editorApi.canvas.unit * window.editorApi.scale);
	await slide(page, cdp, i1, { x: i1.x - i1.w / 2 + 6, y: axisY + Math.max(u * 0.9, (axisY - (i1.y + i1.h / 2)) * 0.6) });
	await page.waitForTimeout(120);
	let hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(hint.startsWith("Встанет под осью"), `подсказка: встанет под осью (${hint})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(160);
	s = await state(page);
	eq(await lanes(), [1, 1, -1, -1, 1, 1], "«I» — под осью, остальные не перескочили");
	eq(lineOf(s, CC[0]), `\t\t- ${CC[0]} %%@сторона:под%%`, "сторона записана у «I»");
	eq(lineOf(s, "V Вселенский"), "\t\t- V Вселенский Собор (553 г.) %%@сторона:над%%", "у соседей стороны записаны, какими были");
	eq(await attached(), [], "и теперь всё на местах");

	// на соседа по оси — сразу его веткой, как на любую карточку (1.4.1); отмена возвращает
	const vi = await nodeBox(page, CC[5]);
	const iii = await nodeBox(page, CC[2]);
	await slide(page, cdp, vi, iii);
	await page.waitForTimeout(120);
	hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(hint.startsWith("Станет веткой «III"), `на «III» — станет её веткой (${hint})`);
	eq(await page.evaluate(() => document.querySelectorAll(".mappa-node.is-dim").length), 0, "пока тянешь — карта не бледнеет: видно, куда положить");
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(160);
	s = await state(page);
	const iIII = s.serialized.findIndex((l) => l.includes("III Вселенский"));
	eq(s.serialized[iIII + 1], `\t\t\t- ${CC[5]}`, "«VI» — ветка «III», без стороны оси");
	await tapButton(page, "Отменить");
	await page.waitForTimeout(160);
	s = await state(page);
	eq(order().length, 6, "отмена: снова шесть на оси");

	// палец у края экрана: карта едет, пока держишь, и не встаёт (раньше шаги удваивались каждый кадр)
	const closeUp = async (t) => {
		const e0 = await emptyPoint(page, { x: 0, y: 0 });
		await page.touchscreen.tap(e0.x, e0.y);
		await page.waitForTimeout(420);
		await page.evaluate((t) => {
			const e = window.editorApi;
			e.scale = Math.max(e.scale, 0.8);
			e.centerOn(e.doc.root.children[0].children.find((c) => c.text === t));
		}, t);
		await page.waitForTimeout(80);
	};
	await closeUp(CC[3]);
	const t0 = await stageTransform(page);
	const vw = await page.evaluate(() => document.querySelector(".mappa-viewport").getBoundingClientRect());
	const last = await nodeBox(page, CC[3]);
	await slide(page, cdp, last, { x: vw.right - 12, y: last.y });
	await page.waitForTimeout(700);
	const alive = await Promise.race([page.evaluate(() => 1), new Promise((r) => setTimeout(() => r(0), 3000))]);
	eq(alive, 1, "палец у края держат — карта не встаёт");
	check((await stageTransform(page)) !== t0, "и едет за пальцем");
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(160);
	const kept = s.serialized.join("\n");
	s = await state(page);
	if (s.serialized.join("\n") !== kept) {
		await tapButton(page, "Отменить");
		await page.waitForTimeout(120);
		s = await state(page);
	}
	eq(order().map((t) => t.split(" ")[0]), ["I", "II", "V", "III", "VI", "IV"], "порядок прежний");
	await showAll(page);

	// «Структура»: ось, все снизу, ось вниз, шаг
	await pick(page, "Вселенские Соборы");
	await tapButton(page, "Стиль");
	await page.waitForTimeout(250);
	await fmtCat(page, "Структура");
	const caps = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-caption")].map((c) => c.textContent.trim()));
	check(["Ось", "На оси", "Шаг"].every((c) => caps.includes(c)), `в «Структура» — «Ось», «На оси», «Шаг» (${caps.join(", ")})`);
	await tapFmt(page, "Все снизу");
	await page.waitForTimeout(140);
	s = await state(page);
	eq(lineOf(s, "Вселенские"), "\t- Вселенские Соборы %%@ветки:время ось:под%%", "«Все снизу» записано у оси");
	check(!s.serialized.some((l) => l.includes("сторона:")), "стороны веток стёрты — все под осью");
	eq(await lanes(), [1, 1, 1, 1, 1, 1], "все под осью");
	eq(await attached(), [], "все снизу — на местах");
	const span = async () => {
		const [a, b] = await Promise.all([geo(page, CC[0]), geo(page, CC[5])]);
		return Math.hypot(b.rect.x - a.rect.x, b.rect.y - a.rect.y);
	};
	const s0 = await span();
	await tapFmt(page, "Плотнее");
	await page.waitForTimeout(140);
	const s1 = await span();
	check(s1 < s0 - 1, `«Плотнее» — ось короче (${s0.toFixed(0)} → ${s1.toFixed(0)})`);
	await tapFmt(page, "Плотнее");
	await page.waitForTimeout(140);
	s = await state(page);
	eq(lineOf(s, "Вселенские"), "\t- Вселенские Соборы %%@ветки:время ось:под%%", "второе касание «Плотнее» — снова обычно");

	await tapFmt(page, "Ось ↓");
	await page.waitForTimeout(140);
	await tapFmt(page, "По очереди");
	await page.waitForTimeout(140);
	s = await state(page);
	eq(lineOf(s, "Вселенские"), "\t- Вселенские Соборы %%@ветки:время ось:вниз%%", "ось вниз, по очереди");
	const optNames = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-opt")].map((b) => b.textContent.trim()));
	check(optNames.includes("Все слева") && optNames.includes("Все справа"), "у оси вниз — «Все слева» и «Все справа»");
	await showAll(page);
	const vg = await page.evaluate(() => {
		const ed = window.editorApi;
		const tl = ed.doc.root.children[0];
		const ax = ed.canvas.axisOf(tl.id);
		const kids = tl.children.map((c) => ({ lane: ed.canvas.laneOf(c.id), b: ed.canvas.blockOf(c.id), side: ed.canvas.elementOf(c.id).dataset.side }));
		// линия к «Вселенские Соборы» не задевает её ветки
		const link = [...document.querySelectorAll(".mappa-editor .mappa-links path")].find((p) => (p.dataset.ids ?? "").split(",").includes(String(tl.id)));
		let hits = 0;
		if (link) {
			const L = link.getTotalLength();
			for (let i = 0; i <= 200; i++) {
				const q = link.getPointAtLength((L * i) / 200);
				if (kids.some((k) => q.x > k.b.x + 1 && q.x < k.b.x + k.b.w - 1 && q.y > k.b.y + 1 && q.y < k.b.y + k.b.h - 1)) hits++;
			}
		}
		return { ax, kids, hits, side: ed.canvas.elementOf(tl.id).dataset.side, hasLink: !!link };
	});
	check(vg.ax?.vert === true, "ось идёт вниз");
	check(vg.kids.every((k, i) => (k.lane < 0 ? k.b.x + k.b.w < vg.ax.x0 : k.b.x > vg.ax.x0) && (i === 0 || k.b.y + k.b.h / 2 > vg.kids[i - 1].b.y + vg.kids[i - 1].b.h / 2)), "ветки слева и справа от оси, сверху вниз");
	eq(vg.kids.map((k) => k.side), ["left", "right", "left", "right", "left", "right"], "кромка — со стороны оси");
	check(vg.hasLink && vg.hits === 0, `линия к «Вселенские Соборы» обходит её ветки сверху (${vg.hits})`);
	eq(vg.side, "down", "и входит в карточку сверху");
	eq(await attached(), [], "ось вниз — всё на местах");
	await page.screenshot({ path: path.join(out, `5zh-vertical-${device}-${theme}.png`) });

	// ветка — на другую сторону в «Структура»
	await pick(page, CC[1]);
	// панель «Оформить» осталась открытой — выбор другой карточки её не закрывает
	if (!(await page.evaluate(() => !!document.querySelector(".mappa-fmt-cat")?.getClientRects().length))) await tapButton(page, "Стиль");
	await page.waitForTimeout(250);
	await fmtCat(page, "Структура");
	await tapFmt(page, "Слева");
	await page.waitForTimeout(140);
	eq(await lanes(), [-1, -1, -1, 1, -1, 1], "«II» — слева от оси, остальные на своих сторонах");
	s = await state(page);
	eq(lineOf(s, CC[1]), `\t\t- ${CC[1]} %%@сторона:слева%%`, "у оси вниз сторона пишется словом «слева»");

	// перетащить на ту сторону оси вниз: «IV» — влево, на свою высоту
	await tapButton(page, "Стиль");
	await page.waitForTimeout(250);
	await closeUp(CC[3]);
	const four = await nodeBox(page, CC[3]);
	// палец — левее оси, дальше, чем на самой оси (там карточка только переставлялась бы)
	const axisX = await page.evaluate(() => {
		const ed = window.editorApi;
		const ax = ed.canvas.axisOf(ed.doc.root.children[0].id);
		const vr = document.querySelector(".mappa-viewport").getBoundingClientRect();
		return { x: vr.left + ed.tx + ax.x0 * ed.scale, u: ed.canvas.unit * ed.scale };
	});
	await slide(page, cdp, four, { x: axisX.x - axisX.u * 1.3, y: four.y });
	await page.waitForTimeout(120);
	hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(hint.startsWith("Встанет слева от оси"), `подсказка: встанет слева от оси (${hint})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(160);
	// по порядку на оси: I, II, V, III, VI, IV
	eq(await lanes(), [-1, -1, -1, 1, -1, -1], "«IV» — слева, «III» остался справа");
	eq(await attached(), [], "и всё на местах");
	await page.screenshot({ path: path.join(out, `5zh-lanes-${device}-${theme}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5е. рамка: несколько карточек «рукой» едут вместе (1.2) ──
console.log("5е. 1.2: рамка — несколько карточек «рукой» едут вместе, остальные на местах, одна отмена (iPad, светлая)");
{
	const { page, ctx, cdp, errors } = await open("ipad", "light");
	const L = ["- Tria prima %%@ветки:рукой%%", "\t- Сера %%@170,-60%%", "\t- Ртуть %%@180,0%%", "\t- Соль %%@170,60%%", "\t- Азот %%@-200,0%%"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), L);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	const s0 = await state(page);
	const at = async (t) => page.evaluate((t) => {
		const ed = window.editorApi;
		const n = ed.doc.root.children.find((c) => c.text === t) ?? ed.doc.root;
		return ed.canvas.centerOf(n.id);
	}, t);
	const before = { sera: await at("Сера"), rtut: await at("Ртуть"), sol: await at("Соль"), azot: await at("Азот") };
	// рамка вокруг «Сера» и «Ртуть»: долгое касание пустого места выше и правее, ведём вниз-влево
	const sera = await nodeBox(page, "Сера");
	const rtut = await nodeBox(page, "Ртуть");
	const a = { x: Math.max(sera.x + sera.w / 2, rtut.x + rtut.w / 2) + 30, y: sera.y - sera.h / 2 - 30 };
	const b = { x: Math.min(sera.x - sera.w / 2, rtut.x - rtut.w / 2) - 20, y: (rtut.y + (await nodeBox(page, "Соль")).y) / 2 };
	await touch(cdp, "touchStart", [a]);
	await page.waitForTimeout(700);
	for (let i = 1; i <= 8; i++) {
		await touch(cdp, "touchMove", [{ x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 }]);
		await page.waitForTimeout(16);
	}
	const frame = await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-editor .mappa-lasso")).display);
	eq(frame, "block", "долгое касание пустого места и вести — рамка");
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(100);
	const picked = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-node.is-multi .mappa-text")].map((t) => t.textContent).sort());
	eq(picked, ["Ртуть", "Сера"], "выбраны рамкой «Сера» и «Ртуть»");
	await page.screenshot({ path: path.join(out, "5e-frame-ipad-light.png") });
	// тянем «Сера» — «Ртуть» едет с ней
	const from = await visiblePoint(page, "Сера");
	const sc = await page.evaluate(() => window.editorApi.scale);
	await slide(page, cdp, from, { x: from.x + 60, y: from.y + 140 });
	const hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(hint.startsWith("Поедут вместе"), `подсказка: поедут вместе (${hint})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(120);
	const after = { sera: await at("Сера"), rtut: await at("Ртуть"), sol: await at("Соль"), azot: await at("Азот") };
	// от «Азот» — он не двигался; холст мог сдвинуть начало
	const dx = after.sera.x - after.azot.x - (before.sera.x - before.azot.x);
	const dy = after.sera.y - after.azot.y - (before.sera.y - before.azot.y);
	check(Math.abs(dx - 60 / sc) < 9 && Math.abs(dy - 140 / sc) < 9, `«Сера» сдвинулась за пальцем (${Math.round(dx)},${Math.round(dy)})`);
	check(Math.abs(after.rtut.x - after.azot.x - (before.rtut.x - before.azot.x) - dx) < 1.5 && Math.abs(after.rtut.y - after.azot.y - (before.rtut.y - before.azot.y) - dy) < 1.5, "«Ртуть» — на тот же сдвиг");
	const rel = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
	const root0 = before.azot;
	check(Math.abs(rel(after.sol, after.azot).x - rel(before.sol, root0).x) < 1.5 && Math.abs(rel(after.sol, after.azot).y - rel(before.sol, root0).y) < 1.5, "«Соль» и «Азот» на местах");
	let s = await state(page);
	const changed = s.serialized.filter((l, i) => l !== s0.serialized[i]);
	check(changed.length === 2 && changed.every((l) => /^\t- (Сера|Ртуть) %%@-?\d+,-?\d+%%$/.test(l)), `поменялись две строки — места «Сера» и «Ртуть» (${JSON.stringify(changed)})`);
	await tapButton(page, "Отменить");
	s = await state(page);
	eq(s.serialized, s0.serialized, "«Отменить» вернул обе одной записью");
	// касание — выбор рамкой снят
	const e = await emptyPoint(page, { x: 100, y: 700 });
	await page.touchscreen.tap(e.x, e.y);
	await page.waitForTimeout(420);
	eq(await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-node.is-multi").length), 0, "касание мимо — выбор рамкой снят");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 5г. стыки линий (1.1): уступом — ствол и ветки одним путём, без нулевых дуг; другой цвет — под стволом ровным срезом ──
console.log("5г. 1.1: стыки линий уступом и скруглённо (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	const L = ["- Центр %%@ветвление:уступом%%", "\t- Тело", "\t\t- бокс", "\t\t- фехтование", "\t\t- стрельба", "\t- Дух", "\t\t- молитва %%@линия:киноварь%%", "\t\t- пост"].join("\n");
	await page.evaluate((l) => window.mountEditor(l), L);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	const paths = await page.evaluate(() =>
		[...document.querySelectorAll(".mappa-editor .mappa-links path")].map((p) => ({ d: p.getAttribute("d"), trunk: p.classList.contains("mappa-trunk"), style: p.getAttribute("style"), ids: p.dataset.ids })),
	);
	const zeroQ = paths.filter((p) => /Q\s*([-\d.]+) ([-\d.]+) \1 \2/.test(p.d));
	eq(zeroQ.length, 0, "в путях нет дуг нулевой длины (они ломали угол)");
	const trunks = paths.filter((p) => p.trunk);
	check(trunks.length >= 2 && trunks.every((p) => /stroke-linecap:square/.test(p.style) && /stroke-linejoin:miter/.test(p.style)), `стволы уступом — острые углы и квадратные концы (${trunks.map((p) => p.style).join(" | ")})`);
	// у «Тело» ветки того же цвета — одним путём со стволом
	const telo = trunks.find((p) => (p.d.match(/M/g) ?? []).length >= 2 && !/stroke:var\(--mappa-ink\)/.test(p.style) && p.ids.split(",").length === 3);
	check(!!telo, "ветки «Тело» и ствол — один путь, без наложений на стыках");
	// у «Дух»: «молитва» другого цвета — отдельной линией под стволом, ровным срезом
	const red = paths.find((p) => /mappa-red|киноварь|--mappa-tone-red|red/.test(p.style) && !p.trunk);
	check(!!red && /stroke-linecap:butt/.test(red.style), `линия другого цвета начинается под стволом ровным срезом (${red?.style})`);
	const order = paths.indexOf(red) < paths.findIndex((p) => p.trunk && p.ids.split(",").includes(red?.ids));
	check(order, "она нарисована раньше ствола — ствол закрывает её начало");
	await page.screenshot({ path: path.join(out, "5g-joints-ipad-light.png") });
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
	await tapButton(page, "⋯");
	check(!(await buttonBox(page, "Изменить текст")), "придуманный центр не правится — в «⋯» нет «Изменить текст»");
	await tapSel(page, ".mappa-sheet-close");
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
	// 0.5.0: над списком — полоска «Карта · …» с кнопкой «Картой»
	const strip = await page.evaluate(() => {
		const s = document.querySelector(".mappa-list-strip");
		const b = s?.querySelector(".mappa-list-strip-btn");
		const r = b?.getBoundingClientRect();
		const first = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("Tria prima"));
		return { label: s?.querySelector(".mappa-list-strip-label")?.textContent ?? null, btn: b?.textContent ?? null, above: !!first && !!r && r.bottom <= first.getBoundingClientRect().top + 1 };
	});
	check(/^Карта · /.test(strip.label ?? "") && strip.btn === "Картой" && strip.above, `над списком полоска с кнопкой «Картой» (${JSON.stringify(strip)})`);
	await page.screenshot({ path: path.join(out, "7-list-strip-ipad-light.png") });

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
	eq(await page.evaluate(() => document.querySelectorAll(".mappa-list-strip").length), 0, "у карты картой полоски нет");

	// «Картой» над списком — снова карта
	await tapSel(page, '.mappa-action[aria-label="Показать списком"]');
	await page.waitForTimeout(100);
	eq(await count(), 0, "снова список");
	await tapSel(page, ".mappa-list-strip-btn");
	await page.waitForTimeout(120);
	eq([await count(), await rawVisible(), await page.evaluate(() => document.querySelectorAll(".mappa-list-strip").length)], [1, false, 0], "«Картой» — снова карта");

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
		routesBtn: document.querySelector(".mappa-entrances")?.style.display === "none" ? null : document.querySelector(".mappa-routes-btn")?.textContent ?? null,
		routes: [...document.querySelectorAll(".mappa-route")].map((b) => b.textContent),
		doors: [...document.querySelectorAll(".mappa-editor .mappa-node.is-door")].map((n) => `${n.querySelector(".mappa-text").textContent}:${n.querySelector(".mappa-door").textContent}`),
		selected: document.querySelector(".mappa-editor .mappa-node.is-selected .mappa-text")?.textContent ?? null,
		treeBtn: document.querySelector(".mappa-selbar .mappa-selbar-enter")?.textContent ?? null,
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
		// за краем экрана — долистать, как пальцем (дашборд длиннее экрана)
		const r0 = e.getBoundingClientRect();
		if (r0.bottom > window.innerHeight || r0.top < 0) e.scrollIntoView({ block: "center" });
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
	eq([t.title, t.crumbs, t.routesBtn], ["Путь воина", [], null], "в корневом древе нет пути и «+N»");
	await page.screenshot({ path: path.join(out, "8-doors-ipad-light.png") });

	// значок колоды — сразу внутрь
	await tapSel(page, ".mappa-editor .mappa-node.is-door .mappa-door");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Фехтование");
	await page.waitForTimeout(80);
	t = await tree(page);
	eq(t.crumbs, ["Путь воина", "Тело", "Боевые искусства"], "путь сверху: древо и мысли до двери");
	eq([t.routesBtn, t.routes], ["+1 путь", ["Герметизм"]], "«+1 путь» — другой путь наверх, через «Герметизм»");
	check(!(await page.evaluate(() => document.querySelector(".mappa-entrances").classList.contains("is-open"))), "список путей закрыт, пока не коснулись «+1 путь»");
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
	eq((await tree(page)).treeBtn, null, "у обычной карточки на панели нет «Войти» — «В древо» в «⋯»");
	await act(page, "В древо");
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
	await tapSel(page, ".mappa-routes-btn");
	await page.waitForTimeout(60);
	check(await page.evaluate(() => document.querySelector(".mappa-entrances").classList.contains("is-open")), "касание «+1 путь» — список путей");
	await page.screenshot({ path: path.join(out, "8-routes-ipad-light.png") });
	await tapText(page, ".mappa-route", "Герметизм");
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

console.log("8в. 0.6.4: древо открыли прямо — путь над ним, «Выше» по нему, круг ↻ (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate(
		(n) =>
			(window.notes = {
				...JSON.parse(JSON.stringify(n)),
				"Круг А": ["- Круг А", "\t- [[Круг Б]]"],
				"Круг Б": ["- Круг Б", "\t- [[Круг А]]"],
			}),
		NOTES,
	);
	await page.evaluate(() => window.mountSession("Фехтование"));
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	let t = await tree(page);
	eq([t.title, t.crumbs, t.routesBtn, t.routes], ["Фехтование", ["Путь воина"], "+1 путь", ["Герметизм"]], "открыли прямо: над картой — путь наверх, другой — в «+1 путь»");
	await tapButton(page, "На древо выше");
	await page.waitForFunction(() => document.querySelector(".mappa-editor .mappa-title")?.textContent === "Путь воина");
	await page.waitForTimeout(80);
	t = await tree(page);
	eq([t.selected, t.crumbs], ["Фехтование", []], "«Выше» — по пути над картой, выбрана дверь");
	// круг: А ведёт в Б, Б — в А
	await page.evaluate(() => window.mountSession("Круг А"));
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(100);
	t = await tree(page);
	eq([t.title, t.crumbs, t.routesBtn], ["Круг А", ["↻ Круг Б"], null], "путь по кругу помечен ↻ и дальше не идёт");
	await page.screenshot({ path: path.join(out, "8-loop-ipad-light.png") });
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
		const bar = document.querySelector(".mappa-selbar").getBoundingClientRect();
		const vp = document.querySelector(".mappa-viewport").getBoundingClientRect();
		return bar.width > 0 && bar.left >= vp.left && bar.right <= vp.right && [...document.querySelectorAll(".mappa-selbar .mappa-btn")].every((b) => b.scrollWidth <= b.clientWidth + 1);
	});
	check(bottom, "панель у выбранного помещается на iPhone");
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
		tiles: [...document.querySelectorAll(".mappa-board-grid .mappa-tile")].map((t) => t.querySelector(".mappa-tile-title").textContent),
		chips: [...document.querySelectorAll(".mappa-chip")].map((c) => c.textContent),
		from: [...document.querySelectorAll(".mappa-board-grid .mappa-tile")].find((t) => t.querySelector(".mappa-tile-title").textContent === "Фехтование").querySelector(".mappa-tile-from").textContent,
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
	const found = await page.evaluate(() => [...document.querySelectorAll(".mappa-board-grid .mappa-tile")].map((t) => [t.querySelector(".mappa-tile-title").textContent, t.querySelector(".mappa-tile-found").textContent]));
	eq(found, [["Фехтование", "нашлось: Лихтенауэр"]], "поиск находит мысль внутри карты");
	if (device === "ipad") await page.screenshot({ path: path.join(out, `9-board-search-${device}-${theme}.png`) });
	await tapSel(page, ".mappa-tile");
	await page.waitForTimeout(60);
	eq(await page.evaluate(() => window.events), ["open:Фехтование:0"], "карта открывается на найденной мысли");

	await page.fill(".mappa-board-search", "");
	await tapText(page, ".mappa-chip", "Ветви1");
	await page.waitForTimeout(60);
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-board-grid .mappa-tile-title")].map((t) => t.textContent)), ["Фехтование"], "«Ветви» — деревья, в которые ведут двери");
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
	eq(await page.evaluate(() => window.ownFields()), { MapModal: ["mappa"], ImportReport: ["mappa"], MapView: ["mappa"], MapsView: ["mappa"], Namer: ["mappa"] }, "у окон и вкладок Mappa нет своих полей с именами, как у Obsidian");

	// дашборд с левой панели
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-tile .mappa-node", { timeout: 5000 }).catch(() => {});
	await page.waitForTimeout(200);
	const board = await page.evaluate(() => {
		const b = document.querySelector(".mappa-board");
		const r = b?.getBoundingClientRect();
		return {
			visible: !!r && r.width > 100 && r.height > 100 && !!b.closest(".workspace-leaf")?.isConnected,
			tiles: [...document.querySelectorAll(".mappa-board-grid .mappa-tile-title")].map((t) => t.textContent),
			note: window.fileText("01 Permanent Notes/010 Карты.md"),
		};
	});
	check(board.visible, "дашборд виден на вкладке");
	eq([...board.tiles].sort(), ["Путь воина", "Сера", "Фехтование"], "на дашборде все три карты");
	check((board.note ?? "").startsWith("```base"), "заметка-дашборд создана с базой для жизни без плагина");
	await page.screenshot({ path: path.join(out, `11-board-real-${device}-${theme}.png`) });

	// касание миниатюры отдельной карты — она открывается во вкладке, сразу картой
	await tapText(page, ".mappa-board-grid .mappa-tile-title", "Путь воина");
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

	// 0.5.1: «Картинкой» — PNG во вложения, открыт во вкладке; второй раз — поверх того же файла
	const imgPath = "06 Other/Archive/Files/Путь воина (карта).png";
	// 1.0: «Картинкой» — в листе «Выгрузить»
	await tapButton(page, "Выгрузить: картинка, PDF, Markdown, OPML, XMind");
	await tapButton(page, "Картинкой — PNG");
	await page.waitForFunction((p) => !!window.fileBytes(p), imgPath, { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(200);
	const saved1 = await page.evaluate((p) => ({ bytes: window.fileBytes(p), view: window.app.workspace.activeLeaf.view.getViewType(), file: window.app.workspace.activeLeaf.view.file?.path ?? null }), imgPath);
	check(!!saved1.bytes && saved1.bytes.head.join(",") === "137,80,78,71,13,10,26,10" && saved1.bytes.size > 2000, `картинка лежит в «06 Other/Archive/Files» (${JSON.stringify(saved1.bytes)})`);
	eq([saved1.view, saved1.file], ["image", imgPath], "и сразу открыта во вкладке");
	await page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-map")[0]));
	await page.waitForTimeout(150);
	await page.evaluate(() => window.command("save-map-image"));
	await page.waitForTimeout(800);
	const pngs = await page.evaluate(() => window.filePaths().filter((p) => p.endsWith(".png")));
	eq(pngs, [imgPath], "команда «Сохранить карту картинкой» пишет поверх того же файла, второго не появляется");
	await page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-map")[0]));
	await page.waitForTimeout(150);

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
	// 0.5.0: в шапке заметки-карты — значок «Картой»
	const act = await page.evaluate(() => {
		const v = window.app.workspace.activeLeaf.view;
		return [...v.containerEl.querySelectorAll(".view-action")].map((a) => a.getAttribute("aria-label"));
	});
	eq(act, ["Картой"], "в шапке заметки-карты значок «Картой»");
	await page.evaluate(() => window.app.workspace.activeLeaf.view.containerEl.querySelector('.view-action[aria-label="Картой"]').click());
	await page.waitForTimeout(200);
	eq(await page.evaluate(() => [window.app.workspace.activeLeaf.view.getViewType(), !!document.querySelector(".mappa-map-view .mappa-editor")]), ["mappa-map", true], "«Картой» — снова карта во вкладке");

	// карта внутри заметки с текстом — правкой поверх
	await page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-maps")[0]));
	await page.waitForTimeout(200);
	await tapText(page, ".mappa-board-grid .mappa-tile-title", "Сера");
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
	const tiles2 = await page.evaluate(() => [...document.querySelectorAll(".mappa-board-grid .mappa-tile-title")].map((t) => t.textContent));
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
	// список разделов открывается не всегда к следующему кадру — ждём его
	await page.waitForFunction((l) => [...document.querySelectorAll(".mappa-fmt-opt")].some((x) => x.textContent.trim() === l), name, { timeout: 1500 }).catch(() => {});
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
	await tapButton(page, "Стиль");
	const row = await page.evaluate(() => {
		const f = document.querySelector(".mappa-format");
		const r = f.getBoundingClientRect();
		const tops = [...f.querySelectorAll(".mappa-fmt-cat, .mappa-fmt-opt")].map((b) => Math.round(b.getBoundingClientRect().top));
		return { visible: r.height > 0, h: r.height, oneLine: new Set(tops).size === 1, pressed: document.querySelector(".mappa-selbar-style").getAttribute("aria-pressed") };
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
	const paths0 = await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-links path").length);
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
		return { below: a.top >= b.bottom - 1, flush: Math.abs(a.top - b.bottom) < 1.5, width: Math.abs(a.width - b.width) < 1 && Math.abs(a.left - b.left) < 1, paths: document.querySelectorAll(".mappa-editor .mappa-links path").length };
	});
	check(note.below && note.flush && note.width, `пояснение — вплотную под своей карточкой, той же ширины (${JSON.stringify(note)})`);
	// 0.5.0: пояснение — часть блока карточки, линий к нему нет
	eq(note.paths, paths0, "к пояснению нет ни линии, ни нити");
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
	await tapButton(page, "Стиль");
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
	// 0.8: «＋ Создать» → «Импорт карты»
	await page.waitForSelector(".mappa-board .mappa-board-new", { timeout: 5000 });
	await tapSel(page, ".mappa-board .mappa-board-new");
	await page.waitForSelector(".mappa-board-menu .mappa-board-import", { timeout: 2000 });
	const btn = await page.evaluate(() => {
		const b = document.querySelector(".mappa-board-import");
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: b.querySelector(".mappa-board-menu-label").textContent, fits: b.scrollWidth <= b.clientWidth + 1 };
	});
	check(btn.text === "Импорт карты" && btn.fits, `на дашборде «＋ Создать» → «Импорт карты» (${JSON.stringify(btn)})`);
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
	eq(rep.items, ["стрелки между темами — 1"], "в отчёте — что не перенесено");
	eq(
		rep.note,
		"%% карта %%\n- Фехтование\n\t- Лихтенауэр %%@цвет:киноварь значок:вопрос%%\n\t\t- пять тайных ударов %%@пояснение%%\n\t- [Мейер](https://example.org/meyer)\n\t\t- 1570\n- Где взять меч %%@свободно%%\n",
		"новая карта в папке карт (имя по центру, «Фехтование» уже было — «Фехтование 2»); свободная тема — свободным блоком",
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
	await tapButton(page, "Стиль");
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
	await tapButton(page, "⋯");
	check((await buttonBox(page, "В древо"))?.disabled === true, "«В древо» у пояснения недоступна");
	await tapSel(page, ".mappa-sheet-close");
	await page.waitForTimeout(60);
	await tapNode(page, "Сон");
	await act(page, "В древо");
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
		const bs = [...document.querySelectorAll(".mappa-top .mappa-top-btn")].filter((b) => b.offsetParent);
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
	eq(
		top.names,
		device === "iphone" ? ["Выровнять", "Отменить", "Картинкой", "Списком"] : ["Выровнять", "Отменить", "Показ", "Картинкой", "Списком"],
		"вверху «Выровнять», «Отменить», «Показ» (1.0, на iPhone — в меню вкладки), «Картинкой», «Списком»",
	);
	check(top.icons, "у каждой кнопки вверху виден пиксельный значок");
	eq(top.labels, device === "iphone" ? [false, false, false, false] : [true, true, true, true, true], device === "iphone" ? "на iPhone вверху только значки" : "на iPad вверху значки с названиями");
	check(top.titleFits, "название «Путь воина» помещается целиком");

	// фон: только мерцающий шум, сетки точек нет (0.5.0)
	const g0 = await page.evaluate(() => {
		const grain = document.querySelector(".mappa-editor .mappa-grain");
		return { grid: !!document.querySelector(".mappa-editor .mappa-grid"), grain: getComputedStyle(grain).animationName };
	});
	check(!g0.grid && g0.grain === "mappa-grain", `под картой мерцающий шум, без сетки точек (${JSON.stringify(g0)})`);
	await page.screenshot({ path: path.join(out, `16-ground-${device}-${theme}.png`) });

	// «Выровнять» — подсказка внизу, что произошло
	await tapButton(page, "Выровнять и показать всю карту");
	eq(await page.evaluate(() => document.querySelector(".mappa-hint").textContent), "Выровнено: ветки поровну, вся карта на экране", "после «Выровнять» внизу сказано, что сделано");
	if (device === "iphone") await showAll(page, 0.5);

	// пояснения тише (0.5.0): продолжение блока — пунктирная рамка, приглушённый текст, без нити
	const quiet = () =>
		page.evaluate(() => {
			const n = document.querySelector(".mappa-editor .mappa-node.is-note");
			const cs = getComputedStyle(n);
			return { opacity: cs.opacity, thread: !!document.querySelector(".mappa-editor .mappa-links path.mappa-note-line"), dashed: cs.borderBottomStyle, top: cs.borderTopWidth, faint: /\/ 0\.6|rgba\(.*, 0\.6/.test(cs.color) };
		});
	const q = await quiet();
	check(q.opacity === "1" && !q.thread && q.dashed === "dashed" && q.top === "0px" && q.faint, `пояснение: пунктирная рамка без верха, текст приглушён, нити нет (${JSON.stringify(q)})`);

	// 0.6.1: фокус — это выбор: ветка выбранной и путь к центру яркие, остальное бледнее
	await pick(page, "фехтование");
	await page.waitForTimeout(600);
	const dim = () =>
		page.evaluate(() => {
			const all = [...document.querySelectorAll(".mappa-editor .mappa-node")];
			const t = (n) => n.querySelector(".mappa-text").textContent;
			return {
				bright: all.filter((n) => !n.classList.contains("is-dim")).map(t).sort(),
				dimLines: document.querySelectorAll(".mappa-editor .mappa-links path.is-dim").length,
				opacity: getComputedStyle(all.find((n) => t(n) === "Дух")).opacity,
			};
		});
	let f = await dim();
	eq(f.bright, ["Путь воина", "Тело", "держать дистанцию", "длинный меч", "сабля", "фехтование"], "выбор: яркие выбранная ветка и путь к центру");
	check(f.dimLines > 0 && Math.abs(Number(f.opacity) - 0.62) < 0.03, `остальное чуть тише, но читается (1.4.1: 0,62) (${JSON.stringify(f)})`);
	await page.screenshot({ path: path.join(out, `16-focus-${device}-${theme}.png`) });
	// касание бледной карточки — фокус на ней
	await pick(page, "Дух");
	f = await dim();
	eq(f.bright, ["Дух", "Путь воина", "молитва"], "касание другой карточки — фокус на её ветке");
	// касание пустого места — выбор снят, всё яркое
	const ep = await emptyPoint(page, await nodeBox(page, "Путь воина"));
	await page.touchscreen.tap(ep.x, ep.y);
	await page.waitForTimeout(400);
	f = await dim();
	check(f.bright.length === 14 && f.dimLines === 0, "касание пустого места — выбор снят, всё снова яркое");
	// выбран центр — ничего не бледнеет
	await pick(page, "Путь воина");
	f = await dim();
	check(f.bright.length === 14, "выбран центр — вся карта яркая");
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

// ── 17. 0.5.0: пояснения — часть блока, направления веток, типы ветвления, свободные блоки ──
const WAY = ["- Путь воина", "\t- Тело", "\t\t- бокс", "\t\t- фехтование", "\t\t- борьба", "\t- Дух %%@>%%", "\t\t- молитва каждый день %%@пояснение%%", "\t\t- пост", "\t- Разум %%@<%%", "\t\t- логика", "\t\t- риторика"].join("\n");
/** в стенде: узел по тексту, его блок и линия к нему (в координатах холста) */
function geo(page, text) {
	return page.evaluate((t) => {
		const ed = window.editorApi;
		const walk = (n) => (n.text === t ? n : n.children.map(walk).find(Boolean));
		const n = walk(ed.doc.root);
		if (!n) return null;
		const path = [...document.querySelectorAll(".mappa-editor .mappa-links path")].find((p) => (p.dataset.ids ?? "").split(",").includes(String(n.id)));
		return { id: n.id, block: ed.canvas.blockOf(n.id), rect: ed.canvas.rectOf(n.id), dir: ed.canvas.dirOf(n.id), d: path?.getAttribute("d") ?? null, el: ed.canvas.elementOf(n.id)?.dataset.side ?? null };
	}, text);
}
function lineOf(st, text) {
	return st.serialized.find((l) => l.replace(/^\t*- /, "").startsWith(text));
}

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`17. 0.5.0: блоки с пояснениями, «Ветвление», свободные блоки (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, cdp, errors } = await open(device, theme);
	await page.evaluate((l) => window.mountEditor(l), WAY);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(150);
	if (device === "iphone") await showAll(page, 0.6);

	// пояснение — вплотную под карточкой, той же ширины; ветка «пост» выходит из середины блока
	const duh = await geo(page, "Дух");
	const note = await geo(page, "молитва каждый день");
	const post = await geo(page, "пост");
	const m = /^M\s*([-\d.]+)[ ,]+([-\d.]+)/.exec(post.d ?? "");
	check(Math.abs(note.rect.y - (duh.rect.y + duh.rect.h)) < 1 && Math.abs(note.rect.w - duh.rect.w) < 1, `пояснение — продолжение блока «Дух» (${JSON.stringify([duh.rect, note.rect])})`);
	check(!!m && Math.abs(+m[2] - (duh.block.y + duh.block.h / 2)) < 1.5 && Math.abs(+m[1] - (duh.block.x + duh.block.w)) < 8, `линия к «пост» — из середины блока (${post.d?.slice(0, 40)} · блок ${JSON.stringify(duh.block)})`);
	await page.screenshot({ path: path.join(out, `17-blocks-${device}-${theme}.png`) });

	// «Ветвление» → «Вниз» у «Тело»: ветки в ряд под ним, кромка сверху
	await pick(page, "Тело");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	const opts = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-opt")].map((b) => b.textContent.trim()));
	for (const o of ["Вправо", "Влево", "Вниз", "Вверх", "Столбиком", "Плавно", "Уступом", "Скруглённо", "Прямо", "Скобкой", "Отвязать"]) check(opts.includes(o), `в «Ветвлении» есть «${o}»`);
	await tapFmt(page, "Вниз");
	await page.waitForTimeout(80);
	let st = await state(page);
	eq(lineOf(st, "Тело"), "\t- Тело %%@вниз%%", "«Вниз» записано у «Тело»");
	eq([lineOf(st, "Дух"), lineOf(st, "Разум")], ["\t- Дух %%@>%%", "\t- Разум %%@<%%"], "стороны остальных веток не перепрыгнули");
	const telo = await geo(page, "Тело");
	const kids = await Promise.all(["бокс", "фехтование", "борьба"].map((t) => geo(page, t)));
	check(kids.every((k) => k.rect.y > telo.rect.y + telo.rect.h && k.dir === "down"), "ветки «Тело» — под ним и тоже растут вниз");
	check(kids[0].rect.x < kids[1].rect.x && kids[1].rect.x < kids[2].rect.x && Math.abs(kids[0].rect.y - kids[2].rect.y) < 1, "…в ряд слева направо");
	const edge = await page.evaluate(() => {
		const el = [...document.querySelectorAll(".mappa-editor .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "Тело");
		const cs = getComputedStyle(el);
		return [el.dataset.side, cs.borderTopWidth, cs.borderLeftWidth];
	});
	eq(edge, ["down", "4px", "1px"], "кромка цвета ветки — сверху, куда приходит линия");
	await page.screenshot({ path: path.join(out, `17-down-${device}-${theme}.png`) });

	// назад к родителю нельзя: у «бокс» (ветка вниз) «Вверх» не нажать
	await pick(page, "бокс");
	await fmtCat(page, "Структура");
	const up = await page.evaluate(() => [...document.querySelectorAll(".mappa-fmt-opt")].find((b) => b.textContent.trim() === "Вверх")?.disabled);
	eq(up, true, "у ветки, растущей вниз, «Вверх» не нажать");

	// «Столбиком» у «Разум»: друг под другом с отступом
	await pick(page, "Разум");
	await fmtCat(page, "Структура");
	await tapFmt(page, "Столбиком");
	await page.waitForTimeout(80);
	st = await state(page);
	eq(lineOf(st, "Разум"), "\t- Разум %%@столбиком%%", "«Столбиком» записано у «Разум»");
	const razum = await geo(page, "Разум");
	const [lo, ri] = await Promise.all(["логика", "риторика"].map((t) => geo(page, t)));
	check(lo.rect.y > razum.rect.y + razum.rect.h && ri.rect.y > lo.rect.y + lo.rect.h - 1 && Math.abs(lo.rect.x - ri.rect.x) < 1 && lo.rect.x > razum.rect.x, "ветки «Разум» — столбиком под ним с отступом");

	// ветвление у центра — для всей карты; ствол цвета чернил
	await pick(page, "Путь воина");
	await fmtCat(page, "Структура");
	await tapFmt(page, "Уступом");
	await page.waitForTimeout(80);
	st = await state(page);
	eq(st.serialized[0], "- Путь воина %%@ветвление:уступом%%", "«Уступом» у центра записано");
	const trunks = await page.evaluate(() => document.querySelectorAll(".mappa-editor .mappa-links path.mappa-trunk").length);
	check(trunks > 0, `у развилок — общий ствол (${trunks})`);
	// «Скобкой» у «Тело» — только его развилка и ниже
	await pick(page, "Тело");
	await fmtCat(page, "Структура");
	await tapFmt(page, "Скобкой");
	await page.waitForTimeout(80);
	st = await state(page);
	eq(lineOf(st, "Тело"), "\t- Тело %%@вниз ветвление:скобкой%%", "«Скобкой» у «Тело» записано рядом с направлением");
	const ids = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-links path")].every((p) => (p.dataset.ids ?? "") !== ""));
	check(ids, "у каждой линии — чьи это ветки (для «Фокуса»)");
	await page.screenshot({ path: path.join(out, `17-forks-${device}-${theme}.png`) });
	await tapButton(page, "Стиль");

	// свободный блок: двойное касание пустого места
	const spot = await emptyPoint(page, device === "iphone" ? { x: 200, y: 640 } : { x: 900, y: 650 });
	await page.touchscreen.tap(spot.x, spot.y);
	await page.waitForTimeout(120);
	await page.touchscreen.tap(spot.x, spot.y);
	await page.waitForTimeout(120);
	await page.keyboard.type("На полях");
	await page.keyboard.press("Escape");
	st = await state(page);
	check(/^- На полях %%@свободно -?\d+,-?\d+%%$/.test(lineOf(st, "На полях") ?? ""), `свободный блок записан после древа (${lineOf(st, "На полях")})`);
	let free = await geo(page, "На полях");
	eq([free.d, free.el], [null, null], "к свободному блоку нет линии и кромки");

	if (device === "ipad") {
		// тянуть к стороне блока «Дух» (под пояснение) — станет его веткой вниз
		const fb = await nodeBox(page, "борьба");
		const nb = await nodeBox(page, "молитва каждый день");
		await slide(page, cdp, fb, { x: nb.x, y: nb.y + nb.h / 2 + 14 });
		const live = await page.evaluate(() => ({ hint: document.querySelector(".mappa-hint").textContent, target: document.querySelector(".mappa-node.is-drop-target .mappa-text")?.textContent ?? null, side: document.querySelector(".mappa-node.is-drop-target")?.dataset.drop ?? null }));
		eq(live, { hint: "Станет веткой «Дух» — вниз", target: "Дух", side: "down" }, "у нижнего края блока подсказка: станет веткой «Дух» вниз");
		await page.screenshot({ path: path.join(out, `17-drop-side-${device}-${theme}.png`) });
		await touch(cdp, "touchEnd", []);
		await page.waitForTimeout(100);
		st = await state(page);
		const iD = st.serialized.indexOf("\t- Дух %%@>%%");
		eq(st.serialized.slice(iD, iD + 4), ["\t- Дух %%@>%%", "\t\t- молитва каждый день %%@пояснение%%", "\t\t- пост", "\t\t- борьба %%@вниз%%"], "«борьба» стала веткой «Дух» вниз");
		const [bo, mo] = [await geo(page, "борьба"), await geo(page, "молитва каждый день")];
		check(bo.rect.y > mo.rect.y + mo.rect.h, "и стоит под блоком «Дух»");

		// свободный блок на карточку — стал её веткой
		const fr = await nodeBox(page, "На полях");
		const lg = await nodeBox(page, "логика");
		await slide(page, cdp, fr, lg);
		await touch(cdp, "touchEnd", []);
		await page.waitForTimeout(100);
		st = await state(page);
		const iL = st.serialized.findIndex((l) => l.startsWith("\t\t- логика"));
		eq(st.serialized[iL + 1], "\t\t\t- На полях", "свободный блок на карточку — стал её веткой");
	} else {
		await pick(page, "На полях");
		await tapButton(page, "Стиль");
		await fmtCat(page, "Структура");
		await tapFmt(page, "Привязать к центру");
		await page.waitForTimeout(80);
		st = await state(page);
		check(/^\t- На полях %%@[<>]%%$/.test(lineOf(st, "На полях") ?? ""), `«Привязать к центру» — ветка центра (${lineOf(st, "На полях")})`);
		await tapButton(page, "Стиль");
	}

	// «Отвязать»: карточка со своей веткой — свободным блоком на том же месте
	await pick(page, "Тело");
	await tapButton(page, "Стиль");
	await fmtCat(page, "Структура");
	await page.waitForTimeout(60);
	const before = await nodeBox(page, "Тело");
	await tapFmt(page, "Отвязать");
	await page.waitForTimeout(100);
	st = await state(page);
	const iT = st.serialized.findIndex((l) => l.startsWith("- Тело"));
	check(iT > 0 && /^- Тело %%@свободно -?\d+,-?\d+ вниз ветвление:скобкой%%$/.test(st.serialized[iT]) && st.serialized[iT + 1] === "\t- бокс", `«Отвязать» — «Тело» со своими ветками свободным блоком (${st.serialized[iT]})`);
	const afterBox = await nodeBox(page, "Тело");
	check(Math.abs(afterBox.x - before.x) < 3 && Math.abs(afterBox.y - before.y) < 3, `…на том же месте (${JSON.stringify([before, afterBox])})`);
	free = await geo(page, "Тело");
	eq(free.d, null, "к отвязанному блоку линии нет");
	const kidLine = await geo(page, "бокс");
	check(!!kidLine.d, "его ветки остались с ним");
	await page.screenshot({ path: path.join(out, `17-detached-${device}-${theme}.png`) });
	await tapButton(page, "Стиль");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 18. 0.5.1: «Картинкой» — карта целиком в PNG ──
const RICH = ["- Путь воина %%@ветвление:скруглённо%%", "\t- Тело %%@стиль:Раздел%%", "\t\t- бокс", "\t\t\t- джеб", "\t\t- фехтование %%@область:охра«Клинок»%%", "\t\t\t- держать дистанцию %%@пояснение%%", "\t\t\t- длинный меч", "\t\t\t- [[Сабля]]", "\t- Дух %%@цвет:лазурь%%", "\t\t- молитва каждый день, утром и вечером %%@пояснение%%", "\t\t- [x] пост", "\t\t- **жирно** и ==выделено== и `код`", "\t- Разум %%@< вниз%%", "\t\t- логика %%@стиль:Вопрос%%", "\t\t- риторика %%@цвет:киноварь заливка:сплошная%%", "\t- Ремесло %%@<%%", "\t\t- рисунок %%@значок:книга%%", "\t\t- ~~лень~~", "- На полях %%@свободно 380,260%%"].join("\n");

/** последняя сохранённая картинка: размер, и что в ней там, где на экране карточки и линии */
const checkImage = (page, figure = false) =>
	page.evaluate(async (fig) => {
		const im = window.images[window.images.length - 1];
		if (!im) return null;
		const head = [...im.png.slice(0, 8)];
		const bmp = await createImageBitmap(new Blob([im.png], { type: "image/png" }));
		const root = fig ? document.querySelector(".mappa-figure") : document.querySelector(".mappa-editor");
		const stage = root.querySelector(".mappa-stage");
		const sw = parseFloat(stage.style.width);
		const sr = stage.getBoundingClientRect();
		const k = sr.width / sw;
		const s = bmp.width / sw;
		const cv = document.createElement("canvas");
		cv.width = bmp.width;
		cv.height = bmp.height;
		const ctx = cv.getContext("2d");
		ctx.drawImage(bmp, 0, 0);
		const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
		const px = (x, y) => {
			const i = (Math.round(y) * cv.width + Math.round(x)) * 4;
			return [data[i], data[i + 1], data[i + 2]];
		};
		const rgb = (c) => {
			const p = document.createElement("canvas").getContext("2d");
			p.fillStyle = "#000";
			p.fillStyle = c;
			p.fillRect(0, 0, 1, 1);
			return [...p.getImageData(0, 0, 1, 1).data.slice(0, 3)];
		};
		const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
		const toImg = (r) => ({ x: ((r.left - sr.left) / k) * s, y: ((r.top - sr.top) / k) * s, w: (r.width / k) * s, h: (r.height / k) * s });
		const probe = document.createElement("span");
		probe.style.color = "var(--mappa-page)";
		stage.appendChild(probe);
		const page = rgb(getComputedStyle(probe).color);
		probe.remove();
		const cards = [];
		for (const n of stage.querySelectorAll(":scope > .mappa-node")) {
			const t = n.querySelector(".mappa-text");
			const label = t.textContent;
			const cs = getComputedStyle(n);
			const bg = cs.backgroundColor === "rgba(0, 0, 0, 0)" ? null : rgb(cs.backgroundColor);
			const b = toImg(n.getBoundingClientRect());
			const tb = toImg(t.getBoundingClientRect());
			// самый частый цвет в карточке — её фон
			const counts = new Map();
			for (let y = b.y + 2 * s; y < b.y + b.h - 2 * s; y += 2)
				for (let x = b.x + 5 * s; x < b.x + b.w - 5 * s; x += 2) {
					const c = px(x, y).join(",");
					counts.set(c, (counts.get(c) ?? 0) + 1);
				}
			const top = [...counts.entries()].sort((a, c) => c[1] - a[1])[0]?.[0].split(",").map(Number) ?? [0, 0, 0];
			// текст: точки, заметно отличные от фона, внутри строки текста; самая левая — где начинается текст
			let ink = 0;
			let left = Infinity;
			for (let y = tb.y; y < tb.y + tb.h; y += 1)
				for (let x = tb.x - 2; x < tb.x + tb.w + 2; x += 1) {
					if (dist(px(x, y), top) > 60) {
						ink++;
						if (x < left) left = x;
					}
				}
			cards.push({ label, bgOk: !bg || dist(top, bg) <= 4, ink, leftOff: Math.abs(left - tb.x) / s });
		}
		// линия — её цветом в середине
		const path = root.querySelector(".mappa-links path");
		const pt = path.getPointAtLength(path.getTotalLength() / 2);
		const stroke = rgb(getComputedStyle(path).stroke);
		let line = 999;
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) line = Math.min(line, dist(px(pt.x * s + dx, pt.y * s + dy), stroke));
		return { head, w: bmp.width, h: bmp.height, sw, sh: parseFloat(stage.style.height), scale: s, corner: dist(px(3, 3), page), cards, line, title: im.title };
	}, figure);

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`18. 0.5.1: «Картинкой» — карта целиком в PNG (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await open(device, theme);
	await page.evaluate((l) => window.mountEditor(l), RICH);
	await page.waitForSelector(".mappa-editor .mappa-node");
	await page.waitForTimeout(150);
	if (device === "iphone") {
		const t = await page.evaluate(() => { const e = document.querySelector(".mappa-editor .mappa-title"); return e.scrollWidth <= e.clientWidth + 1; });
		check(t, "на iPhone с пятью значками название «Путь воина» помещается");
	}
	if (device === "iphone") await showAll(page, 0.5);
	await pick(page, "Дух");
	const selBefore = await page.evaluate(() => document.querySelector(".mappa-editor .mappa-node.is-selected .mappa-text")?.textContent ?? null);
	await tapButton(page, "Сохранить картинкой (PNG)");
	await page.waitForFunction(() => window.images.length > 0, null, { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(100);
	const hint = await page.evaluate(() => document.querySelector(".mappa-hint").textContent);
	check(/^Картинка \d+×\d+: 06 Other\/Archive\/Files\/Путь воина \(карта\)\.png$/.test(hint), `после «Картинкой» внизу — размер и где лежит (${hint})`);
	const im = await checkImage(page);
	eq(im?.head, [137, 80, 78, 71, 13, 10, 26, 10], "это PNG");
	check(!!im && Math.abs(im.scale - 3) < 0.01 && Math.abs(im.w - Math.round(im.sw * 3)) <= 1 && Math.abs(im.h - Math.round(im.sh * 3)) <= 1, `картинка втрое крупнее карты: вся карта, текст читается при увеличении (${im?.w}×${im?.h})`);
	check(im.corner <= 2, `фон — лист темы (${im.corner})`);
	const bad = im.cards.filter((c) => !c.bgOk || c.ink < 30 || c.leftOff > 3);
	check(bad.length === 0, `каждая карточка — своим фоном, текст на своём месте (${JSON.stringify(bad)})`);
	check(im.line <= 40, `линии — цветом ветки (${im.line})`);
	const sel = await page.evaluate(() => document.querySelector(".mappa-editor .mappa-node.is-selected .mappa-text")?.textContent ?? null);
	eq([selBefore, sel], ["Дух", "Дух"], "выбор не сбился");
	await page.screenshot({ path: path.join(out, `18-image-${device}-${theme}.png`) });
	const b64 = await page.evaluate(() => { const p = window.images.at(-1).png; let s = ""; for (let i = 0; i < p.length; i += 32768) s += String.fromCharCode.apply(null, p.subarray(i, i + 32768)); return btoa(s); });
	fs.writeFileSync(path.join(out, `18-map-${device}-${theme}.png`), Buffer.from(b64, "base64"));

	// большая карта: картинка мельче втрое, но не мельче экрана и не больше 24 млн точек
	if (device === "iphone") {
		const lines = ["- Большая карта"];
		for (let a = 1; a <= 8; a++) {
			lines.push(`\t- Раздел ${a}: длинное название раздела`);
			for (let b = 1; b <= 6; b++) {
				lines.push(`\t\t- Тема ${a}.${b} с пояснением подлиннее`);
				for (let c = 1; c <= 5; c++) lines.push(`\t\t\t- мысль ${a}.${b}.${c}: несколько слов, чтобы карточка была настоящей`);
			}
		}
		await page.evaluate((l) => window.mountEditor(l), lines.join("\n"));
		await page.waitForTimeout(300);
		const t0 = Date.now();
		await page.evaluate(() => window.editorApi.saveImage());
		const ms = Date.now() - t0;
		const big = await checkImage(page);
		check(big.scale >= 1 && big.scale < 3 && big.w * big.h <= 24_500_000, `большая карта: ${big.w}×${big.h}, крупнее экрана в ${big.scale.toFixed(2)} раза (${ms} мс)`);
		check(big.cards.filter((c) => !c.bgOk || c.ink < 30 || c.leftOff > 3).length === 0, "и в большой все 297 карточек на месте");
	}
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

console.log("18. 0.5.1: «Сохранить картинкой» у вклейки в заметке (iPad, светлая)");
{
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate((l) => window.mountFigure(l), RICH);
	await page.waitForSelector(".mappa-figure .mappa-node");
	await page.waitForTimeout(200);
	const labels = await page.evaluate(() => [...document.querySelectorAll(".mappa-action")].map((b) => b.getAttribute("aria-label")));
	eq(labels, ["Сохранить картинкой", "Показать списком", "Править во весь экран"], "у вклейки кнопки: картинкой, списком, во весь экран");
	await tapSel(page, '.mappa-action[aria-label="Сохранить картинкой"]');
	await page.waitForFunction(() => window.images.length > 0, null, { timeout: 15000 }).catch(() => {});
	const im = await checkImage(page, true);
	check(!!im && Math.abs(im.w - Math.round(im.sw * 3)) <= 1 && im.cards.every((c) => c.bgOk && c.ink >= 30), `вклейка — той же картинкой во всю величину, а не размером вклейки (${im?.w}×${im?.h})`);
	eq(await page.evaluate(() => window.events.filter((e) => e !== "open")), [], "касание кнопки не открывает правку");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 19. 0.6.0: привязка — id узлов, «Узел», ссылка на узел, «Привязать к…», плашки, «В древо» (задачи убраны в 0.6.4) ──
const BIND_VAULT = {
	"03 Resources/Карты/Путь воина.md": "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Противостояние\n\t\t\t- Бокс\n\t\t\t- Борьба\n\t\t- [[Фехтование]]\n\t- Дух\n",
	"03 Resources/Карты/Фехтование.md": "%% карта %%\n- Фехтование\n\t- Мейер\n\t- Лихтенауэр\n",
	"Тренировка.md": "# Тренировка\n\nПробежка утром\n- [ ] размяться\n",
};
const DAILY = "Дневник.md";
const MAP_PATH = "03 Resources/Карты/Путь воина.md";
/** вся карта активной вкладки на экране */
/** лист узла с 0.6.4: без задач */
const SHEET_ITEMS = ["✕", "Изменить текст", "В древо", "Заметку…", "Новую заметку…", "Картинку…", "Рукописный лист", "Источник…", "Связать…", "Скопировать ссылку", "Удалить"];
const fitTab = async (page) => {
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa?.session?.editor?.fit(false));
	await page.waitForTimeout(60);
};
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`19. 0.6.0: привязка — «Узел», ссылка на узел, «Привязать к…», плашки, «В древо» (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const cdp = await ctx.newCDPSession(page);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), BIND_VAULT);
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), MAP_PATH);
	await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
	await page.waitForTimeout(200);
	await fitTab(page);

	// 0.8: действия — на панели у выбранного, всё остальное — в «⋯»; «Задачи» нет
	await tapNode(page, "Бокс");
	const bar = await page.evaluate(() => {
		const b = document.querySelector(".mappa-map-view .mappa-selbar");
		const r = b.getBoundingClientRect();
		const vp = document.querySelector(".mappa-map-view .mappa-viewport").getBoundingClientRect();
		return {
			has: !!b.querySelector(".mappa-selbar-more"),
			tasks: [...document.querySelectorAll(".mappa-map-view .mappa-btn")].some((x) => x.textContent === "Задачи"),
			fit: r.width > 0 && r.left >= vp.left && r.right <= vp.right && r.top >= vp.top && r.bottom <= vp.bottom && [...b.querySelectorAll(".mappa-btn")].every((x) => x.scrollWidth <= x.clientWidth + 1 && x.getBoundingClientRect().height >= 38),
		};
	});
	eq(bar, { has: true, tasks: false, fit: true }, "у выбранной — панель с «⋯», «Задачи» нет, панель на экране и кнопки не обрезаны");
	await tapButton(page, "⋯");
	await page.waitForTimeout(80);
	eq(await page.evaluate(() => document.querySelector(".mappa-sheet .mappa-sheet-title")?.textContent ?? null), "Бокс", "«⋯» — лист узла");
	await tapSel(page, ".mappa-sheet-close");
	await page.waitForTimeout(60);

	// долгое касание «Бокс» — лист узла
	const box = await nodeBox(page, "Бокс");
	await touch(cdp, "touchStart", [box]);
	await page.waitForTimeout(750);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(100);
	const sheet = await page.evaluate(() => ({
		title: document.querySelector(".mappa-sheet .mappa-sheet-title")?.textContent ?? null,
		items: [...document.querySelectorAll(".mappa-sheet .mappa-btn")].map((b) => b.textContent),
		selected: document.querySelector(".mappa-map-view .mappa-node.is-selected .mappa-text")?.textContent ?? null,
		dragged: !!document.querySelector(".mappa-node.is-dragging"),
	}));
	eq(sheet, { title: "Бокс", items: SHEET_ITEMS, selected: "Бокс", dragged: false }, "долгое касание карточки — лист узла без задач, карточка не уехала");
	const big = await page.evaluate(() => [...document.querySelectorAll(".mappa-sheet .mappa-btn, .mappa-sheet input")].every((b) => b.getBoundingClientRect().height >= 44));
	check(big, "кнопки листа — не ниже 44 точек");
	await page.screenshot({ path: path.join(out, `19-sheet-${device}-${theme}.png`) });

	// «Скопировать ссылку»: id узла — в карту, ссылка — в буфер
	await page.evaluate(() => {
		window.__clip = null;
		navigator.clipboard.writeText = async (t) => {
			window.__clip = t;
		};
	});
	await tapText(page, ".mappa-sheet .mappa-btn", "Скопировать ссылку");
	await page.waitForTimeout(700);
	const mapText = await page.evaluate((p) => window.fileText(p), MAP_PATH);
	const id = /\t\t\t- Бокс \^([a-z][a-z0-9]{5})\n/.exec(mapText)?.[1] ?? null;
	check(!!id, `у «Бокс» в карте — id в конце строки (${JSON.stringify(mapText)})`);
	eq(await page.evaluate(() => window.__clip), `[[Путь воина#^${id}|Бокс]]`, "в буфере — ссылка на узел");
	check(!(await page.evaluate(() => !!document.querySelector(".mappa-sheet"))), "лист закрылся");
	eq(await page.evaluate(() => document.querySelectorAll(".mappa-map-view .mappa-node").length), 7, "карточек не прибавилось");
	await page.evaluate(
		([p, l]) => window.app.vault.create(p, `# Дневник\n\n- [ ] купить перчатки ${l}\n`),
		[DAILY, `[[Путь воина#^${id}|Бокс]]`],
	);
	await page.waitForTimeout(500);
	eq(await page.evaluate(() => document.querySelectorAll(".mappa-map-view .mappa-tasks").length), 0, "чек-лист в заметке не рисует счётчиков на карте");

	// «Привязать к…» из заметки: недавние сверху, поиск, узел без id получает id в своей карте
	await page.evaluate(() => window.bindLine("Тренировка.md", 3));
	await page.waitForSelector(".mappa-picker .suggestion-item");
	const first = await page.evaluate(() => document.querySelector(".mappa-picker .suggestion-item")?.textContent);
	eq(first, "Бокс · Противостояние · карта Путь воина", "в окне «Привязать к…» недавний узел сверху, строка «узел · родитель · карта»");
	await page.fill(".mappa-picker .prompt-input", "мей");
	await page.waitForTimeout(50);
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-picker .suggestion-item")].map((e) => e.textContent)), ["Мейер · карта Фехтование"], "поиск по узлам всех карт");
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForTimeout(500);
	const fen = await page.evaluate(() => window.fileText("03 Resources/Карты/Фехтование.md"));
	const mid = /\t- Мейер \^([a-z][a-z0-9]{5})\n/.exec(fen)?.[1] ?? null;
	check(!!mid, `«Мейер» получил id в своей карте (${JSON.stringify(fen)})`);
	eq((await page.evaluate(() => window.fileText("Тренировка.md"))).split("\n")[3], `- [ ] размяться [[Фехтование#^${mid}|Мейер]]`, "ссылка на узел — в конце строки");

	// плашка пути в режиме чтения: касание открывает карту на узле
	await page.evaluate(async () => {
		const leaf = window.app.workspace.getLeaf("tab");
		await leaf.openFile(window.app.vault.getAbstractFileByPath("Тренировка.md"));
	});
	await page.waitForTimeout(150);
	const pill = await page.evaluate(() => {
		const p = document.querySelector(".markdown-preview-view .mappa-bind");
		return p ? { text: p.textContent, link: !!document.querySelector(".markdown-preview-view a.internal-link[data-href*='#^']") } : null;
	});
	eq(pill, { text: "Фехтование › Мейер", link: false }, "в режиме чтения ссылка на узел — плашкой пути");
	await page.screenshot({ path: path.join(out, `19-pill-reading-${device}-${theme}.png`) });
	await tapSel(page, ".markdown-preview-view .mappa-bind");
	await page.waitForTimeout(400);
	const opened = await page.evaluate(() => ({
		file: window.app.workspace.activeLeaf.view.file?.path ?? null,
		type: window.app.workspace.activeLeaf.view.getViewType(),
		selected: window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-node.is-selected .mappa-text")?.textContent ?? null,
	}));
	eq(opened, { file: "03 Resources/Карты/Фехтование.md", type: "mappa-map", selected: "Мейер" }, "касание плашки — карта на этом узле");

	// плашка в режиме редактирования: курсор на ссылке — видна сама ссылка
	const cmState = await page.evaluate(() => {
		const v = window.cmEditor("Тренировка.md");
		const shown = v.dom.querySelector(".mappa-bind")?.textContent ?? null;
		const line = v.state.doc.line(4);
		v.dispatch({ selection: { anchor: line.to - 3 } });
		const raw = !v.dom.querySelector(".mappa-bind") && v.dom.textContent.includes("#^");
		v.dom.parentElement.remove();
		return { shown, raw };
	});
	eq(cmState, { shown: "Фехтование › Мейер", raw: true }, "в режиме редактирования — плашка, а курсор на ссылке показывает её текст");

	// «В древо»: ссылки на узлы ветки переписываются на новое древо, «Отменить» — обратно
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), MAP_PATH);
	await page.waitForTimeout(250);
	await fitTab(page);
	await tapNode(page, "Противостояние");
	await act(page, "Вырастить в отдельное древо");
	await page.waitForFunction(() => !!window.fileText("03 Resources/Карты/Противостояние.md"), null, { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(700);
	const grown = await page.evaluate((p) => ({ tree: window.fileText("03 Resources/Карты/Противостояние.md"), daily: window.fileText(p), map: window.fileText("03 Resources/Карты/Путь воина.md") }), DAILY);
	eq(grown.tree, `%% карта %%\n- Противостояние\n\t- Бокс ^${id}\n\t- Борьба\n`, "в новом древе узел с тем же id");
	check(grown.daily.includes(`[[Противостояние#^${id}|Бокс]]`), "ссылка в заметке переписана на новое древо");
	check(!grown.map.includes(`^${id}`), "у двери в прежней карте id нет — он уехал с веткой");
	await tapButton(page, "Отменить");
	await page.waitForTimeout(900);
	const back = await page.evaluate((p) => ({ tree: window.fileText("03 Resources/Карты/Противостояние.md"), daily: window.fileText(p), map: window.fileText("03 Resources/Карты/Путь воина.md") }), DAILY);
	eq([back.tree, back.daily.includes(`[[Путь воина#^${id}|Бокс]]`), back.map.includes(`- Бокс ^${id}`)], [null, true, true], "«Отменить» возвращает ветку, id и ссылки назад, новое древо удалено");

	// «Привязать заметку к…» — свойство «карта»
	await page.evaluate(() => window.plugin.binder.pickForNote(window.app.vault.getAbstractFileByPath("Тренировка.md")));
	await page.waitForSelector(".mappa-picker .suggestion-item");
	await page.fill(".mappa-picker .prompt-input", "бокс");
	await page.waitForTimeout(50);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForTimeout(300);
	check((await page.evaluate(() => window.fileText("Тренировка.md"))).startsWith(`---\nкарта: "[[Путь воина#^${id}|Бокс]]"\n---\n# Тренировка`), "«Привязать заметку к…» — ссылкой в свойстве «карта»");

	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 20. 0.6.1: один холст — влёт и вылет, «Выше», щипок, «Частью древа…», связи (силуэт за дверью — теперь «приоткрытая дверь», раздел 22) ──
const CANVAS_VAULT = {
	"03 Resources/Карты/Мой путь.md": "%% карта %%\n- Мой путь\n\t- Microcosmus\n\t- Macrocosmus\n\t\t- [[Работа]]\n",
	"03 Resources/Карты/Magnum Opus.md": "%% карта %%\n- Magnum Opus\n\t- Corpus\n\t- Spiritus\n\t\t- [[Патристика]]\n\t\t- Каббала\n\t- Anima\n\t\t- Справедливость ^just01\n",
	"03 Resources/Карты/Патристика.md": "%% карта %%\n- Патристика\n\t- Каппадокийцы\n\t\t- Василий Великий\n\t- Августин\n",
	"03 Resources/Карты/Работа.md": "%% карта %%\n- Работа\n\t- Заказы\n\t\t- Мерч [[Magnum Opus#^just01|Справедливость]]\n\t- Идеи\n",
};
const tabState = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const up = [...c.querySelectorAll(".mappa-top-btn")].find((b) => b.getAttribute("aria-label") === "На древо выше");
		return {
			title: c.querySelector(".mappa-title")?.textContent ?? null,
			selected: c.querySelector(".mappa-viewport > .mappa-stage > .mappa-node.is-selected .mappa-text")?.textContent ?? null,
			ghost: c.querySelectorAll(".mappa-ghost").length,
			peek: c.querySelectorAll(".mappa-stage > .mappa-node.is-peek").length,
			up: up ? !up.disabled : null,
			trail: [...c.querySelectorAll(".mappa-trail button")].map((b) => b.textContent),
		};
	});
const tabNode = (page, text) =>
	page.evaluate((t) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const n = [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === t);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, text);
const tapTab = async (page, text) => {
	const b = await visiblePoint(page, text, ".mappa-viewport > .mappa-stage > .mappa-node");
	if (!b) throw new Error(`нет карточки «${text}»`);
	await page.touchscreen.tap(b.x, b.y);
	await page.waitForTimeout(120);
};
const fitTabView = (page) => page.evaluate(() => window.app.workspace.activeLeaf.view.mappa?.session?.editor?.fit(false));
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`20. 0.6.1: один холст — влёт, «Выше», щипок, «Частью древа…», связи (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const cdp = await ctx.newCDPSession(page);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), CANVAS_VAULT);
	await page.evaluate(async () => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath("03 Resources/Карты/Magnum Opus.md")));
	await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
	await page.waitForTimeout(200);
	await fitTabView(page);
	let st = await tabState(page);
	eq([st.title, st.up, st.ghost, st.peek], ["Magnum Opus", false, 0, 0], "вверху «Выше» — пока некуда; ни силуэтов, ни приоткрытого на карте нет");

	// выбрал дверь — рядом настоящие карточки первых веток её древа, с названиями; карта сдвигается, чтобы они были видны
	await tapTab(page, "Патристика");
	await page.waitForTimeout(700);
	const pk = await page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const cards = [...c.querySelectorAll(".mappa-stage > .mappa-node.is-peek")];
		const vp = c.querySelector(".mappa-viewport").getBoundingClientRect();
		return {
			solid: c.querySelector(".mappa-stage").classList.contains("is-peek-solid"),
			names: cards.map((n) => n.querySelector(".mappa-text")?.textContent),
			readable: cards.every((n) => getComputedStyle(n).opacity === "1" && getComputedStyle(n).color !== "rgba(0, 0, 0, 0)"),
			onScreen: cards.every((n) => {
				const r = n.getBoundingClientRect();
				return r.left >= vp.left && r.right <= vp.right && r.top >= vp.top && r.bottom <= vp.bottom;
			}),
			ghost: c.querySelectorAll(".mappa-ghost").length,
		};
	});
	eq(pk, { solid: true, names: ["Каппадокийцы", "Августин"], readable: true, onScreen: true, ghost: 0 }, "у выбранной двери — настоящие карточки первых веток её древа, с названиями, на экране");
	await page.screenshot({ path: path.join(out, `20-peek-${device}-${theme}.png`) });
	await tapTab(page, "Каббала");
	await page.waitForTimeout(500);
	eq((await tabState(page)).peek, 0, "выбрал соседа двери — приоткрытое ушло");

	// «Войти» — влёт; «Выше» — вылет к той же двери
	await tapTab(page, "Патристика");
	await tapButton(page, "Войти в древо за этой дверью");
	await page.waitForTimeout(900);
	st = await tabState(page);
	eq([st.title, st.up, st.trail], ["Патристика", true, ["Magnum Opus", "Spiritus"]], "«Войти»: камера влетела в «Патристику», путь сверху ведёт назад");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-btn")].some((b) => b.textContent === "Готово")), false, "во вкладке после «Войти» кнопки «Готово» нет — в ней она ничего не делает");
	await page.screenshot({ path: path.join(out, `20-inside-${device}-${theme}.png`) });
	await tapButton(page, "На древо выше");
	await page.waitForTimeout(900);
	st = await tabState(page);
	await page.waitForTimeout(500);
	st = await tabState(page);
	eq([st.title, st.selected, st.ghost, st.peek], ["Magnum Opus", "Патристика", 0, 2], "«Выше»: снова Magnum Opus, выбрана дверь, рядом её древо приоткрыто");

	// щипок: развёл пальцы на двери — вошёл; свёл на всю карту — вышел
	const door = await tabNode(page, "Патристика");
	await touch(cdp, "touchStart", [
		{ x: door.x - 12, y: door.y },
		{ x: door.x + 12, y: door.y },
	]);
	for (let i = 1; i <= 8; i++) {
		await touch(cdp, "touchMove", [
			{ x: door.x - 12 - i * 14, y: door.y },
			{ x: door.x + 12 + i * 14, y: door.y },
		]);
		await page.waitForTimeout(16);
	}
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-hint").textContent), "Отпусти — войти в древо за этой дверью", "развёл пальцы на двери — подсказка «Отпусти — войти»");
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(900);
	eq((await tabState(page)).title, "Патристика", "отпустил — внутри «Патристики»");
	const mid = await page.evaluate(() => {
		const r = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
	});
	const far = Math.min(170, mid.w / 2 - 10);
	await touch(cdp, "touchStart", [
		{ x: mid.x - far, y: mid.y },
		{ x: mid.x + far, y: mid.y },
	]);
	for (let i = 1; i <= 8; i++) {
		const dd = far - ((far - 8) * i) / 8;
		await touch(cdp, "touchMove", [
			{ x: mid.x - dd, y: mid.y },
			{ x: mid.x + dd, y: mid.y },
		]);
		await page.waitForTimeout(16);
	}
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(900);
	st = await tabState(page);
	eq([st.title, st.selected], ["Magnum Opus", "Патристика"], "свёл пальцы — снова Magnum Opus, у той же двери");

	// «Частью древа…»: Magnum Opus — ветвью «Microcosmus» в «Мой путь»
	await fitTabView(page);
	await tapTab(page, "Magnum Opus");
	await tapButton(page, "⋯");
	eq((await buttonBox(page, "Сделать это древо ветвью мысли в другом древе")) !== null, true, "у центра в «⋯» — «Частью древа…»");
	await tapButton(page, "Сделать это древо ветвью мысли в другом древе");
	await page.waitForSelector(".mappa-picker .suggestion-item");
	const opts = await page.evaluate(() => [...document.querySelectorAll(".mappa-picker .suggestion-item")].map((e) => e.textContent));
	check(!opts.some((o) => /Патристика|Каппадокийцы|Magnum Opus|Каббала/.test(o)), `в окне нет ни этого древа, ни деревьев внутри него (${JSON.stringify(opts)})`);
	await page.fill(".mappa-picker .prompt-input", "micro");
	await page.waitForTimeout(50);
	await page.click(".mappa-picker .suggestion-item");
	// 0.6.2: после выбора мысли спрашивают, как соединить; здесь — дверью (заметка остаётся отдельной)
	await page.waitForSelector(".mappa-join button");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-join button")].map((b) => b.textContent)), ["Дверью", "Влить", "Отмена"], "после выбора мысли — «Как соединить?»: дверью, влить или отмена");
	await page.click(".mappa-join-door");
	await page.waitForTimeout(700);
	eq(await page.evaluate(() => window.fileText("03 Resources/Карты/Мой путь.md")), "%% карта %%\n- Мой путь\n\t- Microcosmus\n\t\t- [[Magnum Opus]]\n\t- Macrocosmus\n\t\t- [[Работа]]\n", "под «Microcosmus» в «Мой путь» — дверь в Magnum Opus");
	st = await tabState(page);
	eq(st.up, true, "теперь есть куда «Выше»");
	await tapButton(page, "На древо выше");
	await page.waitForTimeout(900);
	st = await tabState(page);
	eq([st.title, st.selected], ["Мой путь", "Magnum Opus"], "«Выше» — в «Мой путь», к двери Magnum Opus");
	await page.screenshot({ path: path.join(out, `20-attached-${device}-${theme}.png`) });

	// связь мысли с узлом другого древа — кнопка «→ …», касание — туда
	await fitTabView(page);
	await tapTab(page, "Работа");
	await tapButton(page, "Войти в древо за этой дверью");
	await page.waitForTimeout(900);
	await fitTabView(page);
	await tapTab(page, "Мерч Справедливость");
	const why = await page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-why")?.textContent ?? null);
	eq(why, "→ Magnum Opus › Справедливость", "у мысли со ссылкой на узел — кнопка связи");
	await tapSel(page, ".mappa-map-view .mappa-why");
	await page.waitForTimeout(900);
	st = await tabState(page);
	eq([st.title, st.selected], ["Magnum Opus", "Справедливость"], "касание — то древо, выбран тот узел");

	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 21. 0.6.2: карта в фоне — «куча» карточек ──
// Пока вкладка с картой скрыта, правки заметок (синхронизация, дверь стала настоящей) пересобирали карточки без замеров:
// карточки сбивались в одну точку, а линии оставались на местах. Теперь скрытая карта не трогается и догоняет сама.
const BG_VAULT = {
	"03 Resources/Карты/Развитие.md": "%% карта %%\n- Развитие\n\t- Микрокосм %%@>%%\n\t\t- [[Будущее]]\n\t\t- Дух\n\t- Макрокосм %%@<%%\n\t\t- Работа %%@-200,60%%\n",
};
/** места карточек и линий на открытой вкладке */
const bgProbe = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const nodes = [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")];
		const spots = nodes.map((n) => `${n.querySelector(".mappa-text")?.textContent}@${n.style.left}|${n.style.top}`);
		const ed = window.app.workspace.activeLeaf.view.mappa.session.editor;
		return {
			n: nodes.length,
			unset: nodes.filter((n) => !n.style.left || !n.style.top).length,
			distinct: new Set(nodes.map((n) => `${n.style.left}|${n.style.top}`)).size,
			paths: c.querySelectorAll(".mappa-stage > .mappa-links path").length,
			spots,
			stale: ed.canvas.needsCatchUp(),
		};
	});
/** вкладка ушла на задний план; кадр успевает отрисоваться скрытым, как на устройстве, где вкладка скрыта подолгу */
const bgHide = async (page) => {
	await page.evaluate(() => {
		const leaf = window.app.workspace.activeLeaf.containerEl.closest(".workspace-leaf");
		window.__bg = leaf;
		leaf.style.setProperty("display", "none", "important");
	});
	await page.waitForTimeout(120);
};
const bgShow = (page) => page.evaluate(() => window.__bg.style.removeProperty("display"));
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`21. 0.6.2: карта в фоне — без «кучи» (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), BG_VAULT);
	await page.evaluate(async () => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath("03 Resources/Карты/Развитие.md")));
	await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
	await page.waitForTimeout(200);
	await fitTabView(page);
	const before = await bgProbe(page);
	eq([before.n, before.unset, before.distinct, before.paths, before.stale], [6, 0, 6, 5, false], "карта открыта: 6 карточек на своих местах, 5 линий");

	// вкладка ушла на задний план; пока её не видно, указатель сообщил, что двери поменялись
	await bgHide(page);
	await page.evaluate(() => {
		const ed = window.app.workspace.activeLeaf.view.mappa.session.editor;
		ed.refreshDoors();
	});
	let mid = await bgProbe(page);
	eq(mid.spots, before.spots, "пока вкладка скрыта, карточки стоят где стояли (не сбились в кучу)");
	eq([mid.unset, mid.paths, mid.stale], [0, 5, true], "скрытая карта ждёт пересборки, старые линии и карточки целы");

	// вернулись: карта сама встаёт на места, без «подёргать и покрутить»
	await bgShow(page);
	await page.waitForTimeout(400);
	let after = await bgProbe(page);
	eq([after.n, after.unset, after.distinct, after.paths, after.stale], [6, 0, 6, 5, false], "вернулись на вкладку: всё на своих местах, пересборка догнала");
	eq(after.spots, before.spots, "карточки там же, где были");

	// настоящая цепочка: в хранилище появилась заметка-карта — дверь стала настоящей, пока вкладка скрыта
	await bgHide(page);
	await page.evaluate(async () => {
		await window.app.vault.create("03 Resources/Карты/Будущее.md", "%% карта %%\n- Будущее\n\t- Планы\n");
	});
	await page.waitForTimeout(2500);
	mid = await bgProbe(page);
	eq([mid.unset, mid.paths], [0, 5], "после изменений в хранилище скрытая карта по-прежнему цела");
	await bgShow(page);
	await page.waitForTimeout(400);
	after = await bgProbe(page);
	eq([after.n, after.unset, after.distinct, after.paths, after.stale], [6, 0, 6, 5, false], "дверь стала настоящей, а карта собралась без кучи");
	const door = await page.evaluate(() => !!window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport > .mappa-stage > .mappa-node[data-door]"));
	check(door, "у «Будущее» теперь значок двери — пересборка не потерялась");

	// предохранитель: даже если наблюдатель размера не сработал, любое движение карты ставит всё на места
	await bgHide(page);
	await page.evaluate(() => {
		const ed = window.app.workspace.activeLeaf.view.mappa.session.editor;
		ed.canvas.watcher.disconnect();
		ed.refreshDoors();
	});
	await bgShow(page);
	await page.waitForTimeout(150);
	eq((await bgProbe(page)).stale, true, "наблюдатель отключён — карта ещё ждёт");
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa.session.editor.applyTransform());
	after = await bgProbe(page);
	eq([after.unset, after.distinct, after.paths, after.stale], [0, 6, 5, false], "любое движение карты догоняет пересборку");

	// «Выровнять» после всего этого
	await tapButton(page, "Выровнять и показать всю карту");
	await page.waitForTimeout(250);
	after = await bgProbe(page);
	eq([after.unset, after.distinct, after.paths], [0, 6, 5], "«Выровнять»: карточки на местах, линии при них");
	await page.screenshot({ path: path.join(out, `21-background-${device}-${theme}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// первая сборка скрытой карты (вкладку открыли в фоне): появится — карточки встанут
{
	console.log("21. 0.6.2: карта собрана скрытой, потом показана (iPad, светлая)");
	const { page, ctx, errors } = await open("ipad", "light");
	await page.evaluate(() => (document.getElementById("app").style.display = "none"));
	await page.evaluate((l) => window.mountEditor(l, { tab: true }), TRIA);
	const hidden = await page.evaluate(() => [...document.querySelectorAll(".mappa-editor .mappa-stage > .mappa-node")].length);
	eq(hidden, 10, "скрытая карта собрала карточки");
	await page.evaluate(() => (document.getElementById("app").style.display = ""));
	await page.waitForTimeout(400);
	const shown = await page.evaluate(() => {
		const nodes = [...document.querySelectorAll(".mappa-editor .mappa-stage > .mappa-node")];
		return { n: nodes.length, unset: nodes.filter((n) => !n.style.left).length, distinct: new Set(nodes.map((n) => `${n.style.left}|${n.style.top}`)).size, paths: document.querySelectorAll(".mappa-editor .mappa-links path").length };
	});
	eq(shown, { n: 10, unset: 0, distinct: 10, paths: 9 }, "показали — все 10 карточек на своих местах, 9 линий");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 22. 0.6.2: приоткрытая дверь ──
// Дверь — конечная ветка. Выбрана сама дверь — рядом настоящие карточки первых веток её древа, остальные плавно раздвигаются, дверь стоит.
// Выбрана карточка выше по ветке — бледные контуры, чем ближе, тем ярче. В заметку и в историю отмены ничего не попадает.
const PEEK_VAULT = {
	"03 Resources/Карты/Magnum Opus.md": [
		"%% карта %%",
		"- Magnum Opus",
		"\t- Corpus %%@<%%",
		"\t\t- Тело",
		"\t\t- Вода",
		"\t- Spiritus %%@>%%",
		"\t\t- Мистика",
		"\t\t\t- Школы",
		"\t\t\t\t- [[Патристика]]",
		"\t\t\t\t- Суфизм",
		"\t\t\t- Практики",
		"\t\t- Философия",
		"\t- Anima %%@<%%",
		"\t\t- Справедливость",
		"\t\t\t- Дверь слева [[Левое древо]]",
		"\t\t\t- Пустая [[Пустое]]",
		"\t\t\t- С ветками [[Левое древо]]",
		"\t\t\t\t- Своя ветка",
		"\t\t- Мудрость",
		"",
	].join("\n"),
	"03 Resources/Карты/Патристика.md": [
		"%% карта %%",
		"- Патристика",
		"\t- Каппадокийцы",
		"\t\t- Василий Великий",
		"\t\t- Григорий Богослов",
		"\t- Августин",
		"\t\t- Исповедь",
		"\t- Ориген",
		"\t- Иоанн Златоуст",
		"\t- Ефрем Сирин",
		"\t- Максим Исповедник",
		"\t- Дионисий Ареопагит",
		"\t- Иоанн Дамаскин",
		"",
	].join("\n"),
	"03 Resources/Карты/Левое древо.md": ["%% карта %%", "- Левое древо", "\t- Первое", "\t- Второе", "\t\t- Глубже", "\t- Третье", ""].join("\n"),
	"03 Resources/Карты/Пустое.md": "%% карта %%\n- Пустое\n",
};
const PEEK_FILE = "03 Resources/Карты/Magnum Opus.md";
const PEEK_SEVEN = ["Каппадокийцы", "Августин", "Ориген", "Иоанн Златоуст", "Ефрем Сирин", "Максим Исповедник", "ещё 2"];
const peekRead = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const st = c.querySelector(".mappa-stage");
		const cards = [...c.querySelectorAll(".mappa-stage > .mappa-node.is-peek")];
		const vp = c.querySelector(".mappa-viewport").getBoundingClientRect();
		return {
			level: Number(st.style.getPropertyValue("--mappa-peek") || 0),
			solid: st.classList.contains("is-peek-solid"),
			peeking: c.querySelector(".mappa-editor").classList.contains("is-peeking"),
			names: cards.map((n) => n.querySelector(".mappa-text")?.textContent),
			opacity: cards.map((n) => Math.round(Number(getComputedStyle(n).opacity) * 100) / 100),
			ghostText: cards[0] ? getComputedStyle(cards[0]).color : null,
			readOnly: cards.every((n) => getComputedStyle(n).pointerEvents === "none" && !n.querySelector("[contenteditable]") && !n.dataset.door),
			onScreen: cards.every((n) => {
				const r = n.getBoundingClientRect();
				return r.left >= vp.left - 1 && r.right <= vp.right + 1 && r.top >= vp.top - 1 && r.bottom <= vp.bottom + 1;
			}),
			handles: [...c.querySelectorAll(".mappa-handle")].map((h) => Number(getComputedStyle(h).opacity)),
			selected: c.querySelector(".mappa-viewport > .mappa-stage > .mappa-node.is-selected:not(.is-peek) .mappa-text")?.textContent ?? null,
		};
	});
/** карточки на экране вместе (кроме почти невидимых) — не налезают ли друг на друга */
const peekOverlaps = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const cards = [...c.querySelectorAll(".mappa-stage > .mappa-node")]
			.filter((n) => Number(getComputedStyle(n).opacity) > 0.05)
			.map((n) => ({ t: n.querySelector(".mappa-text")?.textContent, r: n.getBoundingClientRect() }));
		const bad = [];
		for (let i = 0; i < cards.length; i++)
			for (let j = i + 1; j < cards.length; j++) {
				const a = cards[i].r;
				const b = cards[j].r;
				if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(`${cards[i].t} × ${cards[j].t}`);
			}
		return bad;
	});
const peekCard = (page, text) =>
	page.evaluate((t) => {
		const n = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-stage > .mappa-node.is-peek")].find((x) => x.querySelector(".mappa-text")?.textContent === t);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right };
	}, text);
const peekCenter = (page, text) =>
	page.evaluate((t) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const ed = window.app.workspace.activeLeaf.view.mappa.session.editor;
		const n = [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node:not(.is-peek)")].find((x) => x.querySelector(".mappa-text")?.textContent === t);
		ed.centerOn(ed.map.find(Number(n.dataset.id)));
	}, text);
const peekTap = async (page, text, wait = 700) => {
	await tapTab(page, text);
	await page.waitForTimeout(wait);
};
/** выбрать дверь «Патристика»: касание по имени уже выбранной двери входит в неё, поэтому сперва — «Школы» */
const peekDoor = async (page) => {
	await peekTap(page, "Школы", 400);
	await peekTap(page, "Патристика");
};
const peekUndoDisabled = (page) => page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector('.mappa-top-btn[aria-label="Отменить"]').disabled);
const peekFileText = (page) => page.evaluate((p) => window.fileText(p), PEEK_FILE);
const peekOpen = async (browserCtx, device, theme, vault = PEEK_VAULT) => {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true, ...browserCtx });
	const page = await ctx.newPage();
	const cdp = await ctx.newCDPSession(page);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), vault);
	await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), PEEK_FILE);
	await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
	await page.waitForTimeout(300);
	return { page, ctx, cdp, errors };
};

{
	console.log("22. 0.6.2: приоткрытая дверь — рядом бледные контуры, у двери настоящие карточки, ничего не пишется (iPad, светлая)");
	const { page, ctx, cdp, errors } = await peekOpen({}, "ipad", "light");
	await fitTabView(page);
	const text0 = await peekFileText(page);

	// ближе к двери — ярче: «Spiritus» (3 шага), «Мистика» (2), «Школы» (1)
	await peekCenter(page, "Школы");
	for (const [t, lvl] of [
		["Spiritus", 0.2],
		["Мистика", 0.34],
		["Школы", 0.55],
	]) {
		await peekTap(page, t);
		const ps = await peekRead(page);
		eq([ps.solid, ps.level, ps.names.length, ps.peeking], [false, lvl, 7, false], `выбрана «${t}»: рядом бледные контуры, видимость ${lvl}`);
		check(Math.abs(ps.opacity[0] - lvl) < 0.03, `у контуров видимость как заявлена (${ps.opacity[0]} при ${lvl})`);
		eq(ps.ghostText, "rgba(0, 0, 0, 0)", "в контурах нет текста — только «здесь что-то есть»");
		check(ps.handles.every((o) => o === 1), "«+» у выбранной карточки на месте (контуры ничего не занимают)");
		if (lvl === 0.2) await page.screenshot({ path: path.join(out, "22-near-far-ipad-light.png") });
		if (lvl === 0.55) await page.screenshot({ path: path.join(out, "22-near-ipad-light.png") });
	}
	// соседи двери и не та ветка — ничего
	for (const t of ["Суфизм", "Практики", "Magnum Opus"]) {
		await peekTap(page, t, 500);
		eq((await peekRead(page)).names, [], `выбрана «${t}»: рядом с дверью пусто`);
	}

	// выбрал саму дверь: настоящие карточки; остальные раздвинулись, дверь стоит
	await peekTap(page, "Школы");
	const door0 = await nodeBox(page, "Патристика");
	const sib0 = await nodeBox(page, "Суфизм");
	await peekTap(page, "Патристика");
	let ps = await peekRead(page);
	eq(ps.names, PEEK_SEVEN, "у двери — первые шесть веток её древа и «ещё 2», по порядку из заметки");
	eq(ps.opacity, [1, 1, 1, 0.5, 0.26, 0.14, 0.5], "первые три чёткие, дальше уходят в прозрачность");
	eq([ps.solid, ps.level, ps.peeking, ps.readOnly], [true, 1, true, true], "настоящие карточки только для чтения (не ловят пальцы, не правятся, не двери)");
	check(ps.ghostText !== "rgba(0, 0, 0, 0)", "текст читается");
	eq(ps.handles, [0], "у раскрытой двери «+» спрятан — новая ветка встала бы поверх чужих карточек");
	const door1 = await nodeBox(page, "Патристика");
	const sib1 = await nodeBox(page, "Суфизм");
	check(Math.abs(door1.x - door0.x) <= 1 && Math.abs(door1.y - door0.y) <= 1, `дверь стоит на месте экрана (${door0.x},${door0.y} → ${door1.x},${door1.y})`);
	check(Math.abs(sib1.y - sib0.y) > 30, `«Суфизм» разъехался (${Math.round(sib0.y)} → ${Math.round(sib1.y)})`);
	eq(await peekOverlaps(page), [], "в раздвинутой карте карточки друг на друга не налезают");
	eq(await peekFileText(page), text0, "в заметку ничего не записано");
	eq(await peekUndoDisabled(page), true, "в истории отмены ничего не появилось");
	await page.screenshot({ path: path.join(out, "22-solid-ipad-light.png") });

	// снял выбор — всё возвращается, как было до приоткрытия
	const e = await emptyPoint(page, { x: 0, y: 0 });
	await page.touchscreen.tap(e.x, e.y);
	await page.waitForTimeout(700);
	const doorC = await nodeBox(page, "Патристика");
	const sibC = await nodeBox(page, "Суфизм");
	eq((await peekRead(page)).names, [], "снял выбор — приоткрытое ушло");
	check(Math.abs(doorC.x - door0.x) <= 1 && Math.abs(doorC.y - door0.y) <= 1, "дверь не сдвинулась и при закрытии");
	check(Math.abs(sibC.y - sib0.y) <= 1 && Math.abs(sibC.x - sib0.x) <= 1, `«Суфизм» вернулся на своё место (${Math.round(sib0.y)} → ${Math.round(sibC.y)})`);
	eq(await peekFileText(page), text0, "заметка по-прежнему та же");

	// касание по приоткрытой карточке — «Войти»
	await fitTabView(page);
	await peekTap(page, "Патристика");
	const tapAt = await peekCard(page, "Августин");
	await page.touchscreen.tap(tapAt.x, tapAt.y);
	await page.waitForTimeout(1000);
	let st = await tabState(page);
	eq([st.title, st.peek], ["Патристика", 0], "касание по ветке приоткрытого древа — вошёл в него");
	await tapButton(page, "На древо выше");
	await page.waitForTimeout(1000);
	st = await tabState(page);
	eq([st.title, st.selected], ["Magnum Opus", "Патристика"], "«Выше» — обратно к двери");

	// правка текста двери: приоткрытое уходит, потом возвращается
	await act(page, "Изменить текст");
	await page.waitForTimeout(600);
	ps = await peekRead(page);
	eq([ps.names.length, ps.peeking], [0, false], "пока правлю текст двери, приоткрытого нет");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(800);
	ps = await peekRead(page);
	eq([ps.names.length, ps.solid, ps.peeking], [7, true, true], "закончил правку — приоткрытое вернулось");
	eq(await peekFileText(page), text0, "правка без изменений ничего не записала");

	// тянуть дверь: приоткрытое убирается сразу, карточка идёт за пальцем без «съезжания»
	await fitTabView(page);
	await peekDoor(page);
	const from = await tabNode(page, "Патристика");
	// в пустое место карты (не на другую карточку): у древа по порядку дверь возвращается на своё место (1.1)
	const to = await emptyPoint(page, { x: from.x + 60, y: from.y + 140 });
	await slide(page, cdp, from, to);
	await page.waitForTimeout(300);
	const dragged = await tabNode(page, "Патристика");
	eq((await peekRead(page)).names, [], "пока дверь в руке, приоткрытого рядом нет");
	check(Math.abs(dragged.x - to.x) <= 4 && Math.abs(dragged.y - to.y) <= 4, `карточка под пальцем, карта под рукой не едет (${Math.round(dragged.x)},${Math.round(dragged.y)} при пальце ${to.x},${to.y})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(1300);
	eq(await peekFileText(page), text0, "отпустил в пустом месте — дверь вернулась, заметка как была");
	ps = await peekRead(page);
	check(ps.names.length === 0 || ps.names.length === 7, `приоткрытое целое (${ps.names.length} карточек)`);
	check(new Set(ps.names).size === ps.names.length, "и без повторов");

	// у двери своя ветка: приоткрывать нечего; «Отменить» возвращает как было
	await fitTabView(page);
	await peekCenter(page, "Патристика");
	await peekDoor(page);
	await tapButton(page, "+ Ветка");
	await page.keyboard.type("Новая");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(700);
	ps = await peekRead(page);
	eq(ps.names, [], "у двери появилась своя ветка — приоткрывать нечего");
	await tapButton(page, "Отменить");
	await page.waitForTimeout(1300);
	eq(await peekFileText(page), text0, "«Отменить» убрал ветку — заметка как была");

	// левая дверь: ветки налево
	await fitTabView(page);
	await peekCenter(page, "Справедливость");
	await peekTap(page, "Справедливость");
	ps = await peekRead(page);
	eq([ps.solid, ps.level, ps.names], [false, 0.55, ["Первое", "Второе", "Третье"]], "рядом с левой дверью — контуры её древа");
	await peekTap(page, "Дверь слева Левое древо");
	ps = await peekRead(page);
	eq([ps.solid, ps.names, ps.opacity], [true, ["Первое", "Второе", "Третье"], [1, 1, 1]], "у левой двери — её ветки, все чёткие (их три)");
	const leftDoor = await tabNode(page, "Дверь слева Левое древо");
	const leftEdge = await page.evaluate(() => {
		const n = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === "Дверь слева Левое древо");
		return n.getBoundingClientRect().left;
	});
	const firstLeft = await peekCard(page, "Первое");
	check(firstLeft.right <= leftEdge + 2, `у левой двери ветки слева от неё (${Math.round(firstLeft.right)} ≤ ${Math.round(leftEdge)})`);
	check(!!leftDoor, "левая дверь на месте");
	eq(await peekOverlaps(page), [], "слева тоже ничего не налезает");
	await page.screenshot({ path: path.join(out, "22-left-ipad-light.png") });
	// пустое древо и дверь со своими ветками — приоткрывать нечего
	for (const [t, why] of [
		["Пустая Пустое", "древо за ней пустое"],
		["С ветками Левое древо", "у неё свои ветки"],
	]) {
		await peekTap(page, t, 500);
		eq((await peekRead(page)).names, [], `у двери «${t}» приоткрывать нечего: ${why}`);
	}

	// вложенное древо поменялось, пока дверь выбрана
	await fitTabView(page);
	await peekDoor(page);
	await page.evaluate(async () => {
		const f = window.app.vault.getAbstractFileByPath("03 Resources/Карты/Патристика.md");
		const text = await window.app.vault.read(f);
		await window.app.vault.modify(f, text.replace("- Патристика\n", "- Патристика\n\t- Новая ветка наверху\n"));
	});
	await page.waitForTimeout(3000);
	ps = await peekRead(page);
	eq(ps.names[0], "Новая ветка наверху", "вложенную заметку дописали — приоткрытое перестроилось");
	eq([ps.names.length, ps.solid], [7, true], "всё ещё шесть веток и «ещё»");
	eq(await peekOverlaps(page), [], "после перестройки ничего не налезает");

	// «Выровнять» при раскрытой двери: всё остаётся на своих местах
	await tapButton(page, "Выровнять и показать всю карту");
	await page.waitForTimeout(800);
	ps = await peekRead(page);
	eq([ps.names.length, ps.solid, ps.selected], [7, true, "Патристика"], "«Выровнять»: дверь осталась выбранной, рядом её ветки");
	eq(await peekOverlaps(page), [], "после «Выровнять» ничего не налезает");

	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("22. 0.6.2: «Картинкой» при приоткрытой двери — в картинке приоткрытого нет, потом оно возвращается (iPad, светлая)");
	const { page, ctx, errors } = await peekOpen({}, "ipad", "light");
	await fitTabView(page);
	const text0 = await peekFileText(page);
	const pngOf = () =>
		page.evaluate(() => {
			const k = [...window.app.vault.binary.keys()].find((p) => p.endsWith(".png"));
			const b = k ? window.app.vault.binary.get(k) : null;
			if (!b) return null;
			const dv = new DataView(b.buffer, b.byteOffset);
			let s = "";
			for (const x of b) s += String.fromCharCode(x);
			return { w: dv.getUint32(16), h: dv.getUint32(20), b64: btoa(s) };
		});
	/** сколько точек двух картинок заметно различаются (шум сглаживания в пару тонов не в счёт) */
	const pngDiff = (a, b) =>
		page.evaluate(
			async ([x, y]) => {
				const load = async (b64) => {
					const bin = atob(b64);
					const u = new Uint8Array(bin.length);
					for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
					const bmp = await createImageBitmap(new Blob([u], { type: "image/png" }));
					const cv = document.createElement("canvas");
					cv.width = bmp.width;
					cv.height = bmp.height;
					const ctx = cv.getContext("2d");
					ctx.drawImage(bmp, 0, 0);
					return ctx.getImageData(0, 0, cv.width, cv.height).data;
				};
				const [p, q] = await Promise.all([load(x), load(y)]);
				let n = 0;
				for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 24) n++;
				return n;
			},
			[a.b64, b.b64],
		);
	/** «Картинкой» и назад на карту: сохранённая картинка открывается во вкладке и забирает на себя экран */
	const exportMap = async () => {
		await tapButton(page, "Выгрузить: картинка, PDF, Markdown, OPML, XMind");
		await tapButton(page, "Картинкой — PNG");
		await page.waitForFunction(() => window.app.workspace.activeLeaf.view.getViewType() === "image", null, { timeout: 15000 });
		await page.waitForTimeout(300);
		const png = await pngOf();
		await page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-map")[0]));
		await page.waitForTimeout(1000);
		return png;
	};
	await peekTap(page, "Практики");
	eq((await peekRead(page)).names, [], "выбрана «Практики»: приоткрытого нет");
	const base = await exportMap();
	check(!!base && base.w > 1000 && base.h > 100, `картинка без приоткрытого: ${JSON.stringify(base && { w: base.w, h: base.h })}`);

	await peekTap(page, "Школы");
	let ps = await peekRead(page);
	eq([ps.solid, ps.names.length], [false, 7], "выбрана «Школы»: рядом бледные контуры");
	const ghost = await exportMap();
	eq([ghost.w, ghost.h, await pngDiff(base, ghost)], [base.w, base.h, 0], "с бледными контурами рядом картинка та же, что без них: размер и каждая точка");
	ps = await peekRead(page);
	eq([ps.solid, ps.level, ps.names.length], [false, 0.55, 7], "после «Картинкой» контуры на месте");

	await peekTap(page, "Патристика");
	ps = await peekRead(page);
	eq([ps.solid, ps.names.length, ps.peeking], [true, 7, true], "выбрана дверь: рядом её настоящие карточки, карта раздвинута");
	const solid = await exportMap();
	eq([solid.w, solid.h, await pngDiff(base, solid)], [base.w, base.h, 0], "с раскрытой дверью картинка та же: карта не раздвинута, карточек древа за дверью в ней нет");
	ps = await peekRead(page);
	eq([ps.solid, ps.names.length, ps.peeking, ps.selected], [true, 7, true, "Патристика"], "после «Картинкой» дверь снова раскрыта");
	eq(await peekOverlaps(page), [], "и ничего не налезает");
	eq(await peekFileText(page), text0, "заметка не тронута");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("22. 0.6.2: «Уменьшение движения» — приоткрытое сразу, без плавности (iPad, светлая)");
	const { page, ctx, errors } = await peekOpen({ reducedMotion: "reduce" }, "ipad", "light");
	await fitTabView(page);
	await peekCenter(page, "Школы");
	await peekTap(page, "Школы", 150);
	const sib0 = await nodeBox(page, "Суфизм");
	await peekTap(page, "Патристика", 150);
	let ps = await peekRead(page);
	const sib1 = await nodeBox(page, "Суфизм");
	eq([ps.solid, ps.opacity.slice(0, 3)], [true, [1, 1, 1]], "карточки у двери сразу чёткие");
	check(Math.abs(sib1.y - sib0.y) > 30, "остальные раздвинулись сразу, без плавности");
	await peekTap(page, "Суфизм", 150);
	ps = await peekRead(page);
	eq(ps.names, [], "выбрал соседа — приоткрытое сразу ушло");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("22. 0.6.2: приоткрытая дверь на iPhone (тёмная)");
	const { page, ctx, errors } = await peekOpen({}, "iphone", "dark");
	await fitTabView(page);
	await peekTap(page, "Патристика");
	const ps = await peekRead(page);
	eq([ps.names.length, ps.solid, ps.onScreen], [7, true, true], "на iPhone: рядом с выбранной дверью её ветки, все целиком на экране");
	eq(await peekOverlaps(page), [], "и ничего не налезает");
	await page.screenshot({ path: path.join(out, "22-solid-iphone-dark.png") });
	const tapAt = await peekCard(page, "Каппадокийцы");
	await page.touchscreen.tap(tapAt.x, tapAt.y);
	await page.waitForTimeout(1000);
	eq((await tabState(page)).title, "Патристика", "касание по приоткрытой ветке — вошёл в древо");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 23. 0.6.2: «Влить» — древо за дверью становится частью карты ──
// Дверь ведёт в отдельное древо. «Влить древо сюда» убирает разделённость: ветки древа — обычные ветки этой карты,
// заметка древа уходит в корзину, ссылки на неё и на её узлы ведут на новое место, «Отменить» возвращает всё как было.
const MERGE_FILE = "03 Resources/Карты/Путь.md";
const MERGE_NESTED = "03 Resources/Карты/Добродетели.md";
const MERGE_ETHICS = "Этика.md";
const MERGE_PATH_TEXT = ["%% карта %%", "- Путь", "\t- Микрокосм", "\t- Макрокосм", "\t\t- [[Добродетели|Кардинальные добродетели]]", "\t\t- Вера", ""].join("\n");
const MERGE_NESTED_TEXT = ["%% карта %%", "- Кардинальные добродетели ^dobr01", "\t- Мудрость ^mudr01", "\t- Справедливость", "\t\t- Равенство", "\t- Мужество", "\t- Умеренность", ""].join("\n");
const MERGE_ETHICS_TEXT = "# Этика\n\nЧетыре добродетели: [[Добродетели]] и [[Добродетели|вот они]].\nПро мудрость: [[Добродетели#^mudr01|Мудрость]].\nА это про [[Путь]].\n";
const MERGE_VAULT = { [MERGE_FILE]: MERGE_PATH_TEXT, [MERGE_NESTED]: MERGE_NESTED_TEXT, [MERGE_ETHICS]: MERGE_ETHICS_TEXT };
const MERGED_PATH_TEXT = [
	"%% карта %%",
	"- Путь",
	"\t- Микрокосм",
	"\t- Макрокосм",
	"\t\t- Кардинальные добродетели ^dobr01",
	"\t\t\t- Мудрость ^mudr01",
	"\t\t\t- Справедливость",
	"\t\t\t\t- Равенство",
	"\t\t\t- Мужество",
	"\t\t\t- Умеренность",
	"\t\t- Вера",
	"",
].join("\n");
const MERGED_ETHICS_TEXT = "# Этика\n\nЧетыре добродетели: [[Путь#^dobr01|Добродетели]] и [[Путь#^dobr01|вот они]].\nПро мудрость: [[Путь#^mudr01|Мудрость]].\nА это про [[Путь]].\n";
const DOOR_NAME = "Кардинальные добродетели";
const BRANCHES = ["Мудрость", "Справедливость", "Равенство", "Мужество", "Умеренность"];

const mergeOpen = async (device, theme, vault, file) => {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), vault);
	if (file) {
		await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), file);
		await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
		await page.waitForTimeout(300);
		await fitTabView(page);
	}
	return { page, ctx, errors };
};
const mergeFiles = (page) => page.evaluate(([a, b, c]) => ({ path: window.fileText(a), nested: window.fileText(b), ethics: window.fileText(c) }), [MERGE_FILE, MERGE_NESTED, MERGE_ETHICS]);
/** настоящие карточки карты (не приоткрытые) в активной вкладке */
const realCards = (page) =>
	page.evaluate(() => [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node:not(.is-peek) .mappa-text")].map((n) => n.textContent));
const openDoorSheet = async (page) => {
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
};
const sheetInfo = (page) =>
	page.evaluate(() => {
		const m = document.querySelector(".mappa-sheet .mappa-sheet-merge");
		return { merge: m ? { text: m.textContent, disabled: m.disabled } : null, warn: document.querySelector(".mappa-sheet-note.is-warn")?.textContent ?? null };
	});
const hintText = (page) => page.evaluate(() => document.querySelector(".mappa-hint")?.textContent ?? "");
const waitNestedGone = (page, file = MERGE_NESTED) => page.waitForFunction((p) => window.fileText(p) === null, file, { timeout: 6000 });

{
	console.log("23. 0.6.2: «Влить» из листа двери — ветки становятся ветками карты, заметка в корзину, ссылки за ветками, «Отменить» возвращает всё (iPad, светлая)");
	const { page, ctx, errors } = await mergeOpen("ipad", "light", MERGE_VAULT, MERGE_FILE);
	await tapTab(page, DOOR_NAME);
	await page.waitForTimeout(700);
	eq((await peekRead(page)).names.length > 0, true, "до слияния: у выбранной двери приоткрыто её древо");
	await page.screenshot({ path: path.join(out, "23-before-ipad-light.png") });
	await openDoorSheet(page);
	eq(await sheetInfo(page), { merge: { text: "Влить древо сюда", disabled: false }, warn: null }, "в листе двери есть «Влить древо сюда», и его можно коснуться");
	await tapSel(page, ".mappa-sheet-merge");
	const pane = await page.evaluate(() => ({
		title: document.querySelector(".mappa-sheet-title")?.textContent,
		note: document.querySelector(".mappa-sheet .mappa-sheet-note")?.textContent ?? "",
		buttons: [...document.querySelectorAll(".mappa-sheet .mappa-btn")].map((b) => b.textContent),
		tall: [...document.querySelectorAll(".mappa-sheet .mappa-btn")].every((b) => b.getBoundingClientRect().height >= 44),
	}));
	eq(pane.title, `Влить древо · ${DOOR_NAME}`, "лист подтверждения: что вливается");
	check(/станут обычными ветками этой карты/.test(pane.note) && /корзину/.test(pane.note) && /Отменить/.test(pane.note) && /\(6 мыслей\)/.test(pane.note), `лист объясняет, что будет (${pane.note})`);
	eq([pane.buttons, pane.tall], [["← Назад", "✕", "Влить", "Отмена"], true], "в листе подтверждения: «Влить» и «Отмена», кнопки крупные");
	await page.screenshot({ path: path.join(out, "23-confirm-ipad-light.png") });
	// «Отмена» — назад к листу узла, ничего не тронуто
	await tapText(page, ".mappa-sheet .mappa-btn", "Отмена");
	eq((await sheetInfo(page)).merge?.text, "Влить древо сюда", "«Отмена» — назад к листу узла");
	check((await mergeFiles(page)).nested === MERGE_NESTED_TEXT, "после «Отмена» заметка древа на месте");
	await tapSel(page, ".mappa-sheet-merge");
	await tapText(page, ".mappa-sheet .mappa-btn", "Влить");
	await waitNestedGone(page);
	await page.waitForTimeout(900);

	let f = await mergeFiles(page);
	eq(f.path, MERGED_PATH_TEXT, "в заметке карты: центр древа — на месте двери, его ветки — обычные ветки, ссылки [[…]] нет");
	eq(f.nested, null, "заметки древа больше нет (в корзине Obsidian)");
	eq(f.ethics, MERGED_ETHICS_TEXT, "ссылки в других заметках идут за ветками: на древо — на карточку, на узел — на узел в новом месте; чужая ссылка не тронута");
	const note = await page.evaluate(() => window.notices[window.notices.length - 1]);
	check(/влито в карту/.test(note) && /ссылок перенаправлено: 3/.test(note) && /Отменить/.test(note), `сказано, что случилось (${note})`);
	await page.waitForTimeout(300);
	const cards = await realCards(page);
	eq(BRANCHES.every((b) => cards.includes(b)) && cards.includes(DOOR_NAME), true, "на экране ветки — настоящие карточки той же карты");
	eq([(await peekRead(page)).names, (await tabState(page)).selected], [[], DOOR_NAME], "приоткрытого больше нет, выбрана карточка бывшей двери");
	eq(await page.evaluate(() => !!document.querySelector(".mappa-viewport .mappa-node[data-door]")), false, "дверей на карте больше нет");
	check(/влито/.test(await hintText(page)), `внизу сказано, что влито (${await hintText(page)})`);
	await fitTabView(page);
	await page.waitForTimeout(300);
	await page.screenshot({ path: path.join(out, "23-merged-ipad-light.png") });

	// «Отменить»: заметка древа возвращается как была, ссылки — слово в слово, дверь — на месте
	await tapButton(page, "Отменить");
	await page.waitForFunction((p) => window.fileText(p) !== null, MERGE_NESTED, { timeout: 6000 });
	await page.waitForTimeout(900);
	f = await mergeFiles(page);
	eq([f.path, f.nested, f.ethics], [MERGE_PATH_TEXT, MERGE_NESTED_TEXT, MERGE_ETHICS_TEXT], "«Отменить»: карта, заметка древа и ссылки — точно как были");
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => !!document.querySelector(".mappa-viewport .mappa-node[data-door]")), true, "на карте снова дверь");
	eq(await page.evaluate(() => document.querySelector('.mappa-top-btn[aria-label="Отменить"]').disabled), true, "и отменять больше нечего");
	await page.screenshot({ path: path.join(out, "23-undone-ipad-light.png") });

	// после отмены влить можно снова — тем же путём
	await tapTab(page, DOOR_NAME);
	await page.waitForTimeout(400);
	await openDoorSheet(page);
	await tapSel(page, ".mappa-sheet-merge");
	await tapText(page, ".mappa-sheet .mappa-btn", "Влить");
	await waitNestedGone(page);
	await page.waitForTimeout(900);
	f = await mergeFiles(page);
	eq([f.path, f.nested, f.ethics], [MERGED_PATH_TEXT, null, MERGED_ETHICS_TEXT], "после отмены влилось снова так же");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("23. 0.6.2: «Влить» — отказы: другой текст в заметке, другие двери, круг; у «Влить» всегда сказано почему (iPad, светлая)");
	const vault = {
		"03 Resources/Карты/Путь.md": [
			"%% карта %%",
			"- Путь",
			"\t- [[Смесь]]",
			"\t- Две двери",
			"\t\t- [[Добродетели|Первая]]",
			"\t\t- [[Добродетели|Вторая]]",
			"\t- [[Круг]]",
			"\t- [[Общая]]",
			"\t- [[Пусто]]",
			"",
		].join("\n"),
		"03 Resources/Карты/Добродетели.md": "%% карта %%\n- Добродетели\n\t- Мудрость\n",
		"Смесь.md": "# Смесь\n\nТут ещё и обычный текст.\n\n%% карта %%\n- Смесь\n\t- Часть\n",
		"03 Resources/Карты/Круг.md": "%% карта %%\n- Круг\n\t- Назад [[Путь]]\n",
		"03 Resources/Карты/Общая.md": "%% карта %%\n- Общая\n\t- Ветка\n",
		"03 Resources/Карты/Сосед.md": "%% карта %%\n- Сосед\n\t- К общей [[Общая]]\n",
		"03 Resources/Карты/Пусто.md": "%% карта %%\n- Пусто\n",
	};
	const { page, ctx, errors } = await mergeOpen("ipad", "light", vault, "03 Resources/Карты/Путь.md");
	const before = await page.evaluate(() => window.filePaths().map((p) => [p, window.fileText(p)]));
	for (const [door, re, what] of [
		["Смесь", /В заметке «Смесь» кроме карты есть другой текст — влить нельзя, чтобы его не потерять/, "в заметке кроме карты есть другой текст"],
		["Первая", /В древо «Добродетели» ведут и другие двери — из этой же карты \(ещё 1\)\. Сперва уберите их/, "две двери в одно древо в этой карте"],
		["Круг", /Древо «Круг» само ведёт дверью в эту карту — влить нельзя: вышел бы круг/, "древо ведёт обратно сюда: вышел бы круг"],
		["Общая", /В древо «Общая» ведут и другие двери — из «Сосед»/, "дверь в то же древо из другой карты"],
	]) {
		await tapTab(page, door);
		await page.waitForTimeout(300);
		await openDoorSheet(page);
		const si = await sheetInfo(page);
		eq([si.merge?.text, si.merge?.disabled], ["Влить древо сюда", true], `«${door}»: «Влить древо сюда» неактивна (${what})`);
		check(!!si.warn && re.test(si.warn), `«${door}»: сказано почему — ${si.warn}`);
		if (door === "Смесь") await page.screenshot({ path: path.join(out, "23-refuse-ipad-light.png") });
		await tapSel(page, ".mappa-sheet-close");
	}
	// «Пусто» — древо без веток вливается: дверь просто становится центром древа
	await tapTab(page, "Пусто");
	await page.waitForTimeout(300);
	await openDoorSheet(page);
	eq((await sheetInfo(page)).merge?.disabled, false, "«Пусто»: древо из одного центра влить можно");
	await tapSel(page, ".mappa-sheet-close");
	// ничего из отказов не записалось
	const after = await page.evaluate(() => window.filePaths().map((p) => [p, window.fileText(p)]));
	eq(after, before, "отказы ничего не меняют ни в одной заметке");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("23. 0.6.2: «Частью древа…» → «Влить» — из самого древа: карта, куда влили, открывается с ветками внутри, вкладка древа закрыта (iPad, светлая)");
	const vault = {
		"03 Resources/Карты/Путь.md": ["%% карта %%", "- Путь", "\t- Микрокосм", "\t- Макрокосм", "\t\t- Вера", ""].join("\n"),
		[MERGE_NESTED]: MERGE_NESTED_TEXT,
		[MERGE_ETHICS]: MERGE_ETHICS_TEXT,
		"03 Resources/Карты/Чужая.md": "%% карта %%\n- Чужая\n\t- Дверь сюда [[Добродетели]]\n",
	};
	const { page, ctx, errors } = await mergeOpen("ipad", "light", vault, MERGE_NESTED);
	const pickPlace = async (name) => {
		if ((await tabState(page)).selected !== DOOR_NAME) await tapTab(page, DOOR_NAME);
		await act(page, "Сделать это древо ветвью мысли в другом древе");
		await page.waitForSelector(".mappa-picker .suggestion-item");
		await page.locator(".mappa-picker .suggestion-item").filter({ has: page.locator(".mappa-picker-name", { hasText: new RegExp(`^${name}$`) }) }).first().click();
		await page.waitForSelector(".mappa-join button");
	};
	const join = () =>
		page.evaluate(() => ({
			title: document.querySelector(".mappa-join .modal-title")?.textContent ?? null,
			lead: document.querySelector(".mappa-join-lead")?.textContent ?? null,
			buttons: [...document.querySelectorAll(".mappa-join button")].map((b) => [b.textContent, b.disabled]),
			hints: [...document.querySelectorAll(".mappa-join-hint")].map((h) => [h.textContent, h.classList.contains("is-warn")]),
		}));

	// сначала у древа ещё есть чужая дверь — «Влить» неактивна, сказано почему; «Дверью» работает
	await pickPlace("Макрокосм");
	let j = await join();
	eq(j.title, "Как соединить?", "окно называется «Как соединить?»");
	eq(j.lead, `«${DOOR_NAME}» станет частью «Макрокосм».`, "сказано, что с чем соединяется");
	eq(j.buttons, [["Дверью", false], ["Влить", true], ["Отмена", false]], "«Влить» неактивна");
	check(j.hints[1][1] && /В древо «Добродетели» ведут и другие двери — из «Чужая»/.test(j.hints[1][0]), `под «Влить» сказано почему (${j.hints[1][0]})`);
	await page.screenshot({ path: path.join(out, "23-join-refused-ipad-light.png") });
	await tapText(page, ".mappa-join button", "Отмена");
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => window.fileText("03 Resources/Карты/Путь.md")), ["%% карта %%", "- Путь", "\t- Микрокосм", "\t- Макрокосм", "\t\t- Вера", ""].join("\n"), "«Отмена» — карта «Путь» не тронута");

	// чужую дверь убрали — «Влить» доступна
	await page.evaluate(async () => {
		const f = window.app.vault.getAbstractFileByPath("03 Resources/Карты/Чужая.md");
		await window.app.vault.modify(f, "%% карта %%\n- Чужая\n\t- Без двери\n");
	});
	await page.waitForTimeout(800);
	await pickPlace("Макрокосм");
	j = await join();
	eq(j.buttons, [["Дверью", false], ["Влить", false], ["Отмена", false]], "чужой двери нет — «Влить» доступна");
	check(!j.hints[1][1] && /станут обычными ветками «Макрокосм»/.test(j.hints[1][0]) && /корзину/.test(j.hints[1][0]), `под «Влить» сказано, что будет (${j.hints[1][0]})`);
	await page.screenshot({ path: path.join(out, "23-join-ipad-light.png") });
	await tapText(page, ".mappa-join button", "Влить");
	await waitNestedGone(page);
	await page.waitForTimeout(1500);

	const f = await mergeFiles(page);
	const into = await page.evaluate(() => window.fileText("03 Resources/Карты/Путь.md"));
	eq(
		into,
		["%% карта %%", "- Путь", "\t- Микрокосм", "\t- Макрокосм", "\t\t- Вера", "\t\t- Кардинальные добродетели ^dobr01", "\t\t\t- Мудрость ^mudr01", "\t\t\t- Справедливость", "\t\t\t\t- Равенство", "\t\t\t- Мужество", "\t\t\t- Умеренность", ""].join("\n"),
		"древо влилось в «Макрокосм» последней веткой, со всеми ветками",
	);
	eq(f.nested, null, "заметки древа больше нет");
	eq(f.ethics, MERGED_ETHICS_TEXT, "ссылки из «Этика» ведут в «Путь»");
	const tabs = await page.evaluate(() => window.app.workspace.getLeavesOfType("mappa-map").map((l) => l.view.file.path));
	eq(tabs, ["03 Resources/Карты/Путь.md"], "вкладка древа закрыта, открыта карта «Путь»");
	const st = await tabState(page);
	eq([st.title, st.selected], ["Путь", DOOR_NAME], "«Путь» открыта на влитой карточке");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-btn")].some((b) => b.textContent === "Готово")), false, "во вкладке кнопки «Готово» нет");
	await fitTabView(page);
	await page.waitForTimeout(400);
	const cards = await realCards(page);
	check(BRANCHES.every((b) => cards.includes(b)), `ветки влитого древа — на карте (${cards.join(", ")})`);
	await page.screenshot({ path: path.join(out, "23-attached-ipad-light.png") });

	// «Отменить» в «Пути»: древо возвращается отдельной заметкой, дверь под «Макрокосмом» остаётся
	await tapButton(page, "Отменить");
	await page.waitForFunction((p) => window.fileText(p) !== null, MERGE_NESTED, { timeout: 6000 });
	await page.waitForTimeout(1000);
	const back = await mergeFiles(page);
	eq(
		[back.path, back.nested, back.ethics],
		[
			["%% карта %%", "- Путь", "\t- Микрокосм", "\t- Макрокосм", "\t\t- Вера", "\t\t- [[Добродетели|Кардинальные добродетели]]", ""].join("\n"),
			MERGE_NESTED_TEXT,
			MERGE_ETHICS_TEXT,
		],
		"«Отменить»: древо — отдельной заметкой, ссылки как были, под «Макрокосмом» — дверь в него",
	);
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("23. 0.6.2: «Влить» в карту внутри заметки с текстом (правка поверх) — всё вокруг карты остаётся (iPad, светлая)");
	const NOTE = "Заметка про путь.md";
	const text = ["# Заметка про путь", "", "Вступление до карты.", "", "%% карта %%", "- Центр", "\t- [[Добродетели|Кардинальные добродетели]]", "\t- Вера", "", "Заключение после карты.", ""].join("\n");
	const vault = { [NOTE]: text, [MERGE_NESTED]: MERGE_NESTED_TEXT, [MERGE_ETHICS]: MERGE_ETHICS_TEXT };
	const { page, ctx, errors } = await mergeOpen("ipad", "light", vault, null);
	await page.evaluate(async (f) => window.plugin.openMap(window.app.vault.getAbstractFileByPath(f), 0), NOTE);
	await page.waitForSelector(".mappa-modal .mappa-editor .mappa-node", { timeout: 3000 });
	await page.waitForTimeout(400);
	await page.evaluate(() => [...window.plugin.sessions][0]?.editor?.fit(false));
	await tapNode(page, DOOR_NAME);
	await page.waitForTimeout(500);
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	eq((await sheetInfo(page)).merge?.disabled, false, "у двери в карте внутри заметки «Влить древо сюда» доступна");
	await tapSel(page, ".mappa-sheet-merge");
	await tapText(page, ".mappa-sheet .mappa-btn", "Влить");
	await waitNestedGone(page);
	await page.waitForTimeout(900);
	const got = await page.evaluate(([n]) => window.fileText(n), [NOTE]);
	eq(
		got,
		[
			"# Заметка про путь",
			"",
			"Вступление до карты.",
			"",
			"%% карта %%",
			"- Центр",
			"\t- Кардинальные добродетели ^dobr01",
			"\t\t- Мудрость ^mudr01",
			"\t\t- Справедливость",
			"\t\t\t- Равенство",
			"\t\t- Мужество",
			"\t\t- Умеренность",
			"\t- Вера",
			"",
			"Заключение после карты.",
			"",
		].join("\n"),
		"текст до и после карты на месте, ветки — внутри карты",
	);
	eq((await mergeFiles(page)).ethics, MERGED_ETHICS_TEXT.replaceAll("[[Путь#", "[[Заметка про путь#"), "ссылки ведут в заметку, где теперь карта");
	await page.screenshot({ path: path.join(out, "23-merged-note-ipad-light.png") });
	await tapButton(page, "Отменить");
	await page.waitForFunction((p) => window.fileText(p) !== null, MERGE_NESTED, { timeout: 6000 });
	await page.waitForTimeout(900);
	eq([await page.evaluate((n) => window.fileText(n), NOTE), (await mergeFiles(page)).nested, (await mergeFiles(page)).ethics], [text, MERGE_NESTED_TEXT, MERGE_ETHICS_TEXT], "«Отменить»: заметка, древо и ссылки — как были");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("23. 0.6.2: «Влить» на iPhone (тёмная) — лист и подтверждение помещаются, кнопки крупные");
	const { page, ctx, errors } = await mergeOpen("iphone", "dark", MERGE_VAULT, MERGE_FILE);
	await tapTab(page, DOOR_NAME);
	await page.waitForTimeout(500);
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	const fit = () =>
		page.evaluate(() => {
			const sh = document.querySelector(".mappa-sheet").getBoundingClientRect();
			const vp = document.querySelector(".mappa-map-view .mappa-editor").getBoundingClientRect();
			const btns = [...document.querySelectorAll(".mappa-sheet .mappa-btn")];
			return { inside: sh.left >= vp.left && sh.right <= vp.right && sh.top >= vp.top && sh.bottom <= vp.bottom, big: btns.every((b) => b.getBoundingClientRect().height >= 44), noClip: btns.every((b) => b.scrollWidth <= b.clientWidth + 1) };
		});
	eq(await fit(), { inside: true, big: true, noClip: true }, "лист двери на iPhone: внутри экрана, кнопки крупные, подписи не обрезаны");
	await tapSel(page, ".mappa-sheet-merge");
	eq(await fit(), { inside: true, big: true, noClip: true }, "лист подтверждения на iPhone: то же");
	await page.screenshot({ path: path.join(out, "23-confirm-iphone-dark.png") });
	await tapText(page, ".mappa-sheet .mappa-btn", "Влить");
	await waitNestedGone(page);
	await page.waitForTimeout(900);
	const f = await mergeFiles(page);
	eq([f.path, f.nested, f.ethics], [MERGED_PATH_TEXT, null, MERGED_ETHICS_TEXT], "на iPhone влилось так же");
	await page.screenshot({ path: path.join(out, "23-merged-iphone-dark.png") });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("23. 0.6.2: «Влить», когда древо открыто в другой вкладке — не записанная секунду назад правка не теряется, вкладка древа закрывается (iPad, светлая)");
	const { page, ctx, errors } = await mergeOpen("ipad", "light", MERGE_VAULT, MERGE_NESTED);
	await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), MERGE_FILE);
	await page.waitForFunction(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-editor .mappa-node"), null, { timeout: 3000 });
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => window.app.workspace.getLeavesOfType("mappa-map").map((l) => l.view.file.path)), [MERGE_NESTED, MERGE_FILE], "открыты две вкладки: древо и карта с дверью в него");
	const res = await page.evaluate(
		async ([nested, file]) => {
			const tabOf = (p) => window.app.workspace.getLeavesOfType("mappa-map").find((l) => l.view.file.path === p).view.mappa.session;
			// правка в древе — и сразу слияние из карты: автосохранение (⅓ секунды) ещё не успело
			tabOf(nested).editor.appendChildText([], "Новая мысль");
			const ok = await tabOf(file).mergeAt([1, 0]);
			return { ok, saved: window.fileText(file) };
		},
		[MERGE_NESTED, MERGE_FILE],
	);
	await waitNestedGone(page);
	await page.waitForTimeout(900);
	eq(res.ok, true, "слияние состоялось");
	eq(
		await page.evaluate((f) => window.fileText(f), MERGE_FILE),
		MERGED_PATH_TEXT.replace("\t\t\t- Умеренность\n", "\t\t\t- Умеренность\n\t\t\t- Новая мысль\n"),
		"«Новая мысль», напечатанная в древе за мгновение до слияния, — в карте",
	);
	eq(await page.evaluate(() => window.app.workspace.getLeavesOfType("mappa-map").map((l) => l.view.file.path)), [MERGE_FILE], "вкладка древа закрыта");
	eq(await page.evaluate(() => [...window.plugin.sessions].filter((s) => s.editor).length), 1, "и сеанс правки у неё закрыт");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 24. 0.6.3: окна заметок и картинки на карте, «Прикрепить», размер уголком ──
const WORK_FILE = "03 Resources/Карты/Работа.md";
const ORDERS_FILE = "Текущие заказы.md";
const SKETCH_FILE = "06 Other/Archive/Files/Эскиз.png";
const WORK_TEXT = ["%% карта %%", "- Работа", "\t- Заказы", "\t\t- ![[Текущие заказы]]", "\t- Идеи", "\t\t- ![[Эскиз.png]]", ""].join("\n");
const ORDERS_TEXT = "---\nстатус: в работе\n---\n# Текущие заказы\n\n- [ ] Puffco — эскиз\n- [x] Волчок — принт\n- Мозаика для Москвы\n";
const WORK_VAULT = { [WORK_FILE]: WORK_TEXT, [ORDERS_FILE]: ORDERS_TEXT };

/** картинка 300×200 на стенде: PNG с холста страницы (base64) */
const makePng = (page, w = 300, h = 200, color = "#b5462f") =>
	page.evaluate(
		([w, h, color]) => {
			const c = document.createElement("canvas");
			c.width = w;
			c.height = h;
			const x = c.getContext("2d");
			x.fillStyle = color;
			x.fillRect(0, 0, w, h);
			x.fillStyle = "#f2e8d0";
			x.fillRect(w / 4, h / 4, w / 2, h / 2);
			return c.toDataURL("image/png").split(",")[1];
		},
		[w, h, color],
	);
const putPng = (page, file, b64) =>
	page.evaluate(
		async ([file, b64]) => {
			const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
			const dir = file.slice(0, file.lastIndexOf("/"));
			const parts = dir.split("/");
			let acc = "";
			for (const p of parts) {
				acc = acc ? `${acc}/${p}` : p;
				if (!window.app.vault.getAbstractFileByPath(acc)) await window.app.vault.createFolder(acc);
			}
			await window.app.vault.createBinary(file, bin.buffer);
		},
		[file, b64],
	);
/** карточки-вложения в активной вкладке: окна и картинки */
const embeds = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		return [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node:is(.is-window, .is-picture)")].map((n) => {
			const r = n.getBoundingClientRect();
			const img = n.querySelector("img");
			return {
				kind: n.classList.contains("is-window") ? "window" : "picture",
				title: n.querySelector(".mappa-win-title")?.textContent ?? img?.alt ?? null,
				lines: [...n.querySelectorAll(".mappa-pv-text")].map((x) => x.textContent),
				missing: n.classList.contains("is-missing"),
				img: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
				w: Math.round(r.width),
				h: Math.round(r.height),
				src: n.querySelector(".mappa-text")?.textContent ?? null,
			};
		});
	});
const tapEmbed = async (page, src) => {
	const b = await page.evaluate((s) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const n = [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === s);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, src);
	if (!b) throw new Error(`нет вложения «${src}»`);
	await page.touchscreen.tap(b.x, b.y);
	await page.waitForTimeout(150);
};
const resizeBox = (page) =>
	page.evaluate(() => {
		const h = document.querySelector(".mappa-resize.is-shown");
		if (!h) return null;
		const r = h.getBoundingClientRect();
		// палец — чуть за углом карточки: зона уголка 38×38 точек за углом и 8 внутрь
		return { x: r.left + 14, y: r.top + 14, hit: 46 };
	});
const appOpen = async (device, theme, vault, file, before) => {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	if (before) await page.evaluate(before);
	await page.evaluate((v) => window.boot(v), vault);
	await putPng(page, SKETCH_FILE, await makePng(page));
	if (file) {
		await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), file);
		await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
		await page.waitForTimeout(400);
		await fitTabView(page);
		await page.waitForTimeout(100);
	}
	return { page, ctx, errors, cdp: await ctx.newCDPSession(page) };
};

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`24. 0.6.3: окна заметок и картинки на карте, размер уголком (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors, cdp } = await appOpen(device, theme, WORK_VAULT, WORK_FILE);
	let e = await embeds(page);
	eq(
		e.map((x) => [x.kind, x.title, x.missing]),
		[
			["window", "Текущие заказы", false],
			["picture", "Эскиз", false],
		],
		"`![[Заметка]]` — окно с названием, `![[картинка.png]]` — картинка",
	);
	eq(e[0].lines, ["Puffco — эскиз", "Волчок — принт", "Мозаика для Москвы"], "в окне начало заметки — без свойств и без заголовка, повторяющего название");
	eq(e[1].img, { w: 300, h: 200 }, "картинка загрузилась");
	const scale0 = await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa.session.editor.scale);
	check(Math.abs(e[1].h / e[1].w - 2 / 3) < 0.06, `картинка на карте в своих пропорциях (${e[1].w}×${e[1].h})`);
	// 0.7.2: высота окна — по тексту заметки (три строки — ниже прежних 180)
	check(Math.abs(e[0].w / scale0 - 280) < 3 && e[0].h / scale0 > 70 && e[0].h / scale0 < 180, `окно — 280 точек карты шириной, высота по тексту, пока размер не задан (${e[0].w}×${e[0].h} при ×${scale0.toFixed(2)})`);
	await page.screenshot({ path: path.join(out, `24-embeds-${device}-${theme}.png`) });

	// уголок у выбранного окна
	await tapEmbed(page, "![[Текущие заказы]]");
	let rb = await resizeBox(page);
	check(!!rb, "у выбранного окна в углу — уголок");
	eq(await page.evaluate(() => document.querySelector(".mappa-hint")?.textContent), "Заметка: ещё касание — открыть. Уголок — размер, «⋯» — изменить строку", "подсказка у окна");
	const before = (await embeds(page))[0];
	await slide(page, cdp, { x: rb.x, y: rb.y }, { x: rb.x + 90, y: rb.y + 60 }, 8);
	await page.waitForTimeout(60);
	const live = (await embeds(page))[0];
	check(live.w > before.w + 60 && live.h > before.h + 40, `окно растёт, пока тянешь (${before.w}×${before.h} → ${live.w}×${live.h})`);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(500);
	let text = await page.evaluate((f) => window.fileText(f), WORK_FILE);
	const m = /- !\[\[Текущие заказы\]\] %%@ширина:(\d+) высота:(\d+)%%/.exec(text);
	check(!!m, `размер лёг в заметку пометкой ширина/высота (${text.split("\n")[3]})`);
	if (m) check(Math.abs(Number(m[1]) - (280 + 90 / scale0)) < 6 && Math.abs(Number(m[2]) - (before.h + 60) / scale0) < 6, `размер — в точках карты (${m[1]}×${m[2]})`);
	await page.screenshot({ path: path.join(out, `24-resized-${device}-${theme}.png`) });
	// «Отменить» — размер снова сам
	await tapButton(page, "Отменить");
	await page.waitForTimeout(500);
	text = await page.evaluate((f) => window.fileText(f), WORK_FILE);
	eq(text, WORK_TEXT, "«Отменить» — одна запись: размер снят");
	// снова растянуть, потом двойное касание уголка (окно так и осталось выбранным: ещё касание открыло бы заметку)
	eq(await page.evaluate(() => document.querySelector(".mappa-map-view .mappa-node.is-selected .mappa-text")?.textContent), "![[Текущие заказы]]", "после «Отменить» окно выбрано");
	rb = await resizeBox(page);
	if (rb) {
		await slide(page, cdp, { x: rb.x, y: rb.y }, { x: rb.x + 40, y: rb.y + 30 }, 5);
		await touch(cdp, "touchEnd", []);
		await page.waitForTimeout(450);
		check(/ширина:\d+/.test(await page.evaluate((f) => window.fileText(f), WORK_FILE)), "растянули ещё раз — размер записан");
		// уголок мог уйти под нижние кнопки — вся карта на экране
		await fitTabView(page);
		await page.waitForTimeout(100);
		rb = await resizeBox(page);
		await page.touchscreen.tap(rb.x, rb.y);
		await page.waitForTimeout(90);
		await page.touchscreen.tap(rb.x, rb.y);
		await page.waitForTimeout(500);
		eq(await page.evaluate((f) => window.fileText(f), WORK_FILE), WORK_TEXT, "двойное касание уголка — размер снова сам");
	}
	// картинку тянут только вширь: высота по пропорциям
	await tapEmbed(page, "![[Эскиз.png]]");
	rb = await resizeBox(page);
	if (rb) {
		const p0 = (await embeds(page))[1];
		await slide(page, cdp, { x: rb.x, y: rb.y }, { x: rb.x + 60, y: rb.y - 30 }, 6);
		await touch(cdp, "touchEnd", []);
		await page.waitForTimeout(450);
		const p1 = (await embeds(page))[1];
		check(p1.w > p0.w + 40 && Math.abs(p1.h / p1.w - 2 / 3) < 0.06, `картинка растёт в своих пропорциях (${p0.w}×${p0.h} → ${p1.w}×${p1.h})`);
		check(/!\[\[Эскиз\.png\]\] %%@ширина:\d+%%/.test(await page.evaluate((f) => window.fileText(f), WORK_FILE)), "у картинки в пометке только ширина");
	}

	// «Картинкой»: и окно, и картинка — в PNG
	if (device === "ipad") {
		await tapButton(page, "Выгрузить: картинка, PDF, Markdown, OPML, XMind");
		await tapButton(page, "Картинкой — PNG");
		await page.waitForFunction(() => window.filePaths().some((p) => p.endsWith("Работа (карта).png")), null, { timeout: 8000 });
		await page.waitForTimeout(300);
		const px = await page.evaluate(async () => {
			const p = window.filePaths().find((x) => x.endsWith("Работа (карта).png"));
			const f = window.app.vault.getAbstractFileByPath(p);
			const img = new Image();
			img.src = URL.createObjectURL(new Blob([window.app.vault.binary.get(p)], { type: "image/png" }));
			await img.decode();
			const c = document.createElement("canvas");
			c.width = img.naturalWidth;
			c.height = img.naturalHeight;
			const x = c.getContext("2d");
			x.drawImage(img, 0, 0);
			const d = x.getImageData(0, 0, c.width, c.height).data;
			let red = 0;
			for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 181) < 12 && Math.abs(d[i + 1] - 70) < 12 && Math.abs(d[i + 2] - 47) < 12) red++;
			return { red, size: f.stat.size };
		});
		check(px.red > 1000, `в PNG карты видна картинка (${px.red} точек её цвета)`);
		await page.evaluate((f) => {
			const l = window.app.workspace.getLeavesOfType("mappa-map").find((x) => x.view.file.path === f);
			window.app.workspace.setActiveLeaf(l);
		}, WORK_FILE);
		await page.waitForTimeout(300);
	}

	// ещё касание выбранного окна — открыть заметку
	await fitTabView(page);
	await page.waitForTimeout(100);
	await tapEmbed(page, "![[Текущие заказы]]");
	await tapEmbed(page, "![[Текущие заказы]]");
	await page.waitForTimeout(400);
	const opened = await page.evaluate(() => ({ file: window.app.workspace.getActiveFile()?.path, splits: window.app.workspace.splits }));
	eq(opened, { file: ORDERS_FILE, splits: device === "ipad" ? 1 : 0 }, device === "ipad" ? "касание выбранного окна — заметка открывается справа от карты" : "на iPhone заметка открывается вкладкой");
	// правка заметки — окно на карте обновляется
	await page.evaluate(([f, t]) => window.app.vault.modify(window.app.vault.getAbstractFileByPath(f), t), [ORDERS_FILE, ORDERS_TEXT.replace("Мозаика для Москвы", "Мозаика — готово")]);
	await page.evaluate((f) => {
		const l = window.app.workspace.getLeavesOfType("mappa-map").find((x) => x.view.file.path === f);
		window.app.workspace.setActiveLeaf(l);
	}, WORK_FILE);
	await page.waitForTimeout(700);
	eq((await embeds(page))[0].lines.slice(-1), ["Мозаика — готово"], "заметку поправили — окно на карте показывает новое");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

{
	console.log("25. 0.6.3: «Прикрепить» из листа узла — заметку, новую заметку, картинку (iPad, светлая)");
	const { page, ctx, errors } = await appOpen("ipad", "light", { ...WORK_VAULT, "Идеи по мерчу.md": "# Идеи по мерчу\n\n- нашивки\n" }, WORK_FILE);
	await tapTab(page, "Идеи");
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	const sheet = await page.evaluate(() => ({
		label: document.querySelector(".mappa-sheet-label")?.textContent,
		buttons: [...document.querySelectorAll(".mappa-sheet-attach .mappa-btn")].map((b) => b.textContent),
		tall: [...document.querySelectorAll(".mappa-sheet-attach .mappa-btn")].every((b) => b.getBoundingClientRect().height >= 44),
	}));
	eq(sheet, { label: "Прикрепить", buttons: ["Заметку…", "Новую заметку…", "Картинку…", "Рукописный лист", "Источник…"], tall: true }, "в листе узла — «Прикрепить»: заметку, новую заметку, картинку, рукописный лист, источник");
	await page.screenshot({ path: path.join(out, "25-sheet-ipad-light.png") });
	// заметку из хранилища — окно поиска
	await tapText(page, ".mappa-sheet-attach .mappa-btn", "Заметку…");
	await page.waitForSelector(".modal.mappa-picker .prompt-input");
	await page.fill(".modal.mappa-picker .prompt-input", "мерч");
	await page.waitForTimeout(80);
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-picker .mappa-picker-name")].map((x) => x.textContent)), ["Идеи по мерчу"], "поиск по имени заметки");
	await tapSel(page, ".mappa-picker .suggestion-item");
	await page.waitForTimeout(600);
	let text = await page.evaluate((f) => window.fileText(f), WORK_FILE);
	check(text.includes("\t- Идеи\n\t\t- ![[Эскиз.png]]\n\t\t- ![[Идеи по мерчу]]"), "выбранная заметка — новой веткой `![[…]]` под узлом");
	eq((await embeds(page)).map((x) => x.title), ["Текущие заказы", "Эскиз", "Идеи по мерчу"], "и сразу окном на карте");
	eq(await page.evaluate(() => window.notices.slice(-1)[0] ?? document.querySelector(".mappa-hint")?.textContent), await page.evaluate(() => window.notices.slice(-1)[0] ?? "Прикреплено: «Идеи по мерчу»"), "сообщение о прикреплённом");
	// новую заметку
	await tapTab(page, "Идеи");
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	await tapText(page, ".mappa-sheet-attach .mappa-btn", "Новую заметку…");
	await page.waitForSelector(".mappa-sheet .mappa-sheet-input");
	eq(await page.evaluate(() => [document.querySelector(".mappa-sheet-title")?.textContent, document.querySelector(".mappa-sheet .mappa-sheet-input").value]), ["Новая заметка · Идеи", "Идеи"], "имя новой заметки — по узлу");
	await page.fill(".mappa-sheet .mappa-sheet-input", "Нашивки к весне");
	await tapText(page, ".mappa-sheet .mappa-btn", "Создать");
	await page.waitForTimeout(600);
	eq(await page.evaluate(() => window.fileText("03 Resources/Карты/Нашивки к весне.md")), "", "новая заметка создана рядом с картой");
	text = await page.evaluate((f) => window.fileText(f), WORK_FILE);
	check(text.includes("\t\t- ![[Нашивки к весне]]"), "и прикреплена веткой под узлом");
	const blank = (await embeds(page)).find((x) => x.title === "Нашивки к весне");
	eq(blank && (await page.evaluate(() => [...document.querySelectorAll(".mappa-win-empty")].map((x) => x.textContent))), ["Пусто — открой и пиши"], "пустая заметка — подсказка в окне");
	// картинку из «Файлов»
	await tapTab(page, "Заказы");
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	const b64 = await makePng(page, 2400, 1200, "#2f5fb5");
	const chooser = page.waitForEvent("filechooser");
	await tapText(page, ".mappa-sheet-attach .mappa-btn", "Картинку…");
	const fc = await chooser;
	await fc.setFiles({ name: "IMG_2041.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") });
	await page.waitForTimeout(900);
	const saved = await page.evaluate(() => window.filePaths().filter((p) => p.includes("IMG_2041")));
	eq(saved, ["06 Other/Archive/Files/IMG_2041.png"], "картинка легла в папку вложений");
	const dims = await page.evaluate(async () => {
		const f = window.app.vault.getAbstractFileByPath("06 Other/Archive/Files/IMG_2041.png");
		const img = new Image();
		img.src = window.app.vault.getResourcePath(f);
		await img.decode();
		return [img.naturalWidth, img.naturalHeight];
	});
	eq(dims, [1600, 800], "большая картинка уменьшена до 1600 точек по длинной стороне");
	text = await page.evaluate((f) => window.fileText(f), WORK_FILE);
	check(text.includes("\t- Заказы\n\t\t- ![[Текущие заказы]]\n\t\t- ![[IMG_2041.png]]"), "картинка — веткой под узлом");
	await page.waitForTimeout(300);
	eq((await embeds(page)).find((x) => x.src === "![[IMG_2041.png]]")?.img, { w: 1600, h: 800 }, "и картинкой на карте");
	await page.screenshot({ path: path.join(out, "25-attached-ipad-light.png") });
	// «Отменить» — прикреплённое снимается с карты (заметка и файл остаются)
	await tapButton(page, "Отменить");
	await page.waitForTimeout(500);
	check(!(await page.evaluate((f) => window.fileText(f), WORK_FILE)).includes("IMG_2041"), "«Отменить» снимает прикреплённое с карты");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 24б. 0.7.2: окно — правка заметки прямо на карте, галочки касанием, свернуть, виды окон ──
/** тело окна по строке вставки: где оно на экране и что в нём */
const winOf = (page, src) =>
	page.evaluate((s) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const n = [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node.is-window")].find((x) => x.querySelector(".mappa-text")?.textContent === s);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		const body = n.querySelector(".mappa-win-body");
		const b = body.getBoundingClientRect();
		return {
			x: r.left + r.width / 2,
			y: r.top + r.height / 2,
			body: { x: b.left + b.width / 2, y: b.top + Math.min(b.height / 2, 30), w: b.width, h: b.height },
			w: r.width,
			h: r.height,
			live: n.classList.contains("is-live") && body.classList.contains("is-live"),
			editor: !!body.querySelector(".cm-editor"),
			focused: !!document.activeElement?.closest?.(".mappa-win-body .cm-content"),
			folded: n.classList.contains("is-folded"),
			count: n.querySelector(".mappa-win-count")?.textContent ?? null,
			text: body.textContent,
			marks: [...body.querySelectorAll(".mappa-pv-mark[data-line]")].map((m) => {
				const q = m.getBoundingClientRect();
				return { x: q.left + q.width / 2, y: q.top + q.height / 2, done: m.textContent === "☑", text: m.nextElementSibling?.textContent };
			}),
			fold: (() => {
				const f = n.querySelector(".mappa-win-fold")?.getBoundingClientRect();
				return f ? { x: f.left + f.width / 2, y: f.top + f.height / 2 } : null;
			})(),
			open: (() => {
				const f = n.querySelector(".mappa-win-open")?.getBoundingClientRect();
				return f ? { x: f.left + f.width / 2, y: f.top + f.height / 2 } : null;
			})(),
		};
	}, src);
/** пустое место карты: ни карточки, ни кнопки */
const emptySpot = (page) =>
	page.evaluate(() => {
		const v = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
		for (let y = v.top + 70; y < v.bottom - 90; y += 23)
			for (let x = v.left + 20; x < v.right - 20; x += 29) {
				const e = document.elementFromPoint(x, y);
				if (e && (e.classList.contains("mappa-viewport") || e.classList.contains("mappa-stage") || e.tagName === "svg" || e.tagName === "path") && !e.closest(".mappa-node, button, .mappa-handle, .mappa-resize"))
					return { x, y };
			}
		return null;
	});
const editorOf = (page) => page.evaluate(() => ({ scale: window.app.workspace.activeLeaf.view.mappa.session.editor.scale }));

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`24б. 0.7.2: правка заметки прямо в окне на карте (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors, cdp } = await appOpen(device, theme, WORK_VAULT, WORK_FILE, () => (window.liveEmbeds = true));
	const W = "![[Текущие заказы]]";
	await tapEmbed(page, W);
	eq(await page.evaluate(() => document.querySelector(".mappa-hint")?.textContent), "Заметка: ещё касание — править прямо здесь. ▾ — свернуть, ↗ — открыть отдельно", "подсказка: ещё касание — правка прямо здесь");
	let w = await winOf(page, W);
	await page.touchscreen.tap(w.body.x, w.body.y);
	await page.waitForTimeout(400);
	w = await winOf(page, W);
	eq([w.live, w.editor, w.focused], [true, true, true], "ещё касание — редактор заметки прямо в окне, курсор в нём");
	eq(await page.evaluate(() => window.app.workspace.getActiveFile()?.path), WORK_FILE, "заметка не открылась отдельно");
	eq(await page.evaluate(() => document.querySelector(".mappa-hint")?.textContent), "Правка заметки прямо в окне. Касание мимо окна — готово", "подсказка во время правки");
	// печатаем в конец заметки
	// курсор — в пустую последнюю строку заметки
	await page.keyboard.press("Control+End");
	await page.keyboard.type("- [ ] Новый заказ");
	await page.waitForTimeout(150);
	w = await winOf(page, W);
	check(w.text.includes("Новый заказ"), "напечатанное видно в окне");
	check(w.live, "печать не закончила правку");
	// щипок прямо по окну — карта крупнее, правка идёт дальше, текст крупнее вместе с картой
	const lineH0 = await page.evaluate(() => document.querySelector(".mappa-win-body .cm-line").getBoundingClientRect().height);
	const s0 = (await editorOf(page)).scale;
	const c = w.body;
	await touch(cdp, "touchStart", [
		{ x: c.x - 15, y: c.y },
		{ x: c.x + 15, y: c.y },
	]);
	for (let i = 1; i <= 8; i++) {
		await touch(cdp, "touchMove", [
			{ x: c.x - 15 - i * 8, y: c.y },
			{ x: c.x + 15 + i * 8, y: c.y },
		]);
		await page.waitForTimeout(16);
	}
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(200);
	const s1 = (await editorOf(page)).scale;
	const lineH1 = await page.evaluate(() => document.querySelector(".mappa-win-body .cm-line").getBoundingClientRect().height);
	check(s1 > s0 * 1.4, `щипок по окну увеличил карту (×${s0.toFixed(2)} → ×${s1.toFixed(2)})`);
	check(Math.abs(lineH1 / lineH0 - s1 / s0) < 0.15, `текст заметки крупнее вместе с картой (строка ${lineH0.toFixed(1)} → ${lineH1.toFixed(1)})`);
	check((await winOf(page, W)).live, "после щипка правка продолжается");
	await page.screenshot({ path: path.join(out, `24b-live-${device}-${theme}.png`) });
	// касание мимо окна — готово: текст записан (Obsidian ещё не успел бы сам), в окне снова начало заметки
	await fitTabView(page);
	await page.waitForTimeout(150);
	const spot = await emptySpot(page);
	await page.touchscreen.tap(spot.x, spot.y);
	await page.waitForTimeout(500);
	w = await winOf(page, W);
	eq([w.live, w.editor], [false, false], "касание мимо окна — правка закончилась");
	let text = await page.evaluate((f) => window.fileText(f), ORDERS_FILE);
	check(text.endsWith("- Мозаика для Москвы\n- [ ] Новый заказ"), `напечатанное записано в заметку (${JSON.stringify(text.slice(-40))})`);
	check(text.startsWith("---\nстатус: в работе\n---\n"), "свойства заметки на месте");
	await page.waitForTimeout(500);
	w = await winOf(page, W);
	check(w.text.includes("Новый заказ"), "в окне — новое начало заметки");
	eq(w.count, "1/3", "«3/5» в шапке посчитал новый пункт");
	// галочка касанием — без правки
	const mark = w.marks.find((m) => m.text === "Puffco — эскиз");
	await page.touchscreen.tap(mark.x, mark.y);
	await page.waitForTimeout(500);
	text = await page.evaluate((f) => window.fileText(f), ORDERS_FILE);
	check(text.includes("- [x] Puffco — эскиз") && text.includes("- [x] Волчок — принт") && text.includes("- [ ] Новый заказ"), "касание ☐ отметило пункт прямо в заметке, остальные как были");
	w = await winOf(page, W);
	eq([w.live, w.count, w.marks.find((m) => m.text === "Puffco — эскиз")?.done], [false, "2/3", true], "в окне ☑ и «2/3», правка не началась");
	// снять отметку
	await page.touchscreen.tap(w.marks[0].x, w.marks[0].y);
	await page.waitForTimeout(500);
	check((await page.evaluate((f) => window.fileText(f), ORDERS_FILE)).includes("- [ ] Puffco — эскиз"), "ещё касание — отметка снята");
	// свернуть до шапки и развернуть
	w = await winOf(page, W);
	const h0 = w.h;
	await page.touchscreen.tap(w.fold.x, w.fold.y);
	await page.waitForTimeout(500);
	w = await winOf(page, W);
	check(w.folded && w.h < h0 * 0.6, `«▾» — окно свёрнуто до шапки (${Math.round(h0)} → ${Math.round(w.h)})`);
	check((await page.evaluate((f) => window.fileText(f), WORK_FILE)).includes("- ![[Текущие заказы]] %%@окно:свёрнуто%%"), "пометка окно:свёрнуто — в заметке с картой");
	await page.touchscreen.tap(w.fold.x, w.fold.y);
	await page.waitForTimeout(500);
	w = await winOf(page, W);
	check(!w.folded && Math.abs(w.h - h0) < 3, "«▸» — развёрнуто как было");
	eq(await page.evaluate((f) => window.fileText(f), WORK_FILE), WORK_TEXT, "пометка снята");
	// «↗» — открыть отдельно
	await page.touchscreen.tap(w.open.x, w.open.y);
	await page.waitForTimeout(500);
	eq(await page.evaluate(() => window.app.workspace.getActiveFile()?.path), ORDERS_FILE, "«↗» — заметка открылась отдельно, как раньше");
	await page.evaluate((f) => {
		const l = window.app.workspace.getLeavesOfType("mappa-map").find((x) => x.view.file.path === f);
		window.app.workspace.setActiveLeaf(l);
	}, WORK_FILE);
	await page.waitForTimeout(300);
	await fitTabView(page);
	await page.waitForTimeout(100);
	if (device === "ipad") {
		// вид окна от другого плагина: заметки со свойством «тип: проект» — доска проекта
		await page.evaluate(([f, t]) => window.app.vault.modify(window.app.vault.getAbstractFileByPath(f), t), [ORDERS_FILE, "---\nтип: проект\n---\n# Текущие заказы\n\n- [ ] Puffco\n"]);
		await page.waitForTimeout(600);
		const offOk = await page.evaluate(() => {
			const api = window.app.plugins?.plugins?.["ars-mappa"]?.api ?? window.plugin.api;
			window.offProjects = api.registerWindow({
				id: "projects",
				accepts: (f, ctx) => ctx.frontmatter?.["тип"] === "проект",
				mount: (el, f) => {
					el.textContent = `ДОСКА ${f.basename}`;
					return { refresh: () => (el.textContent = `ДОСКА ${f.basename} · обновлено`) };
				},
			});
			return api.version;
		});
		eq(offOk, 1, "вход для плагинов: api.version = 1");
		await page.waitForTimeout(200);
		w = await winOf(page, W);
		check(w.text.startsWith("ДОСКА Текущие заказы"), `заметку со свойством «тип: проект» показывает подключённый вид (${w.text})`);
		eq(await page.evaluate(() => document.querySelector(".mappa-node.is-window .mappa-win-body").dataset.window), "projects", "вид окна помечен");
		await page.evaluate(() => window.offProjects());
		await page.waitForTimeout(200);
		w = await winOf(page, W);
		check(w.text.includes("Puffco") && !w.text.includes("ДОСКА"), "вид отключили — снова заметка");
		// вид, который падает, не ломает карту
		await page.evaluate(() => {
			window.offBroken = window.plugin.api.registerWindow({
				id: "broken",
				accepts: () => true,
				mount: () => {
					throw new Error("упал нарочно");
				},
			});
		});
		await page.waitForTimeout(200);
		w = await winOf(page, W);
		eq(w.text, "Не удалось показать — «↗» откроет отдельно", "вид окна упал — в окне «Не удалось показать», карта цела");
		await page.evaluate(() => window.offBroken());
		await page.waitForTimeout(200);
		// блок ```проект в заметке рисует плагин, который его зарегистрировал
		await page.evaluate(() => (window.MarkdownPreviewRenderer.codeBlockPostProcessors["проект"] = (src, el) => (el.textContent = `ПРОЕКТ: ${src}`)));
		await page.evaluate(([f, t]) => window.app.vault.modify(window.app.vault.getAbstractFileByPath(f), t), [ORDERS_FILE, "# Текущие заказы\n\n```проект\nPuffco\n```\n"]);
		await page.waitForTimeout(600);
		w = await winOf(page, W);
		check(w.text.includes("ПРОЕКТ: Puffco"), `блок \`\`\`проект в заметке нарисовал его плагин (${w.text})`);
		// Obsidian устроен иначе — редактор не появился: заметка открывается отдельно, как раньше
		await page.evaluate(() => (window.liveEmbeds = "broken"));
		await tapEmbed(page, W);
		w = await winOf(page, W);
		await page.touchscreen.tap(w.body.x, w.body.y);
		await page.waitForTimeout(1200);
		eq(await page.evaluate(() => window.app.workspace.getActiveFile()?.path), ORDERS_FILE, "редактор в окне не запустился — заметка открылась отдельно");
		const warn = await page.evaluate(() => document.querySelector(".mappa-node.is-window.is-live"));
		eq(warn, null, "окно не осталось в правке");
		errors.splice(0, errors.length, ...errors.filter((e) => !/правка в окне не запустилась/.test(e)));
	} else {
		// новая заметка — сразу курсор в окне
		await tapTab(page, "Идеи");
		await tapButton(page, "⋯");
		await page.waitForSelector(".mappa-sheet");
		await tapText(page, ".mappa-sheet-attach .mappa-btn", "Новую заметку…");
		await page.waitForSelector(".mappa-sheet .mappa-sheet-input");
		await page.fill(".mappa-sheet .mappa-sheet-input", "Нашивки к весне");
		await tapText(page, ".mappa-sheet .mappa-btn", "Создать");
		await page.waitForTimeout(900);
		w = await winOf(page, "![[Нашивки к весне]]");
		eq(w && [w.live, w.editor, w.focused], [true, true, true], "новая заметка — сразу правка в окне, курсор в нём");
		await page.keyboard.type("эскизы нашивок");
		await page.waitForTimeout(100);
		const sp = await emptySpot(page);
		await page.touchscreen.tap(sp.x, sp.y);
		await page.waitForTimeout(500);
		eq(await page.evaluate(() => window.fileText("03 Resources/Карты/Нашивки к весне.md")), "эскизы нашивок", "напечатанное — в новой заметке");
		await page.screenshot({ path: path.join(out, `24b-new-note-${device}-${theme}.png`) });
	}
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 26. 0.6.3: дашборд «Карты» — коллекции папками, закрепление, свои обложки ──
const SHELF_VAULT = {
	"03 Resources/Карты/Работа.md": "%% карта %%\n- Работа\n\t- Заказы\n\t- Идеи\n",
	"03 Resources/Карты/Magnum Opus.md": "%% карта %%\n- Magnum Opus\n\t- Corpus\n\t- Anima\n\t- Spiritus\n",
	"03 Resources/Карты/Путь воина.md": "%% карта %%\n- Путь воина\n\t- Тело\n\t- Дух\n",
	"03 Resources/Карты/Рогалик.md": "%% карта %%\n- Рогалик\n\t- Мир\n",
};
const fm = (page, f) => page.evaluate((p) => window.fileText(p), `03 Resources/Карты/${f}.md`);
const boardState = (page) =>
	page.evaluate(() => {
		const b = document.querySelector(".mappa-board");
		const grid = b.querySelector(".mappa-board-grid");
		return {
			sections: [...grid.children].filter((x) => x.classList.contains("mappa-board-section")).map((x) => x.textContent),
			tiles: [...grid.querySelectorAll(".mappa-tile")].map((t) => t.querySelector(".mappa-tile-title").textContent + (t.classList.contains("is-pinned") ? "📌" : "") + (t.querySelector(".mappa-tile-cover") ? "🖼" : "")),
			folders: [...b.querySelectorAll(".mappa-folder")].map((f) => (f.classList.contains("is-new") ? "＋" : `${f.querySelector(".mappa-folder-name").textContent}·${f.querySelector(".mappa-folder-count").textContent}`)),
			nav: b.querySelector(".mappa-board-nav").style.display === "none" ? null : b.querySelector(".mappa-board-colname")?.textContent,
		};
	});
const longPress = async (page, cdp, sel, text) => {
	const c = await page.evaluate(
		([q, t]) => {
			const e = [...document.querySelectorAll(q)].find((x) => x.textContent === t);
			if (!e) return null;
			const box = e.closest(".mappa-tile") ?? e;
			box.scrollIntoView({ block: "center" });
			const r = box.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
		},
		[sel, text],
	);
	if (!c) throw new Error(`нет «${text}»`);
	await touch(cdp, "touchStart", [c]);
	await page.waitForTimeout(750);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(120);
};
const menuItems = (page) => page.evaluate(() => [...document.querySelectorAll("body > .menu .menu-item")].map((x) => x.textContent));
const settle = (page) => page.waitForTimeout(900);

/** коснуться элемента, сначала прокрутив к нему (на iPhone дашборд длиннее экрана) */
const tapV = async (page, sel, text) => {
	await page.evaluate(([q, t]) => [...document.querySelectorAll(q)].find((x) => t === undefined || x.textContent === t)?.scrollIntoView({ block: "center" }), [sel, text]);
	await page.waitForTimeout(60);
	return text === undefined ? tapSel(page, sel) : tapText(page, sel, text);
};
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`26. 0.6.3: дашборд — закрепить, коллекции, обложка (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const cdp = await ctx.newCDPSession(page);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), SHELF_VAULT);
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-tile .mappa-node", { timeout: 5000 }).catch(() => {});
	await page.waitForTimeout(300);
	let st = await boardState(page);
	eq(st.folders, ["＋"], "коллекций пока нет — в ряду папок только «＋ Коллекция»");
	eq(st.sections, [], "закреплённых нет — разделов нет");

	// закрепить
	await longPress(page, cdp, ".mappa-board-grid .mappa-tile-title", "Путь воина");
	const items = await menuItems(page);
	check(["Закрепить наверху", "В коллекцию…", "Обложка…"].every((x) => items.includes(x)), `в меню миниатюры: закрепить, в коллекцию, обложка (${items.join(", ")})`);
	await tapV(page, "body > .menu .menu-item", "Закрепить наверху");
	await settle(page);
	check((await fm(page, "Путь воина")).startsWith("---\nзакреплено: true\n---\n%% карта %%"), "«Закрепить наверху» — свойство закреплено: true в заметке карты");
	st = await boardState(page);
	eq([st.sections, st.tiles[0]], [["Закреплённые", "Все карты"], "Путь воина📌"], "закреплённая карта — первой, своим разделом, с булавкой");

	// новая коллекция
	await tapV(page, ".mappa-folder.is-new");
	await page.waitForSelector(".mappa-collect-modal .mappa-collect-name");
	await page.fill(".mappa-collect-modal .mappa-collect-name", "Работа и тело");
	for (const t of ["Путь воина", "Работа"]) await tapV(page, ".mappa-collect-row span", t);
	await page.screenshot({ path: path.join(out, `26-new-collection-${device}-${theme}.png`) });
	await tapV(page, ".mappa-collect-buttons button", "Создать");
	await settle(page);
	check((await fm(page, "Работа")).includes('коллекции:\n  - "Работа и тело"'), "коллекция — свойство «коллекции» у отмеченных карт");
	st = await boardState(page);
	eq([st.nav, [...st.tiles].sort()], ["Работа и тело", ["Путь воина📌", "Работа"]], "после создания открыта страница коллекции с её картами");
	await page.screenshot({ path: path.join(out, `26-collection-${device}-${theme}.png`) });
	await tapV(page, ".mappa-board-back", "← Все карты");
	await page.waitForTimeout(150);
	eq((await boardState(page)).folders, ["Работа и тело·2 карты", "＋"], "на дашборде — папка коллекции с числом карт");
	await page.screenshot({ path: path.join(out, `26-board-${device}-${theme}.png`) });

	// страница коллекции
	await tapV(page, '.mappa-folder[data-key="работа и тело"]');
	await page.waitForTimeout(200);
	st = await boardState(page);
	eq([st.nav, [...st.tiles].sort()], ["Работа и тело", ["Путь воина📌", "Работа"]], "страница коллекции: имя и её карты");
	// переименовать
	await tapV(page, ".mappa-board-colacts .mappa-btn", "Переименовать");
	await page.waitForSelector(".mappa-collect-modal .mappa-collect-name");
	await page.fill(".mappa-collect-modal .mappa-collect-name", "Труды");
	await tapV(page, ".mappa-collect-buttons button", "Переименовать");
	await settle(page);
	check((await fm(page, "Работа")).includes('  - "Труды"') && (await fm(page, "Путь воина")).includes('  - "Труды"'), "«Переименовать» — новое имя у всех карт коллекции");
	eq((await boardState(page)).nav, "Труды", "страница — уже с новым именем");
	// убрать из коллекции
	await longPress(page, cdp, ".mappa-board-grid .mappa-tile-title", "Работа");
	await tapV(page, "body > .menu .menu-item", "Убрать из «Труды»");
	await settle(page);
	check(!(await fm(page, "Работа")).includes("коллекции"), "«Убрать из «…»» — свойство у карты убрано целиком (коллекций больше нет)");
	eq((await boardState(page)).tiles, ["Путь воина📌"], "в коллекции осталась одна карта");
	// добавить карты галочками
	await tapV(page, ".mappa-board-colacts .mappa-btn", "Добавить карты");
	await page.waitForSelector(".mappa-collect-modal .mappa-collect-row");
	await tapV(page, ".mappa-collect-row span", "Рогалик");
	await tapV(page, ".mappa-collect-buttons button", "Готово");
	await settle(page);
	eq([...(await boardState(page)).tiles].sort(), ["Путь воина📌", "Рогалик"], "«Добавить карты» — отмеченная карта в коллекции");

	// «В коллекцию…» из меню и новая коллекция там же
	await tapV(page, ".mappa-board-back", "← Все карты");
	await page.waitForTimeout(150);
	await longPress(page, cdp, ".mappa-board-grid .mappa-tile-title", "Magnum Opus");
	await tapV(page, "body > .menu .menu-item", "В коллекцию…");
	await page.waitForSelector(".mappa-collect-modal");
	await tapV(page, ".mappa-collect-row span", "Труды");
	await page.fill(".mappa-collect-modal .mappa-collect-name", "Магия");
	await tapV(page, ".mappa-collect-buttons button", "Готово");
	await settle(page);
	check((await fm(page, "Magnum Opus")).includes('коллекции:\n  - "Труды"\n  - "Магия"'), "«В коллекцию…» — отмеченная и новая коллекции");
	eq((await boardState(page)).folders, ["Магия·1 карта", "Труды·3 карты", "＋"], "папки по алфавиту, с числом карт");

	// обложка
	await longPress(page, cdp, ".mappa-board-grid .mappa-tile-title", "Magnum Opus");
	const b64 = await makePng(page, 1200, 900, "#6b3fa0");
	const chooser = page.waitForEvent("filechooser");
	await tapV(page, "body > .menu .menu-item", "Обложка…");
	await (await chooser).setFiles({ name: "IMG_0007.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") });
	await settle(page);
	check((await fm(page, "Magnum Opus")).includes('обложка: "[[Magnum Opus (обложка).png]]"'), "обложка — свойство со ссылкой на картинку");
	const cover = await page.evaluate(async () => {
		const f = window.app.vault.getAbstractFileByPath("06 Other/Archive/Files/Magnum Opus (обложка).png");
		if (!f) return null;
		const img = new Image();
		img.src = window.app.vault.getResourcePath(f);
		await img.decode();
		return [img.naturalWidth, img.naturalHeight];
	});
	eq(cover, [800, 600], "обложка уменьшена до 800 точек по длинной стороне, лежит в папке вложений");
	st = await boardState(page);
	check(st.tiles.includes("Magnum Opus🖼"), "на миниатюре — своя обложка вместо карты");
	await page.screenshot({ path: path.join(out, `26-cover-${device}-${theme}.png`) });
	await longPress(page, cdp, ".mappa-board-grid .mappa-tile-title", "Magnum Opus");
	eq((await menuItems(page)).filter((x) => /обложк/i.test(x)), ["Сменить обложку…", "Убрать обложку"], "у карты с обложкой — «Сменить обложку…» и «Убрать обложку»");
	await tapV(page, "body > .menu .menu-item", "Убрать обложку");
	await settle(page);
	check(!(await fm(page, "Magnum Opus")).includes("обложка"), "«Убрать обложку» — свойства нет");
	check((await boardState(page)).tiles.includes("Magnum Opus"), "миниатюра снова картой");

	// открепить
	await longPress(page, cdp, ".mappa-board-grid .mappa-tile-title", "Путь воина");
	await tapV(page, "body > .menu .menu-item", "Открепить");
	await settle(page);
	eq((await boardState(page)).sections, [], "«Открепить» — раздела закреплённых нет");

	// удалить коллекцию: карты остаются
	await tapV(page, '.mappa-folder[data-key="труды"]');
	await page.waitForTimeout(200);
	await tapV(page, ".mappa-board-colacts .mappa-btn", "Удалить коллекцию");
	await page.waitForSelector(".mappa-collect-modal");
	check(/Карты останутся/.test(await page.evaluate(() => document.querySelector(".mappa-collect-modal .mappa-collect-note").textContent)), "окно удаления говорит, что карты останутся");
	await tapV(page, ".mappa-collect-buttons button", "Удалить коллекцию");
	await settle(page);
	st = await boardState(page);
	eq([st.nav, st.folders, st.tiles.length], [null, ["Магия·1 карта", "＋"], 4], "коллекция удалена, все четыре карты на месте");
	check(!/коллекции|закреплено/.test(await fm(page, "Путь воина")) && (await fm(page, "Путь воина")).endsWith("%% карта %%\n- Путь воина\n\t- Тело\n\t- Дух\n"), "у заметки не осталось свойств коллекции и закрепления, карта цела");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 27. 0.6.4: «Карты» (⌂) вверху, «3/5» в шапке окна заметки ──
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`27. 0.6.4: «Карты» вверху, чек-лист в шапке окна (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await appOpen(device, theme, WORK_VAULT, WORK_FILE);
	const top = await page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const bar = c.querySelector(".mappa-top").getBoundingClientRect();
		// видимые: «Показ» на iPhone — в меню вкладки (1.0)
		const bs = [...c.querySelectorAll(".mappa-top-btn")].filter((b) => b.offsetParent);
		const title = c.querySelector(".mappa-title");
		return {
			first: bs[0]?.getAttribute("aria-label") ?? null,
			fit: bs.every((b) => {
				const r = b.getBoundingClientRect();
				return r.left >= bar.left && r.right <= bar.right && r.width >= 34 && r.height >= 38;
			}),
			title: title.getBoundingClientRect().width >= 60,
		};
	});
	eq(top, { first: "Все карты", fit: true, title: true }, "вверху первой — «Карты», все значки помещаются, название видно");
	const head = await page.evaluate(() => {
		const w = [...document.querySelectorAll(".mappa-map-view .mappa-node.is-window")].find((n) => n.querySelector(".mappa-win-title")?.textContent === "Текущие заказы");
		const c = w?.querySelector(".mappa-win-count");
		return c ? { text: c.textContent, label: c.getAttribute("aria-label"), inHead: c.parentElement.classList.contains("mappa-win-head") } : null;
	});
	eq(head, { text: "1/2", label: "Отмечено 1 из 2", inHead: true }, "в шапке окна — сколько пунктов чек-листа отмечено");
	await page.screenshot({ path: path.join(out, `27-top-${device}-${theme}.png`) });
	// отметили пункт в заметке — окно на карте обновилось
	await page.evaluate(async (p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		await window.app.vault.modify(f, window.fileText(p).replace("- [ ] Puffco", "- [x] Puffco"));
	}, ORDERS_FILE);
	await page.waitForTimeout(900);
	eq(
		await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-win-count")].map((c) => [c.textContent, c.classList.contains("is-done")])),
		[["2/2", true]],
		"отметили пункт в заметке — в окне «2/2», всё сделано — тише",
	);
	// «Карты» — дашборд в этой же вкладке, правка сохранена
	await tapButton(page, "Все карты");
	await page.waitForFunction(() => window.app.workspace.activeLeaf.view.getViewType() === "mappa-maps", null, { timeout: 4000 }).catch(() => {});
	await page.waitForSelector(".mappa-board .mappa-tile", { timeout: 5000 }).catch(() => {});
	await page.waitForTimeout(300);
	const home = await page.evaluate(() => ({
		type: window.app.workspace.activeLeaf.view.getViewType(),
		tiles: [...document.querySelectorAll(".mappa-board .mappa-tile-title, .mappa-board .mappa-tile .mappa-tile-name")].map((t) => t.textContent).filter(Boolean).length > 0 || document.querySelectorAll(".mappa-board .mappa-tile").length > 0,
		mapViews: document.querySelectorAll(".mappa-map-view .mappa-editor").length,
	}));
	eq(home, { type: "mappa-maps", tiles: true, mapViews: 0 }, "«Карты» открывает дашборд со всеми картами в этой же вкладке");
	await page.screenshot({ path: path.join(out, `27-home-${device}-${theme}.png`) });
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// окно правки поверх заметки: «Карты» закрывает его и открывает дашборд
{
	console.log("27. 0.6.4: «Карты» из окна правки (iPad, светлая)");
	const { page, ctx, errors } = await appOpen("ipad", "light", { ...WORK_VAULT, "Мысли.md": "# Мысли\n\n%% карта %%\n- Мысли\n\t- Одна\n" }, null);
	await page.evaluate(async () => {
		const leaf = window.app.workspace.getLeaf(false);
		await leaf.openFile(window.app.vault.getAbstractFileByPath("Мысли.md"));
	});
	await page.waitForTimeout(300);
	await page.evaluate(() => window.plugin.openEditorForFile(window.app.vault.getAbstractFileByPath("Мысли.md"), 0, window.fileText("Мысли.md")));
	await page.waitForSelector(".mappa-modal .mappa-editor .mappa-node", { timeout: 3000 }).catch(() => {});
	const has = await page.evaluate(() => !!document.querySelector(".mappa-modal .mappa-editor"));
	if (has) {
		await tapButton(page, "Все карты");
		await page.waitForTimeout(800);
		eq(
			await page.evaluate(() => ({ modal: !!document.querySelector(".mappa-modal .mappa-editor"), type: window.app.workspace.activeLeaf.view.getViewType() })),
			{ modal: false, type: "mappa-maps" },
			"окно правки закрылось, открылся дашборд",
		);
	} else check(false, "окно правки открылось");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 28. 0.6.4: готовая карта в заметке — ![[Карта]] и ветка ![[Карта#^id]], «Такая карта уже есть» ──
const EMB_MAP = "03 Resources/Карты/Путь воина.md";
const EMB_VAULT = {
	[EMB_MAP]: "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Бокс\n\t\t- Борьба\n\t- Дух\n",
	"Дневник.md": "# Дневник\n\nСегодня тренировка\n\n",
};
const embedsInfo = (page, scope) =>
	page.evaluate((sc) => {
		const root = document.querySelector(sc);
		return [...(root?.querySelectorAll(".mappa-map-embed") ?? [])].map((e) => ({
			kind: e.querySelector(".mappa-caption-kind")?.textContent ?? null,
			title: e.querySelector(".mappa-caption-title")?.textContent ?? null,
			from: e.querySelector(".mappa-caption-from")?.textContent ?? null,
			cards: [...e.querySelectorAll(".mappa-node .mappa-text")].map((t) => t.textContent),
		}));
	}, scope);
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`28. 0.6.4: готовая карта в заметке — вся и веткой (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await appOpen(device, theme, EMB_VAULT, null);

	// «Вставить карту…»: сверху — карты целиком, поиск находит ветку
	await page.evaluate(() => window.embedLine("Дневник.md", 3));
	await page.waitForSelector(".mappa-picker .suggestion-item");
	eq(await page.evaluate(() => document.querySelector(".mappa-picker .suggestion-item")?.textContent), "Путь воина · вся карта", "в окне «Вставить карту…» сверху — карта целиком");
	await page.fill(".mappa-picker .prompt-input", "бокс");
	await page.waitForTimeout(60);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForTimeout(600);
	const id = /\t\t- Бокс \^([a-z][a-z0-9]{5})\n/.exec(await page.evaluate((p) => window.fileText(p), EMB_MAP))?.[1] ?? null;
	check(!!id, "у ветки «Бокс» в карте появился id");
	eq((await page.evaluate(() => window.fileText("Дневник.md"))).split("\n")[3], `![[Путь воина#^${id}]]`, "ветка вставлена строкой ![[Путь воина#^id]] вместо пустой");
	// вся карта — под непустой строкой
	await page.evaluate(() => window.embedLine("Дневник.md", 2));
	await page.waitForSelector(".mappa-picker .suggestion-item");
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForTimeout(500);
	eq(await page.evaluate(() => window.fileText("Дневник.md")), `# Дневник\n\nСегодня тренировка\n![[Путь воина]]\n![[Путь воина#^${id}]]\n`, "вся карта — отдельной строкой под строкой курсора");
	check(!(await page.evaluate((p) => window.fileText(p), EMB_MAP)).includes("Дневник"), "карта не скопирована: в заметке только ссылки");

	// режим чтения: живые карты оттуда
	await page.evaluate(async () => {
		const leaf = window.app.workspace.getLeaf(false);
		await leaf.openFile(window.app.vault.getAbstractFileByPath("Дневник.md"));
	});
	await page.waitForTimeout(400);
	eq(
		await embedsInfo(page, ".markdown-preview-view"),
		[
			{ kind: "Карта", title: "Путь воина", from: null, cards: ["Путь воина", "Тело", "Бокс", "Борьба", "Дух"] },
			{ kind: "Ветка", title: "Бокс", from: "из «Путь воина»", cards: ["Бокс"] },
		],
		"в режиме чтения — вся карта и ветка, подпись «Ветка · Бокс из «Путь воина»»",
	);
	await page.screenshot({ path: path.join(out, `28-reading-${device}-${theme}.png`), fullPage: true });

	// карту поправили в источнике — вклейки обновились сами
	await page.evaluate(async (p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		await window.app.vault.modify(f, window.fileText(p).replace(/(\t\t- Бокс \^[a-z0-9]+\n)/, "$1\t\t\t- Перчатки\n"));
	}, EMB_MAP);
	await page.waitForTimeout(1000);
	eq((await embedsInfo(page, ".markdown-preview-view")).map((e) => e.cards), [["Путь воина", "Тело", "Бокс", "Перчатки", "Борьба", "Дух"], ["Бокс", "Перчатки"]], "карту поправили — обе вклейки показывают новое");

	// касание ветки — правка той самой карты, «Бокс» выбран; правка ложится в источник
	await page.evaluate(() => {
		const e = document.querySelectorAll(".markdown-preview-view .mappa-map-embed .mappa-frame")[1].getBoundingClientRect();
		window.__e = { x: e.left + e.width / 2, y: e.top + Math.min(e.height / 2, 60) };
	});
	await page.evaluate(() => window.scrollTo(0, 0));
	const fr = await page.evaluate(() => {
		const el = document.querySelectorAll(".markdown-preview-view .mappa-map-embed .mappa-frame")[1];
		el.scrollIntoView({ block: "center" });
		const b = el.getBoundingClientRect();
		return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
	});
	await page.touchscreen.tap(fr.x, fr.y);
	await page.waitForSelector(".mappa-modal .mappa-editor", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(200);
	eq(
		await page.evaluate(() => ({
			title: document.querySelector(".mappa-modal .mappa-title")?.textContent ?? null,
			selected: document.querySelector(".mappa-modal .mappa-node.is-selected .mappa-text")?.textContent ?? null,
		})),
		{ title: "Путь воина", selected: "Бокс" },
		"касание ветки — правка карты «Путь воина», «Бокс» выбран",
	);
	await tapButton(page, "+ Ветка");
	await page.keyboard.type("Бинты");
	await page.waitForTimeout(450);
	await tapButton(page, "Готово");
	await page.waitForTimeout(1100);
	check((await page.evaluate((p) => window.fileText(p), EMB_MAP)).includes("\t\t\t- Бинты"), "новая мысль записана в саму карту");
	eq((await embedsInfo(page, ".markdown-preview-view"))[1]?.cards, ["Бокс", "Перчатки", "Бинты"], "ветка в заметке сразу с новой мыслью");

	// режим редактирования: строки ![[…]] — тоже картами
	const live = await page.evaluate(() => {
		const v = window.cmEditor("Дневник.md");
		const out = {
			embeds: v.dom.querySelectorAll(".mappa-map-embed").length,
			raw: v.dom.textContent.includes("![["),
		};
		return out;
	});
	eq(live, { embeds: 2, raw: false }, "в режиме редактирования строки ![[…]] показаны картами");
	await page.screenshot({ path: path.join(out, `28-live-${device}-${theme}.png`) });
	await page.evaluate(() => document.querySelector(".mock-cm")?.remove());

	// ссылка на картинку или обычную заметку — не трогаем
	await page.evaluate(async () => {
		await window.app.vault.create("Просто.md", "# Просто\n\nтекст\n");
		await window.app.vault.create("Ещё.md", "![[Просто]]\n");
		const leaf = window.app.workspace.getLeaf(false);
		await leaf.openFile(window.app.vault.getAbstractFileByPath("Ещё.md"));
	});
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => [document.querySelectorAll(".markdown-preview-view .mappa-map-embed").length, document.querySelectorAll(".markdown-preview-view .internal-embed").length]), [0, 1], "вклейка обычной заметки остаётся вклейкой Obsidian");

	// «Новая карта» с именем существующей — «Такая карта уже есть»
	await page.evaluate(() => window.ribbon("Новая карта"));
	await page.waitForTimeout(150);
	await page.keyboard.type("Путь воина");
	await page.waitForTimeout(450);
	await tapButton(page, "Готово");
	await page.waitForSelector(".mappa-twin-modal", { timeout: 3000 }).catch(() => {});
	eq(
		await page.evaluate(() => ({
			title: document.querySelector(".mappa-twin-modal .modal-title")?.textContent ?? null,
			buttons: [...document.querySelectorAll(".mappa-twin-modal button")].map((b) => b.textContent),
		})),
		{ title: "Такая карта уже есть", buttons: ["Создать новую", "Открыть её"] },
		"новая карта с именем существующей — вопрос «Открыть её или создать новую?»",
	);
	await page.screenshot({ path: path.join(out, `28-twin-${device}-${theme}.png`) });
	await page.click(".mappa-twin-modal button.mod-cta");
	await page.waitForTimeout(700);
	eq(
		await page.evaluate(() => ({
			dupes: window.filePaths().filter((p) => /Путь воина \d|Новая карта/.test(p)),
			tab: window.app.workspace.activeLeaf.view.getViewType(),
			file: window.app.workspace.activeLeaf.view.file?.path ?? null,
		})),
		{ dupes: [], tab: "mappa-map", file: EMB_MAP },
		"«Открыть её» — открыта существующая карта, дубликата нет",
	);

	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 29. 0.6.4: несколько путей наверх — «Выше» помнит, откуда пришли ──
{
	console.log("29. 0.6.4: древо в двух деревьях — путь помнится (iPhone, тёмная)");
	const ROUTE_VAULT = {
		"03 Resources/Карты/Мой путь.md": "%% карта %%\n- Мой путь\n\t- Macrocosmus\n\t\t- [[Работа]]\n",
		"03 Resources/Карты/Magnum Opus.md": "%% карта %%\n- Magnum Opus\n\t- Corpus\n\t\t- [[Работа]]\n",
		"03 Resources/Карты/Работа.md": "%% карта %%\n- Работа\n\t- Заказы\n",
	};
	const { page, ctx, errors } = await appOpen("iphone", "dark", ROUTE_VAULT, "03 Resources/Карты/Работа.md");
	await page.waitForTimeout(300);
	const st = () =>
		page.evaluate(() => {
			const c = window.app.workspace.activeLeaf.containerEl;
			return {
				title: c.querySelector(".mappa-title")?.textContent ?? null,
				trail: [...c.querySelectorAll(".mappa-trail .mappa-crumb.is-tree")].map((b) => b.textContent),
				more: c.querySelector(".mappa-entrances")?.style.display === "none" ? null : c.querySelector(".mappa-routes-btn")?.textContent ?? null,
				routes: [...c.querySelectorAll(".mappa-route")].map((b) => b.textContent),
			};
		});
	const first = await st();
	eq([first.title, first.trail.length, first.more, first.routes.length], ["Работа", 1, "+1 путь", 1], "открыли прямо: над картой — один путь, второй — в «+1 путь»");
	const other = first.routes[0];
	await page.screenshot({ path: path.join(out, `29-routes-iphone-dark.png`) });
	// другим путём: «+1 путь» → то древо, оттуда снова в «Работа»
	await tapSel(page, ".mappa-map-view .mappa-routes-btn");
	await page.waitForTimeout(80);
	await page.screenshot({ path: path.join(out, `29-routes-open-iphone-dark.png`) });
	await tapText(page, ".mappa-map-view .mappa-route", other);
	await page.waitForFunction((t) => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent === t, other, { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(500);
	await tapButton(page, "Войти");
	await page.waitForFunction(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent === "Работа", null, { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(300);
	eq((await st()).trail, [other], "вошли через другое древо — оно над картой");
	// открыли «Работа» заново — путь тот, которым пришли в прошлый раз
	await page.evaluate(async () => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath("03 Resources/Карты/Работа.md")));
	await page.waitForTimeout(500);
	const again = await st();
	eq([again.trail, again.routes.length], [[other], 1], "открыли снова — «Выше» ведёт туда, откуда пришли в прошлый раз");
	await tapButton(page, "На древо выше");
	await page.waitForFunction((t) => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent === t, other, { timeout: 3000 }).catch(() => {});
	eq((await st()).title, other, "«Выше» — без выбора, по запомненному пути");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 30. 0.6.4: двойники и нити ──
const TH_WAR = "03 Resources/Карты/Путь воина.md";
const TH_MAG = "03 Resources/Карты/Магия.md";
const TH_VAULT = {
	[TH_MAG]: "%% карта %%\n- Магия\n\t- Ритуал ^rit001\n\t- Символы [[Путь воина#^disc01|✦]]\n\t- Звёзды\n",
	[TH_WAR]:
		"%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Дисциплина [[Путь воина#^duh001|✦]] ^disc01\n\t\t- Бокс [[Магия#^rit001|✦]]\n\t- Дух [[Путь воина#^disc01|✦]] ^duh001\n\t\t- [[Магия#^rit001|Ритуал]]\n",
	"Заметка.md": "# Заметка\n\n![[Путь воина]]\n",
};
const thState = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const card = (t) => [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === t);
		const layer = c.querySelector(".mappa-threads");
		return {
			title: c.querySelector(".mappa-title")?.textContent ?? null,
			selected: c.querySelector(".mappa-viewport > .mappa-stage > .mappa-node.is-selected .mappa-text")?.textContent ?? null,
			echo: [...c.querySelectorAll(".mappa-node.is-echo .mappa-text")].map((t) => t.textContent),
			stars: ["Дисциплина", "Бокс", "Дух", "Тело"].map((t) => {
				const m = card(t)?.querySelector(":scope > .mappa-thread-mark");
				return m ? (m.classList.contains("is-in") ? "in" : "out") : null;
			}),
			paths: layer ? [...layer.querySelectorAll("path.mappa-thread")].map((p) => ((s, e) => (s && e ? "both" : e ? "out" : s ? "in" : "line"))(p.getAttribute("marker-start"), p.getAttribute("marker-end")) + (p.classList.contains("is-hot") ? ":hot" : "")) : [],
			plaques: layer ? [...layer.querySelectorAll(".mappa-thread-plaque")].map((p) => p.textContent + (p.classList.contains("is-hot") ? ":hot" : "")) : [],
			mode: c.querySelector(".mappa-threads-btn")?.textContent ?? null,
			hidden: layer ? getComputedStyle(layer.querySelector(".mappa-threads-svg")).display === "none" : null,
		};
	});
for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`30. 0.6.4: двойники и нити (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await appOpen(device, theme, TH_VAULT, TH_WAR);
	await page.waitForTimeout(500);
	let st = await thState(page);
	eq(st.echo, ["Ритуал"], "двойник — двойной рамкой, с текстом подлинника");
	eq(st.stars, ["out", "out", "out", null], "у карточек с нитями — звёздочка ✦ (своя нить)");
	eq([...st.paths].sort(), ["both", "in", "out"], "в древе — одна дуга со стрелками на обоих концах (⇄); к «Магии» — дуга к плашке, из «Магии» — дуга к карточке");
	eq(st.plaques, ["Магия · 2"], "нити в другое древо — одна плашка «Магия · 2» у правого края");
	eq(st.mode, "✦ Связи: тихо", "кнопка «Связи» — тихо");
	await page.screenshot({ path: path.join(out, `30-threads-${device}-${theme}.png`) });
	// выбранная карточка: её нити золотые
	await tapTab(page, "Бокс");
	await page.waitForTimeout(150);
	st = await thState(page);
	eq([st.paths.filter((p) => p.endsWith(":hot")).length, st.plaques], [1, ["Магия · 2:hot"]], "у выбранной «Бокс» нить и плашка — золотые, остальные тише");
	await page.screenshot({ path: path.join(out, `30-hot-${device}-${theme}.png`) });
	// «Связи»: ярко → спрятаны → тихо
	await tapSel(page, ".mappa-map-view .mappa-threads-btn");
	await page.waitForTimeout(100);
	eq((await thState(page)).mode, "✦ Связи: ярко", "«Связи» — ярко");
	await tapSel(page, ".mappa-map-view .mappa-threads-btn");
	await page.waitForTimeout(100);
	st = await thState(page);
	eq([st.mode, st.hidden, st.stars[1]], ["✦ Связи: спрятаны", true, "out"], "«Связи» — спрятаны: дуг нет, звёздочки остались");
	await tapSel(page, ".mappa-map-view .mappa-threads-btn");
	await page.waitForTimeout(100);
	eq((await page.evaluate(() => window.plugin.settings.threadMode)), "quiet", "выбор «Связей» запоминается");

	// подлинник переименовали — двойник показывает новое
	await page.evaluate(async (p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		await window.app.vault.modify(f, window.fileText(p).replace("- Ритуал ^rit001", "- Великий ритуал ^rit001"));
	}, TH_MAG);
	await page.waitForTimeout(1100);
	eq((await thState(page)).echo, ["Великий ритуал"], "подлинник переименовали — двойник показывает новое");

	// «Связать…» → «Нитью»: от «Тело» к «Звёзды» в «Магии»
	await tapTab(page, "Тело");
	await page.waitForTimeout(100);
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	await tapText(page, ".mappa-sheet .mappa-btn", "Связать…");
	await page.waitForSelector(".mappa-picker .suggestion-item");
	await page.fill(".mappa-picker .prompt-input", "звёзд");
	await page.waitForTimeout(60);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForSelector(".mappa-sheet .mappa-sheet-label", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(150);
	eq(
		await page.evaluate(() => ({ title: document.querySelector(".mappa-sheet-title")?.textContent, label: document.querySelector(".mappa-sheet-label")?.textContent, items: [...document.querySelectorAll(".mappa-sheet-attach .mappa-btn")].map((b) => b.textContent) })),
		{ title: "Связать · Тело", label: "С «Звёзды»", items: ["Двойником", "Нитью", "Это она же"] },
		"«Связать…»: выбрали мысль — «Двойником», «Нитью» или «Это она же» (1.4)",
	);
	await page.screenshot({ path: path.join(out, `30-link-${device}-${theme}.png`) });
	await tapText(page, ".mappa-sheet .mappa-btn", "Нитью");
	await page.waitForTimeout(1200);
	const zid = /\t- Звёзды \^([a-z][a-z0-9]{5})/.exec(await page.evaluate((p) => window.fileText(p), TH_MAG))?.[1] ?? null;
	check(!!zid, "у «Звёзды» в «Магии» появился id");
	check((await page.evaluate((p) => window.fileText(p), TH_WAR)).includes(`\t- Тело [[Магия#^${zid}|✦]]`), "нить записана в карточку «Тело» ссылкой [[Магия#^id|✦]]");
	st = await thState(page);
	eq([st.stars[3], st.plaques], ["out", ["Магия · 3:hot"]], "у «Тело» — звёздочка, плашка «Магия · 3» (золотая: «Тело» выбрано)");
	// «Двойником»: под «Дух» — двойник «Символы»
	await tapTab(page, "Дух");
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	await tapText(page, ".mappa-sheet .mappa-btn", "Связать…");
	await page.waitForSelector(".mappa-picker .suggestion-item");
	await page.fill(".mappa-picker .prompt-input", "символ");
	await page.waitForTimeout(60);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForSelector(".mappa-sheet .mappa-sheet-label", { timeout: 3000 }).catch(() => {});
	await tapText(page, ".mappa-sheet .mappa-btn", "Двойником");
	await page.waitForTimeout(1200);
	st = await thState(page);
	eq([st.echo.sort(), st.selected], [["Великий ритуал", "Символы"], "Символы"], "двойник «Символы» встал веткой под «Дух» и выбран");
	const sid = /\t- Символы \[\[Путь воина#\^disc01\|✦\]\] \^([a-z][a-z0-9]{5})/.exec(await page.evaluate((p) => window.fileText(p), TH_MAG))?.[1] ?? null;
	check((await page.evaluate((p) => window.fileText(p), TH_WAR)).includes(`\t\t- [[Магия#^${sid}|Символы]]`), "двойник записан ссылкой [[Магия#^id|Символы]]");

	// касание выбранного двойника — к подлиннику
	await tapTab(page, "Символы");
	await page.waitForFunction(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent === "Магия", null, { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(400);
	st = await thState(page);
	eq([st.title, st.selected], ["Магия", "Символы"], "касание выбранного двойника — к подлиннику в «Магии»");
	eq(st.plaques, ["Путь воина · 3:hot"], "и с той стороны видно нити: плашка «Путь воина» (Символы, Ритуал, Звёзды)");
	// плашка — туда
	await tapSel(page, ".mappa-map-view .mappa-thread-plaque");
	await page.waitForFunction(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent === "Путь воина", null, { timeout: 3000 }).catch(() => {});
	eq((await thState(page)).title, "Путь воина", "касание плашки — в то древо");

	// вклейка в заметке: только звёздочки, без дуг
	await page.evaluate(async () => {
		const leaf = window.app.workspace.getLeaf("tab");
		await leaf.openFile(window.app.vault.getAbstractFileByPath("Заметка.md"));
	});
	await page.waitForTimeout(400);
	eq(
		await page.evaluate(() => ({
			stars: document.querySelectorAll(".markdown-preview-view .mappa-map-embed .mappa-thread-mark").length,
			arcs: document.querySelectorAll(".markdown-preview-view .mappa-threads").length,
			echo: [...document.querySelectorAll(".markdown-preview-view .mappa-node.is-echo .mappa-text")].map((t) => t.textContent).sort(),
		})),
		{ stars: 4, arcs: 0, echo: ["Великий ритуал", "Символы"] },
		"во вклейке в заметке — звёздочки и двойники, дуг нет",
	);
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 31. 0.8: удобство — «?» жесты, клавиатура не закрывает правку, карта на том же месте, главный экран ──
const UX_VAULT = {
	"03 Resources/Карты/Путь воина.md": "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Сила\n\t\t- Бокс\n\t\t- Фехтование\n\t- Дух\n\t\t- Молитва\n\t\t- Пост\n\t- Разум\n\t\t- Книги\n\t\t- Языки\n\t- Ремесло\n\t\t- Живопись\n\t\t- Код\n",
	"03 Resources/Карты/Фехтование.md": "%% карта %%\n- Фехтование\n\t- Мейер\n\t- Лихтенауэр\n",
	"03 Resources/Карты/Древо.md": "%% схема %%\n- Кетер %%@0,0%%\n- Хокма %%@160,90%%\n- Бина %%@-160,90%%\n",
};
const UX_MAP = "03 Resources/Карты/Путь воина.md";
for (const [device, theme] of [
	["iphone", "light"],
	["ipad", "dark"],
]) {
	console.log(`31. 0.8: удобство — «?» жесты, клавиатура, карта на том же месте, «Продолжить» (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	// клавиатура понарошку: visualViewport, который можно «поднять» (на iPhone и iPad видимая часть уменьшается снизу)
	await page.evaluate(() => {
		const vv = new EventTarget();
		Object.assign(vv, { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 });
		Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
		window.keyboard = (h) => {
			vv.height = innerHeight - h;
			vv.dispatchEvent(new Event("resize"));
		};
	});
	// настройки пустые — как у того, кто только что обновился
	await page.evaluate((v) => window.boot(v, {}), UX_VAULT);
	const openTab = async (f) => {
		await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), f);
		await page.waitForFunction(() => !!window.app.workspace.activeLeaf?.containerEl.querySelector(".mappa-editor .mappa-node"), null, { timeout: 3000 });
		await page.waitForTimeout(250);
	};
	const helpState = () =>
		page.evaluate(() => {
			const v = document.querySelector(".mappa-help-veil");
			const b = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-help-btn");
			const br = b?.getBoundingClientRect();
			return {
				open: !!v,
				title: v?.querySelector(".mappa-sheet-title")?.textContent ?? null,
				rows: v ? v.querySelectorAll(".mappa-help-row").length : 0,
				news: v ? v.querySelectorAll(".mappa-help-news-line").length : 0,
				btn: !!br && br.width > 0,
			};
		});

	// первый раз после обновления — жесты сами, с «Новым»
	await openTab(UX_MAP);
	let h = await helpState();
	// 1.0: на iPad ещё строка «Клавиатура»
	const ROWS = device === "iphone" ? 11 : 12;
	eq([h.open, h.title, h.rows, h.news], [true, "Жесты", ROWS, 3], `в первый раз после обновления поверх карты — «Жесты» и «Новое» (${ROWS} строк, 3 новости)`);
	// касание мимо окна — закрыть
	await page.touchscreen.tap(8, d.viewport.height - 8);
	await page.waitForTimeout(80);
	h = await helpState();
	check(!h.open, "касание мимо окна жестов закрывает его");
	eq(await page.evaluate(() => window.plugin.settings.helpSeen), "1.4", "что жесты показаны — запомнено в настройках");
	check(h.btn, "в углу карты — «?»");
	// «?» — снова, уже без «Нового»
	await tapButton(page, "Жесты");
	await page.waitForTimeout(80);
	h = await helpState();
	eq([h.open, h.rows, h.news], [true, ROWS, 0], "«?» открывает жесты — без «Нового»");
	await tapButton(page, "Понятно");
	await page.waitForTimeout(80);
	check(!(await helpState()).open, "«Понятно» закрывает жесты");

	// вторая карта — жесты больше сами не всплывают
	await openTab("03 Resources/Карты/Фехтование.md");
	check(!(await helpState()).open, "вторая карта открывается без окна жестов");
	await openTab(UX_MAP);

	// ── клавиатура не закрывает правку: карточка внизу экрана, печатаю — карта поднимает её над клавиатурой ──
	const KB = device === "iphone" ? 336 : 400;
	// выбрал карточку, она внизу экрана (над панелью на iPhone) — касаюсь ещё раз и печатаю
	const putLow = (t, gap) =>
		page.evaluate(
			([text, g]) => {
				const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
				const el = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === text);
				const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
				const r = el.getBoundingClientRect();
				e.ty += vp.bottom - g - r.bottom;
				e.tx += vp.left + vp.width / 2 - (r.left + r.width / 2);
				e.applyTransform();
			},
			[t, gap],
		);
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa.session.editor.fit(false));
	await page.waitForTimeout(60);
	await tapNode(page, "Языки");
	await page.waitForTimeout(300);
	await putLow("Языки", device === "iphone" ? 90 : 40);
	await page.waitForTimeout(100);
	await tapNode(page, "Языки");
	await page.waitForTimeout(120);
	check(await page.evaluate(() => !!window.app.workspace.activeLeaf.view.mappa.session.editor.editing), "второе касание — печатаю в «Языки»");
	await page.evaluate((k) => window.keyboard(k), KB);
	await page.waitForTimeout(600);
	const kb = await page.evaluate((k) => {
		const el = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "Языки");
		const r = el.getBoundingClientRect();
		const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
		const bar = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-selbar");
		const br = bar && bar.style.display !== "none" ? bar.getBoundingClientRect() : null;
		const help = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-help-btn").getBoundingClientRect();
		const free = innerHeight - k;
		return {
			above: r.bottom <= free - 8,
			onScreen: r.top >= vp.top,
			comfy: r.top + r.height / 2 <= vp.top + (free - vp.top) * 0.62,
			bar: br ? br.bottom <= free + 1 && br.top >= vp.top : null,
			keyboardClass: window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-editor").classList.contains("is-keyboard"),
			help: help.width > 0,
		};
	}, KB);
	eq(
		[kb.above, kb.onScreen, kb.comfy, kb.keyboardClass, kb.help],
		[true, true, true, true, false],
		"выехала клавиатура — правящаяся карточка поднялась повыше над ней, «?» спрятан",
	);
	check(kb.bar !== false, "панель («Готово») — над клавиатурой, а не под ней");
	await page.keyboard.type(" и письмо");
	await page.evaluate(() => window.keyboard(0));
	await page.waitForTimeout(200);
	await tapButton(page, "Готово");
	check(
		await page
			.waitForFunction((p) => window.fileText(p).includes("\t\t- Языки и письмо\n"), UX_MAP, { timeout: 3000 })
			.then(() => true)
			.catch(() => false),
		"напечатанное записалось в заметку",
	);

	// ── карта на том же месте: выбранная и масштаб — как оставили ──
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa.session.editor.fit(false));
	await page.waitForTimeout(60);
	await tapNode(page, "Бокс");
	await page.waitForTimeout(80);
	await page.evaluate(() => {
		const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
		const el = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "Бокс");
		const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
		const r = el.getBoundingClientRect();
		// щипок у «Бокса» — крупнее, «Бокс» остаётся под пальцами
		e.zoomAt(r.left + r.width / 2 - vp.left, r.top + r.height / 2 - vp.top, 1.45);
	});
	await page.waitForTimeout(80);
	// что посередине вида — в координатах карты (вид новой вкладки может быть чуть другого размера)
	const camNow = () =>
		page.evaluate(() => {
			const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
			const v = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport");
			return { s: e.scale, x: (v.clientWidth / 2 - e.tx) / e.scale, y: (v.clientHeight / 2 - e.ty) / e.scale, sel: e.selected?.text ?? null };
		});
	const before = await camNow();
	await page.evaluate(() => window.app.workspace.activeLeaf.detach());
	await page.waitForTimeout(100);
	await openTab(UX_MAP);
	const after = await camNow();
	check(
		Math.abs(after.s - before.s) < 0.01 && Math.abs(after.x - before.x) < 1 && Math.abs(after.y - before.y) < 1 && after.sel === "Бокс",
		`карта открылась там же, где её оставили: масштаб, место и выбранная «Бокс» (${JSON.stringify({ before, after })})`,
	);

	// ── главный экран: «Продолжить» — последняя карта, «Недавние», «＋ Создать» ──
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-tile-hero", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(200);
	const home = await page.evaluate(() => ({
		heads: [...document.querySelectorAll(".mappa-board-home .mappa-board-section")].map((x) => x.textContent),
		hero: document.querySelector(".mappa-board .mappa-tile-hero .mappa-tile-title")?.textContent ?? null,
		go: document.querySelector(".mappa-board .mappa-tile-hero .mappa-tile-go")?.textContent ?? null,
		recent: [...document.querySelectorAll(".mappa-board .mappa-board-recent .mappa-tile-title")].map((x) => x.textContent),
	}));
	eq(home, { heads: ["Продолжить", "Недавние"], hero: "Путь воина", go: "Продолжить", recent: ["Фехтование"] }, "главный экран: «Продолжить» — «Путь воина», в «Недавних» — «Фехтование»");
	await tapButton(page, "＋ Создать");
	await page.waitForTimeout(80);
	eq(
		await page.evaluate(() => [...document.querySelectorAll(".mappa-board-menu .mappa-board-menu-label")].map((x) => x.textContent)),
		["Новая карта", "Новая доска", "Новая схема", "Импорт карты"],
		"«＋ Создать» — карта, доска, схема, импорт",
	);
	// касание мимо меню (по заголовку «Карты») — меню закрылось, ничего не открылось
	await tapText(page, ".mappa-board-title", "Карты");
	await page.waitForTimeout(80);
	check(await page.evaluate(() => !document.querySelector(".mappa-board-menu")), "касание мимо меню «＋ Создать» закрывает его");
	await tapSel(page, ".mappa-board .mappa-tile-hero");
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent ?? null), "Путь воина", "касание «Продолжить» — снова в карте");

	// переименовал заметку — её место и «Недавние» едут за ней
	await page.evaluate(async () => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath("03 Resources/Карты/Фехтование.md"), "03 Resources/Карты/Фехт.md"));
	await page.waitForTimeout(50);
	eq(
		await page.evaluate(() => window.plugin.settings.opened.map((o) => o.key)),
		["03 Resources/Карты/Путь воина.md#0", "03 Resources/Карты/Фехт.md#0"],
		"переименовал заметку — «Недавние» помнят её под новым именем",
	);

	// ── схема: подпись внизу экрана — над клавиатурой ──
	await openTab("03 Resources/Карты/Древо.md");
	await page.waitForTimeout(200);
	check(await page.evaluate(() => !!window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-sch-editor .mappa-help-btn")), "у схемы тоже «?» в углу");
	await tapButton(page, "Выбор");
	await page.waitForTimeout(60);
	const schLow = await page.evaluate(() => {
		const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
		const el = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-sch-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "Бина");
		if (!el) return false;
		const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
		const r = el.getBoundingClientRect();
		e.ty += vp.bottom - 60 - r.bottom;
		e.applyTransform();
		const r2 = el.getBoundingClientRect();
		return { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 };
	});
	check(!!schLow, "узел «Бина» на схеме нашёлся");
	if (schLow) {
		await page.touchscreen.tap(schLow.x, schLow.y);
		await page.waitForTimeout(120);
		await tapButton(page, "Править подпись");
		await page.waitForTimeout(120);
		await page.evaluate((k) => window.keyboard(k), KB);
		await page.waitForTimeout(600);
		const sk = await page.evaluate((k) => {
			const el = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-sch-node")].find((n) => n.querySelector(".mappa-text")?.textContent === "Бина" || n.querySelector("[contenteditable]"));
			const r = el.getBoundingClientRect();
			const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport").getBoundingClientRect();
			return { editing: !!window.app.workspace.activeLeaf.view.mappa.session.editor.editing, above: r.bottom <= innerHeight - k - 8, onScreen: r.top >= vp.top };
		}, KB);
		eq(sk, { editing: true, above: true, onScreen: true }, "схема: правлю подпись внизу — узел поднялся над клавиатурой");
		await page.evaluate(() => window.keyboard(0));
		await page.keyboard.press("Enter");
		await page.waitForTimeout(100);
	}
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── 32. 0.9: правка с другого устройства сливается, а не затирается; карта новой Mappa не трогается ──
{
	console.log("32. 0.9: слияние с правкой с другого устройства, «История слияний», карта формата новее (ipad, тёмная)");
	const SYNC_MAP = "03 Resources/Карты/Путь воина.md";
	const SYNC_VAULT = {
		[SYNC_MAP]: "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Сила\n\t\t- Бокс\n\t- Дух\n\t\t- Молитва\n\t- Разум\n",
		"03 Resources/Карты/Новая.md": "%% карта · v2 %%\n- Новая\n\t- Ветка из будущего\n",
	};
	const d = devices.ipad;
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-dark ${d.body}`]);
	await page.evaluate((v) => window.boot(v), SYNC_VAULT);
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), SYNC_MAP);
	await page.waitForFunction(() => !!window.app.workspace.activeLeaf?.containerEl.querySelector(".mappa-editor .mappa-node"), null, { timeout: 3000 });
	await page.waitForTimeout(250);
	const ed = (fn) => page.evaluate(fn);
	// приехала правка с другого устройства: заметка поменялась, Obsidian отдал её вкладке
	const remote = (from, to) =>
		page.evaluate(
			async ([p, a, b]) => {
				const f = window.app.vault.getAbstractFileByPath(p);
				await window.app.vault.modify(f, window.fileText(p).replace(a, b));
				window.app.workspace.getLeavesOfType("mappa-map")[0].view.setViewData(window.fileText(p), false);
			},
			[SYNC_MAP, from, to],
		);
	const file = () => page.evaluate((p) => window.fileText(p), SYNC_MAP);
	const editing = () => ed(() => !!window.app.workspace.activeLeaf.view.mappa.session.editor.editing);

	// печатаю в «Бокс» — в это время приезжает правка в «Дух»: печать не перебивается
	await tapNode(page, "Бокс");
	await page.waitForTimeout(400);
	await tapNode(page, "Бокс");
	await page.waitForTimeout(100);
	await page.keyboard.type(" по вторникам");
	await remote("\t\t- Молитва\n", "\t\t- Молитва утром\n\t\t- Пост\n");
	await page.waitForTimeout(900);
	check(await editing(), "правка с другого устройства не перебила печать: всё ещё пишу в «Бокс»");
	// дописал — запись сливается с приехавшим, карта показывает приехавшее, «Бокс» на том же месте
	const box0 = await nodeBox(page, "Бокс по вторникам");
	await tapButton(page, "Готово");
	await page.waitForTimeout(1200);
	let t = await file();
	check(
		t.includes("\t\t- Бокс по вторникам\n") && t.includes("\t\t- Молитва утром\n") && t.includes("\t\t- Пост\n"),
		`в заметке — и моя правка, и приехавшая (${JSON.stringify(t)})`,
	);
	check(!!(await nodeBox(page, "Пост")) && !!(await nodeBox(page, "Молитва утром")), "дописал — на карте и приехавшее с другого устройства");
	const box1 = await nodeBox(page, "Бокс по вторникам");
	check(!!box0 && !!box1 && Math.abs(box0.x - box1.x) < 2 && Math.abs(box0.y - box1.y) < 2, `карта перечиталась, а «Бокс» на том же месте экрана (${JSON.stringify([box0, box1])})`);
	eq(await ed(() => window.app.workspace.activeLeaf.view.mappa.session.editor.selected?.text), "Бокс по вторникам", "выбор после перечитывания — тот же");

	// приехало, пока ничего не правлю, — видно сразу
	await remote("\t- Разум\n", "\t- Разум\n\t\t- Языки\n");
	await page.waitForTimeout(600);
	check(!!(await nodeBox(page, "Языки")), "правка с другого устройства, пока не печатаю, — сразу на карте");

	// одну и ту же мысль поправили по-разному: остаётся моя, другая — в «Истории слияний»
	await tapNode(page, "Сила");
	await page.waitForTimeout(400);
	await tapNode(page, "Сила");
	await page.waitForTimeout(100);
	await page.keyboard.type(" дома");
	await remote("\t\t- Сила\n", "\t\t- Сила в зале\n");
	await page.waitForTimeout(300);
	await tapButton(page, "Готово");
	await page.waitForTimeout(1200);
	t = await file();
	check(t.includes("\t\t- Сила дома\n") && !t.includes("Сила в зале"), `одна и та же мысль по-разному — на карте осталась моя правка (${JSON.stringify(t)})`);
	const hist = await page.evaluate(() => window.fileText("03 Resources/Карты/История слияний.md") ?? "");
	check(
		hist.includes("Сила в зале") && hist.includes("Сила дома") && hist.includes("[[Путь воина]]"),
		`другая правка — в «История слияний» со ссылкой на карту (${JSON.stringify(hist)})`,
	);
	check(await page.evaluate(() => window.notices.some((n) => n.includes("История слияний"))), "сказано, куда ушло спорное");
	check(!!(await nodeBox(page, "Сила дома")) && !!(await nodeBox(page, "Языки")), "на карте — моя правка и всё приехавшее раньше");

	// карта новой Mappa (формат v2): эта не правит — открыта заметкой, сказано, что обновить
	const before = await page.evaluate(() => window.fileText("03 Resources/Карты/Новая.md"));
	await page.evaluate(async () => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath("03 Resources/Карты/Новая.md")));
	await page.waitForTimeout(500);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType()), "markdown", "карта формата v2 открыта заметкой, не правкой");
	check(await page.evaluate(() => window.notices.some((n) => n.includes("формат v2"))), "сказано: карта новой Mappa, обнови");
	eq(await page.evaluate(() => window.fileText("03 Resources/Карты/Новая.md")), before, "заметка с картой v2 не тронута");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nпроверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
