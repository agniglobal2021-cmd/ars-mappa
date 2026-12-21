// Панель «Оформить»: один тонкий ряд над нижними кнопками правки. Слева — что оформляем
// (Стиль, Цвет, Форма, Текст, Значок, Линия, Пояснение, Область), справа — варианты: касание сразу
// применяет вариант к выбранной карточке. На iPhone ряд не переносится, а листается пальцем.
// Модуль не знает про Obsidian: карту меняет редактор через FormatHost.

import {
	DIRS,
	Dir,
	FORKS,
	Fork,
	AxisOpts,
	ICON_NAMES,
	Kids,
	Lane,
	Look,
	LOOK_KEYS,
	PATTERNS,
	SHAPES,
	SIZES,
	StyleDef,
	TONES,
	Tone,
	Wrap,
	findStyle,
	isBuiltinStyle,
	lookOf,
	plainLook,
	sameName,
	toggleWrap,
	wrapsOf,
} from "./deco";
import { glyph } from "./icons";
import { MapDoc, MapNode } from "./model";
import { toneVar } from "./render";

/** назад, к родителю: у ветки, что растёт вниз, нет «вверх» */
const BACK_OF: Record<Dir, Dir> = { right: "left", left: "right", down: "up", up: "down", column: "up" };

export interface FormatHost {
	selected(): MapNode | null;
	doc(): MapDoc;
	/** как мысль выглядит сейчас: стиль и своё */
	lookOf(node: MapNode): Look;
	/** стили карты: встроенные и свои */
	styles(): StyleDef[];
	/** поменять карту у выбранной (или у target); fn вернула false — ничего не поменялось */
	change(fn: (doc: MapDoc, node: MapNode) => boolean | void, target?: MapNode): void;
	/** новое пояснение у выбранной карточки, сразу в правке */
	addNote(): void;
	/** куда растёт ветка карточки сейчас (null — у центра) */
	dirOf(node: MapNode): Dir | null;
	/** повернуть ветку: вправо, влево, вниз, вверх, столбиком */
	setDir(node: MapNode, dir: Dir): void;
	/** как ветвится карточка сейчас (своё, от стиля или от ветки выше) */
	forkOf(node: MapNode): Fork;
	/** как стоят ветки карточки на деле (1.1) */
	kidsOf(node: MapNode): Kids;
	/** можно ли у карточки ветки в обе стороны: у центра, свободного блока, к карточке линия сверху или снизу */
	bothOk(node: MapNode): boolean;
	/** как будут стоять ветки карточки: по порядку, в обе стороны, линией времени, рукой */
	setKids(node: MapNode, kids: Kids): void;
	/** ось линии времени или рыбьей кости у карточки (1.3): куда идёт, все на одной стороне, шаг; null — у неё нет оси */
	axisOf(node: MapNode): { kind: "timeline" | "fishbone"; dir: "right" | "left" | "down"; side: Lane | null; step: AxisOpts["step"] | null } | null;
	setAxis(node: MapNode, patch: { dir?: AxisOpts["dir"] | null; side?: Lane | null; step?: AxisOpts["step"] | null }): void;
	/** ветка на оси: с какой стороны; vert — ось вниз (стороны — слева и справа); null — не на оси */
	laneOf(node: MapNode): { lane: Lane; vert: boolean } | null;
	setLane(node: MapNode, lane: Lane): void;
	/** «Отвязать»: карточка с веткой — свободным блоком на том же месте */
	detach(node: MapNode): void;
	/** свободный блок — снова ветка центра */
	attach(node: MapNode): void;
}

/** когда ряд последний раз нажали касанием. Ряд после касания перерисовывается, и «щелчок», который
 *  браузер шлёт следом за касанием, попал бы в новую кнопку на том же месте — второе действие */
let lastTap = 0;

/** «Скопировать оформление»: стиль и вид карточки — живёт, пока открыт Obsidian, и между картами */
let copied: { style?: string; look: Look; full: Look } | null = null;

/** касание кнопки ряда; ряд при этом листается пальцем — касание с протяжкой кнопку не нажимает */
function bindOpt(b: HTMLButtonElement, action: () => void) {
	let start: { id: number; x: number; y: number } | null = null;
	const end = () => {
		start = null;
		b.classList.remove("is-pressed");
	};
	b.addEventListener("pointerdown", (e) => {
		e.stopPropagation();
		if (b.disabled) return;
		start = { id: e.pointerId, x: e.clientX, y: e.clientY };
		b.classList.add("is-pressed");
	});
	b.addEventListener("pointermove", (e) => {
		if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) end();
	});
	b.addEventListener("pointercancel", end);
	b.addEventListener("pointerleave", end);
	b.addEventListener("pointerup", (e) => {
		e.stopPropagation();
		const s0 = start;
		end();
		if (!s0 || e.pointerId !== s0.id || b.disabled) return;
		lastTap = Date.now();
		action();
	});
	// не забирать фокус у поля в ряду и не ставить курсор в заметку под окном
	b.addEventListener("mousedown", (e) => e.preventDefault());
	b.addEventListener("click", (e) => {
		e.stopPropagation();
		if (Date.now() - lastTap > 700 && !b.disabled) action();
	});
}

type Cat = "style" | "color" | "shape" | "text" | "icon" | "line" | "branch" | "note" | "area";

const CATS: { id: Cat; label: string }[] = [
	{ id: "style", label: "Стиль" },
	{ id: "color", label: "Цвет" },
	{ id: "shape", label: "Форма" },
	{ id: "text", label: "Текст" },
	{ id: "icon", label: "Значок" },
	{ id: "line", label: "Линия" },
	{ id: "branch", label: "Структура" },
	{ id: "note", label: "Пояснение" },
	{ id: "area", label: "Область" },
];

function clearLook(n: MapNode) {
	for (const k of LOOK_KEYS) delete (n.deco as Record<string, unknown>)[k];
}

function same(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export class FormatPanel {
	readonly el: HTMLElement;
	private readonly catBtn: HTMLButtonElement;
	private readonly opts: HTMLElement;
	private cat: Cat = "style";
	/** ряд показывает список того, что можно оформить */
	private picking = false;
	/** ряд показывает поле ввода (имя стиля, подпись области): для какой карточки и что уже набрано */
	private asking: { label: string; value: string; node: MapNode | null; done: (v: string, node: MapNode) => void } | null = null;
	/** ряд спрашивает «да или нет» (стиль с таким именем уже есть) */
	private confirming: { text: string; yes: string; no: string; onYes: () => void; onNo: () => void } | null = null;
	visible = false;

	constructor(
		parent: HTMLElement,
		before: HTMLElement,
		private readonly host: FormatHost,
	) {
		const d = parent.ownerDocument;
		this.el = d.createElement("div");
		this.el.className = "mappa-format";
		this.el.setAttribute("role", "toolbar");
		this.el.setAttribute("aria-label", "Оформить");
		this.el.style.display = "none";
		this.catBtn = d.createElement("button");
		this.catBtn.type = "button";
		this.catBtn.className = "mappa-fmt-cat";
		bindOpt(this.catBtn, () => {
			this.picking = !this.picking;
			this.asking = null;
			this.confirming = null;
			this.refresh();
		});
		this.opts = d.createElement("div");
		this.opts.className = "mappa-fmt-opts";
		this.el.append(this.catBtn, this.opts);
		// жесты Obsidian (свайп боковой панели) не должны ловить листание ряда
		this.el.addEventListener("touchmove", (e) => e.stopPropagation(), { passive: true });
		parent.insertBefore(this.el, before);
	}

	show(on: boolean) {
		this.visible = on;
		this.el.style.display = on ? "" : "none";
		this.asking = null;
		this.confirming = null;
		this.picking = false;
		if (on) this.refresh();
	}

	/** выбор поменялся или карта перерисована */
	refresh() {
		if (!this.visible) return;
		const d = this.el.ownerDocument;
		const node = this.host.selected();
		const doc = this.host.doc();
		const can = !!node && !(node.isRoot && doc.virtual);
		this.el.classList.toggle("is-disabled", !can);
		const label = this.picking ? "Что оформить" : CATS.find((c) => c.id === this.cat)!.label;
		this.catBtn.textContent = `${label} ▾`;
		this.catBtn.setAttribute("aria-label", this.picking ? "Выбрать, что оформить" : `Оформить: ${label}. Сменить`);
		// пока набирали подпись или имя, коснулись другой карточки — набранное сохраняется у той, где начали
		if (this.asking && this.asking.node !== node) {
			const a = this.asking;
			this.asking = null;
			const v = a.value.trim();
			if (a.node && v) a.done(v, a.node);
		}
		if (this.confirming && !node) this.confirming = null;
		const scroll = this.opts.scrollLeft;
		while (this.opts.firstChild) this.opts.removeChild(this.opts.firstChild);
		if (this.asking) return this.renderAsk();
		if (this.confirming) return this.renderConfirm();
		if (this.picking) {
			for (const c of CATS) this.opt(c.label, c.id === this.cat, () => {
				this.cat = c.id;
				this.picking = false;
				this.opts.scrollLeft = 0;
				this.refresh();
			});
			return;
		}
		if (!node || !can) {
			const hint = d.createElement("span");
			hint.className = "mappa-fmt-hint";
			hint.textContent = node ? "У центра без строки в списке нет оформления" : "Выбери карточку";
			this.opts.appendChild(hint);
			return;
		}
		const look = this.host.lookOf(node);
		if (node.isNote && (this.cat === "line" || this.cat === "area" || this.cat === "branch")) {
			const hint = d.createElement("span");
			hint.className = "mappa-fmt-hint";
			hint.textContent =
				this.cat === "line"
					? "У пояснения нет линии — оно часть блока своей карточки"
					: this.cat === "branch"
						? "Пояснение — часть блока своей карточки: ветвление настраивается у неё"
						: "Область ставится под веткой, а не под пояснением";
			this.opts.appendChild(hint);
			return;
		}
		switch (this.cat) {
			case "style":
				this.renderStyles(node, doc);
				break;
			case "color":
				this.swatch(null, !node.deco.color, "Без своего цвета", () => this.set((n) => delete n.deco.color && delete n.deco.solid));
				for (const t of TONES) this.swatch(t.id, look.color === t.id, t.name, () => this.set((n) => (n.deco.color = t.id)));
				this.sep();
				this.opt("Залить целиком", !!look.solid, () => this.set((n, l) => {
					if (!l.color) return false;
					if (l.solid) n.deco.solid = this.styleLook(n).solid ? false : undefined;
					else n.deco.solid = true;
					return true;
				}), !look.color);
				break;
			case "shape":
				for (const s of SHAPES) this.opt(cap(s.name), (look.shape ?? "frame") === s.id, () => this.set((n) => {
					if (s.id === "frame" && !this.styleLook(n).shape) delete n.deco.shape;
					else n.deco.shape = s.id;
					return true;
				}), false, `shape-${s.id}`);
				this.sep();
				// «Обычно» поверх стиля, который делает крупно, пишет отмену: иначе кнопка молчала
				this.opt("Обычно", !look.size || look.size === "normal", () => this.set((n) => {
					const st = this.styleLook(n).size;
					if (st && st !== "normal") n.deco.size = "normal";
					else delete n.deco.size;
				}));
				for (const s of SIZES) this.opt(cap(s.name), look.size === s.id, () => this.set((n) => (n.deco.size = s.id)), false, `size-${s.id}`);
				break;
			case "text": {
				const on = wrapsOf(node.text);
				const wraps: { kind: Wrap; label: string; title: string }[] = [
					{ kind: "strong", label: "Ж", title: "Жирный" },
					{ kind: "em", label: "К", title: "Курсив" },
					{ kind: "del", label: "З", title: "Зачёркнутый" },
					{ kind: "mark", label: "В", title: "Выделение" },
				];
				for (const w of wraps) {
					const b = this.opt(w.label, on.has(w.kind), () => this.set((n) => {
						const next = toggleWrap(n.text, w.kind);
						if (next === n.text) return false;
						n.text = next;
						return true;
					}), !node.text.trim(), `wrap-${w.kind}`);
					b.setAttribute("aria-label", w.title);
					b.title = w.title;
				}
				break;
			}
			case "icon":
				this.opt("Без значка", !look.icon, () => this.set((n) => {
					if (this.styleLook(n).icon) n.deco.icon = "";
					else delete n.deco.icon;
				}));
				for (const name of ICON_NAMES) {
					const b = this.opt("", look.icon === name, () => this.set((n) => (n.deco.icon = name)), false, "icon");
					const g = glyph(d, name, 18);
					if (g) b.appendChild(g);
					b.setAttribute("aria-label", `Значок «${name}»`);
					b.title = cap(name);
				}
				break;
			case "line":
				for (const p of PATTERNS) this.opt(cap(p.name), (look.linePattern ?? "solid") === p.id, () => this.set((n) => {
					if (p.id === "solid" && !this.styleLook(n).linePattern) delete n.deco.linePattern;
					else n.deco.linePattern = p.id;
					return true;
				}), false, `line-${p.id}`);
				this.sep();
				for (const w of ["thin", "thick"] as const) {
					// второе касание возвращает обычную; если толщину дал стиль — пишется отмена
					this.opt(w === "thin" ? "Тоньше" : "Толще", look.lineWidth === w, () => this.set((n, l) => {
						if (l.lineWidth !== w) n.deco.lineWidth = w;
						else {
							const st = this.styleLook(n).lineWidth;
							if (st && st !== "normal") n.deco.lineWidth = "normal";
							else delete n.deco.lineWidth;
						}
					}));
				}
				this.sep();
				this.swatch(null, !look.lineColor || look.lineColor === "branch", "Цвет ветки", () => this.set((n) => {
					const st = this.styleLook(n).lineColor;
					if (st && st !== "branch") n.deco.lineColor = "branch";
					else delete n.deco.lineColor;
				}));
				for (const t of TONES) this.swatch(t.id, look.lineColor === t.id, `Линия: ${t.name}`, () => this.set((n) => (n.deco.lineColor = t.id)));
				break;
			case "branch": {
				// как стоят её ветки (1.1): образец картинкой и слово
				this.caption("Её ветки");
				const kids = this.host.kidsOf(node);
				const KIDS_UI: { id: Kids; name: string }[] = [
					...(node.isRoot ? [{ id: "auto" as Kids, name: "В обе стороны" }] : [{ id: "auto" as Kids, name: "По порядку" }, { id: "both" as Kids, name: "В обе стороны" }]),
					{ id: "timeline", name: "Линия времени" },
					{ id: "fishbone", name: "Рыбья кость" },
					{ id: "table", name: "Таблица" },
					{ id: "manual", name: "Рукой" },
				];
				for (const k of KIDS_UI) {
					const off = k.id === "both" && !this.host.bothOk(node);
					const b = this.opt(k.name, kids === k.id, () => this.host.setKids(node, k.id), off, `kids-${k.id}`);
					const g = kidsGlyph(d, node.isRoot && k.id === "auto" ? "both" : k.id);
					b.prepend(g);
					if (off) b.title = "В обе стороны нельзя у ветки «столбиком» и у строки таблицы";
				}
				this.sep();
				// ось линии времени и рыбьей кости (1.3): куда идёт, все на одной стороне или по очереди, шаг
				const ax = this.host.axisOf(node);
				if (ax) {
					this.caption("Ось");
					const dirs: { id: "right" | "left" | "down"; name: string }[] = [
						{ id: "right", name: "Ось →" },
						{ id: "left", name: "Ось ←" },
						...(ax.kind === "timeline" ? [{ id: "down" as const, name: "Ось ↓" }] : []),
					];
					for (const d0 of dirs) this.opt(d0.name, ax.dir === d0.id, () => this.host.setAxis(node, { dir: d0.id }), false, `axis-${d0.id}`);
					this.sep();
					this.caption("На оси");
					const v = ax.dir === "down";
					this.opt("По очереди", !ax.side, () => this.host.setAxis(node, { side: null }), false, "axis-alt");
					this.opt(v ? "Все слева" : "Все сверху", ax.side === "first", () => this.host.setAxis(node, { side: "first" }), false, "axis-first");
					this.opt(v ? "Все справа" : "Все снизу", ax.side === "second", () => this.host.setAxis(node, { side: "second" }), false, "axis-second");
					this.sep();
					this.caption("Шаг");
					this.opt("Плотнее", ax.step === "tight", () => this.host.setAxis(node, { step: ax.step === "tight" ? null : "tight" }), false, "axis-tight");
					this.opt("Просторнее", ax.step === "loose", () => this.host.setAxis(node, { step: ax.step === "loose" ? null : "loose" }), false, "axis-loose");
					this.sep();
				}
				// ветка на оси (1.3): с какой стороны
				const ln = node.isRoot ? null : this.host.laneOf(node);
				if (ln) {
					this.caption("Сторона оси");
					this.opt(ln.vert ? "Слева" : "Сверху", ln.lane === "first", () => this.host.setLane(node, "first"), false, "lane-first");
					this.opt(ln.vert ? "Справа" : "Снизу", ln.lane === "second", () => this.host.setLane(node, "second"), false, "lane-second");
					this.sep();
				}
				// куда растёт сама ветка — у всего древа под карточкой; назад, к родителю, нельзя
				if (!node.isRoot) {
					this.caption("Сама ветка");
					const cur = this.host.dirOf(node) ?? "right";
					const back = node.free || node.parent?.isRoot ? null : BACK_OF[this.host.dirOf(node.parent!) ?? "right"];
					for (const dd of DIRS) this.opt(cap(dd.name), cur === dd.id, () => this.host.setDir(node, dd.id), dd.id === back, `dir-${dd.id}`);
					this.sep();
				}
				this.caption("Линии");
				const fork = this.host.forkOf(node);
				for (const f of FORKS) this.opt(cap(f.name), fork === f.id, () => this.set((n) => {
					const st = this.styleLook(n).fork;
					const inherited = this.inheritedFork(n);
					if (f.id === (st ?? inherited)) delete n.deco.fork;
					else n.deco.fork = f.id;
				}), false, `fork-${f.id}`);
				if (!node.isRoot) {
					this.sep();
					if (node.free) this.opt("Привязать к центру", false, () => this.host.attach(node));
					else this.opt("Отвязать", false, () => this.host.detach(node));
				}
				break;
			}
			case "note":
				if (node.isNote) {
					const folded = node.deco.note === "folded";
					this.opt(folded ? "Развернуть" : "Свернуть в «i»", folded, () => this.set((n) => (n.deco.note = folded ? "open" : "folded")));
					this.opt("Сделать мыслью", false, () => this.set((n) => delete n.deco.note));
				} else {
					this.opt("＋ Пояснение", false, () => this.host.addNote());
					this.opt("Сделать пояснением", false, () => this.set((n) => (n.deco.note = "open")), node.isRoot || node.children.length > 0);
				}
				break;
			case "area": {
				const area = node.deco.area;
				this.opt("Без области", !area, () => this.set((n) => delete n.deco.area), false);
				this.swatch(null, !!area && !area.color, "Область цветом ветки", () => this.set((n) => (n.deco.area = { ...(n.deco.area ?? {}), color: undefined })), "branch");
				for (const t of TONES) this.swatch(t.id, area?.color === t.id, `Область: ${t.name}`, () => this.set((n) => (n.deco.area = { ...(n.deco.area ?? {}), color: t.id })));
				this.sep();
				this.opt(area?.label ? `Подпись: ${area.label}` : "Подпись…", false, () => this.ask("Подпись области", area?.label ?? "", (v, target) => this.set((n) => {
					if (!n.deco.area) return false;
					const a = { ...n.deco.area };
					if (v) a.label = v;
					else delete a.label;
					n.deco.area = a;
					return true;
				}, target)), !area);
				break;
			}
		}
		this.opts.scrollLeft = scroll;
	}

	// ── стили ──

	private renderStyles(node: MapNode, doc: MapDoc) {
		const styles = this.host.styles();
		const cur = node.deco.style ? findStyle(styles, node.deco.style) : undefined;
		this.opt("Без стиля", !node.deco.style, () => this.set((n) => delete n.deco.style));
		for (const s of styles) {
			const b = this.opt("", !!cur && sameName(cur.name, s.name), () => this.set((n) => {
				n.deco.style = s.name;
				// стиль — одним касанием: своё оформление карточки уступает стилю
				clearLook(n);
			}), false, "style");
			const chip = b.ownerDocument.createElement("span");
			chip.className = "mappa-fmt-style-chip";
			if (s.look.color) {
				chip.classList.add("has-tone");
				chip.style.setProperty("--mappa-tone", toneVar(s.look.color));
				if (s.look.solid) chip.classList.add("is-solid");
			}
			if (s.look.shape) chip.dataset.shape = s.look.shape;
			if (s.look.bold) chip.classList.add("is-bold");
			if (s.look.icon) {
				const g = glyph(b.ownerDocument, s.look.icon, 13);
				if (g) chip.appendChild(g);
			}
			chip.appendChild(b.ownerDocument.createTextNode(s.name));
			b.appendChild(chip);
			b.setAttribute("aria-label", `Стиль «${s.name}»`);
		}
		this.sep();
		const own = lookOf(node.deco);
		if (cur && Object.keys(own).length) {
			this.opt(`Обновить «${cur.name}»`, false, () => this.set((n, _l, dd) => {
				// стиль берёт вид этой карточки — перекрасятся все карточки с ним
				const next: StyleDef = { name: cur.name, look: plainLook({ ...cur.look, ...lookOf(n.deco) }) };
				const i = dd.styles.findIndex((x) => sameName(x.name, cur.name));
				if (i >= 0) dd.styles[i] = { ...dd.styles[i], look: next.look };
				else dd.styles.push(next);
				clearLook(n);
			}));
		}
		if (cur && isBuiltinStyle(cur.name) && doc.styles.some((x) => sameName(x.name, cur.name))) {
			this.opt(`Вернуть «${cur.name}»`, false, () => this.set((_n, _l, dd) => {
				dd.styles = dd.styles.filter((x) => !sameName(x.name, cur.name));
			}));
		}
		this.opt("＋ Новый стиль", false, () => this.askStyleName(""));
		this.sep();
		// вид одной карточки — на другую, без нового стиля
		this.opt("Скопировать оформление", false, () => {
			copied = { style: node.deco.style, look: lookOf(node.deco), full: plainLook(this.host.lookOf(node)) };
			this.refresh();
		});
		this.opt("Вставить оформление", false, () => {
			const c = copied;
			if (!c) return;
			this.set((n) => {
				clearLook(n);
				// стиль есть в этой карте — со стилем; нет (скопировали в другой карте) — просто вид
				if (c.style && findStyle(this.host.styles(), c.style)) {
					n.deco.style = c.style;
					Object.assign(n.deco, c.look);
				} else {
					delete n.deco.style;
					Object.assign(n.deco, c.full);
				}
			});
		}, !copied);
		// свои стили карты: переименовать и убрать
		const mine = doc.styles.filter((x) => !isBuiltinStyle(x.name));
		if (cur && mine.some((x) => sameName(x.name, cur.name))) {
			this.opt(`Переименовать «${cur.name}»`, false, () => this.askStyleName(cur.name, cur.name));
			this.opt(`Удалить «${cur.name}»`, false, () => this.confirm(`Удалить стиль «${cur.name}»? Карточки с ним станут без стиля`, "Удалить", () => this.set((_n, _l, dd) => {
				dd.styles = dd.styles.filter((x) => !sameName(x.name, cur.name));
				for (const m of walk(dd.root)) if (m.deco.style && sameName(m.deco.style, cur.name)) delete m.deco.style;
			})));
		}
	}

	/** имя для нового стиля (или новое имя своего стиля — rename) */
	private askStyleName(value: string, rename?: string) {
		this.ask(rename ? "Новое имя стиля" : "Название стиля", value, (name, target) => {
			const clean = name.replace(/[:«»%]/g, " ").replace(/\s+/g, " ").trim();
			if (!clean || (rename && sameName(clean, rename) && clean === rename)) return;
			const apply = () => this.set((n, l, dd) => {
				const i = dd.styles.findIndex((x) => sameName(x.name, clean));
				if (rename) {
					const from = dd.styles.findIndex((x) => sameName(x.name, rename));
					if (from < 0) return false;
					dd.styles[from] = { ...dd.styles[from], name: clean };
					if (i >= 0 && i !== from) dd.styles.splice(i, 1);
					for (const m of walk(dd.root)) if (m.deco.style && sameName(m.deco.style, rename)) m.deco.style = clean;
					return true;
				}
				const look = plainLook(l);
				if (i >= 0) dd.styles[i] = { name: dd.styles[i].name, look };
				else dd.styles.push({ name: clean, look });
				n.deco.style = i >= 0 ? dd.styles[i].name : clean;
				clearLook(n);
				return true;
			}, target);
			// имя занято (встроенным или своим стилем) — спросить, а не заменять молча
			const taken = this.host.styles().find((x) => sameName(x.name, clean));
			if (taken && !(rename && sameName(taken.name, rename))) {
				this.confirm(`Стиль «${taken.name}» уже есть. Заменить его?`, "Заменить", apply, () => this.askStyleName(clean, rename));
				return;
			}
			apply();
		});
	}

	/** как ветвится родитель — его же получит карточка, если своё не задано */
	private inheritedFork(n: MapNode): Fork {
		return n.parent ? this.host.forkOf(n.parent) : "curve";
	}

	/** что даёт карточке её стиль */
	private styleLook(n: MapNode): Look {
		return n.deco.style ? findStyle(this.host.styles(), n.deco.style)?.look ?? {} : {};
	}

	// ── кирпичики ряда ──

	private set(fn: (n: MapNode, look: Look, doc: MapDoc) => unknown, target?: MapNode) {
		this.host.change((doc, n) => {
			const before = JSON.stringify([n.text, n.deco, doc.styles]);
			const r = fn(n, this.host.lookOf(n), doc);
			if (r === false) return false;
			// пустые поля не пишутся
			for (const k of Object.keys(n.deco) as (keyof typeof n.deco)[]) if (n.deco[k] === undefined) delete n.deco[k];
			if (n.deco.area) for (const k of Object.keys(n.deco.area) as ("color" | "label")[]) if (n.deco.area[k] === undefined) delete n.deco.area[k];
			return !same(before, JSON.stringify([n.text, n.deco, doc.styles]));
		}, target);
	}

	private opt(label: string, on: boolean, action: () => void, disabled = false, kind = ""): HTMLButtonElement {
		const b = this.opts.ownerDocument.createElement("button");
		b.type = "button";
		b.className = "mappa-fmt-opt" + (on ? " is-on" : "") + (kind ? ` mappa-fmt-${kind}` : "");
		if (label) b.textContent = label;
		b.disabled = disabled;
		b.setAttribute("aria-pressed", on ? "true" : "false");
		bindOpt(b, action);
		this.opts.appendChild(b);
		return b;
	}

	private swatch(tone: Tone | null, on: boolean, title: string, action: () => void, kind = "") {
		const b = this.opt("", on, action, false, "swatch");
		if (tone) b.style.setProperty("--mappa-tone", toneVar(tone));
		else b.classList.add(kind === "branch" ? "is-branch" : "is-none");
		b.setAttribute("aria-label", title);
		b.title = title;
	}

	/** подпись группы кнопок в ряду */
	private caption(text: string) {
		const c = this.opts.ownerDocument.createElement("span");
		c.className = "mappa-fmt-hint mappa-fmt-caption";
		c.textContent = text;
		this.opts.appendChild(c);
	}

	private sep() {
		const s = this.opts.ownerDocument.createElement("span");
		s.className = "mappa-fmt-sep";
		this.opts.appendChild(s);
	}

	/** поле ввода прямо в ряду: имя стиля, подпись области */
	private ask(label: string, value: string, done: (v: string, node: MapNode) => void) {
		this.confirming = null;
		this.asking = { label, value, node: this.host.selected(), done };
		this.refresh();
	}

	/** вопрос «да или нет» прямо в ряду */
	private confirm(text: string, yes: string, onYes: () => void, onNo: () => void = () => {}) {
		this.asking = null;
		this.confirming = { text, yes, no: "Отмена", onYes, onNo };
		this.refresh();
	}

	private renderConfirm() {
		const c = this.confirming!;
		const hint = this.opts.ownerDocument.createElement("span");
		hint.className = "mappa-fmt-hint mappa-fmt-question";
		hint.textContent = c.text;
		this.opts.appendChild(hint);
		const close = (yes: boolean) => {
			this.confirming = null;
			if (yes) c.onYes();
			else c.onNo();
			this.refresh();
		};
		this.opt(c.yes, false, () => close(true));
		this.opt(c.no, false, () => close(false));
	}

	private renderAsk() {
		const a = this.asking!;
		const d = this.opts.ownerDocument;
		const input = d.createElement("input");
		input.type = "text";
		input.className = "mappa-fmt-input";
		input.placeholder = a.label;
		input.value = a.value;
		input.setAttribute("aria-label", a.label);
		input.setAttribute("enterkeyhint", "done");
		input.addEventListener("input", () => (a.value = input.value));
		const finish = (ok: boolean) => {
			const v = input.value.trim();
			this.asking = null;
			const node = a.node && this.host.doc().find(a.node.id) === a.node ? a.node : this.host.selected();
			if (ok && node) a.done(v, node);
			this.refresh();
		};
		input.addEventListener("keydown", (e) => {
			if (e.isComposing) return;
			if (e.key === "Enter") {
				e.preventDefault();
				finish(true);
			} else if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				finish(false);
			}
		});
		this.opts.appendChild(input);
		// не «Готово»: наверху уже есть «Готово», которое закрывает карту
		this.opt("Сохранить", false, () => finish(true));
		this.opt("Отмена", false, () => finish(false));
		input.focus({ preventScroll: true });
	}
}

function* walk(n: MapNode): Generator<MapNode> {
	yield n;
	for (const c of n.children) yield* walk(c);
}

function cap(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

/** образец «как стоят ветки» картинкой: карточка, линии и ветки — штрихами цвета текста */
function kidsGlyph(d: Document, kind: Kids): SVGSVGElement {
	const NS = "http://www.w3.org/2000/svg";
	const svg = d.createElementNS(NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 24 16");
	svg.setAttribute("width", "24");
	svg.setAttribute("height", "16");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-kids-glyph");
	const add = (tag: string, attrs: Record<string, string>) => {
		const e = d.createElementNS(NS, tag);
		for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
		svg.appendChild(e);
	};
	const box = (x: number, y: number, w: number, h: number, fill = false) => add("rect", { x: String(x), y: String(y), width: String(w), height: String(h), class: fill ? "is-fill" : "" });
	const line = (dd: string) => add("path", { d: dd });
	switch (kind) {
		case "auto":
			box(1, 6, 6, 4, true);
			line("M7 8H10V3H15M10 8H15M10 8V13H15");
			box(15, 1.5, 7, 3);
			box(15, 6.5, 7, 3);
			box(15, 11.5, 7, 3);
			break;
		case "both":
			box(9, 6, 6, 4, true);
			line("M9 8H6V4H4M6 8V12H4M15 8H18V4H20M18 8V12H20");
			box(0.5, 2.5, 3.5, 3);
			box(0.5, 10.5, 3.5, 3);
			box(20, 2.5, 3.5, 3);
			box(20, 10.5, 3.5, 3);
			break;
		case "timeline":
			box(0.5, 6, 4, 4, true);
			line("M4.5 8H22M20 6L22 8L20 10M9 8V5M15 8V11");
			box(6, 1, 6, 4);
			box(12, 11, 6, 4);
			break;
		case "fishbone":
			box(0.5, 6, 4, 4, true);
			line("M4.5 8H21M21 8L23 6M21 8L23 10M8 8L11 3.5M8 8L11 12.5M15 8L18 3.5M15 8L18 12.5");
			break;
		case "table":
			box(9, 0.5, 6, 3.5, true);
			line("M12 4V6M2 6H22V15.5H2ZM2 9.5H22M8.7 6V15.5M15.3 6V15.5");
			break;
		case "manual":
			box(9, 6, 6, 4, true);
			line("M15 8C18 8 17 3 19 3M9 8C6 8 7 13 4 13M12 10V14");
			box(19, 1, 4.5, 3.5);
			box(0.5, 11.5, 4, 3.5);
			box(9.5, 13, 5, 2.5);
			break;
	}
	return svg;
}
