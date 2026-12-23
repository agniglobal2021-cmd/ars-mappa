// 1.4 «Одна мысль — много мест» на стенде «как в Обсидиане»: настоящий плагин, две карты — «Ереси» и «Соборы».
// Живой двойник (ветки подлинника под ним), «Где ещё», «Ветки отовсюду», «Это она же», «Такая мысль уже есть».
// iPad и iPhone, светлая и тёмная тема. Запуск: npm run e2e (после sources.mjs).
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
const HER = `${DIR}/Ереси.md`;
const SOB = `${DIR}/Соборы.md`;
const NOTE = "Заметки/Арий.md";
const VAULT = {
	[HER]: [
		"%% карта %%",
		"- Ереси",
		"\t- Арианство ^arian1",
		"\t\t- Сын — творение",
		"\t\t- Арий",
		"\t- Несторианство ^nest01",
		"\t\t- Две личности во Христе",
		"\t- Монофизитство",
		"\t\t- Одна природа",
		"",
	].join("\n"),
	[SOB]: [
		"%% карта %%",
		"- Вселенские Соборы",
		"\t- I Вселенский Собор (325 г.)",
		"\t\t- [[Ереси#^arian1|Арианство]]",
		"\t- III Вселенский Собор (431 г.)",
		"\t\t- [[Ереси#^nest01|Несторианство]]",
		"\t\t\t- Богородица",
		"\t- IV Вселенский Собор (451 г.)",
		"\t\t- [[Ереси#^nest01|Несторианство]]",
		"",
	].join("\n"),
	[NOTE]: "Арий — пресвитер из Александрии. Учение: [[Ереси#^arian1|Арианство]].\n",
};

async function open(device, theme, file) {
	const d = devices[device];
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-${theme} ${d.body}`]);
	await page.evaluate((v) => window.boot(v), VAULT);
	await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), file);
	await page.waitForSelector(".mappa-map-view .mappa-editor .mappa-node", { timeout: 3000 });
	await page.waitForTimeout(500);
	await fit(page);
	return { page, ctx, errors };
}

const ed = (page) => page.evaluate(() => !!window.app.workspace.activeLeaf.view.mappa?.session?.editor);
const fit = async (page) => {
	await page.evaluate(() => window.app.workspace.activeLeaf.view.mappa?.session?.editor?.fit(false));
	await page.waitForTimeout(120);
};
const text = (page, p) => page.evaluate((p) => window.fileText(p), p);
const title = (page) => page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent ?? null);
const hint = (page) => page.evaluate(() => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-hint")?.textContent ?? "");

/** карточки активной вкладки */
const cards = (page) =>
	page.evaluate(() => {
		const c = window.app.workspace.activeLeaf.containerEl;
		return [...c.querySelectorAll(".mappa-viewport > .mappa-stage > .mappa-node")].map((n) => {
			const r = n.getBoundingClientRect();
			return {
				id: Number(n.dataset.id),
				text: n.querySelector(":scope > .mappa-text")?.textContent ?? null,
				echo: n.classList.contains("is-echo"),
				away: n.classList.contains("is-away"),
				tag: n.querySelector(":scope > .mappa-away-tag")?.textContent ?? null,
				places: n.querySelector(":scope > .mappa-places")?.textContent ?? null,
				fold: n.querySelector(":scope > .mappa-fold")?.textContent ?? null,
				selected: n.classList.contains("is-selected"),
				picked: n.classList.contains("is-away-picked"),
				x: r.left + r.width / 2,
				y: r.top + r.height / 2,
				l: r.left,
				r: r.right,
				t: r.top,
				b: r.bottom,
			};
		});
	});
const card = async (page, t, pick = (c) => true) => (await cards(page)).find((c) => c.text === t && pick(c)) ?? null;
async function tap(page, p, what = "") {
	if (!p) throw new Error(`нечего коснуться: ${what}`);
	await page.touchscreen.tap(p.x, p.y);
	await page.waitForTimeout(160);
}
/** точка элемента внутри карточки (значок, свёртка) */
const partOf = (page, id, sel) =>
	page.evaluate(
		([id, sel]) => {
			const n = window.app.workspace.activeLeaf.containerEl.querySelector(`.mappa-stage > .mappa-node[data-id="${id}"]`);
			const e = n?.querySelector(sel);
			if (!e) return null;
			const r = e.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		},
		[id, sel],
	);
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
const buttonStarting = (page, start, scope = "") =>
	page.evaluate(
		([s, sc]) => {
			const b = [...document.querySelectorAll(`${sc} button`)].find((x) => x.textContent.trim().startsWith(s) && x.offsetParent && !x.disabled);
			if (!b) return null;
			const r = b.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: b.textContent.trim() };
		},
		[start, scope],
	);
const tapButton = async (page, label, scope = "") => tap(page, await button(page, label, scope), label);
const sheet = (page) =>
	page.evaluate(() => {
		const s = document.querySelector(".mappa-sheet");
		if (!s) return null;
		return {
			title: s.querySelector(".mappa-sheet-title")?.textContent ?? null,
			labels: [...s.querySelectorAll(".mappa-sheet-label")].map((x) => x.textContent),
			rows: [...s.querySelectorAll(".mappa-place-row")].map((r) => [r.querySelector(".mappa-place-label")?.textContent, r.querySelector(".mappa-place-sub")?.textContent]),
			items: [...s.querySelectorAll(".mappa-sheet-item")].map((b) => b.textContent.trim()),
		};
	});
const waitTitle = (page, t) => page.waitForFunction((t) => window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-title")?.textContent === t, t, { timeout: 3000 }).catch(() => {});
/** точка пустого места карты */
const emptySpot = (page) =>
	page.evaluate(() => {
		const vp = window.app.workspace.activeLeaf.containerEl.querySelector(".mappa-viewport");
		const r = vp.getBoundingClientRect();
		for (let y = r.top + 60; y < r.bottom - 60; y += 24)
			for (let x = r.left + 30; x < r.right - 30; x += 24) {
				const el = document.elementFromPoint(x, y);
				if (el && (el === vp || el.classList.contains("mappa-stage") || el.closest("svg.mappa-links"))) return { x, y };
			}
		return null;
	});
const linkPattern = (page, id) =>
	page.evaluate((id) => {
		const p = [...window.app.workspace.activeLeaf.containerEl.querySelectorAll(".mappa-links path")].find((x) => (x.dataset.ids ?? "").split(",").includes(String(id)));
		return p ? p.dataset.pattern ?? "solid" : null;
	}, id);

for (const [device, theme] of [
	["ipad", "light"],
	["iphone", "dark"],
]) {
	console.log(`P1. 1.4: одна мысль — много мест (${device}, ${theme === "light" ? "светлая" : "тёмная"})`);
	const { page, ctx, errors } = await open(device, theme, SOB);
	check(await ed(page), "«Соборы» открылись картой");

	// ── живой двойник: ветки подлинника под ним ──
	let ar = await card(page, "Арианство");
	check(ar?.echo, "«Арианство» под I Собором — двойник");
	eq(ar?.places, "2", "у двойника — значок мест: мысль стоит в двух местах");
	eq(ar?.fold, "+2", "двойник без своих веток встал свёрнутым: «+2» — ветки подлинника");
	check(!(await cards(page)).some((c) => c.away && ["Сын — творение", "Арий"].includes(c.text)), "пока свёрнут — веток подлинника не видно");
	await tap(page, await partOf(page, ar.id, ".mappa-fold"), "+2");
	await page.waitForTimeout(250);
	let all = await cards(page);
	const son = all.find((c) => c.text === "Сын — творение");
	const ari = all.find((c) => c.text === "Арий");
	ar = all.find((c) => c.text === "Арианство");
	check(son?.away && ari?.away, "развернул — под двойником ветки подлинника из «Ересей», пунктиром");
	eq([son?.tag, ari?.tag], ["Ереси", null], "над первой — ярлычок «Ереси»: откуда они");
	check(son && ar && son.l > ar.r && ari.l > ar.r, "ветки подлинника — справа от двойника, как его ветки");
	eq(await linkPattern(page, son.id), "dash", "линия к ним — пунктиром");
	// у «Несторианства» с III Собора свои ветки — он не свёрнут, ветка подлинника видна после своей
	const nest = all.filter((c) => c.text === "Несторианство");
	eq(nest.map((c) => c.places), ["3", "3"], "«Несторианство» стоит в трёх местах: подлинник и два двойника");
	const bog = all.find((c) => c.text === "Богородица");
	const two = all.filter((c) => c.text === "Две личности во Христе");
	check(!!bog && !bog.away && two.length === 1 && two[0].away && two[0].y > bog.y, "у двойника со своей веткой ветка подлинника видна сразу, ниже своей");
	await page.screenshot({ path: path.join(out, `P1-away-${device}-${theme}.png`) });

	// касание ветки подлинника: выбрать → ещё касание — туда
	await tap(page, ari, "Арий");
	eq((await card(page, "Арий"))?.picked, true, "касание ветки подлинника — она отмечена");
	check((await hint(page)).startsWith("Ветка из «Ереси»"), `подсказка: ветка из «Ересей», править там (${await hint(page)})`);
	const why = await buttonStarting(page, "→ туда", ".mappa-map-view");
	eq(why?.text ?? null, "→ туда: Ереси", "кнопка «→ туда: Ереси»");
	await tap(page, await card(page, "Арий"), "Арий ещё раз");
	await waitTitle(page, "Ереси");
	await page.waitForTimeout(400);
	eq([await title(page), (await cards(page)).find((c) => c.selected)?.text ?? null], ["Ереси", "Арий"], "ещё касание — в «Ереси», «Арий» выбран");

	// ── «Где ещё» у подлинника ──
	await fit(page);
	const orig = await card(page, "Арианство");
	eq([orig?.echo, orig?.places], [false, "2"], "у подлинника тоже значок: мысль в двух местах");
	await tap(page, await partOf(page, orig.id, ".mappa-places"), "значок мест");
	await page.waitForSelector(".mappa-sheet .mappa-place-row", { timeout: 2000 }).catch(() => {});
	await page.waitForTimeout(300);
	let sh = await sheet(page);
	eq(sh?.title, "Где ещё · Арианство", "касание значка — лист «Где ещё»");
	eq(
		sh?.rows.slice(0, 2),
		[
			["Ереси › Арианство", "подлинник · здесь"],
			["Вселенские Соборы › I Вселенский Собор (325 г.) › Арианство", "двойник"],
		],
		"в листе — все места мысли: подлинник здесь и двойник под I Собором",
	);
	eq(sh?.rows.slice(2), [["Арий", "заметка со ссылкой"]], "и заметка, что ссылается на мысль");
	check(sh?.items.includes("Показать ветки отовсюду"), "кнопка «Показать ветки отовсюду»");
	await page.screenshot({ path: path.join(out, `P1-where-${device}-${theme}.png`) });
	// строка двойника — туда
	await tap(page, await buttonStarting(page, "Вселенские Соборы › I", ".mappa-sheet"), "строка двойника");
	await waitTitle(page, "Вселенские Соборы");
	await page.waitForTimeout(400);
	eq([await title(page), (await cards(page)).find((c) => c.selected)?.text ?? null], ["Вселенские Соборы", "Арианство"], "строка двойника — в «Соборы», двойник выбран");

	// ── «Ветки отовсюду» у подлинника «Несторианства» ──
	await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), HER);
	await waitTitle(page, "Ереси");
	await page.waitForTimeout(400);
	await fit(page);
	// карта открылась, как её оставили, — с выбранной карточкой; уголок выбранной на мелкой карте закрыл бы значок
	await tap(page, await emptySpot(page), "пустое место");
	await page.waitForTimeout(300);
	const nOrig = await card(page, "Несторианство");
	await tap(page, await partOf(page, nOrig.id, ".mappa-places"), "значок мест");
	await page.waitForSelector(".mappa-sheet .mappa-place-row", { timeout: 2000 }).catch(() => {});
	await page.screenshot({ path: path.join(out, `P1-nest-${device}-${theme}.png`) });
	await tapButton(page, "Показать ветки отовсюду", ".mappa-sheet");
	await page.waitForTimeout(900);
	check((await text(page, HER)).includes("\t- Несторианство %%@отовсюду%% ^nest01"), "«отовсюду» записано пометкой у подлинника");
	eq((await sheet(page))?.items.includes("Ветки отовсюду: видны"), true, "в листе — «Ветки отовсюду: видны»");
	await tapButton(page, "Закрыть", ".mappa-sheet");
	await fit(page);
	all = await cards(page);
	const bog2 = all.find((c) => c.text === "Богородица");
	check(bog2?.away, "у подлинника — ветка двойника «Богородица» из «Соборов»");
	eq(bog2?.tag, "Вселенские Соборы › III Вселенский Собор (431 г.)", "ярлычок — откуда: «Вселенские Соборы › III Вселенский Собор (431 г.)»");
	await page.screenshot({ path: path.join(out, `P1-everywhere-${device}-${theme}.png`) });

	// ── «Такая мысль уже есть»: написал «Монофизитство» под IV Собором — сделать двойником ──
	await page.evaluate(async (f) => window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(f)), SOB);
	await waitTitle(page, "Вселенские Соборы");
	await page.waitForTimeout(400);
	await fit(page);
	await tap(page, await card(page, "IV Вселенский Собор (451 г.)"), "IV Собор");
	await tapButton(page, "+ Ветка");
	await page.waitForTimeout(150);
	await page.keyboard.type("Монофизитство");
	await tapButton(page, "Готово");
	await page.waitForTimeout(400);
	const offer = await buttonStarting(page, "«Монофизитство» уже есть", ".mappa-map-view");
	eq(offer?.text ?? null, "«Монофизитство» уже есть: Ереси — сделать двойником", "дописал мысль, что уже есть в «Ересях», — предложение сделать двойником");
	await tap(page, offer, "сделать двойником");
	await page.waitForTimeout(1200);
	const mid = /\t- Монофизитство \^([a-z][a-z0-9]{5})/.exec(await text(page, HER))?.[1] ?? null;
	check(!!mid, "у «Монофизитства» в «Ересях» появился id");
	check((await text(page, SOB)).includes(`\t\t- [[Ереси#^${mid}|Монофизитство]]`), "карточка стала двойником: [[Ереси#^id|Монофизитство]]");
	const mono = await card(page, "Монофизитство");
	eq([mono?.echo, mono?.fold, mono?.places], [true, "+1", "2"], "двойник, свёрнут «+1», мест — два");
	// отмена — снова просто мысль
	await tapButton(page, "Отменить");
	await page.waitForTimeout(700);
	check((await text(page, SOB)).includes("\t\t- Монофизитство\n"), "«Отменить» — снова просто мысль");
	// «✕» — не предлагать больше
	await tap(page, await card(page, "Монофизитство"), "Монофизитство");
	await tap(page, await card(page, "Монофизитство"), "править");
	await page.keyboard.press("End");
	await page.keyboard.type(" ");
	await page.keyboard.press("Backspace");
	await page.keyboard.type("!");
	await tapButton(page, "Готово");
	await page.waitForTimeout(300);
	check(!(await buttonStarting(page, "«Монофизитство", ".mappa-map-view")), "с другим текстом («Монофизитство!») — не предлагает");

	// ── «Это она же» в «Связать…» ──
	await tap(page, await card(page, "Богородица"), "Богородица");
	await tapButton(page, "⋯");
	await page.waitForSelector(".mappa-sheet");
	await tapButton(page, "Связать…", ".mappa-sheet");
	await page.waitForSelector(".mappa-picker .suggestion-item");
	await page.fill(".mappa-picker .prompt-input", "одна природа");
	await page.waitForTimeout(80);
	await page.click(".mappa-picker .suggestion-item");
	await page.waitForSelector(".mappa-sheet .mappa-sheet-attach", { timeout: 3000 }).catch(() => {});
	await page.waitForTimeout(150);
	eq(
		await page.evaluate(() => [...document.querySelectorAll(".mappa-sheet-attach .mappa-btn")].map((b) => b.textContent)),
		["Двойником", "Нитью", "Это она же"],
		"«Связать…»: ещё и «Это она же»",
	);
	await tapButton(page, "Это она же", ".mappa-sheet");
	await page.waitForTimeout(1200);
	const pid = /\t\t- Одна природа \^([a-z][a-z0-9]{5})/.exec(await text(page, HER))?.[1] ?? null;
	check((await text(page, SOB)).includes(`\t\t\t- [[Ереси#^${pid}|Одна природа]]`), "«Богородица» стала двойником «Одной природы» — на своём месте");
	eq((await card(page, "Одна природа"))?.echo, true, "и на карте — двойник");
	await tapButton(page, "Отменить");
	await page.waitForTimeout(600);

	eq(errors, [], "без ошибок в консоли");
	await ctx.close();
}

await browser.close();
console.log(`\nодна мысль — много мест: проверок пройдено: ${passed}, не прошло: ${failures.length}`);
if (failures.length) process.exit(1);
