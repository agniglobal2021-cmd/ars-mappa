// Правка карты во весь экран поверх Obsidian. Каждое изменение через ~⅓ секунды ложится в список заметки.

import { Modal, Notice, TFile } from "obsidian";
import { MapEditor } from "../core/editor";
import { sanitizeFileName } from "../core/inline";
import { MapDoc } from "../core/model";
import { serializeDoc } from "../core/parse";
import type MappaPlugin from "../main";
import { MapTarget } from "./target";

export interface MapModalOptions {
	/** карта только что создана кнопкой «Новая карта» */
	isNew?: boolean;
	/** сразу печатать центр карты */
	editRoot?: boolean;
	selectRootText?: boolean;
	/** файл новой карты ещё создаётся */
	fileReady?: Promise<TFile | null>;
	/** что сделать после закрытия (новая карта: удалить нетронутую или переименовать) */
	afterClose?: (result: { changed: boolean; doc: MapDoc; file: TFile | null }) => void | Promise<void>;
}

const SAVE_DELAY = 350;

export class MapModal extends Modal {
	private editor: MapEditor | null = null;
	private timer: number | null = null;
	private dirty = false;
	private saving: Promise<void> = Promise.resolve();
	private readonly fileReady: Promise<TFile | null>;
	private untrack: (() => void) | null = null;
	private closedBy: "done" | "text" | "link" | null = null;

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
		const sourcePath = () => this.target.file?.path ?? "";
		this.editor = new MapEditor(
			this.contentEl,
			this.doc,
			{
				onChange: () => this.scheduleSave(),
				onDone: () => {
					this.closedBy = "done";
					this.close();
				},
				onShowText: () => {
					this.closedBy = "text";
					this.close();
				},
				onOpenLink: (href, internal) => {
					this.closedBy = "link";
					this.close();
					void this.saving.then(() => this.plugin.openLink(href, internal, sourcePath()));
				},
				linkExists: (t) => this.plugin.linkExists(t, sourcePath()),
			},
			{ editRoot: this.opts.editRoot, selectRootText: this.opts.selectRootText },
		);
		this.trackViewport();
		this.editor.start();
	}

	/** клавиатура iPhone и iPad: окно занимает только видимую часть экрана */
	private trackViewport() {
		const vv = window.visualViewport;
		if (!vv) return;
		const update = () => {
			this.modalEl.style.setProperty("--mappa-vh", `${Math.round(vv.height)}px`);
			this.modalEl.style.setProperty("--mappa-vtop", `${Math.round(vv.offsetTop)}px`);
			this.editor?.el.toggleClass("is-keyboard", window.innerHeight - vv.height > 120);
			this.editor?.onResize();
		};
		vv.addEventListener("resize", update);
		vv.addEventListener("scroll", update);
		update();
		this.untrack = () => {
			vv.removeEventListener("resize", update);
			vv.removeEventListener("scroll", update);
		};
	}

	private scheduleSave() {
		this.dirty = true;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.save();
		}, SAVE_DELAY);
	}

	private save(): Promise<void> {
		if (!this.dirty || !this.editor) return this.saving;
		this.dirty = false;
		const lines = serializeDoc(this.editor.committedDoc());
		this.saving = this.saving
			.then(async () => {
				const file = await this.fileReady;
				if (!file) return;
				const ok = await this.target.write(lines);
				if (!ok) new Notice("Mappa: карта в заметке не нашлась — последние изменения не записаны");
			})
			.catch((err) => {
				console.error("Mappa: запись карты", err);
				new Notice("Mappa: не удалось записать карту");
			});
		return this.saving;
	}

	onClose() {
		const editor = this.editor;
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		editor?.flush();
		const doc = editor?.committedDoc() ?? this.doc;
		const changed = (editor?.changes ?? 0) > 0;
		const saved = this.save();
		this.untrack?.();
		editor?.destroy();
		this.editor = null;
		this.contentEl.empty();
		const by = this.closedBy;
		void saved.then(async () => {
			const file = await this.fileReady;
			try {
				await this.opts.afterClose?.({ changed, doc, file });
			} catch (err) {
				console.error("Mappa: после закрытия карты", err);
			}
			if (by === "text" && file) await this.plugin.revealSource(file, this.target.index);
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
