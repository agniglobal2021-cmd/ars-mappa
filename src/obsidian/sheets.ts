// Рукописные листы (0.11) в хранилище: какие SVG — листы Mappa, чтение, запись со слиянием,
// новый лист в папку вложений, лист во весь экран (окно поверх) и вид окна для карты и доски.

import { Modal, Notice, TFile, normalizePath } from "obsidian";
import { sanitizeFileName } from "../core/inline";
import { Sheet, isSheetText, mergeSheets, newSheet, parseSheet, serializeSheet } from "../core/sheet";
import { DEFAULT_SHEET_PREFS, SheetEditor, SheetEditorHost, SheetPrefs, sheetSvg } from "../core/sheetEditor";
import type MappaPlugin from "../main";
import type { WindowView } from "./attach";

const sameShape = (a: Sheet, b: Sheet) => a.w === b.w && a.h === b.h && a.strokes.length === b.strokes.length && a.strokes.every((s, i) => s === b.strokes[i]);

export class Sheets {
	/** SVG, которые уже проверяли в этот запуск */
	private sniffed = new Set<string>();
	/** прочитанные листы: не разбирать файл заново, пока его не меняли */
	private cache = new Map<string, { mtime: number; size: number; sheet: Sheet }>();
	/** что Mappa сама только что записала в файл: своё изменение — не «правка снаружи» */
	private written = new Map<string, string>();
	/** листы, открытые во весь экран */
	private openNow = new Map<string, SheetModal>();

	constructor(private readonly plugin: MappaPlugin) {}

	/** известные листы: путь → размер; помнится в настройках, чтобы окно сразу было нужной пропорции */
	private get known(): Record<string, [number, number]> {
		return this.plugin.settings.sheets;
	}

	/** размер листа; null — это не лист (или ещё не знаем: узнаем, и окна перерисуются) */
	sizeOf(f: TFile): { w: number; h: number } | null {
		if (f.extension.toLowerCase() !== "svg") return null;
		const k = this.known[f.path];
		if (k) return { w: k[0], h: k[1] };
		this.sniff(f);
		return null;
	}

	isSheet(f: TFile): boolean {
		return f.extension.toLowerCase() === "svg" && !!this.known[f.path];
	}

	/** незнакомый SVG: заглянуть в начало файла; лист — запомнить и показать окном */
	private sniff(f: TFile) {
		if (this.sniffed.has(f.path)) return;
		this.sniffed.add(f.path);
		void this.plugin.app.vault.cachedRead(f).then(
			(text) => {
				if (!isSheetText(text)) return;
				const s = parseSheet(text);
				if (!s) return;
				this.remember(f.path, s);
				this.plugin.embedsChanged(f.path, true);
			},
			() => undefined,
		);
	}

	private remember(path: string, s: Sheet) {
		const was = this.known[path];
		if (was && was[0] === s.w && was[1] === s.h) return;
		const grew = !!was;
		this.known[path] = [s.w, s.h];
		this.plugin.saveSettingsSoon();
		// лист стал больше — окна другой пропорции
		if (grew) this.plugin.embedsChanged(path, true);
	}

	/** файл переименовали или убрали */
	moved(oldPath: string, newPath: string | null) {
		const k = this.known[oldPath];
		this.cache.delete(oldPath);
		this.sniffed.delete(oldPath);
		if (!k) return;
		delete this.known[oldPath];
		if (newPath && newPath.toLowerCase().endsWith(".svg")) this.known[newPath] = k;
		this.plugin.saveSettingsSoon();
	}

	async read(f: TFile): Promise<Sheet | null> {
		const c = this.cache.get(f.path);
		if (c && c.mtime === f.stat.mtime && c.size === f.stat.size) return c.sheet;
		const s = parseSheet(await this.plugin.app.vault.cachedRead(f));
		if (s) {
			this.cache.set(f.path, { mtime: f.stat.mtime, size: f.stat.size, sheet: s });
			this.remember(f.path, s);
		}
		return s;
	}

	/** записать лист. Файл поменяли с тех пор, как его знали (base), — слить по штрихам; вернуть, что записано */
	async write(f: TFile, ours: Sheet, base: Sheet): Promise<Sheet> {
		let result = ours;
		await this.plugin.app.vault.process(f, (text) => {
			const theirs = parseSheet(text);
			result = theirs ? mergeSheets(base, ours, theirs) : ours;
			const out = serializeSheet(result);
			this.written.set(f.path, out);
			return out;
		});
		this.cache.delete(f.path);
		this.remember(f.path, result);
		return result;
	}

	/** файл листа поменялся: окно во весь экран, если открыто, сливает правку снаружи */
	async changed(f: TFile) {
		const open = this.openNow.get(f.path);
		if (!open) return;
		const text = await this.plugin.app.vault.read(f);
		if (this.written.get(f.path) === text) return;
		const theirs = parseSheet(text);
		if (theirs) open.external(theirs);
	}

	/** новый пустой лист в папке вложений: «<заметка> — лист 1.svg»; текст ссылки для ![[…]] */
	async create(sourcePath: string): Promise<string | null> {
		const app = this.plugin.app;
		const src = app.vault.getAbstractFileByPath(sourcePath);
		const stem = sanitizeFileName(`${src instanceof TFile ? src.basename : "Лист"} — лист`).trim() || "Лист";
		let path = "";
		for (let i = 1; i < 500 && !path; i++) {
			const name = `${stem} ${i}.svg`;
			let p = name;
			try {
				p = await app.fileManager.getAvailablePathForAttachment(name, sourcePath);
			} catch {
				p = app.vault.getAbstractFileByPath(name) ? "" : name;
			}
			// имя занято — Obsidian предложит «… 1 1.svg»: берём следующий номер
			if (p && (p === name || p.endsWith(`/${name}`))) path = p;
		}
		if (!path) return null;
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir) await this.plugin.ensureFolder(dir);
		const sheet = newSheet();
		const f = await app.vault.create(normalizePath(path), serializeSheet(sheet));
		this.sniffed.add(f.path);
		this.remember(f.path, sheet);
		return this.plugin.attacher.linktext(f, sourcePath);
	}

	/** лист во весь экран: Pencil рисует, палец двигает */
	async openEditor(target: string, sourcePath: string) {
		const f = this.plugin.attacher.resolve(target, sourcePath);
		if (!f) return void new Notice("Mappa: такого листа нет");
		const was = this.openNow.get(f.path);
		if (was) return;
		const sheet = await this.read(f);
		if (!sheet) return void new Notice("Mappa: это не рукописный лист");
		new SheetModal(this.plugin, f, sheet).open();
	}

	opened(path: string, m: SheetModal | null) {
		if (m) this.openNow.set(path, m);
		else this.openNow.delete(path);
	}

	get prefs(): SheetPrefs {
		return { ...DEFAULT_SHEET_PREFS, ...this.plugin.settings.sheetPrefs, size: { ...DEFAULT_SHEET_PREFS.size, ...this.plugin.settings.sheetPrefs?.size } };
	}

	savePrefs(p: SheetPrefs) {
		this.plugin.settings.sheetPrefs = p;
		this.plugin.saveSettingsSoon();
	}

	/** вид окна: лист на карте, схеме и доске — рисунком, пигментами темы */
	view(): WindowView {
		return {
			id: "sheet",
			accepts: (f) => this.isSheet(f),
			mount: (el, f) => {
				let alive = true;
				let shown: Sheet | null = null;
				el.classList.add("mappa-sk-body");
				const draw = async () => {
					const s = await this.read(f);
					if (!alive || !s || s === shown) return;
					shown = s;
					el.replaceChildren(sheetSvg(el.ownerDocument, s));
					if (!s.strokes.length) el.appendChild(el.ownerDocument.createElement("span")).className = "mappa-sk-empty";
				};
				void draw();
				return {
					refresh: () => void draw(),
					destroy: () => {
						alive = false;
					},
				};
			},
		};
	}
}

/** лист во весь экран — окно поверх Obsidian */
export class SheetModal extends Modal {
	/** всё своё — в одном поле: имена не должны совпасть со служебными у окна Obsidian */
	private readonly mappa: { plugin: MappaPlugin; file: TFile; sheet: Sheet; base: Sheet; editor: SheetEditor | null; chain: Promise<void> };

	constructor(plugin: MappaPlugin, file: TFile, sheet: Sheet) {
		super(plugin.app);
		this.mappa = { plugin, file, sheet, base: sheet, editor: null, chain: Promise.resolve() };
	}

	onOpen() {
		const m = this.mappa;
		this.modalEl.addClass("mappa-sk-modal");
		this.containerEl.addClass("mappa-sk-container");
		m.plugin.sheets.opened(m.file.path, this);
		const host: SheetEditorHost = {
			title: m.file.basename,
			prefs: m.plugin.sheets.prefs,
			savePrefs: (p) => m.plugin.sheets.savePrefs(p),
			save: (s) => this.save(s),
			onDone: () => this.close(),
		};
		m.editor = new SheetEditor(this.contentEl, m.sheet, host);
	}

	/** записи — по одной: каждая сливается с тем, что в файле */
	private save(s: Sheet) {
		const m = this.mappa;
		m.chain = m.chain
			.then(async () => {
				const written = await m.plugin.sheets.write(m.file, s, m.base);
				m.base = written;
				// в файле были чужие штрихи — показать их
				if (!sameShape(written, s) && m.editor && m.editor.current === s) m.editor.replace(written);
			})
			.catch((err) => m.plugin.reportError("лист не записался", err));
	}

	/** файл поменяли снаружи (другое устройство): слить с тем, что на экране */
	external(theirs: Sheet) {
		const m = this.mappa;
		const ed = m.editor;
		if (!ed) return;
		const merged = mergeSheets(m.base, ed.current, theirs);
		m.base = theirs;
		ed.replace(merged);
		if (!sameShape(merged, theirs)) this.save(merged);
	}

	onClose() {
		const m = this.mappa;
		m.editor?.destroy();
		m.editor = null;
		this.contentEl.empty();
		void m.chain.then(() => m.plugin.sheets.opened(m.file.path, null));
	}
}
