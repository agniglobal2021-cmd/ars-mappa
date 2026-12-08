// Стенд скорости (0.9): большая карта (500+ карточек) — сколько стоит открыть, сдвинуть, щипнуть, выбрать.
// С 0.10 — и большая доска: десять древ живыми окнами, окна заметок, записки.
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
// доска (0.10): десять древ живыми окнами, шесть окон заметок, двенадцать записок — открыть, сдвиг, щипок, уголок
function boardVault() {
	const v = {};
	const words = ["огонь", "вода", "воздух", "земля", "сера", "ртуть", "соль", "дух", "душа", "тело"];
	const lines = ["%% доска %%", "- Большая доска %%@0,0 размер:заголовок%%"];
	for (let i = 0; i < 10; i++) {
		const name = `Древо ${i + 1}`;
		const t = ["%% карта %%", `- ${name}`];
		for (let a = 0; a < 5; a++) {
			t.push(`\t- ${words[(i + a) % 10]} ${a + 1}`);
			for (let b = 0; b < 8; b++) t.push(`\t\t- мысль ${a + 1}.${b + 1} — ${words[(i + a + b) % 10]}`);
		}
		v[`03 Resources/Карты/${name}.md`] = t.join("\n") + "\n";
		lines.push(`- ![[${name}]] %%@${(i % 4) * 520 - 780},${Math.floor(i / 4) * 380 - 380}%%`);
	}
	for (let i = 0; i < 6; i++) {
		v[`Заметка ${i + 1}.md`] = `# Заметка ${i + 1}\n\n- [ ] дело ${i + 1}\n- [x] сделано\n\nТекст заметки ${i + 1}, ${words[i]} и ${words[i + 2]}.\n`;
		lines.push(`- ![[Заметка ${i + 1}]] %%@${(i % 3) * 320 - 320},${760 + Math.floor(i / 3) * 220}%%`);
	}
	for (let i = 0; i < 12; i++) lines.push(`- Записка ${i + 1}: ${words[i % 10]} и ${words[(i + 5) % 10]} %%@${(i % 6) * 260 - 650},${-640 - Math.floor(i / 6) * 90}${i % 3 === 0 ? " цвет:охра" : ""}%%`);
	v["03 Resources/Карты/Большая доска.md"] = lines.join("\n") + "\n";
	return v;
}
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
	await page.evaluate((v) => window.boot(v), boardVault());
	const open = await page.evaluate(async (p) => {
		const t0 = performance.now();
		await window.plugin.openMapTab(window.app.vault.getAbstractFileByPath(p));
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		return performance.now() - t0;
	}, "03 Resources/Карты/Большая доска.md");
	await page.waitForTimeout(600);
	const r = await page.evaluate(async () => {
		const e = window.app.workspace.activeLeaf.view.mappa.session.editor;
		const v = document.querySelector(".mappa-map-view .mappa-sch-viewport");
		const items = v.querySelectorAll(":scope > .mappa-stage > .mappa-sch-node").length;
		const cards = v.querySelectorAll(".mappa-figure.is-bare .mappa-node").length;
		const frame = () => new Promise((res) => requestAnimationFrame(res));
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
		const pinch = await run(60, (i) => e.zoomAt(v.clientWidth / 2, v.clientHeight / 2, e.scale * (i < 30 ? 1.03 : 0.97)));
		// уголок у древа: шаг растягивания (новый размер, раскладка, карта в окне вписывается)
		const id = e.doc.root.children[1].id;
		e.setMode("select");
		e.select(id);
		const r0 = e.canvas.rectOf(id);
		e.canvas.beginMove();
		e.resizing = { id, pid: 1, x0: 0, y0: 0, left: r0.x - e.canvas.originX, top: r0.y - e.canvas.originY, w0: r0.w, h0: r0.h, mode: "wh", snap: e.doc.clone(), moved: true, last: null, frame: null };
		const resize = await run(30, (i) => {
			e.resizing.last = { x: i * 4, y: i * 3 };
			e.resizeStep();
		});
		e.resizeEnd(true);
		return { items, cards, pan, pinch, resize };
	});
	console.log(
		`доска ${name}${throttle > 1 ? ` ×${throttle}` : ""}: элементов ${r.items}, карточек в окнах ${r.cards}; открыть ${open.toFixed(0)} мс; сдвиг кадр ${r.pan.median.toFixed(1)}/${r.pan.p95.toFixed(1)} мс; щипок кадр ${r.pinch.median.toFixed(1)}/${r.pinch.p95.toFixed(1)} мс; уголок кадр ${r.resize.median.toFixed(1)}/${r.resize.p95.toFixed(1)} мс`,
	);
	await ctx.close();
}
await browser.close();
