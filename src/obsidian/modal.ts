// Правка карты во весь экран поверх Obsidian. Внутри — сессия: дверь ведёт в другое древо,
// путь над картой — назад. Каждое изменение через ~⅓ секунды ложится в свою заметку.

import { Modal, Notice, TFile } from "obsidian";
import { EditorOptions } from "../core/editor";
import { sanitizeFileName } from "../core/inline";
import { MapDoc, MapNode } from "../core/model";
import { serializeDoc } from "../core/parse";
import { MapSession, ParentFrame, SessionStore } from "../core/session";
import type MappaPlugin from "../main";
import { MapTarget } from "./target";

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

/** заметки хранилища для сессии: чтение и запись карт, двери, входы */
export class VaultStore implements SessionStore<MapTarget> {
	constructor(
		private readonly plugin: MappaPlugin,
		private readonly fileReady: Promise<TFile | null>,
	) {}

	async load(ref: MapTarget): Promise<MapDoc | null> {
		const text = await ref.read();
		if (text === null || !ref.file) return null;
		return this.plugin.parseMap(ref.file, ref.index, text);
	}

	async save(ref: MapTarget, doc: MapDoc): Promise<void> {
		if (!ref.file) await this.fileReady;
		if (!ref.file) return;
		const ok = await ref.write(serializeDoc(doc));
		if (!ok) new Notice("Mappa: карта в заметке не нашлась — последние изменения не записаны");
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

	linkExists(target: string, from: MapTarget): boolean {
		return this.plugin.linkExists(target, from.file?.path ?? "");
	}

	grow(from: MapTarget, node: MapNode, doc: MapDoc) {
		return this.plugin.grow(from.file, node, doc);
	}

	unGrow(token: string) {
		void this.plugin.unGrow(token);
	}
}

export class MapModal extends Modal {
	private session: MapSession<MapTarget> | null = null;
	private readonly fileReady: Promise<TFile | null>;
	private untrack: (() => void) | null = null;
	private closedBy: { kind: "done" | "link" } | { kind: "text"; ref: MapTarget } | null = null;
	private updateViewport: (() => void) | null = null;

	constructor(
		private readonly plugin: MappaPlugin,
		private readonly doc: MapDoc,
		private readonly target: MapTarget,
		private readonly opts: MapModalOptions = {},
	) {
		super(plugin.app);
		this.fileReady = opts.fileReady ?? Promise.resolve(target.file);
	}

	onOpen() {
		this.modalEl.addClass("mappa-modal");
		this.containerEl.addClass("mappa-modal-container");
		this.titleEl.setText("Карта");
		this.contentEl.empty();
		try {
			this.startSession();
		} catch (err) {
			this.plugin.reportError("правка не открылась", err);
			this.session = null;
			this.close();
		}
	}

	private startSession() {
		const session = new MapSession<MapTarget>(this.contentEl, new VaultStore(this.plugin, this.fileReady), {
			onDone: () => {
				this.closedBy = { kind: "done" };
				this.close();
			},
			onShowText: (ref) => {
				this.closedBy = { kind: "text", ref };
				this.close();
			},
			onOpenLink: (href, internal, ref) => {
				this.closedBy = { kind: "link" };
				const saved = this.session?.close() ?? Promise.resolve();
				this.close();
				void saved.then(() => this.plugin.openLink(href, internal, ref.file?.path ?? ""));
			},
			onEditor: () => this.updateViewport?.(),
			onError: (message) => new Notice(`Mappa: ${message}`),
		});
		this.session = session;
		const { isNew: _n, fileReady: _f, parents, afterClose: _a, ...editorOpts } = this.opts;
		session.start(this.target, this.doc, editorOpts, parents ?? []);
		this.trackViewport();
		this.plugin.sessions.add(session);
	}

	/** клавиатура iPhone и iPad: окно занимает только видимую часть экрана */
	private trackViewport() {
		const vv = window.visualViewport;
		if (!vv) return;
		const update = () => {
			this.modalEl.style.setProperty("--mappa-vh", `${Math.round(vv.height)}px`);
			this.modalEl.style.setProperty("--mappa-vtop", `${Math.round(vv.offsetTop)}px`);
			const ed = this.session?.editor;
			ed?.el.toggleClass("is-keyboard", window.innerHeight - vv.height > 120);
			ed?.onResize();
		};
		this.updateViewport = update;
		vv.addEventListener("resize", update);
		vv.addEventListener("scroll", update);
		update();
		this.untrack = () => {
			vv.removeEventListener("resize", update);
			vv.removeEventListener("scroll", update);
		};
	}

	onClose() {
		const session = this.session;
		this.session = null;
		this.untrack?.();
		this.updateViewport = null;
		if (!session) return;
		this.plugin.sessions.delete(session);
		const saved = session.close();
		const first = session.firstResult();
		const path = session.path;
		this.contentEl.empty();
		const by = this.closedBy;
		void saved.then(async () => {
			const file = await this.fileReady;
			try {
				await this.opts.afterClose?.({ changed: first.changed, doc: first.doc ?? this.doc, file });
			} catch (err) {
				console.error("Mappa: после закрытия карты", err);
			}
			if (by?.kind === "text" && by.ref.file) await this.plugin.revealSource(by.ref.file, by.ref.index);
			// карты, которые правили, — сразу в указатель (дашборд, двери)
			for (const ref of path) if (ref.file) void this.plugin.index.update(ref.file);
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
