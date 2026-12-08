// Стенд скорости (0.9): большая карта (500+ карточек) — сколько стоит открыть, сдвинуть, щипнуть, выбрать.
// Запуск: node test/e2e/perf.mjs [throttle] — throttle замедляет процессор (4 — примерно телефон).
// Печатает времена; в обычный прогон тестов не входит: время на разных машинах разное.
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
const appUrl = pathToFileURL(path.join(here, "app/page.html")).href;
const throttle = Number(process.argv[2] ?? 1) || 1;

// 8 веток × 6 × 10 = 536 карточек, у части — стили и пояснения, как на живой карте
function bigMap() {
	const lines = ["%% карта %%", "- Большая карта"];
	const words = ["огонь", "вода", "воздух", "земля", "сера", "ртуть", "соль", "дух", "душа", "тело"];
	for (let a = 0; a < 8; a++) {
		lines.push(`\t- Ветка ${a + 1} — ${words[a]}${a % 3 === 0 ? " %%@стиль:Раздел%%" : ""}`);
		for (let b = 0; b < 6; b++) {
			lines.push(`\t\t- Мысль ${a + 1}.${b + 1} о том, что ${words[(a + b) % 10]} связано с ${words[(a + b + 3) % 10]}`);
			if (b === 0) lines.push(`\t\t\t- Почему так? Потому что всё связано %%@пояснение%%`);
			for (let c = 0; c < 10; c++) lines.push(`\t\t\t- ${words[(a + b + c) % 10]} ${a + 1}.${b + 1}.${c + 1}${c % 4 === 0 ? " — **важно**" : ""}`);
		}
	}
	return lines.join("\n") + "\n";
}

const MAP = "03 Resources/Карты/Большая карта.md";
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true });
for (const [name, d] of [
	["ipad", { viewport: { width: 1180, height: 820 }, body: "is-mobile is-tablet" }],
	["iphone", { viewport: { width: 390, height: 844 }, body: "is-mobile is-phone" }],
]) {
	const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	if (throttle > 1) {
		const cdp = await ctx.newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
	}
	await page.goto(appUrl);
	await page.evaluate(([cls]) => (document.body.className = cls), [`theme-dark ${d.body}`]);
	await page.evaluate((v) => window.boot(v), { [MAP]: bigMap() });
	const open = await page.evaluate(async (p) => {
		const t0 = performance.now();
		await window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p));
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		return performance.now() - t0;
	}, MAP);
	const r = await page.evaluate(async () => {
		const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
		const nodes = document.querySelectorAll(".mappa-map-view .mappa-node").length;
		const frame = () => new Promise((res) => requestAnimationFrame(res));
		// кадр за кадром: сколько уходит на сдвиг и щипок (с отрисовкой)
		const run = async (n, step) => {
			const times = [];
			let last = performance.now();
			for (let i = 0; i < n; i++) {
				step(i);
				await frame();
				const now = performance.now();
				times.push(now - last);
				last = now;
			}
			times.sort((a, b) => a - b);
			return { median: times[Math.floor(n / 2)], p95: times[Math.floor(n * 0.95)] };
		};
		e.fit(false);
		const pan = await run(60, (i) => {
			e.tx += i % 2 ? 7 : -7;
			e.ty += 3;
			e.applyTransform();
		});
		const v = document.querySelector(".mappa-map-view .mappa-viewport");
		const pinch = await run(60, (i) => e.zoomAt(v.clientWidth / 2, v.clientHeight / 2, e.scale * (i < 30 ? 1.03 : 0.97)));
		// выбрать карточку — панель, «+», фокус ветки
		const all = [...document.querySelectorAll(".mappa-map-view .mappa-node")];
		const t1 = performance.now();
		for (let i = 0; i < 20; i++) e.select(e.doc.byPath([i % 8, i % 6]));
		await frame();
		const select = (performance.now() - t1) / 20;
		// правка одной мысли: пересчёт раскладки
		const t2 = performance.now();
		for (let i = 0; i < 5; i++) {
			const n = e.doc.byPath([1, 1, i]);
			n.text = n.text + " и ещё";
			e.changed?.();
			e.relayoutKeeping?.(n);
		}
		await frame();
		const relayout = (performance.now() - t2) / 5;
		return { nodes, total: all.length, pan, pinch, select, relayout };
	});
	console.log(
		`${name}${throttle > 1 ? ` ×${throttle}` : ""}: карточек ${r.nodes}; открыть ${open.toFixed(0)} мс; сдвиг кадр ${r.pan.median.toFixed(1)}/${r.pan.p95.toFixed(1)} мс; щипок кадр ${r.pinch.median.toFixed(1)}/${r.pinch.p95.toFixed(1)} мс; выбрать ${r.select.toFixed(1)} мс; правка+раскладка ${r.relayout.toFixed(1)} мс`,
	);
	await ctx.close();
}
await browser.close();
