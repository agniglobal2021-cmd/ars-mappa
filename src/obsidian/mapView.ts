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
	private session: MapSession<MapTarget> | null = null;
	private untrack: (() => void) | null = null;
	private updateKeyboard: (() => void) | null = null;
	private pendingPath: number[] | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: MappaPlugin,
	) {
		super(leaf);
		this.navigation = true;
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
		this.untrack?.();
		this.untrack = null;
		await super.onClose();
	}

	onResize(): void {
		this.updateKeyboard?.();
	}

	setViewData(data: string, clear: boolean): void {
		const file = this.file;
		const ours = !!file && recentWrites.get(file.path) === data;
		this.data = data;
		if (this.session && !clear) {
			// своя запись — ничего не делать; чужая (синхронизация с iPhone) — перечитать
			if (!ours) void this.session.reload();
			return;
		}
		this.build();
	}

	getViewData(): string {
		return this.data;
	}

	clear(): void {}

	onPaneMenu(menu: Menu, source: string): void {
		const file = this.file;
		if (file) {
			menu.addItem((i) =>
				i
					.setTitle("Открыть как заметку")
					.setIcon("file-text")
					.setSection("pane")
					.onClick(() => void this.plugin.openMapNoteAsText(this.leaf, file)),
			);
		}
		super.onPaneMenu(menu, source);
	}

	/** открыть на этой мысли (нашлась поиском на дашборде) */
	showAt(path: number[] | null) {
		if (!path) return;
		if (this.session) void this.session.showAt(path);
		else this.pendingPath = path;
	}

	private build() {
		this.closeSession();
		const file = this.file;
		if (!file) return;
		this.contentEl.empty();
		try {
			const doc = this.plugin.parseMap(file, 0, this.data);
			if (!doc) {
				// карты в заметке нет — показать заметкой
				window.setTimeout(() => void this.plugin.openMapNoteAsText(this.leaf, file), 0);
				return;
			}
			const session = new MapSession<MapTarget>(this.contentEl, new VaultStore(this.plugin, Promise.resolve(file)), {
				onDone: () => {},
				onShowText: (ref) => {
					if (ref.file) void this.plugin.openMapNoteAsText(this.leaf, ref.file, ref.index);
				},
				onOpenLink: (href, internal, ref) => this.plugin.openLink(href, internal, ref.file?.path ?? ""),
				onEditor: () => this.updateKeyboard?.(),
				onError: (m) => new Notice(`Mappa: ${m}`),
			});
			this.session = session;
			this.plugin.sessions.add(session);
			session.start(new MapTarget(this.app, file, 0), doc, { inTab: true, selectPath: this.pendingPath });
			this.pendingPath = null;
			this.updateKeyboard?.();
		} catch (err) {
			this.plugin.reportError("карта не открылась", err, this.contentEl);
		}
	}

	private closeSession() {
		const s = this.session;
		if (!s) return;
		this.session = null;
		this.plugin.sessions.delete(s);
		void s.close();
	}

	/** клавиатура iPad: правка не уходит под неё — карта занимает только видимую часть вкладки */
	private trackKeyboard() {
		const vv = window.visualViewport;
		if (!vv) return;
		const update = () => {
			const ed = this.session?.editor;
			if (!ed) return;
			const r = this.contentEl.getBoundingClientRect();
			const covered = Math.max(0, Math.round(r.bottom - (vv.offsetTop + vv.height)));
			ed.el.style.bottom = covered > 0 ? `${covered}px` : "";
			ed.el.toggleClass("is-keyboard", covered > 80 || window.innerHeight - vv.height > 120);
			ed.onResize();
		};
		this.updateKeyboard = update;
		vv.addEventListener("resize", update);
		vv.addEventListener("scroll", update);
		this.untrack = () => {
			vv.removeEventListener("resize", update);
			vv.removeEventListener("scroll", update);
			this.updateKeyboard = null;
		};
	}
}
