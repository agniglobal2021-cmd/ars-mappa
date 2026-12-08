// Источники (0.12) со стороны Obsidian: что за ссылкой мысли — книга Читальни (карточка книги), место в книге
// (выделение или закладка в карточке) или сайт; как открыть; «Прикрепить → Источник…».
// Карточки книг Читальня пишет сама: свойства по-русски («Название», «Автор», «Статус», «Прогресс», «Обложка»,
// «Файл», «Отпечаток», «Конспект»), выделения — выносками в разделе «## Выделения», закладки — «## Закладки».
// Mappa их только читает.

import { Notice, SuggestModal, TFile } from "obsidian";
import {
	CardBookmark,
	CardHighlight,
	SourceInfo,
	SourceLink,
	authorNames,
	cardMarks,
	excerpt,
	fallbackInfo,
	placeText,
	shelfLine,
	toneOfHighlight,
	webInfo,
	webTitle,
} from "../core/source";
import type MappaPlugin from "../main";

type Fm = Record<string, unknown>;

/** Читальня: что Mappa у неё зовёт (её плагин — ars-reader) */
interface Reader {
	openPlace?(fingerprint: string, at: string): Promise<void>;
	openBook?(file: TFile): Promise<void>;
}

const READER_ID = "ars-reader";
const IMAGE_EXT = /^(png|jpe?g|gif|webp|svg|bmp|avif|heic)$/i;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : Array.isArray(v) && typeof v[0] === "string" ? v[0].trim() : "");
const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** свойство карточки: по-русски, а у старых карточек (Читальня 0.1–0.2) — по-английски */
function prop(fm: Fm | undefined, ru: string, ...old: string[]): unknown {
	if (!fm) return undefined;
	if (!empty(fm[ru])) return fm[ru];
	for (const o of old) if (!empty(fm[o])) return fm[o];
	return undefined;
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

interface Marks {
	stamp: string;
	highlights: CardHighlight[];
	bookmarks: CardBookmark[];
}

/** книга в окне выбора */
export interface BookEntry {
	card: TFile;
	info: SourceInfo;
}

export class Sources {
	/** отпечаток файла книги → путь карточки; null — пересобрать */
	private byPrint: Map<string, string> | null = null;
	/** выделения и закладки карточек, прочитанные из их текста (по времени правки) */
	private readonly marks = new Map<string, Marks>();
	private readonly loading = new Set<string>();
	/** что видно на карточках-источниках этой книги — менялось ли (чтобы не перестраивать карты зря) */
	private readonly seen = new Map<string, string>();

	constructor(private readonly plugin: MappaPlugin) {}

	private get app() {
		return this.plugin.app;
	}

	private fm(file: TFile): Fm | undefined {
		return this.app.metadataCache.getFileCache(file)?.frontmatter as Fm | undefined;
	}

	private resolve(raw: unknown, from: string): TFile | null {
		const t = str(raw);
		if (!t) return null;
		const m = /^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/.exec(t);
		const linkpath = (m ? m[1] : t).trim();
		return linkpath ? this.app.metadataCache.getFirstLinkpathDest(linkpath, from) : null;
	}

	/** заметка — карточка книги Читальни: есть отпечаток файла или ссылка на файл книги */
	isCard(file: TFile | null): file is TFile {
		if (!file || file.extension !== "md") return false;
		const fm = this.fm(file);
		if (!fm) return false;
		if (!empty(prop(fm, "Отпечаток", "fingerprint"))) return true;
		const book = this.resolve(prop(fm, "Файл", "file"), file.path);
		return !!book && book.extension !== "md";
	}

	/** файл книги карточки — для «Читать» */
	bookFile(card: TFile): TFile | null {
		const f = this.resolve(prop(this.fm(card), "Файл", "file"), card.path);
		return f && f.extension !== "md" ? f : null;
	}

	/** заметка — конспект книги: свойство «Книга» ведёт на карточку или имя «… (конспект)» */
	isOutline(file: TFile): boolean {
		if (file.extension !== "md") return false;
		const book = this.resolve(prop(this.fm(file), "Книга", "book"), file.path);
		return (!!book && this.isCard(book)) || /\(конспект(?: \d+)?\)$/.test(file.basename);
	}

	/** конспект для «Конспект картой»: сам конспект, конспект карточки или книги (открытой в Читальне) */
	outlineFor(file: TFile): TFile | null {
		if (this.isOutline(file)) return file;
		if (this.isCard(file as TFile | null)) return this.outlineOf(file);
		if (file.extension === "md") return null;
		// файл книги: карточка, которая на него ссылается
		for (const f of this.app.vault.getMarkdownFiles()) if (this.isCard(f) && this.bookFile(f)?.path === file.path) return this.outlineOf(f);
		return null;
	}

	/** центр карты конспекта — название книги (из карточки), иначе имя заметки без «(конспект)» */
	outlineTitle(file: TFile): string {
		const book = this.resolve(prop(this.fm(file), "Книга", "book"), file.path);
		if (this.isCard(book)) return this.bookInfo(book).title;
		const base = file.basename.replace(/\s*\(конспект(?: \d+)?\)$/, "");
		return base.includes(" — ") ? base.slice(base.indexOf(" — ") + 3) : base;
	}

	/** конспект книги — свойство «Конспект» карточки */
	outlineOf(card: TFile): TFile | null {
		const f = this.resolve(prop(this.fm(card), "Конспект", "outline"), card.path);
		return f && f.extension === "md" ? f : null;
	}

	/** карточка книги по отпечатку её файла */
	cardByPrint(fingerprint: string): TFile | null {
		if (!this.byPrint) {
			const map = new Map<string, string>();
			for (const f of this.app.vault.getMarkdownFiles()) {
				const fp = str(prop(this.fm(f), "Отпечаток", "fingerprint"));
				if (fp && !map.has(fp)) map.set(fp, f.path);
			}
			this.byPrint = map;
		}
		const path = this.byPrint.get(fingerprint);
		const f = path ? this.app.vault.getAbstractFileByPath(path) : null;
		return f instanceof TFile ? f : null;
	}

	/** книга карточки: название, автор, полка, прогресс, обложка */
	bookInfo(card: TFile): SourceInfo {
		const fm = this.fm(card);
		const base = card.basename.includes(" — ") ? card.basename.slice(card.basename.indexOf(" — ") + 3) : card.basename;
		const title = str(prop(fm, "Название", "title")) || base;
		const author = authorNames(prop(fm, "Автор", "author"));
		const status = str(prop(fm, "Статус", "status"));
		const progress = Math.max(num(fm?.["Прогресс"]), num(fm?.["furthest"]), num(fm?.["progress"]));
		const coverFile = this.resolve(prop(fm, "Обложка"), card.path);
		const cover = coverFile && IMAGE_EXT.test(coverFile.extension) ? this.app.vault.getResourcePath(coverFile) : undefined;
		return { kind: "book", title, author: author || undefined, status: status || undefined, progress: progress || undefined, cover, card: card.path };
	}

	/** выделения и закладки карточки, если уже прочитаны; иначе прочитать и потом перерисовать карты */
	private marksOf(card: TFile): Marks | null {
		const stamp = `${card.stat.mtime}:${card.stat.size}`;
		const got = this.marks.get(card.path);
		if (got?.stamp === stamp) return got;
		if (!this.loading.has(card.path)) {
			this.loading.add(card.path);
			void this.app.vault
				.cachedRead(card)
				.then((text) => {
					const m = cardMarks(text);
					const before = got ? JSON.stringify([got.highlights, got.bookmarks]) : null;
					this.marks.set(card.path, { stamp, ...m });
					// пока читали, карты показали место без цитаты — теперь перерисовать
					if (before !== JSON.stringify([m.highlights, m.bookmarks])) this.plugin.embedsChanged(card.path, true);
				})
				.catch(() => undefined)
				.finally(() => this.loading.delete(card.path));
		}
		// старое — пока читается новое
		return got ?? null;
	}

	/** выделения и закладки карточки — прочитать сейчас (окно выбора) */
	async readMarks(card: TFile): Promise<Marks> {
		const stamp = `${card.stat.mtime}:${card.stat.size}`;
		const got = this.marks.get(card.path);
		if (got?.stamp === stamp) return got;
		const m = { stamp, ...cardMarks(await this.app.vault.cachedRead(card)) };
		this.marks.set(card.path, m);
		return m;
	}

	/** что за ссылкой мысли (sourcePath — откуда ссылка, для [[…]]); null — не источник */
	info(link: SourceLink, sourcePath: string): SourceInfo | null {
		if (link.kind === "web") return webInfo(link);
		if (link.kind === "card") {
			const f = this.app.metadataCache.getFirstLinkpathDest(link.target, sourcePath);
			if (!this.isCard(f)) return null;
			const info = this.bookInfo(f);
			this.watch(f, info);
			return info;
		}
		const card = this.cardByPrint(link.book);
		if (!card) return fallbackInfo(link);
		const book = this.bookInfo(card);
		this.watch(card, book);
		const m = this.marksOf(card);
		const h = m?.highlights.find((x) => x.at === link.at);
		if (h) {
			return { kind: "place", mark: "highlight", title: book.title, author: book.author, quote: h.text, note: h.note || undefined, where: h.label, color: toneOfHighlight(h.color), card: card.path };
		}
		const b = m?.bookmarks.find((x) => x.at === link.at);
		if (b) return { kind: "place", mark: "bookmark", title: book.title, author: book.author, quote: b.excerpt, where: b.label, card: card.path };
		// места нет среди выделений и закладок (убрали, ещё не прочитали) — подпись из ссылки
		const q = /^«(.*)»$/.exec(link.label)?.[1] ?? "";
		return { kind: "place", mark: "highlight", title: book.title, author: book.author, quote: q, where: q ? "" : link.label, card: card.path };
	}

	/** запомнить, как выглядит книга: поменялась (полка, прогресс, обложка) — карты перерисуются */
	private watch(card: TFile, info: SourceInfo) {
		this.seen.set(card.path, this.signature(info));
	}

	private signature(info: SourceInfo): string {
		return JSON.stringify([info.title, info.author, shelfLine(info), info.cover]);
	}

	/** свойства заметки поменялись: карточка книги, которую показывают карты, — перерисовать, если видно другое */
	metadataChanged(file: TFile) {
		const fp = str(prop(this.fm(file), "Отпечаток", "fingerprint"));
		if (fp && this.byPrint && this.byPrint.get(fp) !== file.path) this.byPrint = null;
		const path = file.path;
		const was = this.seen.get(path);
		if (was === undefined) return;
		if (!this.isCard(file)) {
			this.seen.delete(path);
			this.plugin.embedsChanged(path, true);
			return;
		}
		const now = this.signature(this.bookInfo(file));
		const m = this.marks.get(file.path);
		const stale = !!m && m.stamp !== `${file.stat.mtime}:${file.stat.size}`;
		if (now !== was) {
			this.seen.set(file.path, now);
			this.plugin.embedsChanged(file.path, true);
		} else if (stale) this.marksOf(file);
	}

	/** заметку переименовали или убрали */
	moved(oldPath: string) {
		this.byPrint = null;
		this.marks.delete(oldPath);
		if (this.seen.delete(oldPath)) this.plugin.embedsChanged(oldPath, true);
	}

	// ── открыть ──

	private reader(): Reader | null {
		const plugins = (this.app as unknown as { plugins?: { getPlugin?(id: string): unknown } }).plugins;
		return (plugins?.getPlugin?.(READER_ID) as Reader | null | undefined) ?? null;
	}

	/** книга с места чтения, книга на этом месте или страница сайта */
	async open(link: SourceLink, sourcePath: string): Promise<void> {
		if (link.kind === "web") {
			window.open(link.url, "_blank");
			return;
		}
		const reader = this.reader();
		if (link.kind === "place") {
			if (reader?.openPlace) {
				await reader.openPlace(link.book, link.at);
				return;
			}
			const card = this.cardByPrint(link.book);
			new Notice(card ? "Mappa: Читальня не включена — открываю карточку книги" : "Mappa: книги этого места нет в хранилище");
			if (card) await this.app.workspace.getLeaf(false).openFile(card);
			return;
		}
		const card = this.app.metadataCache.getFirstLinkpathDest(link.target, sourcePath);
		if (!card) return;
		const book = this.isCard(card) ? this.bookFile(card) : null;
		if (book && reader?.openBook) {
			await reader.openBook(book);
			return;
		}
		if (book) new Notice("Mappa: Читальня не включена — открываю карточку книги");
		await this.app.workspace.getLeaf(false).openFile(card);
	}

	/** ссылка Читальни в тексте мысли: книга на месте — через Читальню, без выхода из Obsidian */
	openPlaceUri(uri: string): boolean {
		const m = /^obsidian:\/\/ars-reader\?(.*)$/.exec(uri.trim());
		if (!m) return false;
		const params = new URLSearchParams(m[1]);
		const book = params.get("book") ?? "";
		const at = params.get("at") ?? "";
		const reader = this.reader();
		if (!book || !at || !reader?.openPlace) return false;
		void reader.openPlace(book, at);
		return true;
	}

	/** карточка книги источника */
	cardOf(link: SourceLink, sourcePath: string): TFile | null {
		if (link.kind === "web") return null;
		if (link.kind === "place") return this.cardByPrint(link.book);
		const f = this.app.metadataCache.getFirstLinkpathDest(link.target, sourcePath);
		return this.isCard(f) ? f : null;
	}

	// ── «Прикрепить → Источник…» ──

	/** все книги: читаю — сверху, дальше свежие */
	books(): BookEntry[] {
		const out: BookEntry[] = [];
		for (const f of this.app.vault.getMarkdownFiles()) if (this.isCard(f)) out.push({ card: f, info: this.bookInfo(f) });
		const rank = (s?: string) => (s === "читаю" ? 0 : s === "не начал" ? 1 : 2);
		return out.sort((a, b) => rank(a.info.status) - rank(b.info.status) || b.card.stat.mtime - a.card.stat.mtime);
	}

	/** окно выбора источника; текст мысли-источника или null */
	pick(sourcePath: string): Promise<string | null> {
		return new Promise((resolve) => {
			let done = false;
			const finish = (v: string | null) => {
				if (done) return;
				done = true;
				resolve(v);
			};
			void this.catalog().then((items) => new SourcePicker(this.plugin, items, sourcePath, (t) => finish(t), () => finish(null)).open());
		});
	}

	/** книги с их выделениями и закладками */
	async catalog(): Promise<PickItem[]> {
		const items: PickItem[] = [];
		for (const b of this.books()) {
			items.push({ kind: "book", card: b.card, info: b.info, hay: norm(`${b.info.title} ${b.info.author ?? ""} ${b.card.basename}`) });
			let m: Marks;
			try {
				m = await this.readMarks(b.card);
			} catch {
				continue;
			}
			for (const h of m.highlights) {
				items.push({ kind: "highlight", card: b.card, info: b.info, h, hay: norm(`${h.text} ${h.note} ${h.label} ${b.info.title} ${b.info.author ?? ""}`) });
			}
			for (const k of m.bookmarks) {
				items.push({ kind: "bookmark", card: b.card, info: b.info, b: k, hay: norm(`${k.label} ${k.excerpt} ${b.info.title} ${b.info.author ?? ""}`) });
			}
		}
		return items;
	}
}

export type PickItem =
	| { kind: "book"; card: TFile; info: SourceInfo; hay: string }
	| { kind: "highlight"; card: TFile; info: SourceInfo; h: CardHighlight; hay: string }
	| { kind: "bookmark"; card: TFile; info: SourceInfo; b: CardBookmark; hay: string }
	| { kind: "web"; url: string; hay: string };

const URL_RE = /^https?:\/\/\S+$/i;

/** «Прикрепить → Источник…»: книга, её выделение или закладка, или адрес сайта */
class SourcePicker extends SuggestModal<PickItem> {
	private readonly mappa: { plugin: MappaPlugin; items: PickItem[]; sourcePath: string; onPick: (text: string) => void; onCancel: () => void; picked: boolean };

	constructor(plugin: MappaPlugin, items: PickItem[], sourcePath: string, onPick: (text: string) => void, onCancel: () => void) {
		super(plugin.app);
		this.mappa = { plugin, items, sourcePath, onPick, onCancel, picked: false };
		this.setPlaceholder("Книга, цитата, закладка — или адрес сайта");
		this.modalEl.addClass("mappa-picker", "mappa-source-picker");
		this.limit = 80;
		this.emptyStateText = items.length ? "Ничего не нашлось" : "Книг Читальни пока нет. Адрес сайта — вставь сюда";
	}

	getSuggestions(query: string): PickItem[] {
		const raw = query.trim();
		if (URL_RE.test(raw)) return [{ kind: "web", url: raw, hay: "" }];
		const q = norm(raw);
		const all = this.mappa.items;
		// пусто — только книги; набрал — книги, цитаты и закладки, где есть все слова
		if (!q) return all.filter((i) => i.kind === "book");
		const words = q.split(" ");
		return all.filter((i) => words.every((w) => i.hay.includes(w)));
	}

	renderSuggestion(item: PickItem, el: HTMLElement) {
		el.addClass("mappa-picker-item", "mappa-src-pick", `is-${item.kind}`);
		if (item.kind === "web") {
			el.createSpan({ cls: "mappa-src-pick-mark", text: "◎" });
			const body = el.createSpan({ cls: "mappa-src-pick-body" });
			body.createSpan({ cls: "mappa-picker-name", text: "Сайт" });
			body.createSpan({ cls: "mappa-picker-rest", text: ` · ${webTitle(item.url)}` });
			return;
		}
		const book = item.info;
		if (item.kind === "book") {
			const c = el.createSpan({ cls: "mappa-src-pick-cover" });
			if (book.cover) c.createEl("img", { attr: { src: book.cover, alt: "" } });
			else c.setText((book.title[0] ?? "·").toUpperCase());
			const body = el.createSpan({ cls: "mappa-src-pick-body" });
			body.createSpan({ cls: "mappa-picker-name", text: book.title });
			const rest = [book.author, shelfLine(book)].filter(Boolean).join(" · ");
			if (rest) body.createSpan({ cls: "mappa-picker-rest", text: ` · ${rest}` });
			return;
		}
		const mark = el.createSpan({ cls: "mappa-src-pick-mark" });
		if (item.kind === "highlight") {
			mark.addClass("is-highlight");
			mark.style.setProperty("--mappa-src-mark", `var(--mappa-t-${toneOfHighlight(item.h.color)})`);
		} else mark.addClass("is-bookmark");
		const body = el.createSpan({ cls: "mappa-src-pick-body" });
		const quote = item.kind === "highlight" ? item.h.text : item.b.excerpt;
		const label = item.kind === "highlight" ? item.h.label : item.b.label;
		body.createSpan({ cls: "mappa-picker-name", text: quote ? `«${excerpt(quote, 110)}»` : label });
		body.createSpan({ cls: "mappa-picker-rest", text: ` · ${[book.title, quote ? label : ""].filter(Boolean).join(" · ")}` });
	}

	onClose() {
		window.setTimeout(() => {
			if (!this.mappa.picked) this.mappa.onCancel();
		}, 0);
	}

	onChooseSuggestion(item: PickItem) {
		this.mappa.picked = true;
		const m = this.mappa;
		if (item.kind === "web") m.onPick(item.url);
		else if (item.kind === "book") m.onPick(`[[${this.app.metadataCache.fileToLinktext(item.card, m.sourcePath, true)}]]`);
		else if (item.kind === "highlight") m.onPick(placeText(item.h.uri, item.h.text, item.h.label));
		else m.onPick(placeText(item.b.uri, item.b.excerpt, item.b.label));
	}
}
