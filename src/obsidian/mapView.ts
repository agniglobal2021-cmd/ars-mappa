// Отдельная карта открывается сразу картой: заметка, в которой нет ничего, кроме карты, показывается
// во вкладке правкой карты — так же, как «010 Карты» открывается дашбордом. Меню ⋮ → «Открыть как заметку»
// показывает её обычной заметкой. Правки ложатся в заметку через ~⅓ секунды, как и в окне правки.

import { Menu, Notice, TextFileView, WorkspaceLeaf } from "obsidian";
import { MapSession } from "../core/session";
import type MappaPlugin from "../main";
import { VaultStore } from "./modal";
import { MapTarget, recentWrites } from "./target";

export const MAP_VIEW = "mappa-map";

export class MapView extends TextFileView {

	/** всё своё — в одном поле: имена не должны совпасть со служебными свойствами вкладки Obsidian */
	private readonly mappa: {
		plugin: MappaPlugin;
		session: MapSession<MapTarget> | null;
		untrack: (() => void) | null;
		updateKeyboard: (() => void) | null;
		pendingPath: number[] | null;
	};

	constructor(leaf: WorkspaceLeaf, plugin: MappaPlugin) {
		super(leaf);
		this.mappa = { plugin, session: null, untrack: null, updateKeyboard: null, pendingPath: null };
	}

	getViewType(): string {
		return MAP_VIEW;
	}

	getIcon(): string {
		return "mappa";
	}

	getDisplayText(): string {
		return this.file?.basename ?? "Карта";
	}

	async onOpen() {
		this.contentEl.addClass("mappa-map-view");
		this.trackKeyboard();
	}

	async onClose() {
		this.closeSession();
		this.mappa.untrack?.();
		this.mappa.untrack = null;
		await super.onClose();
	}

	onResize(): void {
		this.mappa.updateKeyboard?.();
	}

	setViewData(data: string, clear: boolean): void {
		const file = this.file;
		const ours = !!file && recentWrites.get(file.path) === data;
		this.data = data;
		if (this.mappa.session && !clear) {
			// своя запись — ничего не делать; чужая (синхронизация с iPhone) — перечитать, когда правку
			// не перебьёшь (пока печатают — ждать: запись сольётся с тем, что приехало)
			if (!ours) this.mappa.session.reloadWhenIdle();
			return;
		}
		this.build();
	}

	getViewData(): string {
		return this.data;
	}

	clear(): void {}

	/** есть ли что сохранить картинкой */
	mappaCanSaveImage(): boolean {
		return !!this.mappa.session?.editor;
	}

	/** «Сохранить картинкой» из меню вкладки и палитры команд */
	mappaSaveImage() {
		void this.mappa.session?.editor?.saveImage();
	}

	/** «Выгрузить…» (1.0) из меню вкладки и палитры команд: лист с форматами */
	mappaExport() {
		this.mappa.session?.editor?.openExport();
	}

	/** «Показ» (1.0) из меню вкладки и палитры команд: по шагам во весь экран (на iPhone кнопки вверху нет) */
	mappaShow() {
		this.mappa.session?.editor?.startShow();
	}

	onPaneMenu(menu: Menu, source: string): void {
		const file = this.file;
		if (file && this.mappa.session?.editor) {
			menu.addItem((i) =>
				i
					.setTitle("Сохранить картинкой")
					.setIcon("image")
					.setSection("pane")
					.onClick(() => this.mappaSaveImage()),
			);
			menu.addItem((i) =>
				i
					.setTitle("Выгрузить…")
					.setIcon("mappa-export")
					.setSection("pane")
					.onClick(() => this.mappaExport()),
			);
			menu.addItem((i) =>
				i
					.setTitle("Показ")
					.setIcon("mappa-show")
					.setSection("pane")
					.onClick(() => this.mappaShow()),
			);
		}
		if (file) {
			menu.addItem((i) =>
				i
					.setTitle("Открыть как заметку")
					.setIcon("file-text")
					.setSection("pane")
					.onClick(() => void this.mappa.plugin.openMapNoteAsText(this.leaf, file)),
			);
		}
		super.onPaneMenu(menu, source);
	}

	/** открыть на этой мысли (нашлась поиском на дашборде) */
	showAt(path: number[] | null) {
		if (!path) return;
		if (this.mappa.session) void this.mappa.session.showAt(path);
		else this.mappa.pendingPath = path;
	}

	private build() {
		this.closeSession();
		const file = this.file;
		if (!file) return;
		this.contentEl.empty();
		try {
			const doc = this.mappa.plugin.parseMap(file, 0, this.data);
			if (!doc) {
				// карты в заметке нет — показать заметкой
				window.setTimeout(() => void this.mappa.plugin.openMapNoteAsText(this.leaf, file), 0);
				return;
			}
			const session = new MapSession<MapTarget>(this.contentEl, new VaultStore(this.mappa.plugin, Promise.resolve(file)), {
				onDone: () => {},
				onShowText: (ref) => {
					if (ref.file) void this.mappa.plugin.openMapNoteAsText(this.leaf, ref.file, ref.index);
				},
				onOpenLink: (href, internal, ref) => this.mappa.plugin.openLink(href, internal, ref.file?.path ?? ""),
				onEditor: () => this.mappa.updateKeyboard?.(),
				onSaveImage: (png, title, ref) => this.mappa.plugin.saveMapImage(png, title, ref.file?.path ?? file.path),
				onSaveFile: (out, ref) => this.mappa.plugin.saveExport(out, ref.file?.path ?? file.path),
				onError: (m) => new Notice(`Mappa: ${m}`),
				// окно заметки: на iPad — справа рядом с картой
				onOpenEmbed: (target, ref) => void this.mappa.plugin.attacher.open(target, ref.file?.path ?? file.path),
				// рукописный лист (0.11) — во весь экран поверх
				onOpenSheet: (target, ref) => void this.mappa.plugin.sheets.openEditor(target, ref.file?.path ?? file.path),
				onOpenSource: (link, _info, ref) => void this.mappa.plugin.sources.open(link, ref.file?.path ?? file.path),
				onSourceAction: (action, link, _info, ref) =>
					void (action === "outline"
						? this.mappa.plugin.openOutlineOf(link, ref.file?.path ?? file.path)
						: this.mappa.plugin.openSourceCard(link, ref.file?.path ?? file.path)),
				// «Карты»: дашборд встаёт в эту же вкладку
				onHome: () => void this.mappa.plugin.openDashboard(),
			});
			this.mappa.session = session;
			this.mappa.plugin.sessions.add(session);
			session.start(new MapTarget(this.app, file, 0), doc, { inTab: true, selectPath: this.mappa.pendingPath });
			this.mappa.pendingPath = null;
			this.mappa.updateKeyboard?.();
		} catch (err) {
			this.mappa.plugin.reportError("карта не открылась", err, this.contentEl);
		}
	}

	private closeSession() {
		const s = this.mappa.session;
		if (!s) return;
		this.mappa.session = null;
		this.mappa.plugin.sessions.delete(s);
		void s.close();
	}

	/** клавиатура iPad: правка не уходит под неё — карта занимает только видимую часть вкладки */
	private trackKeyboard() {
		const vv = window.visualViewport;
		if (!vv) return;
		const update = () => {
			const ed = this.mappa.session?.editor;
			if (!ed) return;
			const r = this.contentEl.getBoundingClientRect();
			const covered = Math.max(0, Math.round(r.bottom - (vv.offsetTop + vv.height)));
			ed.el.style.bottom = covered > 0 ? `${covered}px` : "";
			ed.el.toggleClass("is-keyboard", covered > 80 || window.innerHeight - vv.height > 120);
			ed.onResize();
		};
		this.mappa.updateKeyboard = update;
		vv.addEventListener("resize", update);
		vv.addEventListener("scroll", update);
		this.mappa.untrack = () => {
			vv.removeEventListener("resize", update);
			vv.removeEventListener("scroll", update);
			this.mappa.updateKeyboard = null;
		};
	}
}
