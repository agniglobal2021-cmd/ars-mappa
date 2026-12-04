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

const appUrl = pathToFileURL(path.join(here, "app/page.html")).href;
const tabNode = (page, text) =>
	page.evaluate((t) => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const n = [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")].find((x) => x.querySelector(".mappa-text")?.textContent === t);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, text);
const tapTab = async (page, text) => {
	const b = await tabNode(page, text);
	if (!b) throw new Error(`нет карточки «${text}»`);
	await page.touchscreen.tap(b.x, b.y);
	await page.waitForTimeout(120);
};
const fitTabView = (page) => page.evaluate(() => window.app.workspace.activeLeaf.view.mappa?.session?.editor?.fit(false));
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
	const c = await nodeBox(page, "Ртуть");
	console.log("box", c, await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return [e.className, document.querySelector(".mappa-resize")?.getBoundingClientRect().toJSON(), document.querySelector(".mappa-resize")?.className]; }, [c.x, c.y]));
	await page.evaluate(() => { window.L = []; const e = window.editorApi; for (const k of ["startEdit", "commitEdit", "stopEditing", "tap", "select", "openSheet", "onDown", "onUp", "onMove", "onCancel"]) { const f = e[k].bind(e); e[k] = (...a) => { window.L.push(k + ":" + (a[0]?.text ?? a[0]?.type ?? "") + ":" + (a[0]?.target?.className ?? "") + ":" + JSON.stringify(e.gesture?.kind)); return f(...a); }; } });
	await tapNode(page, "Ртуть");
	console.log(await page.evaluate(() => window.L));
	console.log(await state(page));
	await ctx.close();
}

await browser.close();
console.log(`\nпроверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
