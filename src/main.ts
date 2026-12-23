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
	ViewState,
	WorkspaceLeaf,
	addIcon,
	editorInfoField,
	getLinkpath,
	normalizePath,
} from "obsidian";
import { BoardItem } from "./core/board";
import { Camera, SchemaViewPrefs } from "./core/editor";
import { blankTemplate } from "./core/schemaTemplate";
import { Sheets } from "./obsidian/sheets";
import { Sources } from "./obsidian/sources";
import { DEFAULT_SHEET_PREFS, SheetPrefs } from "./core/sheetEditor";
import { BOARD_TEXT, Namer, SCHEMA_TEXT } from "./obsidian/namer";
import { MapFigure } from "./core/figure";
import { HELP_VERSION } from "./core/gestures";
import { MergeConflict } from "./core/merge3";
import { ImportError, importMap } from "./core/importer";
import { plainText, sanitizeFileName } from "./core/inline";
import { ExportFile } from "./core/exportDoc";
import { MapDoc, MapNode, isPlaced, kindName } from "./core/model";
import { BOARD_MARKER_TEXT, FORMAT_VERSION, MARKER_TEXT, findMapBlocks, listTopAt, mapInsertion, parseList, parseMapAt, serializeDoc, splitLines } from "./core/parse";
import { DoorInfo } from "./core/render";
import { SourceLink } from "./core/source";
import { Entrance, MapSession, ParentFrame } from "./core/session";
import { blockLinksOf, threadLinksOf } from "./core/binding";
import { Binder, NodePicker } from "./obsidian/binder";
import { NodeHit } from "./obsidian/mapIndex";
import { MAPS_VIEW, MapsView, baseBlock } from "./obsidian/dashboard";
import { pillField, refreshPills, registerPills } from "./obsidian/pills";
import { recheckLiveEmbeds, revealInView, mapField } from "./obsidian/livePreview";
import { MapIndex } from "./obsidian/mapIndex";
import { MAP_VIEW, MapView } from "./obsidian/mapView";
import { Attacher, WindowView } from "./obsidian/attach";
import { MapEmbed } from "./obsidian/mapEmbed";
import { THREAD_MODES, ThreadMode } from "./core/threads";
import { askTwin } from "./obsidian/twin";
import type { IndexedMap } from "./core/catalog";
import { Shelf } from "./obsidian/shelf";
import { Merger } from "./obsidian/merge";
import { Placer } from "./obsidian/places";
import { MapModal, MapModalOptions, freePath } from "./obsidian/modal";
import { registerReading } from "./obsidian/reading";
import { ImportReport } from "./obsidian/importReport";
import { StyleGuard } from "./obsidian/styleGuard";
import { MapTarget, OutlineTarget, recentWrites } from "./obsidian/target";
import { outlineShape } from "./core/outline";
import STYLES from "../styles.css";

interface MappaSettings {
	/** папка для новых карт с левой панели и выращенных деревьев */
	folder: string;
	/** заметка, которая открывается дашбордом «Карты» */
	dashboard: string;
	/** недавние узлы окна «Привязать к…» (id), свежие первыми */
	recent: string[];
	/** откуда пришли в древо в прошлый раз: «путь#номер» древа → «путь#номер» древа выше (0.6.4) */
	parents: Record<string, string>;
	/** нити на карте: тихо, ярко или спрятаны (0.6.4) */
	threadMode: ThreadMode;
	/** что было видно на схемах: «путь#номер» → линза, спрятанные типы, поле вблизи (0.7.0) */
	schemaViews: Record<string, SchemaViewPrefs>;
	/** где стояла карта: «путь#номер» → масштаб, середина экрана, выбор (0.8) */
	cameras: Record<string, Camera>;
	/** какие карты открывали: «путь#номер», свежие первыми — «Продолжить» и «Недавние» (0.8) */
	opened: { key: string; at: number }[];
	/** подсказку жестов показали для этой версии (0.8) */
	helpSeen: string;
	/** жесты доски показали на первой открытой доске (0.10) */
	boardHelpSeen: boolean;
	/** рукописные листы (0.11): путь SVG → размер листа (окно сразу нужной пропорции) */
	sheets: Record<string, [number, number]>;
	/** чем рисовали в последний раз: инструмент, пигмент, толщина, «Пальцем», встречался ли Pencil */
	sheetPrefs: SheetPrefs;
}

const DEFAULT_SETTINGS: MappaSettings = {
	folder: "03 Resources/Карты",
	dashboard: "01 Permanent Notes/010 Карты",
	recent: [],
	parents: {},
	threadMode: "quiet",
	schemaViews: {},
	cameras: {},
	opened: [],
	helpSeen: "",
	boardHelpSeen: false,
	sheets: {},
	sheetPrefs: { ...DEFAULT_SHEET_PREFS },
};

/** сколько карт помнить: где стояли и что открывали */
const CAMERAS_LIMIT = 200;
const OPENED_LIMIT = 30;

/** сколько схем помнить (вид) */
const SCHEMA_VIEWS_LIMIT = 200;

/** сколько деревьев помнить для «Выше» */
const PARENTS_LIMIT = 300;

const NEW_MAP_TITLE = "Новая карта";

/** куда класть картинки карт, если Obsidian не сказал */
/** куда Mappa пишет спорные мысли после слияния с правкой с другого устройства (0.9), в папке карт */
const HISTORY_NOTE = "История слияний";
const ATTACHMENTS_FALLBACK = "06 Other/Archive/Files";

// значок: картуш центра и три ветки уступом, как на карте
const ICON = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<rect x="6" y="37" width="30" height="26"/>
<path d="M36 50H52M52 18V82M52 18H94M52 50H94M52 82H94"/>
</g>`;

// значок схемы: медальоны на трёх столпах и пути между ними
const ICON_SCHEMA = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<circle cx="50" cy="14" r="10"/>
<circle cx="16" cy="44" r="10"/>
<circle cx="84" cy="44" r="10"/>
<circle cx="50" cy="86" r="10"/>
<path d="M42 21L23 37M58 21L77 37M26 44H74M23 52L43 79M77 52L57 79M50 24V76"/>
</g>`;

// значок доски (0.10): холст, на нём окно, листок и строки текста
const ICON_BOARD = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<rect x="6" y="6" width="88" height="88"/>
<rect x="20" y="20" width="36" height="28"/>
<rect x="64" y="54" width="18" height="26"/>
<path d="M20 64H48M20 78H40"/>
</g>`;

// значок выгрузки (1.0): лоток и стрелка из него вверх
const ICON_EXPORT = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<path d="M50 62V10M30 30L50 10L70 30"/>
<path d="M14 46V90H86V46"/>
</g>`;

// значок показа (1.0): экран и треугольник «пуск»
const ICON_SHOW = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<rect x="6" y="14" width="88" height="66"/>
<path d="M40 32V62L64 47Z"/>
<path d="M36 94H64"/>
</g>`;

// значок дашборда: четыре миниатюры карт
const ICON_MAPS = `<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="square" stroke-linejoin="miter">
<rect x="6" y="10" width="38" height="34"/>
<rect x="56" y="10" width="38" height="34"/>
<rect x="6" y="56" width="38" height="34"/>
<rect x="56" y="56" width="38" height="34"/>
</g>`;

export default class MappaPlugin extends Plugin {
	settings: MappaSettings = { ...DEFAULT_SETTINGS };
	readonly index = new MapIndex(this);
	/** привязка строк и заметок к узлам карт (0.6.0) */
	readonly binder = new Binder(this);
	/** «Влить» (0.6.2): древо за дверью становится частью карты */
	readonly merger = new Merger(this);
	/** одна мысль — много мест (1.4): где ещё стоит мысль, «Где ещё», «Такая мысль уже есть» */
	readonly placer = new Placer(this);
	/** рукописные листы (0.11): какие SVG — листы, запись со слиянием, лист во весь экран */
	readonly sheets = new Sheets(this);
	/** источники (0.12): книги Читальни, места в книгах, сайты */
	readonly sources = new Sources(this);
	/** окна заметок и картинки на карте, «Прикрепить» (0.6.3) */
	readonly attacher = new Attacher(this);
	/** открытый вход для других плагинов (0.7.2): `app.plugins.plugins["ars-mappa"].api` */
	readonly api = {
		/** версия входа: растёт, когда меняется то, что ниже */
		version: 1,
		/** подключить свой вид окна на карте (например, доску проекта для заметок со свойством `тип: проект`);
		 *  вернуть, чем отключить. Подключённые раньше встроенных: последний подключённый спрашивают первым */
		registerWindow: (view: WindowView): (() => void) => {
			const off = this.attacher.windows.register(view);
			this.refreshAllWindows();
			return () => {
				off();
				this.refreshAllWindows();
			};
		},
	};
	/** дашборд: обложки, закрепление, коллекции (0.6.3) */
	readonly shelf = new Shelf(this);
	/** открытые правки во весь экран — им говорят, что двери и входы поменялись */
	readonly sessions = new Set<MapSession<MapTarget>>();
	/** вклейки на экране — перерисовать, когда двери поменялись */
	readonly figures = new Set<MapFigure>();
	/** вклейки чужих карт ![[Карта]] — перерисовать, когда карту в источнике поправили (0.6.4) */
	readonly mapEmbeds = new Set<MapEmbed>();
	/** окна с живой картой (0.10): перерисовать, когда указатель перечитал карты */
	readonly mapWindows = new Set<() => void>();
	/** выращенные деревья: путь заметки → что в неё записано, откуда и какие id уехали (для отмены) */
	private readonly grown = new Map<string, { content: string; source: string | null; ids: Set<string> }>();
	/** вкладки, где заметку-дашборд попросили открыть заметкой */
	private readonly noteMode = new WeakMap<WorkspaceLeaf, string>();
	private doorSig = "";
	private idSig = "";
	private readonly styles = new StyleGuard(STYLES);
	private unloading = false;

	async onload() {
		await this.loadSettings();
		// стили той же версии, что и код, — даже если на устройстве остался старый styles.css
		this.styles.check();
		this.register(() => this.styles.remove());
		addIcon("mappa", ICON);
		addIcon("mappa-maps", ICON_MAPS);
		addIcon("mappa-schema", ICON_SCHEMA);
		addIcon("mappa-board", ICON_BOARD);
		addIcon("mappa-export", ICON_EXPORT);
		addIcon("mappa-show", ICON_SHOW);

		this.registerView(MAPS_VIEW, (leaf) => new MapsView(leaf, this));
		this.registerView(MAP_VIEW, (leaf) => new MapView(leaf, this));
		this.patchLeaves();
		this.catchErrors();

		this.addRibbonIcon("mappa", "Новая карта", () => this.newMap());
		this.addRibbonIcon("mappa-maps", "Карты", () => void this.openDashboard());
		this.addRibbonIcon("mappa-schema", "Новая схема", () => this.newSchema());
		this.addRibbonIcon("mappa-board", "Новая доска", () => this.newBoard());

		this.addCommand({ id: "new-map", name: "Новая карта", icon: "mappa", callback: () => this.newMap() });
		this.addCommand({ id: "new-schema", name: "Новая схема", icon: "mappa-schema", callback: () => this.newSchema() });
		this.addCommand({ id: "new-board", name: "Новая доска", icon: "mappa-board", callback: () => this.newBoard() });
		this.addCommand({ id: "open-maps", name: "Открыть карты", icon: "mappa-maps", callback: () => void this.openDashboard() });
		this.addCommand({ id: "check-dashboard", name: "Проверить дашборд карт", icon: "mappa-maps", callback: () => this.checkDashboard() });
		this.addCommand({ id: "import-map", name: "Импорт карты", icon: "mappa", callback: () => this.pickImportFile() });
		this.addCommand({
			id: "save-map-image",
			name: "Сохранить карту картинкой",
			icon: "image",
			checkCallback: (checking) => {
				const view = this.app.workspace.activeLeaf?.view;
				if (!(view instanceof MapView) || !view.mappaCanSaveImage()) return false;
				if (!checking) view.mappaSaveImage();
				return true;
			},
		});
		this.addCommand({
			id: "export-map",
			name: "Выгрузить карту…",
			icon: "mappa-export",
			checkCallback: (checking) => {
				const view = this.app.workspace.activeLeaf?.view;
				if (!(view instanceof MapView) || !view.mappaCanSaveImage()) return false;
				if (!checking) view.mappaExport();
				return true;
			},
		});
		this.addCommand({
			id: "show-map",
			name: "Показ: карта по шагам во весь экран",
			icon: "mappa-show",
			checkCallback: (checking) => {
				const view = this.app.workspace.activeLeaf?.view;
				if (!(view instanceof MapView) || !view.mappaCanSaveImage()) return false;
				if (!checking) view.mappaShow();
				return true;
			},
		});
		this.addCommand({
			id: "insert-map",
			name: "Новая карта в заметке",
			icon: "mappa",
			editorCallback: (editor, ctx) => this.insertMap(editor, ctx),
		});
		this.addCommand({
			id: "embed-map",
			name: "Вставить карту…",
			icon: "mappa",
			editorCallback: (editor, ctx) => {
				if (ctx.file) this.binder.pickEmbed(editor, ctx.file);
			},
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

		this.addCommand({
			id: "bind-line",
			name: "Привязать к…",
			icon: "link",
			editorCallback: (editor, ctx) => {
				if (ctx.file) this.binder.pickForLine(editor, ctx.file);
			},
		});
		this.addCommand({
			id: "bind-note",
			name: "Привязать заметку к…",
			icon: "link",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md" || this.isDashboardPath(file.path)) return false;
				if (!checking) this.binder.pickForNote(file);
				return true;
			},
		});
		// конспект книги картой (0.12): из конспекта, карточки книги или открытой книги
		this.addCommand({
			id: "outline-map",
			name: "Конспект картой",
			icon: "mappa",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const outline = file ? this.sources.outlineFor(file) : null;
				if (!outline) return false;
				if (!checking) void this.openOutlineMap(outline);
				return true;
			},
		});
		this.addCommand({
			id: "repair-links",
			name: "Починить ссылки на узлы",
			icon: "link",
			callback: () =>
				void this.binder.repairLinks().then((n) => new Notice(n ? `Mappa: починено ссылок на узлы — ${n}` : "Mappa: все ссылки на узлы ведут куда надо")),
		});

		this.registerEditorExtension(mapField(this));
		this.registerEditorExtension(pillField(this));
		registerPills(this);
		// заметка-карта, открытая текстом: значок «Картой» в шапке — назад к карте
		this.registerEvent(this.app.workspace.on("layout-change", () => this.syncMapActions()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.syncMapActions()));
		registerReading(this);

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, ctx) => {
				menu.addItem((i) =>
					i
						.setTitle("Новая карта здесь")
						.setIcon("mappa")
						.onClick(() => this.insertMap(editor, ctx)),
				);
				const here = ctx.file;
				if (here)
					menu.addItem((i) =>
						i
							.setTitle("Вставить карту…")
							.setIcon("mappa")
							.onClick(() => this.binder.pickEmbed(editor, here)),
					);
				const file = ctx.file;
				if (file)
					menu.addItem((i) =>
						i
							.setTitle("Привязать к…")
							.setIcon("link")
							.onClick(() => this.binder.pickForLine(editor, file)),
					);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file, source, leaf) => {
				const view = leaf?.view;
				if (source !== "more-options" || !(view instanceof MarkdownView)) return;
				if (leaf && file instanceof TFile && this.isDashboardPath(file.path)) {
					menu.addItem((i) =>
						i
							.setTitle("Открыть картами")
							.setIcon("mappa-maps")
							.onClick(() => {
								this.noteMode.delete(leaf);
								void leaf.setViewState({ type: MAPS_VIEW, state: { file: file.path } });
							}),
					);
				}
				if (leaf && file instanceof TFile && !this.isDashboardPath(file.path) && this.isMapNote(file.path, true)) {
					menu.addItem((i) =>
						i
							.setTitle("Открыть картой")
							.setIcon("mappa")
							.onClick(() => {
								this.noteMode.delete(leaf);
								void leaf.setViewState({ type: MAP_VIEW, state: { file: file.path } });
							}),
					);
				}
				// конспект или карточка книги (0.12): конспект картой
				const outline = file instanceof TFile ? this.sources.outlineFor(file) : null;
				if (outline)
					menu.addItem((i) =>
						i
							.setTitle("Конспект картой")
							.setIcon("mappa")
							.onClick(() => void this.openOutlineMap(outline)),
					);
				if (file instanceof TFile && file.extension === "md" && !this.isDashboardPath(file.path)) {
					menu.addItem((i) =>
						i
							.setTitle("Привязать заметку к…")
							.setIcon("link")
							.onClick(() => this.binder.pickForNote(file)),
					);
				}
				if (view.getMode() !== "source") return;
				menu.addItem((i) =>
					i
						.setTitle("Новая карта здесь")
						.setIcon("mappa")
						.onClick(() => this.insertMap(view.editor, view)),
				);
				if (file instanceof TFile)
					menu.addItem((i) =>
						i
							.setTitle("Вставить карту…")
							.setIcon("mappa")
							.onClick(() => this.binder.pickEmbed(view.editor, file)),
					);
			}),
		);

		this.addSettingTab(new MappaSettingTab(this.app, this));

		this.registerEvent(this.index.on("changed", () => this.onIndexChanged()));
		// окна заметок на картах: заметку поправили — её начало в окнах рисуется заново (0.6.3)
		this.registerEvent(
			this.app.vault.on("modify", (f) => {
				if (!(f instanceof TFile)) return;
				this.embedsChanged(f.path, false);
				this.sessionsChanged(f);
				if (this.sheets.isSheet(f)) void this.sheets.changed(f);
			}),
		);
		this.registerEvent(this.app.vault.on("create", (f) => f instanceof TFile && this.embedsChanged(f.path, true)));
		// карточка книги поменялась (полка, прогресс, выделения) — источники на картах перерисуются (0.12)
		this.registerEvent(this.app.metadataCache.on("changed", (f) => this.sources.metadataChanged(f)));
		this.registerEvent(
			this.app.vault.on("delete", (f) => {
				this.embedsChanged(f.path, true);
				this.sheets.moved(f.path, null);
				this.sources.moved(f.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (f, old) => {
				this.sheets.moved(old, f.path);
				this.sources.moved(old);
				this.embedsChanged(old, true);
				this.memoryMoved(old, f.path);
			}),
		);
		this.app.workspace.onLayoutReady(() => {
			// Obsidian мог поставить styles.css уже после загрузки плагина — проверить ещё раз
			this.styles.check();
			window.setTimeout(() => this.styles.check(), 1500);
			// заметка-дашборд, открытая до запуска плагина, — сразу дашбордом
			this.app.workspace.iterateAllLeaves((leaf) => {
				const st = leaf.getViewState();
				const file = st.state?.file;
				if (st.type !== "markdown" || typeof file !== "string" || this.noteMode.get(leaf) === file) return;
				if (this.isDashboardPath(file)) void leaf.setViewState({ ...st, type: MAPS_VIEW });
				else if (this.isMapNote(file)) void leaf.setViewState({ ...st, type: MAP_VIEW });
			});
			// дашборд, восстановленный с прошлого раза, — загрузить, если его видно
			for (const leaf of this.dashboardLeaves()) {
				if ((leaf as unknown as { isVisible?: () => boolean }).isVisible?.()) void this.wakeDashboard(leaf);
			}
			// читать хранилище чуть позже: Obsidian на iPad сначала открывает заметки
			window.setTimeout(() => this.index.start(), 1200);
		});
	}

	onunload() {
		if (this.embedTimer !== null) window.clearTimeout(this.embedTimer);
		this.unloading = true;
		for (const a of this.mapActionEls) a.remove();
		this.mapActionEls.clear();
		document.querySelectorAll("input.mappa-import-picker").forEach((x) => x.remove());
		// дашборды снова становятся заметками — без плагина там база Obsidian
		for (const leaf of [...this.app.workspace.getLeavesOfType(MAPS_VIEW), ...this.app.workspace.getLeavesOfType(MAP_VIEW)]) {
			const st = leaf.getViewState();
			void leaf.setViewState({ ...st, type: "markdown" });
		}
	}

	/** заметка-дашборд открывается дашбордом: Obsidian просит вкладку показать её как markdown — показываем картами */
	private patchLeaves() {
		const proto = WorkspaceLeaf.prototype as unknown as { setViewState: (s: ViewState, e?: unknown) => Promise<void> };
		const orig = proto.setViewState;
		let active = true;
		const plugin = this;
		const wrapper = function (this: WorkspaceLeaf, state: ViewState, eState?: unknown): Promise<void> {
			const file = state?.state?.file;
			if (active && !plugin.unloading && state?.type === "markdown" && typeof file === "string") {
				const forced = plugin.noteMode.get(this);
				if (forced !== undefined && forced !== file) plugin.noteMode.delete(this);
				if (plugin.noteMode.get(this) !== file) {
					// «010 Карты» — дашбордом, заметка-карта — сразу картой
					if (plugin.isDashboardPath(file)) state = { ...state, type: MAPS_VIEW };
					else if (plugin.isMapNote(file)) state = { ...state, type: MAP_VIEW };
				}
			}
			return orig.call(this, state, eState);
		};
		proto.setViewState = wrapper;
		this.register(() => {
			// кто-то обернул после нас — не снимать чужую обёртку, а просто выключить свою
			if (proto.setViewState === wrapper) proto.setViewState = orig;
			else active = false;
		});
	}

	async loadSettings() {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<MappaSettings> | null) };
		this.settings.parents = { ...(this.settings.parents ?? {}) };
		this.settings.schemaViews = { ...(this.settings.schemaViews ?? {}) };
		this.settings.cameras = { ...(this.settings.cameras ?? {}) };
		this.settings.opened = Array.isArray(this.settings.opened) ? this.settings.opened.filter((o) => o && typeof o.key === "string") : [];
		if (typeof this.settings.helpSeen !== "string") this.settings.helpSeen = "";
		this.settings.boardHelpSeen = this.settings.boardHelpSeen === true;
		this.settings.sheets = { ...(this.settings.sheets ?? {}) };
		this.settings.sheetPrefs = { ...DEFAULT_SHEET_PREFS, ...(this.settings.sheetPrefs ?? {}) };
	}

	// ── где стояла карта и что открывали (0.8) ──

	camera(path: string, index: number): Camera | null {
		return this.settings.cameras?.[`${path}#${index}`] ?? null;
	}

	saveCamera(path: string, index: number, c: Camera) {
		const all = (this.settings.cameras ??= {});
		const key = `${path}#${index}`;
		delete all[key];
		all[key] = { s: c.s, x: c.x, y: c.y, sel: c.sel ? [...c.sel] : null };
		const keys = Object.keys(all);
		for (const k of keys.slice(0, Math.max(0, keys.length - CAMERAS_LIMIT))) delete all[k];
		this.saveSettingsSoon();
	}

	/** карту показали — сверху «Недавних»; дашборд узнаёт сразу */
	noteOpened(path: string, index: number) {
		const key = `${path}#${index}`;
		const list = (this.settings.opened ?? []).filter((o) => o.key !== key);
		list.unshift({ key, at: Date.now() });
		this.settings.opened = list.slice(0, OPENED_LIMIT);
		this.saveSettingsSoon();
		for (const leaf of this.app.workspace.getLeavesOfType(MAPS_VIEW)) {
			if (leaf.view instanceof MapsView) leaf.view.refresh();
		}
	}

	/** что открывали: свежие первыми */
	openedMaps(): { key: string; at: number }[] {
		return this.settings.opened ?? [];
	}

	/** жесты поверх карты: показать самой один раз после обновления — и запомнить.
	 *  topic «board» — жесты доски на первой открытой доске (0.10) */
	helpOnce(topic?: "board"): boolean {
		if (topic === "board") {
			if (this.settings.boardHelpSeen) return false;
			this.settings.boardHelpSeen = true;
			this.saveSettingsSoon();
			return true;
		}
		if (this.settings.helpSeen === HELP_VERSION) return false;
		this.settings.helpSeen = HELP_VERSION;
		this.saveSettingsSoon();
		return true;
	}

	/** заметку переименовали или перенесли: её место, «Недавние» и вид схемы едут за ней */
	private memoryMoved(oldPath: string, newPath: string) {
		const move = <T>(all: Record<string, T> | undefined) => {
			if (!all) return false;
			let any = false;
			for (const k of Object.keys(all)) {
				const i = k.lastIndexOf("#");
				if (i < 0 || k.slice(0, i) !== oldPath) continue;
				all[newPath + k.slice(i)] = all[k];
				delete all[k];
				any = true;
			}
			return any;
		};
		let changed = move(this.settings.cameras);
		changed = move(this.settings.schemaViews) || changed;
		for (const o of this.settings.opened ?? []) {
			const i = o.key.lastIndexOf("#");
			if (i >= 0 && o.key.slice(0, i) === oldPath) {
				o.key = newPath + o.key.slice(i);
				changed = true;
			}
		}
		if (changed) this.saveSettingsSoon();
	}

	private settingsTimer = 0;
	/** записать настройки чуть позже: карту двигают — не писать на каждый кадр */
	saveSettingsSoon() {
		window.clearTimeout(this.settingsTimer);
		this.settingsTimer = window.setTimeout(() => void this.saveSettings(), 1500);
	}

	// ── схема (0.7.0) ──

	/** что было видно на схеме file#index в прошлый раз */
	schemaView(file: TFile, index: number): SchemaViewPrefs | null {
		return this.schemaViewAt(file.path, index);
	}

	/** вид схемы по пути заметки — для вклеек и миниатюр */
	schemaViewAt(path: string, index: number): SchemaViewPrefs | null {
		return this.settings.schemaViews?.[`${path}#${index}`] ?? null;
	}

	saveSchemaView(file: TFile, index: number, v: SchemaViewPrefs) {
		const all = (this.settings.schemaViews ??= {});
		const key = `${file.path}#${index}`;
		delete all[key];
		all[key] = { ...v, hidden: [...v.hidden] };
		const keys = Object.keys(all);
		for (const k of keys.slice(0, Math.max(0, keys.length - SCHEMA_VIEWS_LIMIT))) delete all[k];
		void this.saveSettings();
	}

	/** «Новая схема»: имя — и чистая схема (один узел) новой заметкой в папке карт, сразу во вкладке.
	 *  Узких заготовок нет (1.0): схема — общий инструмент для любой темы */
	newSchema() {
		new Namer(this.app, SCHEMA_TEXT, async (name) => {
			const folder = this.folderPath();
			try {
				await this.ensureFolder(folder);
				const file = await this.app.vault.create(freePath(this, folder, name), blankTemplate());
				await this.index.update(file);
				await this.openMapTab(file);
			} catch (err) {
				this.reportError(`не удалось создать схему в «${folder || "/"}»`, err);
			}
		}).open();
	}

	/** «Новая доска» (0.10): имя — и новая заметка `%% доска %%` в папке карт, сразу во вкладке.
	 *  Первый элемент — имя доски заголовком посередине; дальше «＋ Добавить» */
	newBoard() {
		new Namer(this.app, BOARD_TEXT, async (name) => {
			const folder = this.folderPath();
			try {
				await this.ensureFolder(folder);
				const title = name.replace(/%%/g, "").replace(/\s+/g, " ").trim() || "Новая доска";
				const file = await this.app.vault.create(freePath(this, folder, title), `${BOARD_MARKER_TEXT}\n- ${title} %%@0,0 размер:заголовок%%\n`);
				await this.index.update(file);
				await this.openMapTab(file);
			} catch (err) {
				this.reportError(`не удалось создать доску в «${folder || "/"}»`, err);
			}
		}).open();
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

	/** карточка книги источника — во вкладке (0.12) */
	async openSourceCard(link: SourceLink, sourcePath: string) {
		const card = this.sources.cardOf(link, sourcePath);
		if (!card) {
			new Notice("Mappa: карточки этой книги нет в хранилище");
			return;
		}
		await this.app.workspace.getLeaf(false).openFile(card);
	}

	/** конспект книги источника — картой поверх всего (0.12) */
	async openOutlineOf(link: SourceLink, sourcePath: string) {
		const card = this.sources.cardOf(link, sourcePath);
		const outline = card ? this.sources.outlineOf(card) : null;
		if (!outline) {
			new Notice(card ? "Mappa: у этой книги ещё нет конспекта — он появится, когда начнёшь его в Читальне" : "Mappa: карточки этой книги нет в хранилище");
			return;
		}
		await this.openOutlineMap(outline);
	}

	/** конспект картой: заметка конспекта — главы ветками, пункты глубже (0.12). Поверх всего, «Готово» — назад */
	async openOutlineMap(file: TFile) {
		const target = new OutlineTarget(this.app, file, this.sources.outlineTitle(file));
		const text = await target.read();
		if (text === null) return;
		const shape = outlineShape(text);
		const doc = shape.problem ? null : target.parse(text);
		if (!doc) {
			// абзац, заголовок поглубже, цитата — карта записала бы их не так: конспект правят в заметке
			const at = shape.problem?.line ?? 0;
			new Notice(`Mappa: в конспекте есть текст не списком (строка ${at + 1}) — картой его не записать без потерь. Открываю конспект на этой строке`, 9000);
			await this.app.workspace.getLeaf(false).openFile(file, { eState: { line: at } });
			return;
		}
		new MapModal(this, doc, target, {}).open();
	}

	openLink(href: string, internal: boolean, sourcePath: string) {
		if (!internal) {
			// ссылка Читальни на место в книге — книга сразу, без выхода в систему и обратно (0.12)
			if (this.sources.openPlaceUri(href)) return;
			window.open(href, "_blank");
			return;
		}
		// заметка-карта откроется сама картой (см. patchLeaves)
		void this.app.workspace.openLinkText(href, sourcePath, false);
	}

	/** заметка — отдельная карта (в ней только карта): открывается сразу картой.
	 *  Пока указатель не прочитал заметку — по папке карт */
	isMapNote(path: string, indexOnly = false): boolean {
		if (!path.toLowerCase().endsWith(".md") || this.isDashboardPath(path)) return false;
		if (this.index.knows(path)) {
			const maps = this.index.mapsOf(path);
			return maps.length === 1 && maps[0].standalone;
		}
		if (indexOnly) return false;
		const folder = this.folderPath();
		return !!folder && path.startsWith(`${folder}/`);
	}

	/** заметку-карту в этой вкладке — обычной заметкой, курсор в списке карты */
	async openMapNoteAsText(leaf: WorkspaceLeaf, file: TFile, index = 0) {
		this.noteMode.set(leaf, file.path);
		await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "source", source: false }, active: true });
		await this.revealSource(file, index);
	}

	/** открыть заметку-карту во вкладке; path — мысль, на которой открыть */
	async openMapTab(file: TFile, path: number[] | null = null) {
		const open = this.app.workspace.getLeavesOfType(MAP_VIEW).find((l) => (l.view as MapView).file?.path === file.path);
		const leaf = open ?? this.app.workspace.getLeaf("tab");
		if (!open) {
			this.noteMode.delete(leaf);
			await leaf.openFile(file);
		}
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		if (leaf.view instanceof MapView) leaf.view.showAt(path);
	}

	/** ошибка в Mappa — сказать окошком, а не молча оставить пустой экран */
	reportError(what: string, err: unknown, el?: HTMLElement) {
		console.error(`Mappa: ${what}`, err);
		const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
		new Notice(`Mappa: ${what}.\n${msg}`, 15000);
		if (el) {
			el.querySelector(".mappa-maps-error")?.remove();
			const box = el.createDiv({ cls: "mappa-maps-error" });
			box.createEl("p", { text: `Mappa: ${what}.` });
			box.createEl("p", { text: msg });
			box.createEl("p", { text: "Пришли снимок этого экрана." });
		}
	}

	/** ошибки Mappa, которые никто не поймал, — окошком (на iPad нет консоли) */
	private catchErrors() {
		const handler = (ev: ErrorEvent | PromiseRejectionEvent) => {
			const err: unknown = "reason" in ev ? ev.reason : ev.error;
			const stack = String((err as { stack?: string } | null)?.stack ?? "");
			if (!/ars-mappa|Mappa/.test(stack)) return;
			this.reportError("ошибка", err);
		};
		window.addEventListener("error", handler);
		window.addEventListener("unhandledrejection", handler);
		this.register(() => {
			window.removeEventListener("error", handler);
			window.removeEventListener("unhandledrejection", handler);
		});
	}

	// ── двери между деревьями ──

	/** карта из текста заметки */
	parseMap(file: TFile, index: number, text: string): MapDoc | null {
		const got = parseMapAt(text, index, { fallbackTitle: file.basename, defaultUseTab: this.useTabs() });
		if (!got) return null;
		// карта формата новее этой Mappa (0.9): не правим — испортили бы
		if (got.block.version > FORMAT_VERSION) {
			this.newerFormat(file, got.block.version);
			return null;
		}
		return got.doc;
	}

	private newerSeen = new Set<string>();

	/** сказать один раз за запуск: карта новой Mappa, эта её не трогает */
	private newerFormat(file: TFile, version: number) {
		if (this.newerSeen.has(file.path)) return;
		this.newerSeen.add(file.path);
		new Notice(
			`Mappa: «${file.basename}» — карта новой Mappa (формат v${version}). Эта Mappa её не правит, чтобы не испортить, — открыта заметкой. Обнови Mappa: палитра команд → «BRAT: Check for updates to all beta plugins».`,
			15000,
		);
	}

	/** заметку открытой поверх карты поменяли снаружи (синхронизация) — правка покажет это, когда её не перебьёшь (0.9).
	 *  Вкладка-карта узнаёт сама (setViewData) */
	private sessionsChanged(f: TFile) {
		for (const s of this.sessions) {
			if (s.inTab || !s.shows((r) => r.file?.path === f.path)) continue;
			void this.app.vault.cachedRead(f).then((text) => {
				if (recentWrites.get(f.path) !== text) s.reloadWhenIdle();
			});
		}
	}

	/** одну и ту же мысль поправили по-разному здесь и на другом устройстве (0.9): на карте осталась
	 *  последняя правка, другая — сюда, в заметку «История слияний» в папке карт */
	async recordConflicts(file: TFile, conflicts: MergeConflict[]) {
		if (!conflicts.length) return;
		const dir = this.folderPath();
		const path = normalizePath(dir ? `${dir}/${HISTORY_NOTE}.md` : `${HISTORY_NOTE}.md`);
		const now = new Date();
		const when = `${now.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })}, ${now.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
		let link = `[[${file.basename}]]`;
		try {
			link = this.app.fileManager.generateMarkdownLink(file, path).replace(/^!/, "");
		} catch {
			/* ссылка по имени */
		}
		const out: string[] = [`## ${when} · ${link}`, ""];
		const shown = (lines: string[]) => (lines.length ? lines.map((l) => `\t${l.replace(/^\s+/, "")}`) : ["\t- (убрано)"]);
		for (const c of conflicts) {
			out.push("- Осталось на карте:", ...shown(c.ours), "- Было на другом устройстве:", ...shown(c.theirs));
		}
		out.push("");
		try {
			await this.ensureFolder(dir);
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFile) await this.app.vault.process(existing, (data) => `${data.replace(/\s*$/, "")}\n\n${out.join("\n")}`);
			else
				await this.app.vault.create(
					path,
					[
						"Mappa пишет сюда, когда одну и ту же мысль поправили по-разному на двух устройствах, пока они не видели друг друга: на карте остаётся последняя правка, а другая — здесь. Записи можно удалять.",
						"",
						...out,
					].join("\n"),
				);
			new Notice(`Mappa: «${file.basename}» — слита с правкой с другого устройства. Спорное (${conflicts.length}) — в «${HISTORY_NOTE}».`, 10000);
		} catch (err) {
			console.error("Mappa: история слияний", err);
		}
	}

	/** ведёт ли ссылка в отдельное древо и сколько в нём мыслей */
	doorInfo(target: string, sourcePath: string): DoorInfo | null {
		const file = this.index.resolveMapFile(target, sourcePath);
		const m = file ? this.index.mapsOf(file.path)[0] : null;
		return m ? { count: m.count, title: m.title } : null;
	}

	/** из каких деревьев ведут двери в эту заметку */
	entrancesOf(file: TFile): Entrance<MapTarget>[] {
		const out: Entrance<MapTarget>[] = [];
		for (const e of this.index.entrances(file.path)) {
			const src = this.app.vault.getAbstractFileByPath(e.map.path);
			if (!(src instanceof TFile)) continue;
			// мысли от центра до двери — звенья пути над картой
			const via: { label: string; path: number[] }[] = [];
			for (let k = 1; k < e.at.length; k++) {
				const p = e.at.slice(0, k);
				const t = e.map.texts.find((x) => x.path.length === k && x.path.every((v, j) => v === p[j]));
				if (t) via.push({ label: t.text || "…", path: p });
			}
			out.push({ ref: new MapTarget(this.app, src, e.map.index), label: e.map.title, path: e.at, via });
		}
		return out;
	}

	/** «Выше» помнит прошлый путь: из какого древа пришли в это */
	lastParent(file: TFile, index: number): MapTarget | null {
		const key = this.settings.parents?.[`${file.path}#${index}`];
		if (!key) return null;
		const i = key.lastIndexOf("#");
		const f = this.app.vault.getAbstractFileByPath(key.slice(0, i));
		return f instanceof TFile ? new MapTarget(this.app, f, Number(key.slice(i + 1)) || 0) : null;
	}

	rememberParent(file: TFile, index: number, parent: TFile, parentIndex: number) {
		const parents = (this.settings.parents ??= {});
		const key = `${file.path}#${index}`;
		const val = `${parent.path}#${parentIndex}`;
		if (parents[key] === val) return;
		delete parents[key];
		parents[key] = val;
		const keys = Object.keys(parents);
		for (const k of keys.slice(0, Math.max(0, keys.length - PARENTS_LIMIT))) delete parents[k];
		void this.saveSettings();
	}

	/** «Вырастить в отдельное древо»: ветка уходит в свою заметку; карточке — ссылка на неё */
	async grow(source: TFile | null, node: MapNode, doc: MapDoc): Promise<{ link: string; token: string } | null> {
		// ветку забираем сразу, пока её не тронули
		const sub = doc.extract(node);
		const label = plainText(node.text).replace(/[|[\]]/g, " ").replace(/\s+/g, " ").trim();
		const content = `${MARKER_TEXT}\n${serializeDoc(sub).join("\n")}\n`;
		const folder = this.folderPath();
		try {
			await this.ensureFolder(folder);
			const file = await this.app.vault.create(freePath(this, folder, label || "Карта"), content);
			// id ветки уехали в новое древо — ссылки на них в заметках переписываются туда же
			const ids = new Set<string>();
			for (const n of sub.walk()) if (n.bid) ids.add(n.bid);
			this.grown.set(file.path, { content, source: source?.path ?? null, ids });
			await this.index.update(file);
			if (ids.size) await this.binder.relink(ids, file);
			const linktext = this.app.metadataCache.fileToLinktext(file, source?.path ?? "", true);
			const link = linktext === label ? `[[${linktext}]]` : `[[${linktext}|${label}]]`;
			return { link, token: file.path };
		} catch (err) {
			console.error("Mappa: вырастить древо", err);
			new Notice(`Mappa: не удалось создать заметку для древа в «${folder || "/"}». Проверь папку в настройках.`);
			return null;
		}
	}

	// ── один холст (0.6.1) ──

	/** древо за дверью — из указателя, для силуэта рядом с выбранной дверью */
	doorDoc(target: string, sourcePath: string): MapDoc | null {
		const file = this.index.resolveMapFile(target, sourcePath);
		const m = file ? this.index.mapsOf(file.path)[0] : null;
		// за дверью схема или доска: древом её не приоткрыть — откроется сразу ею
		if (!m || isPlaced(m.kind)) return null;
		return parseList(m.src, { title: m.heading, defaultUseTab: this.useTabs() });
	}

	/** заметки-деревья, в которые можно попасть из этой дверями (с ней самой) — к ним прикрепить нельзя: вышел бы круг */
	treesBelow(path: string): Set<string> {
		const out = new Set<string>([path]);
		const queue = [path];
		while (queue.length) {
			const p = queue.shift()!;
			for (const m of this.index.mapsOf(p)) {
				for (const l of m.links) {
					const f = this.index.resolveMapFile(l.target, p);
					if (f && !out.has(f.path)) {
						out.add(f.path);
						queue.push(f.path);
					}
				}
			}
		}
		return out;
	}

	/** «Частью древа…»: под выбранной мыслью другого древа — дверь в это древо (или древо вливается туда).
	 *  Вернуть подпись той мысли */
	attachTree(file: TFile, doc: MapDoc): Promise<string | null> {
		const below = this.treesBelow(file.path);
		return new Promise((resolve) => {
			new NodePicker(
				this,
				async (hit) => {
					try {
						resolve(await this.attachAt(hit, file, doc));
					} catch (err) {
						this.reportError("не удалось прикрепить древо", err);
						resolve(null);
					}
				},
				{ placeholder: `«${plainText(doc.rootLabel())}» — частью древа… Выбери мысль`, filter: (h) => !below.has(h.map.path), onCancel: () => resolve(null) },
			).open();
		});
	}

	/** мысль выбрана: спросить, как соединить — дверью или влить, и сделать */
	private async attachAt(hit: NodeHit, file: TFile, doc: MapDoc): Promise<string | null> {
		const dest = this.app.vault.getAbstractFileByPath(hit.map.path);
		if (!(dest instanceof TFile)) return null;
		const name = hit.node.chain[hit.node.chain.length - 1] ?? "";
		const label = plainText(doc.rootLabel()) || file.basename;
		const how = await this.merger.askHow(label, name || hit.map.title, this.merger.checkAttach(file, dest.path));
		if (how === null) return null;
		if (how === "door") return (await this.addDoor(hit, file, doc))?.name ?? null;
		return this.attachByMerge(hit, file, doc);
	}

	/** дверь под выбранной мыслью, а за ней — влить: открыть ту карту на новой двери и вливать так же, как из листа карточки */
	private async attachByMerge(hit: NodeHit, file: TFile, doc: MapDoc): Promise<string | null> {
		const door = await this.addDoor(hit, file, doc, true);
		if (!door) return null;
		const match = (r: MapTarget) => r.file?.path === hit.map.path && r.index === hit.map.index;
		await this.binder.openNode({ map: hit.map, node: { ...hit.node, path: door.path } });
		const session = await this.sessionShowing(match);
		const ok = session ? await session.mergeAt(door.path) : false;
		if (!ok) {
			new Notice(`Mappa: дверь в «${file.basename}» поставлена, но влить не вышло. Влить можно позже: коснись двери → «Влить древо сюда»`, 9000);
		}
		return door.name;
	}

	/** сессия, в которой сейчас открыта эта карта (она только что открывалась — подождать, пока встанет) */
	private async sessionShowing(match: (r: MapTarget) => boolean): Promise<MapSession<MapTarget> | null> {
		for (let i = 0; i < 60; i++) {
			for (const s of this.sessions) if (s.shows(match)) return s;
			await new Promise((r) => window.setTimeout(r, 50));
		}
		return null;
	}

	/** дверь в это древо — последней веткой выбранной мысли; вернуть подпись мысли и путь двери */
	private async addDoor(hit: NodeHit, file: TFile, doc: MapDoc, quiet = false): Promise<{ name: string; path: number[] } | null> {
		const dest = this.app.vault.getAbstractFileByPath(hit.map.path);
		if (!(dest instanceof TFile)) return null;
		const label = plainText(doc.rootLabel()).replace(/[|[\]]/g, " ").replace(/\s+/g, " ").trim();
		const linktext = this.app.metadataCache.fileToLinktext(file, dest.path, true);
		const link = !label || linktext === label ? `[[${linktext}]]` : `[[${linktext}|${label}]]`;
		const name = hit.node.chain[hit.node.chain.length - 1] ?? "";
		const match = (r: MapTarget) => r.file?.path === dest.path && r.index === hit.map.index;
		let path: number[] | null = null;
		for (const s of this.sessions) if (!path) path = s.appendChild(match, hit.node.path, link);
		if (!path) {
			const target = new MapTarget(this.app, dest, hit.map.index);
			const text = await target.read();
			const parsed = text !== null ? parseMapAt(text, hit.map.index, { fallbackTitle: dest.basename, defaultUseTab: this.useTabs() }) : null;
			const node = parsed?.doc.byPath(hit.node.path);
			if (!parsed || !node || node.isNote) {
				new Notice("Mappa: мысль не нашлась — карту поменяли. Попробуй ещё раз.");
				return null;
			}
			const added = parsed.doc.addChild(node);
			added.text = link;
			path = parsed.doc.pathOf(added);
			if (!(await target.write(serializeDoc(parsed.doc)))) return null;
		}
		await this.index.update(dest);
		if (!quiet) new Notice(`«${label || file.basename}» — теперь ветвь «${name}» (${hit.map.title})`);
		return { name, path };
	}

	// ── двойники и нити (0.6.4) ──

	/** двойник: нынешний текст подлинника (без разметки); null — не нашёлся */
	echoText(target: string, id: string, sourcePath: string): string | null {
		const hit = this.binder.resolve(target, id, sourcePath);
		return hit ? (hit.node.chain[hit.node.chain.length - 1] ?? null) : null;
	}

	/** нити карты file#index (doc — то, что сейчас на экране): внутри древа и в другие деревья, туда и оттуда */
	threadsFor(file: TFile, index: number, doc: MapDoc) {
		const inner: { from: number; to: number }[] = [];
		const outer: { node: number; key: string; tree: string; dir: "out" | "in"; ref: MapTarget; path: number[] }[] = [];
		const byBid = new Map<string, MapNode>();
		for (const n of doc.walk()) if (n.bid) byBid.set(n.bid, n);
		const here = (p: string, i: number) => p === file.path && i === index;
		// свои нити
		for (const n of doc.walk()) {
			if (n.isNote) continue;
			for (const l of threadLinksOf(n.text)) {
				const hit = this.binder.resolve(l.target, l.id, file.path);
				if (!hit) continue;
				if (here(hit.map.path, hit.map.index)) {
					const to = byBid.get(l.id);
					if (to) inner.push({ from: n.id, to: to.id });
					continue;
				}
				const f = this.app.vault.getAbstractFileByPath(hit.map.path);
				if (f instanceof TFile) outer.push({ node: n.id, key: `${hit.map.path}#${hit.map.index}`, tree: hit.map.title, dir: "out", ref: new MapTarget(this.app, f, hit.map.index), path: hit.node.path });
			}
		}
		// нити из других деревьев сюда
		if (byBid.size) {
			for (const m of this.index.all()) {
				if (here(m.path, m.index) || !m.threads?.length) continue;
				for (const t of m.threads) {
					const to = byBid.get(t.id);
					if (!to) continue;
					const hit = this.binder.resolve(t.target, t.id, m.path);
					if (!hit || !here(hit.map.path, hit.map.index)) continue;
					const f = this.app.vault.getAbstractFileByPath(m.path);
					if (f instanceof TFile) outer.push({ node: to.id, key: `${m.path}#${m.index}`, tree: m.title, dir: "in", ref: new MapTarget(this.app, f, m.index), path: t.path });
				}
			}
		}
		return { inner, outer };
	}

	threadMode(): ThreadMode {
		return THREAD_MODES.includes(this.settings.threadMode) ? this.settings.threadMode : "quiet";
	}

	setThreadMode(mode: ThreadMode) {
		this.settings.threadMode = mode;
		void this.saveSettings();
	}

	/** «Связать…»: мысль любой карты (кроме самой этой) — id ей, ссылка отсюда */
	pickNodeLink(file: TFile | null, node: MapNode, doc: MapDoc): Promise<{ linktext: string; id: string; label: string } | null> {
		const self = file ? doc.pathOf(node) : null;
		return new Promise((resolve) => {
			new NodePicker(
				this,
				async (hit) => {
					const bid = hit.node.bid ?? (await this.binder.ensureId(hit.map.path, hit.map.index, hit.node.path));
					const f = this.app.vault.getAbstractFileByPath(hit.map.path);
					if (!bid || !(f instanceof TFile)) {
						new Notice("Mappa: мысль не нашлась — карту поменяли. Попробуй ещё раз.");
						return resolve(null);
					}
					this.binder.remember(bid);
					resolve({ linktext: this.binder.linktext(f, file?.path ?? ""), id: bid, label: hit.node.chain[hit.node.chain.length - 1] ?? hit.map.title });
				},
				{
					placeholder: "Связать с… — мысль любой карты",
					filter: (h) => !(file && h.map.path === file.path && self && h.node.path.length === self.length && h.node.path.every((v, i) => v === self[i])),
					onCancel: () => resolve(null),
				},
			).open();
		});
	}

	/** связь мысли с узлом другого древа: первая ссылка [[Карта#^id]] в её тексте */
	nodeLink(sourcePath: string, node: MapNode): { label: string; ref: MapTarget; path: number[] } | null {
		for (const l of blockLinksOf(node.text)) {
			const hit = this.binder.resolve(l.target, l.id, sourcePath);
			const f = hit ? this.app.vault.getAbstractFileByPath(hit.map.path) : null;
			if (!hit || !(f instanceof TFile)) continue;
			const last = hit.node.chain[hit.node.chain.length - 1] ?? "";
			const label = hit.node.chain.length > 1 ? `${hit.map.title} › ${last}` : hit.map.title;
			return { label, ref: new MapTarget(this.app, f, hit.map.index), path: hit.node.path };
		}
		return null;
	}

	/** отменили «Вырастить»: заметку убрать, если её ещё не правили */
	async unGrow(path: string) {
		const g = this.grown.get(path);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (g === undefined || !(file instanceof TFile)) return;
		// ветка вернулась — и ссылки на её узлы ведут обратно
		const source = g.source ? this.app.vault.getAbstractFileByPath(g.source) : null;
		if (g.ids.size && source instanceof TFile) await this.binder.relink(g.ids, source);
		if ((await this.app.vault.read(file)) !== g.content) return;
		this.grown.delete(path);
		await this.app.fileManager.trashFile(file);
	}

	/** открыть карту заметки во весь экран (из дашборда, по ссылке) */
	async openMap(file: TFile, index: number, o: { selectPath?: number[] | null; parents?: ParentFrame<MapTarget>[] } = {}) {
		const target = new MapTarget(this.app, file, index);
		const text = await target.read();
		const doc = text !== null ? this.parseMap(file, index, text) : null;
		if (!doc) {
			new Notice("Mappa: карта в заметке не нашлась");
			return;
		}
		new MapModal(this, doc, target, { selectPath: o.selectPath ?? null, parents: o.parents }).open();
	}

	/** вклейка ![[Карта]] / ![[Карта#^id]]: какая заметка, какая карта в ней и где ветка; null — это не карта */
	mapEmbed(target: string, id: string | null, sourcePath: string): { file: TFile; map: IndexedMap; path: number[] } | null {
		const linkpath = getLinkpath(target);
		if (!linkpath) return null;
		const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		if (!(file instanceof TFile) || file.path === sourcePath) return null;
		const maps = this.index.mapsOf(file.path);
		if (!maps.length) return null;
		if (!id) return { file, map: maps[0], path: [] };
		for (const m of maps) {
			const n = m.nodes.find((x) => x.bid === id);
			if (n) return { file, map: m, path: n.path };
		}
		return null;
	}

	/** касание вклейки чужой карты: правка той самой карты, ветка — выбрана */
	async openEmbedded(file: TFile, index: number, path: number[]) {
		await this.openMap(file, index, { selectPath: path.length ? path : null });
	}

	/** дверь во вклейке: сразу в древо за ней, а путь сверху ведёт назад в эту карту */
	async openDoorFrom(source: TFile, mapIndex: number, sourceDoc: MapDoc, doorPath: number[], target: string) {
		const file = this.index.resolveMapFile(target, source.path);
		if (!file) {
			void this.app.workspace.openLinkText(target, source.path, false);
			return;
		}
		await this.openMap(file, 0, { parents: [{ ref: new MapTarget(this.app, source, mapIndex), doc: sourceDoc, selectPath: doorPath }] });
	}

	/** указатель поменялся: двери и входы в открытых картах, вклейки, дашборд */
	/** значки «Картой» в шапках заметок-карт */
	private readonly mapActions = new WeakMap<MarkdownView, HTMLElement>();
	private readonly mapActionEls = new Set<HTMLElement>();

	/** у заметки-карты, открытой текстом, — значок «Картой» в шапке; у прочих заметок его нет */
	private syncMapActions() {
		if (this.unloading) return;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) return;
			const file = view.file;
			const want = !!file && !this.isDashboardPath(file.path) && this.isMapNote(file.path, true);
			const have = this.mapActions.get(view);
			if (want && (!have || !have.isConnected)) {
				const a = view.addAction("mappa", "Картой", () => {
					const f = view.file;
					if (!f) return;
					this.noteMode.delete(leaf);
					void leaf.setViewState({ type: MAP_VIEW, state: { file: f.path } });
				});
				a.addClass("mappa-to-map");
				this.mapActions.set(view, a);
				this.mapActionEls.add(a);
			} else if (!want && have) {
				have.remove();
				this.mapActions.delete(view);
				this.mapActionEls.delete(have);
			}
		});
	}

	private embedTimer: number | null = null;
	private embedFiles = false;

	/** виды окон поменялись (плагин подключил или отключил свой) — показать окна заново */
	private refreshAllWindows() {
		for (const s of this.sessions) s.refreshWindows(false);
		for (const f of this.figures) f.refreshWindows(false);
	}

	/** заметки или картинки для окон на картах поменялись — перерисовать окна (не чаще раза в ~⅓ с) */
	/** вставки с этим файлом нарисовать заново; files — файлы появились, пропали или стали другими (лист, 0.11) */
	embedsChanged(path: string, files: boolean) {
		this.attacher.forget(path);
		this.embedFiles ||= files;
		if (this.embedTimer !== null) return;
		this.embedTimer = window.setTimeout(() => {
			this.embedTimer = null;
			const all = this.embedFiles;
			this.embedFiles = false;
			for (const s of this.sessions) s.refreshWindows(all);
			for (const f of this.figures) f.refreshWindows(all);
		}, 350);
	}

	private onIndexChanged() {
		this.syncMapActions();
		const sig = this.index.doorSignature();
		const doors = sig !== this.doorSig;
		this.doorSig = sig;
		for (const s of this.sessions) s.refresh(doors);
		for (const e of this.mapEmbeds) e.render();
		for (const w of [...this.mapWindows]) w();
		recheckLiveEmbeds(this);
		if (doors) for (const f of this.figures) if (f.hasLinks) f.refresh();
		// плашки пути у привязанных строк: узлы появились, переехали или переименовались
		const isig = this.index.isReady ? this.index.idSignature() : "";
		if (isig !== this.idSig) {
			this.idSig = isig;
			refreshPills(this);
			// двойники во вклейках: подлинник переименовали
			if (!doors) for (const f of this.figures) if (f.hasIds) f.refresh();
		}
		for (const leaf of this.app.workspace.getLeavesOfType(MAPS_VIEW)) {
			if (leaf.view instanceof MapsView) leaf.view.refresh(doors);
		}
	}

	// ── дашборд «Карты» ──

	/** перерисовать дашборды (обложку заменили тем же файлом — указатель этого не видит) */
	refreshBoards() {
		for (const leaf of this.app.workspace.getLeavesOfType(MAPS_VIEW)) {
			if (leaf.view instanceof MapsView) leaf.view.refresh(true);
		}
	}

	dashboardPath(): string {
		const raw = (this.settings.dashboard || DEFAULT_SETTINGS.dashboard).trim().replace(/\.md$/i, "");
		return normalizePath(raw).replace(/^\/+/, "") + ".md";
	}

	isDashboardPath(path: string): boolean {
		return path === this.dashboardPath();
	}

	/** карты для дашборда — из указателя */
	boardItems(): BoardItem[] {
		const out: BoardItem[] = [];
		for (const m of this.index.all()) {
			const f = this.app.vault.getAbstractFileByPath(m.path);
			if (!(f instanceof TFile) || this.isDashboardPath(m.path)) continue;
			const entrances = m.index === 0 ? [...new Set(this.index.entrances(m.path).map((e) => e.map.title))] : [];
			out.push({
				key: `${m.path}#${m.index}`,
				title: m.title,
				note: f.basename,
				standalone: m.standalone,
				entrances,
				doors: this.index.doorCount(m),
				count: m.count,
				mtime: f.stat.mtime,
				src: m.src,
				heading: m.heading,
				texts: m.texts,
				cover: this.coverSrc(m.props.cover, m.path),
				pinned: m.props.pinned,
				collections: m.props.collections,
				kind: m.kind,
			});
		}
		return out;
	}

	/** адрес картинки обложки для <img>; нет такой картинки — null (миниатюра картой) */
	private coverSrc(link: string | null, sourcePath: string): string | null {
		if (!link) return null;
		const f = this.attacher.resolve(link, sourcePath);
		return f ? this.app.vault.getResourcePath(f) : null;
	}

	/** вкладки, где открыт дашборд (и ещё не загруженные — Obsidian загружает их, когда их видно) */
	private dashboardLeaves(): WorkspaceLeaf[] {
		const path = this.dashboardPath();
		return this.app.workspace.getLeavesOfType(MAPS_VIEW).filter((l) => l.getViewState().state?.file === path);
	}

	/** вкладка не загружена или дашборд на ней пустой — загрузить и построить */
	private async wakeDashboard(leaf: WorkspaceLeaf) {
		await (leaf as unknown as { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.();
		if (leaf.view instanceof MapsView) leaf.view.refresh();
	}

	/** открыть дашборд; нет заметки — создать (с базой Obsidian для жизни без плагина) */
	async openDashboard() {
		const path = this.dashboardPath();
		const open = this.dashboardLeaves()[0];
		if (open) {
			this.app.workspace.setActiveLeaf(open, { focus: true });
			await this.wakeDashboard(open);
			return;
		}
		let file = this.app.vault.getAbstractFileByPath(path);
		try {
			if (!(file instanceof TFile)) {
				const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
				await this.ensureFolder(dir);
				file = await this.app.vault.create(path, baseBlock(this.folderPath()));
			}
		} catch (err) {
			console.error("Mappa: дашборд", err);
			new Notice(`Mappa: не удалось создать заметку «${path}». Проверь её в настройках.`);
			return;
		}
		if (!(file instanceof TFile)) return;
		const leaf = this.app.workspace.getLeaf(false);
		this.noteMode.delete(leaf);
		await leaf.openFile(file);
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		await this.wakeDashboard(leaf);
	}

	/** «Проверить дашборд»: что на вкладке — чтобы понять, почему она пустая */
	private checkDashboard() {
		const leaves = this.dashboardLeaves();
		this.styles.check();
		const lines = [`Mappa ${this.manifest.version} · стили: ${this.styles.state}`, `дашборд «${this.dashboardPath()}»`];
		lines.push(`указатель: ${this.index.isReady ? `готов, карт ${this.index.all().length}` : "ещё читает заметки"}`);
		if (!leaves.length) lines.push("вкладок с дашбордом нет");
		for (const leaf of leaves) {
			const v = leaf.view;
			if (v instanceof MapsView) lines.push(v.diagnose());
			else {
				lines.push(`вкладка не загружена (${v?.getViewType() ?? "?"}) — загружаю`);
				void this.wakeDashboard(leaf);
			}
		}
		new Notice(lines.join("\n"), 20000);
	}

	/** «Открыть как заметку»: дашборд в этой вкладке — обычной заметкой */
	openDashboardAsNote(leaf: WorkspaceLeaf) {
		const path = this.dashboardPath();
		this.noteMode.set(leaf, path);
		void leaf.setViewState({ type: "markdown", state: { file: path, mode: "source" } });
	}

	// ── новая карта с левой панели ──

	folderPath(): string {
		const raw = (this.settings.folder || "").trim();
		if (!raw || raw === "/") return "";
		return normalizePath(raw).replace(/^\/+|\/+$/g, "");
	}

	// ── картинка карты ──

	/** PNG карты — во вложения (папка из настроек Obsidian «Файлы и ссылки»), поверх прошлой картинки
	 *  той же карты; open — сразу открыть во вкладке. Возвращает путь */
	async saveMapImage(png: Uint8Array, title: string, sourcePath: string, open = true): Promise<string> {
		return this.saveExport({ data: png, ext: "png", title, open }, sourcePath);
	}

	/** «Выгрузить» (1.0): файл карты — в папку вложений, рядом с картинками: «Название (карта).pdf».
	 *  Тот же файл есть — обновляется; open — открыть во вкладке */
	async saveExport(out: ExportFile, sourcePath: string): Promise<string> {
		// схема или древо — по указателю: сама заметка, а для вклейки — схема с таким названием
		const all = this.index.all();
		const own = all.find((m) => m.path === sourcePath && m.title === out.title);
		const kind = own ? own.kind : (all.find((m) => m.title === out.title)?.kind ?? "map");
		const word = kindName(kind);
		const name = `${sanitizeFileName(out.title) || word} (${word.toLowerCase()}).${out.ext}`;
		let dir = ATTACHMENTS_FALLBACK;
		try {
			const p = await this.app.fileManager.getAvailablePathForAttachment(name, sourcePath);
			dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
		} catch {
			/* папка по умолчанию */
		}
		await this.ensureFolder(dir);
		const path = normalizePath(dir ? `${dir}/${name}` : name);
		const existing = this.app.vault.getAbstractFileByPath(path);
		let file: TFile;
		if (out.ext === "md") {
			// Markdown — заметкой: текстом, чтобы Obsidian сразу видел ссылки и заголовки
			const text = new TextDecoder().decode(out.data);
			if (existing instanceof TFile) {
				await this.app.vault.modify(existing, text);
				file = existing;
			} else file = await this.app.vault.create(path, text);
		} else {
			const data = out.data.buffer.slice(out.data.byteOffset, out.data.byteOffset + out.data.byteLength) as ArrayBuffer;
			if (existing instanceof TFile) {
				await this.app.vault.modifyBinary(existing, data);
				file = existing;
			} else file = await this.app.vault.createBinary(path, data);
		}
		if (out.open) {
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.openFile(file, { active: true });
		}
		return path;
	}

	async ensureFolder(folder: string) {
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

	/** создать заметку-карту и сразу открыть правку: окно открывается в том же касании, чтобы iOS показал клавиатуру.
	 *  openNote — после «Готово» открыть заметку-карту во вкладке (с дашборда — нет: там видно новую миниатюру) */
	newMap(o: { openNote?: boolean } = {}) {
		try {
			this.newMapInner(o.openNote ?? true);
		} catch (err) {
			this.reportError("новая карта не открылась", err);
		}
	}

	private newMapInner(openNote: boolean) {
		const folder = this.folderPath();
		const doc = parseList([`- ${NEW_MAP_TITLE}`], { defaultUseTab: this.useTabs() });
		const target = new MapTarget(this.app, null, 0);
		const fileReady = (async (): Promise<TFile | null> => {
			try {
				await this.ensureFolder(folder);
				const path = freePath(this, folder, NEW_MAP_TITLE);
				const file = await this.app.vault.create(path, `${MARKER_TEXT}\n- ${NEW_MAP_TITLE}\n`);
				target.file = file;
				await this.index.update(file);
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
					await this.app.fileManager.trashFile(file);
					return;
				}
				const name = sanitizeFileName(result.rootLabel());
				// такая карта уже есть: открыть её, а новую не оставлять
				const twin = name ? this.mapByName(plainText(result.rootLabel()), file.path) : null;
				if (twin && (await askTwin(this.app, twin.basename, "Открыть")) === "use") {
					await this.app.fileManager.trashFile(file);
					await this.openMapTab(twin);
					return;
				}
				if (name && name !== file.basename && !/^Новая карта( \d+)?$/.test(name)) {
					const dir = file.parent && file.parent.path !== "/" ? file.parent.path : "";
					const path = freePath(this, dir, name, file);
					if (path !== file.path) await this.app.fileManager.renameFile(file, path);
				}
				// после «Готово» — сама карта во вкладке
				if (openNote) {
					const active = this.app.workspace.getMostRecentLeaf();
					const leaf = active && active.view.getViewType() === "empty" ? active : this.app.workspace.getLeaf("tab");
					this.noteMode.delete(leaf);
					await leaf.openFile(file);
					this.app.workspace.setActiveLeaf(leaf, { focus: true });
				}
			},
		}).open();
	}

	// ── импорт карт из XMind, OPML, FreeMind ──

	/** «Импорт карты»: выбор файла из «Файлов» — в том же касании, иначе iOS не откроет выбор */
	pickImportFile() {
		const d = document;
		// окно выбора закрыли без файла, а событие «cancel» старый WebView не прислал — убрать прежнее поле
		d.querySelectorAll("input.mappa-import-picker").forEach((x) => x.remove());
		const input = d.createElement("input");
		input.type = "file";
		input.className = "mappa-import-picker";
		// без accept: iOS не знает .xmind и .mm и сделал бы такие файлы серыми
		input.setAttribute("aria-hidden", "true");
		input.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
		d.body.appendChild(input);
		const done = () => window.setTimeout(() => input.remove(), 0);
		input.addEventListener(
			"change",
			() => {
				const file = input.files?.[0];
				done();
				if (file) void this.importFile(file);
			},
			{ once: true },
		);
		input.addEventListener("cancel", done, { once: true });
		input.click();
	}

	/** файл карты → новые заметки-карты в папке карт и отчёт, что не перенеслось */
	async importFile(file: File) {
		let result;
		try {
			const data = new Uint8Array(await file.arrayBuffer());
			result = importMap(file.name, data, { parseXml: (t) => new DOMParser().parseFromString(t, "application/xml"), useTab: this.useTabs() });
		} catch (err) {
			if (!(err instanceof ImportError)) console.error("Mappa: импорт", err);
			const why = err instanceof ImportError ? err.message : "файл не прочитался";
			new Notice(`Mappa: «${file.name}» — ${why}.\nИмпорт понимает XMind (.xmind), OPML (.opml) и FreeMind (.mm).`, 15000);
			return;
		}
		const folder = this.folderPath();
		const files: TFile[] = [];
		try {
			await this.ensureFolder(folder);
			for (const m of result.maps) {
				const content = `${MARKER_TEXT}\n${serializeDoc(m.doc).join("\n")}\n`;
				const f = await this.app.vault.create(freePath(this, folder, m.title), content);
				files.push(f);
				await this.index.update(f);
			}
		} catch (err) {
			this.reportError(`импорт: не удалось создать заметку в «${folder || "/"}»`, err);
			if (!files.length) return;
		}
		new ImportReport(this, file.name, result, files).open();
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
		const index = block.index;
		this.openEditorForFile(file, index, text, {
			editRoot: true,
			selectRootText: !selected,
			// центр назвали как уже существующую карту — вставить её вместо новой (0.6.4)
			afterClose: async ({ changed, doc }) => {
				if (!changed) return;
				const twin = this.mapByName(plainText(doc.rootLabel()), file.path);
				if (!twin || (await askTwin(this.app, twin.basename, "Вставить")) !== "use") return;
				const lt = this.app.metadataCache.fileToLinktext(twin, file.path, true);
				await this.app.vault.process(file, (t) => {
					const lines = splitLines(t);
					const b = findMapBlocks(lines)[index];
					if (!b) return t;
					lines.splice(b.markerLine, b.endLine - b.markerLine + 1, `![[${lt}]]`);
					return lines.join("\n");
				});
				await this.index.update(file);
			},
		});
	}

	/** заметка-карта с таким именем (или центром отдельного древа), кроме заметки except */
	mapByName(name: string, except: string): TFile | null {
		const want = name.trim().toLowerCase().replace(/ё/g, "е");
		if (!want) return null;
		const norm = (s: string) => s.trim().toLowerCase().replace(/ё/g, "е");
		let best: TFile | null = null;
		for (const m of this.index.all()) {
			if (m.path === except || m.index !== 0 || this.isDashboardPath(m.path)) continue;
			const f = this.app.vault.getAbstractFileByPath(m.path);
			if (!(f instanceof TFile)) continue;
			if (norm(f.basename) === want) return f;
			if (!best && m.standalone && norm(m.title) === want) best = f;
		}
		return best;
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
	openEditorForFile(file: TFile, index: number, text: string, o: { editRoot?: boolean; selectRootText?: boolean; afterClose?: MapModalOptions["afterClose"] } = {}) {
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
			if (b) view.editor.setCursor({ line: b.listStart, ch: view.editor.getLine(b.listStart).length });
		}
	}
}

class FolderSuggest extends AbstractInputSuggest<TFolder> {
	/** своё — в одном поле: имена не должны совпасть со служебными у Obsidian */
	private readonly mappa: { input: HTMLInputElement; onPick: (path: string) => void };
	constructor(app: App, input: HTMLInputElement, onPick: (path: string) => void) {
		super(app, input);
		this.mappa = { input, onPick };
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
		this.mappa.input.value = folder.path;
		this.mappa.onPick(folder.path);
		this.close();
	}
}

class MappaSettingTab extends PluginSettingTab {
	/** своё — в одном поле: имена не должны совпасть со служебными у Obsidian */
	private readonly mappa: { plugin: MappaPlugin };
	constructor(app: App, plugin: MappaPlugin) {
		super(app, plugin);
		this.mappa = { plugin };
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl)
			.setName("Папка для новых карт")
			.setDesc("Сюда кладутся новые карты с левой панели и деревья, выращенные из веток. Нет папки — создам её сама. Пусто — корень хранилища.")
			.addText((t) => {
				t.setPlaceholder(DEFAULT_SETTINGS.folder)
					.setValue(this.mappa.plugin.settings.folder)
					.onChange(async (v) => {
						this.mappa.plugin.settings.folder = v.trim();
						await this.mappa.plugin.saveSettings();
					});
				new FolderSuggest(this.app, t.inputEl, async (path) => {
					this.mappa.plugin.settings.folder = path;
					await this.mappa.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("Заметка с картами")
			.setDesc("Эта заметка открывается дашбордом «Карты» (значок на левой панели). Нет заметки — создам. Без плагина в ней видна база Obsidian с заметками из папки карт.")
			.addText((t) =>
				t
					.setPlaceholder(DEFAULT_SETTINGS.dashboard)
					.setValue(this.mappa.plugin.settings.dashboard)
					.onChange(async (v) => {
						this.mappa.plugin.settings.dashboard = v.trim();
						await this.mappa.plugin.saveSettings();
					}),
			);

		const help = containerEl.createDiv({ cls: "setting-item-description mappa-help" });
		help.createEl("p", {
			text: "Карта — обычный вложенный список под строкой %% карта %%. Без плагина он так и остаётся списком, ссылки в нём — настоящие.",
		});
		help.createEl("p", {
			text: "Касание карты в заметке — правка во весь экран. Там: касание мысли — выбрать, второе касание — править, Return — следующая мысль рядом, тянуть пальцем — перенести ветку со всем, что на ней.",
		});
		help.createEl("p", {
			text: "«В древо» выносит ветку в отдельную заметку-карту, а карточка становится дверью — ссылкой [[…]] на неё. Касание значка колоды на двери открывает то древо, путь над картой ведёт назад.",
		});
		help.createEl("p", {
			text: "«Оформить» внизу правки: стиль, цвет, форма, текст, значок, линия, пояснение, область. Всё пишется в заметку короткими пометками %%@…%% в конце строки мысли, свои стили — блоком %%стили под %% карта %%. В режиме чтения пометок не видно, без плагина остаётся список.",
		});
		help.createEl("p", {
			text: "«Импорт карты» — кнопка на дашборде «Карты» и команда: карта из XMind, OPML или FreeMind ложится новой заметкой в папку карт, а окно после импорта говорит, что не перенеслось.",
		});
	}
}
