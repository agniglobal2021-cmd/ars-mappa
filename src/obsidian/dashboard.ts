// Дашборд «Карты» — сама заметка (по умолчанию «01 Permanent Notes/010 Карты»), как «009 Библиотека»
// у Читальни: с Mappa заметка открывается дашбордом, без неё — базой Obsidian со списком
// заметок из папки карт. Пустая заметка получает базу сама, заметку с текстом Mappa не трогает.

import { Menu, TFile, TextFileView, WorkspaceLeaf } from "obsidian";
import { BoardItem, MapsBoard } from "../core/board";
import type MappaPlugin from "../main";

export const MAPS_VIEW = "mappa-maps";

/** что видно в заметке без плагина: база Obsidian с картами из папки */
export function baseBlock(folder: string): string {
	const filter = folder ? `\nfilters:\n  and:\n    - file.inFolder(${JSON.stringify(folder)})` : "";
	return ["```base" + filter, "views:", "  - type: cards", "    name: Карты", "    order:", "      - file.name", "      - file.mtime", "```", ""].join("\n");
}

export class MapsView extends TextFileView {
	private board: MapsBoard | null = null;
	private queued = false;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: MappaPlugin,
	) {
		super(leaf);
		this.navigation = true;
	}

	getViewType(): string {
		return MAPS_VIEW;
	}

	getIcon(): string {
		return "mappa-maps";
	}

	getDisplayText(): string {
		return this.file?.basename ?? "Карты";
	}

	async onOpen() {
		this.contentEl.addClass("mappa-maps-view");
		this.board = new MapsBoard(this.contentEl, {
			onOpen: (item, selectPath) => this.open(item, selectPath),
			onNew: () => this.plugin.newMap({ openNote: false }),
			onMenu: (item, at) => this.menu(item, at),
			doorOf: (item, target) => this.plugin.doorInfo(target, this.pathOf(item)),
			linkExists: (item, target) => this.plugin.linkExists(target, this.pathOf(item)),
			useTab: this.plugin.useTabs(),
		});
		this.refresh();
		void this.plugin.index.ready.then(() => this.refresh());
	}

	async onClose() {
		this.board?.destroy();
		this.board = null;
	}

	setViewData(data: string, _clear: boolean): void {
		this.data = data;
		if (!data.trim()) {
			// без плагина заметка покажет карты базой Obsidian
			this.data = baseBlock(this.plugin.folderPath());
			this.requestSave();
		}
		this.refresh();
	}

	getViewData(): string {
		return this.data;
	}

	clear(): void {}

	onPaneMenu(menu: Menu, source: string): void {
		menu.addItem((i) =>
			i
				.setTitle("Открыть как заметку")
				.setIcon("file-text")
				.setSection("pane")
				.onClick(() => this.plugin.openDashboardAsNote(this.leaf)),
		);
		super.onPaneMenu(menu, source);
	}

	/** указатель поменялся — обновить миниатюры (не чаще раза за кадр) */
	refresh(doors = false) {
		if (!this.board) return;
		if (doors) this.board.refreshThumbs();
		if (this.queued) return;
		this.queued = true;
		window.requestAnimationFrame(() => {
			this.queued = false;
			if (!this.board) return;
			this.board.setItems(this.plugin.boardItems(), this.plugin.index.isReady);
		});
	}

	private pathOf(item: BoardItem): string {
		return item.key.replace(/#\d+$/, "");
	}

	private fileOf(item: BoardItem): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(this.pathOf(item));
		return f instanceof TFile ? f : null;
	}

	private indexOf(item: BoardItem): number {
		const m = /#(\d+)$/.exec(item.key);
		return m ? Number(m[1]) : 0;
	}

	private open(item: BoardItem, selectPath: number[] | null) {
		const file = this.fileOf(item);
		if (file) void this.plugin.openMap(file, this.indexOf(item), { selectPath });
	}

	private menu(item: BoardItem, at: { x: number; y: number }) {
		const file = this.fileOf(item);
		if (!file) return;
		const m = new Menu();
		m.addItem((i) =>
			i
				.setTitle("Открыть карту")
				.setIcon("mappa")
				.onClick(() => this.open(item, null)),
		);
		m.addItem((i) =>
			i
				.setTitle("Открыть заметку")
				.setIcon("file-text")
				.onClick(() => void this.app.workspace.getLeaf("tab").openFile(file)),
		);
		m.addItem((i) =>
			i
				.setTitle("Показать списком")
				.setIcon("list")
				.onClick(() => void this.plugin.revealSource(file, this.indexOf(item))),
		);
		m.showAtPosition(at);
	}
}
