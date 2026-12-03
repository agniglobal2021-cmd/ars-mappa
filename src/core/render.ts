// Отрисовка карты: карточки — блоки HTML поверх одного SVG с плавными ветками.
// Холст ничего не знает об Obsidian: его используют и вклейка в заметке, и правка во весь экран.

import { Dir, Fork, Look, StyleDef, Tone, effectiveStyles, resolveLook } from "./deco";
import { glyph } from "./icons";
import { InlineContext, renderInline, wikilinksOf } from "./inline";
import { BACK, LNode, colIndent, layoutMap } from "./layout";
import { MapDoc, MapNode } from "./model";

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
	/** открытые задачи у карточек — по ветке (id карточки → число) */
	taskCounts?: (doc: MapDoc) => Map<number, number>;
	/** холст снова на экране, а пересборка ждёт: сделать её самому (с привязкой вида), иначе холст пересоберётся сам */
	onShown?: () => void;
}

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

/** первая ссылка мысли, которая ведёт в отдельное древо */
export function doorOfText(text: string, doorOf: CanvasOptions["doorOf"]): { target: string; info: DoorInfo } | null {
	if (!doorOf) return null;
	for (const l of wikilinksOf(text)) {
		const info = doorOf(l.target);
		if (info) return { target: l.target, info };
	}
	return null;
}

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
}

/** цвет палитры как переменная CSS */
export function toneVar(t: Tone): string {
	return `var(--mappa-t-${t})`;
}

const SIZE_SCALE: Record<string, number> = { small: 0.85, big: 1.25, title: 1.6 };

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
	/** открытые задачи по веткам — считаются при пересборке */
	private counts: Map<number, number> | null = null;
	/** пересборка не удалась: холст был скрыт (вкладка в фоне) и мерить было нечего; сделать, когда он появится */
	private stale = false;
	/** документ, по которому построены нынешние карточки */
	private builtDoc: MapDoc | null = null;
	private watcher: ResizeObserver | null = null;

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
		const was = { entries: this.entries, root: this.rootLn, styles: this.styles, counts: this.counts };
		const keepOld = was.entries.size > 0 && this.builtDoc === doc;
		this.entries = new Map();
		this.rootLn = null;
		let done = false;
		let failure: unknown = null;
		try {
			done = this.build(doc);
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
			this.counts = was.counts;
		} else {
			// откатываться не к чему (первая сборка или другой документ): старое убираем, чтобы чужие линии не торчали
			for (const e of was.entries.values()) {
				e.el.remove();
				e.areaEl?.remove();
			}
			this.svg.replaceChildren();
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
		this.builtDoc = null;
		this.stale = false;
	}

	/** построить карточки по документу и разложить */
	private build(doc: MapDoc): boolean {
		this.styles = effectiveStyles(doc.styles);
		this.counts = this.opts.taskCounts?.(doc) ?? null;
		const make = (node: MapNode, inherited: { branch: string; line: Entry["line"]; fork: Fork }): LNode => {
			const el = this.stage.ownerDocument.createElement("div");
			this.stage.appendChild(el);
			const look = this.lookOf(node);
			// цвет и узор линии — у ветки и всего, что на ней, пока глубже не задали свои.
			// Цвет карточки первого уровня красит и её ветку: красная карточка на охристой ветке пестрит
			const own = look.lineColor && look.lineColor !== "branch" ? toneVar(look.lineColor) : "";
			const firstTone = node.depth === 1 && look.color && !node.isNote ? toneVar(look.color) : "";
			const branch = own || firstTone || inherited.branch || branchColor(node);
			const line = { pattern: look.linePattern ?? inherited.line.pattern, width: look.lineWidth ?? inherited.line.width };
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
				free: !!node.free && !!node.parent?.isRoot,
				cx: 0,
				cy: 0,
				x: 0,
				y: 0,
				side: 0,
				area: node.deco.area && !node.isNote ? { label: !!node.deco.area.label } : null,
			};
			const entry: Entry = { node, el, ln, branch: node.isRoot ? "var(--mappa-ink)" : branch, line, fork };
			this.entries.set(node.id, entry);
			this.fill(el, node);
			// у центра цвет ветки свой у каждой ветки первого уровня, если центр не задал общий
			const next = { branch: node.isRoot ? own : branch, line, fork };
			// пояснения висят под карточкой; свёрнутые — значком «i»
			const notes = node.children.filter((c) => c.isNote && c.deco.note !== "folded");
			if (notes.length) ln.notes = notes.map((c) => make(c, next));
			if (!node.collapsed) ln.children = node.children.filter((c) => !c.isNote).map((c) => make(c, next));
			return ln;
		};
		this.rootLn = make(doc.root, { branch: "", line: {}, fork: "curve" });
		return this.relayout();
	}

	/** как выглядит мысль: стиль и своё оформление */
	/** открытые задачи ветки этой карточки */
	taskCountOf(id: number): number {
		return this.counts?.get(id) ?? 0;
	}

	lookOf(node: MapNode): Look {
		return resolveLook(node.deco, this.styles);
	}

	private fill(el: HTMLElement, node: MapNode) {
		const depth = node.depth;
		el.className = "mappa-node " + (depth === 0 ? "is-root" : depth === 1 ? "is-l1" : "is-deep");
		el.dataset.id = String(node.id);
		el.dataset.depth = String(depth);
		const entry = this.entries.get(node.id);
		el.style.setProperty("--mappa-branch", entry?.branch || branchColor(node));
		const look = this.lookOf(node);
		this.applyLook(el, look, node);
		if (depth === 0 && this.doc?.virtual) el.classList.add("is-virtual");
		if (node.task !== null) el.classList.add("is-task");
		if (node.task !== null && node.task !== " ") el.classList.add("is-done");
		if (node.children.length) el.classList.add("has-children");
		if (node.collapsed && node.children.length) el.classList.add("is-collapsed");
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
		if (look.icon) {
			const g = glyph(d, look.icon, 16);
			if (g) {
				const ic = d.createElement("span");
				ic.className = "mappa-icon";
				ic.dataset.icon = look.icon;
				ic.appendChild(g);
				el.appendChild(ic);
			}
		}
		const t = d.createElement("span");
		t.className = "mappa-text";
		const text = depth === 0 && this.doc?.virtual ? this.doc.title : node.text;
		if (text.trim()) renderInline(t, text, this.opts);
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
		delete el.dataset.door;
		const door = depth > 0 && !node.isNote ? doorOfText(node.text, this.opts.doorOf) : null;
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
		// открытые задачи ветки — счётчик в углу карточки
		const tasks = node.isNote ? 0 : (this.counts?.get(node.id) ?? 0);
		if (tasks > 0) {
			const b = d.createElement("span");
			b.className = "mappa-tasks";
			b.textContent = String(tasks);
			const label = `Открытых задач в ветке: ${tasks}`;
			b.setAttribute("aria-label", label);
			b.title = label;
			el.appendChild(b);
		}
		const branches = node.children.filter((c) => !c.isNote);
		if (depth > 0 && branches.length && (this.opts.interactive || node.collapsed)) {
			const f = d.createElement("span");
			f.className = "mappa-fold";
			f.textContent = node.collapsed ? `+${node.countDescendants()}` : "−";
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
		e.ln.free = !!node.free && !!node.parent?.isRoot;
		this.markSide(e);
	}

	/** сторона, откуда к карточке приходит линия: там цветная кромка; пояснения — продолжение блока */
	private markSide(e: Entry) {
		// пояснение отмечает его карточка: у них общий блок
		if (e.node.isNote) {
			const host = e.node.parent ? this.entries.get(e.node.parent.id) : undefined;
			if (host) this.markSide(host);
			return;
		}
		// кромка — где приходит линия (у свободного блока линии нет); data-dir — куда растут ветки
		const dir = e.node.isRoot ? null : e.ln.dir ?? null;
		const side = e.ln.free ? null : dir;
		const mark = (el: HTMLElement) => {
			if (side) el.dataset.side = side === "column" ? "right" : side;
			else delete el.dataset.side;
			if (dir) el.dataset.dir = dir;
			else delete el.dataset.dir;
		};
		mark(e.el);
		e.el.classList.toggle("is-free", !!e.ln.free);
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

	/** заново разложить; measure — заново измерить карточки. false — холст скрыт и мерить нечего */
	relayout(measure = true): boolean {
		if (!this.rootLn) return false;
		if (measure) {
			const fs = parseFloat(getComputedStyle(this.stage).fontSize);
			this.unit = isFinite(fs) && fs > 0 ? fs : 16;
			let visible = false;
			// мерить без растяжки до ширины блока
			for (const e of this.entries.values()) {
				e.el.style.width = "";
				e.el.style.maxWidth = "";
			}
			for (const e of this.entries.values()) {
				e.ln.w = e.el.offsetWidth;
				e.ln.h = e.el.offsetHeight;
				e.natW = e.ln.w;
				if (e.ln.w > 0) visible = true;
			}
			if (!visible) {
				// холст скрыт: на экране остаётся как было, а когда он появится — пересобрать
				this.stale = true;
				return false;
			}
		}
		const opts = { unit: this.unit, padding: Math.round(this.unit * 1.25) };
		let res = layoutMap(this.rootLn, opts);
		// карточка или пояснение растянуты до ширины блока: текст мог лечь в меньше строк — перемерить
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
			res = layoutMap(this.rootLn, opts);
			for (const e of this.entries.values()) this.stretch(e);
		}
		this.width = res.width;
		this.height = res.height;
		this.originX = res.originX;
		this.originY = res.originY;
		for (const e of this.entries.values()) {
			e.el.style.left = `${e.ln.x}px`;
			e.el.style.top = `${e.ln.y}px`;
			this.markSide(e);
		}
		this.stage.style.width = `${this.width}px`;
		this.stage.style.height = `${this.height}px`;
		this.drawAreas();
		this.drawLinks();
		this.applyFocus();
		return true;
	}

	/** ширина карточки — ширина её блока с пояснениями; true — растянута */
	private stretch(e: Entry): boolean {
		const wide = e.natW !== undefined && e.ln.w > e.natW + 0.5;
		const want = wide ? `${e.ln.w}px` : "";
		if (e.el.style.width !== want) {
			e.el.style.width = want;
			e.el.style.maxWidth = wide ? "none" : "";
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

	private drawLinks() {
		while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
		this.svg.setAttribute("width", String(this.width));
		this.svg.setAttribute("height", String(this.height));
		this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
		for (const e of this.entries.values()) {
			const kids = e.ln.children.filter((c) => !c.free);
			if (!kids.length) continue;
			const groups = new Map<Dir, LNode[]>();
			for (const c of kids) {
				if (c.pos) {
					this.drawManual(e, c);
					continue;
				}
				const g = groups.get(c.dir!) ?? [];
				g.push(c);
				groups.set(c.dir!, g);
			}
			for (const [dir, list] of groups) {
				if (dir === "column") this.drawColumn(e, list);
				else this.drawFork(e, dir, list);
			}
		}
	}

	/** вид линии: цвет, толщина (от глубины родителя и своей), узор */
	private stroke(parentDepth: number, color: string, line: Entry["line"]): { style: string; pattern?: string } {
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
		const path = this.svg.ownerDocument.createElementNS(SVG_NS, "path");
		path.setAttribute("d", d.toString());
		path.setAttribute("style", s.style);
		if (s.pattern) path.dataset.pattern = s.pattern;
		path.dataset.ids = ids.join(",");
		if (cls) path.classList.add(cls);
		this.svg.appendChild(path);
	}

	/** развилка вправо, влево, вниз или вверх: из середины стороны блока родителя к блокам веток */
	private drawFork(e: Entry, dir: Exclude<Dir, "column">, kids: LNode[]) {
		const p = e.ln;
		const F = frame(dir, blockRect(p));
		const u = this.unit;
		const fork = e.fork;
		let eV = F.e;
		if (dir === "down") {
			// под карточкой столбик — ряд вниз стоит правее, и линия выходит правее столбика
			const col = p.children.filter((c) => !c.free && !c.pos && c.dir === "column");
			if (col.length) {
				const right = Math.max(...col.map((c) => subtreeRight(c)));
				const pb = blockRect(p);
				eV = Math.min(pb.x1 - u * 0.6, Math.max(pb.cx, right + u * 0.7));
			}
		}
		const ents = kids.map((c) => ({ c, ...F.at(blockRect(c)) })).sort((a, b) => a.v - b.v);
		if (fork === "curve" || fork === "straight" || (ents.length === 1 && fork === "brace")) {
			for (const x of ents) {
				const P = new Path(F.xy).M(0, eV);
				if (fork === "straight") P.L(x.u, x.v);
				else P.C(x.u / 2, eV, x.u / 2, x.v, x.u, x.v);
				this.addPath(P, this.kidStroke(p, x.c), [x.c.id]);
			}
			return;
		}
		const t = Math.max(2, Math.min(...ents.map((x) => x.u))) * 0.45;
		if (ents.length === 1) {
			// одна ветка: уступ одной линией её цветом
			const x = ents[0];
			const dv = x.v - eV;
			const P = new Path(F.xy).M(0, eV);
			if (Math.abs(dv) < 1) P.L(x.u, x.v);
			else {
				const r = fork === "round" ? Math.min(u * 0.5, Math.abs(dv) / 2, t) : 0;
				const sg = Math.sign(dv);
				P.L(t - r, eV).Q(t, eV, t, eV + sg * r).L(t, x.v - sg * r).Q(t, x.v, t + r, x.v).L(x.u, x.v);
			}
			this.addPath(P, this.kidStroke(p, x.c), [x.c.id]);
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
			this.addPath(P, this.trunkStroke(e), ids, "mappa-trunk");
			for (const x of ents) this.addPath(new Path(F.xy).M(t + w + u * 0.2, x.v).L(x.u, x.v), this.kidStroke(p, x.c), [x.c.id]);
			return;
		}
		// уступом: короткая линия из родителя, общий ствол, от ствола к каждой ветке
		const vTop = Math.min(v0, eV);
		const vBot = Math.max(v1, eV);
		const r = fork === "round" ? Math.min(u * 0.5, t * 0.9, (vBot - vTop) / 2) : 0;
		const topIsParent = eV <= v0 + 0.5;
		const botIsParent = eV >= v1 - 0.5;
		const P = new Path(F.xy);
		if (topIsParent) P.M(0, eV).L(t - r, eV).Q(t, eV, t, eV + r);
		else P.M(t + r, vTop).Q(t, vTop, t, vTop + r);
		if (botIsParent) P.L(t, eV - r).Q(t, eV, t - r, eV).L(0, eV);
		else P.L(t, vBot - r).Q(t, vBot, t + r, vBot);
		if (!topIsParent && !botIsParent) P.M(0, eV).L(t, eV);
		this.addPath(P, this.trunkStroke(e), ids, "mappa-trunk");
		ents.forEach((x, i) => {
			let from = t;
			if (Math.abs(x.v - eV) < 0.5 && (topIsParent || botIsParent)) from = t - r;
			else if ((i === 0 && !topIsParent) || (i === ents.length - 1 && !botIsParent)) from = t + r;
			this.addPath(new Path(F.xy).M(from, x.v).L(x.u, x.v), this.kidStroke(p, x.c), [x.c.id]);
		});
	}

	/** «столбиком»: ствол из-под карточки у её левого края, от него — к каждой ветке */
	private drawColumn(e: Entry, kids: LNode[]) {
		const p = e.ln;
		const pb = blockRect(p);
		const tx = pb.x0 + colIndent(this.unit) / 2;
		const ents = kids.map((c) => ({ c, b: blockRect(c) })).sort((a, b) => a.b.cy - b.b.cy);
		const last = ents[ents.length - 1];
		const round = e.fork === "round" || e.fork === "curve";
		const r = round ? Math.min(this.unit * 0.5, (last.b.cy - pb.y1) / 2) : 0;
		const xy = (x: number, y: number): [number, number] => [x, y];
		if (ents.length === 1) {
			const P = new Path(xy).M(tx, pb.y1).L(tx, last.b.cy - r).Q(tx, last.b.cy, tx + r, last.b.cy).L(last.b.x0, last.b.cy);
			this.addPath(P, this.kidStroke(p, last.c), [last.c.id]);
			return;
		}
		const P = new Path(xy).M(tx, pb.y1).L(tx, last.b.cy - r).Q(tx, last.b.cy, tx + r, last.b.cy);
		this.addPath(P, this.trunkStroke(e), ents.map((x) => x.c.id), "mappa-trunk");
		for (const x of ents) {
			const from = x === last ? tx + r : tx;
			this.addPath(new Path(xy).M(from, x.b.cy).L(x.b.x0, x.b.cy), this.kidStroke(p, x.c), [x.c.id]);
		}
	}

	/** карточка, поставленная рукой: своя линия из стороны родителя, что к ней ближе */
	private drawManual(e: Entry, c: LNode) {
		const p = e.ln;
		const dir: Exclude<Dir, "column"> = c.dir === "column" ? "down" : c.dir ?? "right";
		const F = frame(dir, blockRect(p));
		const x = F.at(blockRect(c));
		const eV = F.e;
		const P = new Path(F.xy).M(0, eV);
		if (e.fork === "straight") P.L(x.u, x.v);
		else if ((e.fork === "elbow" || e.fork === "round") && x.u > 4 && Math.abs(x.v - eV) > 1) {
			const t = x.u / 2;
			const r = e.fork === "round" ? Math.min(this.unit * 0.5, Math.abs(x.v - eV) / 2, t) : 0;
			const sg = Math.sign(x.v - eV);
			P.L(t - r, eV).Q(t, eV, t, eV + sg * r).L(t, x.v - sg * r).Q(t, x.v, t + r, x.v).L(x.u, x.v);
		} else P.C(x.u / 2, eV, x.u / 2, x.v, x.u, x.v);
		this.addPath(P, this.kidStroke(p, c), [c.id]);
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
			keep = set;
		}
		this.stage.classList.toggle("is-focus", !!keep);
		for (const e of this.entries.values()) {
			const dim = !!keep && !keep.has(e.node.id);
			e.el.classList.toggle("is-dim", dim);
			e.areaEl?.classList.toggle("is-dim", dim);
		}
		this.svg.querySelectorAll<SVGPathElement>("path[data-ids]").forEach((p) => {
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
			if (skip?.(e.node)) continue;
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

	visibleNodes(): MapNode[] {
		return [...this.entries.values()].map((e) => e.node);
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
	constructor(private readonly xy: (u: number, v: number) => [number, number]) {}
	private pt(u: number, v: number): string {
		const [x, y] = this.xy(u, v);
		return `${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`;
	}
	M(u: number, v: number) {
		this.parts.push(`M${this.pt(u, v)}`);
		return this;
	}
	L(u: number, v: number) {
		this.parts.push(`L${this.pt(u, v)}`);
		return this;
	}
	Q(cu: number, cv: number, u: number, v: number) {
		this.parts.push(`Q${this.pt(cu, cv)} ${this.pt(u, v)}`);
		return this;
	}
	C(c1u: number, c1v: number, c2u: number, c2v: number, u: number, v: number) {
		this.parts.push(`C${this.pt(c1u, c1v)} ${this.pt(c2u, c2v)} ${this.pt(u, v)}`);
		return this;
	}
	toString() {
		return this.parts.join("");
	}
}

export { BACK };
