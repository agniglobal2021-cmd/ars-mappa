// Отрисовка карты: карточки — блоки HTML поверх одного SVG с плавными ветками.
// Холст ничего не знает об Obsidian: его используют и вклейка в заметке, и правка во весь экран.

import { THREAD_MARK, echoLinkOf, threadLinksOf, withoutThreads } from "./binding";
import { Dir, Fork, Kids, Look, StyleDef, Tone, effectiveStyles, resolveLook } from "./deco";
import { glyph } from "./icons";
import { InlineContext, renderInline, wikilinksOf } from "./inline";
import { BACK, LNode, LayoutResult, colIndent, layoutMap, topGap } from "./layout";
import { DocKind, MapDoc, MapNode, kindName } from "./model";
import { AwayGroup, awayCount } from "./places";
import { SOURCE_STYLE, SourceInfo, SourceLink, fallbackInfo, fillSourceEl, soleSource } from "./source";

const SVG_NS = "http://www.w3.org/2000/svg";
export const BRANCH_COLORS = 6;

/** дверь: мысль ведёт в отдельное древо — заметку со своей картой */
export interface DoorInfo {
	/** сколько мыслей в том древе */
	count: number;
	/** центр того древа */
	title: string;
}

export interface CanvasOptions extends InlineContext {
	/** значки свёртки и выбор карточек (правка); во вклейке — false */
	interactive: boolean;
	/** ведёт ли ссылка [[…]] в отдельное древо */
	doorOf?: (target: string) => DoorInfo | null;
	/** холст снова на экране, а пересборка ждёт: сделать её самому (с привязкой вида), иначе холст пересоберётся сам */
	onShown?: () => void;
	/** холст сам разложил карту заново (догрузилась картинка) */
	onResized?: () => void;
	/** вставка ![[…]] на карте: заметка (окно) или картинка с адресом; null — такой нет в хранилище */
	embedOf?: (target: string) => EmbedInfo | null;
	/** начало заметки в окне: Markdown рисует плагин */
	fillWindow?: (body: HTMLElement, target: string) => void;
	/** двойник [[Карта#^id|…]]: нынешний текст подлинника; null — подлинник не нашёлся (0.6.4) */
	echoOf?: (target: string, id: string) => string | null;
	/** источник (0.12): что за ссылкой мысли — книга, место в книге, сайт; null — не источник */
	sourceOf?: (link: SourceLink) => SourceInfo | null;
	/** карточки строятся заново: сейчас (до первой карточки) — узнать, где ещё стоят мысли карты (1.4) */
	beforeBuild?: () => void;
	/** ветки других мест этой мысли: под двойником — ветки подлинника, с пометкой `отовсюду` — отовсюду (1.4) */
	awayOf?: (node: MapNode) => AwayGroup[] | null;
	/** во скольких местах стоит мысль (с этим); меньше двух — значка нет (1.4) */
	placesOf?: (node: MapNode) => number;
	/** карточки построены заново (для слоя нитей) */
	onBuilt?: () => void;
	/** карточки встали на места */
	onLaidOut?: () => void;
}

/** что за вставкой ![[…]] */
export interface EmbedInfo {
	kind: "note" | "image";
	/** название: имя заметки или файла */
	title: string;
	/** адрес картинки для <img> */
	src?: string;
	/** заметка — целиком карта, схема или доска (0.10): в окне живая карта, касание — влёт в неё */
	map?: DocKind;
	/** рукописный лист (0.11): его размер — окно той же пропорции, касание — лист во весь экран */
	sheet?: { w: number; h: number };
}

/** пометка в src окна: в нём живая карта — окно крупнее и высотой не по тексту (0.10) */
export const MAP_WINDOW = "mappa:map";
/** пометка в src окна с рукописным листом: `mappa:sheet:1200x800` (0.11) */
export const SHEET_WINDOW = "mappa:sheet:";
/** окно с листом: ширина, пока уголком не задали свою; высота — по пропорции листа плюс шапка */
export const SHEET_WINDOW_W = 360;
const WIN_HEAD = 30;

/** у окна своя высота, не по тексту: живая карта, рукописный лист */
export function fixedWindow(src: string | undefined): boolean {
	return src === MAP_WINDOW || !!src?.startsWith(SHEET_WINDOW);
}

/** пропорция листа (высота / ширина) из src окна */
export function sheetRatio(src: string | undefined): number | null {
	if (!src?.startsWith(SHEET_WINDOW)) return null;
	const m = /(\d+)x(\d+)$/.exec(src);
	return m && +m[1] > 0 ? +m[2] / +m[1] : null;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic)$/i;

/** мысль — одна вставка ![[…]] и больше ничего: окно заметки или картинка на карте */
export function soleEmbed(text: string): { target: string; alias: string | null; image: boolean } | null {
	const m = /^\s*!\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]\s*$/.exec(text);
	if (!m) return null;
	const target = m[1].trim();
	if (!target) return null;
	return { target, alias: m[2]?.trim() || null, image: IMAGE_EXT.test(target.replace(/#.*$/, "")) };
}

/** размеры окон и картинок, пока уголком не задали свои (в точках карты) */
export const WINDOW_SIZE = { w: 280, h: 180 };
/** окно с живой картой (0.10) — крупнее: карту в нём видно */
export const MAP_WINDOW_SIZE = { w: 440, h: 300 };
export const PICTURE_W = 240;

/** пропорции картинок (высота / ширина) — чтобы пересборка не прыгала, пока картинка грузится */
const ratios = new Map<string, number>();

const WIN_ICON = ["M3.5 1.5h6l3 3v10h-9z", "M9.5 1.5v3h3", "M5.5 8h5", "M5.5 10.5h5", "M5.5 13h3"];
/** значок листа: страница с росчерком пера */
const SHEET_ICON = ["M2.5 1.5h11v13h-11z", "M4.5 10.5c1.5-3 2.5-4 3.5-2.5s1.5 1.5 3.5-2"];

const DOOR_ICON = ["M1.5 4.5h9v8h-9z", "M4.5 4.5v-3h9v8h-3"];

/** значок двери: колода из двух листов — за карточкой лежит целое древо */
export function doorIcon(d: Document, size = 11): SVGSVGElement {
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 15 14");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(Math.round((size * 14) / 15)));
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-door-icon");
	for (const dd of DOOR_ICON) {
		const p = d.createElementNS(SVG_NS, "path");
		p.setAttribute("d", dd);
		svg.appendChild(p);
	}
	return svg;
}

/** значок мест (1.4): два пересекающихся круга — одна мысль стоит в нескольких местах */
export function placesIcon(d: Document, size = 12): SVGSVGElement {
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 16 12");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(Math.round((size * 12) / 16)));
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-door-icon", "mappa-places-icon");
	for (const cx of [5.5, 10.5]) {
		const c = d.createElementNS(SVG_NS, "circle");
		c.setAttribute("cx", String(cx));
		c.setAttribute("cy", "6");
		c.setAttribute("r", "4.25");
		svg.appendChild(c);
	}
	return svg;
}

/** окно заметки или картинка в карточке (карта и схема): что вышло и адрес картинки.
 *  onRatio — пропорции картинки стали известны (карточка другой высоты: разложить заново) */
export function fillEmbedEl(
	el: HTMLElement,
	emb: NonNullable<ReturnType<typeof soleEmbed>>,
	opts: Pick<CanvasOptions, "embedOf" | "fillWindow"> & { interactive?: boolean },
	onRatio: () => void,
	folded = false,
): { kind: "window" | "picture"; src?: string } {
	const d = el.ownerDocument;
	const known = opts.embedOf ? opts.embedOf(emb.target) : undefined;
	const name = emb.target.replace(/#.*$/, "").split("/").pop()!.replace(/\.md$/i, "");
	const info: EmbedInfo | null = known === undefined ? { kind: emb.image ? "image" : "note", title: name } : known;
	const title = emb.alias || info?.title || name;
	if (info?.kind === "image") {
		el.classList.add("is-picture");
		const frame = d.createElement("span");
		frame.className = "mappa-pic";
		if (info.src) {
			const img = d.createElement("img");
			img.alt = title;
			img.draggable = false;
			img.decoding = "async";
			img.addEventListener("load", () => {
				if (!img.naturalWidth) return;
				const r = img.naturalHeight / img.naturalWidth;
				const was = ratios.get(info.src!);
				ratios.set(info.src!, r);
				// пропорции стали известны — карточка другой высоты: разложить заново
				if (was === undefined || Math.abs(was - r) > 0.005) onRatio();
			});
			img.src = info.src;
			frame.appendChild(img);
		} else {
			frame.classList.add("is-missing");
			frame.textContent = title;
		}
		el.appendChild(frame);
		el.setAttribute("aria-label", `Картинка «${title}»`);
		return { kind: "picture", src: info.src };
	}
	el.classList.add("is-window");
	const head = d.createElement("span");
	head.className = "mappa-win-head";
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", "13");
	svg.setAttribute("height", "13");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-win-icon");
	for (const dd of info?.sheet ? SHEET_ICON : WIN_ICON) {
		const p = d.createElementNS(SVG_NS, "path");
		p.setAttribute("d", dd);
		svg.appendChild(p);
	}
	head.appendChild(svg);
	const tt = d.createElement("span");
	tt.className = "mappa-win-title";
	tt.textContent = title;
	head.appendChild(tt);
	// кнопки шапки (0.7.2): свернуть до шапки и открыть отдельно — только в правке карты
	if (opts.interactive && info) {
		const tools = d.createElement("span");
		tools.className = "mappa-win-tools";
		const fold = d.createElement("span");
		fold.className = "mappa-win-btn mappa-win-fold";
		fold.textContent = folded ? "▸" : "▾";
		fold.setAttribute("role", "button");
		fold.setAttribute("aria-label", folded ? "Развернуть окно" : "Свернуть окно до шапки");
		const open = d.createElement("span");
		open.className = "mappa-win-btn mappa-win-open";
		open.textContent = "↗";
		open.setAttribute("role", "button");
		open.setAttribute("aria-label", info.sheet ? "Лист во весь экран" : "Открыть заметку отдельно");
		tools.append(fold, open);
		head.appendChild(tools);
	}
	el.appendChild(head);
	if (folded) el.classList.add("is-folded");
	const body = d.createElement("span");
	body.className = "mappa-win-body";
	// сначала в окно, потом заполнить: «3/5» ставится в шапку рядом
	el.appendChild(body);
	if (!info) {
		el.classList.add("is-missing");
		body.textContent = "Такой заметки нет";
	} else if (opts.fillWindow) opts.fillWindow(body, emb.target);
	// целиком карта, схема или доска: в окне живая карта (0.10)
	if (info?.map) {
		el.classList.add("is-mapwin");
		el.dataset.map = info.map;
		el.setAttribute("aria-label", `${kindName(info.map)} «${title}»`);
		return { kind: "window", src: MAP_WINDOW };
	}
	// рукописный лист (0.11): окно его пропорции, касание — лист во весь экран
	if (info?.sheet) {
		el.classList.add("is-sheet");
		el.setAttribute("aria-label", `Рукописный лист «${title}»`);
		return { kind: "window", src: `${SHEET_WINDOW}${Math.round(info.sheet.w)}x${Math.round(info.sheet.h)}` };
	}
	el.setAttribute("aria-label", `Заметка «${title}»`);
	return { kind: "window" };
}

/** размер окна или картинки (в точках карты): заданный уголком или обычный */
export function embedSize(kind: "window" | "picture", src: string | undefined, box: { w?: number; h?: number } | undefined): { w: number; h: number } {
	if (kind === "window") {
		const r = sheetRatio(src);
		if (r !== null) {
			const w = box?.w ?? SHEET_WINDOW_W;
			return { w, h: box?.h ?? Math.max(60, Math.round(w * r) + WIN_HEAD) };
		}
		const base = src === MAP_WINDOW ? MAP_WINDOW_SIZE : WINDOW_SIZE;
		return { w: box?.w ?? base.w, h: box?.h ?? base.h };
	}
	const w = box?.w ?? PICTURE_W;
	const r = (src && ratios.get(src)) || 0.66;
	return { w, h: Math.max(24, Math.round(w * r)) };
}

/** куда ведёт мысль-дверь: первая ссылка на древо или вставка карты целиком — окно с картой (0.10) */
export function doorOfNode(text: string, doorOf: CanvasOptions["doorOf"]): { target: string; info: DoorInfo } | null {
	const emb = soleEmbed(text);
	if (emb) {
		if (emb.image || !doorOf || emb.target.includes("#")) return null;
		const info = doorOf(emb.target);
		return info ? { target: emb.target, info } : null;
	}
	return doorOfText(text, doorOf);
}

/** первая ссылка мысли, которая ведёт в отдельное древо */
export function doorOfText(text: string, doorOf: CanvasOptions["doorOf"]): { target: string; info: DoorInfo } | null {
	if (!doorOf) return null;
	for (const l of wikilinksOf(text)) {
		const info = doorOf(l.target);
		if (info) return { target: l.target, info };
	}
	return null;
}

/** вид линии одной ветки: стиль SVG и узор */
type Stroke = { style: string; pattern?: string };

interface Entry {
	node: MapNode;
	el: HTMLElement;
	ln: LNode;
	/** цвет ветки (линии и кромки карточки) */
	branch: string;
	/** линия к этой карточке: узор и толщина — свои или от ветки выше */
	line: { pattern?: Look["linePattern"]; width?: Look["lineWidth"] };
	/** как ветвится эта карточка — своё или от ветки выше */
	fork: Fork;
	/** ширина карточки без растяжки до ширины блока с пояснениями */
	natW?: number;
	/** область под веткой: её рамка */
	areaEl?: HTMLElement;
	/** карточка приоткрытого древа за дверью: чужой узел, только чтение; fade — насколько она прозрачна в хвосте */
	peek?: { fade: number };
	/** что уже записано в left и top — повторно не пишем (при плавном движении двигается не всё) */
	px?: number;
	py?: number;
	/** что уже отмечено на карточке (кромка, направление, пояснения) */
	mark?: string;
	/** окно заметки или картинка: размер не по тексту */
	kind?: "window" | "picture";
	/** адрес картинки — пропорции берутся по нему */
	src?: string;
	/** мысль-источник (0.12): что за её ссылкой; null — обычная мысль, undefined — ещё не смотрели */
	source?: SourceInfo | null;
	/** под этой карточкой — ветки других мест той же мысли (1.4) */
	away?: AwayGroup[];
	/** эта карточка — копия ветки другого места (1.4): только смотреть, касание — туда.
	 *  host — карточка открытой карты, под которой висит; first — первая в своей группе (у неё ярлычок «откуда») */
	from?: { group: AwayGroup; host: number; first: boolean };
}

/** источник мысли (0.12): что за ссылкой, если весь текст — ссылка на книгу, место в книге или сайт */
export function sourceOfNode(node: MapNode, sourceOf: CanvasOptions["sourceOf"]): SourceInfo | null {
	if (node.isRoot || node.isNote) return null;
	const link = soleSource(node.text);
	if (!link) return null;
	return sourceOf?.(link) ?? fallbackInfo(link);
}

/** сколько первых веток вложенного древа показывает приоткрытая дверь и как гаснет хвост */
export const PEEK_MAX = 6;
const PEEK_FADES = [1, 1, 1, 0.5, 0.26, 0.14, 0.14];

/** где стоял каждый блок в одной раскладке — чтобы плавно перейти из одной в другую */
interface LPos {
	cx: number;
	cy: number;
	bx: number;
	by: number;
	bw: number;
	bh: number;
	w: number;
	box: { x: number; y: number; w: number; h: number } | null;
}
interface Snap {
	ox: number;
	oy: number;
	w: number;
	h: number;
	at: Map<LNode, LPos>;
}

type Inherited = { branch: string; line: Entry["line"]; fork: Fork };

/** приоткрытое древо за дверью: первые ветки вложенного древа рядом с дверью */
interface Peek {
	doorId: number;
	doc: MapDoc;
	/** свои стили вложенного древа */
	styles: StyleDef[];
	ids: number[];
	lns: LNode[];
	/** раскладка без приоткрытого и с ним */
	snap0: Snap | null;
	snap1: Snap | null;
}

/** цвет палитры как переменная CSS */
export function toneVar(t: Tone): string {
	return `var(--mappa-t-${t})`;
}

export const SIZE_SCALE: Record<string, number> = { small: 0.85, big: 1.25, title: 1.6 };

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export function branchColor(node: MapNode): string {
	const b = node.branch;
	if (!b) return "var(--mappa-ink)";
	return `var(--mappa-c${(b.index % BRANCH_COLORS) + 1})`;
}

export class MapCanvas {
	readonly stage: HTMLElement;
	private readonly svg: SVGSVGElement;
	/** слой областей — под линиями и карточками */
	private readonly areas: HTMLElement;
	/** стили карты (встроенные и свои) — считаются при пересборке */
	private styles: StyleDef[] = effectiveStyles([]);
	private entries = new Map<number, Entry>();
	private rootLn: LNode | null = null;
	doc: MapDoc | null = null;
	width = 0;
	height = 0;
	/** где центр карты на холсте — чтобы вид не прыгал, когда карта растёт влево или вверх */
	originX = 0;
	originY = 0;
	unit = 16;
	/** выбранная карточка подсвечивается (правка) */
	selectedId: number | null = null;
	/** «Фокус»: эта карточка, её ветка и путь к центру яркие, остальное приглушено */
	focusId: number | null = null;
	/** пересборка не удалась: холст был скрыт (вкладка в фоне) и мерить было нечего; сделать, когда он появится */
	private stale = false;
	/** документ, по которому построены нынешние карточки */
	private builtDoc: MapDoc | null = null;
	private watcher: ResizeObserver | null = null;
	/** приоткрытое древо за выбранной дверью; насколько остальные раздвинуты (0…1); чёткое ли оно; видимость призрака */
	/** пути линий прошлой отрисовки по порядку: при плавном движении они остаются, меняется только форма */
	private linkEls: SVGPathElement[] = [];
	private linkKey = new WeakMap<SVGPathElement, string>();
	private linkNext: SVGPathElement[] = [];
	private linkSame = true;
	private svgBox = "";
	private peek: Peek | null = null;
	private peekAmount = 0;
	private peekSolid = false;

	constructor(
		parent: HTMLElement,
		private readonly opts: CanvasOptions,
	) {
		const d = parent.ownerDocument;
		this.stage = d.createElement("div");
		this.stage.className = "mappa-stage";
		this.areas = d.createElement("div");
		this.areas.className = "mappa-areas";
		this.stage.appendChild(this.areas);
		this.svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
		this.svg.classList.add("mappa-links");
		this.svg.setAttribute("aria-hidden", "true");
		this.stage.appendChild(this.svg);
		parent.appendChild(this.stage);
		// скрытый холст не измерить; когда он покажется, размер родителя меняется — тогда и догоняем
		const Observer = d.defaultView?.ResizeObserver;
		if (Observer) {
			this.watcher = new Observer(() => this.onSized());
			this.watcher.observe(parent);
		}
	}

	destroy() {
		this.watcher?.disconnect();
		this.watcher = null;
		if (this.relayoutTimer !== null) window.clearTimeout(this.relayoutTimer);
		this.relayoutTimer = null;
	}

	/** холст на экране: у скрытого (вкладка в фоне, display:none) нет ни одного прямоугольника */
	isShown(): boolean {
		return this.stage.isConnected && this.stage.getClientRects().length > 0;
	}

	/** пересборка, отложенная из-за скрытого холста, ещё не сделана */
	needsCatchUp(): boolean {
		return this.stale;
	}

	/** сделать отложенную пересборку, если холст уже на экране; true — сделана */
	catchUp(): boolean {
		if (!this.stale || !this.isShown()) return false;
		return this.rebuild();
	}

	private onSized() {
		if (!this.stale || !this.isShown()) return;
		if (this.opts.onShown) this.opts.onShown();
		else this.rebuild();
	}

	setDoc(doc: MapDoc): boolean {
		this.doc = doc;
		return this.rebuild();
	}

	/** пересобрать карточки (поменялась структура) и разложить; false — холст ещё не на экране.
	 *  Пересборка целиком или никак: старые карточки и линии остаются, пока новые не расставлены.
	 *  Скрытый холст не измерить — тогда всё остаётся как было, а пересборка ждёт, когда он появится. */
	rebuild(): boolean {
		const doc = this.doc;
		if (!doc) {
			this.dropAll();
			return false;
		}
		const was = { entries: this.entries, root: this.rootLn, styles: this.styles, peek: this.peek };
		const keepOld = was.entries.size > 0 && this.builtDoc === doc;
		// приоткрытое древо живёт и после пересборки: оно строится заново вместе с карточками
		const peekReq = this.peek ? { doorId: this.peek.doorId, doc: this.peek.doc } : null;
		this.entries = new Map();
		this.rootLn = null;
		this.peek = null;
		let done = false;
		let failure: unknown = null;
		try {
			done = this.build(doc, peekReq);
		} catch (err) {
			failure = err;
		}
		if (done) {
			for (const e of was.entries.values()) {
				e.el.remove();
				e.areaEl?.remove();
			}
			this.builtDoc = doc;
			this.stale = false;
			return true;
		}
		this.stale = true;
		if (keepOld) {
			// откатываемся: те же карточки на тех же местах, линии не трогали
			for (const e of this.entries.values()) {
				e.el.remove();
				e.areaEl?.remove();
			}
			this.entries = was.entries;
			this.rootLn = was.root;
			this.styles = was.styles;
			this.peek = was.peek;
		} else {
			// откатываться не к чему (первая сборка или другой документ): старое убираем, чтобы чужие линии не торчали
			for (const e of was.entries.values()) {
				e.el.remove();
				e.areaEl?.remove();
			}
			this.svg.replaceChildren();
			this.linkEls = [];
			this.builtDoc = doc;
		}
		if (failure) throw failure;
		return false;
	}

	private dropAll() {
		for (const e of this.entries.values()) {
			e.el.remove();
			e.areaEl?.remove();
		}
		this.entries.clear();
		this.rootLn = null;
		this.peek = null;
		this.builtDoc = null;
		this.stale = false;
	}

	/** карточка одной мысли: элемент, запись раскладки; next — что наследуют её ветки */
	private makeEntry(
		node: MapNode,
		inherited: Inherited,
		over?: Partial<LNode>,
		peek?: { fade: number },
		more?: { away?: AwayGroup[] | null; from?: Entry["from"] },
	): { entry: Entry; next: Inherited } {
		const el = this.stage.ownerDocument.createElement("div");
		this.stage.appendChild(el);
		const look = more?.from ? resolveLook(node.deco, more.from.group.styles) : this.lookOf(node, !!peek);
		// цвет и узор линии — у ветки и всего, что на ней, пока глубже не задали свои.
		// Цвет карточки первого уровня красит и её ветку: красная карточка на охристой ветке пестрит
		const own = look.lineColor && look.lineColor !== "branch" ? toneVar(look.lineColor) : "";
		const firstTone = node.depth === 1 && look.color && !node.isNote ? toneVar(look.color) : "";
		const branch = own || firstTone || inherited.branch || branchColor(node);
		// к веткам другого места — пунктир: они не отсюда
		const line = more?.from ? { pattern: "dash" as const, width: inherited.line.width } : { pattern: look.linePattern ?? inherited.line.pattern, width: look.lineWidth ?? inherited.line.width };
		const fork = look.fork ?? inherited.fork;
		const ln: LNode = {
			id: node.id,
			depth: node.depth,
			w: 0,
			h: 0,
			children: [],
			pos: node.isNote ? null : node.pos,
			flag: node.parent?.isRoot ? node.side : null,
			own: node.isNote ? null : node.dir,
			kids: node.isNote ? null : node.deco.kids ?? null,
			axisOpt: node.isNote ? null : node.deco.axis ?? null,
			laneOwn: node.isNote ? null : node.deco.lane ?? null,
			free: !!node.free && !!node.parent?.isRoot,
			cx: 0,
			cy: 0,
			x: 0,
			y: 0,
			side: 0,
			area: node.deco.area && !node.isNote ? { label: !!node.deco.area.label } : null,
			...over,
		};
		const entry: Entry = { node, el, ln, branch: node.isRoot ? "var(--mappa-ink)" : branch, line, fork, peek };
		if (more?.away?.length) entry.away = more.away;
		if (more?.from) entry.from = more.from;
		this.entries.set(node.id, entry);
		if (this.multiIds.has(node.id)) el.classList.add("is-multi");
		this.fill(el, node);
		// у центра цвет ветки свой у каждой ветки первого уровня, если центр не задал общий
		return { entry, next: { branch: node.isRoot ? own : branch, line, fork } };
	}

	/** построить карточки по документу и разложить */
	private build(doc: MapDoc, peekReq: { doorId: number; doc: MapDoc } | null): boolean {
		this.styles = effectiveStyles(doc.styles);
		this.opts.beforeBuild?.();
		const make = (node: MapNode, inherited: Inherited): LNode => {
			const away = node.isNote ? null : this.opts.awayOf?.(node) ?? null;
			const { entry, next } = this.makeEntry(node, inherited, undefined, undefined, { away });
			const ln = entry.ln;
			// пояснения висят под карточкой; свёрнутые — значком «i»
			const notes = node.children.filter((c) => c.isNote && c.deco.note !== "folded");
			if (notes.length) ln.notes = notes.map((c) => make(c, next));
			if (!node.collapsed) {
				ln.children = node.children.filter((c) => !c.isNote).map((c) => make(c, next));
				// ветки других мест этой мысли — после своих (1.4)
				for (const g of entry.away ?? []) g.nodes.forEach((r, i) => ln.children.push(makeAway(r, next, g, node.id, i === 0, ln.depth + 1)));
			}
			return ln;
		};
		// копия ветки другого места: своя раскладка ниже, место на том холсте ничего не значит
		const makeAway = (node: MapNode, inherited: Inherited, group: AwayGroup, host: number, first: boolean, depth: number): LNode => {
			const over: Partial<LNode> = { depth, free: false, flag: null, ...(first ? { pos: null } : {}) };
			const { entry, next } = this.makeEntry(node, inherited, over, undefined, { from: { group, host, first } });
			const ln = entry.ln;
			const notes = node.children.filter((c) => c.isNote && c.deco.note !== "folded");
			if (notes.length) ln.notes = notes.map((c) => makeAway(c, next, group, host, false, depth + 1));
			if (!node.collapsed) ln.children = node.children.filter((c) => !c.isNote).map((c) => makeAway(c, next, group, host, false, depth + 1));
			return ln;
		};
		this.rootLn = make(doc.root, { branch: "", line: {}, fork: "curve" });
		if (peekReq) this.buildPeek(peekReq.doorId, peekReq.doc);
		if (!this.peek) this.peekAmount = 0;
		const ok = this.relayout();
		this.opts.onBuilt?.();
		return ok;
	}

	// ── приоткрытая дверь: первые ветки вложенного древа рядом с дверью ──

	/** карточки первых веток вложенного древа — детьми двери (только в раскладке; в документ они не входят) */
	private buildPeek(doorId: number, doc: MapDoc): boolean {
		const door = this.entries.get(doorId);
		if (!door || door.node.isRoot || door.node.isNote || door.peek) return false;
		// у двери с собственными ветками в этом древе приоткрывать нечего: место занято
		if (door.node.children.some((c) => !c.isNote)) return false;
		const first = doc.root.children.filter((c) => !c.isNote && !c.free);
		if (!first.length) return false;
		const shown = first.slice(0, PEEK_MAX);
		const rest = first.length - shown.length;
		const peek: Peek = { doorId, doc, styles: effectiveStyles(doc.styles), ids: [], lns: [], snap0: null, snap1: null };
		this.peek = peek;
		const nodes: MapNode[] = [...shown];
		// у каждой ветки значок «+N»: за ней есть ещё
		for (const n of shown) n.collapsed = true;
		let more: MapNode | null = null;
		if (rest > 0) {
			more = new MapNode(`ещё ${rest}`);
			more.parent = doc.root;
			nodes.push(more);
		}
		nodes.forEach((node, i) => {
			const fade = PEEK_FADES[Math.min(i, PEEK_FADES.length - 1)];
			const over: Partial<LNode> = { pos: null, flag: null, own: null, kids: null, axisOpt: null, laneOwn: null, free: false, area: null, depth: door.ln.depth + 1 };
			const { entry } = this.makeEntry(node, { branch: "", line: {}, fork: "curve" }, over, { fade });
			const el = entry.el;
			el.classList.add("is-peek");
			if (node === more) {
				el.classList.add("is-more");
				entry.branch = "var(--mappa-muted)";
				el.style.setProperty("--mappa-branch", entry.branch);
			}
			el.style.setProperty("--mappa-fade", String(fade));
			el.setAttribute("aria-hidden", "true");
			// это не дверь этого древа: значок колоды остаётся, но касание ни к чему не ведёт
			delete el.dataset.door;
			peek.ids.push(node.id);
			peek.lns.push(entry.ln);
		});
		return true;
	}

	private removePeek() {
		const p = this.peek;
		if (!p) return;
		for (const id of p.ids) {
			const e = this.entries.get(id);
			e?.el.remove();
			this.entries.delete(id);
		}
		const door = this.entries.get(p.doorId);
		if (door) door.ln.children = door.ln.children.filter((c) => !p.lns.includes(c));
		this.peek = null;
		this.peekAmount = 0;
	}

	/** показать первые ветки вложенного древа рядом с дверью (null — убрать). false — приоткрывать нечего */
	setPeek(doorId: number | null, doc?: MapDoc | null): boolean {
		const had = this.peek;
		// та же дверь, другое содержимое (заметка поменялась): раздвинутость остаётся
		const keep = had && had.doorId === doorId ? this.peekAmount : 0;
		if (had) this.removePeek();
		let ok = false;
		if (doorId !== null && doc) ok = this.buildPeek(doorId, doc);
		this.peekAmount = ok ? keep : 0;
		if (!ok && !had) return false;
		// остальные карточки не изменились — мерить достаточно новые
		const fresh = ok && this.peek ? this.peek.ids.map((id) => this.entries.get(id)).filter((e): e is Entry => !!e) : undefined;
		this.relayout(ok, fresh);
		return ok;
	}

	hasPeek(doorId?: number): boolean {
		return !!this.peek && (doorId === undefined || this.peek.doorId === doorId);
	}

	/** как приоткрыто: amount — насколько остальные карточки раздвинуты (0 — на местах, 1 — освободили место),
	 *  solid — настоящие карточки или бледные контуры, level — видимость (0…1) */
	setPeekState(s: { amount?: number; solid?: boolean; level?: number }) {
		if (s.solid !== undefined && s.solid !== this.peekSolid) {
			this.peekSolid = s.solid;
			this.stage.classList.toggle("is-peek-solid", s.solid);
		}
		if (s.level !== undefined) this.stage.style.setProperty("--mappa-peek", String(Math.max(0, Math.min(1, s.level))));
		if (s.amount !== undefined) {
			const a = Math.max(0, Math.min(1, s.amount));
			if (a !== this.peekAmount) {
				this.peekAmount = a;
				if (this.peek?.snap0 && this.peek.snap1) this.commit(this.mixPeek(), true);
			}
		}
	}

	get peekAmountNow(): number {
		return this.peekAmount;
	}

	/** рамка приоткрытого в полной раскладке — от левого верхнего угла двери; size — размер самой двери */
	peekBox(): { box: Rect; door: { w: number; h: number } } | null {
		const p = this.peek;
		const door = p ? this.entries.get(p.doorId)?.ln : undefined;
		const df = p?.snap1 && door ? p.snap1.at.get(door) : undefined;
		if (!p || !door || !df) return null;
		const left = df.cx - df.w / 2;
		const top = df.cy - door.h / 2;
		let x0 = Infinity;
		let y0 = Infinity;
		let x1 = -Infinity;
		let y1 = -Infinity;
		for (const n of p.lns) {
			const f = p.snap1!.at.get(n);
			if (!f) continue;
			x0 = Math.min(x0, f.cx - f.w / 2);
			x1 = Math.max(x1, f.cx + f.w / 2);
			y0 = Math.min(y0, f.cy - n.h / 2);
			y1 = Math.max(y1, f.cy + n.h / 2);
		}
		if (!isFinite(x0)) return null;
		return { box: { x: x0 - left, y: y0 - top, w: x1 - x0, h: y1 - y0 }, door: { w: df.w, h: door.h } };
	}

	/** точка холста среди приоткрытых карточек (с запасом для пальца) */
	peekAt(x: number, y: number, slop = 8): boolean {
		const p = this.peek;
		if (!p) return false;
		for (const n of p.lns) if (x >= n.x - slop && x <= n.x + n.w + slop && y >= n.y - slop && y <= n.y + n.h + slop) return true;
		return false;
	}

	/** как выглядит мысль: стиль и своё оформление. Источник без своего стиля — в стиле «Источник» (0.12) */
	lookOf(node: MapNode, peek = !!this.entries.get(node.id)?.peek): Look {
		const e = this.entries.get(node.id);
		if (e?.from) return resolveLook(node.deco, e.from.group.styles);
		const source = e && e.node === node && e.source !== undefined ? e.source : sourceOfNode(node, this.opts.sourceOf);
		const deco = source && !node.deco.style ? { ...node.deco, style: SOURCE_STYLE } : node.deco;
		// у приоткрытого древа свои стили — те, что в его заметке
		return resolveLook(deco, peek && this.peek ? this.peek.styles : this.styles);
	}

	private fill(el: HTMLElement, node: MapNode) {
		const entry = this.entries.get(node.id);
		// копия ветки другого места — по глубине здесь, а не там
		const depth = entry?.from ? entry.ln.depth : node.depth;
		el.className = "mappa-node " + (depth === 0 ? "is-root" : depth === 1 ? "is-l1" : "is-deep");
		el.dataset.id = String(node.id);
		el.dataset.depth = String(depth);
		const awayN = awayCount(entry?.away);
		if (entry?.from) {
			el.classList.add("is-away");
			if (entry.from.first) el.classList.add("is-away-first");
		}
		// источник (0.12): что за ссылкой мысли — до вида, вид от него зависит
		const source = sourceOfNode(node, this.opts.sourceOf);
		if (entry) entry.source = source;
		el.style.setProperty("--mappa-branch", entry?.branch || branchColor(node));
		el.style.removeProperty("--mappa-src-mark");
		const look = this.lookOf(node);
		this.applyLook(el, look, node);
		if (depth === 0 && this.doc?.virtual) el.classList.add("is-virtual");
		if (node.task !== null) el.classList.add("is-task");
		if (node.task !== null && node.task !== " ") el.classList.add("is-done");
		if (node.children.length || awayN) el.classList.add("has-children");
		if (node.collapsed && (node.children.length || awayN)) el.classList.add("is-collapsed");
		if (awayN) el.classList.add("has-away");
		if (node.pos) el.classList.add("is-placed");
		if (node.id === this.selectedId) el.classList.add("is-selected");
		while (el.firstChild) el.removeChild(el.firstChild);
		const d = el.ownerDocument;
		if (node.task !== null) {
			const c = d.createElement("span");
			c.className = "mappa-check";
			c.dataset.task = node.task;
			el.appendChild(c);
		}
		// у источника свой знак — обложка, закладка или шар; значок стиля ему не нужен
		if (look.icon && !source) {
			const g = glyph(d, look.icon, 16);
			if (g) {
				const ic = d.createElement("span");
				ic.className = "mappa-icon";
				ic.dataset.icon = look.icon;
				ic.appendChild(g);
				el.appendChild(ic);
			}
		}
		const emb = depth > 0 && !node.isNote ? soleEmbed(node.text) : null;
		if (entry) {
			entry.kind = undefined;
			entry.src = undefined;
		}
		if (emb) this.fillEmbed(el, emb, entry);
		const t = d.createElement("span");
		t.className = "mappa-text";
		let text = depth === 0 && this.doc?.virtual ? this.doc.title : node.text;
		// двойник: двойная рамка и текст подлинника, каким он стал (0.6.4)
		delete el.dataset.echo;
		const echo = depth > 0 && !node.isNote && !emb ? echoLinkOf(text) : null;
		if (echo) {
			const now = this.opts.echoOf?.(echo.target, echo.id) ?? null;
			el.classList.add("is-echo");
			if (now === null) el.classList.add("is-echo-lost");
			el.dataset.echo = `${echo.target}#^${echo.id}`;
			text = now ?? (echo.alias || "…");
		}
		// нити: ссылки [[…|✦]] не видны, на карточке — звёздочка
		const threads = !emb && !echo ? threadLinksOf(text).length : 0;
		if (threads) text = withoutThreads(text);
		if (emb || source) {
			// строка вставки или ссылка источника — только для правки («Изменить»); видно окно, картинку, источник
			t.classList.add("mappa-embed-src");
			t.textContent = text;
		} else if (echo) renderInline(t, text.replace(/\[\[|\]\]/g, ""), this.opts);
		else if (text.trim()) renderInline(t, text, this.opts);
		else {
			t.classList.add("is-empty");
			t.textContent = " ";
		}
		// у пояснения видны все его строки
		if (node.isNote && node.extra.length) {
			for (const e of node.extra) {
				if (e.blankBefore) t.appendChild(d.createElement("br"));
				t.appendChild(d.createElement("br"));
				const line = d.createElement("span");
				renderInline(line, e.text.replace(/^\\(?=[-*+\d])/, ""), this.opts);
				t.appendChild(line);
			}
		}
		el.appendChild(t);
		if (source) fillSourceEl(el, source);
		else if (!emb) el.removeAttribute("aria-label");
		if (threads) {
			const m = d.createElement("span");
			m.className = "mappa-thread-mark";
			m.textContent = THREAD_MARK;
			const label = threads === 1 ? "Нить к другой мысли" : `Нити к другим мыслям · ${threads}`;
			m.setAttribute("aria-label", label);
			m.title = label;
			el.appendChild(m);
			el.classList.add("has-threads");
		}
		if (echo) {
			const m = d.createElement("span");
			m.className = "mappa-echo-mark";
			m.setAttribute("aria-hidden", "true");
			el.appendChild(m);
		}
		// свёрнутые пояснения — значок «i» у карточки
		const folded = node.children.filter((c) => c.isNote && c.deco.note === "folded").length;
		if (folded) {
			const b = d.createElement("span");
			b.className = "mappa-note-badge";
			b.textContent = "i";
			const label = folded === 1 ? "Показать пояснение" : `Показать пояснения · ${folded}`;
			b.setAttribute("aria-label", label);
			b.title = label;
			el.appendChild(b);
		}
		// где ещё стоит эта мысль (1.4): значок с числом мест — касание открывает лист «Где ещё»
		const places = !entry?.from && depth > 0 && !node.isNote ? this.opts.placesOf?.(node) ?? 0 : 0;
		if (places > 1) {
			const b = d.createElement("span");
			b.className = "mappa-places";
			b.appendChild(placesIcon(d));
			b.appendChild(d.createTextNode(String(places)));
			const label = `Эта мысль стоит в ${places} местах — где ещё`;
			b.setAttribute("aria-label", label);
			b.title = label;
			el.appendChild(b);
			el.classList.add("has-places");
		}
		// ярлычок в первой ветке другого места: откуда они. Карточка не уже ярлычка (до 16em) — откуда, видно целиком
		el.style.removeProperty("min-width");
		if (entry?.from?.first) {
			const tag = d.createElement("span");
			tag.className = "mappa-away-tag";
			tag.textContent = entry.from.group.tag;
			tag.title = `Ветка из другого места: ${entry.from.group.tag}`;
			el.appendChild(tag);
			el.style.minWidth = `${Math.min(16, entry.from.group.tag.length * 0.46 + 1.4).toFixed(1)}em`;
		}
		delete el.dataset.door;
		const door = depth > 0 && !node.isNote ? doorOfNode(node.text, this.opts.doorOf) : null;
		if (door) {
			el.classList.add("is-door");
			el.dataset.door = door.target;
			const b = d.createElement("span");
			b.className = "mappa-door";
			b.appendChild(doorIcon(d));
			b.appendChild(d.createTextNode(String(door.info.count)));
			const label = `Войти в древо «${door.info.title}» · ${door.info.count}`;
			b.setAttribute("aria-label", label);
			b.title = label;
			el.appendChild(b);
		}
		const branches = node.children.filter((c) => !c.isNote);
		// у копий чужих веток свёртки нет: сворачивается всё вместе — у карточки, под которой они висят
		if (depth > 0 && !entry?.from && (branches.length || awayN) && (this.opts.interactive || node.collapsed)) {
			const f = d.createElement("span");
			f.className = "mappa-fold";
			f.textContent = node.collapsed ? `+${node.countDescendants() + awayN}` : "−";
			f.setAttribute("aria-label", node.collapsed ? "Развернуть ветку" : "Свернуть ветку");
			el.appendChild(f);
		}
		// пояснение сворачивается в «i» у своей карточки
		if (node.isNote && this.opts.interactive) {
			const f = d.createElement("span");
			f.className = "mappa-fold mappa-note-fold";
			f.textContent = "i";
			f.setAttribute("aria-label", "Свернуть пояснение в «i»");
			el.appendChild(f);
		}
	}

	/** окно заметки или картинка вместо текста мысли */
	private fillEmbed(el: HTMLElement, emb: NonNullable<ReturnType<typeof soleEmbed>>, entry: Entry | undefined) {
		const folded = entry?.node.deco.win === "folded";
		const got = fillEmbedEl(el, emb, this.opts, () => this.queueRelayout(), folded);
		if (entry) {
			entry.kind = got.kind;
			entry.src = got.src;
		}
		// окно по высоте текста (0.7.2): заметка дочиталась или её правят прямо в окне — карточка другой высоты, разложить заново
		const body = got.kind === "window" ? el.querySelector<HTMLElement>(":scope > .mappa-win-body") : null;
		const Observer = el.ownerDocument.defaultView?.MutationObserver;
		if (body && entry && Observer && !folded) {
			new Observer(() => {
				if (!el.isConnected || entry.node.deco.box?.h) return;
				if (Math.abs(el.offsetHeight - entry.ln.h) > 1) this.queueRelayout();
			}).observe(body, { childList: true, subtree: true, characterData: true });
		}
	}

	private relayoutTimer: number | null = null;

	/** разложить заново чуть позже (картинка догрузилась) */
	private queueRelayout() {
		if (this.relayoutTimer !== null) return;
		this.relayoutTimer = window.setTimeout(() => {
			this.relayoutTimer = null;
			if (this.isShown()) {
				this.relayout();
				this.opts.onResized?.();
			}
		}, 30);
	}

	/** размер, заданный карточке: окно, картинка или уголок; null — по тексту */
	fixedSize(e: Entry): { w: number | null; h: number | null } {
		const box = e.node.deco.box;
		// окно заметки: высота по тексту (до предела в стилях), пока уголком не задали свою; свёрнутое — одна шапка (0.7.2)
		if (e.kind === "window") {
			const s = embedSize("window", e.src, box);
			// окно с картой — своей высоты: у живой карты нет «высоты по тексту»
			const auto = !fixedWindow(e.src) && !box?.h;
			return { w: s.w, h: e.node.deco.win === "folded" || auto ? null : s.h };
		}
		if (e.kind) return embedSize(e.kind, e.src, box);
		return { w: e.node.isRoot ? null : (box?.w ?? null), h: null };
	}

	/** поставить заданный размер на карточку (после сброса перед измерением) */
	private applyFixed(e: Entry) {
		const f = this.fixedSize(e);
		e.el.style.width = f.w !== null ? `${f.w}px` : "";
		e.el.style.maxWidth = f.w !== null ? "none" : "";
		e.el.style.height = f.h !== null ? `${f.h}px` : "";
		e.el.classList.toggle("is-auto", e.kind === "window" && f.h === null);
	}

	/** перемерить одну карточку (в ней печатают) и разложить — остальные не менялись (0.9: на большой карте
	 *  перемерять все сотни карточек на каждую букву — заметная задержка) */
	relayoutNode(id: number): boolean {
		const e = this.entries.get(id);
		return e ? this.relayout(true, [e]) : this.relayout();
	}

	/** размер карточки поменяли уголком: перемерить её и разложить */
	resizeNode(node: MapNode) {
		const e = this.entries.get(node.id);
		if (!e) return;
		this.applyFixed(e);
		this.relayout(true);
	}

	/** заметки в окнах могли поменяться — нарисовать их начало заново */
	refreshWindows() {
		if (!this.opts.fillWindow) return;
		for (const e of this.entries.values()) {
			if (e.kind !== "window") continue;
			const body = e.el.querySelector<HTMLElement>(":scope > .mappa-win-body");
			const emb = soleEmbed(e.node.text);
			// окно, которое правят прямо на карте, не перерисовывать: там курсор (0.7.2)
			if (body?.classList.contains("is-live")) continue;
			if (body && emb && !e.el.classList.contains("is-missing")) this.opts.fillWindow(body, emb.target);
		}
	}

	/** есть ли на карте окна заметок, картинки или источники (их перерисовывают, когда меняются заметки) */
	hasEmbeds(): boolean {
		for (const e of this.entries.values()) if (e.kind || e.source) return true;
		return false;
	}

	/** что за источник у карточки (0.12); null — не источник */
	sourceOf(id: number): SourceInfo | null {
		return this.entries.get(id)?.source ?? null;
	}

	/** что за карточка: окно заметки, картинка или обычная мысль */
	kindOf(id: number): "window" | "picture" | null {
		return this.entries.get(id)?.kind ?? null;
	}

	/** пропорции картинки карточки, если известны (высота / ширина) */
	ratioOf(id: number): number | null {
		const e = this.entries.get(id);
		return e?.src ? (ratios.get(e.src) ?? null) : null;
	}

	/** оформление карточки: цвет, заливка, форма, размер, жирность — классами и переменными CSS */
	private applyLook(el: HTMLElement, look: Look, node: MapNode) {
		if (node.isNote) el.classList.add("is-note");
		if (look.color) {
			el.classList.add("has-tone");
			el.style.setProperty("--mappa-tone", toneVar(look.color));
		} else el.style.removeProperty("--mappa-tone");
		if (look.color && look.solid) el.classList.add("is-solid");
		if (look.shape && look.shape !== "frame") el.dataset.shape = look.shape;
		else delete el.dataset.shape;
		if (look.size && look.size !== "normal") {
			el.dataset.size = look.size;
			el.style.setProperty("--mappa-scale", String(SIZE_SCALE[look.size] ?? 1));
		} else {
			delete el.dataset.size;
			el.style.removeProperty("--mappa-scale");
		}
		if (look.bold) el.classList.add("is-bold");
		if (look.italic) el.classList.add("is-italic");
	}

	/** обновить одну карточку без пересборки всей карты */
	refreshNode(node: MapNode) {
		const e = this.entries.get(node.id);
		if (!e) return;
		this.fill(e.el, node);
		e.ln.pos = node.isNote ? null : node.pos;
		e.ln.flag = node.parent?.isRoot ? node.side : null;
		e.ln.own = node.isNote ? null : node.dir;
		e.ln.kids = node.isNote ? null : node.deco.kids ?? null;
		e.ln.axisOpt = node.isNote ? null : node.deco.axis ?? null;
		e.ln.laneOwn = node.isNote ? null : node.deco.lane ?? null;
		e.ln.free = !!node.free && !!node.parent?.isRoot;
		this.markSide(e);
	}

	/** сторона, откуда к карточке приходит линия: там цветная кромка; пояснения — продолжение блока */
	private markSide(e: Entry): boolean {
		// пояснение отмечает его карточка: у них общий блок
		if (e.node.isNote) {
			const host = e.node.parent ? this.entries.get(e.node.parent.id) : undefined;
			return host ? this.markSide(host) : false;
		}
		// кромка — где приходит линия (у свободного блока линии нет); data-dir — куда растут ветки
		const dir = e.node.isRoot ? null : e.ln.dir ?? null;
		const side = e.ln.free || e.ln.bare || e.node.isRoot ? null : e.ln.inDir ?? dir;
		const key = `${side ?? ""}|${dir ?? ""}|${e.ln.free ? 1 : 0}|${e.ln.bare ? 1 : 0}|${e.ln.notes?.length ?? 0}|${e.ln.depth}`;
		if (e.mark === key) return false;
		e.mark = key;
		const mark = (el: HTMLElement) => {
			if (side) el.dataset.side = side === "column" ? "right" : side;
			else delete el.dataset.side;
			if (dir) el.dataset.dir = dir;
			else delete el.dataset.dir;
		};
		mark(e.el);
		e.el.classList.toggle("is-free", !!e.ln.free);
		e.el.classList.toggle("is-cell", !!e.ln.bare);
		const notes = e.ln.notes ?? [];
		e.el.classList.toggle("has-notes", notes.length > 0);
		notes.forEach((n, i) => {
			const nel = this.entries.get(n.id)?.el;
			if (!nel) return;
			mark(nel);
			nel.classList.toggle("is-last-note", i === notes.length - 1);
			// кромка пояснения продолжает кромку карточки — той же толщины
			nel.classList.toggle("of-l1", e.ln.depth === 1);
			nel.classList.toggle("of-root", e.ln.depth === 0);
		});
		return true;
	}

	setSelected(id: number | null) {
		if (this.selectedId !== null) this.entries.get(this.selectedId)?.el.classList.remove("is-selected");
		this.selectedId = id;
		if (id !== null) this.entries.get(id)?.el.classList.add("is-selected");
	}

	/** пока карточку тянут: сдвиг её ветки от своего места (без замеров, каждый кадр) */
	setDrag(id: number, delta: { x: number; y: number } | null) {
		const e = this.entries.get(id);
		if (!e) return;
		e.ln.drag = delta;
		this.relayout(false);
	}

	/** тянут несколько карточек сразу (выбор рамкой, 1.2): у всех тот же сдвиг, раскладка — один раз */
	setDragMany(ids: number[], delta: { x: number; y: number } | null) {
		for (const id of ids) {
			const e = this.entries.get(id);
			if (e) e.ln.drag = delta;
		}
		this.relayout(false);
	}

	/** карточки, выбранные рамкой: отметка держится и после пересборки */
	private multiIds = new Set<number>();

	/** отметить карточки, выбранные рамкой */
	setMulti(ids: Set<number>) {
		this.multiIds = ids;
		for (const e of this.entries.values()) e.el.classList.toggle("is-multi", ids.has(e.node.id));
	}

	/** заново разложить; measure — заново измерить карточки (only — только эти, остальные не менялись).
	 *  false — холст скрыт и мерить нечего */
	relayout(measure = true, only?: Entry[]): boolean {
		if (!this.rootLn) return false;
		if (measure) {
			const fs = parseFloat(getComputedStyle(this.stage).fontSize);
			this.unit = isFinite(fs) && fs > 0 ? fs : 16;
			let visible = false;
			const list = only ?? [...this.entries.values()];
			// мерить без растяжки до ширины блока
			for (const e of list) this.applyFixed(e);
			for (const e of list) {
				e.ln.w = e.el.offsetWidth;
				e.ln.h = e.el.offsetHeight;
				e.natW = e.ln.w;
				if (e.ln.w > 0) visible = true;
				// окно не вместило заметку — снизу тает (0.7.2: по высоте текста обычно вмещает)
				if (e.kind === "window") {
					const b = e.el.querySelector<HTMLElement>(":scope > .mappa-win-body");
					if (b && !b.classList.contains("is-live")) b.classList.toggle("is-whole", b.scrollHeight <= b.clientHeight + 2);
				}
			}
			if (!visible) {
				// холст скрыт: на экране остаётся как было, а когда он появится — пересобрать
				this.stale = true;
				return false;
			}
		}
		const door = this.peek ? this.entries.get(this.peek.doorId) : undefined;
		let res: LayoutResult;
		if (this.peek && door) {
			// две раскладки: без приоткрытого и с ним; остальные карточки переходят из одной в другую
			door.ln.children = [];
			this.peek.snap0 = this.snapshot(this.layoutPass(measure));
			door.ln.children = this.peek.lns;
			this.peek.snap1 = this.snapshot(this.layoutPass(measure));
			res = this.mixPeek();
		} else res = this.layoutPass(measure);
		this.commit(res);
		return true;
	}

	/** одна раскладка; карточка или пояснение растянуты до ширины блока: текст мог лечь в меньше строк — перемерить */
	private layoutPass(measure: boolean): LayoutResult {
		const opts = { unit: this.unit, padding: Math.round(this.unit * 1.25) };
		let res = layoutMap(this.rootLn!, opts);
		// кромка — с той стороны, откуда приходит линия, а она меняет рамку карточки, с ней ширину и высоту:
		// подпись, что при замере еле не влезала, после кромки сверху ложится в одну строку. Карточки с новой
		// кромкой перемеряем, иначе раскладка помнит лишнюю строку и линия не доходит до карточки
		if (measure) {
			for (let pass = 0; pass < 2; pass++) {
				const moved = new Set<Entry>();
				for (const e of this.entries.values()) {
					if (e.node.isNote || !this.markSide(e)) continue;
					moved.add(e);
					for (const n of e.ln.notes ?? []) {
						const ne = this.entries.get(n.id);
						if (ne) moved.add(ne);
					}
				}
				let diff = false;
				for (const e of moved) {
					this.applyFixed(e);
					const w = e.el.offsetWidth;
					const h = e.el.offsetHeight;
					if (Math.abs(w - e.ln.w) > 0.5 || Math.abs(h - e.ln.h) > 0.5) {
						e.ln.w = w;
						e.ln.h = h;
						e.natW = w;
						diff = true;
					}
				}
				if (!diff) break;
				res = layoutMap(this.rootLn!, opts);
			}
		}
		let again = false;
		for (const e of this.entries.values()) {
			if (this.stretch(e) && measure) {
				const h = e.el.offsetHeight;
				if (Math.abs(h - e.ln.h) > 0.5) {
					e.ln.h = h;
					again = true;
				}
			}
		}
		if (again) {
			res = layoutMap(this.rootLn!, opts);
			for (const e of this.entries.values()) this.stretch(e);
		}
		return res;
	}

	/** поставить карточки и линии по полям раскладки; quick — только сдвиг (плавное движение): фокус и отметки не трогаем */
	private commit(res: { width: number; height: number; originX: number; originY: number }, quick = false) {
		this.width = res.width;
		this.height = res.height;
		this.originX = res.originX;
		this.originY = res.originY;
		for (const e of this.entries.values()) {
			// пишем только то, что сдвинулось: на большой карте карточек сотни, а двигаются не все
			if (e.px !== e.ln.x) {
				e.el.style.left = `${e.ln.x}px`;
				e.px = e.ln.x;
			}
			if (e.py !== e.ln.y) {
				e.el.style.top = `${e.ln.y}px`;
				e.py = e.ln.y;
			}
			this.markSide(e);
		}
		const w = `${this.width}px`;
		const h = `${this.height}px`;
		if (this.stage.style.width !== w) this.stage.style.width = w;
		if (this.stage.style.height !== h) this.stage.style.height = h;
		this.drawAreas();
		const rebuilt = this.drawLinks();
		if (rebuilt || !quick) {
			this.applyFocus();
			this.applyReveal();
		}
		this.opts.onLaidOut?.();
	}

	/** где каждый блок в этой раскладке (координаты на холсте и размер холста) */
	private snapshot(res: LayoutResult): Snap {
		const at = new Map<LNode, LPos>();
		const walk = (n: LNode) => {
			at.set(n, { cx: n.cx, cy: n.cy, bx: n.bx ?? n.cx, by: n.by ?? n.cy, bw: n.bw ?? n.w, bh: n.bh ?? n.h, w: n.w, box: n.areaBox ? { ...n.areaBox } : null });
			n.notes?.forEach(walk);
			n.children.forEach(walk);
		};
		walk(this.rootLn!);
		return { ox: res.originX, oy: res.originY, w: res.width, h: res.height, at };
	}

	/** смесь двух раскладок по peekAmount: поля раскладки каждой карточки; приоткрытые карточки висят на двери.
	 *  Считаем от центра карты: у каждой раскладки своё начало координат на холсте */
	private mixPeek(): { width: number; height: number; originX: number; originY: number } {
		const p = this.peek!;
		const s0 = p.snap0!;
		const s1 = p.snap1!;
		const a = this.peekAmount;
		const m = (x0: number, x1: number) => (a <= 0 ? x0 : a >= 1 ? x1 : x0 + (x1 - x0) * a);
		// пока идёт раздвигание, начало координат стоит на месте: карточки, что не двигались от центра, не пишутся заново
		// (сам холст подгоняется при вызове; в покое — точные начала раскладок)
		const mid = a > 0 && a < 1;
		const ox = mid ? Math.max(s0.ox, s1.ox) : a <= 0 ? s0.ox : s1.ox;
		const oy = mid ? Math.max(s0.oy, s1.oy) : a <= 0 ? s0.oy : s1.oy;
		const half = (v: number) => Math.round(v * 2) / 2;
		for (const [n, f1] of s1.at) {
			const f0 = s0.at.get(n);
			if (!f0) continue;
			n.cx = ox + m(f0.cx - s0.ox, f1.cx - s1.ox);
			n.cy = oy + m(f0.cy - s0.oy, f1.cy - s1.oy);
			n.bx = ox + m(f0.bx - s0.ox, f1.bx - s1.ox);
			n.by = oy + m(f0.by - s0.oy, f1.by - s1.oy);
			n.bw = m(f0.bw, f1.bw);
			n.bh = m(f0.bh, f1.bh);
			n.w = f1.w;
			n.x = half(n.cx - n.w / 2);
			n.y = half(n.cy - n.h / 2);
			if (f0.box && f1.box) {
				n.areaBox = {
					x: ox + m(f0.box.x - s0.ox, f1.box.x - s1.ox),
					y: oy + m(f0.box.y - s0.oy, f1.box.y - s1.oy),
					w: m(f0.box.w, f1.box.w),
					h: m(f0.box.h, f1.box.h),
				};
			} else n.areaBox = a < 0.5 ? f0.box : f1.box;
		}
		// приоткрытые: на том же расстоянии от двери, что и в полной раскладке
		const doorLn = this.entries.get(p.doorId)!.ln;
		const d1 = s1.at.get(doorLn)!;
		for (const n of p.lns) {
			const f1 = s1.at.get(n);
			if (!f1) continue;
			n.cx = doorLn.cx + (f1.cx - d1.cx);
			n.cy = doorLn.cy + (f1.cy - d1.cy);
			n.bx = doorLn.bx! + (f1.bx - d1.bx);
			n.by = doorLn.by! + (f1.by - d1.by);
			n.bw = f1.bw;
			n.bh = f1.bh;
			n.w = f1.w;
			n.x = half(n.cx - n.w / 2);
			n.y = half(n.cy - n.h / 2);
			n.areaBox = null;
		}
		const width = mid ? Math.max(s0.w + (ox - s0.ox), s1.w + (ox - s1.ox)) : a <= 0 ? s0.w : s1.w;
		const height = mid ? Math.max(s0.h + (oy - s0.oy), s1.h + (oy - s1.oy)) : a <= 0 ? s0.h : s1.h;
		return { width: Math.ceil(width), height: Math.ceil(height), originX: ox, originY: oy };
	}

	/** ширина карточки — ширина её блока с пояснениями; true — растянута */
	private stretch(e: Entry): boolean {
		const wide = e.natW !== undefined && e.ln.w > e.natW + 0.5;
		const fixed = this.fixedSize(e).w;
		const want = wide ? `${e.ln.w}px` : fixed !== null ? `${fixed}px` : "";
		if (e.el.style.width !== want) {
			e.el.style.width = want;
			e.el.style.maxWidth = wide || fixed !== null ? "none" : "";
		}
		return wide;
	}

	/** области под ветками: глубже — поверх */
	private drawAreas() {
		const d = this.areas.ownerDocument;
		for (const e of this.entries.values()) {
			if (!e.ln.areaBox && e.areaEl) {
				e.areaEl.remove();
				e.areaEl = undefined;
			}
		}
		const list = [...this.entries.values()].filter((e) => e.ln.areaBox).sort((a, b) => a.node.depth - b.node.depth);
		for (const e of list) {
			const box = e.ln.areaBox!;
			const area = e.node.deco.area ?? {};
			let a = e.areaEl;
			if (!a) {
				a = d.createElement("div");
				a.className = "mappa-area";
				e.areaEl = a;
			}
			this.areas.appendChild(a);
			a.dataset.id = String(e.node.id);
			a.style.setProperty("--mappa-tone", area.color ? toneVar(area.color) : e.branch);
			a.style.left = `${box.x}px`;
			a.style.top = `${box.y}px`;
			a.style.width = `${box.w}px`;
			a.style.height = `${box.h}px`;
			let label = a.querySelector(".mappa-area-label") as HTMLElement | null;
			if (area.label) {
				if (!label) {
					label = d.createElement("span");
					label.className = "mappa-area-label";
					a.appendChild(label);
				}
				label.textContent = area.label;
			} else label?.remove();
		}
	}

	/** линии по полям раскладки; true — набор путей поменялся (а не только их форма) */
	private drawLinks(): boolean {
		const prev = this.linkEls;
		this.linkNext = [];
		this.linkSame = true;
		const box = `${this.width}x${this.height}`;
		if (box !== this.svgBox) {
			this.svgBox = box;
			this.svg.setAttribute("width", String(this.width));
			this.svg.setAttribute("height", String(this.height));
			this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
		}
		for (const e of this.entries.values()) {
			const kids = e.ln.children.filter((c) => !c.free);
			if (!kids.length) continue;
			const groups = new Map<Dir, LNode[]>();
			const line: LNode[] = [];
			const heads: LNode[] = [];
			for (const c of kids) {
				if (c.pos) {
					this.drawManual(e, c);
					continue;
				}
				// строки ячейки таблицы — без линий: их держит сетка
				if (c.bare) continue;
				if (c.cell) {
					heads.push(c);
					continue;
				}
				if (c.lane !== undefined) {
					line.push(c);
					continue;
				}
				const g = groups.get(c.dir!) ?? [];
				g.push(c);
				groups.set(c.dir!, g);
			}
			if (line.length) {
				if (e.ln.fish) this.drawFishbone(e, line);
				else this.drawTimeline(e, line);
			}
			if (heads.length) this.drawTable(e);
			for (const [dir, list] of groups) {
				if (dir === "column") this.drawColumn(e, list);
				else this.drawFork(e, dir, list);
			}
		}
		const next = this.linkNext;
		const same = this.linkSame && prev.length === next.length;
		if (!same) {
			while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
			for (const path of next) this.svg.appendChild(path);
		}
		this.linkEls = next;
		return !same;
	}

	/** вид линии: цвет, толщина (от глубины родителя и своей), узор */
	private stroke(parentDepth: number, color: string, line: Entry["line"]): Stroke {
		const base = parentDepth === 0 ? 3 : parentDepth === 1 ? 2 : 1.5;
		const w = base * (line.width === "thick" ? 1.8 : line.width === "thin" ? 0.55 : 1);
		let dash = "";
		if (line.pattern === "dash") dash = `;stroke-dasharray:${(w * 3.2).toFixed(1)} ${(w * 2.4 + 1).toFixed(1)}`;
		else if (line.pattern === "dot") dash = `;stroke-dasharray:0 ${(w * 2.2 + 1.5).toFixed(1)}`;
		return { style: `stroke:${color};stroke-width:${w.toFixed(2)}px${dash}`, pattern: line.pattern };
	}

	/** линия к ветке c — её цветом и видом */
	private kidStroke(parent: LNode, c: LNode) {
		const k = this.entries.get(c.id)!;
		return this.stroke(parent.depth, k.branch, k.line);
	}

	/** общий ствол развилки: у центра — цветом чернил (ветки там разного цвета), дальше — цветом ветки */
	private trunkStroke(e: Entry) {
		return e.ln.depth === 0 ? this.stroke(0, "var(--mappa-ink)", {}) : this.stroke(e.ln.depth, e.branch, e.line);
	}

	private addPath(d: Path, s: { style: string; pattern?: string }, ids: number[], cls?: string) {
		const idsKey = ids.join(",");
		// линия к приоткрытой карточке: бледнеет вместе с ней
		let fade = "";
		if (this.peek) {
			const fades = ids.map((id) => this.entries.get(id)?.peek?.fade).filter((f): f is number => f !== undefined);
			if (fades.length) fade = String(Math.max(...fades));
		}
		const key = `${s.style}|${s.pattern ?? ""}|${idsKey}|${cls ?? ""}|${fade}`;
		const dStr = d.toString();
		const old = this.linkEls[this.linkNext.length];
		// тот же путь, что и в прошлый раз, — меняется только форма, и то если сдвинулся
		if (old && this.linkKey.get(old) === key) {
			if (old.getAttribute("d") !== dStr) old.setAttribute("d", dStr);
			this.linkNext.push(old);
			return;
		}
		this.linkSame = false;
		const path = this.svg.ownerDocument.createElementNS(SVG_NS, "path");
		path.setAttribute("d", dStr);
		path.setAttribute("style", s.style);
		if (s.pattern) path.dataset.pattern = s.pattern;
		path.dataset.ids = idsKey;
		if (cls) path.classList.add(cls);
		if (fade) {
			path.classList.add("is-peek-link");
			path.style.setProperty("--mappa-fade", fade);
		}
		this.linkKey.set(path, key);
		this.linkNext.push(path);
	}

	/** тот же вид линии: цвет, толщина и узор */
	private sameStroke(a: Stroke, b: Stroke): boolean {
		return a.style === b.style && (a.pattern ?? "") === (b.pattern ?? "");
	}

	/** концы и стыки линии: у прямых углов — острые и квадратные концы, у скруглённых — ровный срез.
	 *  Точкам нужны круглые концы — у них не трогаем */
	private shaped(s: Stroke, cap: "butt" | "square" | null, join: "miter" | "round" | null): Stroke {
		let style = s.style;
		if (cap && s.pattern !== "dot") style += `;stroke-linecap:${cap}`;
		if (join) style += `;stroke-linejoin:${join}`;
		return { style, pattern: s.pattern };
	}

	/** развилка вправо, влево, вниз или вверх: из середины стороны блока родителя к блокам веток.
	 *  Уступом и скруглённо: ствол и ветки того же вида — одним путём, повороты — настоящими углами (без швов
	 *  и наложений на стыках); ветка другого цвета начинается под стволом, ровным срезом */
	private drawFork(e: Entry, dir: Exclude<Dir, "column">, kids: LNode[]) {
		const p = e.ln;
		const F = frame(dir, blockRect(p));
		const u = this.unit;
		const fork = e.fork;
		let eV = F.e;
		if (dir === "down") {
			// под карточкой столбик — ряд вниз стоит правее, и линия выходит правее столбика
			const col = p.children.filter((c) => !c.free && !c.pos && c.lane === undefined && c.dir === "column");
			if (col.length) {
				const right = Math.max(...col.map((c) => subtreeRight(c)));
				const pb = blockRect(p);
				eV = Math.min(pb.x1 - u * 0.6, Math.max(pb.cx, right + u * 0.7));
			}
		}
		// «в обе стороны» у ветки сбоку: линия к ней идёт над ней и входит сверху посередине
		const ents = kids
			.map((c) => {
				const b = blockRect(c);
				const at = F.at(b);
				if (!c.topIn || (dir !== "right" && dir !== "left")) return { c, ...at, cu: undefined as number | undefined, top: undefined as number | undefined };
				const cu = F.at({ x0: b.cx, x1: b.cx, y0: b.cy, y1: b.cy, cx: b.cx, cy: b.cy }).u;
				// u — до ближнего края всей ветки: её ветки под карточкой выступают к родителю, линия поднимается раньше них
				return { c, u: Math.min(at.u, F.at(subtreeRect(c)).u), v: b.y0 - topGap(u), cu, top: b.y0 };
			})
			.sort((a, b) => a.v - b.v);
		type Ent = (typeof ents)[number];
		const rr = (x: Ent) => (fork === "round" || fork === "curve" ? Math.min(u * 0.5, Math.abs((x.top ?? x.v) - x.v) / 2) : 0);
		/** последний кусок к ветке: прямо к её краю или, у линии сверху, поворот вниз к её верху; ext — уйти под карточку */
		const finish = (P: Path, x: Ent, ext = 0) => {
			if (x.top === undefined || x.cu === undefined) return P.L(x.u + ext, x.v);
			return P.corner(x.cu, x.v, x.cu, x.top, rr(x)).L(x.cu, x.top + ext);
		};
		/** начать путь у ветки и прийти к стволу на её высоте */
		const begin = (P: Path, x: Ent, tt: number) => {
			if (x.top === undefined || x.cu === undefined) return P.M(x.u, x.v);
			return P.M(x.cu, x.top).corner(x.cu, x.v, tt, x.v, rr(x));
		};
		if (fork === "curve" || fork === "straight" || (ents.length === 1 && fork === "brace")) {
			for (const x of ents) {
				const P = new Path(F.xy).M(0, eV);
				if (x.top !== undefined && x.cu !== undefined) {
					const k = Math.min(u * 0.6, Math.abs(x.top - x.v));
					// подъём — в просвете до ветки, дальше над её ветками ровно
					const m = Math.max(1, Math.min(x.u, x.cu - k));
					if (fork === "straight") P.L(m, x.v).L(x.cu, x.v).L(x.cu, x.top);
					else {
						P.C(m / 2, eV, m / 2, x.v, m, x.v);
						if (x.cu - k - m > 0.5) P.L(x.cu - k, x.v);
						P.Q(x.cu, x.v, x.cu, x.v + k).L(x.cu, x.top);
					}
					this.addPath(P, this.shaped(this.kidStroke(p, x.c), null, "round"), [x.c.id]);
					continue;
				}
				if (fork === "straight") P.L(x.u, x.v);
				else P.C(x.u / 2, eV, x.u / 2, x.v, x.u, x.v);
				this.addPath(P, this.kidStroke(p, x.c), [x.c.id]);
			}
			return;
		}
		const t = Math.max(2, Math.min(...ents.map((x) => x.u))) * 0.45;
		const join = fork === "round" ? "round" : "miter";
		if (ents.length === 1) {
			// одна ветка: уступ одной линией её цветом
			const x = ents[0];
			const dv = x.v - eV;
			const P = new Path(F.xy).M(0, eV);
			if (Math.abs(dv) < 1) finish(P, x);
			else {
				const r = fork === "round" ? Math.min(u * 0.5, Math.abs(dv) / 2, t) : 0;
				P.corner(t, eV, t, x.v, r).corner(t, x.v, x.cu ?? x.u, x.v, r);
				finish(P, x);
			}
			this.addPath(P, this.shaped(this.kidStroke(p, x.c), null, join), [x.c.id]);
			return;
		}
		const ids = ents.map((x) => x.c.id);
		const v0 = ents[0].v;
		const v1 = ents[ents.length - 1].v;
		if (fork === "brace") {
			// фигурная скобка, как в старых таблицах: остриё к родителю, концы к веткам
			const w = Math.min(u * 0.55, t * 0.8);
			const k = Math.max(0.5, Math.min(u * 0.7, (v1 - v0) / 4));
			const tip = Math.max(v0 + 2 * k, Math.min(v1 - 2 * k, eV));
			const P = new Path(F.xy).M(0, eV).L(t - w, tip);
			P.M(t + w, v0).Q(t, v0, t, v0 + k).L(t, tip - k).Q(t, tip, t - w, tip).Q(t, tip, t, tip + k).L(t, v1 - k).Q(t, v1, t + w, v1);
			this.addPath(P, this.shaped(this.trunkStroke(e), null, "round"), ids, "mappa-trunk");
			for (const x of ents) this.addPath(finish(new Path(F.xy).M(t + w + u * 0.2, x.v), x), this.shaped(this.kidStroke(p, x.c), null, "round"), [x.c.id]);
			return;
		}
		// уступом и скруглённо: короткая линия из родителя, общий ствол, от ствола к каждой ветке
		const vTop = Math.min(v0, eV);
		const vBot = Math.max(v1, eV);
		const r = fork === "round" ? Math.min(u * 0.5, t * 0.9, (vBot - vTop) / 2) : 0;
		const top = ents[0];
		const bot = ents[ents.length - 1];
		const topKid = top.v < eV - 0.5;
		const botKid = bot.v > eV + 0.5;
		const trunk = this.trunkStroke(e);
		const strokeOf = new Map(ents.map((x) => [x, this.kidStroke(p, x.c)]));
		const same = (x: (typeof ents)[number]) => this.sameStroke(strokeOf.get(x)!, trunk);
		const T = new Path(F.xy);
		const tIds: number[] = [];
		const under: { x: (typeof ents)[number]; from: number }[] = [];
		// верхний конец ствола: ветка (поворот к ней) или линия из родителя (поворот вниз)
		if (topKid) {
			if (same(top)) {
				begin(T, top, t).L(t + r, top.v).corner(t, top.v, t, vBot, r);
				tIds.push(top.c.id);
			} else {
				if (r > 0) T.M(t + r, top.v).Q(t, top.v, t, top.v + r);
				else T.M(t, top.v);
				under.push({ x: top, from: r > 0 ? t + r - 1 : t });
			}
		} else T.M(0, eV).corner(t, eV, t, vBot, r);
		// нижний конец
		if (botKid) {
			if (same(bot)) {
				T.corner(t, bot.v, bot.cu ?? bot.u, bot.v, r);
				finish(T, bot);
				tIds.push(bot.c.id);
			} else {
				if (r > 0) T.L(t, bot.v - r).Q(t, bot.v, t + r, bot.v);
				else T.L(t, bot.v);
				under.push({ x: bot, from: r > 0 ? t + r - 1 : t });
			}
		} else T.corner(t, eV, 0, eV, r).L(0, eV);
		// линия из родителя посередине ствола
		if (topKid && botKid) T.M(0, eV).L(t, eV);
		for (const x of ents) {
			if ((x === top && topKid) || (x === bot && botKid)) continue;
			// ветка вровень с линией из родителя: та проходит прямо, ствол отходит раньше поворота
			const from = Math.abs(x.v - eV) < 0.5 ? t - r : t;
			if (same(x)) {
				finish(T.M(from, x.v), x);
				tIds.push(x.c.id);
			} else under.push({ x, from });
		}
		// сперва ветки другого вида — под стволом; ствол сверху закрывает их начало
		// срезанный конец у карточки уходит под неё чуть глубже — без просвета у кромки
		for (const w of under) this.addPath(finish(new Path(F.xy).M(w.from, w.x.v), w.x, 1.5), this.shaped(strokeOf.get(w.x)!, "butt", join), [w.x.c.id]);
		this.addPath(T, this.shaped(trunk, fork === "round" ? "butt" : "square", join), [...new Set([...ids, ...tIds])], "mappa-trunk");
	}

	/** «столбиком»: ствол из-под карточки у её левого края, от него — к каждой ветке */
	private drawColumn(e: Entry, kids: LNode[]) {
		const p = e.ln;
		const pb = blockRect(p);
		const tx = pb.x0 + colIndent(this.unit) / 2;
		const ents = kids.map((c) => ({ c, b: blockRect(c) })).sort((a, b) => a.b.cy - b.b.cy);
		const last = ents[ents.length - 1];
		const round = e.fork === "round" || e.fork === "curve";
		const join = round ? "round" : "miter";
		const r = round ? Math.min(this.unit * 0.5, (last.b.cy - pb.y1) / 2) : 0;
		const xy = (x: number, y: number): [number, number] => [x, y];
		if (ents.length === 1) {
			const P = new Path(xy).M(tx, pb.y1).corner(tx, last.b.cy, last.b.x0, last.b.cy, r).L(last.b.x0, last.b.cy);
			this.addPath(P, this.shaped(this.kidStroke(p, last.c), null, join), [last.c.id]);
			return;
		}
		const trunk = this.trunkStroke(e);
		const T = new Path(xy).M(tx, pb.y1);
		const tIds: number[] = [];
		const under: { x: (typeof ents)[number]; from: number }[] = [];
		const lastStroke = this.kidStroke(p, last.c);
		if (this.sameStroke(lastStroke, trunk)) {
			T.corner(tx, last.b.cy, last.b.x0, last.b.cy, r).L(last.b.x0, last.b.cy);
			tIds.push(last.c.id);
		} else {
			if (r > 0) T.L(tx, last.b.cy - r).Q(tx, last.b.cy, tx + r, last.b.cy);
			else T.L(tx, last.b.cy);
			under.push({ x: last, from: r > 0 ? tx + r - 1 : tx });
		}
		for (const x of ents) {
			if (x === last) continue;
			if (this.sameStroke(this.kidStroke(p, x.c), trunk)) {
				T.M(tx, x.b.cy).L(x.b.x0, x.b.cy);
				tIds.push(x.c.id);
			} else under.push({ x, from: tx });
		}
		for (const w of under) this.addPath(new Path(xy).M(w.from, w.x.b.cy).L(w.x.b.x0 + 1.5, w.x.b.cy), this.shaped(this.kidStroke(p, w.x.c), "butt", null), [w.x.c.id]);
		this.addPath(T, this.shaped(trunk, round ? "butt" : "square", join), [...new Set([...ents.map((x) => x.c.id), ...tIds])], "mappa-trunk");
	}

	/** линия времени: ось из края карточки со стрелкой на конце; от оси к каждой ветке — прямая, у оси — точка */
	private drawTimeline(e: Entry, kids: LNode[]) {
		const p = e.ln;
		const tl = p.tl;
		if (!tl) return;
		if (tl.vert) return this.drawTimelineDown(e, kids);
		const pb = blockRect(p);
		const s = tl.s;
		const ay = pb.cy + tl.ay;
		const x0 = s > 0 ? pb.x1 : pb.x0;
		const x1 = pb.cx + s * tl.d1;
		const xy = (x: number, y: number): [number, number] => [x, y];
		const trunk = this.trunkStroke(e);
		const a = this.unit * 0.32;
		const w = parseFloat(/stroke-width:([\d.]+)/.exec(trunk.style)?.[1] ?? "2");
		// стебли — под осью, ровным срезом у её середины
		for (const c of kids) {
			const b = blockRect(c);
			const y = c.lane! < 0 ? b.y1 : b.y0;
			this.addPath(new Path(xy).M(b.cx, ay).L(b.cx, y + (c.lane! < 0 ? -1.5 : 1.5)), this.shaped(this.kidStroke(p, c), "butt", null), [c.id]);
		}
		const axis = new Path(xy).M(x0, ay).L(x1, ay).M(x1 - s * a, ay - a).L(x1, ay).L(x1 - s * a, ay + a);
		this.addPath(axis, this.shaped(trunk, null, "round"), kids.map((c) => c.id), "mappa-trunk");
		// точки на оси — цветом ветки (круглый конец короткой линии: так их рисует и «Картинкой»)
		for (const c of kids) {
			const b = blockRect(c);
			const k = this.entries.get(c.id)!;
			this.addPath(new Path(xy).M(b.cx - 0.1, ay).L(b.cx + 0.1, ay), { style: `stroke:${k.branch};stroke-width:${(w * 2.4).toFixed(2)}px;stroke-linecap:round` }, [c.id], "mappa-tl-dot");
		}
	}

	/** линия времени вниз (1.3): ось из-под карточки со стрелкой вниз; от оси к каждой ветке — прямая вбок, у оси — точка */
	private drawTimelineDown(e: Entry, kids: LNode[]) {
		const p = e.ln;
		const tl = p.tl!;
		const pb = blockRect(p);
		const ax = pb.cx;
		const y0 = pb.y1;
		const y1 = pb.cy + tl.d1;
		const xy = (x: number, y: number): [number, number] => [x, y];
		const trunk = this.trunkStroke(e);
		const a = this.unit * 0.32;
		const w = parseFloat(/stroke-width:([\d.]+)/.exec(trunk.style)?.[1] ?? "2");
		for (const c of kids) {
			const b = blockRect(c);
			const x = c.lane! < 0 ? b.x1 : b.x0;
			this.addPath(new Path(xy).M(ax, b.cy).L(x + (c.lane! < 0 ? -1.5 : 1.5), b.cy), this.shaped(this.kidStroke(p, c), "butt", null), [c.id]);
		}
		const axis = new Path(xy).M(ax, y0).L(ax, y1).M(ax - a, y1 - a).L(ax, y1).L(ax + a, y1 - a);
		this.addPath(axis, this.shaped(trunk, null, "round"), kids.map((c) => c.id), "mappa-trunk");
		for (const c of kids) {
			const b = blockRect(c);
			const k = this.entries.get(c.id)!;
			this.addPath(new Path(xy).M(ax, b.cy - 0.1).L(ax, b.cy + 0.1), { style: `stroke:${k.branch};stroke-width:${(w * 2.4).toFixed(2)}px;stroke-linecap:round` }, [c.id], "mappa-tl-dot");
		}
	}

	/** рыбья кость: хребет из края карточки с хвостом на конце, от хребта к каждой ветке — ребро наискосок к её углу */
	private drawFishbone(e: Entry, kids: LNode[]) {
		const p = e.ln;
		const fb = p.fish;
		if (!fb) return;
		const pb = blockRect(p);
		const s = fb.s;
		const ay = pb.cy + fb.ay;
		const x0 = s > 0 ? pb.x1 : pb.x0;
		const x1 = pb.cx + s * fb.d1;
		const xy = (x: number, y: number): [number, number] => [x, y];
		const trunk = this.trunkStroke(e);
		const u = this.unit;
		// рёбра — под хребтом, ровным срезом у его середины; конец уходит под угол карточки
		for (const c of kids) {
			if (c.rib === undefined) continue;
			const b = blockRect(c);
			const fx = pb.cx + s * c.rib;
			const cx = s > 0 ? b.x0 : b.x1;
			const cy = c.lane! < 0 ? b.y1 : b.y0;
			const len = Math.hypot(cx - fx, cy - ay) || 1;
			const ex = ((cx - fx) / len) * 1.5;
			const ey = ((cy - ay) / len) * 1.5;
			this.addPath(new Path(xy).M(fx, ay).L(cx + ex, cy + ey), this.shaped(this.kidStroke(p, c), "butt", null), [c.id]);
		}
		// хребет толще веток; на конце — хвост
		const w = parseFloat(/stroke-width:([\d.]+)/.exec(trunk.style)?.[1] ?? "2");
		const spine = { style: trunk.style.replace(/stroke-width:[\d.]+px/, `stroke-width:${(w * 1.45).toFixed(2)}px`), pattern: trunk.pattern };
		const k = u * 0.55;
		const P = new Path(xy).M(x0, ay).L(x1, ay).M(x1 + s * k, ay - k).L(x1, ay).L(x1 + s * k, ay + k);
		this.addPath(P, this.shaped(spine, null, "round"), kids.map((c) => c.id), "mappa-trunk");
	}

	/** таблица: от карточки — к таблице; рамка, границы столбцов, черта под заголовками */
	private drawTable(e: Entry) {
		const p = e.ln;
		const tb = p.tb;
		if (!tb) return;
		const pb = blockRect(p);
		const ox = pb.cx;
		const oy = pb.cy;
		const xy = (x: number, y: number): [number, number] => [x, y];
		const heads = p.children.filter((c) => c.cell && !c.pos && !c.free);
		const trunk = this.trunkStroke(e);
		const w = parseFloat(/stroke-width:([\d.]+)/.exec(trunk.style)?.[1] ?? "2");
		const grid = { style: trunk.style.replace(/stroke-width:[\d.]+px/, `stroke-width:${Math.max(1, w * 0.6).toFixed(2)}px`), pattern: trunk.pattern };
		const X0 = ox + tb.x0;
		const X1 = ox + tb.x1;
		const Y0 = oy + tb.y0;
		const Y1 = oy + tb.y1;
		const YH = oy + tb.yh;
		// линия из карточки к таблице — из-под карточки к верху таблицы
		const lx = Math.min(Math.max(pb.cx, X0 + 4), X1 - 4);
		this.addPath(new Path(xy).M(lx, pb.y1).L(lx, Y0), this.shaped(trunk, "butt", null), heads.map((c) => c.id), "mappa-trunk");
		const G = new Path(xy).M(X0, Y0).L(X1, Y0).L(X1, Y1).L(X0, Y1).L(X0, Y0);
		for (const cx of tb.cols.slice(1, -1)) G.M(ox + cx, Y0).L(ox + cx, Y1);
		if (Y1 - YH > 1) G.M(X0, YH).L(X1, YH);
		this.addPath(G, this.shaped(grid, "square", "miter"), heads.map((c) => c.id), "mappa-grid");
	}

	/** карточка, поставленная рукой: своя линия из той стороны родителя, что к ней ближе, — к её ближней стороне */
	private drawManual(e: Entry, c: LNode) {
		const p = e.ln;
		const dir: Exclude<Dir, "column"> = c.inDir && c.inDir !== "column" ? c.inDir : c.dir === "column" ? "down" : c.dir ?? "right";
		const F = frame(dir, blockRect(p));
		const x = F.at(blockRect(c));
		// карточки налезают друг на друга — линии между ними нет места
		if (x.u < 1) return;
		const eV = F.e;
		const P = new Path(F.xy).M(0, eV);
		const fork = e.fork;
		if (fork === "straight") P.L(x.u, x.v);
		else if ((fork === "elbow" || fork === "round") && Math.abs(x.v - eV) > 1) {
			const t = x.u / 2;
			const r = fork === "round" ? Math.min(this.unit * 0.5, Math.abs(x.v - eV) / 2, t) : 0;
			P.corner(t, eV, t, x.v, r).corner(t, x.v, x.u, x.v, r).L(x.u, x.v);
		} else P.C(x.u / 2, eV, x.u / 2, x.v, x.u, x.v);
		this.addPath(P, this.shaped(this.kidStroke(p, c), null, fork === "elbow" ? "miter" : "round"), [c.id]);
	}

	/** «Показ» (1.0): видны только эти карточки и линии к ним; null — все */
	private reveal: Set<number> | null = null;

	setReveal(ids: Set<number> | null) {
		this.reveal = ids;
		this.applyReveal();
	}

	private applyReveal() {
		const r = this.reveal;
		this.stage.classList.toggle("is-revealing", !!r);
		for (const e of this.entries.values()) {
			if (e.peek) continue;
			const later = !!r && !r.has(e.node.id);
			e.el.classList.toggle("is-later", later);
			e.areaEl?.classList.toggle("is-later", later);
		}
		this.svg.querySelectorAll<SVGPathElement>("path[data-ids]").forEach((p) => {
			const ids = (p.dataset.ids ?? "").split(",").map(Number);
			p.classList.toggle("is-later", !!r && !ids.some((id) => r.has(id)));
		});
	}

	/** «Фокус» на карточке (null — выключен) */
	setFocus(id: number | null) {
		if (this.focusId === id) return;
		this.focusId = id;
		this.applyFocus();
	}

	private applyFocus() {
		const f = this.focusId !== null ? this.entries.get(this.focusId)?.node : undefined;
		let keep: Set<number> | null = null;
		if (f && !f.isRoot) {
			const set = new Set<number>();
			// путь к центру — с пояснениями: они часть блока
			for (let a: MapNode | null = f; a; a = a.parent) {
				set.add(a.id);
				for (const c of a.children) if (c.isNote) set.add(c.id);
			}
			const walk = (n: MapNode) => {
				set.add(n.id);
				n.children.forEach(walk);
			};
			walk(f);
			// ветки других мест — вместе с карточкой, под которой висят
			for (const e of this.entries.values()) if (e.from && set.has(e.from.host)) set.add(e.node.id);
			keep = set;
		}
		this.stage.classList.toggle("is-focus", !!keep);
		for (const e of this.entries.values()) {
			// приоткрытое древо гаснет и светится само, а не вместе с фокусом
			if (e.peek) continue;
			const dim = !!keep && !keep.has(e.node.id);
			e.el.classList.toggle("is-dim", dim);
			e.areaEl?.classList.toggle("is-dim", dim);
		}
		this.svg.querySelectorAll<SVGPathElement>("path[data-ids]:not(.is-peek-link)").forEach((p) => {
			const ids = (p.dataset.ids ?? "").split(",").map(Number);
			p.classList.toggle("is-dim", !!keep && !ids.some((id) => keep!.has(id)));
		});
	}

	elementOf(id: number): HTMLElement | null {
		return this.entries.get(id)?.el ?? null;
	}

	rectOf(id: number): Rect | null {
		const e = this.entries.get(id);
		if (!e) return null;
		return { x: e.ln.x, y: e.ln.y, w: e.ln.w, h: e.ln.h };
	}

	/** центр карточки на холсте */
	centerOf(id: number): { x: number; y: number } | null {
		const e = this.entries.get(id);
		return e ? { x: e.ln.cx, y: e.ln.cy } : null;
	}

	/** куда растёт ветка карточки */
	dirOf(id: number): Dir | null {
		const ln = this.entries.get(id)?.ln;
		return ln && ln.depth > 0 ? ln.dir ?? null : null;
	}

	/** как стоят ветки карточки на деле (1.1): по порядку, в обе стороны, линией времени, рукой */
	arrOf(id: number): Kids {
		return this.entries.get(id)?.ln.arr ?? "auto";
	}

	/** откуда к карточке приходит линия (там кромка): как направление ветки */
	inDirOf(id: number): Dir | null {
		const ln = this.entries.get(id)?.ln;
		return ln && ln.depth > 0 ? ln.inDir ?? ln.dir ?? null : null;
	}

	/** ось линии времени у карточки: от края карточки до хвоста, на холсте; null — у неё нет линии времени */
	axisOf(id: number): { x0: number; x1: number; y: number; y0: number; y1: number; s: 1 | -1; vert: boolean } | null {
		const ln = this.entries.get(id)?.ln;
		const a = ln?.tl ?? ln?.fish;
		if (!ln || !a || ln.bx === undefined) return null;
		// ось вниз (1.3): по высоте из-под карточки
		if (ln.tl?.vert) {
			const y0 = ln.by! + ln.bh! / 2;
			return { x0: ln.bx, x1: ln.bx, y: y0, y0, y1: ln.by! + ln.tl.d1, s: 1, vert: true };
		}
		const y = ln.by! + a.ay;
		return { x0: ln.bx + a.s * (ln.bw! / 2), x1: ln.bx + a.s * a.d1, y, y0: y, y1: y, s: a.s, vert: false };
	}

	/** с какой стороны оси ветка: первая (над, слева) — -1, вторая (под, справа) — 1; не на оси — null */
	laneOf(id: number): 1 | -1 | null {
		return this.entries.get(id)?.ln.lane ?? null;
	}

	/** заголовок столбца таблицы: его ветки — строки ячейки */
	isCellHost(id: number): boolean {
		return !!this.entries.get(id)?.ln.cell;
	}

	/** строка в ячейке таблицы */
	isCellRow(id: number): boolean {
		return !!this.entries.get(id)?.ln.bare;
	}

	/** блок карточки — с пояснениями под ней */
	blockOf(id: number): Rect | null {
		const ln = this.entries.get(id)?.ln;
		if (!ln || ln.bx === undefined) return null;
		return { x: ln.bx - ln.bw! / 2, y: ln.by! - ln.bh! / 2, w: ln.bw!, h: ln.bh! };
	}

	/** слой линий — для картинки */
	get links(): SVGSVGElement {
		return this.svg;
	}

	/** как ветвится карточка */
	forkOf(id: number): Fork {
		return this.entries.get(id)?.fork ?? "curve";
	}

	/** свободный ли блок */
	isFree(id: number): boolean {
		return !!this.entries.get(id)?.ln.free;
	}

	/** с какой стороны от центра (родителя) стоит карточка: 1 — справа, -1 — слева, 0 — центр */
	sideOf(id: number): 1 | -1 | 0 {
		return this.entries.get(id)?.ln.side ?? 0;
	}

	/** карточка под точкой холста (с запасом в несколько px для пальца) */
	nodeAt(x: number, y: number, slop = 6, skip?: (n: MapNode) => boolean): MapNode | null {
		let best: MapNode | null = null;
		let bestDist = Infinity;
		for (const e of this.entries.values()) {
			if (e.peek || e.from || skip?.(e.node)) continue;
			const { x: nx, y: ny, w, h } = e.ln;
			if (x < nx - slop || x > nx + w + slop || y < ny - slop || y > ny + h + slop) continue;
			const dx = Math.max(nx - x, 0, x - (nx + w));
			const dy = Math.max(ny - y, 0, y - (ny + h));
			const dist = dx + dy;
			if (dist < bestDist) {
				bestDist = dist;
				best = e.node;
			}
		}
		return best;
	}

	/** шрифты темы подгружаются, когда текст впервые на экране: перемерить после загрузки */
	afterFonts(cb: () => void) {
		const fonts = this.stage.ownerDocument.fonts;
		if (!fonts || fonts.status !== "loading") return;
		void fonts.ready.then(cb);
	}

	/** копия ветки другого места (1.4): её группа и сама копия; null — карточка не такая */
	awayAt(id: number): { group: AwayGroup; node: MapNode; host: number } | null {
		const e = this.entries.get(id);
		return e?.from ? { group: e.from.group, node: e.node, host: e.from.host } : null;
	}

	visibleNodes(): MapNode[] {
		return [...this.entries.values()].filter((e) => !e.peek && !e.from).map((e) => e.node);
	}
}

// ── линии ──

interface BRect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	cx: number;
	cy: number;
}

/** правый край ветки со всем, что на ней (без свободных и сдвинутых рукой) */
function subtreeRight(n: LNode): number {
	let r = blockRect(n).x1;
	for (const c of n.children) if (!c.free && !c.pos) r = Math.max(r, subtreeRight(c));
	return r;
}

/** вся ветка: карточка и ветки на своих местах (без свободных и поставленных рукой) */
function subtreeRect(n: LNode): BRect {
	const b = blockRect(n);
	let { x0, y0, x1, y1 } = b;
	const walk = (p: LNode) => {
		for (const c of p.children) {
			if (c.free || c.pos) continue;
			const r = blockRect(c);
			x0 = Math.min(x0, r.x0);
			y0 = Math.min(y0, r.y0);
			x1 = Math.max(x1, r.x1);
			y1 = Math.max(y1, r.y1);
			walk(c);
		}
	};
	walk(n);
	return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

function blockRect(n: LNode): BRect {
	const w = n.bw ?? n.w;
	const h = n.bh ?? n.h;
	const cx = n.bx ?? n.cx;
	const cy = n.by ?? n.cy;
	return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2, cx, cy };
}

/** развилка в своих осях: u — от края блока родителя в сторону веток, v — поперёк (как на холсте) */
function frame(dir: Exclude<Dir, "column">, pb: BRect): { e: number; xy: (u: number, v: number) => [number, number]; at: (c: BRect) => { u: number; v: number } } {
	switch (dir) {
		case "left":
			return { e: pb.cy, xy: (u, v) => [pb.x0 - u, v], at: (c) => ({ u: pb.x0 - c.x1, v: c.cy }) };
		case "down":
			return { e: pb.cx, xy: (u, v) => [v, pb.y1 + u], at: (c) => ({ u: c.y0 - pb.y1, v: c.cx }) };
		case "up":
			return { e: pb.cx, xy: (u, v) => [v, pb.y0 - u], at: (c) => ({ u: pb.y0 - c.y1, v: c.cx }) };
		default:
			return { e: pb.cy, xy: (u, v) => [pb.x1 + u, v], at: (c) => ({ u: c.x0 - pb.x1, v: c.cy }) };
	}
}

/** путь SVG в осях развилки */
class Path {
	private parts: string[] = [];
	/** где перо: от него считается поворот */
	private at = { u: 0, v: 0 };
	constructor(private readonly xy: (u: number, v: number) => [number, number]) {}
	private pt(u: number, v: number): string {
		const [x, y] = this.xy(u, v);
		return `${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`;
	}
	M(u: number, v: number) {
		this.parts.push(`M${this.pt(u, v)}`);
		this.at = { u, v };
		return this;
	}
	L(u: number, v: number) {
		// повтор той же точки — лишний отрезок нулевой длины ломает стык
		if (Math.abs(u - this.at.u) < 0.05 && Math.abs(v - this.at.v) < 0.05 && this.parts.length) return this;
		this.parts.push(`L${this.pt(u, v)}`);
		this.at = { u, v };
		return this;
	}
	Q(cu: number, cv: number, u: number, v: number) {
		this.parts.push(`Q${this.pt(cu, cv)} ${this.pt(u, v)}`);
		this.at = { u, v };
		return this;
	}
	C(c1u: number, c1v: number, c2u: number, c2v: number, u: number, v: number) {
		this.parts.push(`C${this.pt(c1u, c1v)} ${this.pt(c2u, c2v)} ${this.pt(u, v)}`);
		this.at = { u, v };
		return this;
	}
	/** поворот в точке (cu, cv) к (nu, nv): прямым углом (r = 0) или дугой радиуса r. Перо — на линии к углу */
	corner(cu: number, cv: number, nu: number, nv: number, r: number) {
		const inU = Math.sign(cu - this.at.u);
		const inV = Math.sign(cv - this.at.v);
		const outU = Math.sign(nu - cu);
		const outV = Math.sign(nv - cv);
		const lenIn = Math.abs(cu - this.at.u) + Math.abs(cv - this.at.v);
		const lenOut = Math.abs(nu - cu) + Math.abs(nv - cv);
		const rr = Math.min(r, lenIn, lenOut);
		if (rr < 0.3 || (inU === outU && inV === outV)) return this.L(cu, cv);
		this.L(cu - inU * rr, cv - inV * rr);
		return this.Q(cu, cv, cu + outU * rr, cv + outV * rr);
	}
	toString() {
		return this.parts.join("");
	}
}

export { BACK };
