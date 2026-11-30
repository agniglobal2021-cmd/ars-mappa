// Вклейка карты в заметку: рамка как у картинок темы, карта вписана по ширине, подпись «Карта · …».
// Касание открывает правку во весь экран, касание ссылки — ссылку.

import { plainText } from "./inline";
import { MapDoc } from "./model";
import { MapCanvas } from "./render";

export interface FigureHost {
	/** открыть правку во весь экран */
	onOpen(): void;
	/** показать список текстом (только в режиме редактирования заметки) */
	onShowText?(): void;
	onOpenLink(href: string, internal: boolean): void;
	linkExists?(target: string): boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICONS: Record<string, string[]> = {
	edit: ["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"],
	text: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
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
	private readonly canvas: MapCanvas;
	private readonly titleEl: HTMLElement;
	private observer: ResizeObserver | null = null;
	private rendered = false;
	private lastWidth = 0;
	private destroyed = false;

	constructor(
		parent: HTMLElement | null,
		private doc: MapDoc,
		host: FigureHost,
	) {
		const d = (parent?.ownerDocument ?? document) as Document;
		this.el = d.createElement("div");
		this.el.className = "mappa-figure";
		const frame = d.createElement("div");
		frame.className = "mappa-frame";
		this.box = d.createElement("div");
		this.box.className = "mappa-static";
		frame.appendChild(this.box);
		this.canvas = new MapCanvas(this.box, { interactive: false, linkExists: host.linkExists });

		const actions = d.createElement("div");
		actions.className = "mappa-actions";
		const add = (name: string, label: string, fn: () => void) => {
			const b = d.createElement("button");
			b.type = "button";
			b.className = "mappa-action clickable-icon";
			b.setAttribute("aria-label", label);
			b.title = label;
			b.appendChild(icon(d, name));
			b.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				fn();
			});
			actions.appendChild(b);
		};
		if (host.onShowText) add("text", "Показать списком", () => host.onShowText!());
		add("edit", "Править во весь экран", () => host.onOpen());
		frame.appendChild(actions);
		this.el.appendChild(frame);

		const cap = d.createElement("div");
		cap.className = "mappa-caption";
		const kind = d.createElement("span");
		kind.className = "mappa-caption-kind";
		kind.textContent = "Карта";
		this.titleEl = d.createElement("span");
		this.titleEl.className = "mappa-caption-title";
		cap.append(kind, this.titleEl);
		this.el.appendChild(cap);
		this.updateTitle();

		// касание вклейки не ставит курсор в заметку: иначе на iPhone выскочит клавиатура заметки
		frame.addEventListener("mousedown", (e) => e.preventDefault());
		frame.addEventListener("click", (e) => {
			const a = (e.target as Element).closest?.("a") as HTMLAnchorElement | null;
			e.preventDefault();
			e.stopPropagation();
			if (a) {
				const internal = a.classList.contains("internal-link");
				const href = internal ? a.dataset.href ?? a.getAttribute("href") ?? "" : a.getAttribute("href") ?? "";
				if (href) host.onOpenLink(href, internal);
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

	setDoc(doc: MapDoc) {
		this.doc = doc;
		this.updateTitle();
		this.rendered = false;
		this.fit();
	}

	/** вписать карту в ширину вклейки */
	fit() {
		if (this.destroyed) return;
		const w = this.box.clientWidth;
		if (!w) return;
		if (!this.rendered) {
			this.rendered = this.canvas.setDoc(this.doc);
			if (!this.rendered) return;
			this.canvas.afterFonts(() => !this.destroyed && this.refit(true));
		} else if (w === this.lastWidth) return;
		this.refit(false);
	}

	private refit(remeasure: boolean) {
		if (remeasure) this.canvas.relayout();
		const w = this.box.clientWidth;
		this.lastWidth = w;
		const cw = this.canvas.width;
		const ch = this.canvas.height;
		if (!cw || !ch) return;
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
