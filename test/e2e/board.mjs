// 0.10 «Доска» на стенде «как в Obsidian»: настоящий плагин, касания пальцем (CDP), iPad и iPhone,
// светлая и тёмная тема Ars Memoria. Запуск: npm run e2e (после schema.mjs). Снимки — в test/e2e/out/.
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
const NAME = "Как я учусь";
const BOARD = `${DIR}/${NAME}.md`;
const TREE = `${DIR}/Путь воина.md`;
const ORDERS = "Текущие заказы.md";
const VAULT = {
	[TREE]: "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Бокс ^boks01\n\t\t- Силовые\n\t- Дух\n\t\t- Молитва\n",
	[ORDERS]: "# Текущие заказы\n\n- [ ] Puffco — эскиз\n- [x] Волчок — принт\n- Мозаика для Москвы\n",
	"Идеи по мерчу.md": "# Идеи по мерчу\n\nНашивки, кепки.\n",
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
	await page.evaluate(() => (window.liveEmbeds = true));
	await page.evaluate((v) => window.boot(v), VAULT);
	await page.evaluate(() => {
		window.__ed = () => window.app.workspace.activeLeaf?.view?.mappa?.session?.editor ?? null;
	});
	return { page, ctx, errors, cdp: await ctx.newCDPSession(page) };
}

const text = (page, p = BOARD) => page.evaluate((p) => window.fileText(p), p);
const settle = (page, ms = 500) => page.waitForTimeout(ms);
const center = (r) => (r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null);

async function tap(page, p, what = "") {
	if (!p) throw new Error(`нечего коснуться: ${what}`);
	await page.touchscreen.tap(p.x, p.y);
	await page.waitForTimeout(140);
}
/** видимая кнопка по надписи или aria-label */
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
async function stroke(page, cdp, pts, { steps = 8 } = {}) {
	await touch(cdp, "touchStart", [pts[0]]);
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1];
		const b = pts[i];
		for (let k = 1; k <= steps; k++) {
			await touch(cdp, "touchMove", [{ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }]);
			await page.waitForTimeout(16);
		}
	}
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(200);
}

/** элементы доски в активной вкладке: что, где, какие */
const items = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		return [...c.querySelectorAll(".mappa-sch-viewport > .mappa-stage > .mappa-sch-node")].map((n) => {
			const r = n.getBoundingClientRect();
			return {
				src: n.querySelector(":scope > .mappa-text")?.textContent ?? null,
				kind: n.classList.contains("is-window") ? (n.classList.contains("is-mapwin") ? "map" : "window") : n.classList.contains("is-picture") ? "picture" : "text",
				x: r.left,
				y: r.top,
				w: r.width,
				h: r.height,
				selected: n.classList.contains("is-selected"),
				live: n.classList.contains("is-live"),
				editor: !!n.querySelector(".mappa-win-body .cm-editor"),
				cards: [...n.querySelectorAll(".mappa-figure.is-bare .mappa-node .mappa-text")].map((t) => t.textContent),
				door: n.dataset.door ?? null,
				badge: !!n.querySelector(":scope > .mappa-door"),
				body: n.querySelector(".mappa-win-body")?.textContent ?? null,
			};
		});
	});
const item = async (page, src) => (await items(page)).find((i) => i.src === src) ?? null;
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const ed = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const root = c.querySelector(".mappa-sch-editor");
		return {
			board: !!root?.classList.contains("is-board"),
			map: !!c.querySelector(".mappa-editor:not(.mappa-sch-editor)"),
			title: c.querySelector(".mappa-title")?.textContent ?? null,
			mode: root?.dataset.mode ?? null,
			modes: [...(root?.querySelectorAll(".mappa-sch-mode") ?? [])].map((b) => b.dataset.mode),
			actions: [...(root?.querySelectorAll(".mappa-sch-act") ?? [])].filter((b) => b.style.display !== "none").map((b) => b.textContent),
			hint: root?.querySelector(".mappa-hint")?.textContent ?? null,
			sheet: !!root?.querySelector(".mappa-sch-sheet"),
			trail: [...c.querySelectorAll(".mappa-trail button")].map((b) => b.textContent),
			corner: !!root?.querySelector(".mappa-resize.is-shown"),
			mini: !!root?.querySelector(".mappa-mini.is-shown"),
		};
	});
const addItems = (page) => page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-add-sheet .mappa-add-item")].map((b) => b.firstChild.textContent));
const tapAdd = async (page, label) =>
	tap(
		page,
		await page.evaluate((l) => {
			const b = [...document.querySelectorAll(".mappa-map-view .mappa-add-sheet .mappa-add-item")].find((x) => x.firstChild.textContent === l);
			const r = b?.getBoundingClientRect();
			return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
		}, label),
		label,
	);
const pick = async (page, query) => {
	await page.waitForSelector(".mappa-picker .suggestion-item", { timeout: 3000 });
	await page.fill(".mappa-picker .prompt-input", query);
	await page.waitForTimeout(80);
	const first = await page.evaluate(() => document.querySelector(".mappa-picker .suggestion-item")?.textContent ?? null);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForTimeout(600);
	return first;
};
/** уголок выбранного: куда поставить палец (чуть за углом) */
const corner = (page) =>
	page.evaluate(() => {
		const h = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-resize.is-shown");
		if (!h) return null;
		const r = h.getBoundingClientRect();
		return { x: r.left + 14, y: r.top + 14 };
	});
const camera = (page) => page.evaluate(() => window.__ed()?.viewCamera?.() ?? null);
const fit = (page) => page.evaluate(() => window.__ed()?.fit(false));
/** пустое место доски: ни элемента, ни кнопок поверх */
const emptySpot = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		const v = c.querySelector(".mappa-sch-viewport").getBoundingClientRect();
		for (let y = v.top + 80; y < v.bottom - 110; y += 21)
			for (let x = v.left + 30; x < v.right - 30; x += 27) {
				const e = document.elementFromPoint(x, y);
				if (!e || !e.closest(".mappa-sch-viewport") || e.closest(".mappa-sch-node, button, .mappa-resize, .mappa-mini, .mappa-hint, .mappa-threads-btn")) continue;
				if (window.__ed().hitAt(x, y, e, true).kind === "none") return { x, y };
			}
		return null;
	});

/** «Новая доска» с левой панели: имя → «Создать»; ждёт вкладку с доской */
async function createBoard(page, name) {
	await page.evaluate(() => window.ribbon("Новая доска"));
	await page.waitForSelector(".mappa-namer .mappa-collect-name");
	await page.fill(".mappa-namer .mappa-collect-name", name);
	await tap(page, await page.evaluate(() => {
		const r = [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Создать")?.getBoundingClientRect();
		return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
	}), "Создать");
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor.is-board .mappa-sch-node", { timeout: 4000 }).catch(() => {});
	await page.waitForTimeout(400);
}

const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const run = (id) => !only.length || only.includes(id);
const combo = process.env.COMBO ?? "";
const themeName = (t) => (t === "light" ? "светлая" : "тёмная");

// ── B1. Новая доска; «＋ Добавить»: древо окном (живое), влёт и «Выше» к тому же месту, уголок, мини-карта ──
for (const [device, theme] of run("B1") ? [["ipad", "light"], ["iphone", "dark"], ["ipad", "dark"], ["iphone", "light"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`B1. доска: создать, древо окном, влёт и «Выше», уголок, мини-карта (${device}, ${themeName(theme)})`);
	const { page, ctx, errors, cdp } = await open(device, theme);
	const tag = `${device}-${theme}`;
	const full = device === "ipad" && theme === "light";
	if (full) eq((await page.evaluate(() => window.ownFields())).Namer, ["mappa"], "у окна «Новая доска» нет своих полей с именами, как у Obsidian");

	await createBoard(page, NAME);
	eq(await text(page), "%% доска %%\n- Как я учусь %%@0,0 размер:заголовок%%\n", "новая доска — заметка `%% доска %%`, имя заголовком посередине");
	let e = await ed(page);
	eq([e.board, e.title, e.mode, e.modes], [true, NAME, "select", ["look", "select", "link"]], "открылась доска в «Выборе»; режимы — «Смотреть», «Выбор», «Связь»");
	eq(e.actions, ["＋ Добавить", "Стиль", "Свойства", "Удалить"], "внизу — «＋ Добавить», «Стиль», «Свойства», «Удалить» (текст правят касанием)");
	const fits = await page.evaluate(() => [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-sch-act")].filter((b) => b.style.display !== "none").every((b) => b.scrollWidth <= b.clientWidth + 1));
	check(fits, "надписи внизу помещаются целиком");
	const title = await page.evaluate(() => {
		const n = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-sch-viewport > .mappa-stage > .mappa-sch-node");
		const s = getComputedStyle(n);
		return { size: n.dataset.size ?? null, weight: s.fontWeight, border: s.borderTopColor, bg: s.backgroundColor };
	});
	eq([title.size, title.weight, title.bg], ["title", "700", "rgba(0, 0, 0, 0)"], "имя доски — текстом-заголовком без рамки и заливки");

	// «＋ Добавить» → «Древо или схему…»
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	eq(await addItems(page), ["Текст", "Древо или схему…", "Новое древо…", "Заметку…", "Новую заметку…", "Картинку…", "Рукописный лист", "Источник…"], "«＋ Добавить»: текст, древо или схема, новое древо, заметка, новая заметка, картинка, рукописный лист, источник");
	if (full) await page.screenshot({ path: path.join(out, `b1-add-${tag}.png`) });
	await tapAdd(page, "Древо или схему…");
	eq(await pick(page, "путь"), "Путь воина · карта, 6", "поиск древ: имя и сколько мыслей; самой доски в списке нет");
	await settle(page, 400);
	let war = await item(page, "![[Путь воина]]");
	check(!!war, "древо встало на доску");
	eq([war?.kind, war?.door, war?.badge, war?.selected], ["map", "Путь воина", true, true], "окном с картой, с колодой-дверью, выбрано");
	eq(war?.cards, ["Путь воина", "Тело", "Бокс", "Силовые", "Дух", "Молитва"], "в окне — живая карта целиком");
	const head = (await items(page)).find((i) => i.kind === "text");
	check(war && head && !overlap(war, head), "окно не легло на заголовок — рядом, на свободном месте");
	let t = await text(page);
	check(/\n- !\[\[Путь воина\]\] %%@-?\d+,-?\d+%%\n/.test(t), `в заметке — строка вставки со своим местом (${JSON.stringify(t)})`);
	check((await ed(page)).corner, "у выбранного окна — уголок");
	if (full) await page.screenshot({ path: path.join(out, `b1-tree-${tag}.png`) });

	// древо поменяли снаружи — окно на доске догоняет само
	await page.evaluate(async (p) => {
		const f = window.app.vault.getAbstractFileByPath(p);
		await window.app.vault.modify(f, window.fileText(p).replace("\t\t- Молитва\n", "\t\t- Молитва\n\t\t- Пост\n"));
	}, TREE);
	await settle(page, 900);
	war = await item(page, "![[Путь воина]]");
	check(war?.cards.includes("Пост"), `правка древа видна в окне на доске (${JSON.stringify(war?.cards)})`);

	// уголок: тянуть — размер; левый верхний угол стоит
	await fit(page);
	await settle(page, 150);
	war = await item(page, "![[Путь воина]]");
	if (!war.selected) await tap(page, center(war), "окно древа");
	const scale0 = (await camera(page)).s;
	const c0 = await corner(page);
	check(!!c0, "уголок на экране");
	await stroke(page, cdp, [c0, { x: c0.x + 60, y: c0.y + 40 }]);
	await settle(page, 700);
	const war2 = await item(page, "![[Путь воина]]");
	check(Math.abs(war2.x - war.x) < 2 && Math.abs(war2.y - war.y) < 2, `левый верхний угол окна стоит (${war.x.toFixed(1)},${war.y.toFixed(1)} → ${war2.x.toFixed(1)},${war2.y.toFixed(1)})`);
	check(war2.w > war.w + 40 && war2.h > war.h + 25, `окно выросло (${war.w.toFixed(0)}×${war.h.toFixed(0)} → ${war2.w.toFixed(0)}×${war2.h.toFixed(0)})`);
	t = await text(page);
	const mark = /- !\[\[Путь воина\]\] %%@-?\d+,-?\d+ ширина:(\d+) высота:(\d+)%%/.exec(t);
	check(!!mark, `размер — в пометке: ширина и высота (${JSON.stringify(t)})`);
	if (mark) check(Math.abs(Number(mark[1]) - (440 + 60 / scale0)) <= 2 && Math.abs(Number(mark[2]) - (300 + 40 / scale0)) <= 2, `размер в точках доски (${mark[1]}×${mark[2]}, масштаб ×${scale0.toFixed(2)})`);
	const cards2 = await page.evaluate(() => {
		const n = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-sch-viewport > .mappa-stage > .mappa-sch-node.is-mapwin")][0];
		const f = n.querySelector(".mappa-figure.is-bare .mappa-stage").getBoundingClientRect();
		const b = n.querySelector(".mappa-win-body").getBoundingClientRect();
		return { inside: f.left >= b.left - 1 && f.right <= b.right + 1 && f.top >= b.top - 1 && f.bottom <= b.bottom + 1 };
	});
	check(cards2.inside, "карта в окне вписалась в новый размер");
	// двойное касание уголка — обычный размер (окно выросло — сначала вся доска на экране)
	await fit(page);
	await settle(page, 150);
	const big = await item(page, "![[Путь воина]]");
	const c1 = await corner(page);
	await page.touchscreen.tap(c1.x, c1.y);
	await page.waitForTimeout(90);
	await page.touchscreen.tap(c1.x, c1.y);
	await settle(page, 700);
	t = await text(page);
	check(/- !\[\[Путь воина\]\] %%@-?\d+,-?\d+%%\n/.test(t), `двойное касание уголка — размер снова обычный (${JSON.stringify(t)})`);
	const war3 = await item(page, "![[Путь воина]]");
	const k = (await camera(page)).s / scale0;
	check(Math.abs(war3.x - big.x) < 2 && Math.abs(war3.y - big.y) < 2 && Math.abs(war3.w - war.w * k) < 2, "и окно с того же угла, обычного размера");
	await tapButton(page, "Отменить");
	await settle(page, 700);
	check(/ширина:\d+ высота:\d+%%/.test(await text(page)), "«Отменить» вернул размер уголком");
	await tapButton(page, "Отменить");
	await settle(page, 700);
	check(/- !\[\[Путь воина\]\] %%@-?\d+,-?\d+%%\n/.test(await text(page)), "ещё «Отменить» — обычный размер");

	// в «Смотреть» касание только выбирает; ещё касание — влёт в древо; «Выше» — назад, к тому же месту
	const modeR = await page.evaluate(() => {
		const r = window.app.workspace.activeLeaf.containerEl.querySelector('.mappa-sch-mode[data-mode="look"]').getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	});
	await tap(page, modeR, "Смотреть");
	await tap(page, await emptySpot(page), "пустое место");
	war = await item(page, "![[Путь воина]]");
	await tap(page, center(war), "окно древа");
	e = await ed(page);
	eq([(await item(page, "![[Путь воина]]")).selected, e.sheet, e.corner], [true, false, false], "«Смотреть»: касание выбирает окно; ни листа, ни уголка");
	check((e.hint ?? "").startsWith("Ещё касание — открыть: древо — войти"), `подсказка: ещё касание — войти (${e.hint})`);
	check(e.actions.includes("＋ Добавить"), "«＋ Добавить» есть и в «Смотреть»");
	const cam0 = await camera(page);
	await tap(page, center(await item(page, "![[Путь воина]]")), "окно древа ещё раз");
	await settle(page, 900);
	e = await ed(page);
	eq([e.map, e.title, e.trail], [true, "Путь воина", [NAME]], "ещё касание — влёт: древо на весь экран, путь сверху — к доске");
	if (full) await page.screenshot({ path: path.join(out, `b1-inside-${tag}.png`) });
	await tapButton(page, "На древо выше");
	await settle(page, 900);
	e = await ed(page);
	eq([e.board, e.title, e.mode], [true, NAME, "look"], "«Выше» — снова доска, в том же режиме");
	const cam1 = await camera(page);
	check(Math.abs(cam1.s - cam0.s) < 0.01 && Math.abs(cam1.x - cam0.x) < 3 && Math.abs(cam1.y - cam0.y) < 3, `и вид тот же (×${cam0.s.toFixed(2)} ${cam0.x.toFixed(0)},${cam0.y.toFixed(0)} → ×${cam1.s.toFixed(2)} ${cam1.x.toFixed(0)},${cam1.y.toFixed(0)})`);
	eq((await item(page, "![[Путь воина]]"))?.selected, true, "окно древа выбрано");

	// мини-карта: на большой доске; касание — туда
	await fit(page);
	await settle(page, 150);
	check(!(await ed(page)).mini, "доска целиком на экране — мини-карты нет");
	await page.evaluate(() => {
		const e = window.__ed();
		const v = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-sch-viewport");
		e.zoomAt(v.clientWidth / 2, v.clientHeight / 2, 2.6);
	});
	await settle(page, 150);
	check((await ed(page)).mini, "крупно — в углу мини-карта");
	const mini = await page.evaluate(() => {
		const m = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-mini");
		const r = m.getBoundingClientRect();
		const help = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-help-btn")?.getBoundingClientRect();
		return { x: r.left, y: r.top, w: r.width, h: r.height, items: m.querySelectorAll(".mappa-mini-item").length, view: !!m.querySelector(".mappa-mini-view"), clear: !help || r.bottom <= help.top || r.right <= help.left };
	});
	eq([mini.items, mini.view, mini.clear], [2, true, true], "на мини-карте — оба элемента и рамка вида; «?» не закрывает");
	if (full) await page.screenshot({ path: path.join(out, `b1-mini-${tag}.png`) });
	const before = await camera(page);
	await tap(page, { x: mini.x + 4, y: mini.y + 4 }, "угол мини-карты");
	const after = await camera(page);
	check(after.x < before.x - 20 && after.y < before.y - 20 && Math.abs(after.s - before.s) < 0.01, `касание мини-карты — вид туда, масштаб тот же (${before.x.toFixed(0)},${before.y.toFixed(0)} → ${after.x.toFixed(0)},${after.y.toFixed(0)})`);
	eq(await text(page, BOARD) === (await text(page)), true, "мини-карта в заметку не пишет");

	// «?» — жесты доски
	await tapButton(page, "Жесты");
	const help = await page.evaluate(() => [...document.querySelectorAll(".mappa-help-row .mappa-help-what")].map((x) => x.textContent));
	check(help.includes("Уголок выбранного") && help.includes("Мини-карта") && help.includes("«＋ Добавить»"), `«?» на доске — жесты доски (${JSON.stringify(help)})`);
	await tapButton(page, "Понятно");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── B2. Заметка окном — правка прямо в нём; новая заметка; картинка; текст с уголком; «Стиль»; дашборд ──
for (const [device, theme] of run("B2") ? [["ipad", "light"], ["iphone", "dark"]].filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`B2. доска: окно заметки с правкой, новая заметка, картинка, текст, «Стиль», дашборд (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await createBoard(page, NAME);

	// «Заметку…» — окном; ещё касание — правка прямо в окне
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	await tapAdd(page, "Заметку…");
	await pick(page, "заказы");
	let w = await item(page, "![[Текущие заказы]]");
	eq([w?.kind, w?.selected], ["window", true], "заметка встала окном и выбрана");
	check((w?.body ?? "").includes("Puffco"), "в окне — начало заметки");
	check((await ed(page)).hint.includes("Ещё касание — текст или открыть") || (await ed(page)).hint.startsWith("На доске"), `подсказка после добавления (${(await ed(page)).hint})`);
	await tap(page, center(w), "окно заметки ещё раз");
	await settle(page, 400);
	w = await item(page, "![[Текущие заказы]]");
	eq([w.live, w.editor], [true, true], "ещё касание — редактор заметки прямо в окне");
	eq((await ed(page)).hint, "Правка заметки прямо в окне. Касание мимо окна — готово", "подсказка во время правки");
	eq([(await ed(page)).corner, (await ed(page)).mini], [false, false], "пока правят — ни уголка, ни мини-карты");
	await page.keyboard.press("Control+End");
	await page.keyboard.type("- [ ] Нашивки", { delay: 20 });
	await page.waitForTimeout(150);
	check((await item(page, "![[Текущие заказы]]")).body.includes("Нашивки"), "напечатанное видно в окне");
	await page.keyboard.press("Backspace");
	await page.waitForTimeout(100);
	check((await item(page, "![[Текущие заказы]]")) !== null, "Backspace в заметке не удаляет окно с доски");
	await page.keyboard.type("и");
	await tap(page, await emptySpot(page), "мимо окна");
	await settle(page, 500);
	w = await item(page, "![[Текущие заказы]]");
	eq([w.live, w.editor], [false, false], "касание мимо окна — правка закончилась");
	check((await text(page, ORDERS)).endsWith("- Мозаика для Москвы\n- [ ] Нашивки"), `напечатанное записано в заметку (${JSON.stringify((await text(page, ORDERS)).slice(-40))})`);
	check((await text(page)).includes("- ![[Текущие заказы]] %%@"), "на доске — строка вставки с местом");

	// «Новую заметку…» — создаётся рядом с доской, сразу курсор в окне
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	await tapAdd(page, "Новую заметку…");
	await page.waitForSelector(".mappa-add-sheet .mappa-sheet-input");
	await page.fill(".mappa-add-sheet .mappa-sheet-input", "Нашивки к весне");
	await tapButton(page, "Создать и поставить на доску");
	await settle(page, 900);
	eq(await text(page, `${DIR}/Нашивки к весне.md`), "", "новая заметка создана рядом с доской");
	w = await item(page, "![[Нашивки к весне]]");
	eq([w?.kind, w?.live, w?.editor], ["window", true, true], "и сразу окном, курсор в нём");
	await page.keyboard.type("Кепки и нашивки", { delay: 20 });
	await tap(page, await emptySpot(page), "мимо окна");
	await settle(page, 500);
	eq(await text(page, `${DIR}/Нашивки к весне.md`), "Кепки и нашивки", "напечатанное — в новой заметке");
	const all = await items(page);
	const clash = all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlap(a, b)).map((b) => `${a.src} × ${b.src}`));
	eq(clash, [], "новые элементы не легли друг на друга");

	// «Новое древо…» — своя заметка-карта в папке карт, на доске окном
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	await tapAdd(page, "Новое древо…");
	await page.waitForSelector(".mappa-add-sheet .mappa-sheet-input");
	await page.fill(".mappa-add-sheet .mappa-sheet-input", "Работа");
	await tapButton(page, "Создать и поставить на доску");
	await settle(page, 900);
	eq(await text(page, `${DIR}/Работа.md`), "%% карта %%\n- Работа\n", "новое древо — заметка-карта в папке карт");
	const job = await item(page, "![[Работа]]");
	eq([job?.kind, job?.cards, job?.selected], ["map", ["Работа"], true], "и сразу окном с картой на доске");
	check((await ed(page)).hint.includes("Ещё касание — войти"), `подсказка: ещё касание — войти (${(await ed(page)).hint})`);

	// «Картинку…»
	const chooser = page.waitForEvent("filechooser");
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	await tapAdd(page, "Картинку…");
	const fc = await chooser;
	const png = await page.evaluate(() => {
		const c = document.createElement("canvas");
		c.width = 300;
		c.height = 200;
		const x = c.getContext("2d");
		x.fillStyle = "#b5462f";
		x.fillRect(0, 0, 300, 200);
		return c.toDataURL("image/png").split(",")[1];
	});
	await fc.setFiles({ name: "IMG_3001.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
	await settle(page, 1000);
	const pic = await item(page, "![[IMG_3001.png]]");
	eq([pic?.kind, pic?.selected], ["picture", true], "картинка встала на доску и выбрана");
	if (pic) check(Math.abs(pic.h / pic.w - 2 / 3) < 0.05, `картинка — в своих пропорциях (${pic.w.toFixed(0)}×${pic.h.toFixed(0)})`);

	// «Текст» — печать прямо на доске; уголок — ширина текста
	await tapButton(page, "Текст, древо или схему, заметку, картинку, рукописный лист, источник");
	await tapAdd(page, "Текст");
	await page.keyboard.type("Учиться у древних: Аристотель, Плотин, Ямвлих", { delay: 10 });
	await page.keyboard.press("Enter");
	await settle(page, 700);
	let t = await text(page);
	check(/\n- Учиться у древних: Аристотель, Плотин, Ямвлих %%@-?\d+,-?\d+%%/.test(t), `текст — строкой на доске (${JSON.stringify(t)})`);
	const note = await item(page, "Учиться у древних: Аристотель, Плотин, Ямвлих");
	eq([note?.kind, note?.selected], ["text", true], "текст выбран");
	const c0 = await corner(page);
	check(!!c0, "у выбранного текста на доске — уголок");
	const cdp2 = await ctx.newCDPSession(page);
	const s0 = (await camera(page)).s;
	await stroke(page, cdp2, [c0, { x: c0.x + 70, y: c0.y }]);
	await settle(page, 700);
	const note2 = await item(page, "Учиться у древних: Аристотель, Плотин, Ямвлих");
	check(Math.abs(note2.x - note.x) < 2 && Math.abs(note2.y - note.y) < 2, "левый верхний угол текста стоит");
	check(note2.w > note.w + 40, `текст шире (${note.w.toFixed(0)} → ${note2.w.toFixed(0)})`);
	const wm = /Ямвлих %%@-?\d+,-?\d+ ширина:(\d+)%%/.exec(await text(page));
	check(!!wm && Math.abs(Number(wm[1]) - note.w / s0 - 70 / s0) <= 3, `ширина — в пометке (${wm?.[1]})`);

	// «Стиль» текста: цвет листка, размер, жирно
	await tapButton(page, "Цвет; у текста — размер и начертание");
	const labels = await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-sheet .mappa-sheet-label")].map((l) => l.textContent));
	eq(labels, ["Цвет листка", "Размер текста", "Начертание"], "«Стиль» текста на доске: цвет листка, размер, начертание");
	await tap(page, await page.evaluate(() => {
		const r = document.querySelector(".mappa-map-view .mappa-sch-sheet .mappa-sch-swatch")?.getBoundingClientRect();
		return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
	}), "первый цвет");
	await tapButton(page, "крупно", ".mappa-sch-sheet");
	await tapButton(page, "жирно", ".mappa-sch-sheet");
	await settle(page, 700);
	t = await text(page);
	check(/Ямвлих %%@-?\d+,-?\d+ цвет:\S+ размер:крупно жирно ширина:\d+%%/.test(t), `в пометке — цвет, размер, жирно (${JSON.stringify(t.split("\n").find((l) => l.includes("Ямвлих")))})`);
	const look = await page.evaluate(() => {
		const n = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-sch-viewport > .mappa-stage > .mappa-sch-node")].find((x) => x.textContent.includes("Ямвлих"));
		const s = getComputedStyle(n);
		return { tone: n.classList.contains("has-tone"), bg: s.backgroundColor, weight: s.fontWeight, size: n.dataset.size };
	});
	check(look.tone && look.bg !== "rgba(0, 0, 0, 0)" && look.weight === "700" && look.size === "big", `текст с цветом — листок, крупно, жирно (${JSON.stringify(look)})`);
	await tapButton(page, "Закрыть");
	await page.evaluate(() => window.__ed().fit(false));
	await settle(page, 200);
	await page.screenshot({ path: path.join(out, `b2-board-${tag}.png`) });

	// «Свойства» окна заметки на доске — без типов и полей схемы
	await tap(page, center(await item(page, "![[Текущие заказы]]")), "окно заметки");
	await tapButton(page, "Что это и что с ним сделать: открыть, связи, прикреплённое");
	const props = await page.evaluate(() => {
		const s = document.querySelector(".mappa-map-view .mappa-sch-sheet");
		return { labels: [...s.querySelectorAll(".mappa-sheet-label")].map((l) => l.textContent), buttons: [...s.querySelectorAll("button")].map((b) => b.textContent.trim()) };
	});
	check(!props.labels.includes("Тип") && props.buttons.includes("Править в окне") && props.buttons.includes("Открыть отдельно"), `«Свойства» окна: «Править в окне», «Открыть отдельно», без «Тип» (${JSON.stringify(props)})`);
	await tapButton(page, "Закрыть");

	// «Картинкой» — PNG во вложения, «(доска)»; древо в окне — своей картинкой, с линиями
	if (device === "ipad") {
		const img = `06 Other/Archive/Files/${NAME} (доска).png`;
		await tapButton(page, "Выгрузить: картинка, PDF");
		await tapButton(page, "Картинкой — PNG");
		await page.waitForFunction((p) => !!window.fileBytes(p), img, { timeout: 20000 }).catch(() => {});
		await settle(page, 200);
		const png = await page.evaluate((p) => window.fileBytes(p), img);
		check(!!png && png.head.join(",") === "137,80,78,71,13,10,26,10" && png.size > 20000, `«Картинкой» — «${NAME} (доска).png» во вложениях (${JSON.stringify(png)})`);
		await page.evaluate((p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), BOARD);
		await settle(page, 400);
	}

	// дашборд: фильтр «Доски», «＋ Создать → Новая доска»
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-tile", { timeout: 4000 }).catch(() => {});
	await settle(page, 300);
	const chips = await page.evaluate(() => [...document.querySelectorAll(".mappa-board .mappa-chip")].map((c) => c.textContent));
	check(chips.some((c) => c.startsWith("Доски")), `на дашборде фильтр «Доски» (${JSON.stringify(chips)})`);
	await tap(page, await page.evaluate(() => {
		const r = [...document.querySelectorAll(".mappa-board .mappa-chip")].find((c) => c.textContent.startsWith("Доски")).getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "Доски");
	await settle(page, 250);
	const tiles = await page.evaluate(() => [...document.querySelectorAll(".mappa-board-grid .mappa-tile")].filter((t) => t.offsetParent).map((t) => ({ title: t.querySelector(".mappa-tile-title")?.textContent, sub: t.querySelector(".mappa-tile-sub, .mappa-tile-meta")?.textContent ?? null, wins: t.querySelectorAll(".mappa-sch-node").length })));
	eq(tiles.map((x) => x.title), [NAME], "«Доски» — одна доска");
	check(tiles[0]?.wins >= 5, `миниатюра доски — её элементы (${tiles[0]?.wins})`);
	await page.screenshot({ path: path.join(out, `b2-dashboard-${tag}.png`) });
	await tapButton(page, "＋ Создать");
	await settle(page, 100);
	const menu = await page.evaluate(() => [...document.querySelectorAll(".mappa-board-menu-item .mappa-board-menu-label")].map((x) => x.textContent));
	eq(menu.slice(0, 3), ["Новая карта", "Новая доска", "Новая схема"], "«＋ Создать»: новая карта, доска, схема");
	await tapButton(page, "Новая доска");
	await page.waitForSelector(".mappa-namer", { timeout: 2000 }).catch(() => {});
	check(await page.evaluate(() => !!document.querySelector(".mappa-namer")), "«Новая доска» на дашборде открывает окно имени");
	await page.evaluate(() => [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Отмена").click());
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── B3. Первая доска — жесты доски сами, один раз ──
if (run("B3") && (!combo || combo === "ipad-light")) {
	console.log("B3. первая доска: жесты доски сами, один раз (ipad, светлая)");
	const ctx = await browser.newContext({ viewport: devices.ipad.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(() => (document.body.className = "theme-light is-mobile is-tablet"));
	// 0.8 подсказку уже видели, доску — ещё нет
	await page.evaluate((v) => window.boot(v, { helpSeen: "1.0" }), { ...VAULT, [BOARD]: "%% доска %%\n- Как я учусь %%@0,0%%\n- ![[Путь воина]] %%@420,0%%\n" });
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), BOARD);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor.is-board", { timeout: 3000 });
	await page.waitForTimeout(400);
	const help = () =>
		page.evaluate(() => {
			const v = document.querySelector(".mappa-map-view .mappa-help-veil");
			return v ? { news: [...v.querySelectorAll(".mappa-help-news-line")].length, rows: [...v.querySelectorAll(".mappa-help-what")].map((x) => x.textContent) } : null;
		});
	const h = await help();
	check(!!h && h.news === 3 && h.rows.includes("Уголок выбранного"), `первая доска — жесты доски сами, с «Новое» (${JSON.stringify(h)})`);
	await page.screenshot({ path: path.join(out, "b3-help-ipad-light.png") });
	await tapButton(page, "Понятно");
	eq(await help(), null, "«Понятно» — закрыто");
	eq(await page.evaluate(() => window.plugin.settings.boardHelpSeen), true, "запомнилось: жесты доски показаны");
	await page.evaluate(() => window.app.workspace.activeLeaf.detach());
	await page.evaluate(async (p) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p)), BOARD);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor.is-board", { timeout: 3000 });
	await page.waitForTimeout(400);
	eq(await help(), null, "доска открыта снова — жесты сами не показываются");
	// всё с доски не убрать: пустой список под меткой — уже не доска
	const before = await text(page);
	await page.evaluate(() => {
		const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
		e.setMode("select");
		const ids = e.doc.root.children.map((n) => n.id);
		e.select(ids[0], ids);
		e.removeSelected();
	});
	await page.waitForTimeout(700);
	eq(await text(page), before, "убрать всё с доски нельзя — заметка не тронута");
	check((await page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-hint")?.textContent ?? "")).startsWith("Всё с доски не убрать"), "и сказано почему");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nдоска: проверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
