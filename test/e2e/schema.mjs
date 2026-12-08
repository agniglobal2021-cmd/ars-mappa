// 0.7.0 «Схема» на стенде «как в Obsidian»: настоящий плагин, касания пальцем (CDP), iPad и iPhone,
// светлая и тёмная тема Ars Memoria. Запуск: npm run e2e (после run.mjs). Снимки — в test/e2e/out/.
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

const F = "03 Resources/Карты/Древо жизни.md";
const TREE = "03 Resources/Карты/Путь воина.md";
const VAULT = {
	[TREE]: "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Бокс ^boks01\n\t- Дух\n",
	"Дневник.md": "# Дневник\n\nСегодня — Древо\n\n",
	"Тренировка.md": "# Тренировка\n\n- [ ] медитация на Тиферет\n",
};

async function open(device, theme, o = {}) {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: o.reducedMotion ?? "no-preference" });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), o.vault ?? VAULT);
	await page.evaluate(() => {
		window.__ed = () => window.app.workspace.activeLeaf?.view?.mappa?.session?.editor ?? null;
		window.__clip = null;
		navigator.clipboard.writeText = async (t) => {
			window.__clip = t;
		};
	});
	return { page, ctx, errors, cdp: await ctx.newCDPSession(page) };
}

const text = (page, p = F) => page.evaluate((p) => window.fileText(p), p);
const lines = async (page, re, p = F) => (await text(page, p)).split("\n").filter((l) => re.test(l));
const settle = (page, ms = 600) => page.waitForTimeout(ms);

/** узел схемы по подписи: центр на экране */
const node = (page, label) =>
	page.evaluate((t) => {
		const root = document.querySelector(".mappa-modal") ?? window.app.workspace.activeLeaf?.containerEl ?? document;
		const n = [...root.querySelectorAll(".mappa-sch-node")].find((x) => x.querySelector(".mappa-text")?.textContent === t);
		if (!n) return null;
		const r = n.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
	}, label);

/** видимая кнопка по надписи или aria-label */
const button = (page, label, scope = "") =>
	page.evaluate(
		([l, sc]) => {
			const b = [...document.querySelectorAll(`${sc} button`)].find((x) => (x.getAttribute("aria-label") === l || x.textContent.trim() === l) && x.offsetParent && !x.disabled);
			if (!b) return null;
			// в листе кнопка может быть ниже края — долистать, как пальцем
			const sh = b.closest(".mappa-sheet");
			if (sh) {
				const r0 = b.getBoundingClientRect();
				const s0 = sh.getBoundingClientRect();
				if (r0.bottom > s0.bottom - 4 || r0.top < s0.top + 4) sh.scrollTop += r0.top - s0.top - s0.height / 2 + r0.height / 2;
			}
			const r = b.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		},
		[label, scope],
	);

async function tap(page, p, what = "") {
	if (!p) throw new Error(`нечего коснуться: ${what}`);
	await page.touchscreen.tap(p.x, p.y);
	await page.waitForTimeout(120);
}
const tapButton = async (page, label, scope = "") => tap(page, await button(page, label, scope), label);
const tapNode = async (page, label) => tap(page, await node(page, label), label);
const tapMode = async (page, mode) =>
	tap(
		page,
		await page.evaluate((m) => {
			const r = document.querySelector(`.mappa-map-view .mappa-sch-mode[data-mode="${m}"]`)?.getBoundingClientRect();
			return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
		}, mode),
		mode,
	);
const fitAll = async (page) => {
	await tapButton(page, "Вся схема на экране");
	await page.waitForTimeout(80);
};

const touch = (cdp, type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
/** провести пальцем по точкам; up=false — палец остаётся на экране */
async function stroke(page, cdp, pts, { steps = 6, up = true } = {}) {
	await touch(cdp, "touchStart", [pts[0]]);
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1];
		const b = pts[i];
		for (let k = 1; k <= steps; k++) {
			await touch(cdp, "touchMove", [{ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }]);
			await page.waitForTimeout(12);
		}
	}
	if (up) {
		await touch(cdp, "touchEnd", []);
		await page.waitForTimeout(150);
	}
}
async function hold(page, cdp, p, ms = 700) {
	await touch(cdp, "touchStart", [p]);
	await page.waitForTimeout(ms);
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(150);
}

/** пустое место схемы рядом с точкой: не узел, не связь, не подпись, не кнопки поверх */
const emptyNear = (page, x, y) =>
	page.evaluate(
		([x0, y0]) => {
			const ed = window.__ed();
			const vp = document.querySelector(".mappa-map-view .mappa-sch-viewport").getBoundingClientRect();
			const free = (x, y) => {
				if (x < vp.left + 12 || x > vp.right - 12 || y < vp.top + 12 || y > vp.bottom - 12) return false;
				const t = document.elementFromPoint(x, y);
				if (!t || !t.closest(".mappa-sch-viewport")) return false;
				if (t.closest("button, .mappa-sch-lenses, .mappa-sch-legend, .mappa-hint, .mappa-sch-player, .mappa-sch-pick, .mappa-threads-btn")) return false;
				return ed.hitAt(x, y, t, true).kind === "none";
			};
			for (let r = 0; r < 260; r += 5)
				for (let a = 0; a < 360; a += 15) {
					const x = x0 + r * Math.cos((a * Math.PI) / 180);
					const y = y0 + r * Math.sin((a * Math.PI) / 180);
					if (free(x, y)) return { x, y };
				}
			return null;
		},
		[x, y],
	);

const sheet = (page) =>
	page.evaluate(() => {
		const s = document.querySelector(".mappa-map-view .mappa-sch-sheet");
		if (!s) return null;
		return {
			title: s.querySelector(".mappa-sheet-title")?.textContent ?? null,
			labels: [...s.querySelectorAll(".mappa-sheet-label")].map((l) => l.textContent),
			buttons: [...s.querySelectorAll("button")].map((b) => b.textContent.trim()).filter(Boolean),
		};
	});
const chipsAfter = (page, label) =>
	page.evaluate((l) => {
		const lab = [...document.querySelectorAll(".mappa-map-view .mappa-sch-sheet .mappa-sheet-label")].find((x) => x.textContent === l);
		const row = lab?.nextElementSibling;
		return row ? [...row.querySelectorAll("button")].map((b) => b.textContent.trim()) : null;
	}, label);
const view = (page) =>
	page.evaluate(() => {
		const root = (window.app.workspace.activeLeaf?.containerEl ?? document).querySelector(".mappa-map-view .mappa-sch-editor");
		const shown = (e) => !!e && e.style.display !== "none" && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden";
		return {
			mode: root?.dataset.mode ?? null,
			modeOn: root?.querySelector(".mappa-sch-mode.is-on")?.dataset.mode ?? null,
			nodes: [...(root?.querySelectorAll(".mappa-sch-node .mappa-text") ?? [])].map((t) => t.textContent),
			areas: [...(root?.querySelectorAll(".mappa-sch-area-label") ?? [])].filter(shown).map((t) => t.textContent),
			lenses: [...(root?.querySelectorAll(".mappa-sch-lens") ?? [])].map((b) => b.textContent),
			lensOn: root?.querySelector(".mappa-sch-lens.is-on")?.textContent ?? null,
			lens2: root?.querySelector(".mappa-sch-lens.is-second")?.textContent ?? null,
			links: [...(root?.querySelectorAll(".mappa-sch-svg path.mappa-sch-link") ?? [])].filter((p) => getComputedStyle(p).display !== "none" && p.style.display !== "none").length,
			hint: root?.querySelector(".mappa-hint")?.textContent ?? null,
			selected: root?.querySelector(".mappa-sch-node.is-selected .mappa-text")?.textContent ?? null,
		};
	});

/** ONLY=S2 npm run e2e — прогнать только эти разделы (при отладке) */
const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const run = (id) => !only.length || only.includes(id);
/** COMBO=iphone-dark — только это устройство и тема (при отладке) */
const combo = process.env.COMBO ?? "";

const COMBOS = [
	["ipad", "light"],
	["ipad", "dark"],
	["iphone", "light"],
	["iphone", "dark"],
];
const themeName = (t) => (t === "light" ? "светлая" : "тёмная");

/** схема для теста. Чистая — «Новая схема» с левой панели (имя → «Создать»); большие («Древо жизни», «Родословная») —
 *  из заготовок стенда: в Mappa 1.0 узких заготовок нет. Ждёт вкладку со схемой */
async function createSchema(page, o = {}) {
	if (o.blank) {
		await page.evaluate(() => window.ribbon("Новая схема"));
		await page.waitForSelector(".mappa-namer .mappa-collect-name");
		if (o.name) await page.fill(".mappa-namer .mappa-collect-name", o.name);
		await tap(page, await page.evaluate(() => {
			const r = [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Создать")?.getBoundingClientRect();
			return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
		}), "Создать");
	} else {
		const family = o.card === "Родословная";
		await page.evaluate(
			async ([family, daat, areas, name]) => {
				const text = window.schemaTemplate(family ? "family" : "sefirot", { daat, areas });
				let p = `03 Resources/Карты/${name}.md`;
				for (let n = 2; window.app.vault.getAbstractFileByPath(p); n++) p = `03 Resources/Карты/${name} ${n}.md`;
				const f = await window.app.vault.create(p, text);
				await window.plugin.index.update(f);
				await window.plugin.openMapTab(f);
			},
			[family, !!o.daat, !o.noAreas, o.name ?? (family ? "Родословная" : "Древо жизни")],
		);
	}
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor .mappa-sch-node", { timeout: 4000 }).catch(() => {});
	await page.waitForTimeout(400);
}
const pickFirst = async (page, query) => {
	await page.waitForSelector(".mappa-picker .suggestion-item", { timeout: 3000 });
	await page.fill(".mappa-picker .prompt-input", query);
	await page.waitForTimeout(80);
	const first = await page.evaluate(() => document.querySelector(".mappa-picker .suggestion-item")?.textContent ?? null);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForTimeout(500);
	return first;
};
const schemaLeaf = (page) => page.evaluate(() => window.app.workspace.setActiveLeaf(window.app.workspace.getLeavesOfType("mappa-map")[0]));

// ── S1. Новая схема, замок, сводка, перенос с зеркалом, связь протяжкой, лассо, линзы, легенда, маршрут, подробность ──
for (const [device, theme] of run("S1") ? COMBOS.filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`S1. схема: заготовка, режимы, протяжка, лассо, линзы, легенда, маршрут (${device}, ${themeName(theme)})`);
	const { page, ctx, errors, cdp } = await open(device, theme);
	const tag = `${device}-${theme}`;
	if (device === "ipad" && theme === "light") eq((await page.evaluate(() => window.ownFields())).Namer, ["mappa"], "у окна «Новая схема» нет своих полей с именами, как у Obsidian");

	// «Новая схема» на левой панели: только имя — узких заготовок нет (1.0)
	await page.evaluate(() => window.ribbon("Новая схема"));
	await page.waitForSelector(".mappa-namer .mappa-collect-name");
	const namer = await page.evaluate(() => ({
		title: document.querySelector(".modal .modal-title")?.textContent ?? null,
		note: document.querySelector(".mappa-namer .mappa-collect-note")?.textContent ?? null,
		placeholder: document.querySelector(".mappa-namer .mappa-collect-name")?.placeholder ?? null,
		templates: document.querySelectorAll(".modal .mappa-schema-card").length,
	}));
	eq(namer, { title: "Новая схема", note: "Узлы на своих местах, связи разных типов, области и линзы — для любой темы. Начинается с одного узла.", placeholder: "Новая схема", templates: 0 }, "окно «Новая схема»: только имя, без заготовок");
	await page.screenshot({ path: path.join(out, `s1-namer-${tag}.png`) });
	await page.evaluate(() => [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Отмена").click());
	await page.waitForTimeout(150);
	// большая схема для остальных проверок — из заготовки стенда
	await createSchema(page);

	const src = (await text(page)) ?? "";
	check(src.startsWith("%% схема %%\n%%связи\nпуть: линия:тонкая\n%%\n%%типы\nСефира: Номер, Имя Бога, Архангел, Планета, Цвет, Часть тела\nПуть: Буква, Аркан, Соответствие\n%%\n%%маршруты\nМолния: ^ket ^cho ^bin ^ches ^gev ^tif ^net ^hod ^yes ^mal\n%%\n"), `заметка — «%% схема %%», блоки связей, типов и маршрут «Молния» (${JSON.stringify(src.slice(0, 120))})`);
	eq([src.split("\n").filter((l) => /^- \S.* %%@-?\d+,\d+ тип:Сефира/.test(l)).length, src.split("\n").filter((l) => /^\t- \[\[#\^[a-z0-9-]+\|✦ \d\d · .\]\] %%@связь:путь%% \^p\d\d$/.test(l)).length, src.split("\n").filter((l) => / %%@область:/.test(l)).length], [10, 22, 13], "10 сефир, 22 пути с номерами и буквами, 13 областей");
	let v = await view(page);
	eq([v.mode, v.modeOn, v.nodes.length, v.lenses, v.lensOn, v.links], ["look", "look", 10, ["Все", "Лики", "Души", "Столпы"], "Лики", 22], "открылась в «Смотреть»: 10 узлов, 22 связи, линзы «Все · Лики · Души · Столпы», включены «Лики»");
	eq(v.areas.sort(), ["Абба", "Арих Анпин", "Зеир Анпин", "Има", "Нуква"].sort(), "видны области линзы «Лики»");
	const sizes = await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-editor .mappa-bottom button, .mappa-map-view .mappa-sch-editor .mappa-top button, .mappa-map-view .mappa-sch-lens")].filter((b) => b.offsetParent).map((b) => Math.round(b.getBoundingClientRect().height)));
	check(sizes.length > 5 && sizes.every((h) => h >= 44), `все кнопки не ниже 44 точек (${sizes.join(",")})`);
	const modeLook = await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-mode")].map((b) => ({ icon: !!b.querySelector(".mappa-pix"), label: b.querySelector(".mappa-sch-mode-label")?.textContent, w: Math.round(b.getBoundingClientRect().width) })));
	check(modeLook.every((m) => m.icon) && modeLook.map((m) => m.label).join() === "Смотреть,Выбор,Связь,Область", `режимы — значками с подписью (${JSON.stringify(modeLook)})`);
	await page.screenshot({ path: path.join(out, `s1-open-${tag}.png`) });

	// «Смотреть» — замок: тянешь узел — едет вся схема, узел на месте
	const before = await text(page);
	const t0 = await node(page, "Тиферет");
	await stroke(page, cdp, [t0, { x: t0.x + 40, y: t0.y + 30 }]);
	await settle(page, 450);
	eq(await text(page), before, "в «Смотреть» узлы не двигаются — заметка та же");
	await fitAll(page);

	// касание узла — сводка: тип, поля, «Входит в», связи; поле правится здесь же
	await tapNode(page, "Тиферет");
	await page.waitForSelector(".mappa-map-view .mappa-sch-sheet", { timeout: 2000 }).catch(() => {});
	let sh = await sheet(page);
	eq([sh?.title, sh?.labels], ["Тиферет", ["Тип", "Поля", "Входит в", "Связи", "Прикрепить"]], "касание Тиферет — сводка: тип, поля, «Входит в», связи, «Прикрепить»");
	eq(await chipsAfter(page, "Входит в"), ["Зеир Анпин", "Руах", "Столп Равновесия"], "Тиферет входит в Зеир Анпин, Руах и Столп Равновесия");
	const visible = await page.evaluate(() => {
		const n = [...document.querySelectorAll(".mappa-map-view .mappa-sch-node")].find((x) => x.querySelector(".mappa-text")?.textContent === "Тиферет").getBoundingClientRect();
		const s = document.querySelector(".mappa-map-view .mappa-sch-sheet").getBoundingClientRect();
		const vp = document.querySelector(".mappa-map-view .mappa-sch-viewport").getBoundingClientRect();
		const under = n.right > s.left && n.left < s.right && n.bottom > s.top && n.top < s.bottom;
		return !under && n.top >= vp.top && n.bottom <= vp.bottom;
	});
	check(visible, "Тиферет не под листом сводки");
	await page.screenshot({ path: path.join(out, `s1-summary-${tag}.png`) });
	await page.evaluate(() => {
		const i = document.querySelector('.mappa-map-view .mappa-sch-sheet input[aria-label="Цвет"]');
		i.focus();
		i.value = "золотой";
	});
	await page.keyboard.press("Enter");
	await settle(page);
	check((await text(page)).includes("\t- Планета:: Солнце\n\t- Цвет:: золотой\n"), "поле «Цвет» из типа записано подпунктом «Цвет:: золотой»");
	await tapButton(page, "Закрыть");
	await fitAll(page);

	// «Выбор»: сетка, перенос с зеркалом, «Отменить»
	await tapMode(page, "select");
	eq(await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-map-view .mappa-sch-grid")).display), "block", "в «Выборе» видна сетка точек");
	const ch = await node(page, "Хесед");
	await stroke(page, cdp, [ch, { x: ch.x + 50, y: ch.y + 4 }], { steps: 10, up: false });
	const guide = await page.evaluate(() => document.querySelectorAll(".mappa-map-view .mappa-sch-overlay .mappa-sch-guide").length);
	await touch(cdp, "touchEnd", []);
	await settle(page);
	const moved = await lines(page, /^- (Хесед|Гвура) /);
	const mx = Number(/@(-?\d+),/.exec(moved[0])?.[1]);
	const gx = Number(/@(-?\d+),/.exec(moved[1])?.[1]);
	check(mx > 200 && gx === -mx && /,330 /.test(moved[0]) && /,330 /.test(moved[1]), `Хесед переехал вправо, Гвура — зеркально (${moved.join(" | ")})`);
	check(guide >= 1, `пока тянешь — видна направляющая (${guide})`);
	await tapButton(page, "Отменить");
	await settle(page);
	eq(await lines(page, /^- (Хесед|Гвура) /), ["- Хесед %%@200,330 тип:Сефира пара:^gev%% ^ches", "- Гвура %%@-200,330 тип:Сефира пара:^ches%% ^gev"], "«Отменить» вернул обе сефиры");

	// рамкой от пустого места — несколько узлов, едут вместе
	await fitAll(page);
	const ho = await node(page, "Ход");
	const ye = await node(page, "Йесод");
	const ne = await node(page, "Нецах");
	const r0 = await emptyNear(page, ho.x - ho.w, ho.y - ho.h * 1.2);
	await stroke(page, cdp, [r0, { x: ne.x + ne.w, y: ye.y + ye.h }], { steps: 10 });
	v = await view(page);
	check(/^Выбрано узлов: 3/.test(v.hint ?? ""), `рамкой выбраны Ход, Йесод, Нецах (${v.hint})`);
	const y0 = await node(page, "Йесод");
	await stroke(page, cdp, [y0, { x: y0.x, y: y0.y + 30 }], { steps: 10 });
	await settle(page);
	const three = await lines(page, /^- (Ход|Йесод|Нецах) /);
	check(three.length === 3 && three.every((l) => !/,(550|660) /.test(l)), `три узла уехали вниз вместе (${three.join(" | ")})`);
	await tapButton(page, "Отменить");
	await settle(page);
	check((await lines(page, /^- Йесод /))[0]?.startsWith("- Йесод %%@0,660 "), "«Отменить» вернул три узла");

	// двойное касание пустого места — новый узел, подпись сразу
	await fitAll(page);
	const k = await node(page, "Кетер");
	const hk = await node(page, "Хокма");
	const spot = await emptyNear(page, (k.x + hk.x) / 2 + hk.w, k.y);
	await tap(page, spot, "пустое место");
	await page.touchscreen.tap(spot.x, spot.y);
	await page.waitForTimeout(250);
	await page.keyboard.type("Даат");
	await page.keyboard.press("Enter");
	await settle(page);
	check((await lines(page, /^- Даат %%@-?\d+,-?\d+( тип:Сефира)?%%$/)).length === 1, `двойное касание пустого места — новый узел «Даат» на своём месте (${JSON.stringify(await lines(page, /^- (?!Кетер|Хокма|Бина|Хесед|Гвура|Тиферет|Нецах|Ход|Йесод|Малхут)[^%]*%%@-?\d/))}, ${JSON.stringify(spot)})`);
	await tapButton(page, "Удалить выбранное");
	await settle(page);
	eq(await lines(page, /^- Даат/), [], "«Удалить» убрал новый узел");

	// «Связь»: протяжка от узла к узлу, ряд типов, «Другой…»
	await tapMode(page, "link");
	await fitAll(page);
	const bi = await node(page, "Бина");
	const ne2 = await node(page, "Нецах");
	await stroke(page, cdp, [bi, ne2], { steps: 14, up: false });
	const wire = await page.evaluate(() => !!document.querySelector(".mappa-map-view .mappa-sch-overlay .mappa-sch-wire.is-on"));
	await touch(cdp, "touchEnd", []);
	await page.waitForTimeout(200);
	check(wire, "линия идёт за пальцем и загорается над узлом");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-pick button")].map((b) => b.textContent)), ["путь", "Другой…", "✕"], "отпустил на Нецах — над ним типы и «Другой…» одним рядом");
	check(await page.evaluate(() => !!document.querySelector(".mappa-map-view .mappa-sch-overlay .mappa-sch-wire")), "пока выбираешь тип — будущая связь видна");
	await page.screenshot({ path: path.join(out, `s1-pick-${tag}.png`) });
	await tapButton(page, "Связь «путь»", ".mappa-sch-pick");
	await settle(page);
	eq(await lines(page, /^\t- \[\[#\^net\|✦\]\] %%@связь:путь%%$/), ["\t- [[#^net|✦]] %%@связь:путь%%"], "связь «путь» Бина → Нецах записана подпунктом-ссылкой");
	await fitAll(page);
	await stroke(page, cdp, [await node(page, "Бина"), await node(page, "Нецах")], { steps: 14 });
	await tapButton(page, "Связь «путь»", ".mappa-sch-pick");
	await settle(page);
	eq((await lines(page, /^\t- \[\[#\^net\|✦\]\] %%@связь:путь%%$/)).length, 1, "та же связь второй раз не ставится");
	// мимо узла — ничего
	await fitAll(page);
	const hod = await node(page, "Ход");
	const miss = await emptyNear(page, hod.x - hod.w * 1.5, hod.y + hod.h * 1.5);
	await stroke(page, cdp, [hod, miss], { steps: 10 });
	eq(await page.evaluate(() => document.querySelector(".mappa-map-view .mappa-sch-pick")?.style.display), "none", "отпустил мимо узла — ничего");
	// «Другой…» — новый тип
	await fitAll(page);
	await stroke(page, cdp, [await node(page, "Ход"), await node(page, "Хесед")], { steps: 14 });
	await tapButton(page, "Новый тип связи", ".mappa-sch-pick");
	await page.waitForTimeout(100);
	await page.keyboard.type("уравновешивает");
	await tapButton(page, "Связать", ".mappa-sch-pick");
	await settle(page);
	const src2 = await text(page);
	check(src2.includes("%%связи\nпуть: линия:тонкая\nуравновешивает:\n%%"), "новый тип записан в блок %%связи");
	check(src2.includes("\t- [[#^ches|✦]] %%@связь:уравновешивает%%"), "связь «уравновешивает» Ход → Хесед");
	// вид типа: пунктир, киноварь, в обе стороны
	await tapButton(page, "Всё об узле: поля, области, связи, прикреплённое");
	await page.waitForTimeout(150);
	await tapButton(page, "Линия, цвет, стрелки — у всех связей этого типа");
	await page.waitForTimeout(150);
	await tapButton(page, "пунктир", ".mappa-sch-sheet");
	await tapButton(page, "в обе стороны", ".mappa-sch-sheet");
	await tapButton(page, "киноварь", ".mappa-sch-sheet");
	await settle(page);
	check((await text(page)).includes("уравновешивает: линия:пунктир цвет:киноварь обе\n"), `вид типа записан: «уравновешивает: линия:пунктир цвет:киноварь обе» (${JSON.stringify((await text(page)).split("\n").find((l) => l.startsWith("уравновешивает")))})`);
	await tapButton(page, "Закрыть");

	// легенда: типы со счётчиками, касание прячет и показывает; выбор помнится не в заметке
	await tapMode(page, "look");
	await fitAll(page);
	if (!(await page.evaluate(() => document.querySelector(".mappa-map-view .mappa-sch-legend")?.classList.contains("is-open")))) await tap(page, await page.evaluate(() => {
		const r = document.querySelector(".mappa-map-view .mappa-sch-legend-head").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "Слои");
	const legend = () => page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-legend-row")].map((r) => `${r.querySelector(".mappa-sch-legend-name").textContent}${r.querySelector(".mappa-sch-legend-count") ? " " + r.querySelector(".mappa-sch-legend-count").textContent : ""}${r.classList.contains("is-off") ? " (спрятан)" : ""}`));
	eq(await legend(), ["путь 23", "уравновешивает 1"], "легенда: «путь 23», «уравновешивает 1»");
	const note0 = await text(page);
	const linksBefore = (await view(page)).links;
	await tapButton(page, "Спрятать связи «путь»");
	await page.waitForTimeout(150);
	eq([await legend(), (await view(page)).links], [["путь 23 (спрятан)", "уравновешивает 1"], linksBefore - 23], "касание «путь» в легенде прячет его связи");
	const pref = await page.evaluate((f) => window.plugin.settings.schemaViews?.[`${f}#0`] ?? null, F);
	eq(pref?.hidden, ["путь"], "выбор помнится у схемы (в настройках плагина)");
	await tapButton(page, "Показать связи «путь»");
	await settle(page, 400);
	eq([await legend(), (await view(page)).links], [["путь 23", "уравновешивает 1"], linksBefore], "второе касание показывает их снова");
	eq(await text(page), note0, "легенда не пишет в заметку");

	// маршрут «Молния» по шагам
	await tapButton(page, "Маршрут «Молния» по шагам");
	await page.waitForTimeout(150);
	const player = () => page.evaluate(() => {
		const t = document.querySelector(".mappa-map-view .mappa-sch-player-text");
		return t && t.offsetParent ? t.textContent : null;
	});
	const now = () => page.evaluate(() => document.querySelector(".mappa-map-view .mappa-sch-node.is-route-now .mappa-text")?.textContent ?? null);
	eq([await player(), await now()], ["Молния · 1/10 · Кетер", "Кетер"], "▶ Молния: шаг 1 — Кетер");
	await tapButton(page, "Следующий шаг");
	await tapButton(page, "Следующий шаг");
	eq([await player(), await now()], ["Молния · 3/10 · Бина", "Бина"], "«Дальше» — Хокма, Бина");
	check(await page.evaluate(() => document.querySelectorAll(".mappa-map-view .mappa-sch-svg path.mappa-sch-route").length >= 1), "пройденный путь маршрута подсвечен");
	await page.screenshot({ path: path.join(out, `s1-route-${tag}.png`) });
	await tapButton(page, "Закрыть маршрут");
	eq(await player(), null, "«✕» закрывает маршрут");

	// «Область»: обвёл Хесед и Нецах — область, сразу имя
	await tapMode(page, "area");
	await fitAll(page);
	const a = await node(page, "Хесед");
	const b2 = await node(page, "Нецах");
	const P = Math.max(a.w, 30) * 0.9;
	const left = Math.min(a.x, b2.x) - a.w / 2 - P;
	const right = Math.max(a.x, b2.x) + a.w / 2 + P;
	const top = a.y - a.h / 2 - P;
	const bottom = b2.y + b2.h / 2 + P;
	const st = (await emptyNear(page, left, top)) ?? { x: left, y: top };
	await stroke(page, cdp, [st, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }, { x: left, y: top + 4 }], { steps: 8 });
	await page.waitForTimeout(250);
	const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
	eq(focused, "Имя", "сразу поле имени области");
	await page.keyboard.type("Милость");
	await page.keyboard.press("Enter");
	await settle(page);
	const area = await lines(page, /^- Милость /);
	check(/^- Милость %%@область:[a-zа-яё]+ узлы:\^ches,\^net линза:Лики%%/.test(area[0] ?? ""), `область «Милость» по Хесед и Нецах, в линзе «Лики» (${area[0]})`);
	check((await view(page)).areas.includes("Милость"), "подпись «Милость» на схеме");
	// прикрепить новую заметку — растёт от края области
	await tapButton(page, "Новая заметка сразу прикреплена");
	await page.waitForTimeout(150);
	await page.evaluate(() => {
		const i = document.querySelector(".mappa-map-view .mappa-sch-sheet .mappa-sheet-input");
		i.value = "Милость — конспект";
		i.dispatchEvent(new Event("input"));
	});
	await tapButton(page, "Создать", ".mappa-sch-sheet");
	await settle(page, 900);
	check((await text(page)).includes("- Милость %%@область:") && /\n- Милость [^\n]*\n\t- !\[\[Милость — конспект\]\]/.test(await text(page)), "новая заметка прикреплена к области подпунктом ![[…]]");
	check(await page.evaluate(() => window.filePaths().some((p) => p.endsWith("Милость — конспект.md"))), "заметка «Милость — конспект» создана");
	check(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-node.mappa-sch-att")].some((n) => n.textContent.includes("Милость — конспект"))), "на схеме — окно заметки на ветке от области");
	await page.screenshot({ path: path.join(out, `s1-area-${tag}.png`) });
	await tapButton(page, "Закрыть");
	// «−» у начала ветки прикреплённого — свернуть, «+1» — развернуть
	const fold = () =>
		page.evaluate(() => {
			const f = [...(window.app.workspace.activeLeaf?.containerEl ?? document).querySelectorAll(".mappa-sch-fold")].find((x) => getComputedStyle(x).display !== "none");
			if (!f) return null;
			const r = f.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: f.textContent, h: Math.round(r.height) };
		});
	const windows = () => page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-node.mappa-sch-att")].filter((n) => n.style.display !== "none").length);
	const fb = await fold();
	eq([fb?.text, fb?.h], ["−", 22], "у выбранной области — «−» у начала ветки прикреплённого, 22 точки на экране");
	const unfolded = await text(page);
	await tap(page, fb, "−");
	await settle(page, 450);
	eq([await windows(), (await fold())?.text], [0, "+1"], "«−» свернул прикреплённое: окна нет, у края «+1»");
	await page.screenshot({ path: path.join(out, `s1-fold-${tag}.png`) });
	eq(await text(page), unfolded, "свёртка не пишет в заметку");
	await tap(page, await fold(), "+1");
	await page.waitForTimeout(150);
	eq([await windows(), (await fold())?.text], [1, "−"], "«+1» развернул обратно");

	// линзы: «Души» — свои области; вторая — удержанием, только контур
	await tapMode(page, "look");
	const lensBtn = (l) => page.evaluate((l) => {
		const r = [...document.querySelectorAll(".mappa-map-view .mappa-sch-lens")].find((b) => b.textContent === l)?.getBoundingClientRect();
		return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
	}, l);
	const note1 = await text(page);
	await tap(page, await lensBtn("Души"), "Души");
	v = await view(page);
	eq([v.lensOn, v.areas.sort()], ["Души", ["Йехида", "Нефеш", "Нешама", "Руах", "Хайя"].sort()], "линза «Души» — только её области");
	await hold(page, cdp, await lensBtn("Столпы"));
	v = await view(page);
	eq([v.lensOn, v.lens2], ["Души", "Столпы"], "удержание «Столпы» — вторая линза");
	const second = await page.evaluate(() => {
		const all = [...document.querySelectorAll(".mappa-map-view .mappa-sch-svg path.mappa-sch-area")];
		const ghost = all.filter((p) => p.classList.contains("is-ghost"));
		return { filled: all.length - ghost.length, ghost: ghost.length, fill: ghost[0] ? getComputedStyle(ghost[0]).fill : null };
	});
	eq(second, { filled: 5, ghost: 3, fill: "none" }, "«Души» залиты, «Столпы» — только контуром");
	const attShown = () => page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-node.mappa-sch-att")].filter((n) => n.style.display !== "none").length);
	eq(await attShown(), 0, "окно заметки «Милости» (линза «Лики») в «Душах» спрятано вместе с областью");
	const pref2 = await page.evaluate((f) => window.plugin.settings.schemaViews?.[`${f}#0`] ?? null, F);
	eq([pref2?.lens, pref2?.lens2], ["Души", "Столпы"], "линзы помнятся у схемы");
	eq(await text(page), note1, "линзы не пишут в заметку");
	await page.screenshot({ path: path.join(out, `s1-lenses-${tag}.png`) });
	await tap(page, await lensBtn("Все"), "Все");
	eq([(await view(page)).lensOn, (await view(page)).lens2], ["Все", null], "«Все» — снова все области контуром");
	eq(await attShown(), 1, "и окно заметки «Милости» снова на месте");
	eq(await page.evaluate(() => [...(window.app.workspace.activeLeaf?.containerEl ?? document).querySelectorAll(".mappa-sch-area-label")].filter((l) => l.style.display !== "none").every((l) => l.offsetTop >= 0)), true, "в «Все» подписи областей стопкой — на листе, верхняя не уходит за край");

	// подробность по масштабу: издали — буквы, вблизи — поле
	const lod = (s) =>
		page.evaluate((s) => {
			const ed = window.__ed();
			ed.zoomAt(ed.viewport.clientWidth / 2, ed.viewport.clientHeight / 2, s);
			const st = document.querySelector(".mappa-map-view .mappa-schema");
			const ket = [...document.querySelectorAll(".mappa-map-view .mappa-sch-node")].find((x) => x.querySelector(".mappa-text")?.textContent === "Кетер");
			const vis = (e) => !!e && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden";
			return {
				far: st.classList.contains("lod-far"),
				near: st.classList.contains("lod-near"),
				abbr: vis(ket.querySelector(".mappa-sch-abbr")) ? ket.querySelector(".mappa-sch-abbr").textContent : null,
				name: vis(ket.querySelector(".mappa-text")),
				field: vis(ket.querySelector(".mappa-sch-field")) ? ket.querySelector(".mappa-sch-field").textContent : null,
			};
		}, s);
	eq(await lod(0.3), { far: true, near: false, abbr: "1", name: false, field: null }, "издали — кружки с номером, без имён");
	eq(await lod(1.4), { far: false, near: true, abbr: null, name: true, field: "Эхейе" }, "вплотную — имя и поле «Имя Бога»");
	await fitAll(page);
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── S2. Схема среди остального: ссылка, «Связать…» (нить, двойник), «Привязать к…», дашборд, вклейка, «Картинкой», «Списком», дверь ──
for (const [device, theme] of run("S2")
	? [
			["ipad", "light"],
			["iphone", "dark"],
		]
	: []) {
	console.log(`S2. схема среди карт и заметок: ссылки, нити, двойники, дашборд, вклейка, картинка, дверь (${device}, ${themeName(theme)})`);
	const { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	await createSchema(page);

	// «Скопировать ссылку» — [[Схема#^id|Подпись]]
	await tapNode(page, "Тиферет");
	await tapButton(page, "Скопировать ссылку");
	await settle(page, 400);
	eq(await page.evaluate(() => window.__clip), "[[Древо жизни#^tif|Тиферет]]", "«Скопировать ссылку» — ссылка на узел схемы в буфере");

	// «Связать…» → «Связью»: связь в другую карту — нить с плашкой у края
	await tapButton(page, "Связать…");
	eq(await pickFirst(page, "бокс"), "Бокс · Тело · карта Путь воина", "«Связать…» находит мысль древа");
	await page.waitForSelector(".mappa-map-view .mappa-sch-sheet .mappa-sheet-label", { timeout: 2000 }).catch(() => {});
	await tapButton(page, "Связью", ".mappa-sch-sheet");
	await settle(page, 900);
	check((await text(page)).includes("\t- [[Путь воина#^boks01|✦]] %%@связь:путь%%"), "связь в другую карту записана подпунктом [[Путь воина#^boks01|✦]]");
	eq((await sheet(page))?.title, "Тиферет → Путь воина › Бокс", "лист нити: на том конце — «Путь воина › Бокс»");
	const plaques = await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-thread-plaque")].map((p) => p.textContent));
	check(plaques.some((p) => p.startsWith("Путь воина")), `у края — плашка нити «Путь воина» (${JSON.stringify(plaques)})`);
	await page.screenshot({ path: path.join(out, `s2-thread-${tag}.png`) });
	// «Двойником» — та же мысль карточкой на полях
	await tapButton(page, "Закрыть");
	await tapButton(page, "Вся схема на экране");
	await tapNode(page, "Тиферет");
	await tapButton(page, "Связать…");
	await pickFirst(page, "дух");
	await page.waitForSelector(".mappa-map-view .mappa-sch-sheet .mappa-sheet-label", { timeout: 2000 }).catch(() => {});
	await tapButton(page, "Двойником", ".mappa-sch-sheet");
	await settle(page, 900);
	const dux = /\t- Дух \^([a-z][a-z0-9]{5})/.exec(await text(page, TREE))?.[1] ?? null;
	check(!!dux, "у «Дух» в древе появился id");
	check((await text(page)).includes(`\t- [[Путь воина#^${dux}|Дух]]`), "двойник записан под Тиферет ссылкой [[Путь воина#^id|Дух]]");
	check(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-att.is-echo")].some((n) => n.textContent.includes("Дух"))), "двойник «Дух» — карточкой на полях");
	await tapButton(page, "Закрыть");

	// «Привязать к…» находит узлы схемы
	await page.evaluate(() => window.bindLine("Тренировка.md", 2));
	eq(await pickFirst(page, "тиферет"), "Тиферет · схема Древо жизни", "«Привязать к…» находит узел схемы: «Тиферет · схема Древо жизни»");
	await settle(page);
	check((await text(page, "Тренировка.md")).includes("[[Древо жизни#^tif"), "строка заметки привязана к Тиферет");

	// «Картинкой» — PNG во вложения, «(схема)»
	await schemaLeaf(page);
	await page.waitForTimeout(150);
	const img = "06 Other/Archive/Files/Древо жизни (схема).png";
	await tapButton(page, "Выгрузить: картинка, PDF");
	await tapButton(page, "Картинкой — PNG");
	await page.waitForFunction((p) => !!window.fileBytes(p), img, { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(200);
	const png = await page.evaluate((p) => window.fileBytes(p), img);
	check(!!png && png.head.join(",") === "137,80,78,71,13,10,26,10" && png.size > 5000, `«Картинкой» — «Древо жизни (схема).png» во вложениях (${JSON.stringify(png)})`);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType()), "image", "картинка сразу открыта");

	// дашборд: фильтр «Схемы», миниатюра схемой, «Новая схема»
	await page.evaluate(() => window.ribbon("Карты"));
	await page.waitForSelector(".mappa-board .mappa-tile", { timeout: 4000 }).catch(() => {});
	await page.waitForTimeout(250);
	const chips = await page.evaluate(() => [...document.querySelectorAll(".mappa-board .mappa-chip")].map((c) => c.textContent));
	check(chips.some((c) => c.startsWith("Схемы")), `на дашборде фильтр «Схемы» (${JSON.stringify(chips)})`);
	await tap(page, await page.evaluate(() => {
		const r = [...document.querySelectorAll(".mappa-board .mappa-chip")].find((c) => c.textContent.startsWith("Схемы")).getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "Схемы");
	await page.waitForTimeout(250);
	const tiles = await page.evaluate(() => [...document.querySelectorAll(".mappa-board-grid .mappa-tile")].filter((t) => t.offsetParent).map((t) => ({ title: t.querySelector(".mappa-tile-title")?.textContent, nodes: t.querySelectorAll(".mappa-sch-node").length })));
	eq(tiles, [{ title: "Древо жизни", nodes: 10 }], "«Схемы» — одна схема, миниатюра схемой (10 сефир)");
	await page.screenshot({ path: path.join(out, `s2-board-${tag}.png`) });
	await tapButton(page, "＋ Создать");
	await page.waitForTimeout(80);
	await tapButton(page, "Новая схема");
	await page.waitForSelector(".mappa-namer", { timeout: 2000 }).catch(() => {});
	check(await page.evaluate(() => !!document.querySelector(".mappa-namer")), "«Новая схема» на дашборде открывает окно имени");
	await page.evaluate(() => [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Отмена").click());
	await page.waitForTimeout(150);

	// «Вставить карту…» — схема целиком, живая вклейка
	await page.evaluate(() => window.embedLine("Дневник.md", 3));
	eq(await pickFirst(page, "древо"), "Древо жизни · вся схема", "«Вставить карту…» предлагает схему целиком");
	eq((await text(page, "Дневник.md")).split("\n")[3], "![[Древо жизни]]", "в заметке — строка ![[Древо жизни]]");
	await page.evaluate(async () => {
		const leaf = window.app.workspace.getLeaf(false);
		await leaf.openFile(window.app.vault.getAbstractFileByPath("Дневник.md"));
	});
	await page.waitForTimeout(500);
	const emb = await page.evaluate(() => [...document.querySelectorAll(".markdown-preview-view .mappa-map-embed")].map((e) => ({ kind: e.querySelector(".mappa-caption-kind")?.textContent ?? null, title: e.querySelector(".mappa-caption-title")?.textContent ?? null, nodes: e.querySelectorAll(".mappa-sch-node").length })));
	eq(emb, [{ kind: "Схема", title: "Древо жизни", nodes: 10 }], "в режиме чтения — живая схема с подписью «Схема · Древо жизни»");
	const embAreas = await page.evaluate(() => {
		const e = document.querySelector(".markdown-preview-view .mappa-map-embed");
		const box = e.querySelector(".mappa-static").getBoundingClientRect();
		const labels = [...e.querySelectorAll(".mappa-sch-area-label")].filter((l) => getComputedStyle(l).display !== "none");
		return {
			areas: labels.map((l) => l.textContent).sort(),
			clipped: labels.some((l) => {
				const r = l.getBoundingClientRect();
				return r.top < box.top - 1 || r.left < box.left - 1 || r.right > box.right + 1;
			}),
		};
	});
	eq(embAreas, { areas: ["Абба", "Арих Анпин", "Зеир Анпин", "Има", "Нуква"].sort(), clipped: false }, "во вклейке — та же линза, что в правке («Лики»), подписи не обрезаны");
	await page.screenshot({ path: path.join(out, `s2-embed-${tag}.png`), fullPage: true });
	const live = await page.evaluate(() => {
		const v = window.cmEditor("Дневник.md");
		const r = { embeds: v.dom.querySelectorAll(".mappa-map-embed").length, kind: v.dom.querySelector(".mappa-map-embed .mappa-caption-kind")?.textContent ?? null, schema: !!v.dom.querySelector(".mappa-map-embed .mappa-schema"), raw: v.dom.textContent.includes("![[") };
		document.querySelector(".mock-cm")?.remove();
		return r;
	});
	eq(live, { embeds: 1, kind: "Схема", schema: true, raw: false }, "в режиме редактирования строка ![[…]] — тоже схемой");
	// касание вклейки — схема в окне правки, «Готово» закрывает
	const fr = await page.evaluate(() => {
		const el = document.querySelector(".markdown-preview-view .mappa-map-embed .mappa-frame");
		el.scrollIntoView({ block: "center" });
		const b = el.getBoundingClientRect();
		const top = Math.max(b.top, 0);
		const bottom = Math.min(b.bottom, window.innerHeight);
		return { x: b.left + b.width / 2, y: (top + bottom) / 2 };
	});
	await tap(page, fr, "вклейка");
	await page.waitForSelector(".mappa-modal .mappa-sch-editor .mappa-sch-node", { timeout: 3000 }).catch(() => {});
	eq(await page.evaluate(() => [document.querySelector(".mappa-modal .mappa-title")?.textContent ?? null, document.querySelectorAll(".mappa-modal .mappa-sch-node").length]), ["Древо жизни", 10], "касание вклейки — схема в окне правки");
	await tapButton(page, "Готово");
	await page.waitForTimeout(400);
	check(!(await page.evaluate(() => !!document.querySelector(".mappa-modal .mappa-sch-editor"))), "«Готово» закрывает окно");

	// «Списком» — заметка текстом
	await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), F);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor .mappa-sch-node", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(300);
	await tapButton(page, "Показать списком в заметке");
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType()), "markdown", "«Списком» — заметка схемы текстом");

	// дверь: узел-ссылка на заметку с древом; касание выбранной — войти, хлебная крошка — назад
	await page.evaluate(async (f) => {
		const file = window.app.vault.getAbstractFileByPath(f);
		await window.app.vault.modify(file, window.fileText(f).replace("\n- Малхут ", "\n- [[Путь воина]] %%@420,0%%\n- Малхут "));
		await window.plugin.openMapTab(file);
	}, F);
	await page.waitForSelector(".mappa-map-view .mappa-sch-editor .mappa-sch-node", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(400);
	await tapButton(page, "Вся схема на экране");
	check(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-node.is-door")].some((n) => n.textContent.includes("Путь воина"))), "узел [[Путь воина]] — дверь (колода)");
	await tapNode(page, "Путь воина");
	await tapButton(page, "Закрыть");
	await tapNode(page, "Путь воина");
	await page.waitForFunction(() => document.querySelector(".mappa-map-view .mappa-title")?.textContent === "Путь воина", null, { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(300);
	const inside = await page.evaluate(() => ({ title: document.querySelector(".mappa-map-view .mappa-title")?.textContent ?? null, tree: !!document.querySelector(".mappa-map-view .mappa-editor:not(.mappa-sch-editor)"), crumbs: [...document.querySelectorAll(".mappa-map-view .mappa-crumb")].map((c) => c.textContent) }));
	eq(inside, { title: "Путь воина", tree: true, crumbs: ["Древо жизни"] }, "касание выбранной двери — внутрь древа, крошка «Древо жизни»");
	await tap(page, await page.evaluate(() => {
		const r = document.querySelector(".mappa-map-view .mappa-crumb").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "крошка");
	await page.waitForFunction(() => document.querySelector(".mappa-map-view .mappa-title")?.textContent === "Древо жизни", null, { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(300);
	eq(await page.evaluate(() => [document.querySelector(".mappa-map-view .mappa-title")?.textContent ?? null, !!document.querySelector(".mappa-map-view .mappa-sch-editor")]), ["Древо жизни", true], "крошка — обратно в схему");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── S3. Пустая заготовка и Даат; «Уменьшение движения» ──
if (run("S3")) {
	console.log("S3. «Пустая», Даат галочкой, «Уменьшение движения» (iPhone, светлая)");
	const { page, ctx, errors } = await open("iphone", "light", { reducedMotion: "reduce" });
	await createSchema(page, { blank: true, name: "Микрокосм" });
	eq(await text(page, "03 Resources/Карты/Микрокосм.md"), "%% схема %%\n- Узел %%@0,0%%\n", "«Пустая» — один узел, заметка «Микрокосм»");
	const v = await view(page);
	eq([v.nodes, v.lenses, v.mode], [["Узел"], [], "select"], "один узел, без линз, пустая схема сразу в «Выборе»");
	const motion = await page.evaluate(() => {
		const l = document.querySelector(".mappa-map-view .mappa-sch-editor");
		return { arriving: l.classList.contains("is-arriving") };
	});
	eq(motion, { arriving: false }, "без влёта при «Уменьшении движения»");
	// «＋ Тип…» в сводке: новый тип узла с полями
	await tapNode(page, "Узел");
	await tapButton(page, "Всё об узле: поля, области, связи, прикреплённое");
	await tapButton(page, "Новый тип узла с полями");
	await page.waitForTimeout(120);
	await page.evaluate(() => {
		const set = (l, v) => {
			const i = document.querySelector(`.mappa-map-view .mappa-sch-sheet input[aria-label="${l}"]`);
			i.value = v;
			i.dispatchEvent(new Event("input"));
		};
		set("Имя", "Часть души");
		set("Поля", "Мир, Буква");
	});
	await tapButton(page, "Создать", ".mappa-sch-sheet");
	await settle(page);
	eq(await text(page, "03 Resources/Карты/Микрокосм.md"), "%% схема %%\n%%типы\nЧасть души: Мир, Буква\n%%\n- Узел %%@0,0 тип:«Часть души»%%\n", "«＋ Тип…» — тип с полями в блоке %%типы, узел получил тип");
	eq(await page.evaluate(() => [...document.querySelectorAll('.mappa-map-view .mappa-sch-sheet .mappa-sch-field-name')].map((n) => n.textContent)), ["Мир", "Буква"], "в сводке сразу пустые поля типа");
	await tapButton(page, "Закрыть");
	await createSchema(page, { daat: true });
	const src = await text(page);
	check(/\n- Даат %%@0,220 тип:Сефира%% \^daat\n/.test(src), "Даат галочкой — на среднем столпе");
	check(src.includes("- Столп Равновесия %%@область:охра узлы:^ket,^daat,^tif,^yes,^mal линза:Столпы%%"), "Даат — в Столпе Равновесия");
	eq((await view(page)).nodes.length, 11, "11 узлов с Даат");
	const tr = await page.evaluate(() => getComputedStyle(document.querySelector(".mappa-map-view .mappa-sch-svg path.mappa-sch-link")).transitionDuration);
	eq(tr, "0s", "линии связей не плавают при «Уменьшении движения»");
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

// ── S4. 0.7.1: «Родословная», понятные подписи, «Издали на узле», пустая схема в «Выборе» ──
for (const [device, theme] of run("S4") ? COMBOS.filter(([d, t]) => !combo || combo === `${d}-${t}`) : []) {
	console.log(`S4. 0.7.1: «Родословная», подписи, «Издали на узле» (${device}, ${themeName(theme)})`);
	let { page, ctx, errors } = await open(device, theme);
	const tag = `${device}-${theme}`;
	const FAM = "03 Resources/Карты/Родословная.md";
	await createSchema(page, { card: "Родословная" });
	const fam = (await text(page, FAM)) ?? "";
	check(fam.startsWith("%% схема %%\n%%связи\nродитель: линия:тонкая\nбрак: линия:пунктир цвет:киноварь\n%%\n%%типы\nЧеловек: Годы жизни, Место, Занятие\n%%\n%%маршруты\nК предкам: "), `«Родословная» — заметка со связями «родитель» и «брак», типом «Человек» и маршрутом (${JSON.stringify(fam.slice(0, 160))})`);
	let v = await view(page);
	eq([v.mode, v.nodes, v.links, v.lenses, v.lensOn], ["look", ["Дед по отцу", "Бабка по отцу", "Дед по матери", "Бабка по матери", "Отец", "Мать", "Я"], 9, ["Все", "Линии", "Поколения"], "Линии"], "родословная: семь человек, девять связей, линзы «Линии» и «Поколения»");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-lenses-cap")].map((c) => c.textContent)), ["Области"], "перед линзами — слово «Области»");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-node .mappa-sch-abbr")].map((a) => a.textContent)), ["Д", "Б", "Д", "Б", "О", "М", "Я"], "издали — первые буквы: поля «Номер» тут нет");
	await page.screenshot({ path: path.join(out, `s4-family-${tag}.png`) });
	// подписи кнопок в «Выборе»
	await tapMode(page, "select");
	await tapNode(page, "Отец");
	eq(await page.evaluate(() => [...document.querySelectorAll(".mappa-map-view .mappa-sch-act")].filter((b) => b.offsetParent).map((b) => b.textContent.trim())), ["+ Узел", "Подпись", "Стиль", "Свойства", "Удалить"], "кнопки в «Выборе»: «+ Узел», «Подпись», «Стиль», «Свойства», «Удалить»");
	// «Слои»: заголовок, подсказки
	await tapMode(page, "look");
	if (!(await page.evaluate(() => document.querySelector(".mappa-map-view .mappa-sch-legend")?.classList.contains("is-open")))) await tap(page, await page.evaluate(() => {
		const r = document.querySelector(".mappa-map-view .mappa-sch-legend-head").getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}), "Слои");
	eq(await page.evaluate(() => [document.querySelector(".mappa-map-view .mappa-sch-legend-head").textContent, [...document.querySelectorAll(".mappa-map-view .mappa-sch-legend-cap")].map((c) => c.textContent)]), ["Слои ▾", ["Коснись — спрятать или показать", "Маршруты — коснись, пойдём по шагам"]], "«Слои ▾» с подсказками: что касаться и где маршруты");
	await page.screenshot({ path: path.join(out, `s4-layers-${tag}.png`) });

	eq(errors, [], "родословная: без ошибок в консоли");
	await ctx.close();
	// «Издали на узле» у Древа сефирот: номер по умолчанию, своё поле, первая буква; в заметку не пишется
	({ page, ctx, errors } = await open(device, theme));
	await createSchema(page, {});
	await fitAll(page);
	await tapMode(page, "select");
	await tapNode(page, "Тиферет");
	await tapButton(page, "Цвет узла, вид связи, что подписано на узле");
	await page.waitForTimeout(150);
	const sh = await sheet(page);
	check(sh && sh.labels.includes("Издали на узле") && sh.labels.includes("Вплотную под узлом"), `в «Стиль» — «Издали на узле» и «Вплотную под узлом» (${JSON.stringify(sh?.labels)})`);
	eq(await chipsAfter(page, "Издали на узле"), ["первая буква", "Номер", "Имя Бога", "Архангел", "Планета", "Цвет", "Часть тела", "Буква", "Аркан", "Соответствие"], "«Издали на узле»: первая буква и поля");
	const onChip = (label) => page.evaluate((l) => {
		const lab = [...document.querySelectorAll(".mappa-map-view .mappa-sch-sheet .mappa-sheet-label")].find((x) => x.textContent === l);
		return [...(lab?.nextElementSibling?.querySelectorAll("button.is-on") ?? [])].map((b) => b.textContent.trim());
	}, label);
	const abbrOf = (label) => page.evaluate((t) => [...document.querySelectorAll(".mappa-map-view .mappa-sch-node")].find((x) => x.querySelector(".mappa-text")?.textContent === t)?.querySelector(".mappa-sch-abbr")?.textContent ?? null, label);
	eq([await onChip("Издали на узле"), await abbrOf("Тиферет")], [["Номер"], "6"], "по умолчанию издали — «Номер»: у Тиферет «6»");
	const before = await text(page);
	await tapButton(page, "Архангел", ".mappa-sch-sheet");
	await settle(page, 300);
	eq([await onChip("Издали на узле"), await abbrOf("Тиферет")], [["Архангел"], "Раф"], "выбрал «Архангел» — у Тиферет «Раф» (до трёх знаков)");
	await tapButton(page, "первая буква", ".mappa-sch-sheet");
	await settle(page, 300);
	eq([await onChip("Издали на узле"), await abbrOf("Тиферет")], [["первая буква"], "Т"], "«первая буква» — у Тиферет «Т»");
	eq(await text(page), before, "выбор подписи издали в заметку не пишется");
	eq(await page.evaluate((f) => { const p = window.plugin.settings.schemaViews?.[`${f}#0`]; return p ? p.far : "нет записи"; }, F), null, "запомнилось у схемы в настройках: издали — первая буква");
	await tapButton(page, "Закрыть");

	eq(errors, [], "«Издали на узле»: без ошибок в консоли");
	await ctx.close();
	// пустая — сразу в «Выборе»
	({ page, ctx, errors } = await open(device, theme));
	await createSchema(page, { blank: true, name: "Чистая" });
	v = await view(page);
	eq([v.mode, v.modeOn], ["select", "select"], "пустая схема открылась в «Выборе»");
	check((v.hint ?? "").includes("Двойное касание — новый узел"), `в «Выборе» подсказка про двойное касание (${v.hint})`);
	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nсхема: проверок пройдено: ${passed}, не прошло: ${failures.length}`);
process.exit(failures.length ? 1 : 0);
