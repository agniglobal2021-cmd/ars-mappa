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

	/** всё своё — в одном поле: имена не должны совпасть со служебными свойствами вкладки Obsidian */
	private readonly mappa: {
		plugin: MappaPlugin;
		board: MapsBoard | null;
		queued: boolean;
		/** что пошло не так — показать на странице, а не оставить пустую вкладку */
		lastError: string | null;
	};

	constructor(leaf: WorkspaceLeaf, plugin: MappaPlugin) {
		super(leaf);
		this.mappa = { plugin, board: null, queued: false, lastError: null };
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

	/** доска на странице: построить, если её нет или её убрали со страницы */
	ensureBoard(): MapsBoard | null {
		const host = this.contentEl;
		if (this.mappa.board && host.contains(this.mappa.board.el)) return this.mappa.board;
		try {
			this.mappa.board?.destroy();
			this.mappa.board = null;
			host.addClass("mappa-maps-view");
			host.querySelector(".mappa-maps-error")?.remove();
			this.mappa.board = new MapsBoard(host, {
				onOpen: (item, selectPath) => this.openItem(item, selectPath),
				onNew: () => this.mappa.plugin.newMap({ openNote: false }),
				onNewSchema: () => this.mappa.plugin.newSchema(),
				onNewBoard: () => this.mappa.plugin.newBoard(),
				onImport: () => this.mappa.plugin.pickImportFile(),
				onMenu: (item, at, col) => this.showMenu(item, at, col),
				onNewCollection: () => this.mappa.plugin.shelf.newCollection(this.items(), (name) => this.mappa.board?.openCollection(name)),
				onCollectionAdd: (name) => this.mappa.plugin.shelf.addMaps(this.items(), name),
				onCollectionRename: (name) => this.mappa.plugin.shelf.renameAsk(this.items(), name, (to) => this.mappa.board?.openCollection(to)),
				onCollectionDelete: (name) => this.mappa.plugin.shelf.removeAsk(this.items(), name, () => this.mappa.board?.openCollection(null)),
				doorOf: (item, target) => this.mappa.plugin.doorInfo(target, this.pathOf(item)),
				linkExists: (item, target) => this.mappa.plugin.linkExists(target, this.pathOf(item)),
				sourceOf: (item, link) => this.mappa.plugin.sources.info(link, this.pathOf(item)),
				schemaView: (item) => this.mappa.plugin.settings.schemaViews?.[item.key] ?? null,
				useTab: this.mappa.plugin.useTabs(),
				recent: () => this.mappa.plugin.openedMaps(),
			});
		} catch (err) {
			this.fail(err);
		}
		return this.mappa.board;
	}

	private fail(err: unknown) {
		console.error("Mappa: дашборд", err);
		this.mappa.lastError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
		const host = this.contentEl;
		host.querySelector(".mappa-maps-error")?.remove();
		const box = host.createDiv({ cls: "mappa-maps-error" });
		box.createEl("p", { text: "Mappa: дашборд не открылся." });
		box.createEl("p", { text: this.mappa.lastError });
		box.createEl("p", { text: "Пришли снимок этого экрана." });
	}

	async onOpen() {
		this.refresh();
		void this.mappa.plugin.index.ready.then(() => this.refresh());
	}

	async onClose() {
		this.mappa.board?.destroy();
		this.mappa.board = null;
		await super.onClose();
	}

	onResize(): void {
		this.ensureBoard();
	}

	setViewData(data: string, _clear: boolean): void {
		this.data = data;
		if (!data.trim()) {
			// без плагина заметка покажет карты базой Obsidian
			this.data = baseBlock(this.mappa.plugin.folderPath());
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
				.onClick(() => this.mappa.plugin.openDashboardAsNote(this.leaf)),
		);
		super.onPaneMenu(menu, source);
	}

	/** указатель поменялся — обновить миниатюры (не чаще раза за кадр) */
	refresh(doors = false) {
		const board = this.ensureBoard();
		if (!board) return;
		if (doors) board.refreshThumbs();
		if (this.mappa.queued) return;
		this.mappa.queued = true;
		const run = () => {
			if (!this.mappa.queued) return;
			this.mappa.queued = false;
			const b = this.ensureBoard();
			if (!b) return;
			try {
				b.setItems(this.mappa.plugin.boardItems(), this.mappa.plugin.index.isReady);
			} catch (err) {
				this.fail(err);
			}
		};
		// в фоне iPad кадры не рисуются — тогда по таймеру
		window.requestAnimationFrame(run);
		window.setTimeout(run, 120);
	}

	/** что видно на странице — для команды «Проверить дашборд» */
	diagnose(): string {
		const r = this.contentEl.getBoundingClientRect();
		const b = this.mappa.board?.el.getBoundingClientRect();
		return [
			`файл: ${this.file?.path ?? "нет"}`,
			`страница: ${Math.round(r.width)}×${Math.round(r.height)}`,
			`доска: ${this.mappa.board ? (this.contentEl.contains(this.mappa.board.el) ? `${Math.round(b!.width)}×${Math.round(b!.height)}` : "не на странице") : "нет"}`,
			`ошибка: ${this.mappa.lastError ?? "нет"}`,
		].join("\n");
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

	// не «open»: так называется метод Obsidian, который ставит вкладку на экран
	private openItem(item: BoardItem, selectPath: number[] | null) {
		const file = this.fileOf(item);
		if (!file) return;
		// отдельная карта — во вкладке, сразу картой; карта внутри заметки — правкой поверх
		if (item.standalone) void this.mappa.plugin.openMapTab(file, selectPath);
		else void this.mappa.plugin.openMap(file, this.indexOf(item), { selectPath });
	}

	/** карты дашборда сейчас — из указателя */
	private items(): BoardItem[] {
		return this.mappa.plugin.boardItems();
	}

	private showMenu(item: BoardItem, at: { x: number; y: number }, collection: string | null = null) {
		const file = this.fileOf(item);
		if (!file) return;
		const shelf = this.mappa.plugin.shelf;
		const m = new Menu();
		m.addItem((i) =>
			i
				.setTitle("Открыть карту")
				.setIcon("mappa")
				.onClick(() => this.openItem(item, null)),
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
				.onClick(() => void this.mappa.plugin.revealSource(file, this.indexOf(item))),
		);
		m.addSeparator();
		m.addItem((i) =>
			i
				.setTitle(item.pinned ? "Открепить" : "Закрепить наверху")
				.setIcon(item.pinned ? "pin-off" : "pin")
				.onClick(() => void shelf.setPinned(file, !item.pinned)),
		);
		m.addItem((i) =>
			i
				.setTitle("В коллекцию…")
				.setIcon("folder-plus")
				.onClick(() => shelf.chooseFor(this.items(), item)),
		);
		if (collection)
			m.addItem((i) =>
				i
					.setTitle(`Убрать из «${collection}»`)
					.setIcon("folder-minus")
					.onClick(() => void shelf.removeFrom(file, collection)),
			);
		// выбор картинки открывается только в том же касании — сразу
		m.addItem((i) =>
			i
				.setTitle(item.cover ? "Сменить обложку…" : "Обложка…")
				.setIcon("image")
				.onClick(() => shelf.pickCover(file)),
		);
		if (item.cover)
			m.addItem((i) =>
				i
					.setTitle("Убрать обложку")
					.setIcon("image-off")
					.onClick(() => void shelf.removeCover(file)),
			);
		m.showAtPosition(at);
	}
}
