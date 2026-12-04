// Полка дашборда «Карты» (0.6.3): обложки, закрепление и коллекции — свойства заметок с картами.
// Пишем через processFrontMatter Obsidian: свойства остаются обычным YAML, читаются базой и без плагина.

import { App, Modal, Notice, TFile } from "obsidian";
import { BoardItem, collectionsOf } from "../core/board";
import { sanitizeFileName } from "../core/inline";
import { PROP_COLLECTIONS, PROP_COVER, PROP_PINNED, collectionKey } from "../core/props";
import type MappaPlugin from "../main";
import { shrinkImage } from "./attach";

/** обложка — не больше 800 точек по длинной стороне, как обложки книг в Читальне */
export const COVER_MAX_SIDE = 800;

function asList(v: unknown): string[] {
	if (Array.isArray(v)) return v.map((x) => String(x));
	if (typeof v === "string" && v.trim()) return [v];
	return [];
}

export class Shelf {
	constructor(private readonly plugin: MappaPlugin) {}

	private get app(): App {
		return this.plugin.app;
	}

	fileOf(item: BoardItem): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(item.key.replace(/#\d+$/, ""));
		return f instanceof TFile ? f : null;
	}

	async setPinned(file: TFile, on: boolean) {
		await this.app.fileManager.processFrontMatter(file, (fm) => {
			if (on) fm[PROP_PINNED] = true;
			else delete fm[PROP_PINNED];
		});
	}

	/** поменять коллекции заметки; пусто — свойство убирается */
	async editCollections(file: TFile, fn: (list: string[]) => string[]) {
		await this.app.fileManager.processFrontMatter(file, (fm) => {
			const before = asList(fm[PROP_COLLECTIONS]);
			const seen = new Set<string>();
			const next = fn(before).filter((c) => {
				const k = collectionKey(c);
				if (!k || seen.has(k)) return false;
				seen.add(k);
				return true;
			});
			if (next.length) fm[PROP_COLLECTIONS] = next;
			else delete fm[PROP_COLLECTIONS];
		});
	}

	addTo(file: TFile, name: string) {
		return this.editCollections(file, (l) => (l.some((c) => collectionKey(c) === collectionKey(name)) ? l : [...l, name.trim()]));
	}

	removeFrom(file: TFile, name: string) {
		return this.editCollections(file, (l) => l.filter((c) => collectionKey(c) !== collectionKey(name)));
	}

	/** переименовать во всех заметках; совпавшее имя — коллекции сливаются */
	async rename(items: BoardItem[], from: string, to: string) {
		const files = this.filesIn(items, from);
		for (const f of files) await this.editCollections(f, (l) => l.map((c) => (collectionKey(c) === collectionKey(from) ? to.trim() : c)));
		return files.length;
	}

	/** удалить коллекцию: карты остаются, пропадает только слово в свойствах */
	async remove(items: BoardItem[], name: string) {
		const files = this.filesIn(items, name);
		for (const f of files) await this.removeFrom(f, name);
		return files.length;
	}

	/** заметки карт коллекции (каждая один раз) */
	filesIn(items: BoardItem[], name: string): TFile[] {
		const out = new Map<string, TFile>();
		for (const i of items) {
			if (!(i.collections ?? []).some((c) => collectionKey(c) === collectionKey(name))) continue;
			const f = this.fileOf(i);
			if (f) out.set(f.path, f);
		}
		return [...out.values()];
	}

	/** «Обложка…»: картинка из «Фото» или «Файлов» → «Имя (обложка).jpg» в папке вложений, свойство обложка */
	pickCover(file: TFile) {
		const d = document;
		d.querySelectorAll("input.mappa-cover-picker").forEach((x) => x.remove());
		const input = d.createElement("input");
		input.type = "file";
		input.accept = "image/*";
		input.className = "mappa-cover-picker";
		input.setAttribute("aria-hidden", "true");
		input.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
		d.body.appendChild(input);
		const done = () => window.setTimeout(() => input.remove(), 0);
		input.addEventListener("change", () => {
			const picked = input.files?.[0];
			done();
			if (!picked) return;
			void this.saveCover(file, picked).catch((err) => this.plugin.reportError("обложка не сохранилась", err));
		});
		input.addEventListener("cancel", done);
		input.click();
	}

	async saveCover(file: TFile, picked: Blob & { name?: string }) {
		const fit = await shrinkImage(picked, COVER_MAX_SIDE, 0);
		const name = `${sanitizeFileName(file.basename).trim() || "Карта"} (обложка).${fit.ext}`;
		let path = name;
		try {
			path = await this.app.fileManager.getAvailablePathForAttachment(name, file.path);
		} catch {
			/* в корень */
		}
		// новая обложка заменяет старую на месте, а не копится «… 1.jpg»
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		const want = dir ? `${dir}/${name}` : name;
		if (dir) await this.plugin.ensureFolder(dir);
		const old = this.app.vault.getAbstractFileByPath(want);
		let img: TFile;
		if (old instanceof TFile) {
			await this.app.vault.modifyBinary(old, fit.data);
			img = old;
		} else img = await this.app.vault.createBinary(want, fit.data);
		const link = this.plugin.attacher.linktext(img, file.path);
		await this.app.fileManager.processFrontMatter(file, (fm) => {
			fm[PROP_COVER] = `[[${link}]]`;
		});
		this.plugin.refreshBoards();
		new Notice(`Mappa: обложка «${file.basename}» — ${img.path}`);
	}

	/** «Убрать обложку»: свойство уходит, картинка остаётся в папке вложений */
	async removeCover(file: TFile) {
		await this.app.fileManager.processFrontMatter(file, (fm) => {
			delete fm[PROP_COVER];
		});
	}

	// ── окна ──

	/** «＋ Коллекция»: имя и карты галочками */
	newCollection(items: BoardItem[], onDone?: (name: string) => void) {
		new CollectModal(this.app, {
			title: "Новая коллекция",
			name: { value: "", placeholder: "Название коллекции" },
			items: this.rows(items, () => false),
			note: "Коллекция — свойство «коллекции» у заметок с картами. Одна карта может быть в нескольких.",
			ok: "Создать",
			onOk: async (name, keys) => {
				if (!name) return "Напиши название";
				if (!keys.length) return "Отметь хотя бы одну карту: пустых коллекций не бывает";
				for (const f of this.filesOf(items, keys)) await this.addTo(f, name);
				onDone?.(name);
				return null;
			},
		}).open();
	}

	/** «Добавить карты» на странице коллекции */
	addMaps(items: BoardItem[], name: string) {
		const inIt = (i: BoardItem) => (i.collections ?? []).some((c) => collectionKey(c) === collectionKey(name));
		new CollectModal(this.app, {
			title: `Карты в «${name}»`,
			items: this.rows(items, inIt),
			note: "Сними галочку — карта уйдёт из коллекции (сама карта останется).",
			ok: "Готово",
			onOk: async (_n, keys) => {
				const want = new Set(keys);
				for (const i of items) {
					const f = this.fileOf(i);
					if (!f) continue;
					if (want.has(i.key) && !inIt(i)) await this.addTo(f, name);
					else if (!want.has(i.key) && inIt(i)) await this.removeFrom(f, name);
				}
				return null;
			},
		}).open();
	}

	/** «В коллекцию…» из меню миниатюры: коллекции галочками и новая */
	chooseFor(items: BoardItem[], item: BoardItem) {
		const file = this.fileOf(item);
		if (!file) return;
		const cols = collectionsOf(items);
		const has = (key: string) => (item.collections ?? []).some((c) => collectionKey(c) === key);
		new CollectModal(this.app, {
			title: `«${item.title}» в коллекции`,
			name: { value: "", placeholder: "Новая коллекция — можно пусто" },
			items: cols.map((c) => ({ key: c.key, label: c.name, sub: `${c.items.length}`, checked: has(c.key) })),
			note: cols.length ? "Отметь коллекции или напиши новую." : "Коллекций пока нет — напиши название новой.",
			ok: "Готово",
			onOk: async (name, keys) => {
				const want = new Set(keys);
				await this.editCollections(file, (list) => {
					let next = list.filter((c) => want.has(collectionKey(c)));
					for (const c of cols) if (want.has(c.key) && !next.some((x) => collectionKey(x) === c.key)) next.push(c.name);
					if (name) next = [...next, name];
					return next;
				});
				return null;
			},
		}).open();
	}

	renameAsk(items: BoardItem[], name: string, onDone?: (to: string) => void) {
		new CollectModal(this.app, {
			title: `Переименовать «${name}»`,
			name: { value: name, placeholder: "Новое название" },
			note: "Имя поменяется у всех карт коллекции. Совпадёт с другой коллекцией — они станут одной.",
			ok: "Переименовать",
			onOk: async (to) => {
				if (!to) return "Напиши название";
				await this.rename(items, name, to);
				onDone?.(to);
				return null;
			},
		}).open();
	}

	removeAsk(items: BoardItem[], name: string, onDone?: () => void) {
		const n = this.filesIn(items, name).length;
		new CollectModal(this.app, {
			title: `Удалить коллекцию «${name}»?`,
			note: `Карты останутся на месте — у ${n} ${n === 1 ? "заметки" : "заметок"} из свойства «коллекции» уйдёт только это название.`,
			ok: "Удалить коллекцию",
			danger: true,
			onOk: async () => {
				await this.remove(items, name);
				onDone?.();
				return null;
			},
		}).open();
	}

	private rows(items: BoardItem[], checked: (i: BoardItem) => boolean): CollectRow[] {
		return [...items]
			.sort((a, b) => a.title.localeCompare(b.title, "ru"))
			.map((i) => ({ key: i.key, label: i.title, sub: i.note !== i.title ? i.note : "", checked: checked(i) }));
	}

	private filesOf(items: BoardItem[], keys: string[]): TFile[] {
		const want = new Set(keys);
		const out = new Map<string, TFile>();
		for (const i of items) {
			if (!want.has(i.key)) continue;
			const f = this.fileOf(i);
			if (f) out.set(f.path, f);
		}
		return [...out.values()];
	}
}

interface CollectRow {
	key: string;
	label: string;
	sub: string;
	checked: boolean;
}

interface CollectOptions {
	title: string;
	name?: { value: string; placeholder: string };
	items?: CollectRow[];
	note?: string;
	ok: string;
	danger?: boolean;
	/** вернуть текст ошибки (окно остаётся) или null — готово */
	onOk(name: string, keys: string[]): Promise<string | null>;
}

/** окно коллекции: имя, карты галочками, кнопки — всё крупное, под палец */
class CollectModal extends Modal {
	private readonly mappa: { o: CollectOptions; busy: boolean };

	constructor(app: App, o: CollectOptions) {
		super(app);
		this.mappa = { o, busy: false };
	}

	onOpen() {
		const o = this.mappa.o;
		this.modalEl.addClass("mappa-collect-modal");
		this.titleEl.setText(o.title);
		const box = this.contentEl.createDiv({ cls: "mappa-collect" });
		let input: HTMLInputElement | null = null;
		if (o.name) {
			input = box.createEl("input", { cls: "mappa-collect-name", type: "text" });
			input.value = o.name.value;
			input.placeholder = o.name.placeholder;
			input.setAttribute("aria-label", o.name.placeholder);
		}
		const boxes: { key: string; el: HTMLInputElement }[] = [];
		if (o.items?.length) {
			const list = box.createDiv({ cls: "mappa-collect-list" });
			for (const r of o.items) {
				const row = list.createEl("label", { cls: "mappa-collect-row" });
				const cb = row.createEl("input", { type: "checkbox" });
				cb.checked = r.checked;
				row.createSpan({ text: r.label });
				if (r.sub) row.createSpan({ cls: "mappa-collect-sub", text: r.sub });
				boxes.push({ key: r.key, el: cb });
			}
		}
		if (o.note) box.createDiv({ cls: "mappa-collect-note", text: o.note });
		const err = box.createDiv({ cls: "mappa-collect-note mod-warning" });
		err.style.display = "none";
		const btns = box.createDiv({ cls: "mappa-collect-buttons" });
		const cancel = btns.createEl("button", { text: "Отмена" });
		cancel.addEventListener("click", () => this.close());
		const ok = btns.createEl("button", { cls: o.danger ? "mod-warning" : "mod-cta", text: o.ok });
		const go = async () => {
			if (this.mappa.busy) return;
			this.mappa.busy = true;
			ok.disabled = true;
			try {
				const name = (input?.value ?? "").replace(/[,[\]]/g, " ").replace(/\s+/g, " ").trim();
				const problem = await o.onOk(name, boxes.filter((b) => b.el.checked).map((b) => b.key));
				if (problem) {
					err.setText(problem);
					err.style.display = "";
					return;
				}
				this.close();
			} catch (e) {
				console.error("Mappa: коллекции", e);
				err.setText("Не вышло — попробуй ещё раз");
				err.style.display = "";
			} finally {
				this.mappa.busy = false;
				ok.disabled = false;
			}
		};
		ok.addEventListener("click", () => void go());
		input?.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				void go();
			}
		});
		if (input && !o.items?.length) window.setTimeout(() => input!.focus(), 30);
	}

	onClose() {
		this.contentEl.empty();
	}
}
