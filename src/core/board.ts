// Дашборд «Карты»: все карты хранилища миниатюрами, свежие сверху, поиск по картам и мыслям,
// «Новая карта». Деревья, ветви (деревья, в которые ведут двери) и карты внутри заметок.
// Модуль не знает про Obsidian: карты приходят списком BoardItem, действия — через BoardHost.

import { DocKind, MapDoc, isPlaced, kindName } from "./model";
import { parseList } from "./parse";
import { DoorInfo, MapCanvas, doorIcon } from "./render";
import { collectionKey } from "./props";
import { SchemaCanvas } from "./schemaCanvas";
import { SourceInfo, SourceLink } from "./source";

export interface BoardItem {
	key: string;
	/** центр карты */
	title: string;
	/** имя заметки */
	note: string;
	/** заметка — только эта карта */
	standalone: boolean;
	/** центры деревьев, из которых ведут двери сюда */
	entrances: string[];
	/** сколько дверей на карте */
	doors: number;
	/** сколько мыслей */
	count: number;
	/** когда правили заметку */
	mtime: number;
	/** строки списка карты и название для придуманного центра — для миниатюры */
	src: string[];
	heading: string;
	/** тексты мыслей — для поиска */
	texts: { path: number[]; text: string }[];
	/** своя обложка: адрес картинки (0.6.3) */
	cover?: string | null;
	/** закреплена наверху */
	pinned?: boolean;
	/** в каких коллекциях */
	collections?: string[];
	/** карта или схема (0.7.0) */
	kind?: DocKind;
}

export interface BoardHost {
	/** открыть карту; selectPath — мысль, найденная поиском */
	onOpen(item: BoardItem, selectPath: number[] | null): void;
	onNew(): void;
	/** «Новая схема» (0.7.0) */
	onNewSchema?(): void;
	/** «＋ Создать → Новая доска» (0.10) */
	onNewBoard?(): void;
	/** «Импорт карты»: XMind, OPML, FreeMind из «Файлов» */
	onImport?(): void;
	/** долгое касание миниатюры; collection — открытая коллекция (имя) или null */
	onMenu?(item: BoardItem, at: { x: number; y: number }, collection: string | null): void;
	/** «＋ Коллекция»: имя и карты галочками (0.6.3) */
	onNewCollection?(): void;
	/** на странице коллекции: «Добавить карты», «Переименовать», «Удалить коллекцию» */
	onCollectionAdd?(name: string): void;
	onCollectionRename?(name: string): void;
	onCollectionDelete?(name: string): void;
	doorOf?(item: BoardItem, target: string): DoorInfo | null;
	linkExists?(item: BoardItem, target: string): boolean;
	/** источники на миниатюре (0.12): книга, место в книге, сайт */
	sourceOf?(item: BoardItem, link: SourceLink): SourceInfo | null;
	/** схема (0.7.0): что видно на миниатюре — как запомнила правка (линзы, спрятанные типы) */
	schemaView?(item: BoardItem): { lens: string | null; lens2: string | null; hidden: string[]; field: string | null; far?: string | null; attachments: boolean } | null;
	useTab?: boolean;
	/** какие карты открывали: ключи («путь#номер») и когда, свежие первыми — «Продолжить» и «Недавние» (0.8) */
	recent?(): { key: string; at: number }[];
}

/** «открыта сегодня в 14:05», «открыта вчера», «открыта 3 дек.» */
export function openedAt(t: number, now = Date.now()): string {
	const day = shortDate(t, now);
	if (day === "сегодня") {
		const d = new Date(t);
		return `открыта сегодня в ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
	}
	return `открыта ${day}`;
}

/** сколько карт в ряду «Недавние» */
const RECENT_MAX = 8;

type Filter = "all" | "boards" | "trees" | "branches" | "schemas" | "notes";

/** узлы на своих местах — схема или доска (у древа — ветки) */
const isSchema = (i: BoardItem) => isPlaced(i.kind);

const FILTERS: { id: Filter; label: string; test: (i: BoardItem) => boolean }[] = [
	{ id: "all", label: "Все", test: () => true },
	{ id: "boards", label: "Доски", test: (i) => i.kind === "board" },
	{ id: "trees", label: "Деревья", test: (i) => !isSchema(i) && i.standalone && i.entrances.length === 0 },
	{ id: "branches", label: "Ветви", test: (i) => !isSchema(i) && i.standalone && i.entrances.length > 0 },
	{ id: "schemas", label: "Схемы", test: (i) => i.kind === "schema" },
	{ id: "notes", label: "В заметках", test: (i) => !isSchema(i) && !i.standalone },
];

const LONG_PRESS = 550;

export function plural(n: number, forms: [string, string, string]): string {
	const a = Math.abs(n) % 100;
	const b = a % 10;
	if (a > 10 && a < 20) return forms[2];
	if (b === 1) return forms[0];
	if (b >= 2 && b <= 4) return forms[1];
	return forms[2];
}

function norm(s: string): string {
	return s.toLowerCase().replace(/ё/g, "е");
}

/** «сегодня», «вчера», «3 дек.», «3 дек. 2025» */
export function shortDate(t: number, now = Date.now()): string {
	const d = new Date(t);
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	const day = new Date(t);
	day.setHours(0, 0, 0, 0);
	const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
	if (diff === 0) return "сегодня";
	if (diff === 1) return "вчера";
	const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
	if (d.getFullYear() !== today.getFullYear()) opts.year = "numeric";
	return d.toLocaleDateString("ru-RU", opts).replace(/\s*г\.$/, "");
}

/** кусок текста вокруг найденного */
function snippet(text: string, at: number, len: number): string {
	const max = 56;
	if (text.length <= max) return text;
	let from = Math.max(0, at - Math.floor((max - len) / 2));
	from = Math.min(from, text.length - max);
	const s = text.slice(from, from + max);
	return (from > 0 ? "…" : "") + s + (from + max < text.length ? "…" : "");
}

interface Tile {
	item: BoardItem;
	el: HTMLElement;
	thumb: HTMLElement;
	title: HTMLElement;
	from: HTMLElement;
	found: HTMLElement;
	meta: HTMLElement;
	/** что нарисовано в миниатюре */
	drawn: string | null;
	canvas: MapCanvas | SchemaCanvas | null;
	/** что нашлось поиском: мысль, которую выбрать при открытии */
	hit: number[] | null;
	/** какая обложка стоит (адрес) — null: миниатюра картой */
	coverDrawn: string | null;
	pin: HTMLElement;
}

/** коллекция на дашборде: имя (как написано у первой карты) и её карты */
export interface Collection {
	key: string;
	name: string;
	items: BoardItem[];
}

/** коллекции из свойств карт: «магия» и «Магия» — одна; по алфавиту */
export function collectionsOf(items: BoardItem[]): Collection[] {
	const map = new Map<string, Collection>();
	for (const i of items) {
		for (const name of i.collections ?? []) {
			const key = collectionKey(name);
			if (!key) continue;
			let c = map.get(key);
			if (!c) map.set(key, (c = { key, name: name.trim(), items: [] }));
			if (!c.items.includes(i)) c.items.push(i);
		}
	}
	return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

/** порядок на дашборде: закреплённые сверху, внутри — свежие сверху */
export function boardOrder(items: BoardItem[]): BoardItem[] {
	return [...items].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.mtime - a.mtime);
}

export class MapsBoard {
	readonly el: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly countEl: HTMLElement;
	private readonly search: HTMLInputElement;
	private readonly chips: HTMLElement;
	private readonly empty: HTMLElement;
	/** ряд папок-коллекций и шапка открытой коллекции */
	private readonly folders: HTMLElement;
	private readonly nav: HTMLElement;
	private readonly head: HTMLElement;
	/** открытая коллекция (ключ) или null — все карты */
	private collection: string | null = null;
	/** имя открытой коллекции и до какого времени ждать, пока она появится в свойствах (только что создали) */
	private collectionName = "";
	private collectionWait = 0;
	private items: BoardItem[] = [];
	private ready = false;
	private tiles = new Map<string, Tile>();
	private filter: Filter = "all";
	private query = "";
	private observer: IntersectionObserver | null = null;
	private resize: ResizeObserver | null = null;
	private destroyed = false;
	/** «Продолжить» и «Недавние» (0.8): свои плитки тех же карт, ключ — «hero|…» и «recent|…» */
	private readonly home: HTMLElement;
	private extra = new Map<string, Tile>();
	private menuEl: HTMLElement | null = null;

	constructor(
		parent: HTMLElement,
		private readonly host: BoardHost,
	) {
		const d = parent.ownerDocument;
		const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
			const e = d.createElement(tag);
			e.className = cls;
			if (text !== undefined) e.textContent = text;
			return e;
		};
		this.el = mk("div", "mappa-board");
		const inner = mk("div", "mappa-board-inner");
		this.el.appendChild(inner);

		const head = mk("div", "mappa-board-head");
		head.appendChild(mk("h1", "mappa-board-title", "Карты"));
		this.countEl = mk("div", "mappa-board-count");
		head.appendChild(this.countEl);
		inner.appendChild(head);
		this.head = head;
		this.nav = mk("div", "mappa-board-nav");
		this.nav.style.display = "none";
		inner.appendChild(this.nav);

		const tools = mk("div", "mappa-board-tools");
		this.search = mk("input", "mappa-board-search");
		this.search.type = "search";
		this.search.placeholder = "Найти карту или мысль";
		this.search.setAttribute("aria-label", "Найти карту или мысль");
		this.search.setAttribute("enterkeyhint", "search");
		this.search.addEventListener("input", () => {
			this.query = this.search.value;
			this.render();
		});
		tools.appendChild(this.search);
		// одна кнопка «＋ Создать»: карта, схема, импорт (0.8; дальше — доска и рукописный лист)
		const add = mk("button", "mappa-btn mod-cta mappa-board-new", "＋ Создать");
		add.type = "button";
		add.setAttribute("aria-haspopup", "menu");
		add.title = "Новая карта, схема или импорт";
		add.addEventListener("click", (e) => {
			e.stopPropagation();
			this.toggleMenu(add);
		});
		tools.appendChild(add);
		inner.appendChild(tools);

		this.home = mk("div", "mappa-board-home");
		inner.appendChild(this.home);
		this.chips = mk("div", "mappa-board-chips");
		inner.appendChild(this.chips);
		this.folders = mk("div", "mappa-folders");
		inner.appendChild(this.folders);

		this.grid = mk("div", "mappa-board-grid");
		inner.appendChild(this.grid);
		this.empty = mk("div", "mappa-board-empty");
		inner.appendChild(this.empty);

		parent.appendChild(this.el);
		if (typeof IntersectionObserver !== "undefined") {
			this.observer = new IntersectionObserver(
				(entries) => {
					for (const e of entries) {
						if (!e.isIntersecting) continue;
						const key = (e.target as HTMLElement).dataset.key;
						const t = key ? (this.tiles.get(key) ?? this.extra.get(key)) : null;
						if (t) this.draw(t);
					}
				},
				// прокручивает вкладка Obsidian, а не сама доска — следим за экраном
				{ rootMargin: "300px 0px" },
			);
		}
		if (typeof ResizeObserver !== "undefined") {
			let lastW = 0;
			this.resize = new ResizeObserver(() => {
				const w = this.grid.clientWidth;
				if (!w || w === lastW) return;
				lastW = w;
				for (const t of this.tiles.values()) if (t.canvas) this.fitThumb(t);
			});
			this.resize.observe(this.grid);
		}
	}

	/** карты пришли из указателя; ready — указатель прочитал всё хранилище */
	setItems(items: BoardItem[], ready = true) {
		this.items = items;
		this.ready = ready;
		const keep = new Set(items.map((i) => i.key));
		for (const [key, t] of this.tiles) {
			if (keep.has(key)) continue;
			this.observer?.unobserve(t.el);
			t.el.remove();
			this.tiles.delete(key);
		}
		for (const item of items) {
			const t = this.tiles.get(item.key);
			if (t) t.item = item;
			else this.tiles.set(item.key, this.makeTile(item));
		}
		this.render();
	}

	/** двери могли смениться — перерисовать миниатюры */
	refreshThumbs() {
		for (const t of [...this.tiles.values(), ...this.extra.values()]) {
			if (!t.canvas && !t.coverDrawn) continue;
			t.drawn = null;
			t.coverDrawn = null;
			if (this.isVisible(t.el)) this.draw(t);
		}
	}

	destroy() {
		this.destroyed = true;
		this.closeMenu();
		this.observer?.disconnect();
		this.resize?.disconnect();
		this.el.remove();
	}

	// ── список ──

	/** открытая коллекция — для меню миниатюры («Убрать из «…»») */
	currentCollection(): string | null {
		if (!this.collection) return null;
		return collectionsOf(this.items).find((c) => c.key === this.collection)?.name ?? (this.collectionName || null);
	}

	/** открыть коллекцию (null — все карты) */
	openCollection(name: string | null) {
		this.collection = name ? collectionKey(name) : null;
		this.collectionName = name ?? "";
		// только что созданная или переименованная: свойства запишутся чуть позже — подождать её
		this.collectionWait = name ? Date.now() + 4000 : 0;
		this.render();
		this.el.closest(".view-content")?.scrollTo?.({ top: 0 });
	}

	private render() {
		const q = norm(this.query.trim());
		const cols = collectionsOf(this.items);
		// коллекцию удалили или переименовали, пока она была открыта
		let col = this.collection ? (cols.find((c) => c.key === this.collection) ?? null) : null;
		if (this.collection && !col) {
			if (Date.now() < this.collectionWait) col = { key: this.collection, name: this.collectionName, items: [] };
			else this.collection = null;
		}
		const pool = col ? col.items : this.items;
		const counts = new Map<Filter, number>();
		for (const f of FILTERS) counts.set(f.id, pool.filter(f.test).length);
		const total = this.items.length;
		this.countEl.textContent = this.ready || total ? `${total} ${plural(total, ["карта", "карты", "карт"])}` : "Ищу карты…";
		this.renderNav(col);
		this.renderHome(!q && !col && this.filter === "all");
		this.renderChips(counts);
		this.renderFolders(col ? [] : cols, q);
		const test = FILTERS.find((f) => f.id === this.filter)!.test;
		const shown: Tile[] = [];
		for (const item of boardOrder(pool)) {
			const t = this.tiles.get(item.key)!;
			if (!test(item)) continue;
			t.hit = null;
			let found = "";
			if (q) {
				const inName = [item.title, item.note, ...item.entrances, ...(item.collections ?? [])].some((s) => norm(s).includes(q));
				if (!inName) {
					const m = item.texts.find((x) => norm(x.text).includes(q));
					if (!m) continue;
					t.hit = m.path;
					found = snippet(m.text, norm(m.text).indexOf(q), q.length);
				}
			}
			this.fillTile(t, found);
			shown.push(t);
		}
		// закреплённые — своим разделом сверху
		const pinned = shown.filter((t) => t.item.pinned);
		const rest = shown.filter((t) => !t.item.pinned);
		const kids: HTMLElement[] = [];
		if (pinned.length) {
			kids.push(this.sectionHead("Закреплённые"));
			kids.push(...pinned.map((t) => t.el));
			if (rest.length) kids.push(this.sectionHead(col ? "Остальные" : "Все карты"));
		}
		kids.push(...rest.map((t) => t.el));
		this.grid.replaceChildren(...kids);
		for (const t of shown) {
			if (this.observer) this.observer.observe(t.el);
			else this.draw(t);
		}
		this.empty.style.display = shown.length ? "none" : "";
		if (!shown.length) {
			if (!this.ready && !total) this.empty.textContent = "Ищу карты в заметках…";
			else if (q) this.empty.textContent = `Ничего не нашлось по «${this.query.trim()}»`;
			else if (col) this.empty.textContent = "В коллекции пока нет карт. «Добавить карты» — выбрать галочками.";
			else if (!total) this.empty.textContent = "Карт пока нет. «＋ Создать» → «Новая карта» — отдельное древо, а карту внутри заметки вставляет команда «Новая карта в заметке», а готовую — «Вставить карту…».";
			else this.empty.textContent = "Здесь пока пусто";
		}
	}

	// ── главный экран (0.8): «＋ Создать», «Продолжить», «Недавние» ──

	private toggleMenu(anchor: HTMLElement) {
		if (this.menuEl) return this.closeMenu();
		const d = this.el.ownerDocument;
		const m = d.createElement("div");
		m.className = "mappa-board-menu";
		m.setAttribute("role", "menu");
		const item = (label: string, note: string, cls: string, fn: () => void) => {
			const b = d.createElement("button");
			b.type = "button";
			b.className = `mappa-btn mappa-board-menu-item ${cls}`;
			b.setAttribute("role", "menuitem");
			const t = d.createElement("span");
			t.className = "mappa-board-menu-label";
			t.textContent = label;
			const n = d.createElement("span");
			n.className = "mappa-board-menu-note";
			n.textContent = note;
			b.append(t, n);
			b.setAttribute("aria-label", label);
			// выбор файла (импорт) открывается только в том же касании — действие сразу
			b.addEventListener("click", (e) => {
				e.stopPropagation();
				this.closeMenu();
				fn();
			});
			m.appendChild(b);
		};
		item("Новая карта", "Древо мыслей из списка", "mappa-board-new-map", () => this.host.onNew());
		if (this.host.onNewBoard) item("Новая доска", "Один холст для всего: деревья, схемы, заметки, картинки, текст", "mappa-board-board", () => this.host.onNewBoard?.());
		if (this.host.onNewSchema) item("Новая схема", "Узлы на своих местах, связи и области", "mappa-board-schema", () => this.host.onNewSchema?.());
		if (this.host.onImport) item("Импорт карты", "Из XMind, OPML или FreeMind", "mappa-board-import", () => this.host.onImport?.());
		const tools = anchor.parentElement!;
		tools.appendChild(m);
		anchor.setAttribute("aria-expanded", "true");
		this.menuEl = m;
		const away = (e: Event) => {
			if (!m.contains(e.target as Node) && e.target !== anchor) this.closeMenu();
		};
		// Esc с клавиатуры iPad — закрыть
		const esc = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			this.closeMenu();
		};
		d.addEventListener("pointerdown", away, true);
		d.addEventListener("keydown", esc, true);
		this.menuOff = () => {
			d.removeEventListener("pointerdown", away, true);
			d.removeEventListener("keydown", esc, true);
			anchor.setAttribute("aria-expanded", "false");
		};
	}

	private menuOff: (() => void) | null = null;

	private closeMenu() {
		this.menuEl?.remove();
		this.menuEl = null;
		this.menuOff?.();
		this.menuOff = null;
	}

	/** «Продолжить» — последняя открытая карта крупно; «Недавние» — ещё несколько рядом */
	private renderHome(show: boolean) {
		const d = this.el.ownerDocument;
		const byKey = new Map(this.items.map((i) => [i.key, i]));
		const recent = show ? (this.host.recent?.() ?? []).filter((r) => byKey.has(r.key)) : [];
		if (!recent.length) {
			this.home.replaceChildren();
			this.home.style.display = "none";
			return;
		}
		this.home.style.display = "";
		const kids: HTMLElement[] = [];
		const used = new Set<string>();
		const tileFor = (kind: "hero" | "recent", item: BoardItem, at: number): Tile => {
			const key = `${kind}|${item.key}`;
			used.add(key);
			let t = this.extra.get(key);
			if (!t) {
				t = this.makeTile(item);
				t.el.dataset.key = key;
				t.el.classList.add(kind === "hero" ? "mappa-tile-hero" : "mappa-tile-recent");
				this.extra.set(key, t);
			}
			t.item = item;
			t.hit = null;
			this.fillTile(t, "");
			t.meta.textContent = `${openedAt(at)} · ${t.meta.textContent}`;
			return t;
		};
		const first = recent[0];
		const hero = tileFor("hero", byKey.get(first.key)!, first.at);
		if (!hero.el.querySelector(".mappa-tile-go")) {
			const go = d.createElement("span");
			go.className = "mappa-btn mod-cta mappa-tile-go";
			go.textContent = "Продолжить";
			go.setAttribute("aria-hidden", "true");
			hero.el.querySelector(".mappa-tile-body")?.appendChild(go);
		}
		hero.el.setAttribute("aria-label", `Продолжить: «${hero.item.title}»`);
		kids.push(this.sectionHead("Продолжить"), hero.el);
		const rest = recent.slice(1, 1 + RECENT_MAX);
		if (rest.length) {
			const row = d.createElement("div");
			row.className = "mappa-board-recent";
			for (const r of rest) row.appendChild(tileFor("recent", byKey.get(r.key)!, r.at).el);
			kids.push(this.sectionHead("Недавние"), row);
		}
		this.home.replaceChildren(...kids);
		for (const [key, t] of this.extra) {
			if (used.has(key)) {
				if (this.observer) this.observer.observe(t.el);
				else this.draw(t);
				continue;
			}
			this.observer?.unobserve(t.el);
			t.canvas?.destroy();
			this.extra.delete(key);
		}
	}

	private sectionHead(text: string): HTMLElement {
		const h = this.el.ownerDocument.createElement("div");
		h.className = "mappa-board-section";
		h.textContent = text;
		return h;
	}

	/** шапка открытой коллекции: «← Все карты», имя, действия */
	private renderNav(col: Collection | null) {
		const d = this.el.ownerDocument;
		this.nav.replaceChildren();
		this.nav.style.display = col ? "" : "none";
		this.head.classList.toggle("is-collection", !!col);
		if (!col) return;
		const btn = (text: string, cls: string, fn: () => void) => {
			const b = d.createElement("button");
			b.type = "button";
			b.className = `mappa-btn ${cls}`;
			b.textContent = text;
			b.addEventListener("click", fn);
			return b;
		};
		this.nav.appendChild(btn("← Все карты", "mappa-board-back", () => this.openCollection(null)));
		const title = d.createElement("h2");
		title.className = "mappa-board-colname";
		title.textContent = col.name;
		const cnt = d.createElement("div");
		cnt.className = "mappa-board-colcount";
		cnt.textContent = `${col.items.length} ${plural(col.items.length, ["карта", "карты", "карт"])}`;
		const mid = d.createElement("div");
		mid.className = "mappa-board-colhead";
		mid.append(title, cnt);
		this.nav.appendChild(mid);
		const acts = d.createElement("div");
		acts.className = "mappa-board-colacts";
		if (this.host.onCollectionAdd) acts.appendChild(btn("Добавить карты", "mod-cta", () => this.host.onCollectionAdd!(col.name)));
		if (this.host.onCollectionRename) acts.appendChild(btn("Переименовать", "", () => this.host.onCollectionRename!(col.name)));
		if (this.host.onCollectionDelete) acts.appendChild(btn("Удалить коллекцию", "mod-warning", () => this.host.onCollectionDelete!(col.name)));
		this.nav.appendChild(acts);
	}

	/** ряд папок: коллекции и «＋ Коллекция»; при поиске — только подходящие по имени */
	private renderFolders(cols: Collection[], q: string) {
		const d = this.el.ownerDocument;
		this.folders.replaceChildren();
		const list = q ? cols.filter((c) => norm(c.name).includes(q)) : cols;
		const showNew = !q && !this.collection && !!this.host.onNewCollection && this.items.length > 0;
		this.folders.style.display = list.length || showNew ? "" : "none";
		if (list.length || showNew) {
			const h = this.sectionHead("Коллекции");
			this.folders.appendChild(h);
		}
		const row = d.createElement("div");
		row.className = "mappa-folders-row";
		for (const c of list) row.appendChild(this.folderTile(c));
		if (showNew) {
			const b = d.createElement("button");
			b.type = "button";
			b.className = "mappa-folder is-new";
			b.setAttribute("aria-label", "Новая коллекция");
			const tab = d.createElement("span");
			tab.className = "mappa-folder-tab";
			const body = d.createElement("span");
			body.className = "mappa-folder-body";
			const plus = d.createElement("span");
			plus.className = "mappa-folder-plus";
			plus.textContent = "＋";
			const name = d.createElement("span");
			name.className = "mappa-folder-name";
			name.textContent = "Коллекция";
			body.append(plus, name);
			b.append(tab, body);
			b.addEventListener("click", () => this.host.onNewCollection?.());
			row.appendChild(b);
		}
		this.folders.appendChild(row);
	}

	private folderTile(c: Collection): HTMLElement {
		const d = this.el.ownerDocument;
		const b = d.createElement("button");
		b.type = "button";
		b.className = "mappa-folder";
		b.dataset.key = c.key;
		b.setAttribute("aria-label", `Коллекция «${c.name}» · ${c.items.length}`);
		const tab = d.createElement("span");
		tab.className = "mappa-folder-tab";
		const body = d.createElement("span");
		body.className = "mappa-folder-body";
		// три первые карты — стопкой: обложки или названия
		const stack = d.createElement("span");
		stack.className = "mappa-folder-stack";
		for (const i of boardOrder(c.items).slice(0, 3)) {
			const card = d.createElement("span");
			card.className = "mappa-folder-card";
			if (i.cover) {
				const img = d.createElement("img");
				img.src = i.cover;
				img.alt = "";
				img.draggable = false;
				card.appendChild(img);
			} else card.textContent = i.title;
			stack.appendChild(card);
		}
		const name = d.createElement("span");
		name.className = "mappa-folder-name";
		name.textContent = c.name;
		const cnt = d.createElement("span");
		cnt.className = "mappa-folder-count";
		cnt.textContent = `${c.items.length} ${plural(c.items.length, ["карта", "карты", "карт"])}`;
		body.append(stack, name, cnt);
		b.append(tab, body);
		b.addEventListener("click", () => this.openCollection(c.name));
		return b;
	}

	private renderChips(counts: Map<Filter, number>) {
		const d = this.el.ownerDocument;
		this.chips.replaceChildren();
		for (const f of FILTERS) {
			const n = counts.get(f.id) ?? 0;
			if (f.id !== "all" && n === 0 && this.filter !== f.id) continue;
			const b = d.createElement("button");
			b.type = "button";
			b.className = "mappa-chip" + (this.filter === f.id ? " is-active" : "");
			b.setAttribute("aria-pressed", String(this.filter === f.id));
			b.textContent = f.label;
			const c = d.createElement("span");
			c.className = "mappa-chip-count";
			c.textContent = String(n);
			b.appendChild(c);
			b.addEventListener("click", () => {
				this.filter = f.id;
				this.render();
			});
			this.chips.appendChild(b);
		}
		this.chips.style.display = this.items.length ? "" : "none";
	}

	// ── миниатюра ──

	private makeTile(item: BoardItem): Tile {
		const d = this.el.ownerDocument;
		const el = d.createElement("div");
		el.className = "mappa-tile";
		el.dataset.key = item.key;
		el.tabIndex = 0;
		el.setAttribute("role", "button");
		const thumb = d.createElement("div");
		thumb.className = "mappa-tile-thumb";
		const body = d.createElement("div");
		body.className = "mappa-tile-body";
		const title = d.createElement("div");
		title.className = "mappa-tile-title";
		const from = d.createElement("div");
		from.className = "mappa-tile-from";
		const found = d.createElement("div");
		found.className = "mappa-tile-found";
		const meta = d.createElement("div");
		meta.className = "mappa-tile-meta";
		body.append(title, from, found, meta);
		const pin = d.createElement("span");
		pin.className = "mappa-tile-pin";
		pin.setAttribute("aria-label", "Закреплена наверху");
		pin.title = "Закреплена наверху";
		el.append(thumb, body, pin);
		const t: Tile = { item, el, thumb, title, from, found, meta, drawn: null, canvas: null, hit: null, coverDrawn: null, pin };
		this.bindTile(t);
		return t;
	}

	private fillTile(t: Tile, found: string) {
		const i = t.item;
		t.title.textContent = i.title;
		t.el.setAttribute("aria-label", `${kindName(i.kind)} «${i.title}»`);
		t.el.classList.toggle("is-schema", isSchema(i));
		t.from.replaceChildren();
		t.from.style.display = "";
		if (i.entrances.length) {
			t.from.appendChild(doorIcon(this.el.ownerDocument, 11));
			t.from.appendChild(this.el.ownerDocument.createTextNode(` из ${i.entrances.map((e) => `«${e}»`).join(", ")}`));
		} else if (!i.standalone) {
			t.from.textContent = `в заметке «${i.note}»`;
		} else if (i.note !== i.title) {
			t.from.textContent = `заметка «${i.note}»`;
		} else t.from.style.display = "none";
		t.found.textContent = found ? `нашлось: ${found}` : "";
		t.found.style.display = found ? "" : "none";
		t.el.classList.toggle("is-pinned", !!i.pinned);
		t.pin.style.display = i.pinned ? "" : "none";
		const parts =
			i.kind === "board"
				? ["доска", `${i.count} ${plural(i.count, ["элемент", "элемента", "элементов"])}`]
				: isSchema(i)
					? ["схема", `${i.count} ${plural(i.count, ["узел", "узла", "узлов"])}`]
					: [`${i.count} ${plural(i.count, ["мысль", "мысли", "мыслей"])}`];
		if (i.doors) parts.push(`${i.doors} ${plural(i.doors, ["дверь", "двери", "дверей"])}`);
		parts.push(shortDate(i.mtime));
		t.meta.textContent = parts.join(" · ");
		const sig = this.sigOf(i);
		if (t.drawn !== null && t.drawn !== sig && this.isVisible(t.el)) this.draw(t);
	}

	private sigOf(i: BoardItem): string {
		// у схемы и запомненный вид: сменил линзу в правке — миниатюра перерисуется
		const view = isSchema(i) ? JSON.stringify(this.host.schemaView?.(i) ?? null) : "";
		return `${i.kind ?? "map"}\n${i.cover ?? ""}\n${i.heading}\n${view}\n${i.src.join("\n")}`;
	}

	private isVisible(el: HTMLElement): boolean {
		if (!el.isConnected) return false;
		const r = el.getBoundingClientRect();
		const h = el.ownerDocument.defaultView?.innerHeight ?? 1000;
		return r.bottom > -300 && r.top < h + 300;
	}

	/** нарисовать миниатюру (или перерисовать, если карта поменялась) */
	private draw(t: Tile) {
		if (this.destroyed) return;
		const sig = this.sigOf(t.item);
		if (t.drawn === sig && (t.canvas || t.coverDrawn)) return;
		const item = t.item;
		// своя обложка — картинкой вместо миниатюры
		if (item.cover) {
			if (t.coverDrawn !== item.cover) {
				t.canvas?.destroy();
				t.canvas = null;
				t.thumb.replaceChildren();
				const img = this.el.ownerDocument.createElement("img");
				img.className = "mappa-tile-cover";
				img.alt = "";
				img.draggable = false;
				img.src = item.cover;
				t.thumb.appendChild(img);
				t.thumb.classList.add("has-cover");
				t.coverDrawn = item.cover;
			}
			t.drawn = sig;
			return;
		}
		if (t.coverDrawn) {
			t.thumb.replaceChildren();
			t.thumb.classList.remove("has-cover");
			t.coverDrawn = null;
		}
		const doc: MapDoc = parseList(item.src, { title: item.heading, defaultUseTab: this.host.useTab ?? true, kind: item.kind });
		// карта стала схемой или наоборот — холст другой
		if (t.canvas && (t.canvas instanceof SchemaCanvas) !== isPlaced(doc.kind)) {
			t.canvas.destroy();
			t.canvas.stage.remove();
			t.canvas = null;
		}
		if (!t.canvas) {
			const opts = {
				interactive: false,
				linkExists: this.host.linkExists ? (x: string) => this.host.linkExists!(t.item, x) : undefined,
				doorOf: this.host.doorOf ? (x: string) => this.host.doorOf!(t.item, x) : undefined,
				sourceOf: this.host.sourceOf ? (l: SourceLink) => this.host.sourceOf!(t.item, l) : undefined,
				prefs: this.host.schemaView ? () => this.host.schemaView!(t.item) : undefined,
			};
			t.canvas = isPlaced(doc.kind) ? new SchemaCanvas(t.thumb, opts) : new MapCanvas(t.thumb, opts);
		}
		if (!t.canvas.setDoc(doc)) return;
		t.drawn = sig;
		this.fitThumb(t);
		t.canvas.afterFonts(() => {
			if (this.destroyed || !t.canvas) return;
			t.canvas.relayout();
			this.fitThumb(t);
		});
	}

	/** карта целиком в окошке миниатюры, посередине */
	private fitThumb(t: Tile) {
		const c = t.canvas;
		if (!c) return;
		const w = t.thumb.clientWidth;
		const h = t.thumb.clientHeight;
		if (!w || !h || !c.width || !c.height) return;
		const pad = 6;
		const s = Math.min(0.8, (w - pad * 2) / c.width, (h - pad * 2) / c.height);
		const x = (w - c.width * s) / 2;
		const y = (h - c.height * s) / 2;
		c.stage.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
	}

	// ── касания: коснулся — открыть, подержал — меню ──

	private bindTile(t: Tile) {
		let timer: number | null = null;
		let start: { x: number; y: number } | null = null;
		let pressedAt = 0;
		const cancel = () => {
			if (timer !== null) window.clearTimeout(timer);
			timer = null;
			start = null;
			t.el.classList.remove("is-pressed");
		};
		t.el.addEventListener("pointerdown", (e) => {
			if (e.pointerType === "mouse" && e.button !== 0) return;
			cancel();
			start = { x: e.clientX, y: e.clientY };
			t.el.classList.add("is-pressed");
			if (!this.host.onMenu) return;
			timer = window.setTimeout(() => {
				timer = null;
				t.el.classList.remove("is-pressed");
				if (Date.now() - pressedAt < 800) return;
				pressedAt = Date.now();
				this.host.onMenu?.(t.item, start ?? { x: e.clientX, y: e.clientY }, this.currentCollection());
			}, LONG_PRESS);
		});
		t.el.addEventListener("pointermove", (e) => {
			if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
		});
		t.el.addEventListener("pointerup", () => {
			if (timer !== null) window.clearTimeout(timer);
			timer = null;
			t.el.classList.remove("is-pressed");
		});
		t.el.addEventListener("pointercancel", cancel);
		t.el.addEventListener("pointerleave", cancel);
		t.el.addEventListener("click", (e) => {
			e.preventDefault();
			// после долгого касания отпущенный палец не открывает карту
			if (Date.now() - pressedAt < 800) return;
			this.host.onOpen(t.item, t.hit);
		});
		t.el.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				this.host.onOpen(t.item, t.hit);
			}
		});
		t.el.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			if (timer !== null) window.clearTimeout(timer);
			timer = null;
			if (!this.host.onMenu || Date.now() - pressedAt < 800) return;
			pressedAt = Date.now();
			this.host.onMenu(t.item, { x: e.clientX, y: e.clientY }, this.currentCollection());
		});
	}
}
