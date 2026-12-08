// Вклейка карты в заметку: рамка как у картинок темы, карта вписана по ширине, подпись «Карта · …».
// Касание открывает правку во весь экран, касание ссылки — ссылку.

import { mapImage } from "./exportImage";
import { plainText } from "./inline";
import { MapDoc, isPlaced, kindName } from "./model";
import { SchemaViewPrefs } from "./editor";
import { DoorInfo, EmbedInfo, MapCanvas } from "./render";
import { SchemaCanvas } from "./schemaCanvas";
import { SourceInfo, SourceLink } from "./source";

export interface FigureHost {
	/** открыть правку во весь экран */
	onOpen(): void;
	/** показать список текстом (только в режиме редактирования заметки) */
	onShowText?(): void;
	onOpenLink(href: string, internal: boolean): void;
	linkExists?(target: string): boolean;
	/** ведёт ли ссылка в отдельное древо */
	doorOf?(target: string): DoorInfo | null;
	/** вставка ![[…]] на карте: окно заметки или картинка (0.6.3) */
	embedOf?(target: string): EmbedInfo | null;
	fillWindow?(body: HTMLElement, target: string): void;
	/** двойник [[Карта#^id|…]]: нынешний текст подлинника (0.6.4) */
	echoOf?(target: string, id: string): string | null;
	/** источник (0.12): что за ссылкой мысли */
	sourceOf?(link: SourceLink): SourceInfo | null;
	/** войти в древо за дверью; path — где дверь на этой карте */
	onOpenDoor?(target: string, path: number[]): void;
	/** «Сохранить картинкой»: PNG карты */
	onSaveImage?(png: Uint8Array, title: string): Promise<string | null>;
	/** картинку сохранить не вышло */
	onError?(message: string): void;
	/** подпись: «Карта» (по умолчанию) или «Ветка» — для вклейки ![[Карта#^id]] (0.6.4) */
	kind?: string;
	/** откуда вклейка: имя заметки с картой, если карта живёт в другой заметке (0.6.4) */
	from?: string;
	/** схема (0.7.0): что видно — как запомнила её правка */
	schemaView?(): SchemaViewPrefs | null;
	/** карта в окне на доске или карте (0.10): без рамки, подписи и кнопок, вписана целиком; касания ловит то, что вокруг */
	bare?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICONS: Record<string, string[]> = {
	edit: ["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"],
	text: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
	image: ["M3 5h18v14H3z", "M3 17l5-5 4 4 3-3 6 6", "M16 9h.01"],
};

function icon(doc: Document, name: string): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", "16");
	svg.setAttribute("height", "16");
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-svg-icon");
	for (const d of ICONS[name]) {
		const p = doc.createElementNS(SVG_NS, "path");
		p.setAttribute("d", d);
		svg.appendChild(p);
	}
	return svg;
}

export class MapFigure {
	readonly el: HTMLElement;
	private readonly box: HTMLElement;
	private canvas: MapCanvas | SchemaCanvas;
	private readonly canvasOpts: ConstructorParameters<typeof MapCanvas>[1] & Pick<ConstructorParameters<typeof SchemaCanvas>[1], "prefs">;
	private readonly titleEl: HTMLElement;
	private observer: ResizeObserver | null = null;
	private rendered = false;
	private lastWidth = 0;
	private lastHeight = 0;
	private destroyed = false;
	private readonly bare: boolean;

	constructor(
		parent: HTMLElement | null,
		private doc: MapDoc,
		host: FigureHost,
	) {
		const d = (parent?.ownerDocument ?? document) as Document;
		this.bare = !!host.bare;
		this.el = d.createElement("div");
		this.el.className = this.bare ? "mappa-figure is-bare" : "mappa-figure";
		const frame = d.createElement("div");
		frame.className = "mappa-frame";
		this.box = d.createElement("div");
		this.box.className = "mappa-static";
		frame.appendChild(this.box);
		this.canvasOpts = {
			interactive: false,
			linkExists: host.linkExists,
			doorOf: host.doorOf ? (t) => host.doorOf!(t) : undefined,
			embedOf: host.embedOf ? (t) => host.embedOf!(t) : undefined,
			fillWindow: host.fillWindow ? (b, t) => host.fillWindow!(b, t) : undefined,
			echoOf: host.echoOf ? (t, id) => host.echoOf!(t, id) : undefined,
			sourceOf: host.sourceOf ? (l) => host.sourceOf!(l) : undefined,
			prefs: host.schemaView ? () => host.schemaView!() : undefined,
		};
		// схема (0.7.0) — свой холст: узлы на своих местах
		this.canvas = isPlaced(doc.kind) ? new SchemaCanvas(this.box, this.canvasOpts) : new MapCanvas(this.box, this.canvasOpts);

		// касание ловим сами и гасим touchend: иначе iPad ставит курсор в заметку рядом с вклейкой,
		// выскакивает клавиатура, а вместо правки открывается текст списка
		const tapGuard = (target: HTMLElement, action: (t: Element) => void) => {
			let start: { id: number; x: number; y: number; t: number } | null = null;
			let handledAt = 0;
			target.addEventListener("pointerdown", (e) => {
				start = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() };
			});
			target.addEventListener("pointermove", (e) => {
				if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) start = null;
			});
			target.addEventListener("pointercancel", () => (start = null));
			target.addEventListener("pointerup", (e) => {
				const s0 = start;
				start = null;
				if (!s0 || e.pointerId !== s0.id || e.pointerType === "mouse") return;
				if (Math.hypot(e.clientX - s0.x, e.clientY - s0.y) > 10 || Date.now() - s0.t > 800) return;
				handledAt = Date.now();
				e.preventDefault();
				e.stopPropagation();
				action(e.target as Element);
			});
			target.addEventListener(
				"touchend",
				(e) => {
					if (Date.now() - handledAt < 400) {
						e.preventDefault();
						e.stopPropagation();
					}
				},
				{ passive: false },
			);
			target.addEventListener("mousedown", (e) => e.preventDefault());
			target.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (Date.now() - handledAt < 700) return;
				action(e.target as Element);
			});
		};

		if (this.bare) {
			// окно на доске: только сама карта — выбрать, тянуть и войти даёт доска
			this.el.appendChild(frame);
			this.titleEl = d.createElement("span");
			if (parent) parent.appendChild(this.el);
			this.watch();
			return;
		}

		const actions = d.createElement("div");
		actions.className = "mappa-actions";
		const add = (name: string, label: string, fn: () => void) => {
			const b = d.createElement("button");
			b.type = "button";
			b.className = "mappa-action clickable-icon";
			b.setAttribute("aria-label", label);
			b.title = label;
			b.appendChild(icon(d, name));
			tapGuard(b, () => fn());
			actions.appendChild(b);
		};
		if (host.onSaveImage) {
			let busy = false;
			add("image", "Сохранить картинкой", () => {
				if (busy || !this.rendered) return;
				busy = true;
				const btn = actions.querySelector<HTMLButtonElement>('.mappa-action[aria-label="Сохранить картинкой"]');
				btn?.setAttribute("aria-busy", "true");
				void mapImage(this.canvas)
					.then((img) => host.onSaveImage!(img.png, plainText(this.doc.rootLabel()) || "Карта"))
					.catch((err) => host.onError?.(`картинку сохранить не вышло: ${err instanceof Error ? err.message : String(err)}`))
					.finally(() => {
						busy = false;
						btn?.removeAttribute("aria-busy");
					});
			});
		}
		if (host.onShowText) add("text", "Показать списком", () => host.onShowText!());
		add("edit", "Править во весь экран", () => host.onOpen());
		this.el.appendChild(frame);

		// кнопки — в строке подписи, а не поверх карты: на iPhone они закрывали бы карточки
		const cap = d.createElement("div");
		cap.className = "mappa-caption";
		const kind = d.createElement("span");
		kind.className = "mappa-caption-kind";
		kind.textContent = host.kind ?? kindName(doc.kind);
		this.titleEl = d.createElement("span");
		this.titleEl.className = "mappa-caption-title";
		cap.append(kind, this.titleEl);
		if (host.from) {
			const from = d.createElement("span");
			from.className = "mappa-caption-from";
			from.textContent = `из «${host.from}»`;
			cap.appendChild(from);
			this.el.classList.add("is-embedded");
		}
		cap.appendChild(actions);
		this.el.appendChild(cap);
		this.updateTitle();

		tapGuard(frame, (t) => {
			if (t.closest?.(".mappa-action")) return;
			// дверь — значок колоды или сама ссылка-дверь — ведёт сразу в то древо (у схемы — узел или прикреплённое)
			const card = t.closest?.(".mappa-node.is-door") as HTMLElement | null;
			const a = t.closest?.("a") as HTMLAnchorElement | null;
			const href = a ? (a.classList.contains("internal-link") ? a.dataset.href ?? a.getAttribute("href") ?? "" : a.getAttribute("href") ?? "") : "";
			if (card && host.onOpenDoor && (t.closest?.(".mappa-door") || (a && href === card.dataset.door))) {
				const node = this.doc.find(Number(card.dataset.id));
				if (node && card.dataset.door) return host.onOpenDoor(card.dataset.door, this.doc.pathOf(node));
			}
			if (a) {
				if (href) host.onOpenLink(href, a.classList.contains("internal-link"));
				return;
			}
			host.onOpen();
		});

		if (parent) parent.appendChild(this.el);
		this.watch();
	}

	private updateTitle() {
		this.titleEl.textContent = plainText(this.doc.rootLabel());
	}

	/** рисуем, когда вклейка оказалась на экране и знает свою ширину */
	private watch() {
		if (typeof ResizeObserver === "undefined") {
			requestAnimationFrame(() => this.fit());
			return;
		}
		this.observer = new ResizeObserver(() => this.fit());
		this.observer.observe(this.box);
	}

	/** есть ли на карте ссылки — только такие могут стать дверями */
	get hasLinks(): boolean {
		for (const n of this.doc.walk()) if (n.text.includes("[[")) return true;
		return false;
	}

	/** есть ли на карте узлы с id или ссылки — им нужен свежий индекс (двойники, нити) */
	get hasIds(): boolean {
		for (const n of this.doc.walk()) if (n.bid || n.text.includes("[[")) return true;
		return false;
	}

	/** перерисовать (двери появились или исчезли) */
	refresh() {
		if (this.destroyed || !this.rendered) return;
		this.canvas.rebuild();
		this.refit(false);
	}

	/** заметки в окнах поменялись; files — файлы появились или исчезли */
	refreshWindows(files = false) {
		if (this.destroyed || !this.rendered || !this.canvas.hasEmbeds()) return;
		if (files) this.refresh();
		else this.canvas.refreshWindows();
	}

	setDoc(doc: MapDoc) {
		// карта стала схемой или наоборот — холст другой
		if ((this.canvas instanceof SchemaCanvas) !== isPlaced(doc.kind)) {
			this.canvas.destroy();
			this.canvas.stage.remove();
			this.canvas = isPlaced(doc.kind) ? new SchemaCanvas(this.box, this.canvasOpts) : new MapCanvas(this.box, this.canvasOpts);
		}
		this.doc = doc;
		this.updateTitle();
		this.rendered = false;
		this.fit();
	}

	/** вписать карту в ширину вклейки (в окне — целиком) */
	fit() {
		if (this.destroyed) return;
		const w = this.box.clientWidth;
		const h = this.box.clientHeight;
		if (!w || (this.bare && !h)) return;
		if (!this.rendered) {
			this.rendered = this.canvas.setDoc(this.doc);
			if (!this.rendered) return;
			this.canvas.afterFonts(() => !this.destroyed && this.refit(true));
		} else if (w === this.lastWidth && (!this.bare || h === this.lastHeight)) return;
		this.refit(false);
	}

	private refit(remeasure: boolean) {
		if (remeasure) this.canvas.relayout();
		const w = this.box.clientWidth;
		const h = this.box.clientHeight;
		this.lastWidth = w;
		this.lastHeight = h;
		const cw = this.canvas.width;
		const ch = this.canvas.height;
		if (!cw || !ch) return;
		if (this.bare) {
			// окно: вся карта целиком, посередине; крупнее, чем есть, не делаем
			const s = Math.min(1, w / cw, h / ch);
			const left = (w - cw * s) / 2;
			const top = (h - ch * s) / 2;
			this.canvas.stage.style.transform = `translate(${left}px, ${top}px) scale(${s})`;
			return;
		}
		const s = Math.min(1, w / cw);
		const left = Math.max(0, (w - cw * s) / 2);
		this.canvas.stage.style.transform = `translate(${left}px, 0) scale(${s})`;
		this.box.style.height = `${Math.ceil(ch * s)}px`;
	}

	destroy() {
		this.destroyed = true;
		this.observer?.disconnect();
		this.observer = null;
	}
}
