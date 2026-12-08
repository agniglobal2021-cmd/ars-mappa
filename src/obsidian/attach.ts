// Вложения на карте (0.6.3): мысль `![[Заметка]]` — окно с началом заметки, `![[картинка.png]]` — картинка.
// Здесь всё, что про Obsidian: найти файл за вставкой, адрес картинки, начало заметки, открыть рядом с картой,
// прикрепить заметку (выбрать или создать) и картинку из «Фото» или «Файлов».
// 0.7.2: окно — общая рамка; что внутри, решает вид окна (windows.ts): подключённый другим плагином,
// встраивание Obsidian для своего типа файла или обычная заметка, которую можно править прямо в окне.

import { EditorView } from "@codemirror/view";
import { App, Component, MarkdownPreviewRenderer, MarkdownRenderer, Platform, SuggestModal, TFile, WorkspaceLeaf, getLinkpath, normalizePath } from "obsidian";
import type { LiveWindow } from "../core/editor";
import { MapFigure } from "../core/figure";
import { sanitizeFileName } from "../core/inline";
import { DocKind, kindName } from "../core/model";
import { MARKER_TEXT, parseList } from "../core/parse";
import { keepFrontmatter, renderPreview, setChecklist, toggleTaskLine } from "../core/preview";
import type { EmbedInfo } from "../core/render";
import { MappaWindowHandle, MappaWindowView, WindowRegistry } from "../core/windows";
import type MappaPlugin from "../main";

/** обстановка, в которой вид окна показывает файл */
export interface WindowContext {
	app: App;
	/** заметка с картой, из которой ведёт вставка */
	sourcePath: string;
	/** свойства заметки (для заметок), например `тип: проект` */
	frontmatter: Record<string, unknown> | null;
}

export type WindowView = MappaWindowView<TFile, WindowContext>;

/** сколько строк заметки видно в окне без правки (окно растёт по тексту до предела в стилях) */
const WINDOW_LINES = 40;

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic"]);

/** картинки больше этого — уменьшаются (по длинной стороне), чтобы хранилище не разрасталось */
export const IMAGE_MAX_SIDE = 1600;
const KEEP_BYTES = 2_500_000;

export class Attacher {
	/** вкладка рядом с картой, где открываются окна (чтобы не плодить новые) */
	private side: WorkspaceLeaf | null = null;
	/** начало заметки по пути — не читать заново, пока заметку не правили */
	private cache = new Map<string, { mtime: number; text: string }>();
	/** виды окон: подключённые плагинами, потом встроенные */
	readonly windows: WindowRegistry<TFile, WindowContext>;
	/** что сейчас показано в теле каждого окна */
	private mounted = new Map<HTMLElement, { view: WindowView; path: string; handle: MappaWindowHandle; editing: boolean }>();

	constructor(private readonly plugin: MappaPlugin) {
		this.windows = new WindowRegistry<TFile, WindowContext>([this.plugin.sheets.view(), this.mapView(), this.embedView(), this.markdownView(), this.otherView()]);
	}

	private get app() {
		return this.plugin.app;
	}

	/** файл за вставкой: заметка, картинка или любой другой */
	resolve(target: string, sourcePath: string): TFile | null {
		const linkpath = getLinkpath(target.replace(/\|.*$/, ""));
		if (!linkpath) return null;
		const f = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		return f instanceof TFile ? f : null;
	}

	info(target: string, sourcePath: string): EmbedInfo | null {
		const f = this.resolve(target, sourcePath);
		if (!f) return null;
		const ext = f.extension.toLowerCase();
		// рукописный лист (0.11) — окном с рисунком; незнакомый SVG проверяется, а пока — картинкой
		const sheet = ext === "svg" ? this.plugin.sheets.sizeOf(f) : null;
		if (sheet) return { kind: "note", title: f.basename, sheet };
		if (IMAGE_EXT.has(ext)) return { kind: "image", title: f.basename, src: this.app.vault.getResourcePath(f) };
		// заметка — целиком карта, схема или доска: в окне живая карта (0.10)
		const map = ext === "md" ? this.mapKindOf(f) : null;
		return map ? { kind: "note", title: f.basename, map } : { kind: "note", title: ext === "md" ? f.basename : f.name };
	}

	/** заметка — только карта (схема, доска) и ничего больше: её вид; иначе null */
	private mapKindOf(f: TFile): DocKind | null {
		const p = this.plugin;
		if (p.isDashboardPath(f.path) || !p.index.knows(f.path)) return null;
		const maps = p.index.mapsOf(f.path);
		return maps.length === 1 && maps[0].standalone ? maps[0].kind : null;
	}

	/** обстановка для вида окна */
	private ctxFor(f: TFile, sourcePath: string): WindowContext {
		const fm = f.extension.toLowerCase() === "md" ? (this.app.metadataCache.getFileCache(f)?.frontmatter ?? null) : null;
		return { app: this.app, sourcePath, frontmatter: fm as Record<string, unknown> | null };
	}

	/** содержимое окна: вид окна показывает файл; тот же вид и файл — только обновить */
	fill(body: HTMLElement, target: string, sourcePath: string) {
		this.sweep();
		const f = this.resolve(target, sourcePath);
		if (!f) return;
		const ctx = this.ctxFor(f, sourcePath);
		const view = this.windows.pick(f, ctx);
		const was = this.mounted.get(body);
		if (was && was.view === view && was.path === f.path) {
			// окно, которое правят, не трогаем: там курсор
			if (!was.editing) this.safely(was.view, () => was.handle.refresh?.(), body);
			return;
		}
		if (was) this.unmount(body);
		if (!view) return;
		while (body.firstChild) body.removeChild(body.firstChild);
		body.dataset.window = view.id;
		let handle: MappaWindowHandle = {};
		this.safely(view, () => (handle = view.mount(body, f, ctx) || {}), body);
		this.mounted.set(body, { view, path: f.path, handle, editing: false });
	}

	/** ошибка в виде окна не ломает карту: в окне «Не удалось показать» */
	private safely(view: WindowView, fn: () => void, body: HTMLElement) {
		try {
			fn();
		} catch (err) {
			console.warn(`Mappa: вид окна «${view.id}»`, err);
			while (body.firstChild) body.removeChild(body.firstChild);
			const e = body.ownerDocument.createElement("span");
			e.className = "mappa-win-empty";
			e.textContent = "Не удалось показать — «↗» откроет отдельно";
			body.appendChild(e);
		}
	}

	private unmount(body: HTMLElement) {
		const m = this.mounted.get(body);
		if (!m) return;
		this.mounted.delete(body);
		try {
			if (m.editing) void m.handle.stopEdit?.();
			m.handle.destroy?.();
		} catch (err) {
			console.warn(`Mappa: вид окна «${m.view.id}»`, err);
		}
	}

	/** окна, которых больше нет на карте, — убрать */
	private sweep() {
		for (const body of [...this.mounted.keys()]) if (!body.isConnected) this.unmount(body);
	}

	/** умеет ли вид в этом окне правку прямо в нём */
	canEdit(body: HTMLElement): boolean {
		return typeof this.mounted.get(body)?.handle.edit === "function";
	}

	/** касание выбранного окна: правка прямо в окне, если вид окна умеет; null — нет */
	async edit(body: HTMLElement, target: string, sourcePath: string): Promise<LiveWindow | null> {
		let m = this.mounted.get(body);
		if (!m) {
			this.fill(body, target, sourcePath);
			m = this.mounted.get(body);
		}
		if (!m?.handle.edit) return null;
		const mm = m;
		mm.editing = true;
		body.classList.add("is-live");
		let ok = false;
		try {
			ok = !!(await mm.handle.edit!());
		} catch (err) {
			console.warn(`Mappa: правка в окне («${mm.view.id}»)`, err);
		}
		if (!ok || this.mounted.get(body) !== mm) {
			mm.editing = false;
			body.classList.remove("is-live");
			return null;
		}
		return {
			stop: async () => {
				if (!mm.editing) return;
				mm.editing = false;
				body.classList.remove("is-live");
				try {
					await mm.handle.stopEdit?.();
				} catch (err) {
					console.warn(`Mappa: правка в окне («${mm.view.id}»)`, err);
				}
			},
		};
	}

	/** касание пункта чек-листа в окне: отметить или снять — прямо в заметке */
	async toggleTask(target: string, line: number, sourcePath: string) {
		const f = this.resolve(target, sourcePath);
		if (!f || f.extension.toLowerCase() !== "md") return;
		await this.app.vault.process(f, (text) => toggleTaskLine(text, line) ?? text);
	}

	// ── встроенные виды окон ──

	/** заметка — целиком карта, схема или доска (0.10): в окне живая карта; касание выбранного окна — влёт в неё (дверь) */
	private mapView(): WindowView {
		return {
			id: "mappa",
			accepts: (f) => f.extension.toLowerCase() === "md" && this.mapKindOf(f) !== null,
			mount: (el, f) => {
				const p = this.plugin;
				let fig: MapFigure | null = null;
				let sig = "";
				const draw = () => {
					const m = p.index.mapsOf(f.path)[0];
					if (!m || !el.isConnected) return;
					const next = `${m.kind}\n${m.heading}\n${m.src.join("\n")}`;
					if (fig && next === sig) return;
					sig = next;
					const doc = parseList(m.src, { title: m.heading, defaultUseTab: p.useTabs(), kind: m.kind });
					if (fig) return fig.setDoc(doc);
					fig = new MapFigure(el, doc, {
						bare: true,
						onOpen: () => undefined,
						onOpenLink: () => undefined,
						linkExists: (t) => p.linkExists(t, f.path),
						doorOf: (t) => p.doorInfo(t, f.path),
						// окна внутри окна — только шапкой: карта в карте в карте не рисуется
						embedOf: (t) => p.attacher.info(t, f.path),
						echoOf: (t, id) => p.echoText(t, id, f.path),
						sourceOf: (l) => p.sources.info(l, f.path),
						schemaView: () => p.schemaViewAt(f.path, m.index),
					});
					p.figures.add(fig);
				};
				el.classList.add("mappa-win-map");
				draw();
				// карту правят — окно рисует её заново (после того как указатель её перечитал)
				p.mapWindows.add(draw);
				return {
					refresh: draw,
					destroy: () => {
						p.mapWindows.delete(draw);
						if (fig) {
							p.figures.delete(fig);
							fig.destroy();
							fig.el.remove();
						}
						fig = null;
					},
				};
			},
		};
	}

	/** свой тип файла, у которого есть встраивание в Obsidian (как у Excalidraw): показывает само встраивание */
	private embedView(): WindowView {
		const reg = () => (this.app as unknown as { embedRegistry?: { embedByExtension?: Record<string, EmbedMaker | undefined> } }).embedRegistry?.embedByExtension;
		return {
			id: "obsidian-embed",
			accepts: (f) => {
				const ext = f.extension.toLowerCase();
				return ext !== "md" && !IMAGE_EXT.has(ext) && typeof reg()?.[ext] === "function";
			},
			mount: (el, f) => {
				const box = el.appendChild(el.ownerDocument.createElement("div"));
				box.className = "mappa-win-embed";
				const embed = reg()![f.extension.toLowerCase()]!({ app: this.app, containerEl: box, state: {} }, f, "");
				embed.load?.();
				void embed.loadFile?.();
				return {
					destroy: () => {
						embed.unload?.();
						box.remove();
					},
				};
			},
		};
	}

	/** обычная заметка: начало заметки; касание выбранного окна — правка прямо в нём */
	private markdownView(): WindowView {
		return {
			id: "markdown",
			accepts: (f) => f.extension.toLowerCase() === "md",
			mount: (el, f) => {
				let comp: Component | null = null;
				let live: LiveEditor | null = null;
				const show = () => {
					comp?.unload();
					comp = null;
					const draw = (text: string) => {
						comp?.unload();
						comp = null;
						if (hasPluginBlock(text)) {
							// в заметке блок, который рисует другой плагин (```проект и т. п.) — рисует Obsidian
							while (el.firstChild) el.removeChild(el.firstChild);
							comp = new Component();
							comp.load();
							void MarkdownRenderer.render(this.app, stripFrontmatter(text), el, f.path, comp);
						} else renderPreview(el, text, { linkExists: (t: string) => this.plugin.linkExists(t, f.path) }, WINDOW_LINES, f.basename);
						setChecklist(el, text);
					};
					const hit = this.cache.get(f.path);
					if (hit) draw(hit.text);
					if (hit && hit.mtime === f.stat.mtime) return;
					void this.app.vault.cachedRead(f).then((text) => {
						this.cache.set(f.path, { mtime: f.stat.mtime, text });
						if (live) return;
						if (el.isConnected || !hit) draw(text);
					});
				};
				show();
				return {
					refresh: show,
					// правка в окне — встраиванием Obsidian; нет его — касание откроет заметку отдельно
					edit: !canLiveEdit(this.app)
						? undefined
						: async () => {
								comp?.unload();
								comp = null;
								live = await liveEdit(this.app, el, f);
								if (!live) show();
								return !!live;
							},
					stopEdit: async () => {
						const l = live;
						live = null;
						if (l) await l.stop();
						this.forget(f.path);
						show();
					},
					destroy: () => {
						const l = live;
						live = null;
						if (l) void l.stop();
						comp?.unload();
						comp = null;
					},
				};
			},
		};
	}

	/** другой файл: подпись, касание — открыть */
	private otherView(): WindowView {
		return {
			id: "file",
			accepts: () => true,
			mount: (el, f) => {
				el.textContent = `Файл ${f.extension.toUpperCase()} — «↗» откроет его`;
			},
		};
	}

	/** открыть то, что в окне: на широком экране — рядом с картой, на iPhone — вкладкой */
	async open(target: string, sourcePath: string) {
		const f = this.resolve(target, sourcePath);
		if (!f) {
			await this.app.workspace.openLinkText(target, sourcePath, false);
			return;
		}
		const ws = this.app.workspace;
		let leaf: WorkspaceLeaf | null = null;
		const attached = (l: WorkspaceLeaf | null) => {
			if (!l) return false;
			let found = false;
			ws.iterateAllLeaves((x) => {
				if (x === l) found = true;
			});
			return found;
		};
		if (!Platform.isPhone) {
			leaf = attached(this.side) ? this.side : null;
			if (!leaf) {
				leaf = ws.getLeaf("split", "vertical");
				this.side = leaf;
			}
		} else leaf = ws.getLeaf("tab");
		await leaf.openFile(f, { active: true });
	}

	/** текст ссылки на файл для `![[…]]` из карты в sourcePath */
	linktext(f: TFile, sourcePath: string): string {
		if (f.extension === "md") return this.app.metadataCache.fileToLinktext(f, sourcePath, true);
		// у картинки — имя с расширением; одинаковые имена есть — путь
		const same = this.app.vault.getFiles().filter((x) => x.name === f.name);
		return same.length > 1 ? f.path : f.name;
	}

	/** «Прикрепить → Заметку…»: окно с поиском по заметкам */
	pickNote(sourcePath: string): Promise<string | null> {
		return new Promise((resolve) => {
			let done = false;
			const finish = (v: string | null) => {
				if (done) return;
				done = true;
				resolve(v);
			};
			new NotePicker(this.plugin, sourcePath, (f) => finish(this.linktext(f, sourcePath)), () => finish(null)).open();
		});
	}

	/** доска (0.10): «Добавить → Древо или схему…» — карта, схема или доска целиком; текст ссылки для ![[…]] или null */
	pickMap(sourcePath: string): Promise<string | null> {
		return new Promise((resolve) => {
			let done = false;
			const finish = (v: string | null) => {
				if (done) return;
				done = true;
				resolve(v);
			};
			new MapPicker(this.plugin, sourcePath, (f) => finish(this.linktext(f, sourcePath)), () => finish(null)).open();
		});
	}

	/** доска (0.10): «Добавить → Новое древо…» — заметка-карта в папке карт с этим центром; занято — «Имя 2» */
	async createMap(name: string, sourcePath: string): Promise<string | null> {
		const clean = sanitizeFileName(name).trim() || "Новое древо";
		const folder = this.plugin.folderPath();
		await this.plugin.ensureFolder(folder);
		let path = normalizePath(folder ? `${folder}/${clean}.md` : `${clean}.md`);
		for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(folder ? `${folder}/${clean} ${i}.md` : `${clean} ${i}.md`);
		const f = await this.app.vault.create(path, `${MARKER_TEXT}\n- ${name.replace(/\s+/g, " ").trim() || clean}\n`);
		await this.plugin.index.update(f);
		return this.linktext(f, sourcePath);
	}

	/** «Прикрепить → Новую заметку…»: рядом с картой (по правилу Obsidian «Новые заметки»); занято — «Имя 2» */
	async createNote(name: string, sourcePath: string): Promise<string | null> {
		const clean = sanitizeFileName(name).trim() || "Без названия";
		let folder = "";
		try {
			const parent = this.app.fileManager.getNewFileParent(sourcePath);
			folder = parent && !parent.isRoot() ? parent.path : "";
		} catch {
			folder = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
		}
		if (folder) await this.plugin.ensureFolder(folder);
		let path = normalizePath(folder ? `${folder}/${clean}.md` : `${clean}.md`);
		for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(folder ? `${folder}/${clean} ${i}.md` : `${clean} ${i}.md`);
		const f = await this.app.vault.create(path, "");
		return this.linktext(f, sourcePath);
	}

	/** «Прикрепить → Картинку…»: выбор файла открывается в том же касании */
	pickImage(sourcePath: string): Promise<string | null> {
		return new Promise((resolve) => {
			const d = document;
			d.querySelectorAll("input.mappa-image-picker").forEach((x) => x.remove());
			const input = d.createElement("input");
			input.type = "file";
			input.accept = "image/*";
			input.className = "mappa-image-picker";
			input.setAttribute("aria-hidden", "true");
			input.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
			d.body.appendChild(input);
			let settled = false;
			const finish = (v: string | null) => {
				if (settled) return;
				settled = true;
				window.setTimeout(() => input.remove(), 0);
				resolve(v);
			};
			input.addEventListener("change", () => {
				const file = input.files?.[0];
				if (!file) return finish(null);
				void this.saveImage(file, sourcePath).then(finish, (err) => {
					this.plugin.reportError("картинка не сохранилась", err);
					finish(null);
				});
			});
			input.addEventListener("cancel", () => finish(null));
			input.click();
		});
	}

	/** картинку — в папку вложений: большую уменьшить до IMAGE_MAX_SIDE по длинной стороне */
	async saveImage(file: Blob & { name?: string }, sourcePath: string): Promise<string> {
		const fit = await shrinkImage(file, IMAGE_MAX_SIDE, KEEP_BYTES);
		const raw = (file.name || "Картинка").replace(/\.[^.]+$/, "");
		const name = `${sanitizeFileName(raw).trim() || "Картинка"}.${fit.ext}`;
		let path = name;
		try {
			path = await this.app.fileManager.getAvailablePathForAttachment(name, sourcePath);
		} catch {
			/* в корень */
		}
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir) await this.plugin.ensureFolder(dir);
		const f = await this.app.vault.createBinary(normalizePath(path), fit.data);
		return this.linktext(f, sourcePath);
	}

	/** заметка поменялась — окна с ней перечитать при следующей отрисовке */
	forget(path: string) {
		this.cache.delete(path);
	}
}

/** картинка как есть, если она небольшая и не JPEG-фото с телефона; иначе — уменьшенный JPEG */
export async function shrinkImage(file: Blob & { name?: string }, maxSide: number, keepBytes: number): Promise<{ data: ArrayBuffer; ext: string }> {
	const type = (file.type || "").toLowerCase();
	const extOf = (t: string) => (t.includes("png") ? "png" : t.includes("gif") ? "gif" : t.includes("webp") ? "webp" : t.includes("svg") ? "svg" : "jpg");
	const original = async () => ({ data: await file.arrayBuffer(), ext: extOf(type || (file.name ?? "").split(".").pop() || "jpg") });
	// SVG и GIF не пережимаем: вектор и анимация
	if (type.includes("svg") || type.includes("gif")) return original();
	let img: HTMLImageElement;
	const url = URL.createObjectURL(file);
	try {
		img = await new Promise<HTMLImageElement>((res, rej) => {
			const i = new Image();
			i.onload = () => res(i);
			i.onerror = () => rej(new Error("картинка не читается"));
			i.src = url;
		});
	} catch {
		URL.revokeObjectURL(url);
		return original();
	}
	const w = img.naturalWidth;
	const h = img.naturalHeight;
	const big = Math.max(w, h) > maxSide;
	if (!big && file.size <= keepBytes) {
		URL.revokeObjectURL(url);
		return original();
	}
	const k = big ? maxSide / Math.max(w, h) : 1;
	const cv = document.createElement("canvas");
	cv.width = Math.max(1, Math.round(w * k));
	cv.height = Math.max(1, Math.round(h * k));
	const ctx = cv.getContext("2d");
	if (!ctx) {
		URL.revokeObjectURL(url);
		return original();
	}
	// у PNG бывает прозрачность — он остаётся PNG; фото — JPEG
	const png = type.includes("png");
	if (!png) {
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, cv.width, cv.height);
	}
	ctx.drawImage(img, 0, 0, cv.width, cv.height);
	URL.revokeObjectURL(url);
	const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, png ? "image/png" : "image/jpeg", 0.86));
	cv.width = cv.height = 0;
	if (!blob) return original();
	return { data: await blob.arrayBuffer(), ext: png ? "png" : "jpg" };
}

/** окно с поиском по заметкам хранилища: свежие сверху */
/** выбор карты, схемы или доски целиком (0.10) — свежие сверху */
class MapPicker extends SuggestModal<TFile> {
	private readonly mappa: { plugin: MappaPlugin; sourcePath: string; onPick: (f: TFile) => void; onCancel: () => void; picked: boolean };

	constructor(plugin: MappaPlugin, sourcePath: string, onPick: (f: TFile) => void, onCancel: () => void) {
		super(plugin.app);
		this.mappa = { plugin, sourcePath, onPick, onCancel, picked: false };
		this.setPlaceholder("Древо, схема или доска — найди по имени");
		this.modalEl.addClass("mappa-picker");
		this.limit = 60;
	}

	getSuggestions(query: string): TFile[] {
		const p = this.mappa.plugin;
		const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
		const q = norm(query.trim());
		const files: TFile[] = [];
		const seen = new Set<string>();
		for (const m of p.index.all()) {
			if (seen.has(m.path) || m.path === this.mappa.sourcePath || p.isDashboardPath(m.path) || !m.standalone || p.index.mapsOf(m.path).length !== 1) continue;
			seen.add(m.path);
			const f = this.app.vault.getAbstractFileByPath(m.path);
			if (f instanceof TFile) files.push(f);
		}
		const by = (f: TFile) => norm(f.basename);
		const hits = q ? files.filter((f) => by(f).includes(q) || q.split(/\s+/).every((w) => norm(f.path).includes(w))) : files;
		return hits.sort((a, b) => (q ? Number(!by(a).startsWith(q)) - Number(!by(b).startsWith(q)) : 0) || b.stat.mtime - a.stat.mtime);
	}

	renderSuggestion(f: TFile, el: HTMLElement) {
		const m = this.mappa.plugin.index.mapsOf(f.path)[0];
		el.addClass("mappa-picker-item");
		el.createSpan({ cls: "mappa-picker-name", text: f.basename });
		if (m) el.createSpan({ cls: "mappa-picker-rest", text: ` · ${kindName(m.kind).toLowerCase()}, ${m.count}` });
	}

	onClose() {
		window.setTimeout(() => {
			if (!this.mappa.picked) this.mappa.onCancel();
		}, 0);
	}

	onChooseSuggestion(f: TFile) {
		this.mappa.picked = true;
		this.mappa.onPick(f);
	}
}

class NotePicker extends SuggestModal<TFile> {
	private readonly mappa: { plugin: MappaPlugin; sourcePath: string; onPick: (f: TFile) => void; onCancel: () => void; picked: boolean };

	constructor(plugin: MappaPlugin, sourcePath: string, onPick: (f: TFile) => void, onCancel: () => void) {
		super(plugin.app);
		this.mappa = { plugin, sourcePath, onPick, onCancel, picked: false };
		this.setPlaceholder("Прикрепить заметку — найди по имени");
		this.modalEl.addClass("mappa-picker");
		this.limit = 60;
	}

	getSuggestions(query: string): TFile[] {
		const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
		const q = norm(query.trim());
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((f) => f.path !== this.mappa.sourcePath && !this.mappa.plugin.isDashboardPath(f.path));
		if (!q) return files.sort((a, b) => b.stat.mtime - a.stat.mtime);
		const scored: { f: TFile; s: number }[] = [];
		for (const f of files) {
			const name = norm(f.basename);
			let s: number;
			if (name.startsWith(q)) s = 0;
			else if (name.includes(q)) s = 1;
			else if (q.split(/\s+/).every((w) => norm(f.path).includes(w))) s = 2;
			else continue;
			scored.push({ f, s });
		}
		return scored.sort((a, b) => a.s - b.s || b.f.stat.mtime - a.f.stat.mtime).map((x) => x.f);
	}

	renderSuggestion(f: TFile, el: HTMLElement) {
		el.addClass("mappa-picker-item");
		el.createSpan({ cls: "mappa-picker-name", text: f.basename });
		const dir = f.parent && !f.parent.isRoot() ? f.parent.path : "";
		if (dir) el.createSpan({ cls: "mappa-picker-rest", text: ` · ${dir}` });
	}

	onClose() {
		window.setTimeout(() => {
			if (!this.mappa.picked) this.mappa.onCancel();
		}, 0);
	}

	onChooseSuggestion(f: TFile) {
		this.mappa.picked = true;
		this.mappa.onPick(f);
	}
}

// ── правка заметки прямо в окне (0.7.2) ──

/** встраивание Obsidian (внутреннее устройство: им же Canvas правит заметки на карточках) */
interface ObsidianEmbed {
	load?(): void;
	unload?(): void;
	loadFile?(): Promise<void> | void;
	showEditor?(): void;
	editable?: boolean;
	editMode?: { editor?: { focus?(): void } };
}
type EmbedMaker = (ctx: { app: App; containerEl: HTMLElement; state?: unknown }, file: TFile, subpath: string) => ObsidianEmbed;

interface LiveEditor {
	stop(): Promise<void>;
}

/** есть ли в Obsidian встраивание заметки, которым правят на карточках Canvas */
export function canLiveEdit(app: App): boolean {
	return typeof (app as unknown as { embedRegistry?: { embedByExtension?: Record<string, unknown> } }).embedRegistry?.embedByExtension?.md === "function";
}

/** редактор Obsidian прямо в теле окна; null — так Obsidian уже не умеет (тогда заметка откроется отдельно) */
export async function liveEdit(app: App, el: HTMLElement, file: TFile): Promise<LiveEditor | null> {
	const make = (app as unknown as { embedRegistry?: { embedByExtension?: Record<string, EmbedMaker | undefined> } }).embedRegistry?.embedByExtension?.md;
	if (typeof make !== "function") return null;
	const d = el.ownerDocument;
	const before = [...el.childNodes];
	const box = d.createElement("div");
	box.className = "mappa-win-live markdown-embed";
	let embed: ObsidianEmbed | null = null;
	const undo = () => {
		try {
			embed?.unload?.();
		} catch {
			/* уже выгружено */
		}
		box.remove();
		if (!el.firstChild) for (const n of before) el.appendChild(n);
	};
	try {
		for (const n of before) n.remove();
		el.appendChild(box);
		embed = make({ app, containerEl: box, state: {} }, file, "");
		embed.editable = true;
		embed.load?.();
		await embed.loadFile?.();
		embed.showEditor?.();
		// редактор появляется не сразу
		for (let i = 0; i < 20 && !box.querySelector(".cm-editor"); i++) await new Promise((r) => setTimeout(r, 25));
		if (!box.querySelector(".cm-editor")) throw new Error("редактор не появился");
	} catch (err) {
		console.warn("Mappa: правка в окне не запустилась — заметка откроется отдельно", err);
		undo();
		return null;
	}
	return {
		stop: async () => {
			// записать то, что в редакторе, если Obsidian не успел сам
			const text = editorText(box);
			if (text !== null) {
				await app.vault.process(file, (old) => {
					const next = keepFrontmatter(old, text);
					return next === old ? old : next;
				});
			}
			undo();
		},
	};
}

/** текст из редактора CodeMirror внутри box */
function editorText(box: HTMLElement): string | null {
	const cm = box.querySelector<HTMLElement>(".cm-editor");
	if (!cm) return null;
	try {
		return EditorView.findFromDOM(cm)?.state.doc.toString() ?? null;
	} catch {
		return null;
	}
}

/** заметка без свойств — для отрисовки движком Obsidian */
function stripFrontmatter(text: string): string {
	return text.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, "");
}

/** есть ли в заметке блок ```язык, который рисует другой плагин (Dataview, Tasks, будущий плагин проектов) */
function hasPluginBlock(text: string): boolean {
	const known = (MarkdownPreviewRenderer as unknown as { codeBlockPostProcessors?: Record<string, unknown> })?.codeBlockPostProcessors;
	if (!known) return false;
	const re = /^[ \t]*(?:```|~~~)[ \t]*([^\s`~{]+)/gm;
	for (let m = re.exec(text); m; m = re.exec(text)) if (Object.prototype.hasOwnProperty.call(known, m[1])) return true;
	return false;
}
