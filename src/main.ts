// Mappa — карты мыслей для Obsidian.
// Карта — обычный вложенный список под строкой `%% карта %%`. Плагин только окно:
// без него в заметке остаётся список, ссылки в нём — настоящие ссылки Obsidian.

import { EditorView } from "@codemirror/view";
import {
	AbstractInputSuggest,
	App,
	Editor,
	MarkdownFileInfo,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	TFolder,
	WorkspaceLeaf,
	addIcon,
	editorInfoField,
	getLinkpath,
	normalizePath,
} from "obsidian";
import { sanitizeFileName } from "./core/inline";
import { MARKER_TEXT, findMapBlocks, listTopAt, mapInsertion, parseList, parseMapAt, splitLines } from "./core/parse";
import { revealInView, mapField } from "./obsidian/livePreview";
import { MapModal, freePath } from "./obsidian/modal";
import { registerReading } from "./obsidian/reading";
import { MapTarget } from "./obsidian/target";

interface MappaSettings {
	/** папка для новых карт с левой панели */
	folder: string;
}

const DEFAULT_SETTINGS: MappaSettings = {
	folder: "03 Resources/Карты",
};

const NEW_MAP_TITLE = "Новая карта";

// значок: картуш центра и три ветки уступом, как на карте
const ICON = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<rect x="6" y="37" width="30" height="26"/>
<path d="M36 50H52M52 18V82M52 18H94M52 50H94M52 82H94"/>
</g>`;

export default class MappaPlugin extends Plugin {
	settings: MappaSettings = { ...DEFAULT_SETTINGS };

	async onload() {
		await this.loadSettings();
		addIcon("mappa", ICON);

		this.addRibbonIcon("mappa", "Новая карта", () => this.newMap());

		this.addCommand({ id: "new-map", name: "Новая карта", icon: "mappa", callback: () => this.newMap() });
		this.addCommand({
			id: "insert-map",
			name: "Вставить карту в заметку",
			icon: "mappa",
			editorCallback: (editor, ctx) => this.insertMap(editor, ctx),
		});
		this.addCommand({
			id: "list-to-map",
			name: "Сделать список картой",
			icon: "mappa",
			editorCheckCallback: (checking, editor) => {
				const top = this.listTopAt(editor);
				if (top === null) return false;
				if (!checking) this.listToMap(editor, top);
				return true;
			},
		});
		this.addCommand({
			id: "open-map",
			name: "Открыть карту под курсором во весь экран",
			icon: "mappa",
			editorCheckCallback: (checking, editor, ctx) => {
				const index = this.mapIndexAtCursor(editor);
				if (index === null || !ctx.file) return false;
				if (!checking) this.openEditorForFile(ctx.file, index, editor.getValue());
				return true;
			},
		});

		this.registerEditorExtension(mapField(this));
		registerReading(this);

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, ctx) => {
				menu.addItem((i) =>
					i
						.setTitle("Вставить карту")
						.setIcon("mappa")
						.onClick(() => this.insertMap(editor, ctx)),
				);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, _file, source, leaf) => {
				const view = leaf?.view;
				if (source !== "more-options" || !(view instanceof MarkdownView) || view.getMode() !== "source") return;
				menu.addItem((i) =>
					i
						.setTitle("Вставить карту")
						.setIcon("mappa")
						.onClick(() => this.insertMap(view.editor, view)),
				);
			}),
		);

		this.addSettingTab(new MappaSettingTab(this.app, this));
	}

	async loadSettings() {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<MappaSettings> | null) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	/** вложенность табами — как в настройках Obsidian («Использовать табы»), по умолчанию да */
	useTabs(): boolean {
		const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
		return vault.getConfig?.("useTab") !== false;
	}

	linkExists(target: string, sourcePath: string): boolean {
		const path = getLinkpath(target);
		if (!path) return true;
		return !!this.app.metadataCache.getFirstLinkpathDest(path, sourcePath);
	}

	openLink(href: string, internal: boolean, sourcePath: string) {
		if (internal) void this.app.workspace.openLinkText(href, sourcePath, false);
		else window.open(href, "_blank");
	}

	// ── новая карта с левой панели ──

	private folderPath(): string {
		const raw = (this.settings.folder || "").trim();
		if (!raw || raw === "/") return "";
		return normalizePath(raw).replace(/^\/+|\/+$/g, "");
	}

	private async ensureFolder(folder: string) {
		if (!folder) return;
		let path = "";
		for (const part of folder.split("/")) {
			path = path ? `${path}/${part}` : part;
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFolder) continue;
			if (existing) throw new Error(`«${path}» — файл, а не папка`);
			await this.app.vault.createFolder(path);
		}
	}

	/** создать заметку-карту и сразу открыть правку: окно открывается в том же касании, чтобы iOS показал клавиатуру */
	newMap() {
		const folder = this.folderPath();
		const doc = parseList([`- ${NEW_MAP_TITLE}`], { defaultUseTab: this.useTabs() });
		const target = new MapTarget(this.app, null, 0);
		let openedLeaf: WorkspaceLeaf | null = null;
		const fileReady = (async (): Promise<TFile | null> => {
			try {
				await this.ensureFolder(folder);
				const path = freePath(this, folder, NEW_MAP_TITLE);
				const file = await this.app.vault.create(path, `${MARKER_TEXT}\n- ${NEW_MAP_TITLE}\n`);
				target.file = file;
				const active = this.app.workspace.getMostRecentLeaf();
				const leaf = active && active.view.getViewType() === "empty" ? active : this.app.workspace.getLeaf("tab");
				await leaf.openFile(file);
				openedLeaf = leaf;
				return file;
			} catch (err) {
				console.error("Mappa: новая карта", err);
				new Notice(`Mappa: не удалось создать заметку для карты в «${folder || "/"}». Проверь папку в настройках.`);
				return null;
			}
		})();
		new MapModal(this, doc, target, {
			isNew: true,
			editRoot: true,
			selectRootText: true,
			fileReady,
			afterClose: async ({ changed, doc: result, file }) => {
				if (!file) return;
				if (!changed) {
					// нетронутая новая карта не остаётся в хранилище
					if (openedLeaf && (openedLeaf.view as MarkdownView).file === file) openedLeaf.detach();
					await this.app.fileManager.trashFile(file);
					return;
				}
				const name = sanitizeFileName(result.rootLabel());
				if (!name || name === file.basename || /^Новая карта( \d+)?$/.test(name)) return;
				const dir = file.parent && file.parent.path !== "/" ? file.parent.path : "";
				const path = freePath(this, dir, name, file);
				if (path !== file.path) await this.app.fileManager.renameFile(file, path);
			},
		}).open();
	}

	// ── карта внутри заметки ──

	insertMap(editor: Editor, ctx: MarkdownView | MarkdownFileInfo) {
		const file = ctx.file;
		if (!file) return;
		const selected = editor.getSelection().replace(/\s*\n\s*/g, " ").trim();
		const ins = mapInsertion(splitLines(editor.getValue()), editor.getCursor("to").line, selected || NEW_MAP_TITLE);
		editor.replaceRange(ins.text, ins.from, ins.to);
		const text = editor.getValue();
		const block = findMapBlocks(splitLines(text)).find((b) => b.markerLine === ins.markerLine);
		if (!block) return;
		// курсор — на строку после карты, чтобы за окном правки была карта, а не текст
		editor.setCursor({ line: Math.min(block.endLine + 1, editor.lineCount() - 1), ch: 0 });
		this.openEditorForFile(file, block.index, text, { editRoot: true, selectRootText: !selected });
	}

	private listTopAt(editor: Editor): number | null {
		return listTopAt(splitLines(editor.getValue()), editor.getCursor().line);
	}

	private listToMap(editor: Editor, top: number) {
		editor.replaceRange(`${MARKER_TEXT}\n`, { line: top, ch: 0 });
	}

	private mapIndexAtCursor(editor: Editor): number | null {
		const line = editor.getCursor().line;
		const b = findMapBlocks(splitLines(editor.getValue())).find((x) => x.markerLine <= line && line <= x.endLine);
		return b ? b.index : null;
	}

	/** правка карты номер index из текста заметки — синхронно, в том же касании */
	openEditorForFile(file: TFile, index: number, text: string, o: { editRoot?: boolean; selectRootText?: boolean } = {}) {
		const parsed = parseMapAt(text, index, { fallbackTitle: file.basename, defaultUseTab: this.useTabs() });
		if (!parsed) {
			new Notice("Mappa: карта в заметке не нашлась");
			return;
		}
		new MapModal(this, parsed.doc, new MapTarget(this.app, file, index), o).open();
	}

	openEditorInView(view: EditorView, index: number) {
		const file = view.state.field(editorInfoField, false)?.file ?? this.app.workspace.getActiveFile();
		if (!file) return;
		this.openEditorForFile(file, index, view.state.doc.toString());
	}

	/** «Текстом»: показать список карты в заметке, курсор в нём */
	async revealSource(file: TFile, index: number) {
		let target: MarkdownView | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view;
			if (!target && v instanceof MarkdownView && v.file?.path === file.path) target = v;
		});
		let view = target as MarkdownView | null;
		if (!view) {
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.openFile(file);
			view = leaf.view instanceof MarkdownView ? leaf.view : null;
		}
		if (!view) return;
		if (view.getMode() !== "source") {
			await view.leaf.setViewState({ ...view.leaf.getViewState(), state: { ...view.getState(), mode: "source", source: false } });
		}
		this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
		const cm = (view.editor as unknown as { cm?: EditorView }).cm;
		if (cm) revealInView(cm, index);
		else {
			const b = findMapBlocks(splitLines(view.editor.getValue()))[index];
			if (b) view.editor.setCursor({ line: b.startLine, ch: view.editor.getLine(b.startLine).length });
		}
	}
}

class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(
		app: App,
		private readonly inputEl: HTMLInputElement,
		private readonly onPick: (path: string) => void,
	) {
		super(app, inputEl);
	}

	protected getSuggestions(query: string): TFolder[] {
		const q = query.toLowerCase();
		return this.app.vault
			.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder && f.path !== "/" && f.path.toLowerCase().includes(q))
			.sort((a, b) => a.path.localeCompare(b.path, "ru"))
			.slice(0, 50);
	}

	renderSuggestion(folder: TFolder, el: HTMLElement) {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder) {
		this.inputEl.value = folder.path;
		this.onPick(folder.path);
		this.close();
	}
}

class MappaSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: MappaPlugin,
	) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl)
			.setName("Папка для новых карт")
			.setDesc("Сюда кнопка «Новая карта» на левой панели кладёт заметки. Нет папки — создам её сама. Пусто — корень хранилища.")
			.addText((t) => {
				t.setPlaceholder(DEFAULT_SETTINGS.folder)
					.setValue(this.plugin.settings.folder)
					.onChange(async (v) => {
						this.plugin.settings.folder = v.trim();
						await this.plugin.saveSettings();
					});
				new FolderSuggest(this.app, t.inputEl, async (path) => {
					this.plugin.settings.folder = path;
					await this.plugin.saveSettings();
				});
			});

		const help = containerEl.createDiv({ cls: "setting-item-description mappa-help" });
		help.createEl("p", {
			text: "Карта — обычный вложенный список под строкой %% карта %%. Без плагина он так и остаётся списком, ссылки в нём — настоящие.",
		});
		help.createEl("p", {
			text: "Касание карты в заметке — правка во весь экран. Там: касание мысли — выбрать, второе касание — править, Return — следующая мысль рядом, удержать и тянуть — перенести ветку со всем, что на ней.",
		});
	}
}
