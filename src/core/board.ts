// Дашборд «Карты»: все карты хранилища миниатюрами, свежие сверху, поиск по картам и мыслям,
// «Новая карта». Деревья, ветви (деревья, в которые ведут двери) и карты внутри заметок.
// Модуль не знает про Obsidian: карты приходят списком BoardItem, действия — через BoardHost.

import { MapDoc } from "./model";
import { parseList } from "./parse";
import { DoorInfo, MapCanvas, doorIcon } from "./render";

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
}

export interface BoardHost {
	/** открыть карту; selectPath — мысль, найденная поиском */
	onOpen(item: BoardItem, selectPath: number[] | null): void;
	onNew(): void;
	/** «Импорт карты»: XMind, OPML, FreeMind из «Файлов» */
	onImport?(): void;
	/** долгое касание миниатюры */
	onMenu?(item: BoardItem, at: { x: number; y: number }): void;
	doorOf?(item: BoardItem, target: string): DoorInfo | null;
	linkExists?(item: BoardItem, target: string): boolean;
	useTab?: boolean;
}

type Filter = "all" | "trees" | "branches" | "notes";

const FILTERS: { id: Filter; label: string; test: (i: BoardItem) => boolean }[] = [
	{ id: "all", label: "Все", test: () => true },
	{ id: "trees", label: "Деревья", test: (i) => i.standalone && i.entrances.length === 0 },
	{ id: "branches", label: "Ветви", test: (i) => i.standalone && i.entrances.length > 0 },
	{ id: "notes", label: "В заметках", test: (i) => !i.standalone },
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
	canvas: MapCanvas | null;
	/** что нашлось поиском: мысль, которую выбрать при открытии */
	hit: number[] | null;
}

export class MapsBoard {
	readonly el: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly countEl: HTMLElement;
	private readonly search: HTMLInputElement;
	private readonly chips: HTMLElement;
	private readonly empty: HTMLElement;
	private items: BoardItem[] = [];
	private ready = false;
	private tiles = new Map<string, Tile>();
	private filter: Filter = "all";
	private query = "";
	private observer: IntersectionObserver | null = null;
	private resize: ResizeObserver | null = null;
	private destroyed = false;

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
		const add = mk("button", "mappa-btn mod-cta mappa-board-new", "Новая карта");
		add.type = "button";
		add.addEventListener("click", () => this.host.onNew());
		tools.appendChild(add);
		if (this.host.onImport) {
			const imp = mk("button", "mappa-btn mappa-board-import", "Импорт карты");
			imp.type = "button";
			imp.title = "Карта из XMind, OPML или FreeMind";
			// выбор файла открывается только в том же касании — сразу, без задержек
			imp.addEventListener("click", () => this.host.onImport?.());
			tools.appendChild(imp);
		}
		inner.appendChild(tools);

		this.chips = mk("div", "mappa-board-chips");
		inner.appendChild(this.chips);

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
						const t = key ? this.tiles.get(key) : null;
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
		for (const t of this.tiles.values()) {
			if (!t.canvas) continue;
			t.drawn = null;
			if (this.isVisible(t.el)) this.draw(t);
		}
	}

	destroy() {
		this.destroyed = true;
		this.observer?.disconnect();
		this.resize?.disconnect();
		this.el.remove();
	}

	// ── список ──

	private render() {
		const q = norm(this.query.trim());
		const counts = new Map<Filter, number>();
		for (const f of FILTERS) counts.set(f.id, this.items.filter(f.test).length);
		const total = this.items.length;
		this.countEl.textContent = this.ready || total ? `${total} ${plural(total, ["карта", "карты", "карт"])}` : "Ищу карты…";
		this.renderChips(counts);
		const test = FILTERS.find((f) => f.id === this.filter)!.test;
		const shown: Tile[] = [];
		const sorted = [...this.items].sort((a, b) => b.mtime - a.mtime);
		for (const item of sorted) {
			const t = this.tiles.get(item.key)!;
			if (!test(item)) continue;
			t.hit = null;
			let found = "";
			if (q) {
				const inName = [item.title, item.note, ...item.entrances].some((s) => norm(s).includes(q));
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
		this.grid.replaceChildren(...shown.map((t) => t.el));
		for (const t of shown) {
			if (this.observer) this.observer.observe(t.el);
			else this.draw(t);
		}
		this.empty.style.display = shown.length ? "none" : "";
		if (!shown.length) {
			if (!this.ready && !total) this.empty.textContent = "Ищу карты в заметках…";
			else if (q) this.empty.textContent = `Ничего не нашлось по «${this.query.trim()}»`;
			else if (!total) this.empty.textContent = "Карт пока нет. «Новая карта» — отдельное древо, а карту внутри заметки вставляет команда «Вставить карту в заметку».";
			else this.empty.textContent = "Здесь пока пусто";
		}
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
		el.append(thumb, body);
		const t: Tile = { item, el, thumb, title, from, found, meta, drawn: null, canvas: null, hit: null };
		this.bindTile(t);
		return t;
	}

	private fillTile(t: Tile, found: string) {
		const i = t.item;
		t.title.textContent = i.title;
		t.el.setAttribute("aria-label", `Карта «${i.title}»`);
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
		const parts = [`${i.count} ${plural(i.count, ["мысль", "мысли", "мыслей"])}`];
		if (i.doors) parts.push(`${i.doors} ${plural(i.doors, ["дверь", "двери", "дверей"])}`);
		parts.push(shortDate(i.mtime));
		t.meta.textContent = parts.join(" · ");
		const sig = this.sigOf(i);
		if (t.drawn !== null && t.drawn !== sig && this.isVisible(t.el)) this.draw(t);
	}

	private sigOf(i: BoardItem): string {
		return `${i.heading}\n${i.src.join("\n")}`;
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
		if (t.drawn === sig && t.canvas) return;
		const item = t.item;
		const doc: MapDoc = parseList(item.src, { title: item.heading, defaultUseTab: this.host.useTab ?? true });
		if (!t.canvas) {
			t.canvas = new MapCanvas(t.thumb, {
				interactive: false,
				linkExists: this.host.linkExists ? (x) => this.host.linkExists!(t.item, x) : undefined,
				doorOf: this.host.doorOf ? (x) => this.host.doorOf!(t.item, x) : undefined,
			});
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
				this.host.onMenu?.(t.item, start ?? { x: e.clientX, y: e.clientY });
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
			this.host.onMenu(t.item, { x: e.clientX, y: e.clientY });
		});
	}
}
