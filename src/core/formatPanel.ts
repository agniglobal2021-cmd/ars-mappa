// Панель «Оформить»: один тонкий ряд над нижними кнопками правки. Слева — что оформляем
// (Стиль, Цвет, Форма, Текст, Значок, Линия, Пояснение, Область), справа — варианты: касание сразу
// применяет вариант к выбранной карточке. На iPhone ряд не переносится, а листается пальцем.
// Модуль не знает про Obsidian: карту меняет редактор через FormatHost.

import {
	ICON_NAMES,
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
	sameName,
	toggleWrap,
	wrapsOf,
} from "./deco";
import { glyph } from "./icons";
import { MapDoc, MapNode } from "./model";
import { toneVar } from "./render";

export interface FormatHost {
	selected(): MapNode | null;
	doc(): MapDoc;
	/** как мысль выглядит сейчас: стиль и своё */
	lookOf(node: MapNode): Look;
	/** стили карты: встроенные и свои */
	styles(): StyleDef[];
	/** поменять карту; fn вернула false — ничего не поменялось */
	change(fn: (doc: MapDoc, node: MapNode) => boolean | void): void;
	/** новое пояснение у выбранной карточки, сразу в правке */
	addNote(): void;
}

/** когда ряд последний раз нажали касанием. Ряд после касания перерисовывается, и «щелчок», который
 *  браузер шлёт следом за касанием, попал бы в новую кнопку на том же месте — второе действие */
let lastTap = 0;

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

type Cat = "style" | "color" | "shape" | "text" | "icon" | "line" | "note" | "area";

const CATS: { id: Cat; label: string }[] = [
	{ id: "style", label: "Стиль" },
	{ id: "color", label: "Цвет" },
	{ id: "shape", label: "Форма" },
	{ id: "text", label: "Текст" },
	{ id: "icon", label: "Значок" },
	{ id: "line", label: "Линия" },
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
	/** ряд показывает поле ввода (имя стиля, подпись области) */
	private asking: { label: string; value: string; done: (v: string) => void } | null = null;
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
		const scroll = this.opts.scrollLeft;
		while (this.opts.firstChild) this.opts.removeChild(this.opts.firstChild);
		if (this.asking) return this.renderAsk();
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
		if (node.isNote && (this.cat === "line" || this.cat === "area")) {
			const hint = d.createElement("span");
			hint.className = "mappa-fmt-hint";
			hint.textContent = this.cat === "line" ? "У пояснения нет линии — оно висит под карточкой" : "Область ставится под веткой, а не под пояснением";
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
				this.opt("Обычно", !look.size, () => this.set((n) => {
					if (this.styleLook(n).size) return false;
					delete n.deco.size;
					return true;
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
					if (this.styleLook(n).icon) return false;
					delete n.deco.icon;
					return true;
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
				this.opt("Тоньше", look.lineWidth === "thin", () => this.set((n) => (n.deco.lineWidth = look.lineWidth === "thin" && !this.styleLook(n).lineWidth ? undefined : "thin")));
				this.opt("Толще", look.lineWidth === "thick", () => this.set((n) => (n.deco.lineWidth = look.lineWidth === "thick" && !this.styleLook(n).lineWidth ? undefined : "thick")));
				this.sep();
				this.swatch(null, !look.lineColor, "Цвет ветки", () => this.set((n) => {
					if (this.styleLook(n).lineColor) return false;
					delete n.deco.lineColor;
					return true;
				}));
				for (const t of TONES) this.swatch(t.id, look.lineColor === t.id, `Линия: ${t.name}`, () => this.set((n) => (n.deco.lineColor = t.id)));
				break;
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
				this.opt(area?.label ? `Подпись: ${area.label}` : "Подпись…", false, () => this.ask("Подпись области", area?.label ?? "", (v) => this.set((n) => {
					const a = { ...(n.deco.area ?? {}) };
					if (v) a.label = v;
					else delete a.label;
					n.deco.area = a;
				})), !area);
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
				const next: StyleDef = { name: cur.name, look: { ...cur.look, ...lookOf(n.deco) } };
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
		this.opt("＋ Новый стиль", false, () => this.ask("Название стиля", "", (name) => this.set((n, l, dd) => {
			const clean = name.replace(/[:«»%]/g, " ").replace(/\s+/g, " ").trim();
			if (!clean) return false;
			const look = { ...l };
			const i = dd.styles.findIndex((x) => sameName(x.name, clean));
			if (i >= 0) dd.styles[i] = { name: dd.styles[i].name, look };
			else dd.styles.push({ name: clean, look });
			n.deco.style = i >= 0 ? dd.styles[i].name : clean;
			clearLook(n);
			return true;
		})));
	}

	/** что даёт карточке её стиль */
	private styleLook(n: MapNode): Look {
		return n.deco.style ? findStyle(this.host.styles(), n.deco.style)?.look ?? {} : {};
	}

	// ── кирпичики ряда ──

	private set(fn: (n: MapNode, look: Look, doc: MapDoc) => unknown) {
		this.host.change((doc, n) => {
			const before = JSON.stringify([n.text, n.deco, doc.styles]);
			const r = fn(n, this.host.lookOf(n), doc);
			if (r === false) return false;
			// пустые поля не пишутся
			for (const k of Object.keys(n.deco) as (keyof typeof n.deco)[]) if (n.deco[k] === undefined) delete n.deco[k];
			if (n.deco.area) for (const k of Object.keys(n.deco.area) as ("color" | "label")[]) if (n.deco.area[k] === undefined) delete n.deco.area[k];
			return !same(before, JSON.stringify([n.text, n.deco, doc.styles]));
		});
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

	private sep() {
		const s = this.opts.ownerDocument.createElement("span");
		s.className = "mappa-fmt-sep";
		this.opts.appendChild(s);
	}

	/** поле ввода прямо в ряду: имя стиля, подпись области */
	private ask(label: string, value: string, done: (v: string) => void) {
		this.asking = { label, value, done };
		this.refresh();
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
		const finish = (ok: boolean) => {
			const v = input.value.trim();
			this.asking = null;
			if (ok) a.done(v);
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
		this.opt("Готово", false, () => finish(true));
		this.opt("Отмена", false, () => finish(false));
		input.focus({ preventScroll: true });
	}
}

function cap(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}
