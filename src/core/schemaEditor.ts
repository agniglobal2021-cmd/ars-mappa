// Правка схемы во весь экран (0.7.0). Четыре режима внизу, текущий виден всегда:
//   Смотреть — замок: ничего не двигается, касание узла — сводка, ещё касание — открыть (дверь, окно, подлинник);
//   Выбор — узлы тянутся пальцем (притяжение к сетке и к вертикалям других узлов, зеркало для пары),
//            от пустого места — рамка выбора, двойное касание — новый узел, второе касание узла — правка подписи;
//   Связь — тянешь от узла к узлу: над целью три последних типа и «Другой…»;
//   Область — обводишь узлы пальцем — область; выбрана область — касание узла добавляет его или убирает.
// Два пальца двигают и увеличивают схему во всех режимах, один палец по пустому месту — в «Смотреть» и «Связь».
// Вверху — линзы (какие области видно), внизу слева — легенда связей и маршруты.
// Модуль не знает про Obsidian: всё внешнее приходит через EditorHost (тот же, что у карты).

import { carryIds } from "./binding";
import { CardInput } from "./cardInput";
import { BOX_H, BOX_W, LinePattern, LineWidth, PATTERNS, TONES, Tone, WIDTHS, clampBox, sameName } from "./deco";
import { Camera, EditorHost, EditorOptions, LiveWindow, MapEditorLike, SchemaViewPrefs, TrailItem, bindTap, el } from "./editor";
import { ExportKind, exportsFor, pngToPdf } from "./exportDoc";
import { mapImage } from "./exportImage";
import { ExportSheet } from "./exportMenu";
import { ShowControls, View, flyView, frameView, readingOrder } from "./show";
import { BOARD_GESTURES, GestureHelp, NEWS_BOARD, SCHEMA_GESTURES, helpButton } from "./gestures";
import { plainText } from "./inline";
import { MapDoc, MapNode, kindName } from "./model";
import { MAP_WINDOW_SIZE, PICTURE_W, Rect, SHEET_WINDOW_W, WINDOW_SIZE, doorIcon, soleEmbed, toneVar } from "./render";
import {
	GRID,
	SArea,
	SItem,
	SLink,
	SNode,
	SchemaModel,
	addArea,
	addLink,
	addNode,
	areasOf,
	attachTo,
	commonType,
	fieldsFor,
	hasLink,
	lensesOf,
	linksAt,
	membersOf,
	relNames,
	relOf,
	removeItem,
	routeNodes,
	setField,
	setLinkLabel,
} from "./schema";
import { DEFAULT_VIEW, SchemaCanvas, SchemaView, detailAt, viewFor } from "./schemaCanvas";
import { RelType, findRelType } from "./schemaFormat";
import { SourceInfo, soleSource, sourceHint, sourceOpenLabel } from "./source";
import { THREAD_MODES, THREAD_MODE_LABEL, ThreadLayer } from "./threads";

export type SchemaMode = "look" | "select" | "link" | "area";

const MODES: { id: SchemaMode; label: string; title: string }[] = [
	{ id: "look", label: "Смотреть", title: "Смотреть: ничего не двигается, касание — сводка" },
	{ id: "select", label: "Выбор", title: "Выбор: двигать узлы, править подписи, новый узел" },
	{ id: "link", label: "Связь", title: "Связь: тяни от узла к узлу" },
	{ id: "area", label: "Область", title: "Область: обведи узлы пальцем" },
];

const MOVE_SLOP = 8;
const LONG_PRESS = 550;
const MIN_SCALE = 0.15;
const MAX_SCALE = 3;
const HISTORY_LIMIT = 100;

type Hit = { kind: "node"; id: number } | { kind: "att"; id: number } | { kind: "link"; id: number } | { kind: "area"; id: number } | { kind: "fold"; id: number } | { kind: "none" };

type Gesture =
	| { kind: "none" }
	| { kind: "pending"; id: number; x0: number; y0: number; tx0: number; ty0: number; hit: Hit; target: Element | null }
	| { kind: "pan"; id: number; x0: number; y0: number; tx0: number; ty0: number }
	| { kind: "pinch"; d0: number; s0: number; mx0: number; my0: number; tx0: number; ty0: number }
	| { kind: "move"; id: number; lead: number; ids: number[]; start: Map<number, { x: number; y: number }>; x0: number; y0: number; snap: MapDoc; moved: boolean }
	| { kind: "rect"; id: number; x0: number; y0: number; x1: number; y1: number }
	| { kind: "lasso"; id: number; pts: { x: number; y: number }[] }
	| { kind: "wire"; id: number; from: number; x: number; y: number; to: number | null };

type Pane = "item" | "look" | "note" | "field" | "type" | "lens" | "link";

export class SchemaEditor implements MapEditorLike {
	readonly el: HTMLElement;
	private readonly viewport: HTMLElement;
	private readonly canvas: SchemaCanvas;
	private readonly overlay: SVGSVGElement;
	private readonly titleEl: HTMLElement;
	private readonly trailEl: HTMLElement;
	private readonly entrancesEl: HTMLElement;
	private readonly hintEl: HTMLElement;
	private readonly lensRow: HTMLElement;
	private readonly legend: HTMLElement;
	private readonly player: HTMLElement;
	private readonly pickEl: HTMLElement;
	private readonly actions: HTMLElement;
	private readonly modeBtns = new Map<SchemaMode, HTMLButtonElement>();
	private readonly buttons: Record<string, HTMLButtonElement> = {};
	private readonly input: CardInput;
	private readonly help: GestureHelp;
	/** доска (0.10): тот же движок, свой «＋ Добавить», уголок у текста, мини-карта */
	private readonly board: boolean;
	/** уголок выбранного окна, карты, картинки (и текста на доске): тянуть — размер */
	private readonly resizeEl: HTMLElement;
	private resizing: {
		id: number;
		pid: number;
		x0: number;
		y0: number;
		/** левый верхний угол в точках схемы — стоит на месте */
		left: number;
		top: number;
		w0: number;
		h0: number;
		mode: "wh" | "w";
		snap: MapDoc;
		moved: boolean;
		last: { x: number; y: number } | null;
		frame: number | null;
	} | null = null;
	private resizeTapAt = 0;
	/** открыт лист «Добавить» (доска) */
	private adding = false;
	/** мини-карта большой доски */
	private miniEl: HTMLElement | null = null;
	private miniSvg: SVGSVGElement | null = null;
	private miniView: SVGRectElement | null = null;
	/** узлы переложены — мини-карту нарисовать заново */
	private miniDirty = true;
	/** заметку правят прямо в окне (0.7.2 на карте; на схеме и доске — 0.10) */
	private live: { id: number; card: HTMLElement; body: HTMLElement; h: LiveWindow | null; off: (() => void)[] } | null = null;
	/** невидимое поле: держит клавиатуру, пока редактор заметки готовится */
	private keyProxy: HTMLInputElement | null = null;
	/** пока правили в окне, заметки создавали или переименовывали — узлы догонят после правки */
	private doorsPending = false;
	private threads: ThreadLayer | null = null;
	private threadsBtn: HTMLButtonElement | null = null;
	private threadsDirty = true;
	private threadsRaf: number | null = null;
	private doc: MapDoc;
	private mode: SchemaMode = "look";
	/** выбранное: главное (узел, область, связь или прикреплённое) и узлы рамкой */
	private primary: number | null = null;
	private multi = new Set<number>();
	private editing: MapNode | null = null;
	private editIsNew = false;
	private editSnapshot: MapDoc | null = null;
	private committing = false;
	private history: MapDoc[] = [];
	/** отменённое — для «Вернуть» (⇧⌘Z, 1.0); новая правка его сбрасывает */
	private future: MapDoc[] = [];
	/** когда последний раз сдвигали стрелками: подряд — одна отмена на всё */
	private nudgedAt = 0;
	private tx = 0;
	private ty = 0;
	private scale = 1;
	private gesture: Gesture = { kind: "none" };
	private readonly gridEl: HTMLElement;
	/** палец на кнопке линзы: удержание — вторая линза */
	private lensPress: { id: number; long: boolean; timer: number } | null = null;
	private pointers = new Map<number, { x: number; y: number; type: string }>();
	private lastTap = { t: 0, x: 0, y: 0 };
	private pressTimer = 0;
	private pressFired = false;
	private destroyed = false;
	private cleanups: (() => void)[] = [];
	private view: SchemaView = { ...DEFAULT_VIEW };
	/** маршрут, что проигрывается: номер в doc.routes и шаг */
	private routePlay: { index: number; step: number } | null = null;
	/** типы связей, что ставили в этот раз — первыми в ряду над целью */
	private recent: string[] = [];
	/** протянули связь: от чего и к чему — ряд типов над целью */
	private pick: { from: number; to: number } | null = null;
	private pickNew = false;
	private sheet: { pane: Pane; id: number } | null = null;
	private sheetEl: HTMLElement | null = null;
	private guides: { x: number | null; y: number | null } = { x: null, y: null };
	private legendOpen = true;
	private exporting = false;
	private flashText = "";
	private flashTimer = 0;
	/** сколько раз схема менялась */
	changes = 0;

	constructor(
		parent: HTMLElement,
		doc: MapDoc,
		private readonly host: EditorHost,
		private readonly opts: EditorOptions = {},
	) {
		this.doc = doc;
		this.board = doc.kind === "board";
		const d = parent.ownerDocument;
		this.el = el(d, "div", "mappa-editor mappa-sch-editor" + (this.board ? " is-board" : ""));

		const top = el(d, "div", "mappa-bar mappa-top");
		if (!opts.inTab) this.buttons.done = this.button(top, "Готово", "mappa-btn mod-cta", () => this.done());
		const heading = el(d, "div", "mappa-heading");
		this.trailEl = el(d, "div", "mappa-trail");
		this.titleEl = el(d, "div", "mappa-title");
		heading.append(this.trailEl, this.titleEl);
		top.appendChild(heading);
		if (host.onHome) this.buttons.home = this.topButton(top, "Карты", "home", () => this.host.onHome?.(), "Все карты");
		this.buttons.fit = this.topButton(top, "Целиком", "align", () => this.fit(false), this.board ? "Вся доска на экране" : "Вся схема на экране");
		if (host.onUp) this.buttons.up = this.topButton(top, "Выше", "up", () => this.goUp(), "На древо выше");
		this.buttons.undo = this.topButton(top, "Отменить", "undo", () => this.undo(), "Отменить");
		// «Показ» (1.0): по шагам во весь экран; на iPhone — в меню вкладки
		this.buttons.show = this.topButton(top, "Показ", "show", () => this.startShow(), this.board ? "Показ: доска по шагам во весь экран" : "Показ: схема по шагам во весь экран");
		this.buttons.show.classList.add("mappa-show-open");
		// «Выгрузить» (1.0): картинка и PDF; где сохраняют только картинку — «Картинкой», как было
		if (host.onSaveFile) this.buttons.image = this.topButton(top, "Выгрузить", "export", () => this.openExport(), "Выгрузить: картинка, PDF");
		else if (host.onSaveImage) this.buttons.image = this.topButton(top, "Картинкой", "image", () => void this.saveImage(), "Сохранить картинкой (PNG)");
		if (host.onShowText) this.buttons.text = this.topButton(top, "Списком", "text", () => this.showText(), "Показать списком в заметке");
		this.el.appendChild(top);

		this.viewport = el(d, "div", "mappa-viewport mappa-sch-viewport");
		this.viewport.tabIndex = -1;
		const ground = el(d, "div", "mappa-ground");
		ground.appendChild(el(d, "div", "mappa-grain"));
		// сетка точек — в «Выборе»: к ней притягиваются узлы
		this.gridEl = el(d, "div", "mappa-sch-grid");
		ground.appendChild(this.gridEl);
		this.viewport.appendChild(ground);
		this.el.appendChild(this.viewport);
		this.canvas = new SchemaCanvas(this.viewport, {
			interactive: true,
			linkExists: host.linkExists,
			doorOf: host.doorOf ? (t) => host.doorOf!(t) : undefined,
			embedOf: host.embedOf ? (t) => host.embedOf!(t) : undefined,
			fillWindow: host.fillWindow ? (b, t) => host.fillWindow!(b, t) : undefined,
			echoOf: host.echoOf ? (t, id) => host.echoOf!(t, id) : undefined,
			sourceOf: host.sourceOf ? (l) => host.sourceOf!(l) : undefined,
			onShown: () => this.catchUp(),
			onBuilt: () => {
				this.threadsDirty = true;
				this.queueThreads();
			},
			onLaidOut: () => {
				this.miniDirty = true;
				this.queueThreads();
			},
		});
		this.overlay = d.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
		this.overlay.classList.add("mappa-sch-overlay");
		this.overlay.setAttribute("aria-hidden", "true");
		this.viewport.appendChild(this.overlay);
		if (host.threadsOf) {
			this.threads = new ThreadLayer(this.viewport, {
				rectOf: (id) => this.screenRectOf(id),
				element: (id) => this.canvas.elementOf(id),
				selected: () => this.primary,
				cards: () => this.canvas.cardRects().map((r) => this.toScreenRect(r)),
			});
			this.threads.setMode(host.threadMode?.() ?? "quiet");
			const tb = el(d, "button", "mappa-btn mappa-threads-btn");
			tb.type = "button";
			bindTap(tb, () => this.cycleThreadMode());
			this.viewport.appendChild(tb);
			this.threadsBtn = tb;
		}
		this.lensRow = el(d, "div", "mappa-sch-lenses");
		this.viewport.appendChild(this.lensRow);
		this.legend = el(d, "div", "mappa-sch-legend");
		this.viewport.appendChild(this.legend);
		this.player = el(d, "div", "mappa-sch-player");
		this.player.style.display = "none";
		this.viewport.appendChild(this.player);
		this.pickEl = el(d, "div", "mappa-sch-pick");
		this.pickEl.style.display = "none";
		this.pickEl.addEventListener("pointerdown", (e) => e.stopPropagation());
		this.viewport.appendChild(this.pickEl);
		this.hintEl = el(d, "div", "mappa-hint");
		this.viewport.appendChild(this.hintEl);
		// «?» в углу — жесты поверх схемы (0.8) и доски (0.10)
		this.help = new GestureHelp(this.el, this.board ? BOARD_GESTURES : SCHEMA_GESTURES, () => !this.destroyed && this.viewport.focus({ preventScroll: true }));
		helpButton(this.viewport, () => this.showHelp());
		// уголок только рисуется: касание в его зоне ловит схема (см. inResizeZone)
		this.resizeEl = el(d, "div", "mappa-resize");
		this.resizeEl.setAttribute("aria-hidden", "true");
		this.viewport.appendChild(this.resizeEl);
		if (this.board) {
			this.miniEl = el(d, "div", "mappa-mini");
			this.miniEl.setAttribute("role", "img");
			this.miniEl.setAttribute("aria-label", "Мини-карта доски");
			this.viewport.appendChild(this.miniEl);
			this.bindMini(this.miniEl);
		}
		this.entrancesEl = el(d, "div", "mappa-entrances");
		this.entrancesEl.style.display = "none";
		this.viewport.appendChild(this.entrancesEl);
		for (const ov of [this.lensRow, this.legend, this.player]) ov.addEventListener("pointerdown", (e) => e.stopPropagation());

		const bottom = el(d, "div", "mappa-bar mappa-bottom mappa-sch-bottom");
		this.actions = el(d, "div", "mappa-sch-actions");
		const modes = el(d, "div", "mappa-sch-modes");
		modes.setAttribute("role", "tablist");
		// доска: «Смотреть», «Выбор», «Связь» — областей на доске не рисуют
		for (const m of MODES) {
			if (this.board && m.id === "area") continue;
			const b = el(d, "button", "mappa-btn mappa-sch-mode");
			b.type = "button";
			b.dataset.mode = m.id;
			b.setAttribute("role", "tab");
			b.title = m.title;
			b.setAttribute("aria-label", m.label);
			b.append(el(d, "span", `mappa-pix mappa-pix-mode-${m.id}`), el(d, "span", "mappa-sch-mode-label", m.label));
			bindTap(b, () => this.setMode(m.id));
			modes.appendChild(b);
			this.modeBtns.set(m.id, b);
		}
		const add = (key: string, label: string, title: string, fn: () => void, cls = "") => {
			this.buttons[key] = this.button(this.actions, label, `mappa-btn mappa-sch-act ${cls}`.trim(), fn, title);
		};
		if (this.board) add("add", "＋ Добавить", "Текст, древо или схему, заметку, картинку, рукописный лист, источник", () => this.openAddSheet());
		else add("add", "+ Узел", "Новый узел посередине экрана", () => this.addNodeHere());
		// на доске текст правят касанием выбранного (и «Свойства» → «Править текст»): внизу места на iPhone мало
		if (!this.board) add("edit", "Подпись", "Править подпись", () => this.editPrimary());
		add("look", "Стиль", this.board ? "Цвет; у текста — размер и начертание" : "Цвет узла, вид связи, что подписано на узле", () => this.openPane("look"));
		add("info", "Свойства", this.board ? "Что это и что с ним сделать: открыть, связи, прикреплённое" : "Всё об узле: поля, области, связи, прикреплённое", () => this.openPane("item"));
		add("remove", "Удалить", "Удалить выбранное", () => this.removeSelected(), "mod-warning");
		bottom.append(this.actions, modes);
		this.el.appendChild(bottom);

		this.input = new CardInput({
			onInput: () => this.relayoutKeeping(true),
			onEnter: () => this.stopEditing(),
			onKey: (e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					this.stopEditing();
				}
			},
			onBlur: () => {
				window.setTimeout(() => {
					if (!this.destroyed && this.editing && !this.input.focused) this.commitEdit();
				}, 0);
			},
		});
		parent.appendChild(this.el);
		this.bindViewport();
	}

	// ── общее с картой (MapEditorLike) ──

	get map(): MapDoc {
		return this.doc;
	}

	private get model(): SchemaModel {
		return this.canvas.model!;
	}

	start() {
		this.canvas.setDoc(this.doc);
		this.restoreView();
		this.markNarrow();
		this.fit(true);
		// пустая схема (один узел) открывается в «Выборе»: сразу видно «+ Узел» и сетку
		if (this.model.nodes.length <= 1 && !this.model.links.length) this.setMode("select");
		const want = this.opts.selectPath ? this.doc.byPath(this.opts.selectPath) : null;
		if (want && !want.isRoot) {
			const it = this.ownerItemOf(want);
			if (it) {
				this.select(it.id);
				if (!this.opts.camera) this.centerOn(it.id);
			}
		}
		// перечитали ту же схему (правка снаружи — 0.9): вид как был
		if (this.opts.camera) this.applyCamera(this.opts.camera);
		this.updateChrome();
		this.viewport.focus({ preventScroll: true });
		if (this.opts.arrive === "in" && !this.reduceMotion()) this.el.classList.add("is-arriving");
		// первая открытая доска — жесты доски сами, один раз (0.10)
		if (this.board && this.host.helpOnce?.("board")) this.help.show(NEWS_BOARD);
		this.canvas.afterFonts(() => !this.destroyed && this.relayoutKeeping(true));
	}

	committedDoc(): MapDoc {
		if (this.editing && this.editIsNew && this.editSnapshot) return this.editSnapshot;
		return this.doc;
	}

	/** вид сейчас: середина экрана в координатах схемы (они не зависят от того, как лист собран) — 0.9 */
	viewCamera(): Camera | null {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (!vw || !vh || !this.scale) return null;
		return {
			s: this.scale,
			x: (vw / 2 - this.tx) / this.scale - this.canvas.originX,
			y: (vh / 2 - this.ty) / this.scale - this.canvas.originY,
			sel: this.selectedPath(),
		};
	}

	private applyCamera(cam: Camera) {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		if (!vw || !vh || !isFinite(cam.s) || !isFinite(cam.x) || !isFinite(cam.y)) return;
		this.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, cam.s));
		this.tx = vw / 2 - (cam.x + this.canvas.originX) * this.scale;
		this.ty = vh / 2 - (cam.y + this.canvas.originY) * this.scale;
		this.applyTransform();
	}

	/** правку сейчас не перебьёшь: не печатают, не тянут, лист закрыт (0.9) */
	isIdle(): boolean {
		// идёт показ — приехавшее с другого устройства подождёт его конца
		return !this.editing && !this.live && !this.resizing && this.gesture.kind === "none" && !this.sheetEl && !this.help.isOpen && !this.showing;
	}

	selectedPath(): number[] | null {
		if (this.primary === null) return null;
		const n = this.doc.find(this.primary);
		return n ? this.doc.pathOf(n) : null;
	}

	flush() {
		if (this.editing) this.commitEdit();
	}

	destroy() {
		// закрыли посреди показа — сначала вернуть вид, как был
		this.showing?.controls.close();
		this.stopLive();
		if (this.resizing?.frame) cancelAnimationFrame(this.resizing.frame);
		this.resizing = null;
		this.destroyed = true;
		this.help.close(true);
		this.exportSheet?.close(true);
		window.clearTimeout(this.pressTimer);
		window.clearTimeout(this.flashTimer);
		if (this.threadsRaf !== null) cancelAnimationFrame(this.threadsRaf);
		this.threads?.destroy();
		this.input.detach();
		for (const c of this.cleanups) c();
		this.canvas.destroy();
		this.el.remove();
	}

	onResize() {
		this.catchUp();
		this.markNarrow();
		this.applyTransform();
		if (this.editing) this.ensureVisible(this.editing.id, true);
		// идёт показ — тот же шаг в новом размере
		if (this.showing) this.showStep(this.showing.controls.index, 0);
	}

	// ── «Показ» (1.0): по шагам во весь экран. Схема с маршрутом — по маршруту, иначе — как читают страницу;
	//    в конце — всё целиком ──

	private showing: {
		controls: ShowControls;
		ids: number[];
		route: number | null;
		keep: { view: View; primary: number | null; multi: number[]; mode: SchemaMode };
		stop: () => void;
		offResize: () => void;
	} | null = null;

	startShow() {
		if (this.showing || this.destroyed || this.exporting) return;
		if (this.editing) this.stopEditing();
		if (this.live) this.stopLive();
		if (this.sheet || this.sheetEl) this.closeSheet();
		this.hidePick();
		this.exportSheet?.close(true);
		this.help.close(true);
		// маршрут схемы: идущий сейчас или первый
		const routeAt = !this.board && this.doc.routes.length ? (this.routePlay?.index ?? 0) : null;
		const routeIds = routeAt !== null ? routeNodes(this.model, this.doc.routes[routeAt]).map((n) => n.id) : [];
		const route = routeIds.length >= 2 ? routeAt : null;
		const ids = route !== null ? routeIds : readingOrder(this.model.nodes.map((n) => ({ id: n.id, r: this.canvas.rectOf(n.id) })).filter((x): x is { id: number; r: Rect } => !!x.r)).map((x) => x.id);
		if (!ids.length) return;
		this.routePlay = null;
		const keep = { view: { tx: this.tx, ty: this.ty, scale: this.scale }, primary: this.primary, multi: [...this.multi], mode: this.mode };
		this.select(null);
		this.el.classList.add("is-showing");
		const win = this.el.ownerDocument.defaultView;
		const resize = () => this.onResize();
		win?.addEventListener("resize", resize);
		const label = (i: number) => {
			if (i >= ids.length) return this.board ? "Вся доска" : "Вся схема";
			const it = this.model.byId.get(ids[i]);
			const n = this.doc.find(ids[i]);
			return (it && "label" in it && it.label) || (n ? plainText(n.text) : "") || "…";
		};
		const controls = new ShowControls(this.el, ids.length + 1, { step: (i) => this.showStep(i), label, end: () => this.endShow() });
		this.showing = { controls, ids, route, keep, stop: () => {}, offResize: () => win?.removeEventListener("resize", resize) };
		this.markNarrow();
		controls.go(0);
	}

	private showStep(i: number, ms = 550) {
		const s = this.showing;
		if (!s) return;
		s.stop();
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		let to: View | null;
		if (i >= s.ids.length) {
			this.canvas.setSelection([], null);
			if (s.route !== null) this.setView({ route: { ids: s.ids, step: s.ids.length - 1 } }, false);
			to = frameView([{ x: 0, y: 0, w: this.canvas.width, h: this.canvas.height }], vw, vh, { min: MIN_SCALE, max: 1 });
		} else {
			const id = s.ids[i];
			// маршрут — пройденный путь виден линией; иначе текущее — выбранным
			if (s.route !== null) this.setView({ route: { ids: s.ids, step: i } }, false);
			else this.canvas.setSelection([id], id);
			const r = this.canvas.rectOf(id);
			to = r ? frameView([r], vw, vh, { min: MIN_SCALE, max: this.board ? 1.5 : 1.6 }) : null;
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
		if (s.route !== null) this.setView({ route: null }, false);
		this.el.classList.remove("is-showing");
		this.markNarrow();
		this.tx = s.keep.view.tx;
		this.ty = s.keep.view.ty;
		this.scale = s.keep.view.scale;
		this.applyTransform();
		this.select(s.keep.primary !== null && this.doc.find(s.keep.primary) ? s.keep.primary : null, s.keep.multi.filter((id) => !!this.doc.find(id)));
		this.updateChrome();
		this.viewport.focus({ preventScroll: true });
	}

	/** «?»: жесты поверх схемы */
	showHelp() {
		if (this.editing) this.stopEditing();
		if (this.sheetEl) this.closeSheet();
		this.help.show();
	}

	setTrail(items: TrailItem[]) {
		const t = this.trailEl;
		t.replaceChildren();
		this.el.classList.toggle("has-trail", items.length > 0);
		items.forEach((item, i) => {
			const b = el(t.ownerDocument, "button", "mappa-crumb" + (item.tree ? " is-tree" : " is-via"), item.label || "…");
			b.type = "button";
			b.title = item.label;
			bindTap(b, () => this.host.onTrail?.(i));
			t.appendChild(b);
			t.appendChild(el(t.ownerDocument, "span", "mappa-crumb-sep", "›"));
		});
		t.scrollLeft = t.scrollWidth;
	}

	setRoutes(items: { labels: string[]; loop: boolean }[], onTap: (i: number) => void) {
		const box = this.entrancesEl;
		const d = box.ownerDocument;
		box.replaceChildren();
		box.classList.remove("is-open");
		box.style.display = items.length ? "" : "none";
		this.el.classList.toggle("has-entrances", items.length > 0);
		if (!this.destroyed) this.updateChrome();
		if (!items.length) return;
		const n = items.length;
		const word = n % 10 === 1 && n % 100 !== 11 ? "путь" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "пути" : "путей";
		const toggle = el(d, "button", "mappa-entrance mappa-routes-btn", `+${n} ${word}`);
		toggle.type = "button";
		toggle.title = "Другие пути наверх";
		bindTap(toggle, () => box.classList.toggle("is-open"));
		box.appendChild(toggle);
		const list = el(d, "div", "mappa-routes");
		items.forEach((r, i) => {
			const b = el(d, "button", "mappa-entrance mappa-route" + (r.loop ? " is-loop" : ""), (r.loop ? "↻ " : "") + r.labels.join(" › "));
			b.type = "button";
			b.prepend(doorIcon(d, 12));
			bindTap(b, () => {
				box.classList.remove("is-open");
				onTap(i);
			});
			list.appendChild(b);
		});
		box.appendChild(list);
	}

	refreshDoors() {
		if (this.destroyed || this.editing || this.resizing || this.gesture.kind !== "none") return;
		// заметку правят прямо в окне — узлы не строим заново, догоним после правки
		if (this.live) {
			this.doorsPending = true;
			return;
		}
		this.rebuild();
	}

	refreshThreads() {
		if (this.destroyed) return;
		// подлинники двойников могли переименовать — перерисовать
		let echo = false;
		for (const n of this.doc.walk()) if (this.canvas.elementOf(n.id)?.dataset.echo) echo = true;
		if (echo) return this.refreshDoors();
		this.threadsDirty = true;
		this.queueThreads();
	}

	refreshWindows(files = false) {
		if (this.destroyed || !this.canvas.hasEmbeds()) return;
		if (files) this.refreshDoors();
		else this.canvas.refreshWindows();
	}

	assignBlockId(path: number[], bid: string): string | null {
		const node = this.doc.byPath(path);
		if (!node || node.isRoot) return null;
		if (node.bid) return node.bid;
		node.bid = bid;
		this.changed();
		return bid;
	}

	/** «Частью древа…» в схему не делается: дверь ставится на прикреплённое к узлу */
	appendChildText(path: number[], text: string): number[] | null {
		const node = this.doc.byPath(path);
		if (!node || node.isRoot) return null;
		const snap = this.doc.clone();
		const n = attachTo(node, text);
		this.pushHistory(snap);
		this.rebuild();
		this.changed();
		return this.doc.pathOf(n);
	}

	/** в схему древо не вливается */
	async mergeAt(): Promise<boolean> {
		return false;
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

	private topButton(bar: HTMLElement, label: string, iconName: string, action: () => void, title: string): HTMLButtonElement {
		const b = this.button(bar, "", "mappa-btn mappa-top-btn", action, title);
		const d = bar.ownerDocument;
		b.append(el(d, "span", `mappa-pix mappa-pix-${iconName}`), el(d, "span", "mappa-top-label", label));
		return b;
	}

	private markNarrow() {
		const w = this.el.clientWidth;
		if (w) this.el.classList.toggle("is-narrow", w < 640);
	}

	private reduceMotion(): boolean {
		return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
	}

	private done() {
		this.flush();
		this.host.onDone();
	}

	private showText() {
		this.flush();
		this.host.onShowText?.();
	}

	private goUp() {
		if (!this.host.onUp || !this.host.canUp?.()) return;
		this.flush();
		this.host.onUp();
	}

	private flash(text: string, ms = 2600) {
		this.flashText = text;
		window.clearTimeout(this.flashTimer);
		this.flashTimer = window.setTimeout(() => {
			this.flashText = "";
			if (!this.destroyed) this.updateChrome();
		}, ms);
		this.updateChrome();
	}

	// ── режим ──

	setMode(mode: SchemaMode) {
		if (this.editing) this.stopEditing();
		this.stopLive();
		this.hidePick();
		if (this.mode === mode) return;
		this.mode = mode;
		// в «Связи» и «Области» рамкой выбранные узлы не нужны
		if (mode !== "select" && this.multi.size > 1) this.select(this.primary);
		this.placeGrid();
		this.updateChrome();
	}

	get modeNow(): SchemaMode {
		return this.mode;
	}

	private updateChrome() {
		if (this.destroyed) return;
		const m = this.canvas.model;
		this.titleEl.textContent = plainText(this.doc.rootLabel()) || kindName(this.doc.kind);
		this.buttons.undo.disabled = this.history.length === 0 && !this.editing;
		if (this.buttons.up) this.buttons.up.disabled = !this.host.canUp?.();
		for (const [id, b] of this.modeBtns) {
			const on = id === this.mode;
			b.classList.toggle("is-on", on);
			b.setAttribute("aria-selected", on ? "true" : "false");
		}
		this.el.dataset.mode = this.mode;
		const it = this.primary !== null ? this.itemOf(this.primary) : null;
		const att = this.primary !== null && !it ? this.doc.find(this.primary) : null;
		const sel = this.mode === "select";
		const show = (key: string, on: boolean, enabled = true) => {
			const b = this.buttons[key];
			if (!b) return;
			b.style.display = on ? "" : "none";
			b.disabled = !enabled;
		};
		show("add", sel || (this.board && this.mode === "look"));
		show("edit", sel, !!it && "kind" in it ? it.kind === "node" : !!att);
		show("look", sel, !!it);
		show("info", true, !!it || !!att);
		show("remove", this.mode !== "look", !!it || !!att || this.multi.size > 0);
		this.el.classList.toggle("is-typing", !!this.editing);
		this.hintEl.textContent = this.hint(it, att);
		this.placeResize();
		this.drawMini();
		if (m) {
			this.renderLenses(m);
			this.renderLegend(m);
		}
		this.renderPlayer();
	}

	private hint(it: SItem | SLink | null, att: MapNode | null): string {
		if (this.flashText && this.gesture.kind === "none" && !this.editing && !this.live && !this.resizing) return this.flashText;
		const g = this.gesture;
		const what = this.board ? "элемент" : "узел";
		if (g.kind === "move") return this.multi.size > 1 ? (this.board ? "Тяни — едут все выбранные" : "Тяни — едут все выбранные узлы") : `Тяни — ${what} встанет туда; линии — к соседям по вертикали и горизонтали`;
		if (g.kind === "wire") return g.to !== null ? (this.board ? "Отпусти — связь сюда" : "Отпусти — связь к этому узлу") : this.board ? "Веди к другому элементу — связь" : "Веди к узлу — связь";
		if (g.kind === "lasso") return "Обведи узлы и отпусти — область";
		if (g.kind === "rect") return "Рамка: отпусти — выбраны узлы внутри";
		if (this.editing) return "Return — готово";
		if (this.live) return "Правка заметки прямо в окне. Касание мимо окна — готово";
		if (this.resizing) return this.canvas.kindOf(this.resizing.id) ? "Тяни — размер. Двойное касание уголка — обычный размер" : "Тяни — ширина текста. Двойное касание уголка — ширина сама";
		if (this.pick) return "Выбери тип связи";
		const area = it && "kind" in it && it.kind === "area" ? it : null;
		// источник (0.12): ещё касание — открыть
		const srcId = att?.id ?? (it && "kind" in it && it.kind === "node" ? it.id : null);
		const src = srcId !== null && (this.mode === "look" || this.mode === "select") && this.multi.size <= 1 ? this.canvas.sourceOf(srcId) : null;
		if (src) return sourceHint(src).replace("«⋯»", "«Свойства»");
		if (this.board && this.mode === "look") {
			if (att) return "Прикреплённое: ещё касание — открыть";
			if (it) return "Ещё касание — открыть: древо — войти, окно заметки — писать в нём. Долгое касание — «Свойства»";
			return "Смотреть: ничего не сдвинется. Тяни пальцем — двигать доску, двумя — крупнее. «＋ Добавить» — древо, заметку, картинку";
		}
		if (this.board && this.mode === "select" && this.multi.size <= 1) {
			if (it) return "Тяни — переедет. Уголок — размер. Ещё касание — текст или открыть";
			return "Выбор: тяни — переедет, от пустого места — рамка. Двойное касание — текст прямо там";
		}
		switch (this.mode) {
			case "look":
				if (att) return "Прикреплённое: ещё касание — открыть";
				if (it) return "Ещё касание — открыть (дверь, окно, подлинник). «Свойства» — всё о нём";
				return "Смотреть: узлы не сдвинутся. Коснись узла — сводка. Тяни пальцем — двигать схему, двумя — крупнее";
			case "select":
				if (this.multi.size > 1) return `Выбрано узлов: ${this.multi.size}. Тяни любой — поедут все`;
				if (it) return "Тяни узел — переедет. Ещё касание — подпись. Двойное касание пустого места — новый узел";
				return "Выбор: тяни узел — переедет, от пустого места — рамка. Двойное касание — новый узел";
			case "link":
				return this.board ? "Связь: тяни от одного элемента к другому. Коснись линии — её тип и подпись" : "Связь: тяни от узла к узлу. Коснись линии — её тип и подпись";
			case "area":
				if (area) return `«${area.label}»: коснись узла — добавить или убрать. Обведи пальцем — новая область`;
				return "Область: обведи узлы пальцем. Коснись подписи области — выбрать её";
		}
	}

	// ── выбор ──

	/** что под id: узел, область или связь схемы (прикреплённое — нет) */
	private itemOf(id: number): SItem | SLink | null {
		return this.canvas.model?.byId.get(id) ?? null;
	}

	/** узел, область или связь, к которой относится пункт (поле, прикреплённое) */
	private ownerItemOf(n: MapNode): SItem | SLink | null {
		for (let x: MapNode | null = n; x && !x.isRoot; x = x.parent) {
			const it = this.itemOf(x.id);
			if (it) return it;
		}
		return null;
	}

	private select(primary: number | null, multi?: Iterable<number>) {
		this.primary = primary;
		this.multi = new Set(multi ?? []);
		if (primary !== null) {
			const it = this.itemOf(primary);
			if (it && "kind" in it && it.kind === "node") this.multi.add(primary);
		}
		if ((this.sheet && this.sheet.id !== primary) || this.adding) this.closeSheet();
		this.canvas.setSelection([...this.multi], primary);
		this.updateChrome();
		this.queueThreads();
	}

	// ── вид: сдвиг, масштаб, подгонка ──

	private toStage(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.viewport.getBoundingClientRect();
		return { x: (clientX - r.left - this.tx) / this.scale, y: (clientY - r.top - this.ty) / this.scale };
	}

	private local(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.viewport.getBoundingClientRect();
		return { x: clientX - r.left, y: clientY - r.top };
	}

	private toScreen(x: number, y: number): { x: number; y: number } {
		return { x: this.tx + x * this.scale, y: this.ty + y * this.scale };
	}

	private toScreenRect(r: Rect): Rect {
		return { x: this.tx + r.x * this.scale, y: this.ty + r.y * this.scale, w: r.w * this.scale, h: r.h * this.scale };
	}

	private screenRectOf(id: number): Rect | null {
		// нить связи-пункта рисуется от узла, к которому связь относится
		const it = this.itemOf(id);
		const own = it && "owner" in it ? it.owner.id : id;
		const r = this.canvas.rectOf(own);
		return r ? this.toScreenRect(r) : null;
	}

	private applyTransform() {
		if (this.canvas.needsCatchUp()) this.catchUp();
		this.canvas.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
		this.canvas.setScale(this.scale);
		const detail = detailAt(this.scale);
		if (this.el.dataset.detail !== detail) this.el.dataset.detail = detail;
		// «−» и «+N» у прикреплённого — одного размера на экране при любом масштабе
		this.canvas.setFoldScale((1 / Math.max(this.scale, 0.05)).toFixed(3));
		this.placeGrid();
		this.drawOverlay();
		this.placePick();
		this.queueThreads();
		this.placeResize();
		this.drawMini();
	}

	/** точки сетки — на кратных шагу местах схемы; издали шаг крупнее, чтобы точки не сливались */
	private placeGrid() {
		if (this.mode !== "select") return;
		let step = GRID * 2;
		while (step * this.scale < 14) step *= 2;
		const px = step * this.scale;
		const mod = (v: number) => ((v % px) + px) % px;
		const g = this.gridEl.style;
		g.backgroundSize = `${px.toFixed(2)}px ${px.toFixed(2)}px`;
		g.backgroundPosition = `${(mod(this.tx + this.canvas.originX * this.scale) - px / 2).toFixed(2)}px ${(mod(this.ty + this.canvas.originY * this.scale) - px / 2).toFixed(2)}px`;
	}

	private catching = false;
	private catchUp() {
		if (this.catching || this.destroyed || !this.canvas.needsCatchUp() || !this.canvas.isShown()) return;
		if (this.editing || this.gesture.kind !== "none") return;
		this.catching = true;
		try {
			this.rebuild();
		} finally {
			this.catching = false;
		}
	}

	/** вся схема на экране */
	fit(first: boolean) {
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const w = this.canvas.width;
		const h = this.canvas.height;
		if (!vw || !vh || !w || !h) return;
		const s = Math.min(1, (vw - 16) / w, (vh - 16) / h);
		this.scale = Math.max(first ? 0.3 : MIN_SCALE, s);
		this.tx = (vw - w * this.scale) / 2;
		this.ty = (vh - h * this.scale) / 2;
		if (h * this.scale > vh) this.ty = 8;
		this.applyTransform();
	}

	private centerOn(id: number) {
		const c = this.canvas.centerOf(id);
		if (!c) return;
		this.tx = this.viewport.clientWidth / 2 - c.x * this.scale;
		this.ty = this.viewport.clientHeight / 2 - c.y * this.scale;
		this.applyTransform();
	}

	/** видимая часть схемы в её координатах: без того, что закрыла клавиатура (0.8) */
	private visibleBox(): { x: number; y: number; w: number; h: number } {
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

	/** узел виден (с полями от краёв), не под листом и не под клавиатурой: на iPhone лист снизу, на iPad — справа.
	 *  comfy — выехала клавиатура: подпись в нижней части видимого встаёт повыше (к ~40 % высоты), плавно */
	private ensureVisible(id: number, comfy = false) {
		const it = this.itemOf(id);
		const r0 = this.canvas.rectOf(id) ?? (it && "owner" in it ? this.canvas.rectOf(it.owner.id) : null);
		if (!r0) return;
		const r = this.toScreenRect(r0);
		const vis = this.visibleBox();
		const m = this.editing ? 28 : 16;
		const left = vis.x + m;
		let right = vis.x + vis.w - m;
		const top = vis.y + m + 40;
		let bottom = vis.y + vis.h - m - 40;
		const sh = this.sheetEl?.getBoundingClientRect();
		if (sh && sh.width && sh.height) {
			const vr = this.viewport.getBoundingClientRect();
			if (sh.left - vr.left > vis.w * 0.3) right = Math.min(right, sh.left - vr.left - m);
			else if (sh.top - vr.top > 60) bottom = Math.min(bottom, sh.top - vr.top - m);
		}
		let dx = 0;
		let dy = 0;
		if (r.x + r.w > right) dx = right - (r.x + r.w);
		if (r.x + dx < left) dx = left - r.x;
		if (r.y + r.h > bottom) dy = bottom - (r.y + r.h);
		if (r.y + dy < top) dy = top - r.y;
		const keyboard = this.el.classList.contains("is-keyboard") || vis.h < this.viewport.clientHeight - 120;
		if (comfy && this.editing && keyboard) {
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

	/** плавный сдвиг схемы (клавиатура выехала): ~0,2 с; палец тронул схему — сдвиг прерывается */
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
		const step = (now: number) => {
			if (this.destroyed || id !== this.glideId) return;
			const t = Math.min(1, (now - t0) / 200);
			const u = 1 - Math.pow(1 - t, 3);
			this.tx = x0 + dx * u;
			this.ty = y0 + dy * u;
			this.applyTransform();
			if (t < 1) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	}

	private zoomAt(localX: number, localY: number, next: number) {
		const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
		const sx = (localX - this.tx) / this.scale;
		const sy = (localY - this.ty) / this.scale;
		this.scale = s;
		this.tx = localX - sx * s;
		this.ty = localY - sy * s;
		this.applyTransform();
	}

	/** пересобрать схему, не сдвигая её на экране (начало координат листа могло уехать) */
	private rebuild() {
		// узлы строятся заново — окно с правкой тоже: правка заканчивается (записав текст)
		this.stopLive();
		const ox = this.canvas.originX;
		const oy = this.canvas.originY;
		const had = this.canvas.width > 0;
		this.canvas.rebuild();
		if (had) {
			this.tx += (ox - this.canvas.originX) * this.scale;
			this.ty += (oy - this.canvas.originY) * this.scale;
		}
		// выбранное могли убрать
		if (this.primary !== null && !this.doc.find(this.primary)) this.primary = null;
		for (const id of [...this.multi]) if (!this.doc.find(id)) this.multi.delete(id);
		this.canvas.setSelection([...this.multi], this.primary);
		this.applyTransform();
		this.updateChrome();
		if (this.sheet) this.renderSheet();
	}

	/** разложить заново (размеры поменялись) — схема стоит на месте экрана */
	private relayoutKeeping(measure: boolean) {
		const ox = this.canvas.originX;
		const oy = this.canvas.originY;
		this.canvas.relayout(measure);
		this.tx += (ox - this.canvas.originX) * this.scale;
		this.ty += (oy - this.canvas.originY) * this.scale;
		this.applyTransform();
	}

	// ── правка и запись ──

	private pushHistory(snap: MapDoc) {
		this.history.push(snap);
		if (this.history.length > HISTORY_LIMIT) this.history.shift();
		this.future = [];
		this.nudgedAt = 0;
	}

	/** «Вернуть» отменённое (⇧⌘Z) */
	private redo() {
		if (this.editing) return;
		const next = this.future.pop();
		if (!next) return this.flash("Возвращать нечего");
		this.history.push(this.doc.clone());
		if (this.history.length > HISTORY_LIMIT) this.history.shift();
		this.nudgedAt = 0;
		carryIds(this.doc, next);
		const sel = this.primary;
		this.doc = next;
		this.canvas.doc = next;
		this.rebuild();
		this.select(sel !== null && this.doc.find(sel) ? sel : null);
		this.changed();
	}

	private changed() {
		this.changes++;
		this.updateChrome();
		this.host.onChange(this.committedDoc());
	}

	/** изменение: снимок для «Отменить», правка, пересборка, запись */
	private edit(fn: () => boolean | void, keepSheet = true): boolean {
		if (this.editing) this.commitEdit();
		const snap = this.doc.clone();
		if (fn() === false) return false;
		this.pushHistory(snap);
		const sheet = keepSheet ? this.sheet : null;
		this.rebuild();
		if (!keepSheet) this.closeSheet();
		else if (sheet && this.doc.find(sheet.id)) this.renderSheet();
		this.changed();
		return true;
	}

	private undo() {
		if (this.editing) {
			const node = this.editing;
			const wasNew = this.editIsNew;
			const snap = this.editSnapshot;
			this.editing = null;
			this.editIsNew = false;
			this.editSnapshot = null;
			this.input.blur();
			this.input.detach();
			if (wasNew && snap) {
				this.doc = snap;
				this.canvas.setDoc(this.doc);
				this.select(null);
				return this.updateChrome();
			}
			this.canvas.elementOf(node.id)?.classList.remove("is-editing");
			this.rebuild();
			return;
		}
		const prev = this.history.pop();
		if (!prev) return this.updateChrome();
		this.future.push(this.doc.clone());
		this.nudgedAt = 0;
		carryIds(this.doc, prev);
		const sel = this.primary;
		this.doc = prev;
		this.canvas.doc = prev;
		this.rebuild();
		this.select(sel !== null && this.doc.find(sel) ? sel : null);
		this.changed();
	}

	/** у узла есть id (на него ведут связи и области): поставить, если ещё нет */
	private ensureBid(node: MapNode): string | null {
		if (node.bid) return node.bid;
		if (!this.host.newBlockId) return null;
		node.bid = this.host.newBlockId();
		return node.bid;
	}

	// ── подписи: печать прямо в узле ──

	private editPrimary() {
		if (this.primary === null) return;
		const n = this.doc.find(this.primary);
		const it = this.itemOf(this.primary);
		if (!n) return;
		if (it && "owner" in it) return this.openPane("item");
		if (it && it.kind === "area") return this.openPane("item");
		this.startEdit(n);
	}

	private startEdit(node: MapNode, o: { isNew?: boolean; snapshot?: MapDoc; selectAll?: boolean } = {}) {
		if (this.editing && this.editing !== node) this.commitEdit();
		const nodeEl = this.canvas.elementOf(node.id);
		const textEl = nodeEl?.querySelector(":scope > .mappa-text") as HTMLElement | null;
		if (!nodeEl || !textEl) return;
		this.hidePick();
		this.closeSheet();
		this.editing = node;
		this.editIsNew = !!o.isNew;
		this.editSnapshot = o.snapshot ?? this.doc.clone();
		nodeEl.classList.add("is-editing");
		this.input.attach(textEl, node.text, { placeholder: "Узел", selectAll: o.selectAll });
		this.input.focus();
		this.input.select(!!o.selectAll);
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
		this.relayoutKeeping(true);
		this.ensureVisible(node.id, true);
		this.updateChrome();
	}

	private commitEdit() {
		const node = this.editing;
		if (!node || this.committing) return;
		this.committing = true;
		try {
			const value = this.input.value.replace(/\s*\n\s*/g, " ").replace(/\s+$/, "");
			this.editing = null;
			this.input.detach();
			this.canvas.elementOf(node.id)?.classList.remove("is-editing");
			const snap = this.editSnapshot;
			this.editSnapshot = null;
			if (!value.trim() && this.editIsNew) {
				// пустой новый узел исчезает
				if (node.parent?.isRoot) removeItem(this.doc, node);
				else if (node.parent) node.parent.children = node.parent.children.filter((c) => c !== node);
				this.select(null);
				this.rebuild();
				return;
			}
			if (value !== node.text || this.editIsNew) {
				if (snap) this.pushHistory(snap);
				node.text = value || node.text;
				this.rebuild();
				this.changed();
			} else this.rebuild();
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
	}

	// ── новый узел ──

	/** свободное место рядом с точкой (координаты схемы): не на другом узле.
	 *  На доске — по размерам: новое (size) не ляжет на окна и картинки */
	private freeSpot(x: number, y: number, size?: { w: number; h: number }): { x: number; y: number } {
		const snap = (v: number) => Math.round(v / GRID) * GRID;
		let p = { x: snap(x), y: snap(y) };
		if (this.board) return this.freeBoardSpot(p, size ?? { w: 160, h: 48 });
		const busy = (q: { x: number; y: number }) => this.model.nodes.some((n) => Math.hypot(n.x - q.x, n.y - q.y) < 70);
		for (let k = 0; k < 24 && busy(p); k++) p = { x: p.x + 80, y: p.y + (k % 2 ? 40 : 0) };
		return p;
	}

	private freeBoardSpot(p: { x: number; y: number }, s: { w: number; h: number }): { x: number; y: number } {
		const ox = this.canvas.originX;
		const oy = this.canvas.originY;
		const gap = 24;
		const boxes = this.canvas.nodeBoxes().map((b) => ({ x0: b.cx - ox - b.w / 2, y0: b.cy - oy - b.h / 2, x1: b.cx - ox + b.w / 2, y1: b.cy - oy + b.h / 2 }));
		const free = (q: { x: number; y: number }) => boxes.every((b) => q.x + s.w / 2 + gap <= b.x0 || q.x - s.w / 2 - gap >= b.x1 || q.y + s.h / 2 + gap <= b.y0 || q.y - s.h / 2 - gap >= b.y1);
		if (free(p)) return p;
		// кольцами всё дальше — ближайшее свободное место
		const step = GRID * 2;
		for (let ring = 1; ring <= 40; ring++) {
			const cands: { x: number; y: number }[] = [];
			for (let i = -ring; i <= ring; i++) {
				cands.push({ x: p.x + i * step, y: p.y - ring * step }, { x: p.x + i * step, y: p.y + ring * step }, { x: p.x - ring * step, y: p.y + i * step }, { x: p.x + ring * step, y: p.y + i * step });
			}
			cands.sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
			const hit = cands.find(free);
			if (hit) return hit;
		}
		return p;
	}

	private addNodeAt(x: number, y: number) {
		if (this.editing) this.commitEdit();
		const snap = this.doc.clone();
		const p = this.freeSpot(x, y);
		const n = addNode(this.doc, "", p.x, p.y, commonType(this.model));
		this.rebuild();
		this.select(n.id);
		this.startEdit(n, { isNew: true, snapshot: snap });
	}

	// ── доска (0.10): «＋ Добавить» ──

	/** лист «Добавить»: текст, древо или схема, новое древо, заметка, новая заметка, картинка */
	private openAddSheet() {
		if (this.editing) this.commitEdit();
		this.closeSheet();
		const d = this.el.ownerDocument;
		const box = el(d, "div", "mappa-sheet mappa-sch-sheet mappa-add-sheet");
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-label", "Добавить");
		box.addEventListener("pointerdown", (e) => e.stopPropagation());
		const head = el(d, "div", "mappa-sheet-head");
		head.appendChild(el(d, "div", "mappa-sheet-title", "Добавить"));
		const close = el(d, "button", "mappa-btn mappa-sheet-close", "✕");
		close.type = "button";
		close.setAttribute("aria-label", "Закрыть");
		bindTap(close, () => this.closeSheet());
		head.appendChild(close);
		box.appendChild(head);
		const h = this.host;
		const list = el(d, "div", "mappa-add-list");
		const item = (label: string, note: string, fn: () => void) => {
			const b = this.button(list, label, "mappa-btn mappa-sheet-item mappa-add-item", fn);
			b.setAttribute("aria-label", `${label} — ${note}`);
			b.appendChild(el(d, "span", "mappa-add-note", note));
		};
		// поле имени прямо в листе: «Новое древо…», «Новую заметку…»
		const ask = (placeholder: string, note: string, make: (name: string) => Promise<string | null>, live: boolean) => {
			list.replaceChildren();
			const row = el(d, "div", "mappa-sheet-row");
			const input = el(d, "input", "mappa-sheet-input");
			input.type = "text";
			input.placeholder = placeholder;
			input.setAttribute("aria-label", placeholder);
			const go = () => {
				const name = input.value.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
				if (!name) return input.focus();
				// новая заметка сразу правится в окне: клавиатура уже открыта — держим её
				if (live) this.raiseKeyboard();
				void this.addEmbed(make(name), live);
			};
			input.addEventListener("keydown", (e) => {
				e.stopPropagation();
				if (e.key === "Enter" && !e.isComposing) {
					e.preventDefault();
					go();
				} else if (e.key === "Escape") this.closeSheet();
			});
			row.appendChild(input);
			this.button(row, "Создать", "mappa-btn mod-cta mappa-sheet-add", go, "Создать и поставить на доску");
			list.appendChild(row);
			list.appendChild(el(d, "div", "mappa-sheet-note", note));
			window.setTimeout(() => !this.destroyed && input.isConnected && input.focus(), 30);
		};
		item("Текст", "Посередине экрана — сразу писать", () => {
			this.closeSheet();
			if (this.mode === "look") this.setMode("select");
			this.addNodeHere();
		});
		if (h.pickMap) item("Древо или схему…", "Живая карта окном; касание — войти в неё", () => void this.addEmbed(h.pickMap!()));
		if (h.createMap) item("Новое древо…", "Новая карта в папке карт — сразу на доске", () => ask("Центр нового древа", "Древо станет своей заметкой в папке карт и встанет на доску окном.", (n) => h.createMap!(n), false));
		if (h.pickNote) item("Заметку…", "Окном: начало заметки, правка прямо в нём", () => void this.addEmbed(h.pickNote!()));
		if (h.createNote) item("Новую заметку…", "Новая пустая заметка — окном на доске", () => ask("Имя заметки", "Заметка появится рядом с доской и встанет на неё окном — сразу писать.", (n) => h.createNote!(n), true));
		if (h.pickImage) item("Картинку…", "Из «Фото» или «Файлов»", () => void this.addEmbed(h.pickImage!()));
		if (h.createSheet && h.onOpenSheet) item("Рукописный лист", "Лист для Apple Pencil — окном на доске, сразу во весь экран", () => void this.addEmbed(h.createSheet!(), false, true));
		// источник (0.12): книга, цитата или закладка Читальни, сайт
		if (h.pickSource) item("Источник…", "Книга, цитата или закладка из Читальни, сайт", () => void this.addSource());
		box.appendChild(list);
		this.sheetEl = box;
		this.adding = true;
		this.el.appendChild(box);
		this.el.classList.add("has-sheet");
	}

	/** источник на доску (0.12): посередине экрана (рядом, если там занято) */
	private async addSource() {
		let text: string | null = null;
		try {
			text = (await this.host.pickSource?.()) ?? null;
		} catch (err) {
			console.error("Mappa: источник", err);
			this.flash("Не вышло добавить");
			return;
		}
		if (!text || this.destroyed) return this.dropKeyProxy();
		this.closeSheet();
		if (this.mode === "look") this.setMode("select");
		const r = this.viewport.getBoundingClientRect();
		const c = this.toStage(r.left + this.viewport.clientWidth / 2, r.top + this.viewport.clientHeight / 2);
		const s = this.canvas.toSchema(c.x, c.y);
		let id = -1;
		this.edit(() => {
			const p = this.freeSpot(s.x, s.y, { w: 250, h: 96 });
			id = addNode(this.doc, text!, p.x, p.y).id;
		}, false);
		this.dropKeyProxy();
		if (id < 0 || !this.doc.find(id)) return;
		this.select(id);
		this.ensureVisible(id);
		this.flash("Источник на доске. Ещё касание — открыть");
	}

	/** источник (0.12): книга с места чтения, книга на этом месте или страница сайта */
	private openSource(id: number): boolean {
		const n = this.doc.find(id);
		const info = this.canvas.sourceOf(id);
		const link = n && info ? soleSource(n.text) : null;
		if (!info || !link || !this.host.onOpenSource) return false;
		this.flush();
		this.host.onOpenSource(link, info);
		return true;
	}

	/** источник в листе свойств: открыть, карточка книги, конспект картой */
	private renderSourceActions(box: HTMLElement, node: MapNode, info: SourceInfo) {
		const link = soleSource(node.text);
		if (!link) return;
		const row = el(box.ownerDocument, "div", "mappa-sheet-attach mappa-src-actions");
		const act = (label: string, title: string, fn: () => void) => this.button(row, label, "mappa-btn mappa-sheet-item", fn, title);
		if (this.host.onOpenSource)
			act(sourceOpenLabel(info), "Открыть то, на что ссылается источник", () => {
				this.closeSheet();
				this.openSource(node.id);
			});
		if (info.kind !== "web" && info.card && this.host.onSourceAction) {
			act("Карточка книги", "Заметка Читальни об этой книге", () => {
				this.closeSheet();
				this.flush();
				this.host.onSourceAction!("card", link, info);
			});
			act("Конспект картой", "Главы — ветки, пункты скелета — глубже", () => {
				this.closeSheet();
				this.flush();
				this.host.onSourceAction!("outline", link, info);
			});
		}
		act("Изменить ссылку", "Править ссылку источника", () => {
			this.closeSheet();
			this.startEdit(node);
		});
		box.appendChild(row);
	}

	/** поставить вставку ![[…]] посередине экрана (рядом, если там занято) и выбрать её.
	 *  live — новая заметка: сразу курсор в её окне */
	private async addEmbed(pick: Promise<string | null>, live = false, sheet = false) {
		let link: string | null = null;
		try {
			link = await pick;
		} catch (err) {
			console.error("Mappa: добавить на доску", err);
			this.dropKeyProxy();
			this.flash("Не вышло добавить");
			return;
		}
		if (!link || this.destroyed) {
			this.dropKeyProxy();
			return;
		}
		this.closeSheet();
		if (this.mode === "look") this.setMode("select");
		const text = `![[${link}]]`;
		const emb = soleEmbed(text);
		// место — по будущему размеру: картинка, окно заметки, окно с картой
		const info = emb ? this.host.embedOf?.(emb.target) : null;
		const size = info?.sheet
			? { w: SHEET_WINDOW_W, h: Math.round((SHEET_WINDOW_W * info.sheet.h) / info.sheet.w) + 30 }
			: emb?.image
				? { w: PICTURE_W, h: Math.round(PICTURE_W * 0.66) }
				: info?.map
					? MAP_WINDOW_SIZE
					: WINDOW_SIZE;
		const r = this.viewport.getBoundingClientRect();
		const c = this.toStage(r.left + this.viewport.clientWidth / 2, r.top + this.viewport.clientHeight / 2);
		const s = this.canvas.toSchema(c.x, c.y);
		let id = -1;
		this.edit(() => {
			const p = this.freeSpot(s.x, s.y, size);
			id = addNode(this.doc, text, p.x, p.y).id;
		}, false);
		if (id < 0 || !this.doc.find(id)) return this.dropKeyProxy();
		this.select(id);
		this.ensureVisible(id);
		const name = link.split("|")[0].split("/").pop()!.replace(/\.md$/i, "");
		// новый рукописный лист — сразу во весь экран
		if (sheet && emb && this.host.onOpenSheet) {
			this.dropKeyProxy();
			this.flush();
			this.host.onOpenSheet(emb.target);
			return;
		}
		if (live && emb && this.host.editEmbed) {
			// новая заметка появляется в хранилище не сразу: окно ждёт её (до ~1,5 с), потом курсор в нём
			let tries = 0;
			const go = () => {
				if (this.destroyed || !this.doc.find(id) || this.primary !== id) return this.dropKeyProxy();
				const card = this.canvas.elementOf(id);
				if ((!card || card.classList.contains("is-missing")) && tries++ < 15) {
					window.setTimeout(go, 100);
					return;
				}
				if (!this.startLive(id, emb.target)) {
					this.dropKeyProxy();
					this.flash(`На доске: «${name}»`);
				}
			};
			window.requestAnimationFrame(go);
			return;
		}
		this.dropKeyProxy();
		this.flash(info?.map ? `На доске: «${name}». Ещё касание — войти` : emb?.image ? `На доске: «${name}»` : `На доске: «${name}». Ещё касание — правка в окне`);
	}

	private addNodeHere() {
		const c = this.toStage(this.viewport.getBoundingClientRect().left + this.viewport.clientWidth / 2, this.viewport.getBoundingClientRect().top + this.viewport.clientHeight / 2);
		const s = this.canvas.toSchema(c.x, c.y);
		this.addNodeAt(s.x, s.y);
	}

	// ── удалить ──

	private removeSelected() {
		const ids = new Set<number>(this.multi);
		if (this.primary !== null) ids.add(this.primary);
		if (!ids.size) return;
		// пустой список под меткой — уже не схема и не доска: заметка перестала бы открываться ими
		if (this.doc.root.children.every((n) => ids.has(n.id))) {
			this.flash(this.board ? "Всё с доски не убрать: пустой доска не бывает. Добавь другое — и убирай" : "Все узлы не убрать: пустой схема не бывает");
			return;
		}
		let what = "";
		this.edit(() => {
			let any = false;
			for (const id of ids) {
				const n = this.doc.find(id);
				if (!n) continue;
				const it = this.itemOf(id);
				if (it && !("owner" in it)) {
					any = removeItem(this.doc, n) || any;
					what = what ? "выбранное" : `«${it.label || "…"}»`;
				} else if (n.parent) {
					n.parent.children = n.parent.children.filter((c) => c !== n);
					any = true;
					what = what ? "выбранное" : it ? "связь" : "прикреплённое";
				}
			}
			return any;
		}, false);
		this.select(null);
		if (what) this.flash(`Удалено: ${what}. «Отменить» вернёт`);
	}

	// ── касания ──

	private bindViewport() {
		const v = this.viewport;
		const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
			target.addEventListener(type, fn as EventListener, o);
			this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, o));
		};
		on(v, "pointerdown", (e) => this.onDown(e));
		on(v, "pointermove", (e) => this.onMove(e));
		on(v, "pointerup", (e) => this.onUp(e));
		on(v, "pointercancel", (e) => this.onCancel(e));
		on(
			v,
			"touchstart",
			(e) => {
				e.stopPropagation();
				// в окне, где правят заметку, касание ставит курсор и листает — его не трогаем
				if (!this.input.contains(e.target) && !this.inLive(e.target) && !(e.target as Element).closest?.(".mappa-sch-pick, .mappa-sch-lenses, .mappa-sch-legend, .mappa-sch-player")) e.preventDefault();
			},
			{ passive: false },
		);
		on(v, "touchmove", (e) => e.stopPropagation(), { passive: true });
		on(v, "touchend", (e) => e.stopPropagation());
		on(
			v,
			"wheel",
			(e) => {
				// заметку в окне листает колесо, как обычно
				if (!(e.ctrlKey || e.metaKey) && this.inLive(e.target)) return;
				e.preventDefault();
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
		on(v, "mousedown", (e) => {
			if (this.editing && !this.input.contains(e.target)) e.preventDefault();
		});
		on(v, "keydown", (e) => this.onKey(e));
		on(v, "contextmenu", (e) => e.preventDefault());
		// клавиатура iPhone и iPad (0.8): правящаяся подпись встаёт над клавиатурой —
		// и там, где вкладка сама не уменьшается (вклейка, окно поверх): видимую часть знает visualViewport
		const vv = v.ownerDocument.defaultView?.visualViewport;
		if (vv) {
			let raf = 0;
			const update = () => {
				raf = 0;
				if (!this.destroyed && this.editing) this.ensureVisible(this.editing.id, true);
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

	private onKey(e: KeyboardEvent) {
		// клавиши из правящейся подписи и из заметки в окне сюда только всплывают
		if (this.editing || this.live || this.showing || e.defaultPrevented || (e.target as Element | null)?.closest?.(".mappa-node")) return;
		const mod = e.metaKey || e.ctrlKey;
		const key = e.key.toLowerCase();
		if (mod && (key === "z" || key === "я")) {
			// ⌘Z — отменить, ⇧⌘Z — вернуть
			e.preventDefault();
			if (e.shiftKey) this.redo();
			else this.undo();
		} else if (mod && (key === "y" || key === "н")) {
			e.preventDefault();
			this.redo();
		} else if (e.key.startsWith("Arrow") && !mod && !e.altKey) {
			// стрелки — к соседнему в ту сторону; ⇧ и стрелки — сдвинуть выбранное (в «Выборе»)
			e.preventDefault();
			const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
			const dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
			if (e.shiftKey) this.nudge(dx * GRID, dy * GRID);
			else this.stepTo(dx, dy);
		} else if (e.key === "Enter" && this.primary !== null && !this.pick && !this.sheet) {
			// Return — открыть: окно, древо, источник; нечего открывать — свойства
			e.preventDefault();
			if (!this.openThing(this.primary)) this.openPane("item");
		} else if ((e.key === " " || e.key === "F2") && this.primary !== null && !this.pick && !this.sheet) {
			// пробел — подпись (в «Смотреть» — сперва «Выбор»)
			e.preventDefault();
			const n = this.doc.find(this.primary);
			if (n && !soleEmbed(n.text) && !this.canvas.sourceOf(this.primary)) {
				if (this.mode === "look") this.setMode("select");
				this.editPrimary();
			}
		} else if ((e.key === "Delete" || e.key === "Backspace") && this.mode !== "look") {
			e.preventDefault();
			this.removeSelected();
		} else if (e.key === "Escape") {
			if (this.pick) this.hidePick();
			else if (this.sheet) this.closeSheet();
			else this.select(null);
		}
	}

	/** стрелка: выбрать ближайшее в ту сторону; ничего не выбрано — ближайшее к середине экрана */
	private stepTo(dx: number, dy: number) {
		const all = this.canvas.reachable();
		if (!all.length) return;
		const cur = this.primary !== null ? all.find((a) => a.id === this.primary) : undefined;
		let best: number | null = null;
		if (!cur) {
			const mid = this.toStage(this.viewport.getBoundingClientRect().left + this.viewport.clientWidth / 2, this.viewport.getBoundingClientRect().top + this.viewport.clientHeight / 2);
			let bd = Infinity;
			for (const a of all) {
				const d = Math.hypot(a.r.x + a.r.w / 2 - mid.x, a.r.y + a.r.h / 2 - mid.y);
				if (d < bd) {
					bd = d;
					best = a.id;
				}
			}
		} else {
			const cx = cur.r.x + cur.r.w / 2;
			const cy = cur.r.y + cur.r.h / 2;
			let bs = Infinity;
			for (const a of all) {
				if (a.id === cur.id) continue;
				const vx = a.r.x + a.r.w / 2 - cx;
				const vy = a.r.y + a.r.h / 2 - cy;
				const along = vx * dx + vy * dy;
				const across = Math.abs(vx * dy - vy * dx);
				// в ту сторону, не дальше ~55° от стрелки
				if (along <= 1 || across > along * 1.45) continue;
				const sc = along + across * 2;
				if (sc < bs) {
					bs = sc;
					best = a.id;
				}
			}
		}
		if (best === null) return;
		this.select(best);
		this.revealItem(best);
	}

	/** выбранное — в видимую часть экрана (если ушло за край) */
	private revealItem(id: number) {
		const r = this.screenRectOf(id);
		if (!r) return;
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const pad = 40;
		let sx = 0;
		let sy = 0;
		if (r.x < pad) sx = pad - r.x;
		else if (r.x + r.w > vw - pad) sx = Math.max(vw - pad - (r.x + r.w), pad - r.x);
		if (r.y < pad) sy = pad - r.y;
		else if (r.y + r.h > vh - pad) sy = Math.max(vh - pad - (r.y + r.h), pad - r.y);
		if (!sx && !sy) return;
		this.tx += sx;
		this.ty += sy;
		this.applyTransform();
		this.updateChrome();
	}

	/** ⇧ и стрелки: сдвинуть выбранные узлы на шаг сетки (в «Выборе»). Подряд — одна отмена на весь сдвиг */
	private nudge(dx: number, dy: number) {
		const ids = [...this.multi].filter((id) => {
			const it = this.model.byId.get(id);
			return !!it && "kind" in it && it.kind === "node";
		});
		if (!ids.length) return;
		if (this.mode !== "select") return this.flash("Сдвигать — в «Выборе»");
		const now = Date.now();
		const snap = now - this.nudgedAt > 1200 ? this.doc.clone() : null;
		for (const id of ids) {
			const it = this.model.byId.get(id) as SNode;
			const n = this.doc.find(id);
			if (n) n.pos = { x: Math.round(it.x + dx), y: Math.round(it.y + dy) };
		}
		// зеркало: пара встаёт симметрично относительно середины
		for (const id of ids) {
			const it = this.model.byId.get(id) as SNode;
			if (!it.pair) continue;
			const partner = this.model.byBid.get(it.pair);
			if (!partner || partner.kind !== "node" || ids.includes(partner.id)) continue;
			const me = this.doc.find(id)?.pos;
			if (me) partner.node.pos = { x: -me.x, y: me.y };
		}
		if (snap) this.pushHistory(snap);
		this.nudgedAt = now;
		this.rebuild();
		this.changed();
		if (this.primary !== null) this.revealItem(this.primary);
	}

	/** что под пальцем: узел, прикреплённое, подпись связи или области, линия */
	private hitAt(clientX: number, clientY: number, target: Element | null, touch: boolean): Hit {
		// «−» и «+N» у прикреплённого: маленькие, поэтому ловятся с запасом до 44 точек
		for (const f of Array.from(this.canvas.stage.querySelectorAll<HTMLElement>(".mappa-sch-fold"))) {
			if (getComputedStyle(f).display === "none") continue;
			const r = f.getBoundingClientRect();
			const padX = Math.max(0, (44 - r.width) / 2);
			const padY = Math.max(0, (44 - r.height) / 2);
			if (clientX >= r.left - (touch ? padX : 0) && clientX <= r.right + (touch ? padX : 0) && clientY >= r.top - (touch ? padY : 0) && clientY <= r.bottom + (touch ? padY : 0)) return { kind: "fold", id: Number(f.dataset.owner) };
		}
		const card = target?.closest?.(".mappa-node, .mappa-sch-area-label, .mappa-sch-label") as HTMLElement | null;
		const id = card?.dataset.id ? Number(card.dataset.id) : NaN;
		if (card && isFinite(id)) {
			if (card.classList.contains("mappa-sch-area-label")) return { kind: "area", id };
			if (card.classList.contains("mappa-sch-label")) return { kind: "link", id };
			if (card.dataset.kind === "att") return { kind: "att", id };
			return { kind: "node", id };
		}
		const p = this.toStage(clientX, clientY);
		const slop = (touch ? 10 : 3) / Math.max(this.scale, 0.3);
		const n = this.canvas.nodeAt(p.x, p.y, slop);
		if (n) return { kind: "node", id: n.id };
		const a = this.canvas.attAt(p.x, p.y, slop);
		if (a) return { kind: "att", id: a.id };
		const ar = this.canvas.areaAt(p.x, p.y, slop);
		if (ar) return { kind: "area", id: ar.id };
		const l = this.canvas.linkAt(p.x, p.y, (touch ? 12 : 5) / Math.max(this.scale, 0.3));
		if (l) return { kind: "link", id: l.id };
		return { kind: "none" };
	}

	private onDown(e: PointerEvent) {
		if (this.input.contains(e.target)) return;
		// в окне, где правят заметку, палец ставит курсор и листает (это забота редактора); второй палец — щипок
		if (this.inLive(e.target)) {
			this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
			if (this.pointers.size === 2 && !this.resizing) {
				const [a, b] = [...this.pointers.values()];
				const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
				this.gesture = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.scale, mx0: mid.x, my0: mid.y, tx0: this.tx, ty0: this.ty };
			}
			return;
		}
		if (e.pointerType === "mouse" && e.button !== 0) return;
		// палец на схеме — плавный сдвиг (клавиатура) не спорит с рукой
		this.glideId++;
		const t = e.target as Element;
		if (t.closest?.(".mappa-thread-plaque, .mappa-threads-btn, .mappa-entrances, .mappa-sch-pick, .mappa-mini")) return;
		// второй палец, пока тянут уголок, — не щипок
		if (this.resizing) return;
		e.preventDefault();
		try {
			this.viewport.setPointerCapture(e.pointerId);
		} catch {
			/* нет захвата */
		}
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		if (this.pointers.size === 2) {
			// второй палец: то, что тянули одним, — отменить, и щипок
			this.abortGesture();
			const [a, b] = [...this.pointers.values()];
			const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
			this.gesture = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.scale, mx0: mid.x, my0: mid.y, tx0: this.tx, ty0: this.ty };
			return;
		}
		if (this.pointers.size > 1) return;
		// уголок выбранного — растянуть
		if (this.inResizeZone(e.clientX, e.clientY)) {
			this.gesture = { kind: "none" };
			window.clearTimeout(this.pressTimer);
			this.resizeStart(e);
			return;
		}
		const hit = this.hitAt(e.clientX, e.clientY, t, e.pointerType !== "mouse");
		this.gesture = { kind: "pending", id: e.pointerId, x0: e.clientX, y0: e.clientY, tx0: this.tx, ty0: this.ty, hit, target: t };
		window.clearTimeout(this.pressTimer);
		this.pressFired = false;
		if (hit.kind !== "none" && hit.kind !== "fold" && !this.editing) {
			const pid = e.pointerId;
			this.pressTimer = window.setTimeout(() => {
				const g = this.gesture;
				if (this.destroyed || g.kind !== "pending" || g.id !== pid) return;
				this.pressFired = true;
				this.select(hit.id);
				this.openPane("item");
			}, LONG_PRESS);
		}
	}

	private onMove(e: PointerEvent) {
		const pt = this.pointers.get(e.pointerId);
		if (!pt) return;
		pt.x = e.clientX;
		pt.y = e.clientY;
		if (this.resizing?.pid === e.pointerId) return this.resizeMove(e);
		const g = this.gesture;
		if (g.kind === "pinch" && this.pointers.size >= 2) {
			const [a, b] = [...this.pointers.values()];
			const dd = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			const mid = this.local((a.x + b.x) / 2, (a.y + b.y) / 2);
			const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, (g.s0 * dd) / g.d0));
			const sx = (g.mx0 - g.tx0) / g.s0;
			const sy = (g.my0 - g.ty0) / g.s0;
			this.scale = s;
			this.tx = mid.x - sx * s;
			this.ty = mid.y - sy * s;
			this.applyTransform();
			return;
		}
		if ("id" in g && g.id !== e.pointerId) return;
		if (g.kind === "pending") {
			const dx = e.clientX - g.x0;
			const dy = e.clientY - g.y0;
			if (Math.hypot(dx, dy) < (e.pointerType === "mouse" ? 4 : MOVE_SLOP)) return;
			window.clearTimeout(this.pressTimer);
			if (this.pressFired) return;
			this.beginGesture(g, e);
			return;
		}
		if (g.kind === "pan") {
			this.tx = g.tx0 + e.clientX - g.x0;
			this.ty = g.ty0 + e.clientY - g.y0;
			this.applyTransform();
			return;
		}
		if (g.kind === "move") return this.moveNodes(g, e.clientX, e.clientY);
		if (g.kind === "rect") {
			const p = this.toStage(e.clientX, e.clientY);
			g.x1 = p.x;
			g.y1 = p.y;
			this.drawOverlay();
			return;
		}
		if (g.kind === "lasso") {
			const p = this.toStage(e.clientX, e.clientY);
			const last = g.pts[g.pts.length - 1];
			if (!last || Math.hypot(p.x - last.x, p.y - last.y) * this.scale > 4) g.pts.push(p);
			this.drawOverlay();
			return;
		}
		if (g.kind === "wire") {
			const p = this.toStage(e.clientX, e.clientY);
			g.x = p.x;
			g.y = p.y;
			const n = this.canvas.nodeAt(p.x, p.y, 10 / this.scale, (x) => x.id === g.from);
			const ar = n ? null : this.canvas.areaAt(p.x, p.y, 6 / this.scale);
			const to = n?.id ?? (ar && ar.id !== g.from ? ar.id : null);
			if (to !== g.to) {
				g.to = to;
				this.canvas.setTarget(to);
				this.updateChrome();
			}
			this.drawOverlay();
		}
	}

	/** палец сдвинулся: что начинается — по режиму и по тому, что под пальцем */
	private beginGesture(g: Extract<Gesture, { kind: "pending" }>, e: PointerEvent) {
		const hit = g.hit;
		const p0 = this.toStage(g.x0, g.y0);
		if (this.editing) this.stopEditing();
		this.hidePick();
		if (this.mode === "select" && hit.kind === "node") {
			const ids = this.multi.has(hit.id) && this.multi.size > 1 ? [...this.multi] : [hit.id];
			if (!this.multi.has(hit.id) || this.multi.size <= 1) this.select(hit.id);
			const start = new Map<number, { x: number; y: number }>();
			for (const id of ids) {
				const n = this.model.byId.get(id);
				if (n && "kind" in n && n.kind === "node") start.set(id, { x: n.x, y: n.y });
			}
			this.canvas.beginMove();
			this.gesture = { kind: "move", id: g.id, lead: hit.id, ids, start, x0: g.x0, y0: g.y0, snap: this.doc.clone(), moved: false };
			for (const id of ids) this.canvas.elementOf(id)?.classList.add("is-dragging");
			this.moveNodes(this.gesture, e.clientX, e.clientY);
			return;
		}
		const p1 = this.toStage(e.clientX, e.clientY);
		if (this.mode === "select" && hit.kind === "none") {
			this.gesture = { kind: "rect", id: g.id, x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
			this.updateChrome();
			this.drawOverlay();
			return;
		}
		if (this.mode === "link" && (hit.kind === "node" || hit.kind === "area")) {
			this.select(hit.id);
			const p = this.toStage(e.clientX, e.clientY);
			this.gesture = { kind: "wire", id: g.id, from: hit.id, x: p.x, y: p.y, to: null };
			this.updateChrome();
			this.drawOverlay();
			return;
		}
		if (this.mode === "area" && hit.kind === "none") {
			// и точка, где палец сейчас: первый сдвиг тоже часть обводки
			this.gesture = { kind: "lasso", id: g.id, pts: [p0, p1] };
			this.updateChrome();
			this.drawOverlay();
			return;
		}
		// остальное — двигать схему
		this.gesture = { kind: "pan", id: g.id, x0: g.x0, y0: g.y0, tx0: g.tx0, ty0: g.ty0 };
		this.tx = g.tx0 + e.clientX - g.x0;
		this.ty = g.ty0 + e.clientY - g.y0;
		this.applyTransform();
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
		if (this.resizing) return;
		if (g.kind === "pinch") {
			if (this.pointers.size === 1) {
				const [id, p] = [...this.pointers.entries()][0];
				this.gesture = { kind: "pan", id, x0: p.x, y0: p.y, tx0: this.tx, ty0: this.ty };
			} else if (!this.pointers.size) this.gesture = { kind: "none" };
			return;
		}
		if ("id" in g && g.id !== e.pointerId) return;
		window.clearTimeout(this.pressTimer);
		this.gesture = { kind: "none" };
		switch (g.kind) {
			case "pending":
				if (this.pressFired) {
					this.pressFired = false;
					return;
				}
				return this.tap(e, g.hit, g.target);
			case "move":
				return this.finishMove(g);
			case "rect":
				return this.finishRect(g);
			case "lasso":
				return this.finishLasso(g);
			case "wire":
				return this.finishWire(g);
			default:
				this.drawOverlay();
				this.updateChrome();
		}
	}

	private onCancel(e: PointerEvent) {
		window.clearTimeout(this.pressTimer);
		this.pointers.delete(e.pointerId);
		if (this.resizing?.pid === e.pointerId) return this.resizeEnd(true);
		this.abortGesture();
		if (!this.pointers.size) this.gesture = { kind: "none" };
	}

	/** второй палец или отмена: то, что тянули, вернуть */
	private abortGesture() {
		const g = this.gesture;
		window.clearTimeout(this.pressTimer);
		if (g.kind === "move") {
			for (const [id, p] of g.start) {
				const n = this.doc.find(id);
				if (n) n.pos = { ...p };
			}
			this.restorePartners(g);
			for (const id of g.ids) this.canvas.elementOf(id)?.classList.remove("is-dragging");
			this.canvas.endMove();
		}
		if (g.kind === "wire") this.canvas.setTarget(null);
		this.guides = { x: null, y: null };
		this.gesture = { kind: "none" };
		this.drawOverlay();
		this.updateChrome();
	}

	private tap(e: PointerEvent, hit: Hit, target: Element | null) {
		const now = Date.now();
		if (this.pick) this.hidePick();
		// окна заметок (0.7.2 — и на схеме, и на доске): кнопки шапки, пункт чек-листа, касание мимо окна с правкой
		const wid = hit.kind === "node" || hit.kind === "att" ? hit.id : null;
		const wnode = wid !== null && this.canvas.kindOf(wid) === "window" ? this.doc.find(wid) : null;
		const winEmb = wnode ? soleEmbed(wnode.text) : null;
		if (wnode && winEmb && target?.closest?.(".mappa-win-fold")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			if (this.mode === "look") {
				this.select(wnode.id);
				return this.flash("Свернуть окно — в «Выборе»");
			}
			return this.setWindowFolded(wnode.id, wnode.deco.win !== "folded");
		}
		if (wnode && winEmb && target?.closest?.(".mappa-win-open")) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			if (this.live?.id === wnode.id) this.stopLive();
			this.select(wnode.id);
			if (this.openSheetOf(wnode.id, winEmb.target)) return;
			this.flush();
			this.host.onOpenEmbed?.(winEmb.target);
			return;
		}
		const mark = winEmb ? (target?.closest?.(".mappa-pv-mark[data-line]") as HTMLElement | null) : null;
		if (mark && winEmb && this.host.toggleTask && !this.editing) {
			this.lastTap = { t: 0, x: 0, y: 0 };
			const line = Number(mark.dataset.line);
			if (isFinite(line)) {
				// сразу видно — запись в заметку догонит
				const done = mark.textContent !== "☑";
				mark.textContent = done ? "☑" : "☐";
				mark.parentElement?.classList.toggle("is-done", done);
				this.host.toggleTask(winEmb.target, line);
			}
			return;
		}
		if (this.live) {
			if (wid !== null && this.live.id === wid && target && this.live.card.contains(target)) return;
			this.stopLive();
		}
		if (hit.kind === "none") {
			const dbl = now - this.lastTap.t < 350 && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 30;
			this.lastTap = { t: now, x: e.clientX, y: e.clientY };
			if (dbl && this.mode === "select") {
				this.lastTap = { t: 0, x: 0, y: 0 };
				const p = this.toStage(e.clientX, e.clientY);
				const s = this.canvas.toSchema(p.x, p.y);
				return this.addNodeAt(s.x, s.y);
			}
			if (this.editing) return this.stopEditing();
			this.select(null);
			return;
		}
		this.lastTap = { t: 0, x: 0, y: 0 };
		if (hit.kind === "fold") {
			if (this.editing) this.stopEditing();
			const it = this.model.byId.get(hit.id);
			const n = it?.attachments.length ?? 0;
			const folded = this.canvas.toggleFold(hit.id);
			this.drawOverlay();
			this.flash(folded ? `Прикреплённое свёрнуто: ${n}` : "Прикреплённое развёрнуто");
			return;
		}
		if (this.editing) {
			if (this.editing.id === hit.id) return;
			this.stopEditing();
		}
		// значок колоды — сразу туда
		if (target?.closest?.(".mappa-door")) {
			const n = this.doc.find(hit.id);
			const door = this.canvas.elementOf(hit.id)?.dataset.door;
			if (n && door && this.host.onOpenDoor) {
				this.select(hit.id);
				this.flush();
				return this.host.onOpenDoor(door, n);
			}
		}
		// область: в «Области» касание узла добавляет его в выбранную область или убирает
		const sel = this.primary !== null ? this.itemOf(this.primary) : null;
		if (this.mode === "area" && hit.kind === "node" && sel && "kind" in sel && sel.kind === "area") return this.toggleMember(sel, hit.id);
		const again = this.primary === hit.id;
		if (again) {
			// ссылка в подписи — по ссылке
			const a = target?.closest?.("a") as HTMLAnchorElement | null;
			if (a) {
				const internal = a.classList.contains("internal-link");
				const href = internal ? a.dataset.href ?? a.getAttribute("href") ?? "" : a.getAttribute("href") ?? "";
				if (href) return this.host.onOpenLink(href, internal);
			}
			if (this.mode === "select" && (hit.kind === "node" || hit.kind === "att")) {
				const n = this.doc.find(hit.id);
				// источник (0.12) и в «Выборе» открывается; ссылку правит «Изменить ссылку»
				if (n && !soleEmbed(n.text) && !this.canvas.sourceOf(hit.id)) return this.startEdit(n);
			}
			if (this.openThing(hit.id)) return;
			if (hit.kind !== "att") return this.openPane("item");
		}
		this.select(hit.id);
		// в «Смотреть» касание — сразу сводка (у прикреплённого — нет: его открывают; на доске — только выбрать)
		if (this.mode === "look" && hit.kind !== "att" && !this.board) this.openPane("item");
		if (hit.kind === "link" && this.mode !== "look") this.openPane("item");
	}

	/** открыть то, что за узлом: окно заметки, картинку, дверь, подлинник двойника. false — открывать нечего */
	private openThing(id: number): boolean {
		const n = this.doc.find(id);
		if (!n) return false;
		// дверь — и окно с картой (0.10): влёт в неё
		const elx = this.canvas.elementOf(id);
		const door = elx?.dataset.door;
		if (door && this.host.onOpenDoor) {
			this.flush();
			this.host.onOpenDoor(door, n);
			return true;
		}
		const emb = soleEmbed(n.text);
		// окно заметки: свёрнутое — развернуть (в «Выборе»), иначе правка прямо в нём (0.7.2); не вышло — открыть отдельно
		if (emb && this.canvas.kindOf(id) === "window") {
			if (n.deco.win === "folded" && this.mode !== "look") {
				this.setWindowFolded(id, false);
				return true;
			}
			// рукописный лист (0.11): во весь экран
			if (this.openSheetOf(id, emb.target)) return true;
			if (this.startLive(id, emb.target)) return true;
		}
		if (emb && this.host.onOpenEmbed) {
			this.flush();
			this.host.onOpenEmbed(emb.target);
			return true;
		}
		if (elx?.dataset.echo) {
			const l = this.host.linkOf?.(n);
			if (l) {
				this.flush();
				l.go();
				return true;
			}
		}
		// источник (0.12): книга, место в книге, страница
		if (this.openSource(id)) return true;
		return false;
	}

	/** окно с рукописным листом (0.11): лист во весь экран; false — это не лист */
	private openSheetOf(id: number, target: string): boolean {
		if (!this.host.onOpenSheet || !this.canvas.elementOf(id)?.classList.contains("is-sheet")) return false;
		this.flush();
		this.host.onOpenSheet(target);
		return true;
	}

	// ── правка заметки прямо в окне (0.7.2 на карте; на схеме и доске — 0.10) ──

	private inLive(t: EventTarget | null): boolean {
		return !!this.live && t instanceof Node && this.live.body.contains(t);
	}

	/** клавиатура поднимается только в том же касании — поле-заглушка держит её, пока готовится редактор */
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

	/** править заметку окна прямо в нём; false — некому или нельзя (тогда открыть отдельно) */
	private startLive(id: number, target: string): boolean {
		if (!this.host.editEmbed) return false;
		if (this.live?.id === id) return true;
		this.stopLive();
		if (this.editing) this.stopEditing();
		const card = this.canvas.elementOf(id);
		const body = card?.querySelector<HTMLElement>(":scope > .mappa-win-body");
		if (!card || !body || card.classList.contains("is-missing") || card.classList.contains("is-mapwin")) return false;
		if (this.host.canEditEmbed && !this.host.canEditEmbed(body)) return false;
		this.raiseKeyboard();
		const live: NonNullable<typeof this.live> = { id, card, body, h: null, off: [] };
		this.live = live;
		card.classList.add("is-live");
		this.select(id);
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
					// не вышло (Obsidian устроен иначе) — заметка открывается отдельно
					this.live = null;
					card.classList.remove("is-live");
					this.dropKeyProxy();
					this.updateChrome();
					this.host.onOpenEmbed?.(target);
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

	/** строка с курсором не уходит под клавиатуру и за край экрана: доска сдвигается */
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
		// фокус в редакторе мог прокрутить сам вид — вернуть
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

	/** «▾» в шапке окна — свернуть до шапки, «▸» — развернуть (пометка окно:свёрнуто); левый верхний угол стоит */
	private setWindowFolded(id: number, folded: boolean) {
		const n = this.doc.find(id);
		if (!n || (n.deco.win === "folded") === folded) return;
		if (this.live?.id === id) this.stopLive();
		if (this.editing) this.commitEdit();
		const snap = this.doc.clone();
		if (folded) n.deco.win = "folded";
		else delete n.deco.win;
		this.pushHistory(snap);
		if (this.itemOf(id)) this.resizeKeepingCorner(id);
		else this.relayoutKeeping(true);
		this.select(id);
		this.changed();
		this.flash(folded ? "Окно свёрнуто до шапки" : "Окно развёрнуто");
	}

	/** у узла новый размер: перемерить его, левый верхний угол — на прежнем месте схемы */
	private resizeKeepingCorner(id: number, corner?: { left: number; top: number }) {
		const n = this.doc.find(id);
		const r0 = this.canvas.rectOf(id);
		if (!n || !r0) return;
		const left = corner?.left ?? r0.x - this.canvas.originX;
		const top = corner?.top ?? r0.y - this.canvas.originY;
		const hold = !corner;
		if (hold) this.canvas.beginMove();
		this.canvas.resizeNode(id);
		const r1 = this.canvas.rectOf(id);
		if (r1) {
			n.pos = { x: Math.round(left + r1.w / 2), y: Math.round(top + r1.h / 2) };
			this.canvas.moved();
		}
		if (hold) {
			const ox = this.canvas.originX;
			const oy = this.canvas.originY;
			this.canvas.endMove();
			this.tx += (ox - this.canvas.originX) * this.scale;
			this.ty += (oy - this.canvas.originY) * this.scale;
		}
		this.applyTransform();
	}

	// ── уголок: размер окна, карты, картинки, текста доски (0.10) ──

	/** у какого узла уголок: выбран один, в «Выборе», ничего не правится и не тянется */
	private resizableId(): number | null {
		if (this.mode !== "select" || this.editing || this.live || this.pick || this.multi.size > 1 || this.primary === null) return null;
		const g = this.gesture.kind;
		if (g !== "none" && g !== "pending" && g !== "pan") return null;
		const it = this.itemOf(this.primary);
		if (!it || !("kind" in it) || it.kind !== "node") return null;
		const kind = this.canvas.kindOf(it.id);
		if (kind === "window" && it.node.deco.win === "folded") return null;
		return kind || this.board ? it.id : null;
	}

	private placeResize() {
		const r = this.resizing;
		const id = r ? r.id : this.resizableId();
		const rect = id !== null ? this.screenRectOf(id) : null;
		this.resizeEl.classList.toggle("is-shown", !!rect);
		this.resizeEl.classList.toggle("is-active", !!r);
		if (!rect) return;
		// уголок — снаружи, за правым нижним углом: внутрь узла заходит лишь на 6 точек
		this.resizeEl.style.left = `${Math.round(rect.x + rect.w - 6)}px`;
		this.resizeEl.style.top = `${Math.round(rect.y + rect.h - 6)}px`;
	}

	/** касание в зоне уголка: за правым нижним углом (и 8 точек внутрь) */
	private inResizeZone(x: number, y: number): boolean {
		if (this.resizing) return false;
		const id = this.resizableId();
		const rect = id !== null ? this.screenRectOf(id) : null;
		if (!rect) return false;
		const vr = this.viewport.getBoundingClientRect();
		const cx = rect.x + rect.w + vr.left;
		const cy = rect.y + rect.h + vr.top;
		return x >= cx - 8 && x <= cx + 30 && y >= cy - 8 && y <= cy + 30;
	}

	private resizeStart(e: PointerEvent) {
		const id = this.resizableId();
		const r = id !== null ? this.canvas.rectOf(id) : null;
		if (id === null || !r) return;
		try {
			this.viewport.setPointerCapture(e.pointerId);
		} catch {
			/* нет захвата */
		}
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		this.canvas.beginMove();
		this.resizing = {
			id,
			pid: e.pointerId,
			x0: e.clientX,
			y0: e.clientY,
			left: r.x - this.canvas.originX,
			top: r.y - this.canvas.originY,
			w0: r.w,
			h0: r.h,
			// окно с листом — в своей пропорции, как картинка
			mode: this.canvas.kindOf(id) === "window" && !this.canvas.elementOf(id)?.classList.contains("is-sheet") ? "wh" : "w",
			snap: this.doc.clone(),
			moved: false,
			last: null,
			frame: null,
		};
		this.updateChrome();
	}

	private resizeMove(e: PointerEvent) {
		const r = this.resizing!;
		if (!r.moved && Math.hypot(e.clientX - r.x0, e.clientY - r.y0) < 4) return;
		r.moved = true;
		r.last = { x: e.clientX, y: e.clientY };
		if (r.frame === null) r.frame = window.requestAnimationFrame(() => this.resizeStep());
	}

	/** шаг растягивания: новый размер, левый верхний угол стоит на месте */
	private resizeStep() {
		const r = this.resizing;
		if (!r) return;
		r.frame = null;
		const n = this.doc.find(r.id);
		if (!r.last || !n) return;
		const dx = (r.last.x - r.x0) / this.scale;
		const dy = (r.last.y - r.y0) / this.scale;
		const box: { w?: number; h?: number } = { w: clampBox(r.w0 + dx, BOX_W) };
		if (r.mode === "wh") box.h = clampBox(r.h0 + dy, BOX_H);
		n.deco.box = box;
		this.resizeKeepingCorner(r.id, { left: r.left, top: r.top });
	}

	private resizeEnd(cancel: boolean) {
		const r = this.resizing;
		if (!r) return;
		if (r.frame !== null) window.cancelAnimationFrame(r.frame);
		r.frame = null;
		this.pointers.delete(r.pid);
		if (r.moved && r.last && !cancel) this.resizeStep();
		this.resizing = null;
		const ox = this.canvas.originX;
		const oy = this.canvas.originY;
		this.canvas.endMove();
		this.tx += (ox - this.canvas.originX) * this.scale;
		this.ty += (oy - this.canvas.originY) * this.scale;
		if (r.moved) {
			this.resizeTapAt = 0;
			const was = r.snap.find(r.id);
			const now = this.doc.find(r.id);
			const same = JSON.stringify(was?.deco.box ?? null) === JSON.stringify(now?.deco.box ?? null) && JSON.stringify(was?.pos ?? null) === JSON.stringify(now?.pos ?? null);
			if (cancel) {
				carryIds(this.doc, r.snap);
				this.doc = r.snap;
				this.canvas.doc = r.snap;
				this.rebuild();
			} else if (!same) {
				this.pushHistory(r.snap);
				this.changed();
			}
		} else if (!cancel) {
			// двойное касание уголка — размер снова сам
			const now = Date.now();
			if (now - this.resizeTapAt < 400) {
				this.resizeTapAt = 0;
				this.resetSize(r.id);
			} else this.resizeTapAt = now;
		}
		this.applyTransform();
		this.updateChrome();
	}

	/** размер снова обычный (окно, картинка) или по тексту */
	private resetSize(id: number) {
		const n = this.doc.find(id);
		if (!n) return;
		if (!n.deco.box) return this.flash("Размер и так сам");
		const snap = this.doc.clone();
		delete n.deco.box;
		this.resizeKeepingCorner(id);
		this.pushHistory(snap);
		this.changed();
		this.flash(this.canvas.kindOf(id) ? "Размер снова обычный" : "Ширина снова сама");
	}

	// ── мини-карта доски (0.10): где ты на большой доске, касание — туда ──

	private bindMini(box: HTMLElement) {
		const svg = box.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
		svg.setAttribute("preserveAspectRatio", "none");
		box.appendChild(svg);
		this.miniSvg = svg;
		let pid: number | null = null;
		const go = (e: PointerEvent) => {
			const r = box.getBoundingClientRect();
			const w = this.canvas.width;
			const h = this.canvas.height;
			if (!r.width || !r.height || !w || !h) return;
			const x = ((e.clientX - r.left) / r.width) * w;
			const y = ((e.clientY - r.top) / r.height) * h;
			this.tx = this.viewport.clientWidth / 2 - x * this.scale;
			this.ty = this.viewport.clientHeight / 2 - y * this.scale;
			this.applyTransform();
		};
		box.addEventListener("pointerdown", (e) => {
			e.stopPropagation();
			e.preventDefault();
			if (this.editing) this.stopEditing();
			this.stopLive();
			pid = e.pointerId;
			try {
				box.setPointerCapture(e.pointerId);
			} catch {
				/* нет захвата */
			}
			box.classList.add("is-active");
			go(e);
		});
		box.addEventListener("pointermove", (e) => {
			if (e.pointerId !== pid) return;
			e.stopPropagation();
			go(e);
		});
		const end = (e: PointerEvent) => {
			if (e.pointerId !== pid) return;
			e.stopPropagation();
			pid = null;
			box.classList.remove("is-active");
		};
		box.addEventListener("pointerup", end);
		box.addEventListener("pointercancel", end);
	}

	/** мини-карта: только на большой доске (целиком не видна) и пока не печатают */
	private drawMini() {
		const box = this.miniEl;
		const svg = this.miniSvg;
		if (!box || !svg || this.destroyed) return;
		const w = this.canvas.width;
		const h = this.canvas.height;
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const many = (this.canvas.model?.nodes.length ?? 0) > 1;
		const big = many && w > 0 && h > 0 && vw > 0 && (w * this.scale > vw * 1.15 || h * this.scale > vh * 1.15);
		const show = big && !this.editing && !this.live && !this.sheetEl && !this.resizing;
		box.classList.toggle("is-shown", show);
		if (!show) return;
		const narrow = this.el.classList.contains("is-narrow");
		const mw = narrow ? 104 : 136;
		const mh = narrow ? 80 : 100;
		const k = Math.min(mw / w, mh / h);
		const bw = Math.max(28, Math.round(w * k));
		const bh = Math.max(28, Math.round(h * k));
		box.style.width = `${bw}px`;
		box.style.height = `${bh}px`;
		const S = "http://www.w3.org/2000/svg";
		if (this.miniDirty || !this.miniView) {
			this.miniDirty = false;
			svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
			svg.replaceChildren();
			const d = svg.ownerDocument;
			for (const b of this.canvas.nodeBoxes()) {
				const r = d.createElementNS(S, "rect");
				const kind = this.canvas.kindOf(b.id);
				r.setAttribute("class", `mappa-mini-item${kind ? ` is-${kind}` : ""}`);
				r.setAttribute("x", (b.cx - b.w / 2).toFixed(0));
				r.setAttribute("y", (b.cy - b.h / 2).toFixed(0));
				r.setAttribute("width", Math.max(b.w, 6 / k).toFixed(0));
				r.setAttribute("height", Math.max(b.h, 6 / k).toFixed(0));
				svg.appendChild(r);
			}
			this.miniView = d.createElementNS(S, "rect") as SVGRectElement;
			this.miniView.setAttribute("class", "mappa-mini-view");
			svg.appendChild(this.miniView);
		}
		const v = this.miniView!;
		v.setAttribute("x", (-this.tx / this.scale).toFixed(1));
		v.setAttribute("y", (-this.ty / this.scale).toFixed(1));
		v.setAttribute("width", (vw / this.scale).toFixed(1));
		v.setAttribute("height", (vh / this.scale).toFixed(1));
	}

	// ── тянуть узлы: сетка, направляющие, зеркало ──

	private moveNodes(g: Extract<Gesture, { kind: "move" }>, clientX: number, clientY: number) {
		const lead = g.start.get(g.lead);
		if (!lead) return;
		const dx = (clientX - g.x0) / this.scale;
		const dy = (clientY - g.y0) / this.scale;
		let x = lead.x + dx;
		let y = lead.y + dy;
		// направляющие: к вертикали и горизонтали неподвижных узлов, иначе — сетка
		const tol = 9 / this.scale;
		let gx: number | null = null;
		let gy: number | null = null;
		let bx = tol;
		let by = tol;
		for (const n of this.model.nodes) {
			if (g.start.has(n.id)) continue;
			const ax = Math.abs(n.x - x);
			const ay = Math.abs(n.y - y);
			if (ax < bx) {
				bx = ax;
				gx = n.x;
			}
			if (ay < by) {
				by = ay;
				gy = n.y;
			}
		}
		// середина (x = 0) — тоже вертикаль: средний столп
		if (gx === null && Math.abs(x) < tol) gx = 0;
		x = gx ?? Math.round(x / GRID) * GRID;
		y = gy ?? Math.round(y / GRID) * GRID;
		this.guides = { x: gx, y: gy };
		const ddx = x - lead.x;
		const ddy = y - lead.y;
		for (const [id, p] of g.start) {
			const n = this.doc.find(id);
			if (n) n.pos = { x: Math.round(p.x + ddx), y: Math.round(p.y + ddy) };
		}
		// зеркало: пара встаёт симметрично относительно середины (x = 0)
		for (const id of g.ids) {
			const it = this.model.byId.get(id);
			if (!it || !("kind" in it) || it.kind !== "node" || !it.pair) continue;
			const partner = this.model.byBid.get(it.pair);
			if (!partner || partner.kind !== "node" || g.start.has(partner.id)) continue;
			const me = this.doc.find(id)!.pos!;
			partner.node.pos = { x: -me.x, y: me.y };
		}
		g.moved = g.moved || !!(ddx || ddy);
		this.canvas.moved();
		this.drawOverlay();
		this.updateChrome();
		this.autoPanAt(clientX, clientY);
	}

	/** пары вернуть, как были (отмена переноса) */
	private restorePartners(g: Extract<Gesture, { kind: "move" }>) {
		for (const n of g.snap.root.children) {
			const live = this.doc.find(n.id);
			if (live && !g.start.has(n.id)) live.pos = n.pos ? { ...n.pos } : null;
		}
	}

	private finishMove(g: Extract<Gesture, { kind: "move" }>) {
		for (const id of g.ids) this.canvas.elementOf(id)?.classList.remove("is-dragging");
		this.guides = { x: null, y: null };
		const ox = this.canvas.originX;
		const oy = this.canvas.originY;
		this.canvas.endMove();
		this.tx += (ox - this.canvas.originX) * this.scale;
		this.ty += (oy - this.canvas.originY) * this.scale;
		const changed = g.snap.root.children.some((n) => {
			const live = this.doc.find(n.id);
			return live && JSON.stringify(live.pos) !== JSON.stringify(n.pos);
		});
		if (changed) {
			this.pushHistory(g.snap);
			this.rebuild();
			this.changed();
		} else {
			this.applyTransform();
			this.updateChrome();
		}
	}

	private autoPanAt(clientX: number, clientY: number) {
		const l = this.local(clientX, clientY);
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		const edge = 36;
		const dx = l.x < edge ? 6 : l.x > vw - edge ? -6 : 0;
		const dy = l.y < edge ? 6 : l.y > vh - edge ? -6 : 0;
		if (!dx && !dy) return;
		this.tx += dx;
		this.ty += dy;
		this.applyTransform();
	}

	// ── рамка, обводка, протяжка ──

	private finishRect(g: Extract<Gesture, { kind: "rect" }>) {
		const r = { x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(g.x1 - g.x0), h: Math.abs(g.y1 - g.y0) };
		const ids = this.canvas.nodesInRect(r).map((n) => n.id);
		this.drawOverlay();
		this.select(ids[0] ?? null, ids);
		if (ids.length > 1) this.flash(`Выбрано узлов: ${ids.length}`);
	}

	private finishLasso(g: Extract<Gesture, { kind: "lasso" }>) {
		this.drawOverlay();
		const inside = g.pts.length > 2 ? this.canvas.nodesIn(g.pts) : [];
		if (!inside.length) {
			this.flash("Внутри ни одного узла — обведи их пальцем");
			return;
		}
		let made: MapNode | null = null;
		this.edit(() => {
			const bids = inside.map((n) => this.ensureBid(n.node)).filter((b): b is string => !!b);
			if (!bids.length) return false;
			const used = new Set(this.model.areas.map((a) => a.tone));
			const tone = TONES.map((t) => t.id).find((t) => !used.has(t)) ?? "ochre";
			made = addArea(this.doc, "Область", bids, tone, this.view.lens);
			return true;
		});
		if (!made) return;
		const area = made as MapNode;
		this.select(area.id);
		this.openPane("item", { focusName: true });
		this.flash(`Область: узлов ${inside.length}. Назови её`);
	}

	private toggleMember(area: SArea, nodeId: number) {
		const it = this.model.byId.get(nodeId);
		if (!it || !("kind" in it) || it.kind !== "node") return;
		let added = false;
		this.edit(() => {
			const bid = this.ensureBid(it.node);
			if (!bid) return false;
			const m = area.node.deco.members ?? [];
			added = !m.includes(bid);
			area.node.deco.members = added ? [...m, bid] : m.filter((x) => x !== bid);
			return true;
		});
		this.select(area.id);
		this.flash(added ? `«${it.label}» — в «${area.label}»` : `«${it.label}» убран из «${area.label}»`);
	}

	private finishWire(g: Extract<Gesture, { kind: "wire" }>) {
		this.canvas.setTarget(null);
		this.drawOverlay();
		if (g.to === null) {
			this.updateChrome();
			return;
		}
		this.pick = { from: g.from, to: g.to };
		this.pickNew = false;
		this.renderPick();
		this.drawOverlay();
		this.updateChrome();
	}

	/** типы для ряда над целью: последние, что ставили, потом описанные и встречающиеся */
	private pickTypes(): string[] {
		const out: string[] = [];
		const push = (t: string) => {
			if (t && !out.some((x) => sameName(x, t))) out.push(t);
		};
		for (const t of this.recent) push(t);
		const count = new Map<string, number>();
		for (const l of this.model.links) if (l.type) count.set(l.type, (count.get(l.type) ?? 0) + 1);
		for (const [t] of [...count].sort((a, b) => b[1] - a[1])) push(t);
		for (const t of this.doc.relTypes) push(t.name);
		return out.slice(0, 3);
	}

	private renderPick() {
		const box = this.pickEl;
		const pk = this.pick;
		box.replaceChildren();
		if (!pk) return this.hidePick();
		const d = box.ownerDocument;
		box.style.display = "";
		if (this.pickNew) {
			const input = el(d, "input", "mappa-sheet-input mappa-sch-pick-input");
			input.type = "text";
			input.placeholder = "Новый тип связи";
			input.setAttribute("aria-label", "Новый тип связи");
			const go = () => {
				const name = input.value.replace(/[:%\n]/g, " ").replace(/\s+/g, " ").trim();
				if (!name) return input.focus();
				this.makeLink(pk.from, pk.to, name, true);
			};
			input.addEventListener("keydown", (e) => {
				e.stopPropagation();
				if (e.key === "Enter" && !e.isComposing) {
					e.preventDefault();
					go();
				}
				if (e.key === "Escape") this.hidePick();
			});
			box.append(input);
			this.button(box, "Связать", "mappa-btn mod-cta mappa-sch-pick-btn", go);
			this.button(box, "✕", "mappa-btn mappa-sch-pick-btn", () => this.hidePick(), "Отмена");
			window.setTimeout(() => input.isConnected && input.focus(), 30);
		} else {
			const types = this.pickTypes();
			for (const t of types) this.button(box, t, "mappa-btn mappa-sch-pick-btn", () => this.makeLink(pk.from, pk.to, t), `Связь «${t}»`);
			if (!types.length) this.button(box, "связь", "mappa-btn mappa-sch-pick-btn", () => this.makeLink(pk.from, pk.to, ""), "Связь без типа");
			this.button(box, "Другой…", "mappa-btn mappa-sch-pick-btn", () => {
				this.pickNew = true;
				this.renderPick();
			}, "Новый тип связи");
			this.button(box, "✕", "mappa-btn mappa-sch-pick-btn", () => this.hidePick(), "Отмена");
		}
		this.placePick();
	}

	private placePick() {
		const pk = this.pick;
		const box = this.pickEl;
		if (!pk || box.style.display === "none") return;
		const r = this.screenRectOf(pk.to);
		if (!r) return;
		const vw = this.viewport.clientWidth;
		const bw = box.offsetWidth || 260;
		const bh = box.offsetHeight || 48;
		let x = r.x + r.w / 2 - bw / 2;
		let y = r.y - bh - 10;
		if (y < 8) y = r.y + r.h + 10;
		x = Math.max(8, Math.min(vw - bw - 8, x));
		box.style.left = `${Math.round(x)}px`;
		box.style.top = `${Math.round(y)}px`;
	}

	private hidePick() {
		if (!this.pick && this.pickEl.style.display === "none") return;
		this.pick = null;
		this.pickNew = false;
		this.pickEl.style.display = "none";
		this.pickEl.replaceChildren();
		this.drawOverlay();
		this.updateChrome();
	}

	/** связь от from к to типа type: пункт-ссылка под from */
	private makeLink(from: number, to: number, type: string, declare = false) {
		const a = this.itemOf(from);
		const b = this.itemOf(to);
		this.hidePick();
		if (!a || !b || "owner" in a || "owner" in b) return;
		if (b.bid && hasLink(this.model, a, b.bid, type)) {
			this.flash("Такая связь уже есть");
			return;
		}
		let made: MapNode | null = null;
		this.edit(() => {
			const bid = this.ensureBid(b.node);
			if (!bid) return false;
			if (declare && type && !findRelType(this.doc.relTypes, type)) this.doc.relTypes.push({ name: type, arrow: "none" });
			made = addLink(a.node, "", bid, type);
			return true;
		});
		if (type) this.recent = [type, ...this.recent.filter((t) => !sameName(t, type))].slice(0, 6);
		if (made) this.select((made as MapNode).id);
		this.flash(`Связь${type ? ` «${type}»` : ""}: «${a.label}» → «${b.label}»`);
	}

	// ── слой поверх: протяжка, обводка, рамка, направляющие ──

	private drawOverlay() {
		const svg = this.overlay;
		const d = svg.ownerDocument;
		svg.replaceChildren();
		const vw = this.viewport.clientWidth;
		const vh = this.viewport.clientHeight;
		svg.setAttribute("width", String(vw));
		svg.setAttribute("height", String(vh));
		const g = this.gesture;
		const path = (cls: string, dd: string) => {
			const p = d.createElementNS("http://www.w3.org/2000/svg", "path");
			p.setAttribute("class", cls);
			p.setAttribute("d", dd);
			svg.appendChild(p);
		};
		if (g.kind === "move") {
			const oxs = this.canvas.originX;
			const oys = this.canvas.originY;
			if (this.guides.x !== null) {
				const sx = this.toScreen(this.guides.x + oxs, 0).x;
				path("mappa-sch-guide", `M${sx.toFixed(1)} 0V${vh}`);
			}
			if (this.guides.y !== null) {
				const sy = this.toScreen(0, this.guides.y + oys).y;
				path("mappa-sch-guide", `M0 ${sy.toFixed(1)}H${vw}`);
			}
		}
		if (g.kind === "rect") {
			const a = this.toScreen(g.x0, g.y0);
			const b = this.toScreen(g.x1, g.y1);
			path("mappa-sch-rect", `M${a.x} ${a.y}H${b.x}V${b.y}H${a.x}Z`);
		}
		if (g.kind === "lasso" && g.pts.length > 1) {
			path("mappa-sch-lasso", `M${g.pts.map((p) => this.toScreen(p.x, p.y)).map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`);
		}
		if (g.kind === "wire") {
			const r = this.screenRectOf(g.from);
			if (r) {
				const a = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
				const b = this.toScreen(g.x, g.y);
				path(`mappa-sch-wire${g.to !== null ? " is-on" : ""}`, `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
			}
		} else if (this.pick) {
			// тип ещё выбирают: будущая связь видна пунктиром
			const ra = this.screenRectOf(this.pick.from);
			const rb = this.screenRectOf(this.pick.to);
			if (ra && rb) {
				const a = { x: ra.x + ra.w / 2, y: ra.y + ra.h / 2 };
				const b = { x: rb.x + rb.w / 2, y: rb.y + rb.h / 2 };
				path("mappa-sch-wire is-on", `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
			}
		}
	}

	// ── линзы, легенда, маршрут ──

	private restoreView() {
		this.view = viewFor(this.model, this.doc, this.host.schemaView?.() ?? null);
		this.legendOpen = !this.el.ownerDocument.body.classList.contains("is-phone");
		this.canvas.setView(this.view);
	}

	private setView(v: Partial<SchemaView>, save = true) {
		this.view = { ...this.view, ...v };
		const ox = this.canvas.originX;
		const oy = this.canvas.originY;
		this.canvas.setView(this.view);
		this.tx += (ox - this.canvas.originX) * this.scale;
		this.ty += (oy - this.canvas.originY) * this.scale;
		this.applyTransform();
		if (save) {
			const p: SchemaViewPrefs = { lens: this.view.lens, lens2: this.view.lens2, hidden: this.view.hidden, field: this.view.field, far: this.view.far, attachments: this.view.attachments };
			this.host.saveSchemaView?.(p);
		}
		// лист «Стиль» открыт — выбранная кнопка в нём должна сразу переключиться
		if (this.sheet?.pane === "look") this.renderSheet();
		this.updateChrome();
	}

	get viewNow(): SchemaView {
		return this.view;
	}

	private renderLenses(m: SchemaModel) {
		const row = this.lensRow;
		const d = row.ownerDocument;
		const lenses = lensesOf(m);
		const sig = `${lenses.join("|")}#${this.view.lens}#${this.view.lens2}`;
		if (row.dataset.sig === sig) return;
		row.dataset.sig = sig;
		row.replaceChildren();
		row.style.display = lenses.length ? "" : "none";
		if (!lenses.length) return;
		const chip = (label: string, lens: string | null) => {
			const b = el(d, "button", "mappa-sch-lens", label);
			b.type = "button";
			const on = lens === null ? !this.view.lens : sameName(lens, this.view.lens ?? "");
			const second = lens !== null && sameName(lens, this.view.lens2 ?? "");
			b.classList.toggle("is-on", on);
			b.classList.toggle("is-second", second);
			b.setAttribute("aria-pressed", on ? "true" : "false");
			b.title = lens === null ? "Все области контуром" : `Линза «${lens}»: её области и цвет узлов. Подержи — второй линзой, контуром`;
			// касание — линза; подержать — вторая линза (только контур).
			// Удержание перерисовывает ряд — палец отпускают уже над новой кнопкой: что было удержанием, помнит редактор
			b.addEventListener("pointerdown", (e) => {
				e.stopPropagation();
				const press = { id: e.pointerId, long: false, timer: 0 };
				window.clearTimeout(this.lensPress?.timer);
				this.lensPress = press;
				if (lens !== null)
					press.timer = window.setTimeout(() => {
						if (this.lensPress !== press || this.destroyed) return;
						press.long = true;
						const same = sameName(lens, this.view.lens2 ?? "");
						this.setView({ lens2: same || sameName(lens, this.view.lens ?? "") ? null : lens });
						this.flash(same ? "Вторая линза снята" : `Вторая линза: «${lens}» — контуром`);
					}, LONG_PRESS);
			});
			const cancel = (e: PointerEvent) => {
				const press = this.lensPress;
				if (!press || press.id !== e.pointerId || press.long) return;
				window.clearTimeout(press.timer);
				this.lensPress = null;
			};
			b.addEventListener("pointercancel", cancel);
			b.addEventListener("pointerup", (e) => {
				e.stopPropagation();
				const press = this.lensPress;
				this.lensPress = null;
				if (press) window.clearTimeout(press.timer);
				if (!press || press.id !== e.pointerId || press.long) return;
				if (lens === null) this.setView({ lens: null, lens2: null });
				else if (sameName(lens, this.view.lens ?? "")) this.setView({ lens: null });
				else this.setView({ lens, lens2: sameName(lens, this.view.lens2 ?? "") ? null : this.view.lens2 });
			});
			b.addEventListener("click", (e) => e.stopPropagation());
			row.appendChild(b);
		};
		row.appendChild(el(d, "span", "mappa-sch-lenses-cap", "Области"));
		chip("Все", null);
		for (const l of lenses) chip(l, l);
	}

	private renderLegend(m: SchemaModel) {
		const box = this.legend;
		const d = box.ownerDocument;
		const types = relNames(this.doc, m).filter((t) => m.links.some((l) => sameName(l.type, t)));
		const untyped = m.links.filter((l) => !l.type && l.to).length;
		const atts = m.nodes.some((n) => n.attachments.length) || m.areas.some((a) => a.attachments.length) || m.links.some((l) => l.attachments.length);
		const sig = JSON.stringify([types, untyped, atts, this.view.hidden, this.view.attachments, this.doc.routes.map((r) => r.name), this.legendOpen, this.routePlay?.index ?? null, this.doc.relTypes.map((t) => [t.name, t.pattern, t.width, t.color, t.arrow])]);
		if (box.dataset.sig === sig) return;
		box.dataset.sig = sig;
		box.replaceChildren();
		const has = types.length || untyped || this.doc.routes.length || atts;
		box.style.display = has ? "" : "none";
		this.el.classList.toggle("has-legend", !!has);
		if (!has) return;
		const head = el(d, "button", "mappa-sch-legend-head", this.legendOpen ? "Слои ▾" : "Слои ▸");
		head.type = "button";
		head.title = "Слои: какие связи и прикреплённое видно, маршруты";
		head.setAttribute("aria-label", head.title);
		head.setAttribute("aria-expanded", this.legendOpen ? "true" : "false");
		bindTap(head, () => {
			this.legendOpen = !this.legendOpen;
			this.renderLegend(m);
		});
		box.appendChild(head);
		box.classList.toggle("is-open", this.legendOpen);
		if (!this.legendOpen) return;
		box.appendChild(el(d, "div", "mappa-sch-legend-cap", "Коснись — спрятать или показать"));
		const row = (label: string, count: number, off: boolean, sample: (svg: SVGSVGElement) => void, fn: () => void, title: string) => {
			const b = el(d, "button", "mappa-sch-legend-row");
			b.type = "button";
			b.classList.toggle("is-off", off);
			b.title = title;
			b.setAttribute("aria-label", title);
			const svg = d.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
			svg.setAttribute("viewBox", "0 0 30 10");
			svg.setAttribute("width", "30");
			svg.setAttribute("height", "10");
			svg.classList.add("mappa-sch-legend-line");
			sample(svg);
			b.append(svg, el(d, "span", "mappa-sch-legend-name", label));
			if (count) b.append(el(d, "span", "mappa-sch-legend-count", String(count)));
			bindTap(b, fn);
			box.appendChild(b);
		};
		const line = (rel: RelType) => (svg: SVGSVGElement) => {
			const p = d.createElementNS("http://www.w3.org/2000/svg", "path");
			p.setAttribute("d", "M2 5H28");
			const w = rel.width === "thick" ? 3 : rel.width === "thin" ? 1.2 : 2;
			p.style.stroke = rel.color ? toneVar(rel.color) : "var(--mappa-link-ink)";
			p.style.strokeWidth = `${w}px`;
			if (rel.pattern === "dash") p.style.strokeDasharray = "5 3";
			if (rel.pattern === "dot") p.style.strokeDasharray = "0 4";
			svg.appendChild(p);
			if (rel.arrow !== "none") {
				const a = d.createElementNS("http://www.w3.org/2000/svg", "path");
				a.setAttribute("d", "M29 5L23 2L23 8Z");
				a.style.fill = p.style.stroke;
				svg.appendChild(a);
			}
		};
		for (const t of types) {
			const off = this.view.hidden.some((h) => sameName(h, t));
			const n = m.links.filter((l) => sameName(l.type, t)).length;
			row(t, n, off, line(relOf(this.doc.relTypes, t)), () => this.toggleType(t), off ? `Показать связи «${t}»` : `Спрятать связи «${t}»`);
		}
		if (untyped) {
			const off = this.view.hidden.includes("");
			row("без типа", untyped, off, line({ name: "", arrow: "none" }), () => this.toggleType(""), "Связи без типа");
		}
		if (atts) {
			row("прикреплённое", 0, !this.view.attachments, (svg) => {
				const p = d.createElementNS("http://www.w3.org/2000/svg", "path");
				p.setAttribute("d", "M2 8C12 8 14 2 22 2");
				p.style.stroke = "var(--mappa-c5)";
				p.style.strokeWidth = "1.5px";
				svg.appendChild(p);
				const r = d.createElementNS("http://www.w3.org/2000/svg", "path");
				r.setAttribute("d", "M22 0H29V5H22Z");
				r.style.fill = "var(--mappa-card)";
				r.style.stroke = "var(--mappa-frame)";
				svg.appendChild(r);
			}, () => this.setView({ attachments: !this.view.attachments }), this.view.attachments ? "Спрятать прикреплённое на полях" : "Показать прикреплённое на полях");
		}
		if (this.doc.routes.length) box.appendChild(el(d, "div", "mappa-sch-legend-cap", "Маршруты — коснись, пойдём по шагам"));
		this.doc.routes.forEach((r, i) => {
			const b = el(d, "button", "mappa-sch-route-btn", `▶ ${r.name}`);
			b.type = "button";
			b.classList.toggle("is-on", this.routePlay?.index === i);
			b.title = `Маршрут «${r.name}» по шагам`;
			b.setAttribute("aria-label", b.title);
			bindTap(b, () => this.playRoute(i));
			box.appendChild(b);
		});
	}

	private toggleType(t: string) {
		const off = this.view.hidden.some((h) => sameName(h, t));
		this.setView({ hidden: off ? this.view.hidden.filter((h) => !sameName(h, t)) : [...this.view.hidden, t] });
		this.flash(off ? `Связи «${t || "без типа"}» видны` : `Связи «${t || "без типа"}» спрятаны`);
	}

	private playRoute(i: number) {
		if (this.routePlay?.index === i) return this.stopRoute();
		const r = this.doc.routes[i];
		if (!r || routeNodes(this.model, r).length < 2) {
			this.flash("В маршруте меньше двух узлов");
			return;
		}
		this.routePlay = { index: i, step: 0 };
		// на iPhone легенда сверху закрыла бы шаги маршрута — сворачивается
		if (this.el.classList.contains("is-narrow")) this.legendOpen = false;
		this.syncRoute();
	}

	private stepRoute(by: number) {
		const p = this.routePlay;
		if (!p) return;
		const nodes = routeNodes(this.model, this.doc.routes[p.index]);
		p.step = Math.max(0, Math.min(nodes.length - 1, p.step + by));
		this.syncRoute();
	}

	private stopRoute() {
		this.routePlay = null;
		this.setView({ route: null }, false);
	}

	private syncRoute() {
		const p = this.routePlay;
		if (!p) return;
		const nodes = routeNodes(this.model, this.doc.routes[p.index]);
		this.setView({ route: { ids: nodes.map((n) => n.id), step: p.step } }, false);
		const now = nodes[p.step];
		if (now) this.ensureVisible(now.id);
	}

	private renderPlayer() {
		const box = this.player;
		const p = this.routePlay;
		const r = p ? this.doc.routes[p.index] : null;
		this.el.classList.toggle("is-playing", !!p && !!r);
		if (!p || !r) {
			box.style.display = "none";
			box.replaceChildren();
			delete box.dataset.text;
			return;
		}
		const nodes = routeNodes(this.model, r);
		const now = nodes[p.step];
		const text = `${r.name} · ${p.step + 1}/${nodes.length} · ${now?.label ?? "…"}`;
		if (box.dataset.text === text && box.childElementCount) return;
		box.dataset.text = text;
		box.style.display = "";
		box.replaceChildren();
		const d = box.ownerDocument;
		this.button(box, "‹", "mappa-btn mappa-sch-player-btn", () => this.stepRoute(-1), "Шаг назад").disabled = p.step === 0;
		box.appendChild(el(d, "span", "mappa-sch-player-text", text));
		this.button(box, "Дальше ›", "mappa-btn mod-cta mappa-sch-player-btn", () => this.stepRoute(1), "Следующий шаг").disabled = p.step >= nodes.length - 1;
		this.button(box, "✕", "mappa-btn mappa-sch-player-btn", () => this.stopRoute(), "Закрыть маршрут");
	}

	// ── лист: сводка, оформление, поля, типы ──

	private openPane(pane: Pane, o: { focusName?: boolean } = {}) {
		if (this.primary === null) return;
		if (this.editing) this.commitEdit();
		this.hidePick();
		this.sheet = { pane, id: this.primary };
		this.focusName = !!o.focusName;
		const fresh = !this.sheetEl;
		this.renderSheet();
		// лист только что встал — выбранное не должно остаться под ним
		if (fresh && this.primary !== null) this.ensureVisible(this.primary);
	}

	private focusName = false;
	private draft: Record<string, string> = {};

	closeSheet() {
		this.sheet = null;
		this.adding = false;
		this.sheetEl?.remove();
		this.sheetEl = null;
		this.el.classList.remove("has-sheet");
	}

	private renderSheet() {
		const st = this.sheet;
		if (!st || this.destroyed) return;
		const node = this.doc.find(st.id);
		if (!node) return this.closeSheet();
		const d = this.el.ownerDocument;
		if (!this.sheetEl) {
			this.sheetEl = el(d, "div", "mappa-sheet mappa-sch-sheet");
			this.sheetEl.setAttribute("role", "dialog");
			this.sheetEl.addEventListener("pointerdown", (e) => e.stopPropagation());
			this.el.appendChild(this.sheetEl);
		}
		this.el.classList.add("has-sheet");
		const box = this.sheetEl;
		const scroll = box.scrollTop;
		box.replaceChildren();
		const it = this.itemOf(st.id);
		const head = el(d, "div", "mappa-sheet-head");
		if (st.pane !== "item") {
			const back = el(d, "button", "mappa-btn mappa-sheet-back", "← Свойства");
			back.type = "button";
			bindTap(back, () => this.openPane("item"));
			head.appendChild(back);
		}
		const title = it ? ("owner" in it ? this.linkTitle(it) : it.label || (it.kind === "area" ? "Область" : "Узел")) : plainText(node.text) || "…";
		head.appendChild(el(d, "div", "mappa-sheet-title", title));
		const close = el(d, "button", "mappa-btn mappa-sheet-close", "✕");
		close.type = "button";
		close.setAttribute("aria-label", "Закрыть");
		bindTap(close, () => this.closeSheet());
		head.appendChild(close);
		box.appendChild(head);
		if (!it) this.renderAttPane(box, node);
		else if (st.pane === "look") this.renderLookPane(box, it);
		else if (st.pane === "note") this.renderNotePane(box, it);
		else if (st.pane === "field") this.renderFieldPane(box, it);
		else if (st.pane === "type") this.renderTypePane(box, it);
		else if (st.pane === "lens") this.renderLensPane(box, it);
		else if (st.pane === "link") this.renderLinkPane(box, it);
		else if ("owner" in it) this.renderLinkItem(box, it);
		else if (it.kind === "area") this.renderAreaItem(box, it);
		else this.renderNodeItem(box, it);
		box.scrollTop = scroll;
	}

	/** дальний конец нити: «Путь воина › Бокс» — подпись той мысли, какой она стала */
	private farName(l: SLink): string {
		const map = l.target.split("/").pop()!.replace(/\.md$/i, "");
		const text = l.toBid ? this.host.echoOf?.(l.target, l.toBid) ?? null : null;
		return `${map} › ${text ? plainText(text) || "…" : "…"}`;
	}

	private linkTitle(l: SLink): string {
		const to = l.to ? l.to.label : l.target ? this.farName(l) : "…";
		return `${l.label ? `${l.label} · ` : ""}${l.owner.label} → ${to}`;
	}

	private label(box: HTMLElement, text: string) {
		box.appendChild(el(box.ownerDocument, "div", "mappa-sheet-label", text));
	}

	private note(box: HTMLElement, text: string, warn = false) {
		box.appendChild(el(box.ownerDocument, "div", `mappa-sheet-note${warn ? " is-warn" : ""}`, text));
	}

	private chips(box: HTMLElement): HTMLElement {
		const row = el(box.ownerDocument, "div", "mappa-sch-chips");
		box.appendChild(row);
		return row;
	}

	private chip(row: HTMLElement, text: string, on: boolean, fn: () => void, title?: string): HTMLButtonElement {
		const b = this.button(row, text, `mappa-btn mappa-sch-chip${on ? " is-on" : ""}`, fn, title);
		b.setAttribute("aria-pressed", on ? "true" : "false");
		return b;
	}

	/** поле ввода в листе: пишет по Return и когда уходит фокус */
	private inputRow(box: HTMLElement, label: string, value: string, placeholder: string, commit: (v: string) => void, o: { focus?: boolean; select?: boolean; key?: string } = {}): HTMLInputElement {
		const d = box.ownerDocument;
		const row = el(d, "label", "mappa-sch-field-row");
		if (label) row.appendChild(el(d, "span", "mappa-sch-field-name", label));
		const input = el(d, "input", "mappa-sheet-input mappa-sch-field-input");
		input.type = "text";
		input.value = o.key && this.draft[o.key] !== undefined ? this.draft[o.key] : value;
		input.placeholder = placeholder;
		input.setAttribute("aria-label", label || placeholder);
		let done = false;
		const fire = () => {
			if (done) return;
			done = true;
			if (o.key) delete this.draft[o.key];
			if (input.value !== value) commit(input.value);
		};
		input.addEventListener("input", () => {
			if (o.key) this.draft[o.key] = input.value;
		});
		input.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				fire();
				input.blur();
			}
			if (e.key === "Escape") {
				input.value = value;
				done = true;
				input.blur();
			}
		});
		input.addEventListener("blur", () => fire());
		row.appendChild(input);
		box.appendChild(row);
		if (o.focus)
			window.setTimeout(() => {
				if (!input.isConnected) return;
				input.focus();
				if (o.select) input.select();
			}, 30);
		return input;
	}

	/** поля узла, области или связи: поля типа (пустые тоже) и свои */
	private renderFields(box: HTMLElement, owner: MapNode, type: string | null, have: { name: string; value: string; node: MapNode }[]) {
		const rows = fieldsFor(this.doc.nodeTypes, type, have);
		if (rows.length) this.label(box, "Поля");
		for (const f of rows) {
			this.inputRow(box, f.name, f.value, "—", (v) => this.edit(() => setField(owner, f.name, v)), { key: `f:${owner.id}:${f.name}` });
		}
		const add = this.button(box, "＋ Поле…", "mappa-btn mappa-sheet-item mappa-sch-add-field", () => this.openPane("field"), "Своё поле: имя и значение");
		add.classList.add("is-quiet");
	}

	private renderLinksList(box: HTMLElement, it: SItem) {
		const m = this.model;
		const links = linksAt(m, it);
		if (!links.length) return;
		this.label(box, "Связи");
		const list = el(box.ownerDocument, "div", "mappa-sch-list");
		for (const l of links) {
			const out = l.owner === it;
			const other = out ? l.to : l.owner;
			const where = other ? other.label || "…" : l.target ? this.farName(l) : "…";
			const text = `${l.type || "связь"} ${out ? "→" : "←"} ${where}${l.label ? ` · ${l.label}` : ""}`;
			this.button(list, text, "mappa-btn mappa-sheet-item mappa-sch-row", () => {
				this.select(l.id);
				this.openPane("item");
				if (other) this.ensureVisible(other.id);
			}, "Выбрать эту связь");
		}
		box.appendChild(list);
	}

	private renderAttList(box: HTMLElement, atts: MapNode[]) {
		if (!atts.length) return;
		this.label(box, "Прикреплённое");
		const list = el(box.ownerDocument, "div", "mappa-sch-list");
		for (const a of atts) {
			const emb = soleEmbed(a.text);
			const name = emb ? emb.alias || emb.target.split("/").pop()!.replace(/\.md$/i, "") : plainText(a.text) || "…";
			this.button(list, `${emb ? (emb.image ? "▣ " : "▤ ") : ""}${name}`, "mappa-btn mappa-sheet-item mappa-sch-row", () => {
				if (!this.openThing(a.id)) {
					this.select(a.id);
					this.openPane("item");
				}
			}, "Открыть");
		}
		box.appendChild(list);
	}

	/** «Прикрепить»: заметку, новую заметку, картинку — на поля, нитью к этому */
	private renderAttachRow(box: HTMLElement, owner: MapNode) {
		const h = this.host;
		if (!h.pickNote && !h.createNote && !h.pickImage && !h.createSheet && !h.pickSource) return;
		this.label(box, "Прикрепить");
		const row = el(box.ownerDocument, "div", "mappa-sheet-attach");
		if (h.pickNote) this.button(row, "Заметку…", "mappa-btn mappa-sheet-item", () => void this.attachFrom(owner, h.pickNote!()), "Заметка из хранилища — окном на полях");
		if (h.createNote)
			this.button(row, "Новую заметку…", "mappa-btn mappa-sheet-item", () => {
				this.draft.note = plainText(owner.text.replace(/\[\[[^\]|]*\|?([^\]]*)\]\]/g, "$1")).replace(/^✦\s*/, "");
				this.openPane("note");
			}, "Новая заметка сразу прикреплена");
		if (h.pickImage) this.button(row, "Картинку…", "mappa-btn mappa-sheet-item", () => void this.attachFrom(owner, h.pickImage!()), "Картинка из «Фото» или «Файлов»");
		if (h.createSheet && h.onOpenSheet)
			this.button(row, "Рукописный лист", "mappa-btn mappa-sheet-item", () => void this.attachFrom(owner, h.createSheet!(), true), "Новый лист для Apple Pencil — сразу во весь экран");
		// источник (0.12): на поля, как прикреплённая мысль
		if (h.pickSource) this.button(row, "Источник…", "mappa-btn mappa-sheet-item", () => void this.attachSource(owner), "Книга, цитата или закладка Читальни, сайт — на поля");
		box.appendChild(row);
	}

	private async attachSource(owner: MapNode) {
		let text: string | null = null;
		try {
			text = (await this.host.pickSource?.()) ?? null;
		} catch (err) {
			console.error("Mappa: источник", err);
			this.flash("Не вышло прикрепить");
			return;
		}
		if (!text || this.destroyed || !this.doc.find(owner.id)) return;
		const id = owner.id;
		this.edit(() => {
			attachTo(this.doc.find(id)!, text!);
		});
		this.view.attachments = true;
		this.canvas.setView({ attachments: true });
		this.select(id);
		this.openPane("item");
		this.flash("Источник прикреплён");
	}

	private async attachFrom(owner: MapNode, pick: Promise<string | null>, sheet = false) {
		let link: string | null = null;
		try {
			link = await pick;
		} catch (err) {
			console.error("Mappa: прикрепить", err);
			this.flash("Не вышло прикрепить");
			return;
		}
		if (!link || this.destroyed || !this.doc.find(owner.id)) return;
		const id = owner.id;
		this.edit(() => {
			attachTo(this.doc.find(id)!, `![[${link}]]`);
		});
		this.view.attachments = true;
		this.canvas.setView({ attachments: true });
		this.select(id);
		// новый лист (0.11) — сразу во весь экран
		if (sheet && this.host.onOpenSheet) {
			this.closeSheet();
			this.flush();
			this.host.onOpenSheet(link);
			return;
		}
		this.openPane("item");
		const name = link.split("|")[0].split("/").pop()!.replace(/\.md$/i, "");
		this.flash(`Прикреплено: «${name}»`);
	}

	private renderNotePane(box: HTMLElement, it: SItem | SLink) {
		this.label(box, "Новая заметка");
		const row = el(box.ownerDocument, "div", "mappa-sheet-row");
		const input = el(box.ownerDocument, "input", "mappa-sheet-input");
		input.type = "text";
		input.placeholder = "Имя заметки";
		input.value = this.draft.note ?? "";
		const go = () => {
			const name = input.value.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
			if (!name || !this.host.createNote) return input.focus();
			delete this.draft.note;
			void this.attachFrom(it.node, this.host.createNote(name));
		};
		input.addEventListener("input", () => (this.draft.note = input.value));
		input.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				go();
			}
		});
		row.appendChild(input);
		this.button(row, "Создать", "mappa-btn mod-cta mappa-sheet-add", go);
		box.appendChild(row);
		this.note(box, "Заметка появится рядом и встанет окном на полях, нитью к этому.");
		window.setTimeout(() => {
			if (input.isConnected) {
				input.focus();
				input.select();
			}
		}, 30);
	}

	private renderFieldPane(box: HTMLElement, it: SItem | SLink) {
		this.label(box, "Своё поле");
		const name = this.inputRow(box, "Имя", this.draft.fieldName ?? "", "Например: Стихия", () => {}, { focus: true, key: "fieldName" });
		const value = this.inputRow(box, "Значение", this.draft.fieldValue ?? "", "Например: Огонь", () => {}, { key: "fieldValue" });
		const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Добавить", "mappa-btn mod-cta", () => {
			const n = name.value.trim();
			const v = value.value.trim();
			if (!n || !v) {
				(n ? value : name).focus();
				return;
			}
			delete this.draft.fieldName;
			delete this.draft.fieldValue;
			this.edit(() => setField(it.node, n, v));
			this.openPane("item");
		});
		const type = "owner" in it ? it.type : it.kind === "node" ? it.type : null;
		if (type)
			this.button(row, `И в тип «${type}»`, "mappa-btn", () => {
				const n = name.value.trim();
				if (!n) return name.focus();
				delete this.draft.fieldName;
				delete this.draft.fieldValue;
				this.edit(() => {
					let t = this.doc.nodeTypes.find((x) => sameName(x.name, type));
					if (!t) this.doc.nodeTypes.push((t = { name: type, fields: [] }));
					if (!t.fields.some((f) => sameName(f, n))) t.fields.push(n);
					setField(it.node, n, value.value);
				});
				this.openPane("item");
			}, `Поле «…» будет у всех узлов типа «${type}»`);
		box.appendChild(row);
		this.note(box, "Поле пишется строкой «Имя:: значение» под узлом — так его понимает и Dataview.");
	}

	/** «Свойства» элемента доски (0.10): что это и что с ним сделать; без типов и полей схемы */
	private renderBoardItem(box: HTMLElement, n: SNode) {
		const emb = soleEmbed(n.node.text);
		const kind = this.canvas.kindOf(n.id);
		const card = this.canvas.elementOf(n.id);
		const name = emb ? emb.target.split("/").pop()!.replace(/\.md$/i, "") : "";
		const row = el(box.ownerDocument, "div", "mappa-sheet-attach");
		const act = (label: string, title: string, fn: () => void) => this.button(row, label, "mappa-btn mappa-sheet-item", fn, title);
		const source = this.canvas.sourceOf(n.id);
		if (source) {
			this.note(box, sourceHint(source));
			this.renderSourceActions(box, n.node, source);
		} else if (card?.dataset.door && this.host.onOpenDoor) {
			const door = card.dataset.door;
			this.note(box, `${card.classList.contains("is-mapwin") ? kindName((card.dataset.map as "map" | "schema" | "board") || "map") : "Древо"} «${name || plainText(n.node.text)}» — живым окном на доске.`);
			act("Войти", "На весь экран; «Выше» — назад на доску", () => {
				this.closeSheet();
				this.flush();
				this.host.onOpenDoor!(door, n.node);
			});
		} else if (emb && kind === "window" && card?.classList.contains("is-sheet")) {
			this.note(box, `Рукописный лист «${name.replace(/\.svg$/i, "")}»: Pencil рисует, палец двигает.`);
			if (this.host.onOpenSheet)
				act("Рисовать", "Лист во весь экран", () => {
					this.closeSheet();
					this.flush();
					this.host.onOpenSheet!(emb.target);
				});
		} else if (emb && kind === "window") {
			this.note(box, `Окно заметки «${name}»: в нём начало заметки, правка — прямо в окне.`);
			if (this.host.editEmbed && !card?.classList.contains("is-missing"))
				act("Править в окне", "Курсор в окне — пиши прямо на доске", () => {
					this.closeSheet();
					if (!this.startLive(n.id, emb.target)) this.host.onOpenEmbed?.(emb.target);
				});
		} else if (emb && kind === "picture") this.note(box, `Картинка «${name}».`);
		else
			act("Править текст", "Печать прямо на доске", () => {
				this.closeSheet();
				this.startEdit(n.node);
			});
		if (emb && this.host.onOpenEmbed && !card?.classList.contains("is-sheet"))
			act("Открыть отдельно", "Заметка или картинка — отдельно от доски", () => {
				this.closeSheet();
				this.flush();
				this.host.onOpenEmbed!(emb.target);
			});
		if (row.childElementCount) box.appendChild(row);
		this.renderLinksList(box, n);
		this.renderAttList(box, n.attachments);
		this.renderAttachRow(box, n.node);
		this.renderCommon(box, n);
	}

	private renderNodeItem(box: HTMLElement, n: SNode) {
		if (this.board) return this.renderBoardItem(box, n);
		const d = box.ownerDocument;
		const m = this.model;
		const source = this.canvas.sourceOf(n.id);
		if (source) this.renderSourceActions(box, n.node, source);
		// тип
		this.label(box, "Тип");
		const types = this.chips(box);
		for (const t of this.doc.nodeTypes) this.chip(types, t.name, !!n.type && sameName(n.type, t.name), () => this.edit(() => {
			if (n.type && sameName(n.type, t.name)) delete n.node.deco.ntype;
			else n.node.deco.ntype = t.name;
		}), `Тип «${t.name}»: поля ${t.fields.join(", ") || "—"}`);
		this.chip(types, "＋ Тип…", false, () => this.openPane("type"), "Новый тип узла с полями");
		this.renderFields(box, n.node, n.type, n.fields);
		// входит в
		const areas = areasOf(m, n);
		if (areas.length) {
			this.label(box, "Входит в");
			const row = this.chips(box);
			for (const a of areas) {
				const b = this.chip(row, a.label || "Область", false, () => {
					// область в другой линзе — включить её линзу, чтобы было видно
					if (a.lens && !this.canvas.areaVisible(a)) this.setView({ lens: a.lens });
					this.select(a.id);
					this.openPane("item");
				}, a.lens ? `Линза «${a.lens}»` : "Область");
				if (a.tone) b.style.setProperty("--mappa-tone", toneVar(a.tone));
				b.classList.add("has-tone");
			}
		}
		this.renderLinksList(box, n);
		this.renderAttList(box, n.attachments);
		this.renderAttachRow(box, n.node);
		this.renderCommon(box, n);
		// зеркало
		if (n.pair) {
			const partner = m.byBid.get(n.pair);
			this.button(box, `Зеркало с «${partner?.label ?? "…"}» — выключить`, "mappa-btn mappa-sheet-item", () => this.edit(() => {
				delete n.node.deco.pair;
				if (partner && partner.kind === "node" && partner.node.deco.pair === n.bid) delete partner.node.deco.pair;
			}), "Двигать этот узел без пары");
		}
		void d;
	}

	private renderAreaItem(box: HTMLElement, a: SArea) {
		const m = this.model;
		this.inputRow(box, "Имя", a.label, "Имя области", (v) => {
			const t = v.replace(/\s+/g, " ").trim();
			if (t) this.edit(() => void (a.node.text = t));
		}, { focus: this.focusName, select: this.focusName });
		this.focusName = false;
		this.label(box, "Цвет");
		const sw = this.chips(box);
		for (const t of TONES) {
			const b = this.chip(sw, "", a.tone === t.id, () => this.edit(() => void (a.node.deco.area = { ...a.node.deco.area, color: t.id })), t.name);
			b.classList.add("mappa-sch-swatch");
			b.style.setProperty("--mappa-tone", toneVar(t.id));
		}
		this.label(box, "Линза");
		const lens = this.chips(box);
		this.chip(lens, "без линзы", !a.lens, () => this.edit(() => void delete a.node.deco.lens), "Видна всегда");
		for (const l of lensesOf(m)) this.chip(lens, l, !!a.lens && sameName(a.lens, l), () => this.edit(() => void (a.node.deco.lens = l)), `Видна в линзе «${l}»`);
		this.chip(lens, "＋ Линза…", false, () => this.openPane("lens"), "Новая линза");
		const members = membersOf(m, a);
		this.label(box, `Узлы · ${members.length}`);
		const row = this.chips(box);
		for (const n of members) this.chip(row, n.label || "…", false, () => {
			this.select(n.id);
			this.openPane("item");
		});
		const edit = this.button(box, this.mode === "area" ? "Касайся узлов — добавить или убрать" : "Добавить или убрать узлы", "mappa-btn mappa-sheet-item", () => {
			this.setMode("area");
			this.select(a.id);
			this.closeSheet();
			this.flash(`Касайся узлов — добавить в «${a.label}» или убрать`, 4000);
		}, "Режим «Область»: касание узла добавляет его или убирает");
		edit.disabled = this.mode === "area";
		this.renderFields(box, a.node, null, a.fields);
		this.renderLinksList(box, a);
		this.renderAttList(box, a.attachments);
		this.renderAttachRow(box, a.node);
		this.renderCommon(box, a);
	}

	private renderLinkItem(box: HTMLElement, l: SLink) {
		this.inputRow(box, "Подпись", l.label, "Например: 13 · ג", (v) => this.edit(() => setLinkLabel(l, v)));
		this.label(box, "Тип");
		const row = this.chips(box);
		this.chip(row, "без типа", !l.type, () => this.edit(() => void (l.node.deco.rel = "")));
		for (const t of relNames(this.doc, this.model)) this.chip(row, t, sameName(l.type, t), () => this.edit(() => void (l.node.deco.rel = t)));
		this.chip(row, "＋ Тип…", false, () => this.openPane("link"), "Новый тип связи");
		if (l.type) this.button(box, `Вид связей «${l.type}»…`, "mappa-btn mappa-sheet-item", () => this.openPane("look"), "Линия, цвет, стрелки — у всех связей этого типа");
		if (l.to) this.renderFields(box, l.node, l.type || null, l.fields);
		this.renderAttList(box, l.attachments);
		this.renderAttachRow(box, l.node);
		const row2 = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		if (l.to && !("owner" in l.to))
			this.button(row2, "Обратно", "mappa-btn", () => this.reverseLink(l), "Поменять направление: связь пойдёт от другого конца");
		this.button(row2, "Удалить связь", "mappa-btn mod-warning", () => {
			this.edit(() => {
				l.node.parent!.children = l.node.parent!.children.filter((c) => c !== l.node);
			}, false);
			this.select(null);
			this.flash("Связь удалена. «Отменить» вернёт");
		});
		box.appendChild(row2);
		if (!l.to) this.note(box, "Связь ведёт в другую карту — дуга к плашке у края экрана.");
	}

	private reverseLink(l: SLink) {
		const to = l.to;
		if (!to || "owner" in to) return;
		let made: MapNode | null = null;
		this.edit(() => {
			const bid = this.ensureBid(l.owner.node);
			if (!bid) return false;
			l.node.parent!.children = l.node.parent!.children.filter((c) => c !== l.node);
			const n = addLink(to.node, "", bid, l.type, l.label);
			n.bid = l.node.bid;
			n.children = l.node.children;
			for (const c of n.children) c.parent = n;
			made = n;
			return true;
		});
		if (made) {
			this.select((made as MapNode).id);
			this.openPane("item");
		}
	}

	/** у узла и области: «Связать…», «Скопировать ссылку» */
	private renderCommon(box: HTMLElement, it: SItem) {
		const row = el(box.ownerDocument, "div", "mappa-sheet-attach");
		if (this.host.pickNodeLink) this.button(row, "Связать…", "mappa-btn mappa-sheet-item", () => void this.linkOther(it), "С мыслью любой карты — связью или двойником");
		if (this.host.onCopyLink)
			this.button(row, "Скопировать ссылку", "mappa-btn mappa-sheet-item", () => void this.copyLink(it.node), "Ссылка [[Схема#^id|…]] — вставь её в любую заметку");
		if (row.childElementCount) box.appendChild(row);
	}

	private async copyLink(node: MapNode) {
		if (!this.host.onCopyLink) return;
		if (!node.bid) {
			this.ensureBid(node);
			this.changed();
		}
		const link = await this.host.onCopyLink(node, this.doc);
		if (!this.destroyed) this.flash(link ? `Скопировано: ${link}` : "Скопировать не вышло", 4000);
	}

	private linkDraft: { linktext: string; id: string; label: string } | null = null;

	/** «Связать…»: мысль любой карты — связью (в эту же схему — линией, в другую — нитью) или двойником */
	private async linkOther(it: SItem) {
		let got: { linktext: string; id: string; label: string } | null = null;
		try {
			got = (await this.host.pickNodeLink?.(it.node, this.doc)) ?? null;
		} catch (err) {
			console.error("Mappa: связать", err);
		}
		if (!got || this.destroyed || !this.doc.find(it.id)) return;
		this.linkDraft = got;
		this.select(it.id);
		this.sheet = { pane: "link", id: it.id };
		this.renderSheet();
	}

	/** новый тип связи — для выбранной связи, или выбор, как связать мысль другой карты */
	private renderLinkPane(box: HTMLElement, it: SItem | SLink) {
		const got = this.linkDraft;
		if (got && !("owner" in it)) {
			this.label(box, `С «${got.label}»`);
			const here = this.model.byBid.get(got.id);
			const row = el(box.ownerDocument, "div", "mappa-sheet-attach");
			this.button(row, "Связью", "mappa-btn mappa-sheet-item", () => {
				this.linkDraft = null;
				let made: MapNode | null = null;
				this.edit(() => void (made = addLink(it.node, here ? "" : got.linktext, got.id, this.pickTypes()[0] ?? "")));
				if (made) {
					this.select((made as MapNode).id);
					this.openPane("item");
				}
				this.flash(here ? `Связь к «${got.label}»` : `Нить к «${got.label}» — плашкой у края`);
			}, "Связь этого узла с той мыслью");
			this.button(row, "Двойником", "mappa-btn mappa-sheet-item", () => {
				this.linkDraft = null;
				this.edit(() => void attachTo(it.node, `[[${got.linktext}#^${got.id}|${got.label.replace(/[|[\]]/g, " ").trim() || "…"}]]`));
				this.openPane("item");
				this.flash(`Двойник «${got.label}» — на полях`);
			}, "Та же мысль и здесь — карточкой на полях");
			box.appendChild(row);
			this.note(box, "Связь — линия (в другую карту — дуга к плашке у края). Двойник — та же мысль карточкой на полях; касание ведёт к подлиннику.");
			return;
		}
		// новый тип связи
		this.label(box, "Новый тип связи");
		const input = this.inputRow(box, "", "", "Например: эманирует", () => {}, { focus: true, key: "relName" });
		const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Создать", "mappa-btn mod-cta", () => {
			const name = input.value.replace(/[:%\n]/g, " ").replace(/\s+/g, " ").trim();
			if (!name) return input.focus();
			delete this.draft.relName;
			this.edit(() => {
				if (!findRelType(this.doc.relTypes, name)) this.doc.relTypes.push({ name, arrow: "none" });
				if ("owner" in it) it.node.deco.rel = name;
			});
			this.recent = [name, ...this.recent.filter((t) => !sameName(t, name))];
			this.openPane("item");
		});
		box.appendChild(row);
	}

	private renderTypePane(box: HTMLElement, it: SItem | SLink) {
		this.label(box, "Новый тип узла");
		const name = this.inputRow(box, "Имя", "", "Например: Часть души", () => {}, { focus: true, key: "typeName" });
		const fields = this.inputRow(box, "Поля", "", "Через запятую: Буква, Стихия", () => {}, { key: "typeFields" });
		const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Создать", "mappa-btn mod-cta", () => {
			const n = name.value.replace(/[:%\n]/g, " ").replace(/\s+/g, " ").trim();
			if (!n) return name.focus();
			const fs = fields.value.split(",").map((f) => f.replace(/[:%\n]/g, " ").trim()).filter(Boolean);
			delete this.draft.typeName;
			delete this.draft.typeFields;
			this.edit(() => {
				const t = this.doc.nodeTypes.find((x) => sameName(x.name, n));
				if (t) {
					for (const f of fs) if (!t.fields.some((x) => sameName(x, f))) t.fields.push(f);
				} else this.doc.nodeTypes.push({ name: n, fields: fs });
				if (!("owner" in it) && it.kind === "node") it.node.deco.ntype = n;
			});
			this.openPane("item");
		});
		box.appendChild(row);
		this.note(box, "Тип узла — набор полей: у нового узла этого типа они сразу есть (пустые).");
	}

	private renderLensPane(box: HTMLElement, it: SItem | SLink) {
		this.label(box, "Новая линза");
		const input = this.inputRow(box, "", "", "Например: Миры", () => {}, { focus: true, key: "lensName" });
		const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Создать", "mappa-btn mod-cta", () => {
			const name = input.value.replace(/[:%\n]/g, " ").replace(/\s+/g, " ").trim();
			if (!name) return input.focus();
			delete this.draft.lensName;
			this.edit(() => void (it.node.deco.lens = name));
			this.setView({ lens: name });
			this.openPane("item");
		});
		box.appendChild(row);
		this.note(box, "Линза — ряд вверху: в ней видны только её области, и узлы окрашены их цветом.");
	}

	/** «Стиль»: у узла — цвет и подписи на нём, у связи — вид её типа */
	private renderLookPane(box: HTMLElement, it: SItem | SLink) {
		if ("owner" in it) return this.renderRelLook(box, it);
		if (it.kind === "area") {
			this.openPane("item");
			return;
		}
		if (this.board) return this.renderBoardLook(box, it);
		this.label(box, "Цвет узла");
		const sw = this.chips(box);
		this.chip(sw, "без цвета", !it.tone, () => this.edit(() => void delete it.node.deco.color));
		for (const t of TONES) {
			const b = this.chip(sw, "", it.tone === t.id, () => this.edit(() => void (it.node.deco.color = t.id)), t.name);
			b.classList.add("mappa-sch-swatch");
			b.style.setProperty("--mappa-tone", toneVar(t.id));
		}
		const names: string[] = [];
		for (const t of this.doc.nodeTypes) for (const f of t.fields) if (!names.some((x) => sameName(x, f))) names.push(f);
		for (const n of this.model.nodes) for (const f of n.fields) if (!names.some((x) => sameName(x, f.name))) names.push(f.name);
		this.label(box, "Издали на узле");
		const far = this.chips(box);
		this.chip(far, "первая буква", !this.view.far, () => this.setView({ far: null }));
		for (const f of names) this.chip(far, f, !!this.view.far && sameName(this.view.far, f), () => this.setView({ far: f }));
		this.label(box, "Вплотную под узлом");
		const fr = this.chips(box);
		this.chip(fr, "нет", !this.view.field, () => this.setView({ field: null }));
		for (const f of names) this.chip(fr, f, !!this.view.field && sameName(this.view.field, f), () => this.setView({ field: f }));
		this.note(box, "Издали на узле — первая буква или значение поля (до трёх знаков: номер, буква). Ближе — имена, вплотную — значение поля под узлом.");
	}

	/** «Стиль» элемента доски (0.10): цвет; у текста — размер и начертание */
	private renderBoardLook(box: HTMLElement, it: SNode) {
		const n = it.node;
		const text = !this.canvas.kindOf(it.id);
		this.label(box, text ? "Цвет листка" : "Цвет рамки");
		const sw = this.chips(box);
		this.chip(sw, "без цвета", !it.tone, () => this.edit(() => void delete n.deco.color));
		for (const t of TONES) {
			const b = this.chip(sw, "", it.tone === t.id, () => this.edit(() => void (n.deco.color = t.id)), t.name);
			b.classList.add("mappa-sch-swatch");
			b.style.setProperty("--mappa-tone", toneVar(t.id));
		}
		if (!text) return this.note(box, "Размер — уголком выбранного: тяни за правый нижний угол. Двойное касание уголка — обычный размер.");
		this.label(box, "Размер текста");
		const sz = this.chips(box);
		const cur = n.deco.size && n.deco.size !== "normal" ? n.deco.size : "normal";
		const setSize = (v: "small" | "normal" | "big" | "title") => () =>
			this.edit(() => {
				if (v === "normal") delete n.deco.size;
				else n.deco.size = v;
			});
		this.chip(sz, "мелко", cur === "small", setSize("small"));
		this.chip(sz, "обычно", cur === "normal", setSize("normal"));
		this.chip(sz, "крупно", cur === "big", setSize("big"));
		this.chip(sz, "заголовок", cur === "title", setSize("title"));
		this.label(box, "Начертание");
		const st = this.chips(box);
		this.chip(st, "жирно", !!n.deco.bold, () =>
			this.edit(() => {
				if (n.deco.bold) delete n.deco.bold;
				else n.deco.bold = true;
			}),
		);
		this.chip(st, "курсив", !!n.deco.italic, () =>
			this.edit(() => {
				if (n.deco.italic) delete n.deco.italic;
				else n.deco.italic = true;
			}),
		);
		this.note(box, "С цветом текст становится листком-наклейкой. Ширину задаёт уголок выбранного.");
	}

	private renderRelLook(box: HTMLElement, l: SLink) {
		if (!l.type) {
			this.note(box, "У связи без типа вид обычный. Дай ей тип — и вид этого типа можно поменять.");
			return;
		}
		const name = l.type;
		const rel = relOf(this.doc.relTypes, name);
		const change = (fn: (t: RelType) => void) =>
			this.edit(() => {
				let t = findRelType(this.doc.relTypes, name);
				if (!t) this.doc.relTypes.push((t = { name, arrow: "none" }));
				fn(t);
			});
		this.label(box, `Вид связей «${name}»`);
		const pat = this.chips(box);
		for (const p of PATTERNS) this.chip(pat, p.name, (rel.pattern ?? "solid") === p.id, () => change((t) => void (t.pattern = p.id === "solid" ? undefined : (p.id as LinePattern))));
		const wid = this.chips(box);
		for (const w of [WIDTHS[0], WIDTHS[2], WIDTHS[1]]) this.chip(wid, w.name, (rel.width ?? "normal") === w.id, () => change((t) => void (t.width = w.id === "normal" ? undefined : (w.id as LineWidth))));
		const arr = this.chips(box);
		for (const [id, label] of [
			["none", "без стрелки"],
			["end", "стрелка"],
			["both", "в обе стороны"],
		] as const)
			this.chip(arr, label, rel.arrow === id, () => change((t) => void (t.arrow = id)));
		this.label(box, "Цвет");
		const sw = this.chips(box);
		this.chip(sw, "чернила", !rel.color, () => change((t) => void delete t.color));
		for (const t of TONES) {
			const b = this.chip(sw, "", rel.color === t.id, () => change((x) => void (x.color = t.id as Tone)), t.name);
			b.classList.add("mappa-sch-swatch");
			b.style.setProperty("--mappa-tone", toneVar(t.id));
		}
		const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Переименовать…", "mappa-btn", () => {
			this.draft.renameRel = name;
			this.sheet = { pane: "type", id: l.id };
			this.renderRename(box, l, name);
		});
		this.button(row, "Удалить тип", "mappa-btn mod-warning", () => {
			this.edit(() => {
				this.doc.relTypes = this.doc.relTypes.filter((t) => !sameName(t.name, name));
				for (const x of this.model.links) if (sameName(x.type, name)) x.node.deco.rel = "";
			});
			this.openPane("item");
			this.flash(`Тип «${name}» удалён — его связи остались, без типа`);
		}, "Связи останутся, без типа");
		box.appendChild(row);
		this.note(box, "Вид меняется у всех связей этого типа сразу. Легенда внизу — из этих же типов.");
	}

	private renderRename(box: HTMLElement, l: SLink, name: string) {
		box.replaceChildren();
		const d = box.ownerDocument;
		const head = el(d, "div", "mappa-sheet-head");
		const back = el(d, "button", "mappa-btn mappa-sheet-back", "← Вид");
		back.type = "button";
		bindTap(back, () => this.openPane("look"));
		head.append(back, el(d, "div", "mappa-sheet-title", `Тип «${name}»`));
		box.appendChild(head);
		const input = this.inputRow(box, "Новое имя", name, name, () => {}, { focus: true, select: true });
		const row = el(d, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Переименовать", "mappa-btn mod-cta", () => {
			const to = input.value.replace(/[:%\n]/g, " ").replace(/\s+/g, " ").trim();
			if (!to || sameName(to, name)) return this.openPane("look");
			this.edit(() => {
				const t = findRelType(this.doc.relTypes, name);
				if (t) t.name = to;
				for (const x of this.model.links) if (sameName(x.type, name)) x.node.deco.rel = to;
				this.view.hidden = this.view.hidden.map((h) => (sameName(h, name) ? to : h));
			});
			this.recent = this.recent.map((r) => (sameName(r, name) ? to : r));
			this.select(l.id);
			this.openPane("look");
		});
		box.appendChild(row);
	}

	/** прикреплённое: открыть, править, убрать */
	private renderAttPane(box: HTMLElement, n: MapNode) {
		const owner = this.ownerItemOf(n);
		if (owner) this.note(box, `Прикреплено к «${"owner" in owner ? this.linkTitle(owner) : owner.label}»`);
		const source = this.canvas.sourceOf(n.id);
		if (source) {
			this.renderSourceActions(box, n, source);
			const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
			this.button(row, "Убрать", "mappa-btn mod-warning", () => {
				this.edit(() => {
					n.parent!.children = n.parent!.children.filter((c) => c !== n);
				}, false);
				this.select(null);
				this.flash("Убрано с полей. «Отменить» вернёт");
			});
			box.appendChild(row);
			return;
		}
		const row = el(box.ownerDocument, "div", "mappa-sheet-row mappa-sheet-confirm");
		this.button(row, "Открыть", "mappa-btn mod-cta", () => {
			if (!this.openThing(n.id)) this.flash("Открывать нечего — это просто мысль");
		});
		this.button(row, "Изменить", "mappa-btn", () => this.startEdit(n));
		this.button(row, "Убрать", "mappa-btn mod-warning", () => {
			this.edit(() => {
				n.parent!.children = n.parent!.children.filter((c) => c !== n);
			}, false);
			this.select(null);
			this.flash("Убрано с полей. «Отменить» вернёт");
		});
		box.appendChild(row);
	}

	// ── нити в другие карты ──

	private queueThreads() {
		if (!this.threads || this.threadsRaf !== null || this.destroyed) return;
		this.threadsRaf = requestAnimationFrame(() => {
			this.threadsRaf = null;
			this.drawThreads();
		});
	}

	private drawThreads() {
		const t = this.threads;
		if (!t || this.destroyed || !this.canvas.model) return;
		if (this.threadsDirty && this.host.threadsOf) {
			this.threadsDirty = false;
			const data = this.host.threadsOf(this.doc);
			// связи внутри схемы схема рисует сама; нить от пункта-связи — от её узла
			const ownerId = (id: number) => {
				const it = this.itemOf(id);
				if (it) return "owner" in it ? it.owner.id : id;
				const n = this.doc.find(id);
				const o = n ? this.ownerItemOf(n) : null;
				return o ? ("owner" in o ? o.owner.id : o.id) : id;
			};
			t.setData({ inner: [], outer: data.outer.map((o) => ({ ...o, node: ownerId(o.node) })) });
		}
		t.draw();
		const b = this.threadsBtn;
		if (b) {
			b.style.display = t.has ? "" : "none";
			b.textContent = `✦ Связи: ${THREAD_MODE_LABEL[this.host.threadMode?.() ?? "quiet"]}`;
		}
		this.el.classList.toggle("has-threads", t.has);
	}

	private cycleThreadMode() {
		const cur = this.host.threadMode?.() ?? "quiet";
		const next = THREAD_MODES[(THREAD_MODES.indexOf(cur) + 1) % THREAD_MODES.length];
		this.host.setThreadMode?.(next);
		this.threads?.setMode(next);
		this.drawThreads();
	}

	// ── картинка ──

	async saveImage(): Promise<void> {
		return this.exportAs("png");
	}

	private exportSheet: ExportSheet | null = null;

	/** «Выгрузить»: картинкой или PDF */
	openExport() {
		if (this.editing) this.stopEditing();
		const items = exportsFor(this.doc.kind).filter((e) => (e.kind === "png" ? !!this.host.onSaveImage : !!this.host.onSaveFile));
		if (!items.length) return;
		this.exportSheet ??= new ExportSheet(this.el, (k) => void this.exportAs(k), () => !this.destroyed && this.viewport.focus({ preventScroll: true }));
		this.exportSheet.show(items);
	}

	/** схема и доска — рисунком: PNG или PDF с той же картинкой */
	async exportAs(kind: ExportKind): Promise<void> {
		const saveImage = this.host.onSaveImage;
		const saveFile = this.host.onSaveFile;
		if ((kind !== "png" && kind !== "pdf") || this.exporting || (kind === "png" ? !saveImage : !saveFile)) return;
		if (this.editing) this.stopEditing();
		this.exporting = true;
		const keep = { primary: this.primary, multi: [...this.multi] };
		this.canvas.setSelection([], null);
		const btn = this.buttons.image;
		if (btn) {
			btn.disabled = true;
			btn.setAttribute("aria-busy", "true");
		}
		const word = kind === "png" ? "Картинка" : "PDF";
		const what = this.board ? "доску" : "схему";
		const title = plainText(this.doc.rootLabel()) || (this.board ? "Доска" : "Схема");
		this.flash(`${word}: рисую ${what}…`, 60000);
		try {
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
				const pdf = pngToPdf(img.png, { title, width: (img.width / img.scale) * 0.75, height: (img.height / img.scale) * 0.75 });
				const where = await saveFile!({ data: pdf, ext: "pdf", title, open: true });
				if (!this.destroyed) this.flash(where ? `PDF: ${where}` : "PDF не сохранили", 5000);
			}
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			if (!this.destroyed) this.flash(kind === "png" ? `Картинку сохранить не вышло: ${why}` : `PDF: сохранить не вышло — ${why}`, 6000);
		} finally {
			this.exporting = false;
			if (btn) {
				btn.disabled = false;
				btn.removeAttribute("aria-busy");
			}
			if (!this.destroyed) this.canvas.setSelection(keep.multi, keep.primary);
		}
	}
}
