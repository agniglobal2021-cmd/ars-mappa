// Вложения на карте (0.6.3): мысль `![[Заметка]]` — окно с началом заметки, `![[картинка.png]]` — картинка.
// Здесь всё, что про Obsidian: найти файл за вставкой, адрес картинки, начало заметки, открыть рядом с картой,
// прикрепить заметку (выбрать или создать) и картинку из «Фото» или «Файлов».

import { Platform, SuggestModal, TFile, WorkspaceLeaf, getLinkpath, normalizePath } from "obsidian";
import { sanitizeFileName } from "../core/inline";
import { renderPreview, setChecklist } from "../core/preview";
import type { EmbedInfo } from "../core/render";
import type MappaPlugin from "../main";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic"]);

/** картинки больше этого — уменьшаются (по длинной стороне), чтобы хранилище не разрасталось */
export const IMAGE_MAX_SIDE = 1600;
const KEEP_BYTES = 2_500_000;

export class Attacher {
	/** вкладка рядом с картой, где открываются окна (чтобы не плодить новые) */
	private side: WorkspaceLeaf | null = null;
	/** начало заметки по пути — не читать заново, пока заметку не правили */
	private cache = new Map<string, { mtime: number; text: string }>();

	constructor(private readonly plugin: MappaPlugin) {}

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
		if (IMAGE_EXT.has(ext)) return { kind: "image", title: f.basename, src: this.app.vault.getResourcePath(f) };
		return { kind: "note", title: ext === "md" ? f.basename : f.name };
	}

	/** начало заметки в окне: из кэша сразу, свежее — когда прочитается */
	fill(body: HTMLElement, target: string, sourcePath: string) {
		const f = this.resolve(target, sourcePath);
		if (!f) return;
		const ctx = { linkExists: (t: string) => this.plugin.linkExists(t, f.path) };
		if (f.extension.toLowerCase() !== "md") {
			body.textContent = `Файл ${f.extension.toUpperCase()} — коснись, чтобы открыть`;
			return;
		}
		const hit = this.cache.get(f.path);
		if (hit) {
			renderPreview(body, hit.text, ctx, 14, f.basename);
			setChecklist(body, hit.text);
		}
		if (hit && hit.mtime === f.stat.mtime) return;
		void this.app.vault.cachedRead(f).then((text) => {
			this.cache.set(f.path, { mtime: f.stat.mtime, text });
			if (body.isConnected || !hit) {
				renderPreview(body, text, ctx, 14, f.basename);
				setChecklist(body, text);
			}
		});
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
