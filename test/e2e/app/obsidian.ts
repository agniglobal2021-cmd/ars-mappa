// Obsidian для стенда: настоящий main.ts плагина работает на этих классах.
// Поведение вкладок, видов и окон повторяет Obsidian 1.10 (WorkspaceLeaf.setViewState / open,
// View.open → onOpen, FileView.setState → onLoadFile, Modal.open/close) — то, на чём ломаются плагины.
// Заметки живут в памяти.

import { EditorState, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

// ── помощники DOM, которые Obsidian добавляет всем элементам ──

type DomInfo = string | { cls?: string | string[]; text?: string; attr?: Record<string, string>; type?: string; value?: string; placeholder?: string };
function applyInfo(el: HTMLElement, o?: DomInfo) {
	if (!o) return;
	if (typeof o === "string") {
		el.className = o;
		return;
	}
	if (o.cls) el.className = Array.isArray(o.cls) ? o.cls.join(" ") : o.cls;
	if (o.text !== undefined) el.textContent = o.text;
	if (o.attr) for (const [k, v] of Object.entries(o.attr)) el.setAttribute(k, v);
	// как в Obsidian: type, value, placeholder у полей ввода
	if (o.type !== undefined) el.setAttribute("type", o.type);
	if (o.value !== undefined) (el as HTMLInputElement).value = o.value;
	if (o.placeholder !== undefined) el.setAttribute("placeholder", o.placeholder);
}
const P = HTMLElement.prototype as unknown as Record<string, unknown>;
P.addClass = function (this: HTMLElement, ...c: string[]) {
	this.classList.add(...c);
};
P.removeClass = function (this: HTMLElement, ...c: string[]) {
	this.classList.remove(...c);
};
P.toggleClass = function (this: HTMLElement, c: string, on: boolean) {
	this.classList.toggle(c, on);
};
P.hasClass = function (this: HTMLElement, c: string) {
	return this.classList.contains(c);
};
P.empty = function (this: HTMLElement) {
	while (this.firstChild) this.removeChild(this.firstChild);
};
P.setText = function (this: HTMLElement, t: string) {
	this.textContent = t;
};
P.detach = function (this: HTMLElement) {
	this.remove();
};
P.isShown = function (this: HTMLElement) {
	return !!this.offsetParent;
};
P.createEl = function (this: HTMLElement, tag: string, o?: DomInfo, cb?: (e: HTMLElement) => void) {
	const e = document.createElement(tag);
	applyInfo(e, o);
	this.appendChild(e);
	cb?.(e);
	return e;
};
P.createDiv = function (this: HTMLElement, o?: DomInfo, cb?: (e: HTMLElement) => void) {
	return (this as unknown as { createEl: (t: string, o?: DomInfo, cb?: (e: HTMLElement) => void) => HTMLElement }).createEl("div", o, cb);
};
P.createSpan = function (this: HTMLElement, o?: DomInfo, cb?: (e: HTMLElement) => void) {
	return (this as unknown as { createEl: (t: string, o?: DomInfo, cb?: (e: HTMLElement) => void) => HTMLElement }).createEl("span", o, cb);
};
(window as unknown as Record<string, unknown>).createDiv = (o?: DomInfo) => {
	const e = document.createElement("div");
	applyInfo(e, o);
	return e;
};

declare global {
	interface Window {
		notices: string[];
		consoleErrors: string[];
		/** стенд 0.7.2: правка заметок прямо в окнах (true), или редактор не появляется ("broken") */
		liveEmbeds?: boolean | "broken";
	}
}
window.notices = [];
window.consoleErrors = [];

// ── события и компоненты ──

export interface EventRef {
	owner: Events;
	name: string;
	fn: (...a: unknown[]) => unknown;
}

export class Events {
	private _ev = new Map<string, EventRef[]>();
	on(name: string, fn: (...a: never[]) => unknown): EventRef {
		const ref: EventRef = { owner: this, name, fn: fn as (...a: unknown[]) => unknown };
		const list = this._ev.get(name) ?? [];
		list.push(ref);
		this._ev.set(name, list);
		return ref;
	}
	offref(ref: EventRef) {
		const list = this._ev.get(ref.name);
		if (list) this._ev.set(ref.name, list.filter((r) => r !== ref));
	}
	trigger(name: string, ...args: unknown[]) {
		for (const r of [...(this._ev.get(name) ?? [])]) r.fn(...args);
	}
}

export class Component {
	_loaded = false;
	private _cleanups: (() => void)[] = [];
	private _children: Component[] = [];
	load() {
		if (this._loaded) return;
		this._loaded = true;
		this.onload();
	}
	onload(): void {}
	unload() {
		if (!this._loaded) return;
		this._loaded = false;
		for (const c of this._children) c.unload();
		for (const c of this._cleanups.splice(0)) c();
		this.onunload();
	}
	onunload(): void {}
	addChild<T extends Component>(c: T): T {
		this._children.push(c);
		if (this._loaded) c.load();
		return c;
	}
	register(cb: () => void) {
		this._cleanups.push(cb);
	}
	registerEvent(ref: EventRef) {
		this._cleanups.push(() => ref.owner.offref(ref));
	}
	registerDomEvent(el: HTMLElement, type: string, fn: EventListener) {
		el.addEventListener(type, fn);
		this._cleanups.push(() => el.removeEventListener(type, fn));
	}
}

// ── файлы ──

export abstract class TAbstractFile {
	path = "";
	name = "";
	parent: TFolder | null = null;
	vault!: Vault;
}

export class TFile extends TAbstractFile {
	basename = "";
	extension = "";
	stat = { ctime: 0, mtime: 0, size: 0 };
}

export class TFolder extends TAbstractFile {
	children: TAbstractFile[] = [];
	isRoot() {
		return this.path === "/";
	}
}

let clock = Date.now() - 100000;

export class Vault extends Events {
	files = new Map<string, TAbstractFile>();
	data = new Map<string, string>();
	/** картинки и прочие двоичные файлы */
	binary = new Map<string, Uint8Array>();
	config: Record<string, unknown> = { useTab: true };
	root: TFolder;
	constructor() {
		super();
		this.root = new TFolder();
		this.root.path = "/";
		this.files.set("/", this.root);
	}
	getConfig(k: string) {
		return this.config[k];
	}
	private folderOf(path: string): TFolder {
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (!dir) return this.root;
		const f = this.files.get(dir);
		if (!(f instanceof TFolder)) throw new Error(`Folder does not exist: ${dir}`);
		return f;
	}
	seed(path: string, text: string) {
		const parts = path.split("/");
		let acc = "";
		for (const p of parts.slice(0, -1)) {
			acc = acc ? `${acc}/${p}` : p;
			if (!this.files.has(acc)) void this.createFolderSync(acc);
		}
		this.make(path, text);
	}
	private createFolderSync(path: string) {
		const f = new TFolder();
		f.path = path;
		f.name = path.split("/").pop()!;
		f.parent = this.folderOf(path);
		f.parent.children.push(f);
		this.files.set(path, f);
		return f;
	}
	private make(path: string, text: string): TFile {
		const f = new TFile();
		f.path = path;
		f.name = path.split("/").pop()!;
		f.extension = f.name.includes(".") ? f.name.slice(f.name.lastIndexOf(".") + 1) : "";
		f.basename = f.name.replace(/\.[^.]+$/, "");
		f.parent = this.folderOf(path);
		f.parent.children.push(f);
		f.stat = { ctime: clock, mtime: (clock += 1000), size: text.length };
		f.vault = this;
		this.files.set(path, f);
		this.data.set(path, text);
		return f;
	}
	async createFolder(path: string) {
		if (this.files.has(path)) throw new Error("Folder already exists.");
		return this.createFolderSync(path);
	}
	async create(path: string, text: string): Promise<TFile> {
		if ([...this.files.keys()].some((k) => k.toLowerCase() === path.toLowerCase())) throw new Error("File already exists.");
		const f = this.make(path, text);
		this.trigger("create", f);
		return f;
	}
	async read(f: TFile) {
		return this.data.get(f.path) ?? "";
	}
	async createBinary(path: string, data: ArrayBuffer): Promise<TFile> {
		if ([...this.files.keys()].some((k) => k.toLowerCase() === path.toLowerCase())) throw new Error("File already exists.");
		const f = this.make(path, "");
		this.binary.set(path, new Uint8Array(data.slice(0)));
		f.stat = { ...f.stat, size: data.byteLength };
		this.trigger("create", f);
		return f;
	}
	async modifyBinary(f: TFile, data: ArrayBuffer) {
		this.binary.set(f.path, new Uint8Array(data.slice(0)));
		f.stat = { ...f.stat, mtime: (clock += 1000), size: data.byteLength };
		this.trigger("modify", f);
	}
	async readBinary(f: TFile): Promise<ArrayBuffer> {
		const b = this.binary.get(f.path) ?? new Uint8Array(0);
		return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
	}
	async cachedRead(f: TFile) {
		return this.data.get(f.path) ?? "";
	}
	async modify(f: TFile, text: string) {
		this.data.set(f.path, text);
		f.stat = { ...f.stat, mtime: (clock += 1000), size: text.length };
		this.trigger("modify", f);
	}
	async process(f: TFile, fn: (s: string) => string) {
		const next = fn(this.data.get(f.path) ?? "");
		await this.modify(f, next);
		return next;
	}
	getAbstractFileByPath(path: string) {
		return this.files.get(path) ?? null;
	}
	/** все файлы: заметки, картинки и прочие */
	getFiles(): TFile[] {
		return [...this.files.values()].filter((f): f is TFile => f instanceof TFile);
	}
	private urls = new Map<string, string>();
	/** адрес картинки для <img>: на стенде — blob из двоичных данных */
	getResourcePath(f: TFile): string {
		const b = this.binary.get(f.path);
		if (!b) return `app://local/${encodeURI(f.path)}`;
		const key = `${f.path}@${f.stat.mtime}`;
		let u = this.urls.get(key);
		if (!u) {
			const ext = f.extension.toLowerCase();
			const type = ext === "svg" ? "image/svg+xml" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
			u = URL.createObjectURL(new Blob([b], { type }));
			this.urls.set(key, u);
		}
		return u;
	}
	getMarkdownFiles(): TFile[] {
		return [...this.files.values()].filter((f): f is TFile => f instanceof TFile && f.extension === "md");
	}
	getAllLoadedFiles() {
		return [...this.files.values()];
	}
	remove(f: TAbstractFile) {
		this.files.delete(f.path);
		this.data.delete(f.path);
		if (f.parent) f.parent.children = f.parent.children.filter((c) => c !== f);
		this.trigger("delete", f);
	}
	rename(f: TFile, path: string) {
		const old = f.path;
		this.files.delete(old);
		const text = this.data.get(old) ?? "";
		this.data.delete(old);
		f.path = path;
		f.name = path.split("/").pop()!;
		f.basename = f.name.replace(/\.[^.]+$/, "");
		this.files.set(path, f);
		this.data.set(path, text);
		this.trigger("rename", f, old);
	}
}

/** телефон или планшет — как на стенде: класс is-phone у body ставит iPhone */
export const Platform = {
	get isPhone() {
		return document.body.classList.contains("is-phone");
	},
	isMobile: true,
	get isTablet() {
		return !document.body.classList.contains("is-phone");
	},
};

export function normalizePath(p: string) {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "") || "/";
}

export function getLinkpath(s: string): string {
	return s.split("|")[0].split("#")[0];
}

class MetadataCache extends Events {
	resolvedLinks: Record<string, Record<string, number>> = {};
	constructor(private readonly vault: Vault) {
		super();
	}
	getFirstLinkpathDest(linkpath: string, _source: string): TFile | null {
		const lp = linkpath.replace(/\.md$/, "");
		const all = this.vault.getMarkdownFiles();
		const md = all.find((f) => f.path.replace(/\.md$/, "") === lp) ?? all.find((f) => f.basename === lp.split("/").pop()) ?? null;
		if (md) return md;
		// картинки и прочие файлы — по пути или имени с расширением
		const any = this.vault.getFiles().filter((f) => f.extension !== "md");
		return any.find((f) => f.path === linkpath) ?? any.find((f) => f.name === linkpath.split("/").pop()) ?? null;
	}
	fileToLinktext(file: TFile, _source: string, _omit?: boolean) {
		const same = this.vault.getMarkdownFiles().filter((f) => f.basename === file.basename);
		return same.length > 1 ? file.path.replace(/\.md$/, "") : file.basename;
	}
	/** свойства заметки (0.7.2: вид окна выбирает по ним); без свойств — как раньше, null.
	 *  Простой YAML, как его пишет Obsidian: строки (в кавычках и без), числа, списки строк (0.12: карточки книг) */
	getFileCache(f?: TFile) {
		const text = f ? this.vault.data.get(f.path) : undefined;
		const m = text ? /^---\n([\s\S]*?)\n---/.exec(text) : null;
		if (!m) return null;
		const frontmatter: Record<string, unknown> = {};
		const un = (v: string): unknown => {
			const t = v.trim();
			if (/^".*"$/.test(t)) return JSON.parse(t);
			if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
			return t;
		};
		let key = "";
		for (const line of m[1].split("\n")) {
			const item = /^\s+-\s+(.*)$/.exec(line);
			if (item && key) {
				if (!Array.isArray(frontmatter[key])) frontmatter[key] = [];
				(frontmatter[key] as unknown[]).push(un(item[1]));
				continue;
			}
			const kv = /^([^\s:][^:]*):\s*(.*)$/.exec(line);
			if (kv) {
				key = kv[1].trim();
				frontmatter[key] = kv[2].trim() === "" ? null : un(kv[2]);
			}
		}
		return { frontmatter };
	}
}

class FileManager {
	/** папка вложений из настроек «Файлы и ссылки» */
	attachments = "06 Other/Archive/Files";
	constructor(private readonly app: App) {}
	/** куда ложатся новые заметки: «в ту же папку, что и текущая» */
	getNewFileParent(source: string): TFolder {
		const dir = source.includes("/") ? source.slice(0, source.lastIndexOf("/")) : "";
		const f = dir ? this.app.vault.getAbstractFileByPath(dir) : this.app.vault.root;
		return f instanceof TFolder ? f : this.app.vault.root;
	}
	async getAvailablePathForAttachment(name: string, _source?: string): Promise<string> {
		const dot = name.lastIndexOf(".");
		const base = dot > 0 ? name.slice(0, dot) : name;
		const ext = dot > 0 ? name.slice(dot) : "";
		const dir = this.attachments;
		let p = `${dir}/${name}`;
		for (let i = 1; this.app.vault.getAbstractFileByPath(p); i++) p = `${dir}/${base} ${i}${ext}`;
		return p;
	}
	async trashFile(f: TAbstractFile) {
		this.app.vault.remove(f);
	}
	/** ссылка на заметку, как её пишет Obsidian с вики-ссылками: по имени, если оно единственное */
	generateMarkdownLink(f: TFile, _source: string, subpath = "", alias = ""): string {
		const twins = this.app.vault.getFiles().filter((x) => x.basename === f.basename && x.extension === "md").length;
		const target = twins > 1 ? f.path.replace(/\.md$/, "") : f.basename;
		return `[[${target}${subpath}${alias ? `|${alias}` : ""}]]`;
	}
	async renameFile(f: TFile, path: string) {
		this.app.vault.rename(f, path);
	}
	/** свойства заметки — простой YAML: строки и списки строк */
	async processFrontMatter(f: TFile, fn: (fm: Record<string, unknown>) => void) {
		const text = this.app.vault.data.get(f.path) ?? "";
		const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
		const fm: Record<string, unknown> = {};
		let key = "";
		for (const l of m ? m[1].split("\n") : []) {
			const kv = /^([^\s:][^:]*):\s*(.*)$/.exec(l);
			const item = /^\s+-\s+(.*)$/.exec(l);
			const un = (v: string) => (/^".*"$/.test(v) ? JSON.parse(v) : v);
			if (kv) {
				key = kv[1];
				fm[key] = kv[2] === "" ? [] : un(kv[2]);
			} else if (item && key) (fm[key] as unknown[]).push(un(item[1]));
		}
		fn(fm);
		const out = Object.entries(fm).map(([k, v]) => (Array.isArray(v) ? `${k}:\n${v.map((x) => `  - ${JSON.stringify(x)}`).join("\n")}` : `${k}: ${JSON.stringify(v)}`));
		const body = m ? text.slice(m[0].length) : text;
		await this.app.vault.modify(f, `---\n${out.join("\n")}\n---\n${body}`);
	}
}

// ── виды и вкладки (как в Obsidian 1.10) ──

export interface ViewState {
	type: string;
	state?: Record<string, unknown>;
	active?: boolean;
	icon?: string;
	title?: string;
}

export abstract class View extends Component {
	app: App;
	leaf: WorkspaceLeaf;
	containerEl: HTMLElement;
	navigation = false;
	icon = "lucide-file";
	constructor(leaf: WorkspaceLeaf) {
		super();
		this.app = leaf.app;
		this.leaf = leaf;
		this.containerEl = createDiv("workspace-leaf-content");
		this.containerEl.setAttribute("data-type", this.getViewType());
	}
	async open(parentEl: HTMLElement) {
		parentEl.appendChild(this.containerEl);
		this.load();
		await this.onOpen();
	}
	async close() {
		this.containerEl.remove();
		await this.onClose();
		this.unload();
	}
	protected async onOpen(): Promise<void> {}
	protected async onClose(): Promise<void> {}
	abstract getViewType(): string;
	getIcon() {
		return this.icon;
	}
	getDisplayText() {
		return "";
	}
	getState(): Record<string, unknown> {
		return {};
	}
	async setState(_state: unknown, _result: unknown): Promise<void> {}
	onResize() {}
	onPaneMenu(_menu: Menu, _source: string) {}
}

export abstract class ItemView extends View {
	headerEl: HTMLElement;
	contentEl: HTMLElement;
	titleEl: HTMLElement;
	constructor(leaf: WorkspaceLeaf) {
		super(leaf);
		this.headerEl = this.containerEl.createDiv("view-header");
		this.titleEl = this.headerEl.createDiv("view-header-title");
		this.contentEl = this.containerEl.createDiv("view-content");
	}
	addAction(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
		let actions = this.headerEl.querySelector<HTMLElement>(".view-actions");
		if (!actions) actions = this.headerEl.createDiv("view-actions");
		const a = document.createElement("a");
		a.className = "clickable-icon view-action";
		a.setAttribute("aria-label", title);
		a.dataset.icon = icon;
		a.addEventListener("click", (e) => callback(e));
		actions.appendChild(a);
		return a;
	}
}

export abstract class FileView extends ItemView {
	file: TFile | null = null;
	allowNoFile = false;
	constructor(leaf: WorkspaceLeaf) {
		super(leaf);
		this.navigation = true;
	}
	getState() {
		return this.file ? { file: this.file.path } : {};
	}
	async setState(state: { file?: string }, result: { close?: boolean }) {
		if (state && typeof state.file === "string") {
			const f = this.app.vault.getAbstractFileByPath(state.file);
			await this.loadFile(f instanceof TFile ? f : null);
		}
		if (!this.file && !this.allowNoFile) result.close = true;
	}
	async loadFile(f: TFile | null) {
		if (this.file === f) return;
		if (this.file) await this.onUnloadFile(this.file);
		this.file = null;
		if (!f) return;
		this.file = f;
		try {
			await this.onLoadFile(f);
		} catch (err) {
			this.file = null;
			console.error(err);
		}
		this.titleEl.setText(this.getDisplayText());
	}
	async onLoadFile(_f: TFile) {}
	async onUnloadFile(_f: TFile) {}
	protected async onClose() {
		this.contentEl.empty();
		await this.loadFile(null);
	}
	getDisplayText() {
		return this.file?.basename ?? "";
	}
}

export abstract class EditableFileView extends FileView {}

export abstract class TextFileView extends EditableFileView {
	data = "";
	requestSave: () => void;
	constructor(leaf: WorkspaceLeaf) {
		super(leaf);
		this.requestSave = () => {
			window.setTimeout(() => {
				if (this.file) void this.app.vault.modify(this.file, this.getViewData());
			}, 50);
		};
	}
	async onLoadFile(f: TFile) {
		this.data = await this.app.vault.read(f);
		this.setViewData(this.data, true);
	}
	abstract setViewData(data: string, clear: boolean): void;
	abstract getViewData(): string;
	abstract clear(): void;
}

class EmptyView extends ItemView {
	getViewType() {
		return "empty";
	}
}

/** картинка во вкладке, как у Obsidian */
class ImageView extends FileView {
	getViewType() {
		return "image";
	}
	async onLoadFile(f: TFile) {
		const b = this.app.vault.binary.get(f.path);
		if (!b) return;
		const img = document.createElement("img");
		img.src = URL.createObjectURL(new Blob([b], { type: "image/png" }));
		this.contentEl.empty();
		this.contentEl.appendChild(img);
	}
}

export class MarkdownView extends TextFileView {
	editor = {
		getValue: () => this.data,
		setCursor: () => {},
		getLine: () => "",
		replaceRange: () => {},
	};
	getViewType() {
		return "markdown";
	}
	getMode() {
		return "preview";
	}
	/** вклейки плагинов в режиме чтения: выгрузить, когда заметка нарисована заново */
	private mockChildren: Component[] = [];
	setViewData(d: string) {
		this.data = d;
		for (const c of this.mockChildren) c.unload();
		this.mockChildren = [];
		this.contentEl.empty();
		// режим чтения: строка — абзац, [[ссылки]] — ссылки Obsidian, ![[…]] — вклейка; потом — обработчики плагинов
		const box = this.contentEl.createDiv({ cls: "markdown-preview-view" });
		for (const line of d.split("\n")) {
			const p = box.createDiv({ cls: "mock-line" });
			for (const part of line.split(/(!?\[\[[^\]]+\]\])/)) {
				const e = /^!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(part);
				if (e) {
					const s = document.createElement("span");
					s.className = "internal-embed";
					s.setAttribute("src", e[1]);
					s.setAttribute("alt", e[2] ?? e[1]);
					s.textContent = e[1];
					p.appendChild(s);
					continue;
				}
				const m = /^\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(part);
				if (!m) {
					p.appendChild(document.createTextNode(part));
					continue;
				}
				const a = document.createElement("a");
				a.className = "internal-link";
				a.dataset.href = m[1];
				a.setAttribute("href", m[1]);
				a.textContent = m[2] ?? m[1];
				p.appendChild(a);
			}
		}
		const ctx = {
			sourcePath: this.file?.path ?? "",
			getSectionInfo: () => null,
			addChild: (c: Component) => {
				c.load();
				this.mockChildren.push(c);
			},
		};
		for (const fn of this.app.postProcessors) fn(box, ctx);
	}
	getViewData() {
		return this.data;
	}
	clear() {}
}

export class WorkspaceLeaf extends Events {
	app: App;
	view: View;
	containerEl: HTMLElement;
	working = false;
	id = Math.random().toString(36).slice(2);
	constructor(app: App) {
		super();
		this.app = app;
		this.containerEl = createDiv("workspace-leaf");
		this.view = new EmptyView(this);
	}
	async setViewState(state: ViewState, _eState?: unknown) {
		if (this.working) return;
		this.working = true;
		try {
			let view = this.view;
			const result: { close?: boolean } = {};
			if (state.type !== view.getViewType()) {
				const creator = this.app.viewRegistry.get(state.type);
				view = creator ? creator(this) : new EmptyView(this);
				await this.open(view);
			}
			try {
				await view.setState(state.state ?? {}, result);
			} catch (err) {
				console.error(err);
			}
			if (result.close) await this.open(new EmptyView(this));
			if (state.active) this.app.workspace.setActiveLeaf(this);
		} finally {
			this.working = false;
		}
		// как в Obsidian: вкладка поменялась — раскладка поменялась
		this.app.workspace.trigger("layout-change");
	}
	async open(view: View) {
		const old = this.view;
		if (old && old !== view) await old.close();
		this.containerEl.replaceChildren();
		this.view = view;
		try {
			await view.open(this.containerEl);
		} catch (err) {
			// так же, как Obsidian: вкладка остаётся, но без содержимого
			console.error("Failed to open view", err);
		}
		return view;
	}
	getViewState(): ViewState {
		return { type: this.view.getViewType(), state: this.view.getState(), icon: this.view.getIcon(), title: this.view.getDisplayText() };
	}
	async openFile(file: TFile, o: { state?: Record<string, unknown>; active?: boolean } = {}) {
		const type = file.extension === "md" ? "markdown" : ["png", "jpg", "jpeg", "gif", "webp"].includes(file.extension) ? "image" : "empty";
		await this.setViewState({ type, state: { ...(o.state ?? {}), file: file.path }, active: o.active });
	}
	getDisplayText() {
		return this.view.getDisplayText();
	}
	detach() {
		void this.view.close();
		this.containerEl.remove();
		this.app.workspace.leaves = this.app.workspace.leaves.filter((l) => l !== this);
		if (this.app.workspace.activeLeaf === this) this.app.workspace.activeLeaf = this.app.workspace.leaves[0] ?? null;
		this.app.workspace.showActive();
	}
	isVisible() {
		return this.containerEl.isConnected && this.containerEl.style.display !== "none";
	}
	async loadIfDeferred() {}
}

class Workspace extends Events {
	leaves: WorkspaceLeaf[] = [];
	activeLeaf: WorkspaceLeaf | null = null;
	readonly el: HTMLElement;
	layoutReady = true;
	constructor(private readonly app: App) {
		super();
		this.el = createDiv("workspace-tab-container");
		this.el.style.cssText = "position:absolute;inset:0;";
	}
	private add(): WorkspaceLeaf {
		const leaf = new WorkspaceLeaf(this.app);
		leaf.containerEl.style.cssText = "position:absolute;inset:0;display:flex;flex-direction:column;";
		this.leaves.push(leaf);
		this.el.appendChild(leaf.containerEl);
		this.setActiveLeaf(leaf);
		return leaf;
	}
	/** сколько раз просили вкладку рядом (split) — стенд проверяет, что окно открылось справа от карты */
	splits = 0;
	getLeaf(newLeaf?: boolean | string, _dir?: string): WorkspaceLeaf {
		if (!newLeaf && this.activeLeaf) return this.activeLeaf;
		if (newLeaf === "split") this.splits++;
		return this.add();
	}
	getMostRecentLeaf() {
		return this.activeLeaf;
	}
	getLeavesOfType(type: string) {
		return this.leaves.filter((l) => l.view.getViewType() === type);
	}
	iterateAllLeaves(cb: (l: WorkspaceLeaf) => void) {
		for (const l of [...this.leaves]) cb(l);
	}
	setActiveLeaf(leaf: WorkspaceLeaf, _o?: unknown) {
		this.activeLeaf = leaf;
		this.showActive();
	}
	showActive() {
		for (const l of this.leaves) l.containerEl.style.display = l === this.activeLeaf ? "flex" : "none";
	}
	getActiveFile() {
		const v = this.activeLeaf?.view;
		return v instanceof FileView ? v.file : null;
	}
	onLayoutReady(cb: () => void) {
		cb();
	}
	async openLinkText(link: string, source: string) {
		const f = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(link), source);
		window.notices.push(`openLinkText:${link}`);
		if (f) await this.getLeaf(false).openFile(f);
	}
}

// ── отрисовка Markdown и встраивания (0.7.2): как Canvas правит заметку на карточке ──

/** блоки ```язык, которые рисуют плагины */
export class MarkdownPreviewRenderer {
	static codeBlockPostProcessors: Record<string, (src: string, el: HTMLElement) => void> = {};
}
(window as unknown as { MarkdownPreviewRenderer: unknown }).MarkdownPreviewRenderer = MarkdownPreviewRenderer;

export const MarkdownRenderer = {
	async render(_app: App, text: string, el: HTMLElement, _path: string, _c: Component) {
		const re = /^```([^\s`]+)\n([\s\S]*?)\n```$/gm;
		let at = 0;
		const para = (t: string) => {
			for (const line of t.split("\n")) if (line.trim()) el.createEl("p", { text: line.replace(/^#+\s*/, "") });
		};
		for (let m = re.exec(text); m; m = re.exec(text)) {
			para(text.slice(at, m.index));
			const box = el.createDiv({ cls: `block-language-${m[1]}` });
			const fn = MarkdownPreviewRenderer.codeBlockPostProcessors[m[1]];
			if (fn) fn(m[2], box);
			else box.setText(m[2]);
			at = m.index + m[0].length;
		}
		para(text.slice(at));
	},
};

/** встраивание заметки с правкой: редактор CodeMirror, пишет сам с задержкой (как requestSave) */
class MdEmbed {
	editable = false;
	private view: EditorView | null = null;
	private text = "";
	private timer = 0;
	constructor(
		private app: App,
		private containerEl: HTMLElement,
		private file: TFile,
	) {}
	load() {}
	async loadFile() {
		this.text = await this.app.vault.read(this.file);
	}
	showEditor() {
		if (window.liveEmbeds === "broken") return;
		this.containerEl.createDiv({ cls: "markdown-embed-title", text: this.file.basename });
		const host = this.containerEl.createDiv({ cls: "markdown-source-view mod-cm6" });
		this.view = new EditorView({
			state: EditorState.create({
				doc: this.text,
				extensions: [
					EditorView.lineWrapping,
					EditorView.updateListener.of((u) => {
						if (!u.docChanged) return;
						window.clearTimeout(this.timer);
						this.timer = window.setTimeout(() => void this.app.vault.modify(this.file, u.state.doc.toString()), 2000);
					}),
				],
			}),
			parent: host,
		});
	}
	unload() {
		// как в Obsidian: несохранённое не дописывается само — Mappa записывает его при «готово»
		window.clearTimeout(this.timer);
		this.view?.destroy();
		this.view = null;
	}
}

export class App {
	/** встраивание заметок с правкой — только когда стенд его включил (window.liveEmbeds) */
	get embedRegistry() {
		if (!window.liveEmbeds) return undefined;
		return {
			embedByExtension: {
				md: (ctx: { app: App; containerEl: HTMLElement }, file: TFile) => new MdEmbed(ctx.app, ctx.containerEl, file),
			} as Record<string, unknown>,
		};
	}
	vault = new Vault();
	metadataCache = new MetadataCache(this.vault);
	fileManager = new FileManager(this);
	workspace: Workspace;
	viewRegistry = new Map<string, (leaf: WorkspaceLeaf) => View>();
	ribbon: { icon: string; title: string; cb: () => void }[] = [];
	commands = new Map<string, { name: string; callback?: () => void }>();
	/** обработчики режима чтения и расширения редактора от плагинов */
	postProcessors: ((el: HTMLElement, ctx: unknown) => void)[] = [];
	editorExtensions: unknown[] = [];
	/** встроенные плагины Obsidian: «Ежедневные заметки» — как настроены у меня */
	internalPlugins = {
		getPluginById: (id: string) =>
			id === "daily-notes" ? { instance: { options: { folder: "04 Personal/Daily Notes", format: "DD MMMM YYYY", template: "06 Other/Templates/Шаблон ежедневной заметки" } } } : null,
	};
	/** сторонние плагины: стенд кладёт свои в window.__plugins (0.12: Читальня — ars-reader) */
	plugins = {
		getPlugin: (id: string) => ((window as unknown as { __plugins?: Record<string, unknown> }).__plugins ?? {})[id] ?? null,
	};
	constructor() {
		this.workspace = new Workspace(this);
		this.viewRegistry.set("markdown", (leaf) => new MarkdownView(leaf));
		this.viewRegistry.set("image", (leaf) => new ImageView(leaf));
		// свойства заметки разобраны заново — как «changed» у Obsidian, чуть позже записи
		const changed = (f: TAbstractFile) => {
			if (f instanceof TFile && f.extension === "md") window.setTimeout(() => this.metadataCache.trigger("changed", f), 0);
		};
		this.vault.on("modify", changed);
		this.vault.on("create", changed);
	}
}

export interface PluginManifest {
	id: string;
	name: string;
	version: string;
}

export class Plugin extends Component {
	private stored: unknown = null;
	constructor(
		public app: App,
		public manifest: PluginManifest,
	) {
		super();
	}
	async loadData() {
		return this.stored;
	}
	async saveData(d: unknown) {
		this.stored = d;
	}
	addRibbonIcon(icon: string, title: string, cb: () => void) {
		this.app.ribbon.push({ icon, title, cb });
		return createDiv();
	}
	addCommand(c: { id: string; name: string; callback?: () => void }) {
		this.app.commands.set(c.id, c);
		return c;
	}
	registerView(type: string, creator: (leaf: WorkspaceLeaf) => View) {
		this.app.viewRegistry.set(type, creator);
	}
	registerEditorExtension(ext: unknown) {
		this.app.editorExtensions.push(ext);
	}
	registerMarkdownPostProcessor(fn: (el: HTMLElement, ctx: unknown) => void) {
		this.app.postProcessors.push(fn);
	}
	addSettingTab() {}
}

export class Modal {
	app: App;
	containerEl: HTMLElement;
	modalEl: HTMLElement;
	titleEl: HTMLElement;
	contentEl: HTMLElement;
	bgEl: HTMLElement;
	constructor(app: App) {
		this.app = app;
		this.containerEl = createDiv("modal-container");
		this.bgEl = this.containerEl.createDiv("modal-bg");
		this.modalEl = this.containerEl.createDiv("modal");
		this.modalEl.createDiv("modal-close-button");
		this.titleEl = this.modalEl.createDiv("modal-title");
		this.contentEl = this.modalEl.createDiv("modal-content");
	}
	open() {
		if (this.containerEl.parentNode) return;
		document.body.appendChild(this.containerEl);
		this.onOpen();
	}
	close() {
		this.containerEl.remove();
		this.onClose();
	}
	onOpen() {}
	onClose() {}
}

/** окно выбора с поиском, как у Obsidian: поле сверху, варианты под ним, касание — выбор */
export abstract class SuggestModal<T> extends Modal {
	inputEl: HTMLInputElement;
	resultContainerEl: HTMLElement;
	limit = 100;
	constructor(app: App) {
		super(app);
		this.modalEl.addClass("prompt");
		this.inputEl = document.createElement("input");
		this.inputEl.className = "prompt-input";
		this.modalEl.insertBefore(this.inputEl, this.contentEl);
		this.resultContainerEl = this.modalEl.createDiv("prompt-results");
		this.inputEl.addEventListener("input", () => this.updateList());
	}
	setPlaceholder(p: string) {
		this.inputEl.placeholder = p;
	}
	setInstructions(_i: unknown) {}
	onOpen() {
		this.updateList();
		this.inputEl.focus();
	}
	private updateList() {
		const items = this.getSuggestions(this.inputEl.value).slice(0, this.limit);
		this.resultContainerEl.empty();
		for (const it of items) {
			const el = this.resultContainerEl.createDiv("suggestion-item");
			this.renderSuggestion(it, el);
			el.addEventListener("click", (e) => {
				this.close();
				this.onChooseSuggestion(it, e);
			});
		}
	}
	abstract getSuggestions(q: string): T[];
	abstract renderSuggestion(v: T, el: HTMLElement): void;
	abstract onChooseSuggestion(v: T, e: Event): void;
}

/** moment для стенда: всегда 3 декабря 2026, месяцы по-русски — как в моих ежедневных заметках */
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
export function moment() {
	const d = new Date(2026, 11, 3, 14, 5);
	const two = (n: number) => String(n).padStart(2, "0");
	return {
		format: (f: string) =>
			f.replace(/YYYY|MMMM|MM|DD|HH|mm/g, (t) =>
				t === "YYYY" ? String(d.getFullYear()) : t === "MMMM" ? MONTHS[d.getMonth()] : t === "MM" ? two(d.getMonth() + 1) : t === "DD" ? two(d.getDate()) : t === "HH" ? two(d.getHours()) : two(d.getMinutes()),
			),
	};
}

export class Notice {
	constructor(msg: string | DocumentFragment, _t?: number) {
		window.notices.push(typeof msg === "string" ? msg : msg.textContent ?? "");
	}
}

export class Menu {
	items: { title: string; onClick?: () => void }[] = [];
	addItem(cb: (i: MenuItemBuilder) => void) {
		const it = { title: "", onClick: undefined as (() => void) | undefined };
		const b: MenuItemBuilder = {
			setTitle: (t: string) => ((it.title = t), b),
			setIcon: () => b,
			setSection: () => b,
			onClick: (fn: () => void) => ((it.onClick = fn), b),
		};
		cb(b);
		this.items.push(it);
		return this;
	}
	addSeparator() {
		return this;
	}
	/** меню на экране, как в Obsidian: пункты — кнопки (касание пункта — то же касание, что откроет выбор файла) */
	showAtPosition(at?: { x: number; y: number }) {
		(window as unknown as { lastMenu: Menu }).lastMenu = this;
		document.querySelectorAll("body > .menu").forEach((m) => m.remove());
		const el = document.createElement("div");
		el.className = "menu";
		el.style.cssText = `position:fixed;z-index:1000;left:${Math.round(at?.x ?? 40)}px;top:${Math.round(at?.y ?? 40)}px;background:#fff;border:1px solid #888;min-width:200px;font:14px sans-serif;`;
		for (const it of this.items) {
			const b = document.createElement("div");
			b.className = "menu-item";
			b.textContent = it.title;
			b.style.cssText = "padding:12px 14px;";
			b.addEventListener("click", () => {
				el.remove();
				it.onClick?.();
			});
			el.appendChild(b);
		}
		document.body.appendChild(el);
		// как в Obsidian: меню целиком на экране
		const r = el.getBoundingClientRect();
		if (r.bottom > window.innerHeight - 8) el.style.top = `${Math.max(8, window.innerHeight - 8 - r.height)}px`;
		if (r.right > window.innerWidth - 8) el.style.left = `${Math.max(8, window.innerWidth - 8 - r.width)}px`;
		// касание мимо меню — закрыть
		const off = (e: Event) => {
			if (el.contains(e.target as Node)) return;
			el.remove();
			document.removeEventListener("pointerdown", off, true);
		};
		window.setTimeout(() => document.addEventListener("pointerdown", off, true), 0);
		return this;
	}
}
interface MenuItemBuilder {
	setTitle(t: string): MenuItemBuilder;
	setIcon(i: string): MenuItemBuilder;
	setSection(s: string): MenuItemBuilder;
	onClick(fn: () => void): MenuItemBuilder;
}

export class MarkdownRenderChild extends Component {
	constructor(public containerEl: HTMLElement) {
		super();
	}
}

export class PluginSettingTab {
	containerEl = createDiv();
	constructor(
		public app: App,
		public plugin: Plugin,
	) {}
}
export class Setting {
	constructor(_el: HTMLElement) {}
	setName() {
		return this;
	}
	setDesc() {
		return this;
	}
	addText() {
		return this;
	}
}
export class AbstractInputSuggest<T> {
	constructor(
		public app: App,
		_el: HTMLInputElement,
	) {}
	close() {}
	protected getSuggestions(_q: string): T[] {
		return [];
	}
}

export function addIcon() {}

export const editorLivePreviewField = StateField.define<boolean>({ create: () => true, update: (v) => v });
export const editorInfoField = StateField.define<{ file: TFile | null }>({ create: () => ({ file: null }), update: (v) => v });

export type MarkdownFileInfo = { file: TFile | null };
export type Editor = unknown;
export type MarkdownPostProcessorContext = unknown;
