// Правка карты во весь экран поверх Obsidian. Внутри — сессия: дверь ведёт в другое древо,
// путь над картой — назад. Каждое изменение через ~⅓ секунды ложится в свою заметку.

import { Modal, Notice, TFile } from "obsidian";
import { Camera, EditorOptions, SchemaViewPrefs } from "../core/editor";
import { sanitizeFileName } from "../core/inline";
import { MapDoc, MapNode } from "../core/model";
import { GraftResult } from "../core/graft";
import { MergeConflict, merge3 } from "../core/merge3";
import { MapSession, ParentFrame, SaveResult, SessionStore } from "../core/session";
import { SourceLink } from "../core/source";
import { ThreadMode } from "../core/threads";
import type MappaPlugin from "../main";
import { MapTarget, OutlineTarget } from "./target";

export interface MapModalOptions extends EditorOptions {
	/** карта только что создана кнопкой «Новая карта» */
	isNew?: boolean;
	/** файл новой карты ещё создаётся */
	fileReady?: Promise<TFile | null>;
	/** деревья, через которые сюда пришли (дверь во вклейке) */
	parents?: ParentFrame<MapTarget>[];
	/** что сделать после закрытия (новая карта: удалить нетронутую или переименовать) */
	afterClose?: (result: { changed: boolean; doc: MapDoc; file: TFile | null }) => void | Promise<void>;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i]);

/** заметки хранилища для сессии: чтение и запись карт, двери, входы */
export class VaultStore implements SessionStore<MapTarget> {
	constructor(
		private readonly plugin: MappaPlugin,
		private readonly fileReady: Promise<TFile | null>,
	) {}

	async load(ref: MapTarget): Promise<MapDoc | null> {
		const text = await ref.read();
		if (text === null || !ref.file) return null;
		return this.parse(ref, ref.file, text);
	}

	/** карта из текста заметки: конспект (0.12) — своим разбором */
	private parse(ref: MapTarget, file: TFile, text: string): MapDoc | null {
		return ref instanceof OutlineTarget ? ref.parse(text) : this.plugin.parseMap(file, ref.index, text);
	}

	/** записать карту. base — карта, какой её знала правка (0.9): если заметку за это время поменяли снаружи
	 *  (синхронизация с другого устройства), правки сливаются, а не затираются */
	async save(ref: MapTarget, doc: MapDoc, base?: string[] | null): Promise<SaveResult> {
		if (!ref.file) await this.fileReady;
		const file = ref.file;
		if (!file) return { ok: false };
		const ours = ref.docLines(doc);
		let merged = false;
		let conflicts: MergeConflict[] = [];
		const ok = await ref.write(
			ours,
			base
				? (cur, text) => {
						if (same(cur, ours) || same(cur, base)) return ours;
						const theirsDoc = this.parse(ref, file, text);
						if (!theirsDoc) return ours;
						const theirs = ref.docLines(theirsDoc);
						if (same(theirs, base) || same(theirs, ours)) return ours;
						const m = merge3(base, ours, theirs);
						// слитые строки — снова через карту: тот же вид, что пишет правка
						const next = ref.withLines(text, m.lines);
						const back = next !== null ? this.parse(ref, file, next) : null;
						const out = back ? ref.docLines(back) : m.lines;
						merged = !same(out, ours);
						conflicts = m.conflicts;
						return out;
					}
				: undefined,
		);
		if (!ok) new Notice("Mappa: карта в заметке не нашлась — последние изменения не записаны");
		else if (conflicts.length) void this.plugin.recordConflicts(file, conflicts);
		return { ok, merged };
	}

	same(a: MapTarget, b: MapTarget): boolean {
		return !!a.file && !!b.file && a.file.path === b.file.path && a.index === b.index;
	}

	door(target: string, from: MapTarget): MapTarget | null {
		const file = this.plugin.index.resolveMapFile(target, from.file?.path ?? "");
		return file ? new MapTarget(this.plugin.app, file, 0) : null;
	}

	doorInfo(target: string, from: MapTarget) {
		return this.plugin.doorInfo(target, from.file?.path ?? "");
	}

	entrances(ref: MapTarget) {
		if (!ref.file || ref.index !== 0) return [];
		return this.plugin.entrancesOf(ref.file);
	}

	echoText(target: string, id: string, from: MapTarget): string | null {
		return this.plugin.echoText(target, id, from.file?.path ?? "");
	}

	threads(from: MapTarget, doc: MapDoc) {
		if (!from.file) return { inner: [], outer: [] };
		return this.plugin.threadsFor(from.file, from.index, doc);
	}

	threadMode() {
		return this.plugin.threadMode();
	}

	setThreadMode(mode: ThreadMode) {
		this.plugin.setThreadMode(mode);
	}

	pickNodeLink(from: MapTarget, node: MapNode, doc: MapDoc) {
		return this.plugin.pickNodeLink(from.file, node, doc);
	}

	// ── одна мысль — много мест (1.4) ──

	places(from: MapTarget, doc: MapDoc) {
		return this.plugin.placer.places(from, doc);
	}

	around(from: MapTarget, node: MapNode, doc: MapDoc) {
		return this.plugin.placer.around(from, node, doc);
	}

	sameThought(from: MapTarget, text: string, node: MapNode, doc: MapDoc) {
		return this.plugin.placer.sameThought(from, text, node, doc);
	}

	lastParent(ref: MapTarget): MapTarget | null {
		return ref.file ? this.plugin.lastParent(ref.file, ref.index) : null;
	}

	rememberParent(ref: MapTarget, parent: MapTarget) {
		if (ref.file && parent.file) this.plugin.rememberParent(ref.file, ref.index, parent.file, parent.index);
	}

	linkExists(target: string, from: MapTarget): boolean {
		return this.plugin.linkExists(target, from.file?.path ?? "");
	}

	grow(from: MapTarget, node: MapNode, doc: MapDoc) {
		return this.plugin.grow(from.file, node, doc);
	}

	unGrow(token: string) {
		void this.plugin.unGrow(token);
	}

	// ── привязка (0.6.0) ──

	newBlockId(): string {
		return this.plugin.binder.newId();
	}

	doorDoc(target: string, from: MapTarget): MapDoc | null {
		return this.plugin.doorDoc(target, from.file?.path ?? "");
	}

	async attach(from: MapTarget, doc: MapDoc): Promise<string | null> {
		if (!from.file) await this.fileReady;
		if (!from.file) return null;
		return this.plugin.attachTree(from.file, doc);
	}

	nodeLink(from: MapTarget, node: MapNode): { label: string; ref: MapTarget; path: number[] } | null {
		return this.plugin.nodeLink(from.file?.path ?? "", node);
	}

	async copyLink(from: MapTarget, node: MapNode, doc: MapDoc): Promise<string | null> {
		if (!from.file) await this.fileReady;
		await this.save(from, doc);
		if (from.file) await this.plugin.index.update(from.file);
		return this.plugin.binder.copyLink(from.file, doc, node);
	}

	// ── «Влить» (0.6.2) ──

	mergeCheck(from: MapTarget, target: string, node: MapNode, doc: MapDoc): string | null {
		return this.plugin.merger.check(from, target, node, doc);
	}

	mergePrepare(from: MapTarget, target: string, node: MapNode, doc: MapDoc) {
		return this.plugin.merger.prepare(from, target, node, doc);
	}

	merged(from: MapTarget, token: string, result: GraftResult, doorBid: string | null, doorPath: number[]): Promise<boolean> {
		return this.plugin.merger.finish(from, token, result, doorBid, doorPath);
	}

	// ── вложения (0.6.3) ──

	embedOf(target: string, from: MapTarget) {
		return this.plugin.attacher.info(target, from.file?.path ?? "");
	}

	fillWindow(body: HTMLElement, target: string, from: MapTarget) {
		this.plugin.attacher.fill(body, target, from.file?.path ?? "");
	}

	editWindow(body: HTMLElement, target: string, from: MapTarget) {
		return this.plugin.attacher.edit(body, target, from.file?.path ?? "");
	}

	canEditWindow(body: HTMLElement) {
		return this.plugin.attacher.canEdit(body);
	}

	toggleTask(target: string, line: number, from: MapTarget) {
		void this.plugin.attacher.toggleTask(target, line, from.file?.path ?? "").catch((err) => this.plugin.reportError("пункт не отметился", err));
	}

	pickNote(from: MapTarget) {
		return this.plugin.attacher.pickNote(from.file?.path ?? "");
	}

	createNote(from: MapTarget, name: string) {
		return this.plugin.attacher.createNote(name, from.file?.path ?? "");
	}

	pickMap(from: MapTarget) {
		return this.plugin.attacher.pickMap(from.file?.path ?? "");
	}

	createMap(from: MapTarget, name: string) {
		return this.plugin.attacher.createMap(name, from.file?.path ?? "");
	}

	pickImage(from: MapTarget) {
		return this.plugin.attacher.pickImage(from.file?.path ?? "");
	}

	createSheet(from: MapTarget) {
		return this.plugin.sheets.create(from.file?.path ?? "");
	}

	// ── источники (0.12) ──

	sourceOf(link: SourceLink, from: MapTarget) {
		return this.plugin.sources.info(link, from.file?.path ?? "");
	}

	pickSource(from: MapTarget) {
		return this.plugin.sources.pick(from.file?.path ?? "");
	}

	unMerge(token: string) {
		void this.plugin.merger.undo(token);
	}

	// ── схема (0.7.0) ──

	schemaView(from: MapTarget) {
		return from.file ? this.plugin.schemaView(from.file, from.index) : null;
	}

	camera(from: MapTarget) {
		return from.file ? this.plugin.camera(from.file.path, from.index) : null;
	}

	saveCamera(from: MapTarget, c: Camera) {
		if (from.file) this.plugin.saveCamera(from.file.path, from.index, c);
	}

	opened(from: MapTarget) {
		// конспект картой (0.12) — не карта дашборда: в «Недавние» не попадает
		if (from.file && !(from instanceof OutlineTarget)) this.plugin.noteOpened(from.file.path, from.index);
	}

	helpOnce(topic?: "board") {
		return this.plugin.helpOnce(topic);
	}

	saveSchemaView(from: MapTarget, v: SchemaViewPrefs) {
		if (from.file) this.plugin.saveSchemaView(from.file, from.index, v);
	}
}

/** всё своё у окна правки — в одном поле. Имена полей подкласса не должны совпасть со служебными
 *  у окна Obsidian: в новых версиях у Modal есть свойства только для чтения, и присвоение им роняет окно */
interface ModalState {
	plugin: MappaPlugin;
	doc: MapDoc;
	target: MapTarget;
	opts: MapModalOptions;
	fileReady: Promise<TFile | null>;
	session: MapSession<MapTarget> | null;
	untrack: (() => void) | null;
	closedBy: { kind: "done" | "link" } | { kind: "text"; ref: MapTarget } | null;
	updateViewport: (() => void) | null;
}

export class MapModal extends Modal {
	private readonly mappa: ModalState;

	constructor(plugin: MappaPlugin, doc: MapDoc, target: MapTarget, opts: MapModalOptions = {}) {
		super(plugin.app);
		this.mappa = {
			plugin,
			doc,
			target,
			opts,
			fileReady: opts.fileReady ?? Promise.resolve(target.file),
			session: null,
			untrack: null,
			closedBy: null,
			updateViewport: null,
		};
	}

	onOpen() {
		this.modalEl.addClass("mappa-modal");
		this.containerEl.addClass("mappa-modal-container");
		this.titleEl.setText("Карта");
		this.contentEl.empty();
		try {
			this.startSession();
		} catch (err) {
			this.mappa.plugin.reportError("правка не открылась", err);
			this.mappa.session = null;
			this.close();
		}
	}

	private startSession() {
		const m = this.mappa;
		const session = new MapSession<MapTarget>(this.contentEl, new VaultStore(m.plugin, m.fileReady), {
			onDone: () => {
				m.closedBy = { kind: "done" };
				this.close();
			},
			onShowText: (ref) => {
				m.closedBy = { kind: "text", ref };
				this.close();
			},
			onOpenLink: (href, internal, ref) => {
				m.closedBy = { kind: "link" };
				const saved = m.session?.close() ?? Promise.resolve();
				this.close();
				void saved.then(() => m.plugin.openLink(href, internal, ref.file?.path ?? ""));
			},
			onEditor: () => m.updateViewport?.(),
			// окно поверх: картинка открывается во вкладке под ним — видно после «Готово»
			onSaveImage: async (png, title, ref) => `${await m.plugin.saveMapImage(png, title, ref.file?.path ?? "")} — во вкладке под этим окном`,
			onSaveFile: async (out, ref) => {
				const path = await m.plugin.saveExport(out, ref.file?.path ?? "");
				return out.open ? `${path} — во вкладке под этим окном` : path;
			},
			onError: (message) => new Notice(`Mappa: ${message}`),
			// окно заметки на карте: правка закрывается, заметка открывается вкладкой
			onOpenEmbed: (target, ref) => {
				m.closedBy = { kind: "link" };
				const saved = m.session?.close() ?? Promise.resolve();
				this.close();
				void saved.then(() => m.plugin.attacher.open(target, ref.file?.path ?? ""));
			},
			// рукописный лист — во весь экран поверх этого окна
			onOpenSheet: (target, ref) => void m.plugin.sheets.openEditor(target, ref.file?.path ?? ""),
			// источник (0.12): книга или страница — правка закрывается, книга открывается вкладкой
			onOpenSource: (link, _info, ref) => {
				m.closedBy = { kind: "link" };
				const saved = m.session?.close() ?? Promise.resolve();
				this.close();
				void saved.then(() => m.plugin.sources.open(link, ref.file?.path ?? ""));
			},
			// карточка книги — вкладкой (правка закрывается); конспект картой — поверх этого окна
			onSourceAction: (action, link, _info, ref) => {
				if (action === "outline") {
					void m.plugin.openOutlineOf(link, ref.file?.path ?? "");
					return;
				}
				m.closedBy = { kind: "link" };
				const saved = m.session?.close() ?? Promise.resolve();
				this.close();
				void saved.then(() => m.plugin.openSourceCard(link, ref.file?.path ?? ""));
			},
			// «Карты»: правка закрывается, открывается дашборд
			onHome: () => {
				m.closedBy = { kind: "link" };
				const saved = m.session?.close() ?? Promise.resolve();
				this.close();
				void saved.then(() => m.plugin.openDashboard());
			},
		});
		m.session = session;
		const { isNew: _n, fileReady: _f, parents, afterClose: _a, ...editorOpts } = m.opts;
		session.start(m.target, m.doc, editorOpts, parents ?? []);
		this.trackViewport();
		m.plugin.sessions.add(session);
	}

	/** клавиатура iPhone и iPad: окно занимает только видимую часть экрана */
	private trackViewport() {
		const m = this.mappa;
		const vv = window.visualViewport;
		if (!vv) return;
		const update = () => {
			this.modalEl.style.setProperty("--mappa-vh", `${Math.round(vv.height)}px`);
			this.modalEl.style.setProperty("--mappa-vtop", `${Math.round(vv.offsetTop)}px`);
			const ed = m.session?.editor;
			ed?.el.toggleClass("is-keyboard", window.innerHeight - vv.height > 120);
			ed?.onResize();
		};
		m.updateViewport = update;
		vv.addEventListener("resize", update);
		vv.addEventListener("scroll", update);
		update();
		m.untrack = () => {
			vv.removeEventListener("resize", update);
			vv.removeEventListener("scroll", update);
		};
	}

	onClose() {
		const m = this.mappa;
		const session = m.session;
		m.session = null;
		m.untrack?.();
		m.untrack = null;
		m.updateViewport = null;
		if (!session) return;
		m.plugin.sessions.delete(session);
		const saved = session.close();
		const first = session.firstResult();
		const path = session.path;
		this.contentEl.empty();
		const by = m.closedBy;
		void saved.then(async () => {
			const file = await m.fileReady;
			try {
				await m.opts.afterClose?.({ changed: first.changed, doc: first.doc ?? m.doc, file });
			} catch (err) {
				console.error("Mappa: после закрытия карты", err);
			}
			if (by?.kind === "text" && by.ref.file) await m.plugin.revealSource(by.ref.file, by.ref.index);
			// карты, которые правили, — сразу в указатель (дашборд, двери)
			for (const ref of path) if (ref.file) void m.plugin.index.update(ref.file);
		});
	}
}

/** имя заметки по центру карты: без запрещённых знаков, без повторов в папке */
export function freePath(plugin: MappaPlugin, folder: string, base: string, self?: TFile): string {
	const clean = sanitizeFileName(base) || "Карта";
	const prefix = folder ? `${folder}/` : "";
	// на iPhone и iPad регистр в именах файлов не различается
	const taken = new Set(
		plugin.app.vault
			.getAllLoadedFiles()
			.filter((f) => f !== self)
			.map((f) => f.path.toLowerCase()),
	);
	let path = `${prefix}${clean}.md`;
	let n = 2;
	while (taken.has(path.toLowerCase())) {
		path = `${prefix}${clean} ${n}.md`;
		n++;
	}
	return path;
}
