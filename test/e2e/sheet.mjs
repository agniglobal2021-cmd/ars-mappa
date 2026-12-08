// 0.11 «Рукописный лист» на стенде: настоящий плагин, Apple Pencil — события пера Chromium (CDP, с нажатием),
// палец — касания (CDP), iPad и iPhone, светлая и тёмная тема. Запуск: npm run e2e (после board.mjs).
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
const BOARD = `${DIR}/Эскизы.md`;
const MAP = `${DIR}/Путь воина.md`;
const FILES = "06 Other/Archive/Files";
const SHEET = `${FILES}/Эскизы — лист 1.svg`;
const VAULT = {
	[BOARD]: "%% доска %%\n- Эскизы %%@0,0 размер:заголовок%%\n",
	[MAP]: "%% карта %%\n- Путь воина\n\t- Тело\n\t- Дух\n",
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
	await page.evaluate((v) => window.boot(v), VAULT);
	return { page, ctx, errors, cdp: await ctx.newCDPSession(page) };
}

const text = (page, p) => page.evaluate((p) => window.fileText(p), p);
const settle = (page, ms = 500) => page.waitForTimeout(ms);
const center = (r) => (r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null);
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
const touch = (cdp, type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
/** палец: провести по точкам */
async function finger(page, cdp, pts, steps = 6) {
	await touch(cdp, "touchStart", [pts[0]]);
	for (let i = 1; i < pts.length; i++)
		for (let k = 1; k <= steps; k++) {
			const a = pts[i - 1];
			const b = pts[i];
			await touch(cdp, "touchMove", [{ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }]);
			await page.waitForTimeout(12);
		}
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(150);
}
/** Apple Pencil: перо с нажатием (force → pressure) */
async function pen(page, cdp, pts, force = (i, n) => 0.25 + 0.6 * Math.sin((Math.PI * i) / Math.max(1, n - 1))) {
	const n = pts.length;
	await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pts[0].x, y: pts[0].y, button: "left", buttons: 1, clickCount: 1, pointerType: "pen", force: force(0, n) });
	for (let i = 1; i < n; i++) {
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pts[i].x, y: pts[i].y, button: "left", buttons: 1, pointerType: "pen", force: force(i, n) });
		await page.waitForTimeout(6);
	}
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pts[n - 1].x, y: pts[n - 1].y, button: "left", buttons: 0, clickCount: 1, pointerType: "pen", force: 0 });
	await page.waitForTimeout(120);
}
/** лист на экране: где он (рамка вида), масштаб, штрихи */
const sheetState = (page) =>
	page.evaluate(() => {
		const ed = document.querySelector(".mappa-sk-modal .mappa-sk-ed");
		if (!ed) return null;
		const v = ed.querySelector(".mappa-sk-view").getBoundingClientRect();
		const pg = ed.querySelector(".mappa-sk-page");
		const m = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(pg.style.transform);
		return {
			view: { x: v.left, y: v.top, w: v.width, h: v.height },
			tx: m ? +m[1] : 0,
			ty: m ? +m[2] : 0,
			s: m ? +m[3] : 1,
			w: parseFloat(pg.style.width),
			h: parseFloat(pg.style.height),
			strokes: [...ed.querySelectorAll(".mappa-sk-svg > g > .mappa-stroke")].map((p) => ({ id: p.dataset.id, cls: p.getAttribute("class"), gone: p.classList.contains("is-gone") })),
			tool: ed.dataset.tool,
			hint: ed.querySelector(".mappa-sk-hint").textContent,
			finger: ed.querySelector('[data-role="finger"]').getAttribute("aria-pressed") === "true",
			selection: ed.classList.contains("has-selection"),
			name: ed.querySelector(".mappa-sk-name").textContent,
		};
	});
/** точка листа → экран */
const onScreen = (st, x, y) => ({ x: st.view.x + st.tx + x * st.s, y: st.view.y + st.ty + y * st.s });
const wavePts = (st, x0, y0, w, amp = 40, n = 32) => Array.from({ length: n + 1 }, (_, i) => onScreen(st, x0 + (w * i) / n, y0 + Math.sin((i / n) * Math.PI * 3) * amp));
/** что в файле листа: штрихи по id */
const fileStrokes = async (page, p = SHEET) => {
	const t = await text(page, p);
	if (!t) return null;
	return [...t.matchAll(/<path id="([^"]+)" class="([^"]+)" data-size="([\d.]+)" stroke-width="[\d.]+" d="M([-\d.]+) ([-\d.]+)[^"]*"(?: data-p="([^"]*)")?\/>/g)].map((m) => ({ id: m[1], cls: m[2], size: +m[3], x0: +m[4], y0: +m[5], p: m[6] ?? null }));
};
const tool = async (page, label) => tapButton(page, label, ".mappa-sk-modal");

const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const run = (id) => !only.length || only.includes(id);
const combo = process.env.COMBO ?? "";
const themeName = (t) => (t === "light" ? "светлая" : "тёмная");

// ── K1. Доска → «Рукописный лист»: рисует Pencil (с нажатием), маркер и цвет, ластик, лассо, «Отменить» ──
for (const [device, theme] of run("K1") ? [["ipad", "light"], ["iphone", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`K1. лист на доске: перо, маркер, ластик, лассо, «Отменить» (${device}, ${themeName(theme)})`);
	const { page, ctx, errors, cdp } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), BOARD);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor.is-board", { timeout: 3000 });
	await settle(page, 300);
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	const items = await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-add-item")].map((b) => b.firstChild.textContent));
	check(items.includes("Рукописный лист"), `в «＋ Добавить» — «Рукописный лист» (${JSON.stringify(items)})`);
	await tap(page, await page.evaluate(() => {
		const r = [...document.querySelectorAll(".mappa-map-view .mappa-add-item")].find((b) => b.firstChild.textContent === "Рукописный лист").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "Рукописный лист");
	await page.waitForSelector(".mappa-sk-modal .mappa-sk-ed", { timeout: 3000 }).catch(() => {});
	await settle(page, 300);
	let st = await sheetState(page);
	check(!!st, "новый лист сразу во весь экран");
	eq([st?.name, st?.w, st?.h, st?.strokes.length], ["Эскизы — лист 1", 1200, 800, 0], "лист «Эскизы — лист 1», 1200×800, пустой");
	check(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" data-mappa="лист" data-v="1" width="1200" height="800" viewBox="0 0 1200 800">/.test((await text(page, SHEET)) ?? ""), "файл — SVG в папке вложений, с меткой листа");
	check((await text(page, BOARD)).includes("- ![[Эскизы — лист 1.svg]] %%@"), "на доске — вставка листа со своим местом");
	// Pencil ещё не встречался: рисует палец
	eq([st.tool, st.finger], ["pen", true], "перо; пока Pencil не встречался — рисует и палец");

	// перо Pencil с нажатием
	await pen(page, cdp, wavePts(st, 150, 250, 500));
	st = await sheetState(page);
	eq([st.strokes.length, st.finger], [1, false], "Pencil провёл — штрих; теперь палец двигает лист");
	check(st.hint.includes("Рисует Pencil; палец двигает лист"), `подсказка: рисует Pencil (${st.hint})`);
	await settle(page, 900);
	let fs1 = await fileStrokes(page);
	eq([fs1?.length, fs1?.[0]?.cls, fs1?.[0]?.size], [1, "pen ink", 3.6], "в файле — штрих пера, чернилами, средней толщины");
	const ps = (fs1?.[0]?.p ?? "").split(" ").map(Number);
	check(ps.length > 4 && Math.max(...ps) - Math.min(...ps) >= 25, `сила нажатия записана и меняется вдоль штриха (${fs1?.[0]?.p})`);
	check(Math.abs(fs1[0].x0 - 150) < 3 && Math.abs(fs1[0].y0 - 250) < 3, `штрих там, где провели (${fs1[0].x0}, ${fs1[0].y0})`);
	if (device === "ipad" && theme === "light") check(await page.evaluate(() => window.plugin.settings.sheetPrefs.pencil === true), "запомнилось: Pencil есть");

	// маркер охрой, толсто
	await tool(page, "Маркер");
	await tapButton(page, "охра", ".mappa-sk-modal");
	await tapButton(page, "толсто", ".mappa-sk-modal");
	await pen(page, cdp, [onScreen(st, 150, 500), onScreen(st, 400, 500), onScreen(st, 650, 520)]);
	await settle(page, 900);
	fs1 = await fileStrokes(page);
	eq([fs1.length, fs1[1]?.cls, fs1[1]?.size, fs1[1]?.p], [2, "marker ochre", 32, null], "маркер охрой, толсто: без нажатия, шире");
	const markerOpacity = await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-sk-modal .mappa-stroke.is-marker")).opacity);
	eq(markerOpacity, "0.38", "маркер полупрозрачный");

	// ластик: провести по маркеру — он уходит целиком
	await tool(page, "Ластик");
	st = await sheetState(page);
	await pen(page, cdp, [onScreen(st, 400, 470), onScreen(st, 400, 530)], () => 0.5);
	await settle(page, 900);
	if (process.env.DEBUG) console.log("DEBUG eraser", JSON.stringify(await sheetState(page)), JSON.stringify(await fileStrokes(page)));
	fs1 = await fileStrokes(page);
	eq(fs1.map((s) => s.cls), ["pen ink"], "ластик стёр маркер целиком, перо осталось");
	// «Отменить» — маркер вернулся; «Вернуть» — снова стёрт
	await tapButton(page, "Отменить", ".mappa-sk-modal");
	await settle(page, 900);
	eq((await fileStrokes(page)).map((s) => s.cls), ["pen ink", "marker ochre"], "«Отменить» — маркер снова на листе");
	await tapButton(page, "Вернуть", ".mappa-sk-modal");
	await settle(page, 900);
	eq((await fileStrokes(page)).map((s) => s.cls), ["pen ink"], "«Вернуть» — снова стёрт");

	// лассо: обвести волну, сдвинуть, перекрасить киноварью
	await tool(page, "Лассо");
	st = await sheetState(page);
	const loop = [onScreen(st, 120, 180), onScreen(st, 690, 180), onScreen(st, 690, 320), onScreen(st, 120, 320), onScreen(st, 120, 185)];
	await pen(page, cdp, loop, () => 0.5);
	st = await sheetState(page);
	check(st.selection, "лассо обвело волну");
	const before = (await fileStrokes(page))[0];
	const grab = onScreen(st, 400, 250);
	await pen(page, cdp, [grab, { x: grab.x + 40, y: grab.y + 24 }, { x: grab.x + 80, y: grab.y + 48 }], () => 0.5);
	await settle(page, 900);
	const after = (await fileStrokes(page))[0];
	check(after.id === before.id && Math.abs(after.x0 - before.x0 - 80 / st.s) < 2 && Math.abs(after.y0 - before.y0 - 48 / st.s) < 2, `обведённое сдвинулось на столько, сколько тянули (${before.x0},${before.y0} → ${after.x0},${after.y0})`);
	await tapButton(page, "Перекрасить: киноварь", ".mappa-sk-modal");
	await settle(page, 900);
	eq((await fileStrokes(page))[0].cls, "pen red", "обведённое перекрашено киноварью");
	await page.screenshot({ path: path.join(out, `k1-lasso-${tag}.png`) });
	await tapButton(page, "Снять обводку", ".mappa-sk-modal");

	// палец двигает лист; два пальца — крупнее
	st = await sheetState(page);
	const c = { x: st.view.x + st.view.w / 2, y: st.view.y + st.view.h / 2 };
	await finger(page, cdp, [c, { x: c.x - 60, y: c.y - 40 }]);
	let st2 = await sheetState(page);
	check(Math.abs(st2.tx - st.tx + 60) < 3 && Math.abs(st2.ty - st.ty + 40) < 3 && st2.strokes.length === st.strokes.length, "палец двигает лист, не рисует");
	await touch(cdp, "touchStart", [{ x: c.x - 50, y: c.y }, { x: c.x + 50, y: c.y }]);
	for (let k = 1; k <= 8; k++) {
		await touch(cdp, "touchMove", [{ x: c.x - 50 - k * 8, y: c.y }, { x: c.x + 50 + k * 8, y: c.y }]);
		await page.waitForTimeout(16);
	}
	await touch(cdp, "touchEnd", []);
	await settle(page, 150);
	const st3 = await sheetState(page);
	check(st3.s > st2.s * 1.4, `два пальца — крупнее (×${st2.s.toFixed(2)} → ×${st3.s.toFixed(2)})`);
	// «Пальцем» — теперь палец рисует
	await tool(page, "Перо");
	await tapButton(page, "Пальцем", ".mappa-sk-modal");
	const st4 = await sheetState(page);
	check(st4.finger, "«Пальцем» включён");
	await finger(page, cdp, [{ x: c.x - 40, y: c.y + 20 }, { x: c.x + 10, y: c.y + 40 }, { x: c.x + 50, y: c.y + 10 }]);
	await settle(page, 900);
	eq((await fileStrokes(page)).length, 2, "палец нарисовал штрих");
	await tapButton(page, "Пальцем", ".mappa-sk-modal");

	// «Готово» — на доске окно листа с рисунком
	await tapButton(page, "Готово — назад, лист сохранён");
	await settle(page, 700);
	const win = await page.evaluate(() => {
		const n = document.querySelector(".mappa-map-view .mappa-sch-node.is-sheet");
		if (!n) return null;
		const b = n.querySelector(".mappa-win-body").getBoundingClientRect();
		return { strokes: n.querySelectorAll(".mappa-sk-art .mappa-stroke").length, w: b.width, h: b.height, title: n.querySelector(".mappa-win-title").textContent, selected: n.classList.contains("is-selected"), modal: !!document.querySelector(".mappa-sk-modal") };
	});
	eq([win?.modal, win?.strokes, win?.title, win?.selected], [false, 2, "Эскизы — лист 1", true], "«Готово» — на доске окно листа с рисунком, выбрано");
	check(win && Math.abs(win.h / win.w - 800 / 1200) < 0.03, `окно — в пропорции листа (${win?.w.toFixed(0)}×${win?.h.toFixed(0)})`);
	await page.screenshot({ path: path.join(out, `k1-board-${tag}.png`) });
	// уголок окна с листом — шире, высота по пропорции листа
	const corner = await page.evaluate(() => {
		const h = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-resize.is-shown");
		const r = h?.getBoundingClientRect();
		return r ? { x: r.left + 14, y: r.top + 14 } : null;
	});
	check(!!corner, "у выбранного окна с листом — уголок");
	if (corner) {
		await finger(page, cdp, [corner, { x: corner.x + 50, y: corner.y + 5 }]);
		await settle(page, 700);
		const line = (await text(page, BOARD)).split("\n").find((l) => l.includes("лист 1.svg"));
		check(/%%@-?\d+,-?\d+ ширина:\d+%%$/.test(line), `уголок задал только ширину — высота по пропорции листа (${line})`);
		const w2 = await page.evaluate(() => {
			const b = document.querySelector(".mappa-map-view .mappa-sch-node.is-sheet .mappa-win-body").getBoundingClientRect();
			return { w: b.width, h: b.height };
		});
		check(w2.w > win.w + 30 && Math.abs(w2.h / w2.w - 800 / 1200) < 0.03, `окно шире, в той же пропорции (${w2.w.toFixed(0)}×${w2.h.toFixed(0)})`);
	}
	// «↗» в шапке окна — тоже лист во весь экран (окно выросло — сначала вся доска на экране)
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa.session.editor.fit(false));
	await settle(page, 200);
	await tap(page, await page.evaluate(() => {
		const r = document.querySelector(".mappa-map-view .mappa-sch-node.is-sheet .mappa-win-open").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "↗");
	await page.waitForSelector(".mappa-sk-modal .mappa-sk-ed", { timeout: 3000 }).catch(() => {});
	check(!!(await sheetState(page)), "«↗» в шапке — лист во весь экран");
	await tapButton(page, "Готово — назад, лист сохранён");
	await settle(page, 500);
	// ещё касание выбранного окна — лист снова во весь экран, всё на месте
	await tap(page, await page.evaluate(() => {
		const r = document.querySelector(".mappa-map-view .mappa-sch-node.is-sheet .mappa-win-body").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "окно листа");
	await page.waitForSelector(".mappa-sk-modal .mappa-sk-ed", { timeout: 3000 }).catch(() => {});
	await settle(page, 300);
	st = await sheetState(page);
	eq(st?.strokes.length, 2, "ещё касание — лист во весь экран, оба штриха на месте");
	await tapButton(page, "Готово — назад, лист сохранён");
	await settle(page, 400);
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── K2. Лист растёт у края; правка с другого устройства сливается; лист на карте; «Картинкой» ──
for (const [device, theme] of run("K2") ? [["ipad", "dark"], ["iphone", "light"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`K2. лист растёт, слияние, лист под карточкой древа, «Картинкой» (${device}, ${themeName(theme)})`);
	const { page, ctx, errors, cdp } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), MAP);
	await page.waitForSelector(".mappa-map-view .mappa-editor", { timeout: 3000 });
	await settle(page, 400);
	// «Прикрепить → Рукописный лист» у карточки «Тело»
	const body = await page.evaluate(() => {
		const n = [...document.querySelectorAll(".mappa-map-view .mappa-node")].find((x) => x.textContent === "Тело");
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await tap(page, body, "Тело");
	// «⋯» у карточки: «Прикрепить»
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa.session.editor.openSheet("menu"));
	await settle(page, 300);
	const attach = await button(page, "Рукописный лист", ".mappa-map-view");
	check(!!attach, "в «Прикрепить» у карточки — «Рукописный лист»");
	await tap(page, attach, "Рукописный лист");
	await page.waitForSelector(".mappa-sk-modal .mappa-sk-ed", { timeout: 3000 }).catch(() => {});
	await settle(page, 300);
	const SH = `${FILES}/Путь воина — лист 1.svg`;
	check((await text(page, MAP)).includes("\t- Тело\n\t\t- ![[Путь воина — лист 1.svg]]\n"), "лист — веткой под «Тело»");
	let st = await sheetState(page);
	check(!!st, "и сразу во весь экран");
	// рисует палец: Pencil на этом устройстве не встречался
	await finger(page, cdp, wavePts(st, 100, 200, 400, 30, 12));
	await settle(page, 900);
	eq((await fileStrokes(page, SH))?.length, 1, "палец нарисовал штрих (Pencil не встречался)");
	// у правого края — лист шире
	await finger(page, cdp, [onScreen(st, 1000, 400), onScreen(st, 1190, 420)]);
	await settle(page, 900);
	st = await sheetState(page);
	check(st.w === 1800 && /width="1800" height="800"/.test(await text(page, SH)), `рисунок у правого края — лист стал шире (${st.w}×${st.h})`);

	// с другого устройства пришёл штрих, а здесь в это время нарисовали свой — оба
	await page.evaluate(async (p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		const t = window.fileText(p);
		await window.app.vault.modify(f, t.replace("</svg>", '<path id="remote" class="pen blue" data-size="3.6" stroke-width="3.7" d="M200 600L400 650" data-p="50 60"/>\n</svg>'));
	}, SH);
	await settle(page, 500);
	st = await sheetState(page);
	check(st.strokes.some((s) => s.id === "remote"), "штрих с другого устройства виден на открытом листе");
	await finger(page, cdp, [onScreen(st, 600, 150), onScreen(st, 700, 160), onScreen(st, 760, 120)]);
	await settle(page, 1000);
	const all = await fileStrokes(page, SH);
	eq([all.length, all.some((s) => s.id === "remote")], [4, true], "в файле — и свой, и пришедший штрих");
	await tapButton(page, "Готово — назад, лист сохранён");
	await settle(page, 700);
	const win = await page.evaluate(() => {
		const n = document.querySelector(".mappa-map-view .mappa-node.is-sheet");
		return n ? { strokes: n.querySelectorAll(".mappa-sk-art .mappa-stroke").length, w: n.offsetWidth, h: n.offsetHeight } : null;
	});
	check(win && win.strokes === 4 && Math.abs((win.h - 30) / win.w - 800 / 1800) < 0.03, `под «Тело» — окно листа шире прежнего, с рисунком (${JSON.stringify(win)})`);
	await page.screenshot({ path: path.join(out, `k2-map-${tag}.png`) });
	// без плагина: линии постоянной толщины, цвета пигментов и для тёмной темы системы
	const raw = await text(page, SH);
	check(/<style>path\{fill:none;stroke-linecap:round;stroke-linejoin:round\}/.test(raw) && raw.includes("@media (prefers-color-scheme:dark){.ink{stroke:#e8dcc4}"), "файл читается без плагина: стиль линий и тёмная тема");
	if (device === "ipad") {
		// «Картинкой» — карта с листом в PNG (1.0: через «Выгрузить»)
		await tapButton(page, "Выгрузить: картинка, PDF, Markdown, OPML, XMind");
		await tapButton(page, "Картинкой — PNG");
		await page.waitForFunction(() => window.filePaths().some((p) => p.endsWith("(карта).png") || p.endsWith("Путь воина.png")), null, { timeout: 20000 }).catch(() => {});
		const png = await page.evaluate(() => window.filePaths().find((p) => p.endsWith(".png")));
		check(!!png, `«Картинкой» с листом на карте — PNG (${png})`);
	}
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nлист: проверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
