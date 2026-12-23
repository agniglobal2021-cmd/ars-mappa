// Правка карты во весь экран — пальцем и с клавиатуры, как в приложениях карт мыслей.
// Касание — выбрать карточку, второе касание — править, Return — следующая мысль рядом.
// «+» у выбранной карточки — новая мысль от неё. Карточку тянут пальцем: ветка едет следом;
// отпустил на другой карточке — стала её веткой, в колонке — встала по порядку, в пустом месте — осталась там.
// Один палец по пустому месту двигает карту, два — масштаб. Двойное касание пустого места — новая карточка там.
// Этот модуль не знает про Obsidian: всё внешнее приходит через EditorHost.

import { bindTap, el } from "./dom";
import { carryIds, threadLink } from "./binding";
import { plural } from "./board";
import { CardInput } from "./cardInput";
import { AxisOpts, BOX_H, BOX_W, Dir, Kids, Lane, clampBox, effectiveStyles } from "./deco";
import { EXPORTS, ExportFile, ExportKind, exportsFor, mapMarkdown, mapOpml, mapXmind, pngToPdf } from "./exportDoc";
import { mapImage } from "./exportImage";
import { ExportSheet } from "./exportMenu";
import { ShowControls, View, flyView, frameView, mapShowOrder } from "./show";
import { FormatPanel } from "./formatPanel";
import { GestureHelp, MAP_GESTURES, NEWS_14, helpButton } from "./gestures";
import { GraftResult, graftAt } from "./graft";
import { plainText } from "./inline";
import { BACK, colIndent, gapRow, gapV, gapX, gapY } from "./layout";
import { MapDoc, MapNode, editText, sameExtra, splitNote } from "./model";
import { PeekView, Pt } from "./peek";
import { AroundRow, AwayGroup, Place, SameThought, awayGroup, isTwin, placesSignature, shownPlaces, thoughtKey, whereOf, worthMatching } from "./places";
import { DoorInfo, EmbedInfo, MapCanvas, Rect, doorIcon, soleEmbed } from "./render";
import { BarItem, Box, SelBar } from "./selbar";
import { SourceInfo, SourceLink, soleSource, sourceHint, sourceOpenLabel } from "./source";
import { THREAD_MODES, THREAD_MODE_LABEL, ThreadData, ThreadLayer, ThreadMode } from "./threads";

export interface EditorHost {
	/** карта изменилась — записать в заметку */
	onChange(doc: MapDoc): void;
	/** «Готово» */
	onDone(): void;
	/** «Текстом»: закрыть и показать список в заметке */
	onShowText?(): void;
	/** касание ссылки в выбранной карточке */
	onOpenLink(href: string, internal: boolean): void;
	linkExists?(target: string): boolean;
	/** ведёт ли ссылка [[…]] в отдельное древо */
	doorOf?(target: string): DoorInfo | null;
	/** войти в древо за дверью */
	onOpenDoor?(target: string, node: MapNode): void;
	/** «Вырастить в отдельное древо»: заметка из ветки; link — чем станет текст карточки, token — для отмены */
	onGrow?(node: MapNode, doc: MapDoc): Promise<{ link: string; token: string } | null>;
	/** отменили «Вырастить» — убрать созданную заметку, если её не трогали */
	onUndoGrow?(token: string): void;
	/** касание звена пути над картой */
	onTrail?(index: number): void;
	/** «Картинкой»: сохранить PNG; вернуть, где он лежит (или null — не сохранили) */
	onSaveImage?(png: Uint8Array, title: string): Promise<string | null>;
	/** «Выгрузить» (1.0): сохранить PDF, Markdown, OPML или XMind; вернуть, где он лежит */
	onSaveFile?(file: ExportFile): Promise<string | null>;
	// ── привязка (0.6.0) ──
	/** новый id узла — свободный во всём хранилище */
	newBlockId?(): string;
	/** вставка ![[…]] на карте: заметка (окно) или картинка; null — такой нет */
	embedOf?(target: string): EmbedInfo | null;
	/** начало заметки в окне на карте */
	fillWindow?(body: HTMLElement, target: string): void;
	/** касание выбранного окна или картинки — открыть заметку (картинку) */
	onOpenEmbed?(target: string): void;
	/** касание выбранного окна — править заметку прямо в окне на карте (0.7.2); null — не вышло, тогда открыть отдельно */
	editEmbed?(body: HTMLElement, target: string): Promise<LiveWindow | null>;
	/** умеет ли окно правку прямо в нём (иначе касание открывает заметку отдельно, без мигания клавиатуры) */
	canEditEmbed?(body: HTMLElement): boolean;
	/** касание пункта чек-листа в окне — отметить или снять (line — номер строки в заметке) */
	toggleTask?(target: string, line: number): void;
	/** «Прикрепить → Заметку…»: выбрать заметку хранилища; текст ссылки для ![[…]] или null */
	pickNote?(): Promise<string | null>;
	/** «Прикрепить → Новую заметку…»: создать заметку с этим именем; текст ссылки или null */
	createNote?(name: string): Promise<string | null>;
	/** доска (0.10): «Добавить → Древо или схему…» — текст ссылки для ![[…]] или null */
	pickMap?(): Promise<string | null>;
	/** доска (0.10): «Добавить → Новое древо…» — новая заметка-карта с этим центром */
	createMap?(name: string): Promise<string | null>;
	/** «Прикрепить → Картинку…»: из «Фото» или «Файлов» в папку вложений; текст ссылки или null.
	 *  Выбор файла открывается только в том же касании — вызывать сразу */
	pickImage?(): Promise<string | null>;
	/** рукописный лист (0.11): новый пустой лист в папке вложений; текст ссылки для ![[…]] */
	createSheet?(): Promise<string | null>;
	/** рукописный лист во весь экран: касание выбранного окна с листом (0.11) */
	onOpenSheet?(target: string): void;
	/** «Скопировать ссылку»: ссылка [[Карта#^id|…]] в буфер; вернуть её */
	onCopyLink?(node: MapNode, doc: MapDoc): Promise<string | null>;
	// ── один холст (0.6.1) ──
	/** древо за дверью — для силуэта рядом с выбранной дверью */
	doorDoc?(target: string): MapDoc | null;
	/** есть ли древо выше (откуда пришли или куда это древо входит) */
	canUp?(): boolean;
	/** «Выше»: на древо выше */
	onUp?(): void;
	/** «Карты» (⌂): на дашборд со всеми картами */
	onHome?(): void;
	/** «Частью древа…»: всё древо — ветвью мысли другого древа; вернуть, к чему прикрепили */
	onAttach?(): Promise<string | null>;
	/** связь мысли с узлом другого древа (ссылка [[Карта#^id]] в её тексте): подпись и переход */
	linkOf?(node: MapNode): { label: string; go: () => void } | null;
	// ── двойники и нити (0.6.4) ──
	/** двойник [[Карта#^id|…]]: нынешний текст подлинника; null — не нашёлся */
	echoOf?(target: string, id: string): string | null;
	/** источник (0.12): что за ссылкой мысли — книга, место в книге, сайт */
	sourceOf?(link: SourceLink): SourceInfo | null;
	/** открыть источник: книгу (с места чтения или на месте) или страницу */
	onOpenSource?(link: SourceLink, info: SourceInfo): void;
	/** источник: карточка книги, конспект картой (0.12) */
	onSourceAction?(action: "card" | "outline", link: SourceLink, info: SourceInfo): void;
	/** «Прикрепить → Источник…»: книга, выделение, закладка или сайт; текст мысли-источника */
	pickSource?(): Promise<string | null>;
	/** нити этой карты: внутри древа и в другие деревья (и из них сюда) */
	threadsOf?(doc: MapDoc): ThreadData;
	threadMode?(): ThreadMode;
	setThreadMode?(mode: ThreadMode): void;
	/** «Связать…»: выбрать мысль любой карты; текст ссылки на неё отсюда, id и подпись */
	pickNodeLink?(node: MapNode, doc: MapDoc): Promise<{ linktext: string; id: string; label: string } | null>;
	// ── одна мысль — много мест (1.4) ──
	/** мысли этой карты, что стоят в нескольких местах (подлинник и двойники, здесь и в других картах), — все их места */
	placesOf?(doc: MapDoc): Map<MapNode, Place[]>;
	/** лист «Где ещё»: нити мысли туда и сюда, заметки со ссылкой на неё */
	aroundOf?(node: MapNode, doc: MapDoc): Promise<AroundRow[]>;
	/** «Такая мысль уже есть»: мысль с тем же текстом в другом месте (не двойник и не эта) */
	sameThought?(text: string, node: MapNode, doc: MapDoc): SameThought | null;
	// ── «Влить» (0.6.2): древо за дверью становится частью этой карты ──
	/** почему древо за дверью влить нельзя (одной фразой); null — можно */
	mergeCheck?(target: string, node: MapNode, doc: MapDoc): string | null;
	/** свежее древо за дверью — из хранилища, чтобы влить именно его; error — отказ; token — для отмены */
	onMergePrepare?(target: string, node: MapNode, doc: MapDoc): Promise<{ doc: MapDoc; token: string } | { error: string }>;
	/** карта с влитым древом записана: перенаправить ссылки, убрать вложенную заметку; false — не всё вышло */
	onMerged?(token: string, result: GraftResult, doorBid: string | null, doorPath: number[]): Promise<boolean>;
	/** отменили «Влить» — вернуть заметку и ссылки */
	onUndoMerge?(token: string): void;
	/** записать карту прямо сейчас и дождаться записи; false — не записалась */
	saveNow?(): Promise<boolean>;
	// ── схема (0.7.0) ──
	/** что было видно в прошлый раз: линза, спрятанные типы, поле вблизи, прикреплённое */
	schemaView?(): SchemaViewPrefs | null;
	saveSchemaView?(v: SchemaViewPrefs): void;
	/** где стояла карта в прошлый раз (0.8): открыть на том же месте */
	camera?(): Camera | null;
	saveCamera?(c: Camera): void;
	/** жесты (0.8): true — показать самой, один раз после обновления (и запомнить, что показали) */
	/** жесты: показать самим один раз (topic «board» — на первой доске, 0.10) */
	helpOnce?(topic?: "board"): boolean;
}

/** что схема помнит о виде (в настройках плагина, не в заметке: правка заметки ради вида — лишний конфликт синхронизации) */
/** где стояла карта: точка карты посередине экрана, масштаб и выбранная мысль (0.8) */
export interface Camera {
	s: number;
	x: number;
	y: number;
	sel?: number[] | null;
	/** где на экране стояла выбранная (карту перечитали — 0.9): она там же, даже если карта вокруг выросла */
	pin?: { x: number; y: number } | null;
}

export interface SchemaViewPrefs {
	lens: string | null;
	lens2: string | null;
	hidden: string[];
	field: string | null;
	/** поле для подписи издали; нет записи — как у схемы по умолчанию, null — первая буква */
	far?: string | null;
	attachments: boolean;
}

/** что сессия, вкладка и окно правки знают о правке на экране — у карты (MapEditor) и у схемы (SchemaEditor, 0.7.0) */
export interface MapEditorLike {
	readonly el: HTMLElement;
	/** сколько раз правили (с последнего раза, как сессия забрала) */
	changes: number;
	readonly map: MapDoc;
	start(): void;
	flush(): void;
	committedDoc(): MapDoc;
	selectedPath(): number[] | null;
	destroy(): void;
	onResize(): void;
	setTrail(items: TrailItem[]): void;
	setRoutes(items: { labels: string[]; loop: boolean }[], onTap: (i: number) => void): void;
	refreshDoors(): void;
	refreshThreads(): void;
	refreshWindows(files?: boolean): void;
	assignBlockId(path: number[], bid: string): string | null;
	appendChildText(path: number[], text: string): number[] | null;
	mergeAt(path: number[]): Promise<boolean>;
	saveImage(): Promise<void>;
	/** «Выгрузить» (1.0): лист форматов и сама выгрузка */
	openExport(): void;
	/** «Показ» (1.0): по шагам во весь экран */
	startShow(): void;
	exportAs(kind: ExportKind): Promise<void>;
	fit(first: boolean): void;
	/** правку сейчас не перебьёшь: не печатают, не тянут, лист закрыт (0.9) */
	isIdle?(): boolean;
	/** вид сейчас — чтобы перечитанная карта открылась так же (0.9) */
	viewCamera?(): Camera | null;
}

/** звено пути над картой: прошлое древо или мысль в нём */
export interface TrailItem {
	label: string;
	/** звено — древо (а не мысль внутри него) */
	tree?: boolean;
}

export interface EditorOptions {
	/** новая карта: сразу печатать центр */
	editRoot?: boolean;
	/** выделить текст центра при открытии, чтобы печать заменила его */
	selectRootText?: boolean;
	/** какую мысль выбрать при открытии (путь индексов от центра) */
	selectPath?: number[] | null;
	/** карта открыта во вкладке, а не окном поверх: без «Готово» */
	inTab?: boolean;
	/** как появиться: «in» — влетели в дверь, «out» — вылетели из древа за выбранной дверью */
	arrive?: "in" | "out";
	/** вид как был (ту же карту перечитали после правки снаружи — 0.9) */
	camera?: Camera;
}

/** заметка, которую правят прямо в окне на карте (0.7.2): закончить правку */
export interface LiveWindow {
	stop(): void | Promise<void>;
}

interface HistoryEntry {
	doc: MapDoc;
	/** этим шагом ветку вырастили в заметку — при отмене её убирают */
	grown?: string;
	/** этим шагом древо влили в карту — при отмене заметку возвращают; ids — id, что при этом уходят обратно во вложенное древо */
	merged?: { token: string; ids: Set<string> };
}

type Gesture =
	| { kind: "none" }
	| { kind: "pending"; id: number; x0: number; y0: number; tx0: number; ty0: number; node: MapNode | null; target: Element | null }
	| { kind: "pan"; id: number; x0: number; y0: number; tx0: number; ty0: number }
	| { kind: "pinch"; d0: number; s0: number; mx0: number; my0: number; tx0: number; ty0: number }
	| {
			kind: "drag";
			id: number;
			node: MapNode;
			grabX: number;
			grabY: number;
			startX: number;
			startY: number;
			/** «рукой» и свободный блок: края и середины других карточек — к ним карточка притягивается (null — не притягивается) */
			lines: { xs: number[]; ys: number[] } | null;
			/** насколько притянуло сейчас */
			snap: { x: number; y: number };
			/** выбранные рамкой, кроме тех, что едут со своим родителем: едут вместе (1.2) */
			group: MapNode[] | null;
		}
	/** рамка (1.2): долгое касание пустого места и вести — выбрать несколько карточек; x0, y0 — на холсте */
	| { kind: "frame"; id: number; x0: number; y0: number };

type Drop =
	/** станет веткой target; dir — к какой стороне её поднесли (null — как ветки target растут сами) */
	| { kind: "child"; target: MapNode; side: 1 | -1; dir: Dir | null }
	/** в свой столбик или ряд — по порядку */
	| { kind: "column"; parent: MapNode; side: 1 | -1; x: number; y: number }
	/** ветки родителя стоят «рукой»: карточка встаёт ровно туда, где её отпустили */
	| { kind: "spot"; parent: MapNode; x: number; y: number }
	/** выбранные рамкой едут вместе: каждая — на тот же сдвиг (1.2) */
	| { kind: "group"; dx: number; dy: number }
	/** свободный блок — на новое место */
	| { kind: "loose"; x: number; y: number }
	| { kind: "none" };

const MOVE_SLOP = 8;
/** долгое касание карточки, мс */
const LONG_PRESS = 550;

const DIR_HINT: Record<Dir, string> = { right: "вправо", left: "влево", down: "вниз", up: "вверх", column: "столбиком" };
const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;
const HISTORY_LIMIT = 100;

/** помощники кнопок — в dom.ts; отсюда их по-прежнему берут схема и другие */
export { bindTap, el };

type SheetMode = "menu" | "merge" | "note" | "link" | "places";

export class MapEditor implements MapEditorLike {
	readonly el: HTMLElement;
	private readonly viewport: HTMLElement;
	private readonly canvas: MapCanvas;
	private readonly peek: PeekView;
	/** печать прямо в карточке (см. cardInput.ts) */
	private readonly input: CardInput;
	private readonly titleEl: HTMLElement;
	private readonly trailEl: HTMLElement;
	private readonly entrancesEl: HTMLElement;
	/** нити (0.6.4) */
	private threads: ThreadLayer | null = null;
	private threadsBtn: HTMLButtonElement | null = null;
	private threadsDirty = true;
	private threadsRaf: number | null = null;
	private readonly hintEl: HTMLElement;
	private readonly dropLine: HTMLElement;
	/** рамка выбора (1.2) и выбранные ею карточки */
	private readonly frameEl: HTMLElement;
	private multi = new Set<MapNode>();
	/** направляющие «рукой»: вертикаль и горизонталь, к которым притянуло карточку */
	private readonly guideX: HTMLElement;
	private readonly guideY: HTMLElement;
	private readonly handles: HTMLElement;
	/** уголок выбранной карточки: тянуть — размер, двойное касание — размер сам */
	private readonly resizeEl: HTMLElement;
	private resizing: {
		node: MapNode;
		pid: number;
		x0: number;
		y0: number;
		w0: number;
		h0: number;
		/** что тянется: ширина (мысль, картинка) или ширина и высота (окно) */
		mode: "w" | "wh";
		snap: MapDoc;
		moved: boolean;
		last: { x: number; y: number } | null;
		frame: number | null;
	} | null = null;
	private resizeTapAt = 0;
	private readonly buttons: Record<string, HTMLButtonElement> = {};
	/** ряд «Стиль» (оформление) — внизу, над ним ничего */
	private readonly format: FormatPanel;
	/** панель у выбранного (0.8): «+ Ветка», «+ Рядом», «Стиль», «⋯» — рядом с карточкой, а не внизу экрана */
	private readonly selbar: SelBar;
	private readonly help: GestureHelp;
	private readonly helpBtn: HTMLButtonElement;
	/** низ правки: там встаёт ряд «Стиль» */
	private readonly dock: HTMLElement;
	private doc: MapDoc;
	private selected: MapNode | null = null;
	private editing: MapNode | null = null;
	private editIsNew = false;
	private editSnapshot: MapDoc | null = null;
	private history: HistoryEntry[] = [];
	/** отменённое — для «Вернуть» (⇧⌘Z, 1.0); новая правка его сбрасывает */
	private future: MapDoc[] = [];
	private growing = false;
	private merging = false;
	private tx = 0;
	private ty = 0;
	private scale = 1;
	private gesture: Gesture = { kind: "none" };
	private pointers = new Map<number, { x: number; y: number; type: string }>();
	private lastTap = { t: 0, x: 0, y: 0 };
	private dropTargetEl: HTMLElement | null = null;
	private autoPan: { dx: number; dy: number } | null = null;
	private autoPanRaf: number | null = null;
	private committing = false;
	private destroyed = false;
	private cleanups: (() => void)[] = [];
	/** сколько раз карта менялась — модалке, чтобы понять, трогали ли новую карту */
	changes = 0;

	constructor(
		parent: HTMLElement,
		doc: MapDoc,
		private readonly host: EditorHost,
		private readonly opts: EditorOptions = {},
	) {
		this.doc = doc;
		const d = parent.ownerDocument;
		this.el = el(d, "div", "mappa-editor");

		const top = el(d, "div", "mappa-bar mappa-top");
		if (!opts.inTab) this.buttons.done = this.button(top, "Готово", "mappa-btn mod-cta", () => this.done());
		// путь над картой: из какого древа и через какие мысли пришли сюда
		const heading = el(d, "div", "mappa-heading");
		this.trailEl = el(d, "div", "mappa-trail");
		this.titleEl = el(d, "div", "mappa-title");
		heading.append(this.trailEl, this.titleEl);
		top.appendChild(heading);
		// вверху — значок и название: на iPad видно и то и другое, на iPhone — только пиксельный значок
		if (host.onHome) this.buttons.home = this.topButton(top, "Карты", "home", () => this.host.onHome?.(), "Все карты");
		this.buttons.align = this.topButton(top, "Выровнять", "align", () => this.alignAndFit(), "Выровнять и показать всю карту");
		if (host.onUp) this.buttons.up = this.topButton(top, "Выше", "up", () => this.goUp(), "На древо выше");
		this.buttons.undo = this.topButton(top, "Отменить", "undo", () => this.undo(), "Отменить");
		// «Показ» (1.0): по шагам во весь экран; на iPhone — в меню вкладки (вверху тесно)
		this.buttons.show = this.topButton(top, "Показ", "show", () => this.startShow(), "Показ: карта по шагам во весь экран");
		this.buttons.show.classList.add("mappa-show-open");
		// «Выгрузить» (1.0): картинка, PDF, Markdown, OPML, XMind; где сохраняют только картинку — «Картинкой», как было
		if (host.onSaveFile) this.buttons.image = this.topButton(top, "Выгрузить", "export", () => this.openExport(), "Выгрузить: картинка, PDF, Markdown, OPML, XMind");
		else if (host.onSaveImage) this.buttons.image = this.topButton(top, "Картинкой", "image", () => void this.saveImage(), "Сохранить картинкой (PNG)");
		if (host.onShowText) this.buttons.text = this.topButton(top, "Списком", "text", () => this.showText(), "Показать списком в заметке");
		this.el.appendChild(top);

		this.viewport = el(d, "div", "mappa-viewport");
		this.viewport.tabIndex = -1;
		// фон: шум листа, как в заметках темы
		const ground = el(d, "div", "mappa-ground");
		ground.appendChild(el(d, "div", "mappa-grain"));
		this.viewport.appendChild(ground);
		this.el.appendChild(this.viewport);
		this.canvas = new MapCanvas(this.viewport, {
			interactive: true,
			linkExists: host.linkExists,
			doorOf: host.doorOf ? (t) => host.doorOf!(t) : undefined,
			onShown: () => this.catchUp(),
			onResized: () => {
				this.spots.clear();
				this.applyTransform();
			},
			embedOf: host.embedOf ? (t) => host.embedOf!(t) : undefined,
			fillWindow: host.fillWindow ? (b, t) => host.fillWindow!(b, t) : undefined,
			echoOf: host.echoOf ? (t, id) => host.echoOf!(t, id) : undefined,
			sourceOf: host.sourceOf ? (l) => host.sourceOf!(l) : undefined,
			beforeBuild: host.placesOf ? () => this.computePlaces() : undefined,
			awayOf: host.placesOf ? (n) => this.awayOf(n) : undefined,
			placesOf: host.placesOf ? (n) => this.placeMap?.get(n)?.length ?? 0 : undefined,
			onBuilt: () => {
				this.threadsDirty = true;
				this.queueThreads();
			},
			onLaidOut: () => this.queueThreads(),
		});
		// нити между мыслями (0.6.4): дуги и плашки поверх карты, «Связи» — тихо / ярко / спрятать
		if (host.threadsOf) {
			this.threads = new ThreadLayer(this.viewport, {
				rectOf: (id) => {
					const r = this.canvas.rectOf(id);
					if (!r || !this.canvas.elementOf(id)?.isConnected) return null;
					return { x: r.x * this.scale + this.tx, y: r.y * this.scale + this.ty, w: r.w * this.scale, h: r.h * this.scale };
				},
				element: (id) => this.canvas.elementOf(id),
				selected: () => this.selected?.id ?? null,
				cards: () => {
					const out: { x: number; y: number; w: number; h: number }[] = [];
					for (const n of this.canvas.visibleNodes()) {
						const r = this.canvas.rectOf(n.id);
						if (r) out.push({ x: r.x * this.scale + this.tx, y: r.y * this.scale + this.ty, w: r.w * this.scale, h: r.h * this.scale });
					}
					return out;
				},
			});
			this.threads.setMode(host.threadMode?.() ?? "quiet");
			const tb = el(d, "button", "mappa-btn mappa-threads-btn");
			tb.type = "button";
			bindTap(tb, () => this.cycleThreadMode());
			this.viewport.appendChild(tb);
			this.threadsBtn = tb;
		}
		// приоткрытая дверь (0.6.2): первые ветки вложенного древа рядом с выбранной дверью
		this.peek = new PeekView({
			canvas: this.canvas,
			selected: () => this.selected,
			allowed: () => this.peekAllowed(),
			targetOf: (n) => this.doorTarget(n),
			doorDoc: (t) => this.host.doorDoc?.(t) ?? null,
			reduceMotion: () => this.reduceMotion(),
			holdWhile: (n, fn, by) => this.holdWhile(n, fn, by),
			rest: () => this.peekRest(),
			revealShift: (door, box) => this.revealShift(door, box),
		});

		this.input = new CardInput({
			onInput: () => this.syncEditText(),
			onEnter: () => this.onEnter(),
			onFinish: () => {
				const node = this.editing;
				this.commitEdit();
				if (node && this.doc.find(node.id) === node) this.select(node);
			},
			onKey: (e) => this.onInputKey(e),
			onBlur: () => {
				// клавиатуру спрятали или коснулись мимо — правка заканчивается
				window.setTimeout(() => {
					if (this.destroyed) return;
					if (this.editing && !this.input.focused) this.commitEdit();
				}, 0);
			},
		});

		this.dropLine = el(d, "div", "mappa-drop-line");
		this.dropLine.style.display = "none";
		this.canvas.stage.appendChild(this.dropLine);
		this.frameEl = el(d, "div", "mappa-lasso");
		this.frameEl.style.display = "none";
		this.canvas.stage.appendChild(this.frameEl);
		this.guideX = el(d, "div", "mappa-guide");
		this.guideY = el(d, "div", "mappa-guide");
		for (const gEl of [this.guideX, this.guideY]) {
			gEl.style.display = "none";
			this.canvas.stage.appendChild(gEl);
		}

		this.handles = el(d, "div", "mappa-handles");
		this.viewport.appendChild(this.handles);
		// уголок только рисуется: касания в его зоне ловит карта (см. inResizeZone) — так он не отнимает касание у карточки
		this.resizeEl = el(d, "div", "mappa-resize");
		this.resizeEl.setAttribute("aria-hidden", "true");
		this.viewport.appendChild(this.resizeEl);

		this.hintEl = el(d, "div", "mappa-hint");
		this.viewport.appendChild(this.hintEl);

		// другие пути наверх: «+N» (0.6.4; раньше — строка «Входит в»)
		this.entrancesEl = el(d, "div", "mappa-entrances");
		this.entrancesEl.style.display = "none";
		this.viewport.appendChild(this.entrancesEl);

		// кнопки действий — на панели у выбранного (0.8); внизу — только ряд «Стиль», когда он открыт
		this.selbar = new SelBar(this.viewport);
		// «?» в углу — жесты поверх карты (0.8)
		this.help = new GestureHelp(this.el, MAP_GESTURES, () => !this.destroyed && this.viewport.focus({ preventScroll: true }));
		this.helpBtn = helpButton(this.viewport, () => this.showHelp());
		this.dock = el(d, "div", "mappa-dock");
		this.el.appendChild(this.dock);
		this.format = new FormatPanel(this.el, this.dock, {
			selected: () => this.selected,
			doc: () => this.doc,
			lookOf: (n) => this.canvas.lookOf(n),
			styles: () => effectiveStyles(this.doc.styles),
			change: (fn, target) => this.applyFormat(fn, target),
			dirOf: (n) => this.canvas.dirOf(n.id),
			setDir: (n, dir) => this.setDirection(n, dir),
			kidsOf: (n) => this.canvas.arrOf(n.id),
			bothOk: (n) => n.isRoot || n.free || (this.canvas.dirOf(n.id) !== "column" && !this.canvas.isCellRow(n.id)),
			setKids: (n, k) => this.setKids(n, k),
			axisOf: (n) => {
				const arr = this.canvas.arrOf(n.id);
				if (arr !== "timeline" && arr !== "fishbone") return null;
				const ax = this.canvas.axisOf(n.id);
				return { kind: arr, dir: ax?.vert ? "down" : ax?.s === -1 ? "left" : "right", side: n.deco.axis?.side ?? null, step: n.deco.axis?.step ?? null };
			},
			setAxis: (n, patch) => this.setAxis(n, patch),
			laneOf: (n) => {
				const l = this.canvas.laneOf(n.id);
				if (!l || !n.parent) return null;
				return { lane: l < 0 ? "first" : "second", vert: !!this.canvas.axisOf(n.parent.id)?.vert };
			},
			setLane: (n, lane) => this.setLane(n, lane),
			forkOf: (n) => this.canvas.forkOf(n.id),
			detach: (n) => this.detach(n),
			attach: (n) => this.attach(n),
			addNote: () => this.addNote(),
		});

		parent.appendChild(this.el);
		this.bindViewport();
	}

	/** первый показ: вызывать, когда редактор уже на экране */
	start() {
		this.canvas.setDoc(this.doc);
		this.markNarrow();
		this.fit(true);
		// перечитали ту же карту (правка снаружи) — вид как был; открыли просто так (не на найденной мысли,
		// не через дверь, не новую) — на том же месте, где ушли (0.8)
		// вылет из двери (0.6.1) показывает себя сам — вид «как оставили» ему не нужен
		const cam =
			(this.opts.arrive !== "out" ? this.opts.camera : null) ??
			(!this.opts.selectPath && !this.opts.arrive && !this.opts.editRoot ? (this.host.camera?.() ?? null) : null);
		const want = this.opts.selectPath ? this.doc.byPath(this.opts.selectPath) : cam?.sel ? this.doc.byPath(cam.sel) : null;
		this.select(want ?? this.doc.root);
		if (cam) this.applyCamera(cam);
		else if (want && !want.isRoot) this.centerOn(want);
		// карточки ещё перемерят (вкладку показали, шрифты догрузились), вкладка ещё может поменять размер
		// (появилась шапка вкладок) — место ставится заново, пока карту не тронули
		this.cameraHold = cam;
		this.cameraAt = performance.now();
		const Observer = cam ? this.viewport.ownerDocument.defaultView?.ResizeObserver : undefined;
		if (Observer) {
			const ro = new Observer(() => this.holdCamera());
			ro.observe(this.viewport);
			const off = () => ro.disconnect();
			this.cleanups.push(off);
			window.setTimeout(off, 3000);
		}
		this.cameraReady = true;
		this.updateChrome();
		if (this.opts.editRoot && !this.doc.virtual) this.startEdit(this.doc.root, { selectAll: !!this.opts.selectRootText });
		else this.viewport.focus({ preventScroll: true });
		if (this.opts.arrive === "in" && !this.reduceMotion()) this.el.classList.add("is-arriving");
		if (this.opts.arrive === "out") this.arriveOut();
		this.canvas.afterFonts(() => {
			if (this.destroyed) return;
			this.relayoutKeeping(this.selected ?? this.doc.root);
			this.holdCamera();
		});
		// в первый раз после обновления — жесты и что нового; новую карту не перебиваем: там сразу печатают
		if (!this.opts.editRoot && this.host.helpOnce?.()) this.help.show(NEWS_14);
	}

	/** «?»: жесты поверх карты (печать и лист — закрыть, чтобы окно было одно) */
	showHelp() {
		if (this.editing) this.stopEditing();
		if (this.sheetEl) this.closeSheet();
		this.help.show();
	}

	get map(): MapDoc {
		return this.doc;
	}

	// ── где стоит карта (0.8): открыть на том же месте ──

	private cameraReady = false;
	private cameraTimer = 0;
	/** место, на котором открыли карту: держится, пока карточки перемеряют, — до первого касания */
	private cameraHold: Camera | null = null;

	private holdCamera() {
		if (!this.cameraHold || this.destroyed) return;
		// перемерили позже, чем через пару секунд, — человек уже смотрит на карту: не дёргать
		if (performance.now() - this.cameraAt > 2500) {
			this.cameraHold = null;
			return;
		}
		this.applyCamera(this.cameraHold);
	}
	private cameraAt = 0;

	/** поставить карту, как стояла; на экране ни одной карточки (карту с тех пор поменяли) — вся карта */
	private applyCamera(cam: Camera) {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (!vw || !vh || !isFinite(cam.s) || !isFinite(cam.x) || !isFinite(cam.y)) return;
		const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, cam.s));
		const was = { tx: this.tx, ty: this.ty, scale: this.scale };
		this.scale = s;
		this.tx = vw / 2 - cam.x * s;
		this.ty = vh / 2 - cam.y * s;
		// выбранная — на том же месте экрана, где была
		const c = cam.pin && this.selected ? this.canvas.centerOf(this.selected.id) : null;
		if (cam.pin && c) {
			this.tx = cam.pin.x - c.x * s;
			this.ty = cam.pin.y - c.y * s;
		}
		const seen = this.canvas.visibleNodes().some((n) => {
			const r = this.screenRect(n);
			return !!r && r.x + r.w > 0 && r.x < vw && r.y + r.h > 0 && r.y < vh;
		});
		if (!seen) {
			this.tx = was.tx;
			this.ty = was.ty;
			this.scale = was.scale;
		}
		this.applyTransform();
	}

	/** где карта сейчас */
	private cameraNow(): Camera | null {
		const vw = this.viewport.clientWidth || this.lastVp.w;
		const vh = this.viewport.clientHeight || this.lastVp.h;
		if (!vw || !vh || !this.scale) return null;
		this.lastVp = { w: vw, h: vh };
		const r = (v: number) => Math.round(v * 10) / 10;
		return { s: Math.round(this.scale * 1000) / 1000, x: r((vw / 2 - this.tx) / this.scale), y: r((vh / 2 - this.ty) / this.scale), sel: this.selectedPath() };
	}

	/** вид сейчас и где на экране выбранная — перечитанная карта откроется так же (0.9) */
	viewCamera(): Camera | null {
		const cam = this.cameraNow();
		if (!cam) return null;
		const c = this.selected ? this.canvas.centerOf(this.selected.id) : null;
		return { ...cam, pin: c ? { x: c.x * this.scale + this.tx, y: c.y * this.scale + this.ty } : null };
	}

	/** правку сейчас не перебьёшь: не печатают (и в окне заметки), не тянут, лист закрыт, не летим (0.9) */
	isIdle(): boolean {
		// идёт показ — приехавшее с другого устройства подождёт его конца
		return !this.editing && !this.live && this.gesture.kind === "none" && !this.sheetEl && !this.flying && !this.resizing && !this.merging && !this.help.isOpen && !this.showing;
	}

	/** запомнить, где карта, — не чаще раза в ~0,7 с (сам вид здесь не читаем: на большой карте это лишний пересчёт) */
	private queueCamera() {
		// вид во время показа — не тот, где оставили карту
		if (!this.cameraReady || !this.host.saveCamera || this.destroyed || this.showing) return;
		window.clearTimeout(this.cameraTimer);
		this.cameraTimer = window.setTimeout(() => this.saveCamera(), 700);
	}

	private saveCamera() {
		window.clearTimeout(this.cameraTimer);
		this.cameraTimer = 0;
		if (!this.cameraReady || !this.host.saveCamera || this.flying) return;
		const c = this.cameraNow();
		if (c) this.host.saveCamera(c);
	}

	/** путь выбранной мысли от центра; null — ничего не выбрано */
	selectedPath(): number[] | null {
		return this.selected ? this.doc.pathOf(this.selected) : null;
	}

	get isEditing(): boolean {
		return this.editing !== null;
	}

	/** карта без недописанной новой мысли — то, что можно записывать в заметку */
	committedDoc(): MapDoc {
		if (this.editing && this.editIsNew && this.editSnapshot) return this.editSnapshot;
		return this.doc;
	}

	destroy() {
		// закрыли посреди показа — сначала вернуть вид, как был: его и запомнить
		this.showing?.controls.close();
		this.stopLive();
		// уходим — запомнить, где стояла карта (если её уже двигали)
		if (this.cameraTimer) this.saveCamera();
		this.destroyed = true;
		this.help.close(true);
		this.exportSheet?.close(true);
		window.clearTimeout(this.pressTimer);
		if (this.threadsRaf !== null) cancelAnimationFrame(this.threadsRaf);
		this.threads?.destroy();
		this.input.detach();
		if (this.autoPanRaf !== null) cancelAnimationFrame(this.autoPanRaf);
		for (const c of this.cleanups) c();
		this.peek.drop();
		this.dropGhost();
		this.canvas.destroy();
		this.el.remove();
	}

	/** карта менялась, пока была скрыта (вкладка в фоне): собрать заново, как только она на экране,
	 *  не сдвигая выбранную карточку */
	private catching = false;
	private catchUp() {
		if (this.catching || this.destroyed || !this.canvas.needsCatchUp() || !this.canvas.isShown()) return;
		// пока правят текст или тянут карточку, карточки не трогаем: догоним, как только это кончится
		if (this.editing || this.gesture.kind !== "none") return;
		this.catching = true;
		try {
			this.rebuildKeeping(this.selected ?? this.doc.root);
			this.holdCamera();
			this.updateChrome();
		} finally {
			this.catching = false;
		}
	}

	/** закончить правку текста (перед закрытием) */
	flush() {
		if (this.editing) this.commitEdit();
	}

	/** размер области изменился (клавиатура, поворот) */
	onResize() {
		this.catchUp();
		this.markNarrow();
		this.applyTransform();
		if (this.editing) this.ensureVisible(this.editing, true);
		// идёт показ — тот же шаг в новом размере
		if (this.showing) this.showStep(this.showing.controls.index, 0);
	}

	// ── кнопки ──

	private button(bar: HTMLElement, label: string, cls: string, action: () => void, title?: string): HTMLButtonElement {
		const b = el(bar.ownerDocument, "button", cls, label);
		b.type = "button";
		if (title) {
			b.setAttribute("aria-label", title);
			b.title = title;
		}
		bindTap(b, action);
		bar.appendChild(b);
		return b;
	}

	/** кнопка вверху: пиксельный значок (маской — его не перекрасят и не спрячут правила Obsidian) и название */
	private topButton(bar: HTMLElement, label: string, iconName: string, action: () => void, title: string): HTMLButtonElement {
		const b = this.button(bar, "", "mappa-btn mappa-top-btn", action, title);
		const d = bar.ownerDocument;
		b.append(el(d, "span", `mappa-pix mappa-pix-${iconName}`), el(d, "span", "mappa-top-label", label));
		return b;
	}

	/** узкое окно (iPad в Split View): вверху только значки, без названий */
	private markNarrow() {
		const w = this.el.clientWidth;
		if (w) this.el.classList.toggle("is-narrow", w < 640);
		// размер вида — на случай, если при закрытии вкладки его уже не прочесть
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (vw && vh) this.lastVp = { w: vw, h: vh };
	}

	// ── лист узла: прикрепить, ссылка на узел (0.6.0, задачи убраны в 0.6.4) ──

	private sheetEl: HTMLElement | null = null;
	private sheetFor: { node: MapNode; mode: SheetMode } | null = null;

	/** к узлу можно привязывать: центр в файле или мысль, но не придуманный центр и не пояснение */
	private canBind(node: MapNode | null): boolean {
		const h = this.host;
		if (!node || !(h.onCopyLink || h.pickNote || h.createNote || h.pickImage || h.pickNodeLink)) return false;
		if (node.isRoot && this.doc.virtual) return false;
		// глава конспекта (0.12) — заголовок заметки: id ей не поставить, прикреплённое — в её пункты
		if (this.isChapter(node)) return false;
		return !node.isNote && !!plainText(node.text);
	}

	/** глава конспекта картой (0.12): заголовок `## …` в заметке — без пометок, id, стилей, в своё древо не растёт */
	private isChapter(node: MapNode | null): boolean {
		return !!node && this.doc.outline && node.depth === 1;
	}

	/** у узла есть id — поставить, если ещё нет (в заметку ляжет со следующей записью) */
	private ensureBid(node: MapNode): string | null {
		if (node.bid) return node.bid;
		if (!this.host.newBlockId) return null;
		node.bid = this.host.newBlockId();
		this.changed();
		return node.bid;
	}

	/** новая мысль под узлом по пути (дверь из «Частью древа…», пока карта открыта) */
	appendChildText(path: number[], text: string): number[] | null {
		const node = this.doc.byPath(path);
		if (!node || node.isNote) return null;
		const snapshot = this.doc.clone();
		const n = this.doc.addChild(node);
		n.text = text;
		this.pushHistory(snapshot);
		this.rebuildKeeping(node);
		this.changed();
		return this.doc.pathOf(n);
	}

	/** id узлу по пути (привязали из заметки, пока карта открыта); вернуть id */
	assignBlockId(path: number[], bid: string): string | null {
		const node = this.doc.byPath(path);
		if (!node || (node.isRoot && this.doc.virtual)) return null;
		if (node.bid) return node.bid;
		node.bid = bid;
		this.changed();
		return bid;
	}

	// ── «Прикрепить»: заметка, новая заметка, картинка — веткой под узлом, окном на карте (0.6.3) ──

	private noteDraft = "";

	private renderAttachRow(box: HTMLElement, node: MapNode) {
		const h = this.host;
		if (!h.pickNote && !h.createNote && !h.pickImage && !h.createSheet && !h.pickSource) return;
		const d = box.ownerDocument;
		box.appendChild(el(d, "div", "mappa-sheet-label", "Прикрепить"));
		const row = el(d, "div", "mappa-sheet-attach");
		const add = (text: string, title: string, fn: () => void) => {
			const b = el(d, "button", "mappa-btn mappa-sheet-item", text);
			b.type = "button";
			b.title = title;
			bindTap(b, fn);
			row.appendChild(b);
		};
		if (h.pickNote) add("Заметку…", "Заметка из хранилища — окном на карте, веткой под этим узлом", () => void this.attachFrom(node, h.pickNote!()));
		if (h.createNote)
			add("Новую заметку…", "Новая заметка сразу прикреплена к этому узлу и открыта для правки прямо в окне", () => {
				this.noteDraft = plainText(node.text);
				this.openSheet("note", node);
			});
		// выбор файла открывается только в том же касании
		if (h.pickImage) add("Картинку…", "Картинка из «Фото» или «Файлов» — прямо на карте", () => void this.attachFrom(node, h.pickImage!()));
		// рукописный лист (0.11): новый лист окном под узлом — и сразу во весь экран, рисовать
		if (h.createSheet && h.onOpenSheet) add("Рукописный лист", "Новый лист для Apple Pencil — окном под этим узлом, сразу во весь экран", () => void this.attachFrom(node, h.createSheet!(), false, true));
		// источник (0.12): книга, цитата или закладка Читальни, сайт — веткой-источником под узлом
		if (h.pickSource) add("Источник…", "Книга, выделение или закладка из Читальни, или сайт — веткой под этим узлом", () => void this.attachSource(node));
		box.appendChild(row);
	}

	/** источник под узлом (0.12): выбрать книгу, место в ней или сайт */
	private async attachSource(node: MapNode) {
		let text: string | null = null;
		try {
			text = (await this.host.pickSource?.()) ?? null;
		} catch (err) {
			console.error("Mappa: источник", err);
			this.flash("Не вышло прикрепить");
			return;
		}
		if (!text || this.destroyed || !this.doc.find(node.id)) {
			this.dropKeyProxy();
			return;
		}
		const snapshot = this.doc.clone();
		const n = this.doc.addChild(node);
		n.text = text;
		this.pushHistory(snapshot);
		this.closeSheet();
		this.rebuildKeeping(node);
		this.changed();
		this.select(n);
		this.ensureVisible(n);
		this.flash("Источник прикреплён");
	}

	/** источник (0.12): книга с места чтения, книга на этом месте или страница сайта */
	private openSource(node: MapNode): boolean {
		const info = this.canvas.sourceOf(node.id);
		const link = info ? soleSource(node.text) : null;
		if (!info || !link || !this.host.onOpenSource || this.flying) return false;
		this.flush();
		this.host.onOpenSource(link, info);
		return true;
	}

	private renderNotePane(box: HTMLElement, node: MapNode) {
		const d = box.ownerDocument;
		const row = el(d, "div", "mappa-sheet-row");
		const input = el(d, "input", "mappa-sheet-input");
		input.type = "text";
		input.placeholder = "Имя заметки";
		input.value = this.noteDraft;
		input.setAttribute("aria-label", "Имя новой заметки");
		const go = () => {
			const name = input.value.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
			if (!name) return input.focus();
			// новая заметка сразу открывается для правки в окне: клавиатура уже открыта — держим её
			this.raiseKeyboard();
			void this.attachFrom(node, this.host.createNote!(name), true);
		};
		input.addEventListener("input", () => (this.noteDraft = input.value));
		input.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				go();
			}
			if (e.key === "Escape") this.closeSheet();
		});
		const ok = el(d, "button", "mappa-btn mod-cta mappa-sheet-add", "Создать");
		ok.type = "button";
		bindTap(ok, go);
		row.append(input, ok);
		box.appendChild(row);
		box.appendChild(el(d, "div", "mappa-sheet-note", "Заметка появится рядом с картой и встанет окном под этим узлом."));
		window.setTimeout(() => {
			if (!this.destroyed && input.isConnected) {
				input.focus();
				input.select();
			}
		}, 30);
	}

	/** прикрепить: выбранное (или созданное) — новой веткой ![[…]] под узлом */
	private async attachFrom(node: MapNode, pick: Promise<string | null>, live = false, sheet = false) {
		let link: string | null = null;
		try {
			link = await pick;
		} catch (err) {
			console.error("Mappa: прикрепить", err);
			this.flash("Не вышло прикрепить");
			return;
		}
		if (!link || this.destroyed || !this.doc.find(node.id)) {
			this.dropKeyProxy();
			return;
		}
		const snapshot = this.doc.clone();
		const n = this.doc.addChild(node);
		n.text = `![[${link}]]`;
		this.pushHistory(snapshot);
		this.closeSheet();
		this.rebuildKeeping(node);
		this.changed();
		this.select(n);
		this.ensureVisible(n);
		const name = link.split("|")[0].split("/").pop()!.replace(/\.md$/i, "");
		// новый рукописный лист (0.11) — сразу во весь экран
		if (sheet && this.host.onOpenSheet) {
			this.flush();
			this.host.onOpenSheet(link);
			return;
		}
		// новая заметка — сразу курсор в окне (0.7.2)
		if (live && this.host.editEmbed) {
			// новая заметка появляется в хранилище не сразу: окно ждёт её (до ~1,5 с), потом курсор в нём
			let tries = 0;
			const go = () => {
				if (this.destroyed || !this.doc.find(n.id) || this.selected !== n) return this.dropKeyProxy();
				const card = this.canvas.elementOf(n.id);
				if ((!card || card.classList.contains("is-missing") || !this.canLive(n)) && tries++ < 15) {
					window.setTimeout(go, 100);
					return;
				}
				if (!this.startLive(n, link!, false)) {
					this.dropKeyProxy();
					this.flash(`Прикреплено: «${name}»`);
				}
			};
			window.requestAnimationFrame(go);
			return;
		}
		this.flash(`Прикреплено: «${name}»`);
	}

	// ── правка заметки прямо в окне на карте (0.7.2) ──

	private live: { node: MapNode; card: HTMLElement; body: HTMLElement; h: LiveWindow | null; off: (() => void)[] } | null = null;
	/** невидимое поле: фокус в нём в том же касании держит клавиатуру, пока редактор заметки готовится */
	private keyProxy: HTMLInputElement | null = null;

	/** можно ли править заметку этого окна прямо на карте */
	private canLive(node: MapNode): boolean {
		if (!this.host.editEmbed) return false;
		const body = this.canvas.elementOf(node.id)?.querySelector<HTMLElement>(":scope > .mappa-win-body");
		return !!body && (!this.host.canEditEmbed || this.host.canEditEmbed(body));
	}

	private inLive(t: EventTarget | null): boolean {
		return !!this.live && t instanceof Node && this.live.body.contains(t);
	}

	private raiseKeyboard() {
		if (this.keyProxy?.isConnected) return this.keyProxy.focus({ preventScroll: true });
		const i = el(this.viewport.ownerDocument, "input", "mappa-key-proxy");
		i.type = "text";
		i.setAttribute("aria-hidden", "true");
		i.tabIndex = -1;
		this.el.appendChild(i);
		this.keyProxy = i;
		i.focus({ preventScroll: true });
	}

	private dropKeyProxy() {
		this.keyProxy?.remove();
		this.keyProxy = null;
	}

	/** править заметку окна прямо в нём; false — некому (тогда открыть отдельно).
	 *  openOnFail — не вышло (Obsidian устроен иначе): открыть заметку отдельно */
	/** окно с рукописным листом (0.11): лист во весь экран; false — это не лист */
	private openSheetOf(node: MapNode, target: string): boolean {
		if (!this.host.onOpenSheet || !this.canvas.elementOf(node.id)?.classList.contains("is-sheet")) return false;
		this.flush();
		this.host.onOpenSheet(target);
		return true;
	}

	private startLive(node: MapNode, target: string, openOnFail = true): boolean {
		if (!this.host.editEmbed) return false;
		if (this.live?.node === node) return true;
		this.stopLive();
		if (this.editing) this.stopEditing();
		const card = this.canvas.elementOf(node.id);
		const body = card?.querySelector<HTMLElement>(":scope > .mappa-win-body");
		if (!card || !body || card.classList.contains("is-missing")) return false;
		if (this.host.canEditEmbed && !this.host.canEditEmbed(body)) return false;
		// клавиатура поднимается только в том же касании — поле-заглушка держит её, пока готовится редактор
		this.raiseKeyboard();
		const live: NonNullable<typeof this.live> = { node, card, body, h: null, off: [] };
		this.live = live;
		card.classList.add("is-live");
		this.select(node);
		void this.host
			.editEmbed(body, target)
			.catch((err) => {
				console.warn("Mappa: правка в окне", err);
				return null;
			})
			.then((h) => {
				if (this.live !== live || this.destroyed) {
					void h?.stop();
					return;
				}
				if (!h) {
					// не вышло (Obsidian устроен иначе) — заметка открывается отдельно, как раньше
					this.live = null;
					card.classList.remove("is-live");
					this.dropKeyProxy();
					this.updateChrome();
					if (openOnFail) this.host.onOpenEmbed?.(target);
					else this.flash(`Прикреплено: «${target.split("/").pop()!.replace(/\.md$/i, "")}»`);
					return;
				}
				live.h = h;
				const cm = body.querySelector<HTMLElement>(".cm-content, [contenteditable='true']");
				cm?.focus({ preventScroll: true });
				this.dropKeyProxy();
				this.watchCaret(live);
				this.updateChrome();
			});
		this.updateChrome();
		return true;
	}

	/** закончить правку в окне: редактор записывает заметку, в окне снова её начало */
	private stopLive() {
		const l = this.live;
		if (!l) return;
		this.live = null;
		for (const off of l.off) off();
		l.card.classList.remove("is-live");
		const a = l.body.ownerDocument.activeElement as HTMLElement | null;
		if (a && l.body.contains(a)) a.blur();
		this.dropKeyProxy();
		if (l.h) void Promise.resolve(l.h.stop()).catch((err) => console.warn("Mappa: правка в окне", err));
		if (this.destroyed) return;
		this.updateChrome();
		if (this.doorsPending) {
			this.doorsPending = false;
			window.setTimeout(() => this.refreshDoors(), 0);
		}
	}

	/** пока правили в окне, заметки создавали или переименовывали — карточки догонят после правки */
	private doorsPending = false;

	/** строка с курсором не уходит под клавиатуру и за край экрана: карта сдвигается */
	private watchCaret(live: NonNullable<typeof this.live>) {
		const d = this.viewport.ownerDocument;
		const w = d.defaultView;
		let raf = 0;
		const check = () => {
			raf = 0;
			if (this.live !== live || this.gesture.kind === "pinch") return;
			const sel = d.getSelection();
			const at = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
			if (!at || !live.body.contains(at.startContainer)) return;
			let r = at.getBoundingClientRect();
			if (!r.height) {
				const host = at.startContainer instanceof Element ? at.startContainer : at.startContainer.parentElement;
				if (!host) return;
				r = host.getBoundingClientRect();
			}
			const vr = this.viewport.getBoundingClientRect();
			const vv = w?.visualViewport;
			const top = Math.max(vr.top, vv ? vv.offsetTop : vr.top) + 24;
			const bottom = Math.min(vr.bottom, vv ? vv.offsetTop + vv.height : vr.bottom) - 24;
			let dy = 0;
			if (r.bottom > bottom) dy = bottom - r.bottom;
			else if (r.top < top) dy = top - r.top;
			if (Math.abs(dy) > 1) {
				this.ty += dy;
				this.applyTransform();
			}
		};
		const queue = () => {
			if (!raf) raf = w?.requestAnimationFrame(check) ?? 0;
		};
		d.addEventListener("selectionchange", queue);
		live.off.push(() => d.removeEventListener("selectionchange", queue));
		const vv = w?.visualViewport;
		if (vv) {
			vv.addEventListener("resize", queue);
			live.off.push(() => vv.removeEventListener("resize", queue));
		}
		// фокус в редакторе мог прокрутить сам вид карты — вернуть
		const v = this.viewport;
		const unscroll = () => {
			if (v.scrollTop || v.scrollLeft) {
				v.scrollTop = 0;
				v.scrollLeft = 0;
			}
		};
		v.addEventListener("scroll", unscroll);
		live.off.push(() => v.removeEventListener("scroll", unscroll));
		live.off.push(() => raf && w?.cancelAnimationFrame(raf));
		unscroll();
		queue();
	}

	/** «▾» в шапке окна — свернуть до шапки, «▸» — развернуть (пометка окно:свёрнуто) */
	private setWindowFolded(node: MapNode, folded: boolean) {
		if ((node.deco.win === "folded") === folded) return;
		if (this.live?.node === node) this.stopLive();
		this.commitEdit();
		const snapshot = this.doc.clone();
		if (folded) node.deco.win = "folded";
		else delete node.deco.win;
		this.pushHistory(snapshot);
		this.rebuildKeeping(node);
		this.select(node);
		this.changed();
	}

	/** лист узла: «Прикрепить», «Связать…», «Скопировать ссылку» */
	openSheet(mode: SheetMode, node: MapNode | null = this.selected) {
		if (!node || !this.doc.find(node.id)) return;
		// прикрепить, связать, влить — только у узлов, к которым можно привязывать; «⋯» есть у всех
		if (mode !== "menu" && mode !== "places" && !this.canBind(node)) return;
		if (this.editing) this.commitEdit();
		if (this.format?.visible) this.toggleFormat();
		this.sheetFor = { node, mode };
		this.renderSheet();
	}

	closeSheet() {
		const was = !!this.sheetFor;
		this.sheetFor = null;
		this.sheetEl?.remove();
		this.sheetEl = null;
		this.el.classList.remove("has-sheet");
		if (was && !this.destroyed) this.placeSelbar();
	}

	private renderSheet() {
		const st = this.sheetFor;
		if (!st || this.destroyed) return;
		if (!this.doc.find(st.node.id)) return this.closeSheet();
		const d = this.el.ownerDocument;
		if (!this.sheetEl) {
			this.sheetEl = el(d, "div", "mappa-sheet");
			this.sheetEl.setAttribute("role", "dialog");
			// касания листа не двигают карту
			this.sheetEl.addEventListener("pointerdown", (e) => e.stopPropagation());
			this.el.appendChild(this.sheetEl);
		}
		this.el.classList.add("has-sheet");
		this.selbar.hide();
		const box = this.sheetEl;
		while (box.firstChild) box.removeChild(box.firstChild);
		const node = st.node;
		const label = plainText(node.text) || "…";
		const head = el(d, "div", "mappa-sheet-head");
		if (st.mode !== "menu") {
			const back = el(d, "button", "mappa-btn mappa-sheet-back", "← Назад");
			back.type = "button";
			bindTap(back, () => this.openSheet("menu", node));
			head.appendChild(back);
		}
		const shown = this.canvas.elementOf(node.id)?.querySelector(":scope > .mappa-text")?.textContent?.trim() || label;
		const titles: Record<SheetMode, string> = { menu: label, merge: `Влить древо · ${label}`, note: `Новая заметка · ${label}`, link: `Связать · ${label}`, places: `Где ещё · ${shown}` };
		head.appendChild(el(d, "div", "mappa-sheet-title", titles[st.mode]));
		const close = el(d, "button", "mappa-btn mappa-sheet-close", "✕");
		close.type = "button";
		close.setAttribute("aria-label", "Закрыть");
		close.title = "Закрыть";
		bindTap(close, () => this.closeSheet());
		head.appendChild(close);
		box.appendChild(head);
		if (st.mode === "menu") return this.renderMenuPane(box, node);
		if (st.mode === "merge") return this.renderMergePane(box, node);
		if (st.mode === "note") return this.renderNotePane(box, node);
		if (st.mode === "link") return this.renderLinkPane(box, node);
		if (st.mode === "places") return this.renderPlacesPane(box, node);
	}

	/** «⋯» (и долгое касание): всё, что можно сделать с узлом, — крупными кнопками; «Удалить» — последней */
	private renderMenuPane(box: HTMLElement, node: MapNode) {
		const d = box.ownerDocument;
		const item = (label: string, title: string, fn: () => void, cls = "") => {
			const b = el(d, "button", `mappa-btn mappa-sheet-item ${cls}`.trim(), label);
			b.type = "button";
			b.title = title;
			b.setAttribute("aria-label", title);
			bindTap(b, fn);
			box.appendChild(b);
			return b;
		};
		const editable = !(node.isRoot && this.doc.virtual);
		const source = this.canvas.sourceOf(node.id);
		const link = source ? soleSource(node.text) : null;
		// источник (0.12): открыть, карточка книги, конспект картой
		if (source && link) {
			if (this.host.onOpenSource) item(sourceOpenLabel(source), "Открыть то, на что ссылается источник", () => {
				this.closeSheet();
				this.openSource(node);
			}, "mappa-sheet-source");
			if (source.kind !== "web" && source.card && this.host.onSourceAction) {
				item("Карточка книги", "Заметка Читальни об этой книге: данные, выделения, закладки", () => {
					this.closeSheet();
					this.flush();
					this.host.onSourceAction!("card", link, source);
				});
				item("Конспект картой", "Конспект этой книги картой: главы — ветки, пункты скелета — глубже", () => {
					this.closeSheet();
					this.flush();
					this.host.onSourceAction!("outline", link, source);
				}, "mappa-sheet-outline");
			}
		}
		if (editable)
			item(source ? "Изменить ссылку" : this.canvas.kindOf(node.id) ? "Изменить строку" : "Изменить текст", source ? "Править ссылку источника" : "Править текст карточки", () => {
				this.closeSheet();
				this.select(node);
				this.editSelected();
			}, "mappa-sheet-edit");
		const tree = this.treeInfo(node);
		if (tree) {
			const b = item(tree.label, tree.title, () => {
				this.closeSheet();
				this.select(node);
				this.treeAction();
			}, "mappa-sheet-tree");
			b.disabled = tree.disabled;
		}
		const bindable = this.canBind(node);
		if (bindable && this.canMerge(node)) {
			const why = this.mergeWhy(node);
			const merge = item("Влить древо сюда", "Ветки древа за этой дверью станут обычными ветками этой карты", () => this.openSheet("merge", node), "mappa-sheet-merge");
			merge.disabled = !!why;
			if (why) box.appendChild(el(d, "div", "mappa-sheet-note is-warn", why));
		}
		const places = this.placeMap?.get(node)?.length ?? 0;
		if (places > 1) item(`Где ещё · ${places}`, "Где ещё стоит эта мысль: подлинник и двойники, нити, заметки со ссылкой", () => this.openSheet("places", node), "mappa-sheet-places");
		if (bindable) {
			this.renderAttachRow(box, node);
			if (this.host.pickNodeLink) item("Связать…", "С мыслью любой карты — двойником или нитью", () => void this.pickLink(node), "mappa-sheet-link");
			if (this.host.onCopyLink) item("Скопировать ссылку", "Ссылка [[Карта#^id|…]] на этот узел — вставь её в любую заметку", () => void this.copyLink(node));
		}
		if (!node.isRoot)
			item("Удалить", "Удалить карточку со всем, что на ней", () => {
				this.closeSheet();
				this.select(node);
				this.removeSelected();
			}, "mod-warning mappa-sheet-remove");
		if (bindable) box.appendChild(el(d, "div", "mappa-sheet-note", "Прикреплённое встаёт веткой под узлом — окном или картинкой прямо на карте. Чек-листы — в прикреплённых заметках."));
	}

	// ── «Связать…»: двойник или нить (0.6.4) ──

	private linkDraft: { linktext: string; id: string; label: string } | null = null;

	private async pickLink(node: MapNode) {
		let got: { linktext: string; id: string; label: string } | null = null;
		try {
			got = (await this.host.pickNodeLink?.(node, this.doc)) ?? null;
		} catch (err) {
			console.error("Mappa: связать", err);
			this.flash("Связать не вышло");
			return;
		}
		if (!got || this.destroyed || !this.doc.find(node.id)) return;
		this.linkDraft = got;
		this.openSheet("link", node);
	}

	private renderLinkPane(box: HTMLElement, node: MapNode) {
		const d = box.ownerDocument;
		const got = this.linkDraft;
		if (!got) return this.openSheet("menu", node);
		box.appendChild(el(d, "div", "mappa-sheet-label", `С «${got.label}»`));
		const row = el(d, "div", "mappa-sheet-attach");
		const add = (text: string, title: string, fn: () => void) => {
			const b = el(d, "button", "mappa-btn mappa-sheet-item", text);
			b.type = "button";
			b.title = title;
			bindTap(b, fn);
			row.appendChild(b);
		};
		add("Двойником", "Та же мысль и здесь: новая карточка-двойник под этим узлом", () => this.linkAs(node, "echo"));
		add("Нитью", "Нить от этой мысли к той: дуга на карте, звёздочка на карточке", () => this.linkAs(node, "thread"));
		// эта карточка и есть та мысль (1.4): становится её двойником, свои ветки остаются
		if (!node.isRoot && !isTwin(node)) add("Это она же", "Эта карточка — та же мысль: станет её двойником, свои ветки останутся", () => this.linkAs(node, "same"));
		box.appendChild(row);
		box.appendChild(
			el(
				d,
				"div",
				"mappa-sheet-note",
				"Двойник — та же мысль в этом древе, в двойной рамке: под ним видны её ветки, касание ведёт к подлиннику. Нить — связь без новой карточки: дуга, а в другое древо — плашка у края. «Это она же» — эта карточка становится двойником той мысли.",
			),
		);
	}

	private linkAs(node: MapNode, kind: "echo" | "thread" | "same") {
		const got = this.linkDraft;
		if (!got || !this.doc.find(node.id)) return;
		this.linkDraft = null;
		const snapshot = this.doc.clone();
		let show: MapNode = node;
		if (kind === "echo" || kind === "same") {
			const n = kind === "echo" ? this.doc.addChild(node) : node;
			const label = got.label.replace(/[|[\]]/g, " ").replace(/\s+/g, " ").trim() || "…";
			n.text = `[[${got.linktext}#^${got.id}|${label}]]`;
			// своё оформление мысли — у подлинника; у двойника остаётся место и вид ветки
			show = n;
		} else {
			const link = threadLink(got.linktext, got.id);
			if (node.text.includes(link)) {
				this.closeSheet();
				this.flash("Эта нить уже есть");
				return;
			}
			node.text = node.text.trim() ? `${node.text.replace(/[ \t]+$/, "")} ${link}` : link;
		}
		this.pushHistory(snapshot);
		this.closeSheet();
		this.rebuildKeeping(node);
		this.changed();
		this.select(show);
		this.ensureVisible(show);
		this.flash(kind === "echo" ? `Двойник: «${got.label}»` : kind === "same" ? `Та же мысль, что «${got.label}»: теперь двойник` : `Нить к «${got.label}»`);
	}

	// ── одна мысль — много мест (1.4) ──

	/** места мыслей этой карты — на время одной сборки карточек */
	private placeMap: Map<MapNode, Place[]> | null = null;
	private placesSig = "";
	/** двойники, которые уже видели: новый двойник без своих веток встаёт свёрнутым, дальше — как оставили */
	private seenTwins = new Set<number>();

	private computePlaces() {
		let map: Map<MapNode, Place[]> | null = null;
		try {
			map = this.host.placesOf?.(this.doc) ?? null;
		} catch (err) {
			console.error("Mappa: где ещё стоят мысли", err);
		}
		this.placeMap = map;
		this.placesSig = placesSignature(map);
		if (!map) return;
		for (const [n, list] of map) {
			if (!isTwin(n) || this.seenTwins.has(n.id)) continue;
			this.seenTwins.add(n.id);
			// ветки подлинника — по касанию «+N»: карта не разрастается сама
			if (!n.deco.everywhere && !n.children.some((c) => !c.isNote) && shownPlaces(n, list).length) n.collapsed = true;
		}
	}

	/** ветки других мест мысли под этой карточкой */
	private awayOf(node: MapNode): AwayGroup[] | null {
		const list = this.placeMap?.get(node);
		if (!list) return null;
		const shown = shownPlaces(node, list);
		if (!shown.length) return null;
		const mine = effectiveStyles(this.doc.styles);
		return shown.map((p) => awayGroup(p, p.same ? mine : p.styles, (path) => this.goPlace(p, path)));
	}

	/** к месту мысли или узлу его ветки: в этой карте — выбрать, в другой — туда */
	private goPlace(p: Place, path: number[] | null) {
		if (this.flying) return;
		if (!p.same) {
			this.flush();
			p.go?.(path);
			return;
		}
		const n = this.doc.byPath(path ?? p.path);
		if (!n) return;
		// свёрнутое выше — развернуть, чтобы было видно
		let changed = false;
		for (let a = n.parent; a; a = a.parent) {
			if (a.collapsed) {
				a.collapsed = false;
				changed = true;
			}
		}
		if (changed) this.rebuildKeeping(n);
		this.awayPick = null;
		this.select(n);
		this.ensureVisible(n);
	}

	/** выбранная копия ветки другого места: ещё касание — туда */
	private awayPick: number | null = null;

	/** касание ветки другого места: первое — выбрать (видно, откуда она), второе — перейти туда */
	private tapAway(id: number) {
		const e = this.canvas.awayAt(id);
		if (!e) return;
		if (this.awayPick === id) {
			const path = e.group.pathOf(e.node);
			this.awayPick = null;
			this.markAway();
			return e.group.go(path);
		}
		if (this.editing) this.stopEditing();
		this.select(null);
		this.awayPick = id;
		this.markAway();
		this.flash(`Ветка из «${e.group.tag.replace(/^› /, "")}»: ещё касание — туда, править её можно там`, 4000);
	}

	/** отметить выбранную копию ветки другого места */
	private markAway() {
		this.canvas.stage.querySelectorAll(".mappa-node.is-away-picked").forEach((x) => x.classList.remove("is-away-picked"));
		if (this.awayPick !== null) this.canvas.elementOf(this.awayPick)?.classList.add("is-away-picked");
	}

	/** лист «Где ещё»: все места мысли, ветки отовсюду, нити и заметки со ссылкой */
	private renderPlacesPane(box: HTMLElement, node: MapNode) {
		const d = box.ownerDocument;
		const list = this.placeMap?.get(node) ?? [];
		const row = (label: string, sub: string, fn: (() => void) | null, cls = "") => {
			const b = el(d, "button", `mappa-btn mappa-sheet-item mappa-place-row ${cls}`.trim());
			b.type = "button";
			b.appendChild(el(d, "span", "mappa-place-label", label));
			if (sub) b.appendChild(el(d, "span", "mappa-place-sub", sub));
			if (fn) bindTap(b, fn);
			else b.disabled = true;
			box.appendChild(b);
			return b;
		};
		box.appendChild(el(d, "div", "mappa-sheet-label", list.length ? `Эта мысль стоит в ${list.length} местах` : "Эта мысль — только здесь"));
		for (const p of list) {
			const role = p.role === "original" ? "подлинник" : "двойник";
			const sub = p.here ? `${role} · здесь` : p.same ? `${role} · в этой карте` : role;
			row(whereOf(p), sub, p.here ? null : () => {
				this.closeSheet();
				this.goPlace(p, null);
			}, p.here ? "is-here" : p.role === "original" ? "is-original" : "");
		}
		// ветки других мест: у двойника ветки подлинника видны всегда (по «+N»), «отовсюду» — ещё и ветки других двойников
		const others = list.filter((p) => !p.here).length;
		if (others) {
			const on = !!node.deco.everywhere;
			const b = el(d, "button", `mappa-btn mappa-sheet-item mappa-places-everywhere${on ? " is-on" : ""}`, on ? "Ветки отовсюду: видны" : "Показать ветки отовсюду");
			b.type = "button";
			b.title = on ? "Убрать отсюда ветки других мест" : "Под этой карточкой — и ветки из всех других мест этой мысли, с ярлычком, откуда они";
			bindTap(b, () => this.setEverywhere(node, !on));
			box.appendChild(b);
		}
		const around = el(d, "div", "mappa-places-around");
		box.appendChild(around);
		box.appendChild(
			el(
				d,
				"div",
				"mappa-sheet-note",
				"Подлинник — где мысль живёт; двойники — она же в других местах, в двойной рамке. Ветки других мест видны пунктиром, касание ведёт туда — правятся они там.",
			),
		);
		if (!this.host.aroundOf) return;
		const ask = this.sheetFor;
		void this.host
			.aroundOf(node, this.doc)
			.then((rows) => {
				if (this.sheetFor !== ask || this.destroyed || !rows.length) return;
				around.appendChild(el(d, "div", "mappa-sheet-label", "Связи"));
				const kinds: Record<AroundRow["kind"], string> = { out: "нить туда", in: "нить сюда", both: "нить туда и сюда", note: "заметка со ссылкой" };
				for (const r of rows) {
					const b = el(d, "button", "mappa-btn mappa-sheet-item mappa-place-row");
					b.type = "button";
					b.appendChild(el(d, "span", "mappa-place-label", r.label));
					b.appendChild(el(d, "span", "mappa-place-sub", kinds[r.kind]));
					bindTap(b, () => {
						this.closeSheet();
						this.flush();
						r.go();
					});
					around.appendChild(b);
				}
			})
			.catch((err) => console.error("Mappa: связи мысли", err));
	}

	/** «Ветки отовсюду»: пометка `отовсюду` у мысли */
	private setEverywhere(node: MapNode, on: boolean) {
		if (!!node.deco.everywhere === on) return;
		const snapshot = this.doc.clone();
		if (on) {
			node.deco.everywhere = true;
			node.collapsed = false;
		} else delete node.deco.everywhere;
		this.pushHistory(snapshot);
		this.rebuildKeeping(node);
		this.changed();
		this.select(node);
		this.renderSheet();
	}

	// ── «Такая мысль уже есть» (1.4) ──

	/** предложение сделать только что написанную мысль двойником такой же в другом месте */
	private offer: { node: MapNode; same: SameThought; key: string } | null = null;
	/** от чего уже отказались: на ту же мысль второй раз не предлагать */
	private offerNo = new Set<string>();

	/** мысль дописали: если такая же есть в другом месте — предложить сделать двойником */
	private checkSame(node: MapNode) {
		if (!this.host.sameThought || node.isRoot || node.isNote || isTwin(node) || !worthMatching(node.text)) return;
		const key = thoughtKey(plainText(node.text));
		if (this.offerNo.has(key)) return;
		let same: SameThought | null = null;
		try {
			same = this.host.sameThought(node.text, node, this.doc);
		} catch (err) {
			console.error("Mappa: такая мысль уже есть", err);
		}
		if (!same) return;
		this.offer = { node, same, key };
		window.clearTimeout(this.offerTimer);
		// предложение не висит вечно: не нужно — само уйдёт
		this.offerTimer = window.setTimeout(() => {
			if (this.offer?.node !== node) return;
			this.offer = null;
			if (!this.destroyed) this.updateChrome();
		}, 12000);
		this.updateChrome();
	}

	private offerTimer = 0;

	private dropOffer(no = false) {
		if (!this.offer) return;
		if (no) this.offerNo.add(this.offer.key);
		this.offer = null;
		window.clearTimeout(this.offerTimer);
		this.updateChrome();
	}

	/** «Сделать двойником»: та же мысль уже есть — эта карточка становится её двойником, свои ветки остаются */
	private async acceptOffer() {
		const o = this.offer;
		if (!o) return;
		this.offer = null;
		window.clearTimeout(this.offerTimer);
		// та мысль — в этой же карте: id ей ставим здесь, в той же записи
		const bid = o.same.local && this.doc.find(o.same.local.id) ? this.ensureBid(o.same.local) : undefined;
		if (o.same.local && !bid) return;
		const got = await o.same.link(bid ?? undefined);
		if (this.destroyed || !got || !this.doc.find(o.node.id)) return;
		this.linkDraft = got;
		this.linkAs(o.node, "same");
	}

	private async copyLink(node: MapNode) {
		if (!this.host.onCopyLink || !this.ensureBid(node)) return;
		const link = await this.host.onCopyLink(node, this.doc);
		if (this.destroyed) return;
		this.closeSheet();
		this.flash(link ? `Скопировано: ${link}` : "Скопировать не вышло", 4000);
	}

	// ── «Влить» (0.6.2) ──

	/** у карточки — дверь, а хост умеет вливать */
	canMerge(node: MapNode | null = this.selected): boolean {
		return !!node && !node.isNote && !!this.host.onMergePrepare && !!this.host.onMerged && !!this.doorTarget(node);
	}

	/** почему влить нельзя (одной фразой); null — можно */
	mergeWhy(node: MapNode): string | null {
		const target = this.doorTarget(node);
		if (!target) return "Это не дверь";
		if (this.merging) return "Уже вливается…";
		return this.host.mergeCheck?.(target, node, this.doc) ?? null;
	}

	private renderMergePane(box: HTMLElement, node: MapNode) {
		const d = this.el.ownerDocument;
		const target = this.doorTarget(node);
		const why = this.mergeWhy(node);
		if (!target || why) {
			box.appendChild(el(d, "div", "mappa-sheet-note is-warn", why ?? "Это не дверь"));
			return;
		}
		const info = this.host.doorOf?.(target);
		const name = info?.title || plainText(node.text) || "…";
		const count = info ? ` (${info.count} ${plural(info.count, ["мысль", "мысли", "мыслей"])})` : "";
		box.appendChild(
			el(
				d,
				"div",
				"mappa-sheet-note",
				`Ветки древа «${name}»${count} станут обычными ветками этой карты. Заметка с этим древом уйдёт в корзину Obsidian. «Отменить» вернёт всё как было.`,
			),
		);
		const row = el(d, "div", "mappa-sheet-row mappa-sheet-confirm");
		const go = el(d, "button", "mappa-btn mod-cta mappa-sheet-add", "Влить");
		go.type = "button";
		bindTap(go, () => void this.mergeDoor(node));
		const cancel = el(d, "button", "mappa-btn mappa-sheet-cancel", "Отмена");
		cancel.type = "button";
		bindTap(cancel, () => this.openSheet("menu", node));
		row.append(go, cancel);
		box.appendChild(row);
	}

	/** влить древо за дверью, что на этом пути (например, дверь только что добавили из «Частью древа…») */
	async mergeAt(path: number[]): Promise<boolean> {
		const node = this.doc.byPath(path);
		if (!node) return false;
		if (this.selected !== node) this.select(node);
		return this.mergeDoor(node);
	}

	/** «Влить древо сюда»: ветки древа за дверью — обычные ветки этой карточки, заметка древа — в корзину.
	 *  Порядок такой, чтобы при любом сбое ничего не пропало: сначала карта записывается уже со всем влитым, и только потом уходит старое */
	async mergeDoor(node: MapNode): Promise<boolean> {
		const target = this.doorTarget(node);
		const { onMergePrepare, onMerged } = this.host;
		if (!target || !onMergePrepare || !onMerged || this.merging || this.flying || node.isNote || this.destroyed) return false;
		if (this.editing) this.commitEdit();
		this.closeSheet();
		this.merging = true;
		this.updateChrome();
		const doc = this.doc;
		try {
			let prep: { doc: MapDoc; token: string } | { error: string };
			try {
				prep = await onMergePrepare(target, node, doc);
			} catch (err) {
				console.error("Mappa: влить древо", err);
				prep = { error: "не удалось прочитать древо" };
			}
			if (this.destroyed) return false;
			if ("error" in prep) {
				this.flash(prep.error, 7000);
				return false;
			}
			// пока читали заметку, карту поменяли (отмена, правка двери) — вливать в другое состояние нельзя
			if (this.doc !== doc || !doc.find(node.id) || this.doorTarget(node) !== target) {
				this.flash("Пока читалось древо, карта поменялась — попробуй ещё раз", 5000);
				return false;
			}
			const label = plainText(node.text) || "древо";
			// приоткрытое убираем сразу: его карточки сейчас станут настоящими ветками
			if (this.peek.isOpen()) this.holdWhile(node, () => this.peek.drop(), null);
			const snapshot = doc.clone();
			const res = graftAt(doc, node, prep.doc, target);
			this.pushHistory(snapshot, undefined, { token: prep.token, ids: new Set([...res.moved, ...res.renamed.keys()]) });
			this.rebuildKeeping(node);
			this.select(node);
			this.ensureVisible(node);
			this.changed();
			const saved = (await this.host.saveNow?.()) ?? false;
			if (!saved) {
				if (!this.destroyed) this.flash(`Карта не записалась — заметка «${label}» осталась на месте`, 7000);
				return false;
			}
			const ok = await onMerged(prep.token, res, node.bid, doc.pathOf(node));
			if (!this.destroyed) this.flash(ok ? `«${label}» влито: ветки теперь здесь. Отменить можно` : `«${label}» влито, но не всё вышло — подробности в окошке сверху`, ok ? 5000 : 8000);
			return ok;
		} finally {
			this.merging = false;
			if (!this.destroyed) this.updateChrome();
		}
	}

	// ── один холст: влёт и вылет, «Выше» (0.6.1), приоткрытая дверь (0.6.2) ──

	/** силуэт древа за дверью — только на время полёта «Войти» / вылета: камера влетает в него, как в само древо */
	private ghost: { el: HTMLElement; canvas: MapCanvas; target: string; nodeId: number; k: number; x: number; y: number; w: number; h: number } | null = null;
	private flying = false;
	/** щипок «взведён»: отпустишь — войти в дверь или выйти выше */
	private armed: "in" | "out" | null = null;

	private reduceMotion(): boolean {
		return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
	}

	/** приоткрытое можно показывать: не правим текст, не тянем карточку, не летим, не рисуем картинку. Щипок его не трогает:
	 *  карта в это время едет за пальцами, а раздвигание спорило бы с ними */
	private peekAllowed(): boolean {
		return !this.destroyed && !this.editing && !this.flying && !this.exporting && this.gesture.kind !== "drag";
	}

	/** поставить силуэт древа за дверью рядом с ней; false — древа нет или оно пустое */
	private raiseGhost(sel: MapNode, target: string): boolean {
		this.dropGhost();
		const doc = this.host.doorDoc?.(target);
		const r = this.canvas.rectOf(sel.id);
		if (!doc || !r) return false;
		const d = this.el.ownerDocument;
		const el = d.createElement("div");
		el.className = "mappa-ghost";
		el.setAttribute("aria-hidden", "true");
		this.canvas.stage.insertBefore(el, this.canvas.stage.firstChild);
		const canvas = new MapCanvas(el, { interactive: false });
		canvas.setDoc(doc);
		if (!canvas.width || !canvas.height) {
			canvas.destroy();
			el.remove();
			return false;
		}
		const g = { el, canvas, target, nodeId: sel.id, k: 1, x: 0, y: 0, w: canvas.width, h: canvas.height };
		this.ghost = g;
		g.k = Math.min(0.4, 170 / g.h, 300 / g.w);
		const left = this.canvas.sideOf(sel.id) === -1;
		// за «+» у карточки: он стоит сбоку, силуэт — дальше
		const gap = (this.handleSize(this.scale).size + 28) / this.scale;
		g.x = left ? r.x - gap - g.w * g.k : r.x + r.w + gap;
		g.y = r.y + r.h / 2 - (g.h * g.k) / 2;
		el.style.left = `${g.x}px`;
		el.style.top = `${g.y}px`;
		el.style.width = `${g.w}px`;
		el.style.height = `${g.h}px`;
		el.style.transform = `scale(${g.k})`;
		// сначала бледные контуры — наливаются уже при полёте
		void el.offsetWidth;
		return true;
	}

	private dropGhost() {
		this.ghost?.canvas.destroy();
		this.ghost?.el.remove();
		this.ghost = null;
	}

	/** вид, в котором древо за дверью (силуэт) занимает экран так, как оно откроется само */
	private ghostView(): { tx: number; ty: number; scale: number } | null {
		const g = this.ghost;
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (!g || !vw || !vh) return null;
		let inner = Math.min(1, (vw - 32) / g.w, (vh - 32) / g.h);
		if (vw < 560) inner = Math.max(0.8, inner);
		const scale = inner / g.k;
		return { scale, tx: vw / 2 - (g.x + (g.w * g.k) / 2) * scale, ty: vh / 2 - (g.y + (g.h * g.k) / 2) * scale };
	}

	/** плавно перевести вид: масштаб — по логарифму, середина экрана — по прямой */
	private animateView(to: { tx: number; ty: number; scale: number }, ms: number, done?: () => void) {
		if (this.reduceMotion() || ms <= 0) {
			this.tx = to.tx;
			this.ty = to.ty;
			this.scale = to.scale;
			this.applyTransform();
			done?.();
			return;
		}
		const vw = this.viewport.clientWidth / 2;
		const vh = this.viewport.clientHeight / 2;
		const s0 = this.scale;
		const c0 = { x: (vw - this.tx) / s0, y: (vh - this.ty) / s0 };
		const c1 = { x: (vw - to.tx) / to.scale, y: (vh - to.ty) / to.scale };
		const t0 = performance.now();
		const step = (now: number) => {
			if (this.destroyed) return;
			const t = Math.min(1, (now - t0) / ms);
			const u = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
			const sc = s0 * Math.pow(to.scale / s0, u);
			this.scale = sc;
			this.tx = vw - (c0.x + (c1.x - c0.x) * u) * sc;
			this.ty = vh - (c0.y + (c1.y - c0.y) * u) * sc;
			this.applyTransform();
			if (t < 1) requestAnimationFrame(step);
			else done?.();
		};
		requestAnimationFrame(step);
	}

	/** «Выше»: на древо, откуда пришли или куда это древо входит */
	private goUp() {
		if (this.flying || !this.host.onUp || !this.host.canUp?.()) return;
		this.flush();
		this.host.onUp();
	}

	/** вылетели из древа за выбранной дверью: начать вплотную к её силуэту и отлететь на всю карту */
	private arriveOut() {
		const sel = this.selected;
		const target = sel ? this.doorTarget(sel) : null;
		if (!sel || !target || this.reduceMotion() || !this.raiseGhost(sel, target)) return;
		const end = { tx: this.tx, ty: this.ty, scale: this.scale };
		const from = this.ghostView();
		if (!from) return this.dropGhost();
		this.peek.drop();
		this.flying = true;
		this.el.classList.add("is-flying");
		this.ghost!.el.classList.add("is-full");
		this.tx = from.tx;
		this.ty = from.ty;
		this.scale = from.scale;
		this.applyTransform();
		requestAnimationFrame(() => {
			if (this.destroyed) return;
			this.el.classList.remove("is-flying");
			this.ghost?.el.classList.remove("is-full");
			this.animateView(end, 460, () => {
				this.flying = false;
				this.dropGhost();
				this.updateChrome();
			});
		});
	}

	/** «Частью древа…»: всё это древо — ветвью мысли в другом */
	private async attachTree() {
		if (!this.host.onAttach || this.flying) return;
		this.flush();
		const where = await this.host.onAttach();
		if (this.destroyed || !where) return;
		this.flash(`«${plainText(this.doc.rootLabel())}» — теперь ветвь «${where}»`, 4000);
		this.updateChrome();
	}

	// ── короткая подсказка внизу после кнопки ──

	private flashText = "";
	private flashTimer = 0;

	private flash(text: string, ms = 2600) {
		this.flashText = text;
		window.clearTimeout(this.flashTimer);
		this.flashTimer = window.setTimeout(() => {
			this.flashText = "";
			if (!this.destroyed) this.updateChrome();
		}, ms);
		this.updateChrome();
	}

	// ── картинка и выгрузка (1.0) ──

	private exporting = false;
	private exportSheet: ExportSheet | null = null;

	/** «Картинкой»: вся карта в PNG, крупнее экрана — при увеличении читается весь текст */
	async saveImage(): Promise<void> {
		return this.exportAs("png");
	}

	// ── «Показ» (1.0): карта по шагам во весь экран — центр, потом ветки вглубь; в конце — вся карта ──

	private showing: { controls: ShowControls; order: MapNode[]; keep: { view: View; sel: MapNode | null }; stop: () => void; offResize: () => void } | null = null;

	startShow() {
		if (this.showing || this.flying || this.destroyed || this.exporting) return;
		if (this.editing) this.stopEditing();
		if (this.sheetFor) this.closeSheet();
		if (this.format?.visible) this.toggleFormat();
		this.exportSheet?.close(true);
		this.help.close(true);
		// приоткрытое за дверью — только на экране, в показе его нет
		if (this.peek.isOpen()) this.peek.drop();
		const order = mapShowOrder(this.doc.root, (n) => !!this.canvas.rectOf(n.id));
		if (!order.length) return;
		const keep = { view: { tx: this.tx, ty: this.ty, scale: this.scale }, sel: this.selected };
		this.select(null);
		this.el.classList.add("is-showing");
		const win = this.el.ownerDocument.defaultView;
		const resize = () => this.onResize();
		win?.addEventListener("resize", resize);
		const controls = new ShowControls(this.el, order.length + 1, {
			step: (i) => this.showStep(i),
			label: (i) => (i < order.length ? plainText(order[i].text) || "…" : "Вся карта"),
			end: () => this.endShow(),
		});
		this.showing = { controls, order, keep, stop: () => {}, offResize: () => win?.removeEventListener("resize", resize) };
		this.markNarrow();
		controls.go(0);
	}

	/** шаг показа: всё до этой мысли видно, она — посередине вместе с родителем и показанными соседями */
	private showStep(i: number, ms = 550) {
		const s = this.showing;
		if (!s) return;
		s.stop();
		const order = s.order;
		this.canvas.stage.querySelectorAll(".mappa-node.is-current").forEach((x) => x.classList.remove("is-current"));
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		let to: View | null;
		if (i >= order.length) {
			this.canvas.setReveal(null);
			to = frameView([{ x: 0, y: 0, w: this.canvas.width, h: this.canvas.height }], vw, vh, { min: MIN_SCALE, max: 1 });
		} else {
			const shown = new Set<number>();
			for (const n of order.slice(0, i + 1)) {
				shown.add(n.id);
				for (const c of n.children) if (c.isNote) shown.add(c.id);
			}
			this.canvas.setReveal(shown);
			const cur = order[i];
			this.canvas.elementOf(cur.id)?.classList.add("is-current");
			const family = cur.free || !cur.parent ? [cur] : [cur, cur.parent, ...cur.parent.children.filter((c) => shown.has(c.id) && !c.isNote && !c.free)];
			const rects = family.map((n) => this.canvas.blockOf(n.id) ?? this.canvas.rectOf(n.id)).filter((r): r is Rect => !!r);
			to = frameView(rects, vw, vh, { min: MIN_SCALE, max: 1.6 });
		}
		if (!to) return;
		s.stop = flyView(
			{ tx: this.tx, ty: this.ty, scale: this.scale },
			to,
			this.reduceMotion() ? 0 : ms,
			vw,
			vh,
			(v) => {
				this.tx = v.tx;
				this.ty = v.ty;
				this.scale = v.scale;
				this.applyTransform();
			},
			() => !this.destroyed && this.showing === s,
		);
	}

	private endShow() {
		const s = this.showing;
		if (!s) return;
		s.stop();
		s.offResize();
		this.showing = null;
		this.canvas.setReveal(null);
		this.canvas.stage.querySelectorAll(".mappa-node.is-current").forEach((x) => x.classList.remove("is-current"));
		this.el.classList.remove("is-showing");
		this.markNarrow();
		// как было до показа: тот же вид и выбранная карточка
		this.tx = s.keep.view.tx;
		this.ty = s.keep.view.ty;
		this.scale = s.keep.view.scale;
		this.applyTransform();
		if (s.keep.sel && this.doc.find(s.keep.sel.id)) this.select(s.keep.sel);
		this.updateChrome();
		this.viewport.focus({ preventScroll: true });
	}

	/** идёт ли показ (для вкладки: меню и клавиши) */
	get isShowing(): boolean {
		return !!this.showing;
	}

	/** «Выгрузить»: лист с форматами — что умеет хозяин */
	openExport() {
		if (this.editing) this.stopEditing();
		if (this.sheetFor) this.closeSheet();
		const items = exportsFor(this.doc.kind).filter((e) => (e.kind === "png" ? !!this.host.onSaveImage : !!this.host.onSaveFile));
		if (!items.length) return;
		this.exportSheet ??= new ExportSheet(this.el, (k) => void this.exportAs(k), () => !this.destroyed && this.viewport.focus({ preventScroll: true }));
		this.exportSheet.show(items);
	}

	/** выгрузить карту: картинкой и PDF — рисунок карты; Markdown, OPML, XMind — из списка */
	async exportAs(kind: ExportKind): Promise<void> {
		const info = EXPORTS.find((e) => e.kind === kind);
		const saveImage = this.host.onSaveImage;
		const saveFile = this.host.onSaveFile;
		if (!info || this.exporting || (kind === "png" ? !saveImage : !saveFile)) return;
		if (this.editing) this.stopEditing();
		this.exporting = true;
		const drawn = kind === "png" || kind === "pdf";
		// приоткрытое — только на экране: в картинку оно не попадает, а раздвинутая карта вышла бы шире настоящей
		if (drawn && this.peek.isOpen()) {
			const sel = this.selected;
			if (sel) this.holdWhile(sel, () => this.peek.drop(), null);
			else this.peek.drop();
		}
		const btn = this.buttons.image;
		if (btn) {
			btn.disabled = true;
			btn.setAttribute("aria-busy", "true");
		}
		const word = kind === "png" ? "Картинка" : info.label;
		const title = plainText(this.doc.rootLabel()) || "Карта";
		try {
			if (drawn) {
				this.flash(`${word}: рисую карту…`, 60000);
				const img = await mapImage(this.canvas, {
					onProgress: (p) => {
						if (!this.destroyed) this.flash(`${word}: ${Math.round(p * 100)}%`, 60000);
					},
				});
				if (this.destroyed) return;
				this.flash(`${word}: сохраняю…`, 60000);
				if (kind === "png") {
					const where = await saveImage!(img.png, title);
					if (!this.destroyed) this.flash(where ? `Картинка ${img.width}×${img.height}: ${where}` : "Картинку не сохранили", 5000);
				} else {
					// страница — размером с карту на экране (в пунктах), картинка на ней — втрое чётче
					const pdf = pngToPdf(img.png, { title, width: (img.width / img.scale) * 0.75, height: (img.height / img.scale) * 0.75 });
					const where = await saveFile!({ data: pdf, ext: info.ext, title, open: true });
					if (!this.destroyed) this.flash(where ? `PDF: ${where}` : "PDF не сохранили", 5000);
				}
			} else {
				const doc = this.committedDoc();
				const data =
					kind === "md"
						? new TextEncoder().encode(mapMarkdown(doc))
						: kind === "opml"
							? new TextEncoder().encode(mapOpml(doc))
							: mapXmind(doc, { sideOf: (n) => (this.canvas.sideOf(n.id) === -1 ? -1 : 1) });
				const where = await saveFile!({ data, ext: info.ext, title, open: kind === "md" });
				if (!this.destroyed) this.flash(where ? `${word}: ${where}` : `${word}: не сохранили`, 5000);
			}
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			if (!this.destroyed) this.flash(kind === "png" ? `Картинку сохранить не вышло: ${why}` : `${word}: сохранить не вышло — ${why}`, 6000);
		} finally {
			this.exporting = false;
			if (btn) {
				btn.disabled = false;
				btn.removeAttribute("aria-busy");
			}
			// пока рисовали, приоткрытое было убрано; выбрана дверь — оно возвращается
			if (!this.destroyed && drawn) this.peek.sync();
		}
	}

	private updateChrome() {
		const sel = this.selected;
		this.titleEl.textContent = plainText(this.doc.rootLabel()) || "Карта";
		this.buttons.undo.disabled = this.history.length === 0 || this.merging;
		if (this.buttons.up) this.buttons.up.disabled = !this.host.canUp?.() || this.flying;
		// пока печатаю в карточке, ряд «Стиль» не занимает место
		this.el.classList.toggle("is-typing", !!this.editing);
		this.el.classList.toggle("has-format", !!this.format?.visible);
		const door = sel ? this.doorTarget(sel) : null;
		let hint = "";
		if (this.armed === "in" && sel) hint = "Отпусти — войти в древо за этой дверью";
		else if (this.armed === "out") hint = "Отпусти — выйти на древо выше";
		else if (this.flashText && this.gesture.kind !== "drag" && !this.editing) hint = this.flashText;
		else if (this.gesture.kind === "drag") hint = this.dragHint();
		else if (this.live) hint = "Правка заметки прямо в окне. Касание мимо окна — готово";
		else if (this.editing) hint = this.editing.isNote ? "Return — новая строка, Return на пустой строке — готово" : "";
		else if (!sel) hint = "Коснись карточки — выберешь, ещё раз — правка. Двойное касание пустого места — новая карточка";
		else if (sel.isRoot && this.doc.outline) hint = "Конспект картой: «+» по бокам — новая глава. Правка ложится в конспект";
		else if (sel.isRoot) hint = "«+» по бокам — новая ветка. Карточки тяни пальцем";
		else if (this.isChapter(sel)) hint = "Глава — заголовок конспекта. «+» — пункт в неё, ещё касание — переименовать";
		else if (sel.isNote) hint = "Пояснение: ещё касание — правка, «i» сбоку — свернуть. Тяни на другую карточку — переедет";
		else if (sel.free) hint = "Свободный блок: тяни куда угодно · на карточку — станет её веткой";
		else if (door) hint = "За этой карточкой — своё древо: «Войти», значок колоды или разведи два пальца";
		else if (this.canvas.kindOf(sel.id) === "window" && this.canvas.elementOf(sel.id)?.classList.contains("is-sheet")) hint = "Лист: ещё касание — рисовать во весь экран. Уголок — размер, ▾ — свернуть";
		else if (this.canvas.kindOf(sel.id) === "window") hint = this.canLive(sel) ? "Заметка: ещё касание — править прямо здесь. ▾ — свернуть, ↗ — открыть отдельно" : "Заметка: ещё касание — открыть. Уголок — размер, «⋯» — изменить строку";
		else if (this.canvas.kindOf(sel.id) === "picture") hint = "Картинка: ещё касание — открыть. Уголок — размер";
		else if (this.canvas.sourceOf(sel.id)) hint = sourceHint(this.canvas.sourceOf(sel.id)!);
		else hint = "«+» — новая мысль от этой. Тяни карточку — поедет с веткой";
		this.hintEl.textContent = hint;
		this.renderWhy(sel);
		this.placeHandles();
		this.placeSelbar();
		this.peek.sync();
		this.syncPeekClass();
		this.format?.refresh();
	}

	// ── панель у выбранного (0.8) ──

	/** что делает «дерево» у выбранного: войти в дверь, вырастить ветку в древо или сделать всё древо ветвью другого */
	private treeInfo(sel: MapNode | null): { label: string; title: string; disabled: boolean } | null {
		if (!sel || !(this.host.onGrow || this.host.onOpenDoor || this.host.onAttach)) return null;
		const door = this.doorTarget(sel);
		// у центра — «Частью древа…»: всё древо становится ветвью мысли в другом
		const attach = sel.isRoot && !!this.host.onAttach && !this.doc.virtual;
		if (sel.isRoot && !attach) return null;
		if (this.isChapter(sel)) return null;
		const label = attach ? "Частью древа…" : door ? "Войти" : "В древо";
		const title = attach ? "Сделать это древо ветвью мысли в другом древе" : door ? "Войти в древо за этой дверью" : "Вырастить в отдельное древо";
		// пояснение — наклейка, не ветка: в отдельное древо оно не растёт
		const disabled = attach ? this.flying : sel.isNote || (door ? !this.host.onOpenDoor : !this.host.onGrow || !plainText(sel.text)) || this.growing || this.flying;
		return { label, title, disabled };
	}

	/** кнопки панели у выбранной карточки */
	private barItems(sel: MapNode): BarItem[] {
		const items: BarItem[] = [];
		const child: BarItem = { key: "child", label: "+ Ветка", title: "Новая мысль от этой", action: () => this.addChild() };
		const sibling: BarItem = { key: "sibling", label: "+ Рядом", title: "Новая мысль рядом с этой", action: () => this.addSibling() };
		if (this.editing) {
			// печатаю: новые мысли, не убирая клавиатуру, «⋯» и «Готово»
			if (!sel.isNote) items.push(child);
			if (!sel.isRoot && !sel.isNote) items.push(sibling);
			items.push({ key: "more", label: "⋯", title: "Ещё: изменить, прикрепить, связать, удалить", action: () => this.openSheet("menu", sel) });
			items.push({ key: "done", label: "Готово", title: "Закончить правку", cta: true, action: () => this.finishTyping() });
			return items;
		}
		const tree = this.treeInfo(sel);
		if (tree && this.doorTarget(sel)) items.push({ key: "enter", label: tree.label, title: tree.title, disabled: tree.disabled, action: () => this.treeAction() });
		if (!sel.isNote) items.push(child);
		if (!sel.isRoot && !sel.isNote) items.push(sibling);
		items.push({ key: "style", label: "Стиль", title: "Стиль: цвет, форма, значок, линия, пояснение, ветвление", on: this.format?.visible, action: () => this.toggleFormat() });
		items.push({ key: "more", label: "⋯", title: "Ещё: изменить, прикрепить, связать, удалить", action: () => this.openSheet("menu", sel) });
		return items;
	}

	/** правку закончили кнопкой «Готово» на панели */
	private finishTyping() {
		const node = this.editing;
		this.commitEdit();
		this.input.blur();
		if (node && this.doc.find(node.id) === node) this.select(node);
	}

	/** видимая часть карты в её координатах: без того, что закрыла клавиатура (visualViewport) */
	private visibleBox(): Box {
		const vr = this.viewport.getBoundingClientRect();
		const w = this.viewport.clientWidth || vr.width;
		const h = this.viewport.clientHeight || vr.height;
		const vv = this.viewport.ownerDocument.defaultView?.visualViewport;
		let top = 0;
		let bottom = h;
		let left = 0;
		let right = w;
		if (vv && vr.height) {
			top = Math.max(top, vv.offsetTop - vr.top);
			bottom = Math.min(bottom, vv.offsetTop + vv.height - vr.top);
			left = Math.max(left, vv.offsetLeft - vr.left);
			right = Math.min(right, vv.offsetLeft + vv.width - vr.left);
		}
		if (bottom - top < 80) {
			top = 0;
			bottom = h;
		}
		return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
	}

	/** поставить панель у выбранной карточки — или спрятать, пока карту двигают, тянут, листают */
	private placeSelbar() {
		const bar = this.selbar;
		if (!bar) return;
		const sel = this.selected;
		const g = this.gesture.kind;
		const busy = g === "pan" || g === "pinch" || g === "drag" || !!this.resizing || this.flying || !!this.armed;
		const hide = () => {
			bar.hide();
			this.el.classList.remove("has-dockbar");
		};
		if (!sel || busy || this.sheetFor || this.live || this.destroyed || !this.doc.find(sel.id)) return hide();
		const block = this.screenBlock(sel);
		if (!block) return hide();
		bar.setItems(this.barItems(sel));
		const vr = this.viewport.getBoundingClientRect();
		const rectOf = (e: Element): Box | null => {
			const r = e.getBoundingClientRect();
			return r.width && r.height ? { x: r.left - vr.left, y: r.top - vr.top, w: r.width, h: r.height } : null;
		};
		const hard: Box[] = [];
		for (const h of this.handleButtons) {
			const r = rectOf(h.b);
			if (r) hard.push(r);
		}
		this.canvas.elementOf(sel.id)?.querySelectorAll(".mappa-fold, .mappa-note-badge, .mappa-door").forEach((x) => {
			const r = rectOf(x);
			if (r) hard.push(r);
		});
		// «?» в углу — панель его не закрывает
		const help = rectOf(this.helpBtn);
		if (help) hard.push(help);
		// приоткрытые карточки за выбранной дверью — касание по ним входит в древо: их не закрывать
		this.canvas.stage.querySelectorAll(".mappa-node.is-peek").forEach((x) => {
			const r = rectOf(x);
			if (r) hard.push(r);
		});
		// соседи — только те, что рядом: панель встаёт вплотную к карточке (сбоку — на всю свою ширину)
		const soft: Box[] = [];
		const near = 360;
		for (const n of this.canvas.visibleNodes()) {
			if (n === sel || (n.isNote && n.parent === sel)) continue;
			const o = this.screenRect(n);
			if (!o || o.x > block.x + block.w + near || o.x + o.w < block.x - near || o.y > block.y + block.h + near || o.y + o.h < block.y - near) continue;
			soft.push(o);
		}
		// ветки растут вверх — «+» над карточкой: панель под ней
		const dir = sel.isRoot ? null : this.canvas.dirOf(sel.id);
		const prefer = !this.editing && dir === "up" ? "below" : "above";
		const shown = bar.place(block, this.visibleBox(), { hard, soft }, prefer, this.barDocked());
		this.el.classList.toggle("has-dockbar", shown && this.barDocked());
	}

	/** на узком экране (iPhone, iPad в Split View) панель — внизу, под пальцем, а не у мелкой карточки */
	private barDocked(): boolean {
		return this.el.classList.contains("is-narrow") || this.el.ownerDocument.body.classList.contains("is-phone");
	}

	// ── уголок: размер карточки ──

	/** у какой карточки есть уголок: выбрана, не центр, не пояснение, не правится, ничего не тянется */
	private resizable(n: MapNode | null): n is MapNode {
		return !!n && !n.isRoot && !n.isNote && !this.editing && this.gesture.kind !== "drag" && this.gesture.kind !== "pinch" && !this.flying;
	}

	private placeResize() {
		const r = this.resizing;
		const node = r ? r.node : this.selected;
		const show = !!r || this.resizable(node);
		const rect = show && node ? this.screenRect(node) : null;
		this.resizeEl.classList.toggle("is-shown", !!rect);
		this.resizeEl.classList.toggle("is-active", !!r);
		if (!rect) return;
		// уголок — снаружи, за правым нижним углом: внутрь карточки заходит лишь на 6 точек
		this.resizeEl.style.left = `${Math.round(rect.x + rect.w - 6)}px`;
		this.resizeEl.style.top = `${Math.round(rect.y + rect.h - 6)}px`;
	}

	/** палец на уголке выбранного окна, даже если сверху лёг «+» */
	private windowCorner(e: PointerEvent): boolean {
		const sel = this.selected;
		if (!sel || this.resizing || this.pointers.size || this.canvas.kindOf(sel.id) !== "window") return false;
		if (!this.inResizeZone(e.clientX, e.clientY)) return false;
		// только за краем окна: на самом окне «+» остаётся «+»
		const rect = this.screenRect(sel);
		const vr = this.viewport.getBoundingClientRect();
		return !!rect && (e.clientY > rect.y + rect.h + vr.top || e.clientX > rect.x + rect.w + vr.left);
	}

	/** касание в зоне уголка выбранной карточки: за правым нижним углом (и 8 точек внутрь) */
	private inResizeZone(x: number, y: number): boolean {
		const node = this.selected;
		if (!this.resizable(node)) return false;
		const rect = this.screenRect(node);
		if (!rect) return false;
		const vr = this.viewport.getBoundingClientRect();
		const cx = rect.x + rect.w + vr.left;
		const cy = rect.y + rect.h + vr.top;
		return x >= cx - 8 && x <= cx + 30 && y >= cy - 8 && y <= cy + 30;
	}

	/** начать растягивать (палец лёг на уголок) */
	private resizeStart(e: PointerEvent) {
		const node = this.selected!;
		const rect = this.canvas.rectOf(node.id);
		if (!rect) return;
		this.peek.drop();
		const kind = this.canvas.kindOf(node.id);
		this.resizing = {
			node,
			pid: e.pointerId,
			x0: e.clientX,
			y0: e.clientY,
			w0: rect.w,
			h0: rect.h,
			// окно с листом растягивается в своей пропорции, как картинка
			mode: kind === "window" && !this.canvas.elementOf(node.id)?.classList.contains("is-sheet") ? "wh" : "w",
			snap: this.doc.clone(),
			moved: false,
			last: null,
			frame: null,
		};
		this.hintEl.textContent = "Тяни — размер карточки. Двойное касание уголка — размер снова сам";
		this.placeResize();
	}

	private resizeMove(e: PointerEvent) {
		const r = this.resizing!;
		if (!r.moved && Math.hypot(e.clientX - r.x0, e.clientY - r.y0) < 4) return;
		r.moved = true;
		r.last = { x: e.clientX, y: e.clientY };
		if (r.frame === null) r.frame = window.requestAnimationFrame(() => this.resizeStep());
	}

	private resizeEnd(cancel: boolean) {
		const r = this.resizing;
		if (!r) return;
		if (r.frame !== null) window.cancelAnimationFrame(r.frame);
		r.frame = null;
		if (r.moved && r.last && !cancel) this.resizeStep();
		this.resizing = null;
		if (r.moved) {
			this.resizeTapAt = 0;
			const before = JSON.stringify(r.snap.find(r.node.id)?.deco.box ?? null);
			if (cancel) this.restore(r.snap, false);
			else if (JSON.stringify(r.node.deco.box ?? null) !== before) {
				this.pushHistory(r.snap);
				this.changed();
			}
		} else if (!cancel) {
			// двойное касание уголка — размер снова сам
			const now = Date.now();
			if (now - this.resizeTapAt < 400) {
				this.resizeTapAt = 0;
				this.resetSize(r.node);
			} else this.resizeTapAt = now;
		}
		this.spots.clear();
		this.updateChrome();
	}

	/** шаг растягивания: новый размер, карта раздвигается, левый верхний угол карточки стоит на месте экрана */
	private resizeStep() {
		const r = this.resizing;
		if (!r) return;
		r.frame = null;
		if (!r.last) return;
		const dx = (r.last.x - r.x0) / this.scale;
		const dy = (r.last.y - r.y0) / this.scale;
		const box: { w?: number; h?: number } = { w: clampBox(r.w0 + dx, BOX_W) };
		if (r.mode === "wh") box.h = clampBox(r.h0 + dy, BOX_H);
		r.node.deco.box = box;
		this.holdCorner(r.node, () => this.canvas.resizeNode(r.node));
		this.placeResize();
	}

	/** выполнить fn, оставив левый верхний угол карточки на месте экрана */
	private holdCorner(node: MapNode, fn: () => void) {
		const a = this.screenRect(node);
		fn();
		const b = this.screenRect(node);
		if (a && b) {
			this.tx += a.x - b.x;
			this.ty += a.y - b.y;
		}
		this.spots.clear();
		this.applyTransform();
	}

	/** размер снова по тексту (у окна и картинки — обычный) */
	private resetSize(node: MapNode) {
		if (!node.deco.box) {
			this.flash("Размер и так сам");
			return;
		}
		const snap = this.doc.clone();
		delete node.deco.box;
		this.holdCorner(node, () => this.canvas.resizeNode(node));
		this.pushHistory(snap);
		this.changed();
		this.flash("Размер снова сам");
	}

	// ── «+» у выбранной карточки ──

	private handleButtons: { b: HTMLButtonElement; side: 1 | -1; dir: Dir }[] = [];
	private handlesFor: number | null = null;

	/** кнопки «+» строятся при смене выбора, а при движении карты только переезжают */
	private placeHandles() {
		const sel = this.selected;
		const show = !!sel && !sel.isNote && !this.editing && this.gesture.kind !== "drag" && this.gesture.kind !== "pinch";
		const key = show && sel ? sel.id : null;
		if (key !== this.handlesFor || (sel && this.handleButtons.length !== (sel.isRoot ? 2 : 1))) {
			this.handlesFor = key;
			while (this.handles.firstChild) this.handles.removeChild(this.handles.firstChild);
			this.handleButtons = [];
			if (key !== null && sel) {
				const dirs: Dir[] = sel.isRoot ? ["right", "left"] : [this.canvas.dirOf(sel.id) ?? "right"];
				for (const dir of dirs) {
					const side: 1 | -1 = dir === "left" ? -1 : 1;
					const b = el(this.handles.ownerDocument, "button", "mappa-handle", "+");
					b.type = "button";
					const label = sel.isRoot ? (side > 0 ? "Новая ветка справа" : "Новая ветка слева") : "Новая мысль от этой";
					b.setAttribute("aria-label", label);
					b.title = label;
					b.dataset.side = side > 0 ? "right" : "left";
					const node = sel;
					bindTap(b, () => this.addChild(node, side));
					this.handles.appendChild(b);
					this.handleButtons.push({ b, side, dir });
				}
			}
		}
		this.placeResize();
		if (key === null || !sel) return;
		// «+» — у блока (карточка с пояснениями), с той стороны, куда растут ветки
		const r = this.screenBlock(sel);
		if (!r) return;
		const branch = this.canvas.elementOf(sel.id)?.style.getPropertyValue("--mappa-branch") || "var(--mappa-ink)";
		const { size, gap } = this.handleSize();
		for (const h of this.handleButtons) {
			if (!sel.isRoot) {
				h.dir = this.canvas.dirOf(sel.id) ?? "right";
				h.side = h.dir === "left" ? -1 : 1;
			}
			h.b.dataset.side = h.side > 0 ? "right" : "left";
			h.b.style.setProperty("--mappa-branch", branch);
			h.b.style.width = h.b.style.height = `${size}px`;
			h.b.style.fontSize = `${Math.round(size * 0.68)}px`;
			const c = this.handleSpot(sel, r, h.dir, size, gap);
			h.b.style.transform = "translate(-50%, -50%)";
			h.b.style.left = `${c.x}px`;
			h.b.style.top = `${c.y}px`;
		}
	}

	/** где стоит «+» относительно карточки (в точках экрана) — пока не сдвинули масштаб и раскладку */
	private spots = new Map<string, { dx: number; dy: number }>();

	/** где встать «+»: сбоку посередине; если до соседа сбоку тесно — посередине просвета;
	 *  если и там сосед — наискосок сбоку, под или над карточкой. На iPhone карта мелкая,
	 *  и сбоку «+» ложился прямо на ветку или соседа: касание соседа создавало новую мысль */
	private handleSpot(sel: MapNode, r: Rect, dir: Dir, size: number, gap: number): { x: number; y: number } {
		const side: 1 | -1 = dir === "left" ? -1 : 1;
		const lr = this.canvas.blockOf(sel.id);
		const key = lr ? `${sel.id}|${dir}|${this.scale.toFixed(4)}|${lr.x},${lr.y},${lr.w},${lr.h}|${this.canvas.width}x${this.canvas.height}` : "";
		let spot = key ? this.spots.get(key) : undefined;
		if (!spot) {
			// препятствия — другие карточки и значки на самой выбранной (свернуть, «i», колода)
			const obstacles: Rect[] = [];
			for (const n of this.canvas.visibleNodes()) {
				// свои пояснения — часть блока, не соседи
				if (n === sel || (n.isNote && n.parent === sel)) continue;
				const o = this.screenRect(n);
				if (o) obstacles.push(o);
			}
			const vr = this.viewport.getBoundingClientRect();
			this.canvas.elementOf(sel.id)?.querySelectorAll(".mappa-fold, .mappa-note-badge, .mappa-door").forEach((x) => {
				const b = x.getBoundingClientRect();
				if (b.width && b.height) obstacles.push({ x: b.left - vr.left, y: b.top - vr.top, w: b.width, h: b.height });
			});
			const outer = side > 0 ? r.x + r.w : r.x;
			const midY = r.y + r.h / 2;
			const m = 4;
			// просвет сбоку: до ближайшей карточки на высоте «+»
			let room = Infinity;
			for (const o of obstacles) {
				if (o.y > midY + size / 2 + m || o.y + o.h < midY - size / 2 - m) continue;
				const dist = side > 0 ? o.x - outer : outer - (o.x + o.w);
				if (dist >= -1) room = Math.min(room, dist);
			}
			const cands: { x: number; y: number }[] = [];
			const below = r.y + r.h + gap + size / 2;
			const above = r.y - gap - size / 2;
			if (dir === "right" || dir === "left") {
				if (room >= gap + size + m) cands.push({ x: outer + side * (gap + size / 2), y: midY });
				else if (room >= size + 2 * m) cands.push({ x: outer + side * (room / 2), y: midY });
				const bx = outer + side * (gap + size / 2);
				const ix = outer - side * (size / 2);
				cands.push({ x: bx, y: below }, { x: bx, y: above }, { x: ix, y: below + 4 }, { x: ix, y: above }, { x: bx, y: midY });
			} else {
				// вниз, вверх, столбиком — «+» там, где растут ветки, а если там тесно — сбоку
				const cx = r.x + r.w / 2;
				const rx = r.x + r.w + gap + size / 2;
				const lx = r.x - gap - size / 2;
				const ix = r.x + Math.min(r.w / 2, (colIndent(this.canvas.unit) * this.scale) / 2 + size / 2);
				if (dir === "down") cands.push({ x: cx, y: below }, { x: rx, y: below }, { x: lx, y: below });
				else if (dir === "up") cands.push({ x: cx, y: above }, { x: rx, y: above }, { x: lx, y: above });
				else cands.push({ x: ix, y: below }, { x: rx, y: below });
				cands.push({ x: rx, y: midY }, { x: lx, y: midY }, dir === "up" ? { x: cx, y: above } : { x: cx, y: below });
			}
			const half = size / 2 + m;
			const cost = (c: { x: number; y: number }) => {
				let sum = 0;
				for (const o of obstacles) {
					const w = Math.min(c.x + half, o.x + o.w) - Math.max(c.x - half, o.x);
					const h = Math.min(c.y + half, o.y + o.h) - Math.max(c.y - half, o.y);
					if (w > 0 && h > 0) sum += w * h;
				}
				return sum;
			};
			let best = cands[cands.length - 1];
			let bestCost = Infinity;
			for (const c of cands) {
				const k = cost(c);
				if (k < bestCost - 0.5) {
					best = c;
					bestCost = k;
				}
				if (k === 0) break;
			}
			spot = { dx: best.x - r.x, dy: best.y - r.y };
			if (this.spots.size > 16) this.spots.clear();
			if (key) this.spots.set(key, spot);
		}
		return { x: r.x + spot.dx, y: r.y + spot.dy };
	}

	/** «+» мельче, когда карта мельче: иначе на iPhone он ложится на соседние карточки */
	private handleSize(scale = this.scale): { size: number; gap: number } {
		return {
			size: Math.round(Math.max(26, Math.min(32, 44 * scale))),
			gap: Math.round(Math.max(4, Math.min(10, 14 * scale))),
		};
	}

	// ── выбор и правка ──

	private select(node: MapNode | null) {
		// лист узла — про выбранную карточку: выбрали другую — лист закрывается
		if (this.sheetFor && this.sheetFor.node !== node) this.closeSheet();
		this.selected = node;
		this.queueCamera();
		this.canvas.setSelected(node ? node.id : null);
		// фокус — это выбор: ветка выбранной карточки и путь к центру яркие, остальное бледнее
		this.canvas.setFocus(node && !node.isRoot ? node.id : null);
		this.updateChrome();
		this.queueThreads();
	}

	private startEdit(node: MapNode, o: { selectAll?: boolean; isNew?: boolean; snapshot?: MapDoc } = {}) {
		if (node.isRoot && this.doc.virtual) return;
		if (this.editing && this.editing !== node) this.commitEdit();
		// та же карточка, но её перерисовали (ушла на уровень глубже) — напечатанное остаётся
		const typed = this.editing === node && this.input.el ? this.input.value : null;
		const nodeEl = this.canvas.elementOf(node.id);
		const textEl = nodeEl?.querySelector(".mappa-text") as HTMLElement | null;
		if (!nodeEl || !textEl) return;
		this.editing = node;
		this.editIsNew = !!o.isNew;
		this.editSnapshot = o.snapshot ?? this.doc.clone();
		this.select(node);
		nodeEl.classList.add("is-editing");
		const multiline = node.isNote;
		this.input.attach(textEl, typed ?? editText(node, multiline), {
			placeholder: node.isRoot ? "Тема карты" : multiline ? "Пояснение" : "Мысль",
			multiline,
			selectAll: o.selectAll,
		});
		this.focusInput();
		this.input.select(!!o.selectAll);
		// в карточке теперь сырой текст вместо оформленного — она могла стать шире
		this.syncEditText();
		this.ensureVisible(node, true);
		this.updateChrome();
	}

	/** фокус в поле: сразу и ещё раз на touchend — так iOS точно покажет клавиатуру */
	private focusInput() {
		this.input.focus();
		const d = this.el.ownerDocument;
		const again = () => {
			d.removeEventListener("touchend", again, true);
			if (this.editing && !this.input.focused) {
				this.input.focus();
				this.input.caretToEnd();
			}
		};
		d.addEventListener("touchend", again, true);
		window.setTimeout(() => d.removeEventListener("touchend", again, true), 800);
	}

	/** печатают — карточка растёт сама; карту разложить заново, карточка стоит на месте экрана */
	private syncEditText() {
		const node = this.editing;
		if (!node) return;
		// поставленная рукой карточка растёт от родителя, а не в обе стороны: край к нему стоит на месте
		const side = node.pos && !node.free && node.parent ? this.canvas.inDirOf(node.id) : null;
		const s = side === "right" ? 1 : side === "left" ? -1 : 0;
		const w0 = s ? this.canvas.rectOf(node.id)?.w ?? null : null;
		this.keep(s ? node.parent : node, () => {
			this.canvas.relayoutNode(node.id);
			const w1 = w0 !== null ? this.canvas.rectOf(node.id)?.w ?? null : null;
			if (w0 !== null && w1 !== null && node.pos && Math.abs(w1 - w0) > 0.5) {
				// тот же объект, что у раскладки: она перечитает место без пересборки
				node.pos.x += (s * (w1 - w0)) / 2;
				this.canvas.relayout(false);
			}
		});
		// карточка доросла до края экрана — подвинуть карту, чтобы печатаемое было видно
		this.ensureVisible(node);
	}

	private commitEdit(): void {
		const node = this.editing;
		if (!node || this.committing) return;
		this.committing = true;
		try {
			const multiline = this.input.multiline;
			const raw = this.input.value;
			const { text: value, extra } = multiline ? splitNote(raw) : { text: raw.replace(/\s*\n\s*/g, " ").replace(/\s+$/, ""), extra: null };
			this.editing = null;
			this.input.detach();
			this.canvas.elementOf(node.id)?.classList.remove("is-editing");
			const snapshot = this.editSnapshot;
			this.editSnapshot = null;
			if (value.trim() === "" && this.editIsNew && node.parent && node.children.length === 0) {
				// пустая новая мысль исчезает, как пустой пункт в списке
				const parent = node.parent;
				const prev = parent.children[node.index - 1] ?? null;
				this.doc.remove(node);
				this.relayoutKeeping(prev ?? parent, true);
				this.select(prev ?? parent);
				this.ensureVisible(prev ?? parent);
				return;
			}
			if (value.trim() === "" && node.isRoot) {
				this.canvas.refreshNode(node);
				this.relayoutKeeping(node);
				if (this.editIsNew && snapshot) this.pushHistory(snapshot);
				return;
			}
			const extraChanged = extra !== null && !sameExtra(extra, node.extra);
			if (value !== node.text || extraChanged || this.editIsNew) {
				const textChanged = value !== node.text;
				if (snapshot) this.pushHistory(snapshot);
				node.text = value;
				if (extra !== null) node.extra = extra;
				this.canvas.refreshNode(node);
				this.relayoutKeeping(node);
				this.changed();
				// такая мысль уже есть в другом месте (1.4) — предложить двойника
				if (textChanged) this.checkSame(node);
			} else {
				this.canvas.refreshNode(node);
				this.relayoutKeeping(node);
			}
		} finally {
			this.committing = false;
			this.editIsNew = false;
			this.updateChrome();
		}
	}

	private stopEditing() {
		this.commitEdit();
		this.input.blur();
		this.viewport.focus({ preventScroll: true });
		if (this.selected) this.ensureVisible(this.selected);
	}

	private editSelected() {
		if (this.selected) this.startEdit(this.selected);
	}

	// ── двери: мысль, за которой отдельное древо ──

	/** куда ведёт дверь этой карточки ([[ссылка]]); null — не дверь */
	doorTarget(node: MapNode): string | null {
		return this.canvas.elementOf(node.id)?.dataset.door ?? null;
	}

	/** путь над картой: звенья — прошлые деревья и мысли, через которые пришли */
	setTrail(items: TrailItem[]) {
		const t = this.trailEl;
		while (t.firstChild) t.removeChild(t.firstChild);
		this.el.classList.toggle("has-trail", items.length > 0);
		items.forEach((item, i) => {
			const b = el(t.ownerDocument, "button", "mappa-crumb" + (item.tree ? " is-tree" : " is-via"), item.label || "…");
			b.type = "button";
			b.title = item.label;
			bindTap(b, () => this.host.onTrail?.(i));
			t.appendChild(b);
			t.appendChild(el(t.ownerDocument, "span", "mappa-crumb-sep", "›"));
		});
		// последнее звено пути и название — у правого края, если путь длинный
		t.scrollLeft = t.scrollWidth;
	}

	/** другие пути наверх (кроме того, что над картой): кнопка «+N», касание — список путей.
	 *  Путь — деревья сверху вниз; ↻ — путь замкнулся в круг (дальше не идём) */
	setRoutes(items: { labels: string[]; loop: boolean }[], onTap: (i: number) => void) {
		const box = this.entrancesEl;
		const d = box.ownerDocument;
		while (box.firstChild) box.removeChild(box.firstChild);
		box.classList.remove("is-open");
		box.style.display = items.length ? "" : "none";
		// «Выше» знает, есть ли куда
		if (!this.destroyed) this.updateChrome();
		if (!items.length) return;
		const n = items.length;
		const word = n % 10 === 1 && n % 100 !== 11 ? "путь" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "пути" : "путей";
		const toggle = el(d, "button", "mappa-entrance mappa-routes-btn", `+${n} ${word}`);
		toggle.type = "button";
		toggle.title = "Другие пути наверх";
		toggle.setAttribute("aria-expanded", "false");
		bindTap(toggle, () => {
			const open = !box.classList.contains("is-open");
			box.classList.toggle("is-open", open);
			toggle.setAttribute("aria-expanded", String(open));
		});
		box.appendChild(toggle);
		const list = el(d, "div", "mappa-routes");
		items.forEach((r, i) => {
			const text = (r.loop ? "↻ " : "") + r.labels.join(" › ");
			const b = el(d, "button", "mappa-entrance mappa-route" + (r.loop ? " is-loop" : ""), text);
			b.type = "button";
			b.title = r.loop ? `Путь по кругу: ${r.labels.join(" › ")}` : `Подняться: ${r.labels.join(" › ")}`;
			b.prepend(doorIcon(d, 12));
			bindTap(b, () => {
				box.classList.remove("is-open");
				onTap(i);
			});
			list.appendChild(b);
		});
		box.appendChild(list);
	}

	/** заметки в окнах поменялись (files — пересобрать: файлы появились или исчезли) */
	refreshWindows(files = false) {
		if (this.destroyed || !this.canvas.hasEmbeds()) return;
		if (files) this.refreshDoors();
		else this.canvas.refreshWindows();
	}

	/** двери могли появиться или исчезнуть (заметки создали, переименовали) — перерисовать карточки */
	refreshDoors() {
		if (this.destroyed || this.editing || this.gesture.kind !== "none") return;
		// заметку правят прямо в окне — карточки не строим заново, догоним после правки
		if (this.live) {
			this.doorsPending = true;
			return;
		}
		this.rebuildKeeping(this.selected ?? this.doc.root);
		// вложенное древо могло поменяться — приоткрытое строится заново
		this.peek.refresh();
		this.updateChrome();
	}

	private openDoor(node: MapNode) {
		const target = this.doorTarget(node);
		if (!target || !this.host.onOpenDoor || this.flying) return;
		this.flush();
		if (this.selected !== node) this.select(node);
		this.peek.settle();
		const view = !this.reduceMotion() && this.raiseGhost(node, target) ? this.ghostView() : null;
		if (!view) {
			this.dropGhost();
			return this.host.onOpenDoor(target, node);
		}
		// влёт: силуэт наливается в карту, остальное (и приоткрытое) бледнеет, камера летит в него
		this.flying = true;
		this.el.classList.add("is-flying");
		this.ghost!.el.classList.add("is-full");
		this.updateChrome();
		this.animateView(view, 440, () => {
			if (this.destroyed) return;
			this.host.onOpenDoor!(target, node);
		});
	}

	/** кнопка «В древо» / «Войти» */
	private treeAction() {
		const sel = this.selected;
		if (sel?.isRoot) return void this.attachTree();
		if (!sel || sel.isRoot) return;
		if (this.editing) this.commitEdit();
		if (!sel.parent) return;
		if (this.doorTarget(sel)) return this.openDoor(sel);
		void this.grow(sel);
	}

	/** «Вырастить в отдельное древо»: ветка уходит в свою заметку, карточка становится дверью */
	private async grow(node: MapNode) {
		if (!this.host.onGrow || this.growing || !plainText(node.text) || node.isNote) return;
		this.growing = true;
		this.updateChrome();
		const snapshot = this.doc.clone();
		const doc = this.doc;
		let res: { link: string; token: string } | null = null;
		try {
			res = await this.host.onGrow(node, doc);
		} catch (err) {
			console.error("Mappa: вырастить древо", err);
		} finally {
			this.growing = false;
		}
		if (!res) return this.updateChrome();
		// пока заметка создавалась, карту закрыли или карточку убрали — заметка не нужна
		if (this.destroyed || this.doc !== doc || !doc.find(node.id)) {
			this.host.onUndoGrow?.(res.token);
			if (!this.destroyed) this.updateChrome();
			return;
		}
		if (this.editing) this.commitEdit();
		node.text = res.link;
		// id ушёл с веткой в новое древо (там он у центра) — у двери своего нет
		node.bid = null;
		node.children = [];
		node.extra = [];
		node.tail = [];
		node.collapsed = false;
		// область — у всей ветки, а ветка ушла в новое древо (там она под центром)
		delete node.deco.area;
		this.pushHistory(snapshot, res.token);
		this.rebuildKeeping(node);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	// ── «рукой» (1.1): каждая ветка стоит, где поставили ──

	/** записать места всех веток карточки такими, какими они видны сейчас: потом никто не съедет */
	private pinKids(parent: MapNode) {
		const pc = this.canvas.centerOf(parent.id);
		if (!pc) return;
		for (const c of parent.children) {
			if (c.isNote || c.free || c.pos) continue;
			const cc = this.canvas.centerOf(c.id);
			if (!cc) continue;
			c.pos = { x: Math.round(cc.x - pc.x), y: Math.round(cc.y - pc.y) };
			if (parent.isRoot) c.side = null;
		}
	}

	/** пересобрать карту; новые и перенесённые ветки у «рукой» встают на свободное место рядом с соседями и там остаются */
	private rebuildSettled(): boolean {
		const ok = this.canvas.rebuild();
		if (ok && this.settleManual()) return this.canvas.rebuild();
		return ok;
	}

	/** ветки «рукой» без места: рядом с предыдущей соседкой той же стороны, не налезая на других; true — что-то поставили */
	private settleManual(): boolean {
		let any = false;
		const u = this.canvas.unit;
		for (const parent of this.doc.walk()) {
			if (parent.collapsed || this.canvas.arrOf(parent.id) !== "manual") continue;
			const loose = parent.children.filter((c) => !c.isNote && !c.free && !c.pos);
			if (!loose.length) continue;
			const pc = this.canvas.centerOf(parent.id);
			if (!pc) continue;
			// ни одна ещё не стоит рукой (после «Выровнять», из заметки): все — как видны сейчас
			if (!parent.children.some((c) => !c.isNote && !c.free && c.pos)) {
				this.pinKids(parent);
				any = true;
				continue;
			}
			// занято — все карточки карты, кроме ещё не поставленных веток этой карточки и того, что на них
			const skip = new Set<MapNode>();
			for (const c of loose) for (const n of this.subtree(c)) skip.add(n);
			const taken: Rect[] = [];
			for (const n of this.canvas.visibleNodes()) {
				if (n.isNote || skip.has(n)) continue;
				const b = this.canvas.blockOf(n.id);
				if (b) taken.push(b);
			}
			for (const c of loose) {
				const nb = this.canvas.blockOf(c.id);
				const cc = this.canvas.centerOf(c.id);
				if (!nb || !cc) continue;
				const d = this.canvas.dirOf(c.id) ?? "right";
				const side = this.canvas.sideOf(c.id);
				// предыдущая соседка той же стороны — от неё и ставим
				const i = parent.children.indexOf(c);
				const prev = parent.children
					.slice(0, i)
					.reverse()
					.find((p) => p.pos && !p.isNote && !p.free && (this.canvas.dirOf(p.id) ?? "right") === d && this.canvas.sideOf(p.id) === side);
				let box: Rect = { ...nb };
				const pr = prev ? this.canvas.blockOf(prev.id) : null;
				if (pr) {
					if (d === "down" || d === "up") box = { x: pr.x + pr.w + gapRow(c.depth, u), y: d === "down" ? pr.y : pr.y + pr.h - nb.h, w: nb.w, h: nb.h };
					else box = { x: d === "left" ? pr.x + pr.w - nb.w : pr.x, y: pr.y + pr.h + gapY(c.depth, u), w: nb.w, h: nb.h };
				}
				// не налезать на соседей: сдвигаем дальше в сторону ряда или столбика
				const gap = u * 0.5;
				for (let k = 0; k < 60; k++) {
					const hit = taken.find((t) => box.x < t.x + t.w + gap && t.x < box.x + box.w + gap && box.y < t.y + t.h + gap && t.y < box.y + box.h + gap);
					if (!hit) break;
					if (d === "down" || d === "up") box.x = hit.x + hit.w + gap + 0.5;
					else box.y = hit.y + hit.h + gap + 0.5;
				}
				taken.push(box);
				// середина карточки: блок без пояснений под ней
				const r = this.canvas.rectOf(c.id)!;
				const ccx = box.x + box.w / 2;
				const ccy = box.y + r.h / 2;
				c.pos = { x: Math.round(ccx - pc.x), y: Math.round(ccy - pc.y) };
				if (parent.isRoot) c.side = null;
				any = true;
			}
		}
		return any;
	}

	/** «Структура» → как стоят ветки карточки: по порядку, в обе стороны, линией времени, рукой.
	 *  Включили «рукой» — все ветки под ней записывают свои места, ничего не прыгает; выключили — места стираются */
	private setKids(node: MapNode, kids: Kids) {
		if (node.isNote) return;
		if (this.editing) this.commitEdit();
		const snapshot = this.doc.clone();
		const wasManual = new Set<MapNode>();
		for (const n of this.subtree(node)) if (this.canvas.arrOf(n.id) === "manual") wasManual.add(n);
		const inherited = node.parent ? this.inheritedKids(node.parent) : "auto";
		if (kids === "auto" && inherited !== "manual") delete node.deco.kids;
		else if (kids === "both" && node.isRoot) delete node.deco.kids;
		else node.deco.kids = kids;
		if (node.isRoot && node.parent === null && kids === "auto") delete node.deco.kids;
		// не ось — настройки оси и стороны веток больше ни к чему
		if (kids !== "timeline" && kids !== "fishbone") {
			delete node.deco.axis;
			for (const c of node.children) delete c.deco.lane;
		}
		this.canvas.rebuild();
		const nowManual = new Set<MapNode>();
		for (const n of this.subtree(node)) if (this.canvas.arrOf(n.id) === "manual") nowManual.add(n);
		// стали «рукой» — записать места как видны; перестали — стереть, пусть встанут по порядку
		for (const n of wasManual) if (!nowManual.has(n)) for (const c of n.children) if (!c.free && !c.isNote) c.pos = null;
		this.canvas.rebuild();
		for (const n of nowManual) if (!wasManual.has(n)) this.pinKids(n);
		this.pushHistory(snapshot);
		this.rebuildKeeping(node);
		this.select(node);
		this.ensureVisible(node);
		const names: Record<Kids, string> = {
			auto: "Ветки по порядку",
			both: "Ветки в обе стороны",
			timeline: "Линия времени: ветки по очереди над осью и под ней",
			fishbone: "Рыбья кость: хребет, ветки на рёбрах парами — над ним и под ним",
			table: "Таблица: ветки — столбцами, их ветки — строками",
			manual: "Рукой: каждая ветка стоит, где поставишь, соседи не сдвигаются",
		};
		this.flash(names[kids]);
		this.changed();
	}

	/** «рукой» или «по порядку» сверху: что наследуют ветки карточки, если у них не записано своё */
	private inheritedKids(node: MapNode): Kids {
		for (let n: MapNode | null = node; n; n = n.parent) {
			const k = n.deco.kids;
			if (k === "manual" || k === "auto") return k;
		}
		return "auto";
	}

	private subtree(node: MapNode): MapNode[] {
		const out: MapNode[] = [];
		const walk = (n: MapNode) => {
			out.push(n);
			n.children.forEach(walk);
		};
		walk(node);
		return out;
	}

	// ── стороны веток первого уровня ──

	/** записать стороны всех веток первого уровня такими, какими они видны сейчас — чтобы ничего не перепрыгнуло */
	private freezeRootSides() {
		for (const c of this.doc.root.children) {
			if (c.pos || c.free || (c.dir && c.dir !== "right" && c.dir !== "left")) continue;
			const s = this.canvas.sideOf(c.id);
			c.side = s === -1 ? -1 : 1;
		}
	}

	/** ветки карточки — одна череда (1.1–1.2): вдоль оси линии времени и рыбьей кости, столбцы таблицы, строки ячейки.
	 *  by — по какой оси порядок, s — в какую сторону; null — ветки стоят группами по сторонам */
	private seqOf(parent: MapNode): { by: "x" | "y"; s: 1 | -1; hint: string } | null {
		if (this.canvas.isCellHost(parent.id)) return { by: "y", s: 1, hint: "Встанет строкой в ячейку сюда" };
		const arr = this.canvas.arrOf(parent.id);
		if (arr === "timeline" || arr === "fishbone") {
			const ax = this.canvas.axisOf(parent.id);
			return { by: ax?.vert ? "y" : "x", s: ax?.s ?? 1, hint: arr === "timeline" ? "Встанет на линию времени сюда" : "Встанет на хребет сюда" };
		}
		if (arr === "table") return { by: "x", s: 1, hint: "Встанет столбцом таблицы сюда" };
		return null;
	}

	/** ветка стоит на оси линии времени или рыбьей кости — не свободная, не рукой, не пояснение */
	private onAxis(n: MapNode): boolean {
		if (!n.parent || n.isNote || n.free || n.pos) return false;
		const arr = this.canvas.arrOf(n.parent.id);
		return arr === "timeline" || arr === "fishbone";
	}

	/** палец задержался на соседе по оси: через полсекунды отпущенная карточка станет его веткой */
	private dwell: { id: number; ready: boolean; timer: number } | null = null;
	private lastDrag: { x: number; y: number } | null = null;
	private holdOver(id: number | null) {
		if (this.dwell?.id === id) return;
		if (this.dwell) window.clearTimeout(this.dwell.timer);
		this.dwell = null;
		if (!id) return;
		const d = {
			id,
			ready: false,
			timer: window.setTimeout(() => {
				if (this.dwell !== d) return;
				d.ready = true;
				// палец стоит — пересчитать, что будет, если отпустить
				if (this.gesture.kind === "drag" && this.lastDrag) this.moveDrag(this.lastDrag.x, this.lastDrag.y);
			}, 550),
		};
		this.dwell = d;
	}

	/** у линии времени и рыбьей кости (1.3): с какой стороны оси точка — первой (над, слева) или второй; null — не ось */
	private axisSide(parent: MapNode, x: number, y: number): Lane | null {
		const arr = this.canvas.arrOf(parent.id);
		if (arr !== "timeline" && arr !== "fishbone") return null;
		const ax = this.canvas.axisOf(parent.id);
		if (!ax) return null;
		return (ax.vert ? x < ax.x0 : y < ax.y) ? "first" : "second";
	}

	/** записать стороны оси всем веткам такими, какими они видны: дальше переставляешь одну — остальные не перескакивают */
	private freezeLanes(parent: MapNode) {
		for (const c of parent.children) {
			if (c.isNote || c.free || c.pos || c.deco.lane) continue;
			const l = this.canvas.laneOf(c.id);
			if (l) c.deco.lane = l < 0 ? "first" : "second";
		}
	}

	/** «Структура» → ось (1.3): куда идёт, все ветки на одной стороне или по очереди, шаг. «По очереди» и «все на
	 *  одной стороне» стирают записанные стороны веток — иначе кнопка ничего бы не меняла */
	private setAxis(node: MapNode, patch: { dir?: AxisOpts["dir"] | null; side?: Lane | null; step?: AxisOpts["step"] | null }) {
		if (this.editing) this.commitEdit();
		const snapshot = this.doc.clone();
		const a: AxisOpts = { ...(node.deco.axis ?? {}) };
		if (patch.dir !== undefined) {
			if (patch.dir === null) delete a.dir;
			else a.dir = patch.dir;
		}
		if (patch.side !== undefined) {
			if (patch.side === null) delete a.side;
			else a.side = patch.side;
			for (const c of node.children) delete c.deco.lane;
		}
		if (patch.step !== undefined) {
			if (patch.step === null) delete a.step;
			else a.step = patch.step;
		}
		if (Object.keys(a).length) node.deco.axis = a;
		else delete node.deco.axis;
		this.pushHistory(snapshot);
		this.rebuildKeeping(node);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	/** ветку — на другую сторону оси (1.3); соседи остаются, где были */
	private setLane(node: MapNode, lane: Lane) {
		const parent = node.parent;
		if (!parent) return;
		if (this.editing) this.commitEdit();
		const snapshot = this.doc.clone();
		this.freezeLanes(parent);
		node.deco.lane = lane;
		this.pushHistory(snapshot);
		this.rebuildKeeping(parent);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	/** поставить карточку в списке среди соседей своей группы (сторона, ряд, столбик) — там, где её отпустили */
	private placeAmong(parent: MapNode, node: MapNode, x: number, y: number) {
		const i = parent.children.indexOf(node);
		if (i >= 0) parent.children.splice(i, 1);
		// линия времени, рыбья кость, таблица, ячейка: все ветки — одна череда
		const seq = this.seqOf(parent);
		const groupOf = (n: MapNode): string => {
			if (n.free) return "free";
			if (seq) return n.pos ? "pos" : "line";
			if (n.dir && (n.dir !== "right" && n.dir !== "left" || !parent.isRoot)) return n.dir;
			if (!parent.isRoot) return "same";
			if (n.pos) return n.pos.x < 0 ? "left" : "right";
			return (n.side ?? this.canvas.sideOf(n.id)) === -1 ? "left" : "right";
		};
		const mine = groupOf(node);
		const byX = seq ? seq.by === "x" : mine === "down" || mine === "up";
		const k = seq ? seq.s : 1;
		const at = (byX ? x : y) * k;
		const same = parent.children.filter((c) => groupOf(c) === mine);
		const after = same.find((c) => {
			const cc = this.canvas.centerOf(c.id);
			return (cc ? (byX ? cc.x : cc.y) * k : Infinity) > at;
		});
		let index: number;
		if (after) index = parent.children.indexOf(after);
		else if (same.length) index = parent.children.indexOf(same[same.length - 1]) + 1;
		else index = parent.isRoot && mine === "right" ? 0 : parent.children.length;
		parent.children.splice(index, 0, node);
		node.parent = parent;
		node.blankBefore = 0;
		if (parent.children[0]) parent.children[0].blankBefore = 0;
	}

	/** «Ветвление» → «Вниз» и другие: ветка встаёт на ровное место в этой стороне, древо под ней — туда же */
	private setDirection(node: MapNode, dir: Dir) {
		if (node.isRoot || node.isNote || !node.parent) return;
		if (this.editing) this.commitEdit();
		const snapshot = this.doc.clone();
		const parent = node.parent;
		if (node.free) {
			node.dir = dir === "right" ? null : dir;
		} else {
			if (parent.isRoot) this.freezeRootSides();
			// у «рукой» карточка остаётся на месте — поворачиваются только её ветки
			if (this.canvas.arrOf(parent.id) !== "manual") node.pos = null;
			// место в списке не меняется: ветки встают по группам сами, цвета веток остаются
			this.setDirFor(node, parent, dir, dir === "left" ? -1 : 1);
		}
		this.pushHistory(snapshot);
		// на месте остаётся родитель: ветка переезжает на новую сторону у него на глазах
		this.rebuildKeeping(node.free ? node : parent);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	/** «Отвязать»: карточка со всем, что на ней, — свободным блоком на том же месте */
	private detach(node: MapNode) {
		if (node.isRoot || node.isNote || node.free || !node.parent) return;
		if (this.editing) this.commitEdit();
		const c = this.canvas.centerOf(node.id);
		const rc = this.canvas.centerOf(this.doc.root.id);
		if (!c || !rc) return;
		const snapshot = this.doc.clone();
		if (node.parent.isRoot) this.freezeRootSides();
		const dir = this.canvas.dirOf(node.id);
		this.doc.move(node, this.doc.root, this.doc.root.children.length);
		node.free = true;
		node.side = null;
		node.pos = { x: Math.round(c.x - rc.x), y: Math.round(c.y - rc.y) };
		// древо под блоком растёт, как росло
		node.dir = dir && dir !== "right" ? dir : null;
		this.pushHistory(snapshot);
		this.rebuildHolding(node);
		this.select(node);
		this.flash("Свободный блок: тяни куда угодно, на карточку — станет её веткой");
		this.changed();
	}

	/** свободный блок — снова ветка центра, с той стороны, где стоит */
	private attach(node: MapNode) {
		if (!node.free) return;
		if (this.editing) this.commitEdit();
		const snapshot = this.doc.clone();
		this.freezeRootSides();
		const x = node.pos?.x ?? 1;
		node.free = false;
		node.pos = null;
		if (!node.dir || node.dir === "right" || node.dir === "left") {
			node.dir = null;
			node.side = x < 0 ? -1 : 1;
		}
		this.pushHistory(snapshot);
		this.rebuildKeeping(this.doc.root);
		this.select(node);
		this.ensureVisible(node);
		this.changed();
	}

	/** пересобрать карту, а карточку оставить серединой на том же месте экрана */
	private rebuildHolding(node: MapNode) {
		const r0 = this.screenRect(node);
		this.rebuildKeeping(null);
		const r1 = this.screenRect(node);
		if (r0 && r1) {
			this.tx += r0.x + r0.w / 2 - (r1.x + r1.w / 2);
			this.ty += r0.y + r0.h / 2 - (r1.y + r1.h / 2);
			this.applyTransform();
		}
	}

	/** записать, куда растёт перенесённая ветка: у центра вправо и влево — стороной, иначе — направлением.
	 *  Если оно совпадает с тем, как ветки родителя растут сами, — ничего не пишется */
	private setDirFor(node: MapNode, parent: MapNode, dir: Dir | null, side: 1 | -1) {
		if (parent.isRoot) {
			if (dir && dir !== "right" && dir !== "left") {
				node.dir = dir;
				node.side = null;
			} else {
				node.dir = null;
				node.side = node.pos ? null : dir ? (dir === "left" ? -1 : 1) : side;
			}
			return;
		}
		node.side = null;
		const pd = this.canvas.dirOf(parent.id) ?? "right";
		node.dir = dir && dir !== pd && BACK[pd] !== dir ? dir : null;
	}

	private sideWithFewer(): 1 | -1 {
		let r = 0;
		let l = 0;
		for (const c of this.doc.root.children) {
			if (c.free || (c.dir && c.dir !== "right" && c.dir !== "left")) continue;
			const s = c.pos ? (c.pos.x < 0 ? -1 : 1) : this.canvas.sideOf(c.id);
			if (s === -1) l++;
			else r++;
		}
		return l < r ? -1 : 1;
	}

	// ── новые мысли ──

	/** пустая новая мысль, которую ещё не начали печатать */
	private editingBlankNew(): MapNode | null {
		const cur = this.editing;
		return cur && this.editIsNew && this.input.el && this.input.value.trim() === "" ? cur : null;
	}

	private addChild(parentArg?: MapNode, side?: 1 | -1) {
		if ((parentArg ?? this.selected)?.isNote && !this.editing) return;
		const blank = this.editingBlankNew();
		if (blank && !parentArg) {
			// как Tab в списке: пустая новая мысль уходит на уровень глубже
			if (blank.parent && !blank.parent.isRoot && this.doc.indent(blank)) {
				this.rebuildKeeping(blank.parent);
				this.startEdit(blank, { isNew: true, snapshot: this.editSnapshot ?? undefined });
			}
			return;
		}
		this.commitEdit();
		const parent = parentArg ?? this.selected ?? this.doc.root;
		if (parent.isNote) return;
		const snapshot = this.doc.clone();
		let n: MapNode;
		if (parent.isRoot) {
			const s = side ?? this.sideWithFewer();
			this.freezeRootSides();
			n = this.doc.addChild(parent);
			n.side = s;
		} else {
			n = this.doc.addChild(parent);
		}
		this.rebuildKeeping(parent);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private addSibling() {
		if (this.editingBlankNew()) return;
		this.commitEdit();
		const ref = this.selected ?? this.doc.root;
		if (ref.isRoot) return this.addChild(ref);
		const snapshot = this.doc.clone();
		if (ref.parent?.isRoot) this.freezeRootSides();
		const n = this.doc.addSiblingAfter(ref);
		if (ref.free) {
			// у свободного блока «рядом» — ещё один свободный, под ним
			n.free = true;
			n.side = null;
			const c = this.canvas.centerOf(ref.id);
			const rc = this.canvas.centerOf(this.doc.root.id);
			const b = this.canvas.blockOf(ref.id);
			const r = this.canvas.rectOf(ref.id);
			if (c && rc && b && r) n.pos = { x: Math.round(c.x - rc.x), y: Math.round(b.y + b.h - rc.y + 24 + r.h / 2) };
		} else if (ref.parent?.isRoot) n.side = ref.pos ? (ref.pos.x < 0 ? -1 : 1) : ref.side ?? 1;
		this.rebuildKeeping(ref);
		this.startEdit(n, { isNew: true, snapshot });
	}

	// ── оформление ──

	private toggleFormat() {
		if (!this.format.visible && this.isChapter(this.selected)) {
			this.flash("Глава — заголовок конспекта: оформлять можно пункты под ней");
			return;
		}
		if (this.editing) this.stopEditing();
		if (!this.format.visible) this.closeSheet();
		this.format.show(!this.format.visible);
		this.updateChrome();
		// панель отняла высоту у карты — выбранная карточка должна остаться видна
		window.requestAnimationFrame(() => {
			if (this.destroyed) return;
			this.applyTransform();
			if (this.selected) this.ensureVisible(this.selected);
		});
	}

	/** оформить выбранную карточку (или стили карты): одним шагом отмены */
	private applyFormat(fn: (doc: MapDoc, node: MapNode) => boolean | void, target?: MapNode) {
		if (this.editing) this.commitEdit();
		// target — карточка, у которой начали набирать подпись, а потом коснулись другой
		const node = target && this.doc.find(target.id) === target ? target : this.selected;
		if (!node || (node.isRoot && this.doc.virtual)) return;
		const snapshot = this.doc.clone();
		if (fn(this.doc, node) === false) return;
		this.pushHistory(snapshot);
		const sel = this.selected;
		this.rebuildKeeping(sel ?? node);
		this.select(sel ?? node);
		if (sel === node) this.ensureVisible(node);
		this.changed();
	}

	/** «＋ Пояснение»: наклейка у выбранной карточки, сразу печатать */
	private addNote() {
		this.commitEdit();
		const parent = this.selected;
		if (!parent || parent.isNote || (parent.isRoot && this.doc.virtual)) return;
		const snapshot = this.doc.clone();
		// пояснения — первыми в списке под мыслью: так они и в тексте рядом с ней
		const at = parent.children.findIndex((c) => !c.isNote);
		const n = this.doc.addChild(parent, at < 0 ? parent.children.length : at);
		n.deco.note = "open";
		this.rebuildKeeping(parent);
		this.startEdit(n, { isNew: true, snapshot });
	}

	/** «i» у карточки — показать её свёрнутые пояснения; «i» у пояснения — свернуть его */
	private setNotesFolded(nodes: MapNode[], folded: boolean) {
		if (!nodes.length) return;
		this.commitEdit();
		const snapshot = this.doc.clone();
		for (const n of nodes) n.deco.note = folded ? "folded" : "open";
		this.pushHistory(snapshot);
		const anchor = nodes[0].parent ?? this.doc.root;
		this.rebuildKeeping(anchor);
		this.select(folded ? anchor : nodes[0]);
		this.changed();
	}

	/** двойное касание пустого места: новая карточка ровно там */
	private addAt(stageX: number, stageY: number) {
		this.commitEdit();
		const root = this.doc.root;
		const rc = this.canvas.centerOf(root.id);
		if (!rc) return;
		const snapshot = this.doc.clone();
		// свободный блок: ни с чем не связан, стоит там, где коснулись
		const n = this.doc.addChild(root);
		n.free = true;
		n.pos = { x: Math.round(stageX - rc.x), y: Math.round(stageY - rc.y) };
		n.side = null;
		this.rebuildKeeping(root);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private removeSelected() {
		const node = this.selected;
		if (!node || !node.parent) return;
		if (this.editing) {
			this.commitEdit();
			if (!node.parent) return;
		}
		const parent = node.parent;
		const i = node.index;
		this.input.blur();
		this.pushHistory(this.doc.clone());
		// остальные ветки остаются на своих сторонах — ничего не перепрыгивает
		if (parent.isRoot) this.freezeRootSides();
		this.doc.remove(node);
		const next = parent.children[i - 1] ?? parent.children[i] ?? parent;
		this.rebuildKeeping(next);
		this.select(next);
		this.changed();
	}

	private toggleFold(node: MapNode) {
		// сворачивается и то, что видно из других мест мысли (1.4)
		if (!node.children.length && !this.awayOf(node)?.length) return;
		this.commitEdit();
		node.collapsed = !node.collapsed;
		if (node.collapsed && this.selected && node.isAncestorOf(this.selected)) this.select(node);
		this.rebuildKeeping(node);
	}

	/** «Выровнять»: карточки на свои места, ветки поровну справа и слева, вся карта на экране */
	private alignAndFit() {
		this.commitEdit();
		this.catchUp();
		if (this.doc.needsTidy()) {
			this.pushHistory(this.doc.clone());
			this.doc.tidy();
			// у «рукой» выровненное сразу встаёт на свои места: дальше двигаешь — соседи не съезжают
			this.rebuildSettled();
			this.changed();
		}
		this.fit(false);
		this.flash("Выровнено: ветки поровну, вся карта на экране");
	}

	private pushHistory(snapshot: MapDoc, grown?: string, merged?: HistoryEntry["merged"]) {
		this.history.push({ doc: snapshot, grown, merged });
		if (this.history.length > HISTORY_LIMIT) this.history.shift();
		this.future = [];
	}

	/** «Вернуть» отменённое (⇧⌘Z). «В древо» и «Влить» не возвращаются: у них заметки уже ушли или вернулись */
	private redo() {
		if (this.merging || this.editing) return;
		const next = this.future.pop();
		if (!next) return this.flash("Возвращать нечего");
		this.history.push({ doc: this.doc.clone() });
		if (this.history.length > HISTORY_LIMIT) this.history.shift();
		carryIds(this.doc, next);
		this.restore(next, true);
	}

	private undo() {
		// пока древо вливается, отменять нечего: запись и уборка идут по порядку
		if (this.merging) return;
		const node = this.editing;
		if (node) {
			const wasNew = this.editIsNew;
			const snap = this.editSnapshot;
			const typed = this.input.value !== editText(node, this.input.multiline);
			this.editing = null;
			this.editIsNew = false;
			this.editSnapshot = null;
			this.input.blur();
			this.input.detach();
			if (wasNew && snap) return this.restore(snap, false);
			this.canvas.elementOf(node.id)?.classList.remove("is-editing");
			this.canvas.refreshNode(node);
			this.relayoutKeeping(node);
			// сначала отменяется то, что напечатано сейчас
			if (typed) return this.updateChrome();
		}
		const prev = this.history.pop();
		if (!prev) return this.updateChrome();
		// отменённое можно вернуть (⇧⌘Z) — кроме «В древо» и «Влить»: там двигались заметки
		if (prev.grown || prev.merged) this.future = [];
		else this.future.push(this.doc.clone());
		// id, раз поставленный, отмена не снимает: на него уже ведут ссылки. Кроме тех, что вернутся во вложенное древо
		carryIds(this.doc, prev.doc, prev.merged?.ids);
		this.restore(prev.doc, true);
		if (prev.grown) this.host.onUndoGrow?.(prev.grown);
		if (prev.merged) this.host.onUndoMerge?.(prev.merged.token);
	}

	private restore(snapshot: MapDoc, wasWritten: boolean) {
		const selId = this.selected?.id ?? null;
		const before = this.anchorPoint(this.doc.root);
		this.doc = snapshot;
		this.canvas.setDoc(this.doc);
		this.holdAt(this.doc.root, before);
		const sel = (selId !== null && this.doc.find(selId)) || this.doc.root;
		this.applyTransform();
		this.select(sel);
		this.ensureVisible(sel);
		if (wasWritten) this.changed();
		else this.updateChrome();
	}

	private changed() {
		this.changes++;
		this.updateChrome();
		this.host.onChange(this.committedDoc());
	}

	private done() {
		this.flush();
		this.host.onDone();
	}

	private showText() {
		this.flush();
		this.host.onShowText?.();
	}

	// ── раскладка с привязкой: карточка остаётся на месте экрана ──

	/** блок карточки (с пояснениями) на экране */
	private screenBlock(node: MapNode): Rect | null {
		const r = this.canvas.blockOf(node.id) ?? this.canvas.rectOf(node.id);
		if (!r) return null;
		return { x: this.tx + r.x * this.scale, y: this.ty + r.y * this.scale, w: r.w * this.scale, h: r.h * this.scale };
	}

	private screenRect(node: MapNode): Rect | null {
		const r = this.canvas.rectOf(node.id);
		if (!r) return null;
		return { x: this.tx + r.x * this.scale, y: this.ty + r.y * this.scale, w: r.w * this.scale, h: r.h * this.scale };
	}

	/** точка, за которую карточка держится на экране, пока карта перестраивается.
	 *  Ветка — за край к родителю и верх: справа растёт вправо и вниз, слева — влево и вниз.
	 *  Центр и поставленная рукой — за середину: они стоят серединой. */
	private anchorPoint(node: MapNode): { x: number; y: number } | null {
		const r = this.screenRect(node);
		if (!r) return null;
		if (node.isRoot || node.pos) return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
		return { x: this.canvas.sideOf(node.id) === -1 ? r.x + r.w : r.x, y: r.y };
	}

	/** сдвинуть вид так, чтобы карточка осталась на месте экрана */
	private holdAt(anchor: MapNode, before: { x: number; y: number } | null) {
		const after = before ? this.anchorPoint(anchor) : null;
		if (before && after) {
			this.tx += before.x - after.x;
			this.ty += before.y - after.y;
		}
	}

	private keep(anchor: MapNode | null, fn: () => void) {
		const before = anchor ? this.anchorPoint(anchor) : null;
		fn();
		// карточки могли сдвинуться — место «+» искать заново
		this.spots.clear();
		if (anchor) this.holdAt(anchor, before);
		this.applyTransform();
	}

	/** выполнить fn и оставить карточку на её месте экрана, сдвинув ещё на by (экранные px).
	 *  На ходу «+» не ищем место заново — это самое дорогое на большой карте; у двери он и так спрятан (см. peekRest) */
	private holdWhile(node: MapNode, fn: () => void, by: Pt | null) {
		const at = this.anchorPoint(node);
		const before = at && by ? { x: at.x + by.x, y: at.y + by.y } : at;
		fn();
		this.holdAt(node, before);
		if (this.canvas.needsCatchUp()) this.catchUp();
		this.canvas.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
	}

	/** приоткрытое улеглось: «+» встаёт на место, у раскрытой двери он спрятан */
	private peekRest() {
		if (this.destroyed) return;
		this.syncPeekClass();
		this.spots.clear();
		this.placeHandles();
		// приоткрытое встало — панель у выбранного не должна лечь на него
		this.placeSelbar();
	}

	private syncPeekClass() {
		this.el.classList.toggle("is-peeking", this.peek.active());
	}

	/** на сколько экранных px сдвинуть карту, чтобы дверь и приоткрытое рядом с ней были видны (box — от угла двери) */
	private revealShift(door: MapNode, box: Rect): Pt {
		const r = this.screenRect(door);
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (!r || !vw || !vh) return { x: 0, y: 0 };
		const k = this.scale;
		const left = this.canvas.sideOf(door.id) === -1;
		// «+» стоит у двери со стороны ветвей
		const { size, gap } = this.handleSize();
		const out = size + gap;
		const door0 = { x: left ? r.x - out : r.x, y: r.y, w: r.w + out, h: r.h };
		const peek = { x: r.x + box.x * k, y: r.y + box.y * k, w: box.w * k, h: box.h * k };
		const x0 = Math.min(door0.x, peek.x);
		const x1 = Math.max(door0.x + door0.w, peek.x + peek.w);
		const y0 = Math.min(door0.y, peek.y);
		const y1 = Math.max(door0.y + door0.h, peek.y + peek.h);
		const pad = 16;
		// внизу подсказка и «Задачи» — чуть больше места
		const bottom = 40;
		let dx = 0;
		let dy = 0;
		if (x1 - x0 <= vw - 2 * pad) dx = x0 < pad ? pad - x0 : x1 > vw - pad ? vw - pad - x1 : 0;
		// вместе не влезают — дверь у края, приоткрытое во всю ширину
		else dx = left ? vw - pad - x1 : pad - x0;
		if (y1 - y0 <= vh - pad - bottom) dy = y0 < pad ? pad - y0 : y1 > vh - bottom ? vh - bottom - y1 : 0;
		else dy = door0.y < pad ? pad - door0.y : door0.y + door0.h > vh - bottom ? vh - bottom - (door0.y + door0.h) : 0;
		return { x: Math.round(dx), y: Math.round(dy) };
	}

	private rebuildKeeping(anchor: MapNode | null) {
		// карточки строятся заново — окно с правкой тоже: правка заканчивается (записав текст)
		this.stopLive();
		this.keep(anchor, () => this.rebuildSettled());
		this.canvas.setSelected(this.selected?.id ?? null);
		this.placeHandles();
	}

	private relayoutKeeping(anchor: MapNode | null, rebuild = false) {
		if (rebuild) this.stopLive();
		this.keep(anchor, () => (rebuild ? this.canvas.rebuild() : this.canvas.relayout()));
		this.placeHandles();
	}

	// ── вид ──

	/** масштаб, при котором вся карта на экране */
	private fitScale(): number {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (!vw || !vh || !this.canvas.width || !this.canvas.height) return this.scale;
		return Math.max(MIN_SCALE, Math.min(1, (vw - 32) / this.canvas.width, (vh - 32) / this.canvas.height));
	}

	private whyEl: HTMLButtonElement | null = null;
	private whyGo: (() => void) | null = null;

	private offerEl: HTMLElement | null = null;

	/** «Такая мысль уже есть» (1.4): кнопка «сделать двойником» и «✕» над подсказкой */
	private renderOffer() {
		const o = this.offer && this.doc.find(this.offer.node.id) && this.gesture.kind !== "drag" ? this.offer : null;
		if (!o) {
			this.offerEl?.remove();
			this.offerEl = null;
			return;
		}
		const d = this.el.ownerDocument;
		if (!this.offerEl) {
			const box = el(d, "div", "mappa-offer");
			box.addEventListener("pointerdown", (e) => e.stopPropagation());
			const yes = el(d, "button", "mappa-btn mappa-offer-yes");
			yes.type = "button";
			bindTap(yes, () => void this.acceptOffer());
			const no = el(d, "button", "mappa-btn mappa-offer-no", "✕");
			no.type = "button";
			no.setAttribute("aria-label", "Не надо — это другая мысль");
			no.title = "Не надо — это другая мысль";
			bindTap(no, () => this.dropOffer(true));
			box.append(yes, no);
			this.viewport.appendChild(box);
			this.offerEl = box;
		}
		const yes = this.offerEl.querySelector(".mappa-offer-yes") as HTMLElement;
		const text = `«${o.same.label}» уже есть: ${o.same.where} — сделать двойником`;
		if (yes.textContent !== text) yes.textContent = text;
		yes.title = "Эта карточка станет двойником той мысли: одна мысль в двух местах, свои ветки останутся";
	}

	/** связь выбранной мысли с узлом другого древа — кнопка над подсказкой; выбранная ветка другого места — туда */
	private renderWhy(sel: MapNode | null) {
		this.renderOffer();
		const away = this.awayPick !== null ? this.canvas.awayAt(this.awayPick) : null;
		const link =
			this.offer || this.editing || this.gesture.kind === "drag"
				? null
				: away
					? { label: `туда: ${away.group.tag.replace(/^› /, "")}`, go: () => away.group.go(away.group.pathOf(away.node)) }
					: sel
						? (this.host.linkOf?.(sel) ?? null)
						: null;
		if (!link) {
			this.whyEl?.remove();
			this.whyEl = null;
			return;
		}
		if (!this.whyEl) {
			this.whyEl = el(this.el.ownerDocument, "button", "mappa-btn mappa-why");
			this.whyEl.type = "button";
			bindTap(this.whyEl, () => this.whyGo?.());
			this.viewport.appendChild(this.whyEl);
		}
		const b = this.whyEl;
		const text = `→ ${link.label}`;
		if (b.textContent !== text) b.textContent = text;
		b.title = `Перейти: ${link.label}`;
		this.whyGo = () => {
			if (this.flying) return;
			this.flush();
			if (away) {
				this.awayPick = null;
				this.markAway();
			}
			link.go();
		};
	}

	private applyTransform() {
		// предохранитель: если карту не успели догнать, то любое движение (щипок, сдвиг) ставит всё на места
		if (this.canvas.needsCatchUp()) this.catchUp();
		this.canvas.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
		this.placeHandles();
		this.placeSelbar();
		this.queueThreads();
		this.queueCamera();
	}

	/** размер вида, каким он был в последний раз на странице: вкладку закрывают — вид уже не на ней (размер 0) */
	private lastVp = { w: 0, h: 0 };

	// ── нити (0.6.4) ──

	/** перерисовать нити в следующем кадре (карта сдвинулась, карточки встали, выбор поменялся) */
	private queueThreads() {
		if (!this.threads || this.threadsRaf !== null || this.destroyed) return;
		this.threadsRaf = requestAnimationFrame(() => {
			this.threadsRaf = null;
			this.drawThreads();
		});
	}

	private drawThreads() {
		const t = this.threads;
		if (!t || this.destroyed) return;
		if (this.threadsDirty && this.host.threadsOf) {
			this.threadsDirty = false;
			t.setData(this.host.threadsOf(this.doc));
		}
		t.draw();
		const b = this.threadsBtn;
		if (b) {
			b.style.display = t.has ? "" : "none";
			const mode = this.host.threadMode?.() ?? "quiet";
			b.textContent = `✦ Связи: ${THREAD_MODE_LABEL[mode]}`;
			b.title = "Нити между мыслями: тихо, ярко или спрятать";
		}
	}

	/** «Связи»: тихо → ярко → спрятать */
	private cycleThreadMode() {
		const cur = this.host.threadMode?.() ?? "quiet";
		const next = THREAD_MODES[(THREAD_MODES.indexOf(cur) + 1) % THREAD_MODES.length];
		this.host.setThreadMode?.(next);
		this.threads?.setMode(next);
		this.drawThreads();
	}

	/** в хранилище поменялись нити или подлинники двойников — пересчитать */
	refreshThreads() {
		if (this.destroyed) return;
		// мысли в нескольких местах (1.4): где-то появился двойник, поменялись ветки подлинника — перестроить
		if (this.host.placesOf) {
			let next = "";
			try {
				next = placesSignature(this.host.placesOf(this.doc));
			} catch {
				next = this.placesSig;
			}
			if (next !== this.placesSig) return this.refreshDoors();
		}
		let echo = false;
		for (const n of this.doc.walk()) {
			if (this.canvas.elementOf(n.id)?.dataset.echo) {
				echo = true;
				break;
			}
		}
		if (echo) return this.refreshDoors();
		this.threadsDirty = true;
		this.queueThreads();
	}

	/** вся карта на экране; first — при открытии: не мельче читаемого, центр карты посередине */
	fit(first: boolean) {
		// показать всё — уже не «как оставили»
		if (!first) this.cameraHold = null;
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const w = this.canvas.width;
		const h = this.canvas.height;
		if (!vw || !vh || !w || !h) return;
		const pad = 16;
		const scaleFor = (bw: number) => Math.min(1, (vw - pad * 2) / bw, (vh - pad * 2) / h);
		// в кадр входят вся карта и «+» у выбранной карточки
		let x0 = 0;
		let x1 = w;
		let s = scaleFor(w);
		const sel = this.editing ? null : this.selected;
		const sr = sel ? this.canvas.rectOf(sel.id) : null;
		if (sel && sr) {
			const { size, gap } = this.handleSize(s);
			const out = (size + gap) / s;
			const side = sel.isRoot ? 0 : this.canvas.sideOf(sel.id) === -1 ? -1 : 1;
			if (side >= 0) x1 = Math.max(x1, sr.x + sr.w + out);
			if (side <= 0) x0 = Math.min(x0, sr.x - out);
			s = scaleFor(x1 - x0);
		}
		// при открытии — не мельче читаемого: на iPhone остальное досмотрят, сдвинув карту пальцем
		this.scale = first ? Math.max(vw < 560 ? 0.8 : 0.5, s) : Math.max(MIN_SCALE, s);
		const bw = x1 - x0;
		if (bw * this.scale <= vw && h * this.scale <= vh) {
			this.tx = (vw - bw * this.scale) / 2 - x0 * this.scale;
			this.ty = (vh - h * this.scale) / 2;
		} else {
			const rc = this.canvas.centerOf(this.doc.root.id)!;
			this.tx = vw / 2 - rc.x * this.scale;
			this.ty = vh / 2 - rc.y * this.scale;
		}
		this.applyTransform();
	}

	/** карточка посередине экрана (открыли карту на этой мысли) */
	private centerOn(node: MapNode) {
		this.cameraHold = null;
		const c = this.canvas.centerOf(node.id);
		if (!c) return;
		this.tx = this.viewport.clientWidth / 2 - c.x * this.scale;
		this.ty = this.viewport.clientHeight / 2 - c.y * this.scale;
		this.applyTransform();
		this.ensureVisible(node);
	}

	/** сдвинуть карту, чтобы карточка была видна — в видимой части, над клавиатурой (0.8);
	 *  у выбранной, но не правящейся — вместе с её «+». comfy — начали печатать или выехала клавиатура:
	 *  карточка в нижней части видимого поднимается повыше (к ~40 % высоты) плавно, как в заметках */
	private ensureVisible(node: MapNode, comfy = false) {
		const box = this.screenRect(node);
		if (!box) return;
		const r = { ...box };
		const typing = this.editing === node;
		if (!this.editing && this.selected === node) {
			const { size, gap } = this.handleSize();
			const out = size + gap;
			const side = node.isRoot ? 0 : this.canvas.sideOf(node.id) === -1 ? -1 : 1;
			if (side >= 0) r.w += out;
			if (side <= 0) {
				r.x -= out;
				r.w += out;
			}
		}
		const vis = this.visibleBox();
		const m = typing ? 24 : 12;
		// над правящейся карточкой стоит панель («+ Ветка», «Готово») — ей тоже нужно место
		const above = typing ? 56 : 0;
		const left = vis.x + m;
		const right = vis.x + vis.w - m;
		const top = vis.y + m + (this.barDocked() ? 0 : above);
		// панель внизу (iPhone) занимает низ видимого
		const bottom = vis.y + vis.h - m - (this.barDocked() && this.selected ? 60 : 0);
		let dx = 0;
		let dy = 0;
		if (r.x + r.w > right) dx = right - (r.x + r.w);
		if (r.x + dx < left) dx = left - r.x;
		if (r.y + r.h > bottom) dy = bottom - (r.y + r.h);
		if (r.y + dy < top) dy = top - r.y;
		// клавиатура на экране (видимая часть ниже карты или вкладка сама уменьшилась): в нижней части
		// видимого печатать неудобно — поднять к ~40 %. Без клавиатуры (iPad с внешней) карта не прыгает
		const keyboard = this.el.classList.contains("is-keyboard") || vis.h < this.viewport.clientHeight - 120;
		if (comfy && typing && keyboard) {
			const want = Math.max(top, vis.y + vis.h * 0.4 - r.h / 2);
			if (r.y + dy > want && r.y + dy + r.h > vis.y + vis.h * 0.62) dy = want - r.y;
		}
		if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
		if (comfy) return this.glide(dx, dy);
		this.glideId++;
		this.tx += dx;
		this.ty += dy;
		this.applyTransform();
	}

	/** плавный сдвиг карты (клавиатура выехала): ~0,2 с; палец тронул карту — сдвиг прерывается */
	private glideId = 0;
	private glide(dx: number, dy: number) {
		const id = ++this.glideId;
		if (this.reduceMotion()) {
			this.tx += dx;
			this.ty += dy;
			this.applyTransform();
			return;
		}
		const x0 = this.tx;
		const y0 = this.ty;
		const t0 = performance.now();
		const ms = 200;
		const step = (now: number) => {
			if (this.destroyed || id !== this.glideId) return;
			const t = Math.min(1, (now - t0) / ms);
			const u = 1 - Math.pow(1 - t, 3);
			this.tx = x0 + dx * u;
			this.ty = y0 + dy * u;
			this.applyTransform();
			if (t < 1) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	}

	private toStage(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.viewport.getBoundingClientRect();
		return { x: (clientX - r.left - this.tx) / this.scale, y: (clientY - r.top - this.ty) / this.scale };
	}

	private local(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.viewport.getBoundingClientRect();
		return { x: clientX - r.left, y: clientY - r.top };
	}

	private zoomAt(localX: number, localY: number, nextScale: number) {
		this.cameraHold = null;
		const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
		const sx = (localX - this.tx) / this.scale;
		const sy = (localY - this.ty) / this.scale;
		this.scale = s;
		this.tx = localX - sx * s;
		this.ty = localY - sy * s;
		this.applyTransform();
	}

	// ── касания ──

	private bindViewport() {
		const v = this.viewport;
		const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
			target.addEventListener(type, fn as EventListener, o);
			this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, o));
		};
		// у невысокого окна при мелком масштабе «+» сбоку ложится на уголок: уголок важнее (0.7.2)
		on(
			v,
			"pointerdown",
			(e) => {
				if (!(e.target as Element).closest?.(".mappa-handle") || !this.windowCorner(e)) return;
				e.stopPropagation();
				this.onDown(e);
			},
			{ capture: true },
		);
		on(v, "pointerdown", (e) => this.onDown(e));
		on(v, "pointermove", (e) => this.onMove(e));
		on(v, "pointerup", (e) => this.onUp(e));
		on(v, "pointercancel", (e) => this.onCancel(e));
		on(
			v,
			"touchstart",
			(e) => {
				e.stopPropagation();
				// в правящейся карточке касание ставит курсор — его не трогаем; и в окне, где правят заметку (0.7.2)
				if (!this.input.contains(e.target) && !this.inLive(e.target)) e.preventDefault();
			},
			{ passive: false },
		);
		// жесты Obsidian (свайп боковой панели) не должны ловить движения по карте
		on(v, "touchmove", (e) => e.stopPropagation(), { passive: true });
		on(v, "touchend", (e) => e.stopPropagation());
		on(
			v,
			"wheel",
			(e) => {
				// заметку в окне листает колесо, как обычно
				if (!(e.ctrlKey || e.metaKey) && this.inLive(e.target)) return;
				e.preventDefault();
				this.cameraHold = null;
				const p = this.local(e.clientX, e.clientY);
				if (e.ctrlKey || e.metaKey) this.zoomAt(p.x, p.y, this.scale * Math.exp(-e.deltaY * 0.01));
				else {
					this.tx -= e.deltaX;
					this.ty -= e.deltaY;
					this.applyTransform();
				}
			},
			{ passive: false },
		);
		// «щелчок», который браузер шлёт за касанием кнопки панели, может прийти на карту под ним
		// (панель прячется, пока печатаю) — фокус остаётся в карточке
		on(v, "mousedown", (e) => {
			if (this.editing && !this.input.contains(e.target)) e.preventDefault();
		});
		on(v, "keydown", (e) => this.onViewportKey(e));
		on(v, "contextmenu", (e) => e.preventDefault());
		// клавиатура iPhone и iPad (0.8): видимая часть меньше — правящаяся карточка и панель встают над клавиатурой.
		// Работает и там, где вкладка сама не уменьшается (окно поверх, вклейка): видимую часть знает visualViewport
		const vv = v.ownerDocument.defaultView?.visualViewport;
		if (vv) {
			let raf = 0;
			const update = () => {
				raf = 0;
				if (this.destroyed) return;
				this.placeSelbar();
				if (this.editing) this.ensureVisible(this.editing, true);
			};
			const queue = () => {
				if (!raf) raf = requestAnimationFrame(update);
			};
			vv.addEventListener("resize", queue);
			vv.addEventListener("scroll", queue);
			this.cleanups.push(() => {
				vv.removeEventListener("resize", queue);
				vv.removeEventListener("scroll", queue);
				if (raf) cancelAnimationFrame(raf);
			});
		}
	}

	private onDown(e: PointerEvent) {
		if (this.input.contains(e.target)) return;
		// палец на карте — плавный сдвиг (клавиатура) не спорит с рукой; место «как оставили» больше не держим
		this.glideId++;
		this.cameraHold = null;
		// в окне, где правят заметку, палец ставит курсор и листает (это забота редактора); второй палец — щипок карты
		if (this.inLive(e.target)) {
			this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
			if (this.pointers.size === 2 && this.gesture.kind !== "drag") {
				const [a, b] = [...this.pointers.values()];
				const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
				this.gesture = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.scale, mx0: mid.x, my0: mid.y, tx0: this.tx, ty0: this.ty };
			}
			return;
		}
		if ((e.target as Element).closest?.(".mappa-handle") && !this.windowCorner(e)) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.preventDefault();
		// второй палец, пока тянут уголок, — не щипок
		if (this.resizing) return;
		// палец тронул карту: что раздвигалось — дошло до конца, чтобы не спорить с рукой
		this.peek.settle();
		try {
			this.viewport.setPointerCapture(e.pointerId);
		} catch {
			/* в старых WebView захвата может не быть */
		}
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		if (this.pointers.size === 2 && this.gesture.kind !== "drag") {
			const [a, b] = [...this.pointers.values()];
			const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
			this.gesture = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.scale, mx0: mid.x, my0: mid.y, tx0: this.tx, ty0: this.ty };
			return;
		}
		if (this.pointers.size > 1) return;
		// уголок выбранной карточки — растянуть
		if (!this.resizing && this.inResizeZone(e.clientX, e.clientY)) {
			this.gesture = { kind: "none" };
			this.resizeStart(e);
			return;
		}
		const p = this.toStage(e.clientX, e.clientY);
		const hitEl = (e.target as Element).closest?.(".mappa-node") as HTMLElement | null;
		const hitId = hitEl?.dataset.id ? Number(hitEl.dataset.id) : NaN;
		const node = (isFinite(hitId) ? this.doc.find(hitId) : null) ?? this.canvas.nodeAt(p.x, p.y, e.pointerType === "mouse" ? 2 : 8);
		this.gesture = { kind: "pending", id: e.pointerId, x0: e.clientX, y0: e.clientY, tx0: this.tx, ty0: this.ty, node, target: e.target as Element };
		// долгое касание карточки — лист узла: прикрепить, связать, ссылка
		window.clearTimeout(this.pressTimer);
		this.pressFired = false;
		if (node && !this.editing) {
			const id = e.pointerId;
			this.pressTimer = window.setTimeout(() => {
				const g = this.gesture;
				if (this.destroyed || g.kind !== "pending" || g.id !== id || g.node !== node) return;
				this.pressFired = true;
				this.select(node);
				this.openSheet("menu", node);
			}, LONG_PRESS);
		} else if (!node && !this.editing) {
			// долгое касание пустого места — рамка: веди пальцем, выберешь несколько карточек
			const id = e.pointerId;
			this.pressTimer = window.setTimeout(() => {
				const g = this.gesture;
				if (this.destroyed || g.kind !== "pending" || g.id !== id || g.node) return;
				this.pressFired = true;
				const at = this.toStage(g.x0, g.y0);
				this.gesture = { kind: "frame", id, x0: at.x, y0: at.y };
				this.drawFrame(at.x, at.y);
				this.flash("Рамка: веди пальцем — выберешь несколько карточек");
				this.updateChrome();
			}, LONG_PRESS);
		}
	}

	private pressTimer = 0;
	private pressFired = false;

	private onMove(e: PointerEvent) {
		const pt = this.pointers.get(e.pointerId);
		if (!pt) return;
		pt.x = e.clientX;
		pt.y = e.clientY;
		if (this.resizing?.pid === e.pointerId) return this.resizeMove(e);
		const g = this.gesture;
		if (g.kind === "pinch" && this.pointers.size >= 2) {
			const [a, b] = [...this.pointers.values()];
			const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
			const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, (g.s0 * d) / g.d0));
			const sx = (g.mx0 - g.tx0) / g.s0;
			const sy = (g.my0 - g.ty0) / g.s0;
			this.scale = s;
			this.tx = mid.x - sx * s;
			this.ty = mid.y - sy * s;
			this.applyTransform();
			// развёл пальцы на двери — войти; свёл на всю карту и ещё — выйти выше
			const was = this.armed;
			const sel = this.selected;
			this.armed = s / g.s0 > 2.2 && sel && this.doorTarget(sel) && this.host.onOpenDoor ? "in" : s < this.fitScale() * 0.55 && this.host.canUp?.() ? "out" : null;
			if (was !== this.armed) this.updateChrome();
			return;
		}
		if (g.kind === "drag" && e.pointerId === g.id) {
			this.moveDrag(e.clientX, e.clientY);
			return;
		}
		if (g.kind === "frame" && e.pointerId === g.id) {
			const p = this.toStage(e.clientX, e.clientY);
			this.drawFrame(p.x, p.y);
			return;
		}
		if ((g.kind === "pending" || g.kind === "pan") && e.pointerId === g.id) {
			const dx = e.clientX - g.x0;
			const dy = e.clientY - g.y0;
			if (g.kind === "pending") {
				const slop = e.pointerType === "mouse" ? 4 : MOVE_SLOP;
				if (Math.hypot(dx, dy) < slop) return;
				window.clearTimeout(this.pressTimer);
				if (this.pressFired) return;
				// по карточке — тянем карточку, по пустому месту и по центру — двигаем карту
				if (g.node && !g.node.isRoot && !g.target?.closest?.(".mappa-fold, .mappa-door")) {
					this.startDrag(g.node, g.x0, g.y0, g.id);
					this.moveDrag(e.clientX, e.clientY);
					return;
				}
				this.gesture = { kind: "pan", id: g.id, x0: g.x0, y0: g.y0, tx0: g.tx0, ty0: g.ty0 };
			}
			this.tx = g.tx0 + dx;
			this.ty = g.ty0 + dy;
			this.applyTransform();
		}
	}

	private onUp(e: PointerEvent) {
		const g = this.gesture;
		this.pointers.delete(e.pointerId);
		try {
			this.viewport.releasePointerCapture(e.pointerId);
		} catch {
			/* нечего отпускать */
		}
		if (this.resizing?.pid === e.pointerId) return this.resizeEnd(false);
		if (g.kind === "pinch") {
			const armed = this.armed;
			if (armed && this.pointers.size <= 1) {
				this.armed = null;
				this.pointers.clear();
				this.gesture = { kind: "none" };
				if (armed === "in" && this.selected) this.openDoor(this.selected);
				else if (armed === "out") this.goUp();
				return;
			}
			if (this.pointers.size === 1) {
				const [id, p] = [...this.pointers.entries()][0];
				this.gesture = { kind: "pan", id, x0: p.x, y0: p.y, tx0: this.tx, ty0: this.ty };
			} else if (this.pointers.size === 0) {
				this.gesture = { kind: "none" };
				this.placeSelbar();
			}
			return;
		}
		if (g.kind === "drag" && e.pointerId === g.id) {
			this.finishDrag(e.clientX, e.clientY);
			return;
		}
		if (g.kind === "frame" && e.pointerId === g.id) {
			this.gesture = { kind: "none" };
			this.pressFired = false;
			const p = this.toStage(e.clientX, e.clientY);
			this.frameEl.style.display = "none";
			this.pickInFrame({ x: Math.min(g.x0, p.x), y: Math.min(g.y0, p.y), w: Math.abs(p.x - g.x0), h: Math.abs(p.y - g.y0) });
			return;
		}
		if (g.kind === "pending" && e.pointerId === g.id) {
			this.gesture = { kind: "none" };
			window.clearTimeout(this.pressTimer);
			// долгое касание уже открыло лист — это не касание
			if (this.pressFired) {
				this.pressFired = false;
				return;
			}
			this.tap(e, g.node, g.target);
			return;
		}
		if (this.pointers.size === 0) {
			this.gesture = { kind: "none" };
			// сдвиг кончился — панель у выбранного снова на месте
			this.placeSelbar();
		}
	}

	private onCancel(e: PointerEvent) {
		window.clearTimeout(this.pressTimer);
		this.pointers.delete(e.pointerId);
		if (this.gesture.kind === "frame") this.frameEl.style.display = "none";
		if (this.resizing?.pid === e.pointerId) return this.resizeEnd(true);
		if (this.gesture.kind === "drag") this.cancelDrag();
		if (this.pointers.size === 0) {
			this.gesture = { kind: "none" };
			this.placeSelbar();
		}
	}

	private tap(e: PointerEvent, node: MapNode | null, target: Element | null) {
		// касание после выбора рамкой — выбор рамкой снят
		if (this.multi.size) this.setMulti(new Set());
		const now = Date.now();
		// ветка другого места этой мысли (1.4): только смотреть, второе касание — туда
		const away = target?.closest?.(".mappa-node.is-away") as HTMLElement | null;
		if (away && this.canvas.awayAt(Number(away.dataset.id))) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			if (this.live) this.stopLive();
			return this.tapAway(Number(away.dataset.id));
		}
		if (this.awayPick !== null) {
			this.awayPick = null;
			this.markAway();
		}
		// значок мест — лист «Где ещё»
		if (node && !this.editing && target?.closest?.(".mappa-places")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			this.select(node);
			return this.openSheet("places", node);
		}
		// окна заметок (0.7.2): кнопки шапки, пункт чек-листа, касание мимо окна с правкой
		const winEmb = node && !node.isNote && !node.isRoot && this.canvas.kindOf(node.id) === "window" ? soleEmbed(node.text) : null;
		if (winEmb && target?.closest?.(".mappa-win-fold")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			return this.setWindowFolded(node!, node!.deco.win !== "folded");
		}
		if (winEmb && target?.closest?.(".mappa-win-open")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			if (this.live?.node === node) this.stopLive();
			this.select(node);
			if (this.openSheetOf(node!, winEmb.target)) return;
			if (this.host.onOpenEmbed) this.host.onOpenEmbed(winEmb.target);
			return;
		}
		const mark = winEmb ? (target?.closest?.(".mappa-pv-mark[data-line]") as HTMLElement | null) : null;
		if (mark && this.host.toggleTask && !this.editing) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			const line = Number(mark.dataset.line);
			if (isFinite(line)) {
				// сразу видно — запись в заметку догонит
				const done = mark.textContent !== "☑";
				mark.textContent = done ? "☑" : "☐";
				mark.parentElement?.classList.toggle("is-done", done);
				this.host.toggleTask(winEmb!.target, line);
			}
			return;
		}
		if (this.live) {
			if (this.live.node === node && target && this.live.card.contains(target)) return;
			this.stopLive();
		}
		// пояснения: «i» у карточки — показать, «i» у пояснения — свернуть
		if (node && target?.closest?.(".mappa-note-badge")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			return this.setNotesFolded(node.children.filter((c) => c.isNote && c.deco.note === "folded"), false);
		}
		if (node?.isNote && target?.closest?.(".mappa-note-fold")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			return this.setNotesFolded([node], true);
		}
		const fold = target?.closest?.(".mappa-fold");
		if (fold && node) {
			this.toggleFold(node);
			return;
		}
		// значок колоды — сразу в древо за дверью
		if (node && target?.closest?.(".mappa-door") && this.doorTarget(node)) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			if (this.editing) this.stopEditing();
			this.select(node);
			this.openDoor(node);
			return;
		}
		// касание приоткрытых карточек за выбранной дверью — войти (править их можно только там)
		if (!node && this.selected && this.peek.solidDoorId() === this.selected.id) {
			const p = this.toStage(e.clientX, e.clientY);
			if (this.canvas.peekAt(p.x, p.y)) return this.openDoor(this.selected);
		}
		if (!node) {
			const dbl = now - this.lastTap.t < 350 && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 30;
			this.lastTap = { t: now, x: e.clientX, y: e.clientY };
			if (dbl) {
				this.lastTap = { t: 0, x: 0, y: 0 };
				const p = this.toStage(e.clientX, e.clientY);
				this.addAt(p.x, p.y);
				return;
			}
			if (this.editing) this.stopEditing();
			else this.select(null);
			return;
		}
		this.lastTap = { t: 0, x: 0, y: 0 };
		if (this.editing) {
			if (this.editing === node) return;
			// печатаем дальше уже в другой карточке — клавиатура не прячется
			this.commitEdit();
			if (node.isRoot && this.doc.virtual) {
				this.stopEditing();
				this.select(node);
			} else this.startEdit(node);
			return;
		}
		if (this.selected === node) {
			const link = target?.closest?.("a") as HTMLAnchorElement | null;
			if (link) {
				const internal = link.classList.contains("internal-link");
				const href = internal ? link.dataset.href ?? link.getAttribute("href") ?? "" : link.getAttribute("href") ?? "";
				// ссылка-дверь ведёт в древо, не закрывая карту
				if (internal && href && href === this.doorTarget(node)) return this.openDoor(node);
				if (href) this.host.onOpenLink(href, internal);
				return;
			}
			// окно заметки: ещё касание — правка прямо в окне (0.7.2), свёрнутое — развернуть; картинка — открыть.
			// строку вставки правит «Изменить»
			const emb = !node.isNote && !node.isRoot ? soleEmbed(node.text) : null;
			// окно с картой (0.10): ещё касание — влёт в неё, как в дверь
			if (emb && this.doorTarget(node)) return this.openDoor(node);
			if (emb && this.canvas.kindOf(node.id) === "window") {
				if (node.deco.win === "folded") return this.setWindowFolded(node, false);
				// рукописный лист (0.11): ещё касание — лист во весь экран
				if (this.openSheetOf(node, emb.target)) return;
				if (this.startLive(node, emb.target)) return;
			}
			if (emb && this.host.onOpenEmbed) return this.host.onOpenEmbed(emb.target);
			// двойник: ещё касание — к подлиннику; ссылку правит «Изменить»
			if (this.canvas.elementOf(node.id)?.dataset.echo) {
				const l = this.host.linkOf?.(node);
				if (l && !this.flying) {
					this.flush();
					return l.go();
				}
			}
			// источник (0.12): ещё касание — книга (на этом месте) или страница; ссылку правит «Изменить»
			if (this.openSource(node)) return;
			this.startEdit(node);
			return;
		}
		this.select(node);
		// карточка у края — подвинуть чуть-чуть, чтобы её «+» не уехал за экран
		this.ensureVisible(node);
	}

	// ── карточку тянут ──

	private startDrag(node: MapNode, clientX: number, clientY: number, pointerId: number) {
		if (this.editing) this.stopEditing();
		// карточку взяли рукой: приоткрытое убираем сразу, а саму карточку держим на месте экрана.
		// Плавно нельзя: пока карта раздвигалась бы обратно, карточка уезжала бы из-под пальца
		if (this.peek.isOpen()) this.holdWhile(node, () => this.peek.drop(), null);
		const c = this.canvas.centerOf(node.id);
		if (!c) return this.select(node);
		const p = this.toStage(clientX, clientY);
		// жест раньше выбора: пока тянем, выбор двери приоткрытое не поднимает
		// выбранные рамкой едут вместе — без тех, что и так едут со своим родителем
		const group = this.multi.has(node) && this.multi.size > 1 ? [...this.multi].filter((m) => ![...this.multi].some((o) => o !== m && o.isAncestorOf(m))) : null;
		this.gesture = { kind: "drag", id: pointerId, node, grabX: p.x - c.x, grabY: p.y - c.y, startX: c.x, startY: c.y, lines: this.snapLines(node, group), snap: { x: 0, y: 0 }, group };
		this.select(node);
		this.canvas.elementOf(node.id)?.classList.add("is-dragging");
		this.updateChrome();
	}

	private moveDrag(clientX: number, clientY: number) {
		const g = this.gesture;
		if (g.kind !== "drag") return;
		this.lastDrag = { x: clientX, y: clientY };
		const p = this.toStage(clientX, clientY);
		g.snap = this.snapTo(g, p.x - g.grabX, p.y - g.grabY);
		const delta = { x: p.x - g.grabX - g.startX + g.snap.x, y: p.y - g.grabY - g.startY + g.snap.y };
		if (g.group) this.canvas.setDragMany(g.group.map((m) => m.id), delta);
		else this.canvas.setDrag(g.node.id, delta);
		this.setDrop(this.computeDrop(g.node, p.x, p.y, p.x - g.grabX + g.snap.x, p.y - g.grabY + g.snap.y), true);
		this.showGuides(g);
		// подсказка меняется на ходу: видно, что будет, если отпустить здесь
		const hint = this.dragHint();
		if (this.hintEl.textContent !== hint) this.hintEl.textContent = hint;
		const l = this.local(clientX, clientY);
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const edge = 40;
		const dx = l.x < edge ? 8 : l.x > vw - edge ? -8 : 0;
		const dy = l.y < edge ? 8 : l.y > vh - edge ? -8 : 0;
		this.autoPan = dx || dy ? { dx, dy } : null;
		if (this.autoPan && this.autoPanRaf === null) {
			const step = () => {
				this.autoPanRaf = null;
				const a = this.autoPan;
				const gg = this.gesture;
				if (!a || gg.kind !== "drag") return;
				this.tx += a.dx;
				this.ty += a.dy;
				this.applyTransform();
				const pt = this.pointers.get(gg.id);
				// moveDrag сам ставит следующий шаг, пока палец у края; второй — удваивал бы шаги каждый кадр, и карта вставала
				if (pt) this.moveDrag(pt.x, pt.y);
				if (this.autoPan && this.autoPanRaf === null) this.autoPanRaf = requestAnimationFrame(step);
			};
			this.autoPanRaf = requestAnimationFrame(step);
		}
	}

	/** куда ляжет карточка: px,py — палец; cx,cy — где окажется центр карточки.
	 *  На карточку — станет её веткой. Ветки родителя стоят «рукой» — встанет ровно там, где отпустили.
	 *  По порядку — только среди своих соседей или к стороне другой карточки: в пустом месте сама не остаётся */
	private computeDrop(node: MapNode, px: number, py: number, cx: number, cy: number): Drop {
		const gg = this.gesture;
		if (gg.kind === "drag" && gg.group) return { kind: "group", dx: cx - gg.startX, dy: cy - gg.startY };
		const skip = (n: MapNode) => n === node || node.isAncestorOf(n) || n.isNote;
		// на другую карточку — станет её веткой
		const target = this.canvas.nodeAt(px, py, 2 / this.scale, skip);
		// пояснение переезжает только к другой карточке
		if (node.isNote) return target && target !== node.parent ? { kind: "child", target, side: 1, dir: null } : { kind: "none" };
		// сосед на той же оси (1.3): поверх него — переставить или перенести на другую сторону оси, веткой — если подержать
		const mate = !!target && this.onAxis(node) && target.parent === node.parent && this.onAxis(target);
		if (mate) {
			if (this.dwell?.id !== target!.id) this.holdOver(target!.id);
		} else this.holdOver(null);
		if (target && (!mate || this.dwell?.ready)) {
			const tc = this.canvas.centerOf(target.id)!;
			const side: 1 | -1 = target.isRoot ? (px < tc.x ? -1 : 1) : this.canvas.dirOf(target.id) === "left" ? -1 : 1;
			if (target !== node.parent || target.isRoot || node.free) return { kind: "child", target, side, dir: null };
		}
		// почти не сдвинули — ничего не меняем
		const g = this.gesture;
		if (g.kind === "drag" && Math.hypot(cx - g.startX, cy - g.startY) < 12) return { kind: "none" };
		const u = this.canvas.unit;
		const parent = node.parent;
		// «рукой»: ровно где отпустили, без притяжения к соседям и столбикам
		if (parent && !node.free && this.canvas.arrOf(parent.id) === "manual") return { kind: "spot", parent, x: cx, y: cy };
		// линия времени, рыбья кость, таблица, ячейка — на своё место в череде, если отпустили рядом с соседями
		if (parent && !node.free && this.seqOf(parent)) {
			const zone: Rect[] = [];
			for (const c of parent.children) {
				if (c.isNote || c.free || c.pos) continue;
				const b = this.canvas.blockOf(c.id);
				if (b) zone.push(b);
			}
			const ax = this.canvas.axisOf(parent.id);
			if (ax) zone.push({ x: Math.min(ax.x0, ax.x1) - 1, y: Math.min(ax.y0, ax.y1) - 1, w: Math.abs(ax.x1 - ax.x0) + 2, h: Math.abs(ax.y1 - ax.y0) + 2 });
			const m = 3 * u;
			if (zone.some((b) => cx > b.x - m && cx < b.x + b.w + m && cy > b.y - m && cy < b.y + b.h + m)) return { kind: "column", parent, side: 1, x: cx, y: cy };
		}
		// в свой столбик или ряд — встанет по порядку
		if (!node.free && parent) {
			const pb = this.canvas.blockOf(parent.id);
			const nb = this.canvas.blockOf(node.id);
			if (pb && nb) {
				const pcx = pb.x + pb.w / 2;
				const pcy = pb.y + pb.h / 2;
				const mine = this.canvas.dirOf(node.id) ?? "right";
				if (parent.isRoot || mine === "right" || mine === "left") {
					const side: 1 | -1 = parent.isRoot ? (cx < pcx ? -1 : 1) : mine === "left" ? -1 : 1;
					const sideways = !parent.isRoot || mine === "right" || mine === "left";
					const columnX = pcx + side * (pb.w / 2 + gapX(parent.depth, u) + nb.w / 2);
					if (sideways && Math.abs(cx - columnX) < Math.max(nb.w / 2, 40) && Math.abs(cy - pcy) < this.canvas.height) {
						if (parent.isRoot || side === (mine === "left" ? -1 : 1)) return { kind: "column", parent, side, x: cx, y: cy };
					}
				}
				if (mine === "down" || mine === "up") {
					const s = mine === "down" ? 1 : -1;
					const rowY = pcy + s * (pb.h / 2 + gapV(parent.depth, u) + nb.h / 2);
					if (Math.abs(cy - rowY) < Math.max(nb.h / 2, 24)) return { kind: "column", parent, side: 1, x: cx, y: cy };
				}
				if (mine === "column") {
					const colX = pb.x + colIndent(u) + nb.w / 2;
					if (Math.abs(cx - colX) < Math.max(nb.w / 2, 40) && cy > pb.y + pb.h) return { kind: "column", parent, side: 1, x: cx, y: cy };
				}
			}
		}
		// у стороны карточки — станет её веткой в эту сторону (пояснение — часть блока своей карточки)
		let near = this.canvas.nodeAt(px, py, 1.8 * u, (n) => n === node || node.isAncestorOf(n));
		if (near?.isNote) near = near.parent;
		if (near && near !== node && !node.isAncestorOf(near) && this.canvas.arrOf(near.id) !== "manual") {
			const r = this.canvas.blockOf(near.id);
			if (r) {
				const ox = px < r.x ? r.x - px : px > r.x + r.w ? px - (r.x + r.w) : 0;
				const oy = py < r.y ? r.y - py : py > r.y + r.h ? py - (r.y + r.h) : 0;
				let d: Dir = oy > ox ? (py > r.y + r.h ? "down" : "up") : px > r.x + r.w ? "right" : "left";
				if (!near.isRoot) {
					const nd = this.canvas.dirOf(near.id) ?? "right";
					if (BACK[nd] === d) d = nd;
				}
				return { kind: "child", target: near, side: d === "left" ? -1 : 1, dir: d };
			}
		}
		// свободный блок — куда угодно
		if (node.free) return { kind: "loose", x: cx, y: cy };
		// поставленная рукой раньше (до 1.1) — остаётся, где отпустили
		if (parent && node.pos) return { kind: "spot", parent, x: cx, y: cy };
		return { kind: "none" };
	}

	/** края и середины карточек, к которым притягивается переносимая — у «рукой» и свободного блока */
	private snapLines(node: MapNode, group: MapNode[] | null = null): { xs: number[]; ys: number[] } | null {
		if (node.isNote || node.isRoot) return null;
		const manual = node.free || (node.parent && this.canvas.arrOf(node.parent.id) === "manual");
		if (!manual) return null;
		const xs: number[] = [];
		const ys: number[] = [];
		const moving = group ?? [node];
		for (const n of this.canvas.visibleNodes()) {
			if (n.isNote || moving.some((m) => m === n || m.isAncestorOf(n))) continue;
			const r = this.canvas.rectOf(n.id);
			if (!r) continue;
			xs.push(r.x, r.x + r.w / 2, r.x + r.w);
			ys.push(r.y, r.y + r.h / 2, r.y + r.h);
		}
		return { xs, ys };
	}

	/** притянуть центр карточки (cx, cy) к краю или середине другой: насколько сдвинуть */
	private snapTo(g: Extract<Gesture, { kind: "drag" }>, cx: number, cy: number): { x: number; y: number } {
		if (!g.lines) return { x: 0, y: 0 };
		const r = this.canvas.rectOf(g.node.id);
		if (!r) return { x: 0, y: 0 };
		const th = 7 / this.scale;
		const best = (own: number[], lines: number[]) => {
			let d = Infinity;
			for (const o of own) for (const l of lines) if (Math.abs(l - o) < Math.abs(d)) d = l - o;
			return Math.abs(d) <= th ? d : 0;
		};
		const w = r.w;
		const h = r.h;
		return {
			x: best([cx - w / 2, cx, cx + w / 2], g.lines.xs),
			y: best([cy - h / 2, cy, cy + h / 2], g.lines.ys),
		};
	}

	/** направляющие: к чему притянуло карточку, пока её тянут */
	private showGuides(g: Extract<Gesture, { kind: "drag" }> | null) {
		const r = g && g.lines ? this.canvas.rectOf(g.node.id) : null;
		const put = (el: HTMLElement, on: boolean, horizontal: boolean, at: number) => {
			el.style.display = on ? "block" : "none";
			if (!on) return;
			const t = `${Math.max(1, 1 / this.scale)}px`;
			if (horizontal) Object.assign(el.style, { left: "0px", top: `${at}px`, width: `${this.canvas.width}px`, height: t });
			else Object.assign(el.style, { left: `${at}px`, top: "0px", width: t, height: `${this.canvas.height}px` });
		};
		const lines = g?.lines;
		const hit = (own: number[], all: number[]) => own.find((o) => all.some((l) => Math.abs(l - o) < 1));
		const gx = r && lines && g!.snap.x !== 0 ? hit([r.x, r.x + r.w / 2, r.x + r.w], lines.xs) : undefined;
		const gy = r && lines && g!.snap.y !== 0 ? hit([r.y, r.y + r.h / 2, r.y + r.h], lines.ys) : undefined;
		put(this.guideX, gx !== undefined, false, gx ?? 0);
		put(this.guideY, gy !== undefined, true, gy ?? 0);
	}

	/** подсказка внизу, пока тянут карточку: что будет, если отпустить здесь */
	private dropHint = "";

	private dragHint(): string {
		return this.dropHint || "На карточку — станет её веткой · к её стороне — ветка пойдёт туда · в пустое место — останется там";
	}

	private setDrop(drop: Drop, live = false) {
		if (this.dropTargetEl) delete this.dropTargetEl.dataset.drop;
		this.dropTargetEl?.classList.remove("is-drop-target");
		this.dropTargetEl = null;
		this.dropLine.style.display = "none";
		this.dropHint = "";
		const g = this.gesture;
		if (drop.kind === "child") {
			this.dropTargetEl = this.canvas.elementOf(drop.target.id);
			this.dropTargetEl?.classList.add("is-drop-target");
			if (this.dropTargetEl) {
				if (drop.dir) this.dropTargetEl.dataset.drop = drop.dir;
				else delete this.dropTargetEl.dataset.drop;
			}
			const name = plainText(drop.target.isRoot ? this.doc.rootLabel() : drop.target.text) || "…";
			this.dropHint = drop.dir ? `Станет веткой «${name}» — ${DIR_HINT[drop.dir]}` : `Станет веткой «${name}»`;
		} else if (drop.kind === "spot") {
			this.dropHint = "Встанет здесь — соседи не сдвинутся";
		} else if (drop.kind === "group") {
			this.dropHint = `Поедут вместе — ${g.kind === "drag" ? g.group?.length ?? 1 : 1}, остальные на местах`;
		} else if (drop.kind === "loose") {
			this.dropHint = "Свободный блок — останется здесь";
		} else if (drop.kind === "column") {
			const side = this.axisSide(drop.parent, drop.x, drop.y);
			const ax = this.canvas.axisOf(drop.parent.id);
			this.dropHint =
				side === null
					? this.seqOf(drop.parent)?.hint ?? "Встанет между соседями — здесь"
					: `Встанет ${ax?.vert ? (side === "first" ? "слева от оси" : "справа от оси") : side === "first" ? "над осью" : "под осью"} — сюда${this.dwell ? ". Подержи — станет веткой соседа" : ""}`;
			if (g.kind === "drag") this.showSlot(g.node, drop.parent, drop.x, drop.y);
		} else if (live && g.kind === "drag" && !g.node.isNote) {
			// тянут в пустое место древа по порядку: там карточка сама не остаётся
			const c = this.canvas.centerOf(g.node.id);
			if (c && Math.hypot(c.x - g.startX, c.y - g.startY) >= 12) this.dropHint = "Здесь не встанет — отпусти на карточку или к соседям. Где угодно: «Структура» → «Рукой»";
		}
	}

	/** черта там, куда встанет карточка среди соседей: между двумя, перед первой или после последней */
	private showSlot(node: MapNode, parent: MapNode, x: number, y: number) {
		const group = this.groupMates(parent, node);
		const seq = this.seqOf(parent);
		const mine = this.canvas.dirOf(node.id) ?? "right";
		const byX = seq ? seq.by === "x" : mine === "down" || mine === "up";
		const at = byX ? x : y;
		const blocks = group.map((n) => this.canvas.blockOf(n.id)).filter((b): b is Rect => !!b);
		const nb = this.canvas.blockOf(node.id);
		if (!nb) return;
		const s = this.dropLine.style;
		const u = this.canvas.unit;
		const k = seq?.s ?? 1;
		// на оси (1.3): черта — с той стороны оси, куда встанет карточка, от оси до её края
		const ax = this.canvas.axisOf(parent.id);
		const side = this.axisSide(parent, x, y);
		if (ax && side) {
			const st = this.dropLine.style;
			const sign = side === "first" ? -1 : 1;
			st.display = "block";
			if (ax.vert) {
				const len = nb.w + u;
				Object.assign(st, { left: `${sign < 0 ? ax.x0 - len : ax.x0}px`, top: `${y - 1.5}px`, width: `${len}px`, height: "3px" });
			} else {
				const len = nb.h + u * 1.5;
				Object.assign(st, { left: `${x - 1.5}px`, top: `${sign < 0 ? ax.y - len : ax.y}px`, width: "3px", height: `${len}px` });
			}
			return;
		}
		const mid = (b: Rect) => (byX ? b.x + b.w / 2 : b.y + b.h / 2) * k;
		const ordered = [...blocks].sort((a, b) => mid(a) - mid(b));
		const after = ordered.find((b) => mid(b) > at * k);
		const prev = [...ordered].reverse().find((b) => mid(b) <= at * k);
		s.display = "block";
		if (byX) {
			// ряд или линия времени: черта стоймя между соседями
			const [l, r] = k > 0 ? [prev, after] : [after, prev];
			const lx = l && r ? (l.x + l.w + r.x) / 2 : r ? r.x - u * 0.4 : l ? l.x + l.w + u * 0.4 : x;
			const ref = after ?? prev ?? nb;
			Object.assign(s, { left: `${lx - 1.5}px`, top: `${ref.y}px`, width: "3px", height: `${ref.h}px` });
		} else {
			const ly = prev && after ? (prev.y + prev.h + after.y) / 2 : after ? after.y - u * 0.35 : prev ? prev.y + prev.h + u * 0.35 : y;
			const ref = after ?? prev ?? nb;
			Object.assign(s, { left: `${ref.x}px`, top: `${ly - 1.5}px`, width: `${Math.max(ref.w, nb.w)}px`, height: "3px" });
		}
	}

	/** соседи карточки в её группе (сторона, ряд, столбик, линия времени) — без неё самой */
	private groupMates(parent: MapNode, node: MapNode): MapNode[] {
		const seq = !!this.seqOf(parent);
		const mine = this.canvas.dirOf(node.id) ?? "right";
		const side = this.canvas.sideOf(node.id);
		return parent.children.filter((c) => {
			if (c === node || c.isNote || c.free || c.pos) return false;
			if (seq) return true;
			const d = this.canvas.dirOf(c.id) ?? "right";
			if (parent.isRoot && (mine === "right" || mine === "left")) return (d === "right" || d === "left") && this.canvas.sideOf(c.id) === side;
			return d === mine;
		});
	}

	private finishDrag(clientX: number, clientY: number) {
		const g = this.gesture;
		if (g.kind !== "drag") return;
		const p = this.toStage(clientX, clientY);
		const drop = this.computeDrop(g.node, p.x, p.y, p.x - g.grabX + g.snap.x, p.y - g.grabY + g.snap.y);
		const node = g.node;
		this.cleanupDrag();
		this.gesture = { kind: "none" };
		if (drop.kind === "none") {
			this.canvas.setDrag(node.id, null);
			this.applyTransform();
			return;
		}
		const snapshot = this.doc.clone();
		if (drop.kind === "group" && g.group) return this.finishGroup(g.group, node, snapshot);
		const from = node.parent;
		// у «рукой» соседи встают на свои места, пока их не сдвинули: ушла карточка — никто не съезжает
		if (from && from.children.some((c) => c !== node && !c.pos && !c.isNote && !c.free) && this.canvas.arrOf(from.id) === "manual") this.pinKids(from);
		if (drop.kind === "child") {
			const t = drop.target;
			if (!this.doc.canMove(node, t) && node.parent !== t) return this.cancelDrag();
			if (t.isRoot || node.parent?.isRoot) this.freezeRootSides();
			if (this.canvas.arrOf(t.id) === "manual") this.pinKids(t);
			// сторона оси — у прежнего родителя; у нового своя
			if (node.parent !== t) delete node.deco.lane;
			if (node.parent !== t) this.doc.move(node, t, t.children.length);
			node.pos = null;
			node.free = false;
			if (this.canvas.arrOf(t.id) === "manual") {
				// к «рукой» — рядом с последней веткой, сторона та, к которой поднесли; место найдётся после раскладки
				if (drop.dir) node.dir = t.isRoot && (drop.dir === "right" || drop.dir === "left") ? null : drop.dir;
				if (t.isRoot) node.side = drop.side;
			} else {
				this.setDirFor(node, t, drop.dir, drop.side);
				// на карточку или к её стороне — в конец своей группы веток
				this.placeAmong(t, node, Infinity, Infinity);
			}
		} else if (drop.kind === "column") {
			const parent = drop.parent;
			// на оси (1.3): сторона — та, куда отпустили; соседи остаются со своих сторон, никто не перескакивает
			const lane = this.axisSide(parent, drop.x, drop.y);
			if (lane) this.freezeLanes(parent);
			if (parent.isRoot && !lane) this.freezeRootSides();
			node.pos = null;
			if (parent.isRoot && !lane) {
				const d = this.canvas.dirOf(node.id);
				if (d === "right" || d === "left" || !d) {
					node.side = drop.side;
					node.dir = null;
				}
			}
			this.placeAmong(parent, node, drop.x, drop.y);
			if (lane) node.deco.lane = lane;
		} else if (drop.kind === "loose") {
			const rc = this.canvas.centerOf(this.doc.root.id)!;
			node.pos = { x: Math.round(drop.x - rc.x), y: Math.round(drop.y - rc.y) };
		} else if (drop.kind === "spot") {
			// «рукой»: ровно где отпустили; куда растёт ветка — как росла
			const parent = drop.parent;
			const pc = this.canvas.centerOf(parent.id)!;
			if (parent.isRoot) this.freezeRootSides();
			if (this.canvas.arrOf(parent.id) === "manual") this.pinKids(parent);
			node.pos = { x: Math.round(drop.x - pc.x), y: Math.round(drop.y - pc.y) };
			if (parent.isRoot) node.side = null;
		}
		this.pushHistory(snapshot);
		// оставленная на своём месте карточка — под пальцем; встроенная в ветку — карта стоит на месте
		const anchor = drop.kind === "spot" || drop.kind === "loose" ? node : this.doc.root;
		const before = this.anchorPoint(anchor);
		this.canvas.setDrag(node.id, null);
		this.rebuildSettled();
		this.holdAt(anchor, before);
		this.applyTransform();
		this.canvas.setSelected(node.id);
		this.select(node);
		this.changed();
	}

	/** рамка выбора от начала до пальца (на холсте) */
	private drawFrame(x: number, y: number) {
		const g = this.gesture;
		if (g.kind !== "frame") return;
		Object.assign(this.frameEl.style, {
			display: "block",
			left: `${Math.min(g.x0, x)}px`,
			top: `${Math.min(g.y0, y)}px`,
			width: `${Math.abs(x - g.x0)}px`,
			height: `${Math.abs(y - g.y0)}px`,
			borderWidth: `${Math.max(1, 1.5 / this.scale)}px`,
		});
	}

	/** выбрать рамкой: карточки, чья середина в рамке. Вместе двигаются те, что стоят «рукой», и свободные блоки */
	private pickInFrame(r: Rect) {
		const inside: MapNode[] = [];
		for (const n of this.canvas.visibleNodes()) {
			if (n.isRoot || n.isNote) continue;
			const c = this.canvas.centerOf(n.id);
			if (c && c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h) inside.push(n);
		}
		const movable = inside.filter((n) => n.free || (n.parent && this.canvas.arrOf(n.parent.id) === "manual"));
		if (!inside.length) {
			this.setMulti(new Set());
			this.updateChrome();
			return;
		}
		if (!movable.length) {
			this.setMulti(new Set());
			this.flash("Несколько сразу двигаются у «Рукой»: «Стиль» → «Структура» → «Рукой»");
			this.updateChrome();
			return;
		}
		if (movable.length === 1) {
			this.setMulti(new Set());
			this.select(movable[0]);
			this.updateChrome();
			return;
		}
		this.select(null);
		this.setMulti(new Set(movable));
		const left = inside.length - movable.length;
		this.flash(`Выбрано ${movable.length} — тяни любую, поедут вместе${left ? ` (ещё ${left} стоят по порядку — их не двигаем)` : ""}`, 4000);
		this.updateChrome();
	}

	private setMulti(nodes: Set<MapNode>) {
		this.multi = nodes;
		this.canvas.setMulti(new Set([...nodes].map((n) => n.id)));
	}

	/** выбранные рамкой отпустили: каждая — на тот же сдвиг, соседи на местах, одной записью в «Отменить» */
	private finishGroup(group: MapNode[], held: MapNode, snapshot: MapDoc) {
		for (const m of group) {
			const parent = m.parent;
			if (!parent) continue;
			const c = this.canvas.centerOf(m.id);
			if (!c) continue;
			if (m.free) {
				const rc = this.canvas.centerOf(this.doc.root.id)!;
				m.pos = { x: Math.round(c.x - rc.x), y: Math.round(c.y - rc.y) };
				continue;
			}
			if (this.canvas.arrOf(parent.id) !== "manual") continue;
			this.pinKids(parent);
			const pc = this.canvas.centerOf(parent.id)!;
			m.pos = { x: Math.round(c.x - pc.x), y: Math.round(c.y - pc.y) };
			if (parent.isRoot) m.side = null;
		}
		this.pushHistory(snapshot);
		const before = this.anchorPoint(held);
		this.canvas.setDragMany(group.map((m) => m.id), null);
		this.rebuildSettled();
		this.holdAt(held, before);
		this.applyTransform();
		this.setMulti(new Set([...this.multi].filter((m) => this.doc.find(m.id) === m)));
		this.changed();
	}

	private cancelDrag() {
		const g = this.gesture;
		this.cleanupDrag();
		if (g.kind === "drag" && g.group) this.canvas.setDragMany(g.group.map((m) => m.id), null);
		else if (g.kind === "drag") this.canvas.setDrag(g.node.id, null);
		this.gesture = { kind: "none" };
		this.applyTransform();
		this.updateChrome();
	}

	private cleanupDrag() {
		this.holdOver(null);
		this.lastDrag = null;
		this.setDrop({ kind: "none" });
		this.showGuides(null);
		this.autoPan = null;
		for (const n of this.canvas.visibleNodes()) this.canvas.elementOf(n.id)?.classList.remove("is-dragging");
	}

	// ── клавиатура ──

	/** клавиши в правящейся карточке (Return — в onEnter) */
	private onInputKey(k: KeyboardEvent) {
		if (k.key === "Tab") {
			k.preventDefault();
			const node = this.editing;
			if (!node) return;
			this.commitEdit();
			if (!node.parent) return this.startEdit(node);
			const snapshot = this.doc.clone();
			if (node.parent.isRoot || node.parent.parent?.isRoot) this.freezeRootSides();
			if (k.shiftKey ? this.doc.outdent(node) : this.doc.indent(node)) {
				if (node.parent?.isRoot) node.side = this.canvas.sideOf(node.id) === -1 ? -1 : 1;
				this.pushHistory(snapshot);
				this.rebuildKeeping(node);
				this.changed();
			}
			this.startEdit(node);
		} else if (k.key === "Escape") {
			k.preventDefault();
			k.stopPropagation();
			this.stopEditing();
		} else if (k.key === "Backspace" && this.input.value === "" && this.editing?.parent && this.editing.children.length === 0) {
			k.preventDefault();
			const node = this.editing;
			const prevVisible = this.previousVisible(node);
			const wasNew = this.editIsNew;
			const snap = this.editSnapshot;
			this.editing = null;
			this.input.detach();
			if (!wasNew) this.pushHistory(snap ?? this.doc.clone());
			if (node.parent?.isRoot) this.freezeRootSides();
			this.doc.remove(node);
			this.rebuildKeeping(prevVisible);
			if (!wasNew) this.changed();
			this.startEdit(prevVisible);
		}
	}

	private previousVisible(node: MapNode): MapNode {
		const parent = node.parent!;
		const i = node.index;
		if (i === 0) return parent;
		let n = parent.children[i - 1];
		while (!n.collapsed && n.children.length) n = n.children[n.children.length - 1];
		return n;
	}

	private onEnter() {
		const node = this.editing;
		if (!node) return;
		if (this.input.value.trim() === "" && this.editIsNew) {
			// Return на пустой новой мысли — конец цепочки
			this.stopEditing();
			return;
		}
		this.commitEdit();
		if (node.isRoot) return this.addChild(node);
		const snapshot = this.doc.clone();
		if (node.parent?.isRoot) this.freezeRootSides();
		const n = this.doc.addSiblingAfter(node);
		if (node.parent?.isRoot) n.side = node.pos ? (node.pos.x < 0 ? -1 : 1) : node.side ?? 1;
		this.rebuildKeeping(node);
		this.startEdit(n, { isNew: true, snapshot });
	}

	private onViewportKey(e: KeyboardEvent) {
		// клавиши из правящейся карточки сюда только всплывают — их уже обработали
		// (а Return на пустой новой мысли уже закончил правку — новой карточки не нужно)
		if (this.editing || this.showing || e.defaultPrevented || this.input.contains(e.target) || (e.target as Element | null)?.closest?.(".mappa-node")) return;
		const sel = this.selected;
		const mod = e.metaKey || e.ctrlKey;
		const key = e.key.toLowerCase();
		// ⌘Z — отменить, ⇧⌘Z и ⌘Y — вернуть (и в русской раскладке: я, н)
		if (mod && (key === "z" || key === "я")) {
			e.preventDefault();
			if (e.shiftKey) this.redo();
			else this.undo();
			return;
		}
		if (mod && (key === "y" || key === "н")) {
			e.preventDefault();
			this.redo();
			return;
		}
		// ⌘⇧↑ / ⌘⇧↓ — ветка выше или ниже среди соседей (как в Outliner); ⌘↑ / ⌘↓ — свернуть и развернуть
		if (mod && sel && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
			e.preventDefault();
			if (e.shiftKey) this.moveAmongSiblings(sel, e.key === "ArrowUp" ? -1 : 1);
			else if ((e.key === "ArrowUp") !== sel.collapsed && (sel.children.length || this.awayOf(sel)?.length)) this.toggleFold(sel);
			return;
		}
		if (e.key === "Tab" && e.shiftKey) {
			// ⇧Tab — ветка на уровень выше
			e.preventDefault();
			if (sel && sel.parent && !sel.parent.isRoot) {
				const snapshot = this.doc.clone();
				if (sel.parent.parent?.isRoot) this.freezeRootSides();
				if (this.doc.outdent(sel)) {
					if (sel.parent?.isRoot) sel.side = this.canvas.sideOf(sel.id) === -1 ? -1 : 1;
					this.pushHistory(snapshot);
					this.rebuildKeeping(sel);
					this.changed();
					this.ensureVisible(sel);
				}
			}
			return;
		}
		if (e.key === "Tab") {
			e.preventDefault();
			this.addChild();
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (sel && !sel.isRoot) this.addSibling();
			else this.addChild();
		} else if (e.key === "F2" || e.key === " ") {
			e.preventDefault();
			this.editSelected();
		} else if (e.key === "Delete" || e.key === "Backspace") {
			e.preventDefault();
			this.removeSelected();
		} else if (e.key.startsWith("Arrow")) {
			e.preventDefault();
			// ничего не выбрано — стрелка выбирает центр
			const next = sel ? this.arrowTarget(sel, e.key) : this.doc.root;
			if (next) {
				this.select(next);
				this.ensureVisible(next);
			}
		} else if (e.key === "Escape") {
			e.preventDefault();
			// сначала снять выбор, потом — «Готово»
			if (this.multi.size) this.setMulti(new Set());
			else if (sel && !sel.isRoot) this.select(null);
			else this.done();
		}
	}

	/** куда ведёт стрелка: родитель, ветка или сосед в ту сторону, как они стоят на экране (ветки растут в любую сторону);
	 *  в ту сторону родни нет — ближайшая карточка в ту сторону */
	private arrowTarget(sel: MapNode, key: string): MapNode | null {
		const dir = key === "ArrowLeft" ? [-1, 0] : key === "ArrowRight" ? [1, 0] : key === "ArrowUp" ? [0, -1] : [0, 1];
		const at = this.screenRect(sel);
		if (!at) return null;
		const cx = at.x + at.w / 2;
		const cy = at.y + at.h / 2;
		const score = (n: MapNode): number => {
			const r = this.screenRect(n);
			if (!r) return Infinity;
			const vx = r.x + r.w / 2 - cx;
			const vy = r.y + r.h / 2 - cy;
			const along = vx * dir[0] + vy * dir[1];
			const across = Math.abs(vx * dir[1] - vy * dir[0]);
			// в ту сторону, не дальше ~55° от стрелки
			if (along <= 1 || across > along * 1.45) return Infinity;
			return along + across * 2;
		};
		const pick = (list: MapNode[]): MapNode | null => {
			let best: MapNode | null = null;
			let bestScore = Infinity;
			for (const n of list) {
				const s = score(n);
				if (s < bestScore) {
					bestScore = s;
					best = n;
				}
			}
			return best;
		};
		const kin: MapNode[] = [];
		if (sel.parent) kin.push(sel.parent, ...sel.parent.children.filter((c) => c !== sel && !c.isNote));
		if (!sel.collapsed) kin.push(...sel.children.filter((c) => !c.isNote));
		return pick(kin) ?? pick(this.canvas.visibleNodes().filter((n) => n !== sel && !n.isNote));
	}

	/** ветка выше или ниже среди соседей (⌘⇧↑ / ⌘⇧↓): среди тех, что стоят с ней в одном ряду —
	 *  у центра на той же стороне; пояснения и свободные блоки не в счёт */
	private moveAmongSiblings(node: MapNode, delta: number) {
		const p = node.parent;
		if (!p || node.isNote || node.free || node.pos) return;
		const side = this.canvas.sideOf(node.id);
		const row = p.children.filter((c) => !c.isNote && !c.free && !c.pos && (!p.isRoot || this.canvas.sideOf(c.id) === side));
		const other = row[row.indexOf(node) + delta];
		if (!other) return this.flash(delta < 0 ? "Выше некуда" : "Ниже некуда");
		const snapshot = this.doc.clone();
		if (p.isRoot) this.freezeRootSides();
		p.children.splice(p.children.indexOf(node), 1);
		const j = p.children.indexOf(other);
		p.children.splice(delta < 0 ? j : j + 1, 0, node);
		this.pushHistory(snapshot);
		this.rebuildKeeping(node);
		this.changed();
		this.ensureVisible(node);
	}
}
