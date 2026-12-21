// Карта картинкой: PNG крупнее экрана, чтобы при увеличении читался весь текст.
// Рисуем сами на холсте canvas по тому, что уже разложено на экране: места карточек, строки текста,
// линии, области и цвета берутся из DOM и стилей темы. Так картинка выглядит как карта, а холст
// не «портится» (SVG с HTML внутри на iPad запрещает читать пиксели).
// Большая карта рисуется полосами, а PNG собирается потоком (fflate): ни один холст не выходит
// за предел iPad, и вся картинка целиком в памяти не лежит.

import { Zlib } from "fflate";

/** что рисуется: холст карты или схемы — лист, его размер, слой линий (0.7.0: и схема) */
export interface ImageSource {
	readonly stage: HTMLElement;
	readonly width: number;
	readonly height: number;
	readonly links: SVGSVGElement;
}

export interface ImageOptions {
	/** во сколько раз крупнее карты на холсте; меньше — если картинка вышла бы слишком большой */
	scale?: number;
	/** предел точек на картинку */
	maxPixels?: number;
	/** предел стороны картинки */
	maxSide?: number;
	/** сколько готово: 0…1 */
	onProgress?: (done: number) => void;
	/** глубина: карта в окне доски рисуется своей картинкой (0.10), глубже — нет */
	depth?: number;
}

export interface MapImage {
	png: Uint8Array;
	width: number;
	height: number;
	scale: number;
}

interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** шаг рисования: что и где (по высоте — чтобы полоса рисовала только своё) */
interface Op {
	y0: number;
	y1: number;
	draw(ctx: CanvasRenderingContext2D): void;
	/** значок SVG картинкой: если WebKit из-за него запретит читать холст — рисуем без значков */
	svg?: boolean;
}

interface Shadow {
	x: number;
	y: number;
	spread: number;
	color: string;
	inset: boolean;
}

/** черта под текстом или через него — от предков до текста */
interface Deco {
	underline: string | null;
	strike: string | null;
}

const BAND_PIXELS = 4_000_000;

/** во сколько раз крупнее: хотим 3, но не больше пределов; мельче карты на экране — никогда */
export function chooseScale(w: number, h: number, o: ImageOptions = {}): number {
	const want = o.scale ?? 3;
	const maxPx = o.maxPixels ?? 24_000_000;
	const maxSide = o.maxSide ?? 16_000;
	const s = Math.min(want, Math.sqrt(maxPx / Math.max(1, w * h)), maxSide / Math.max(1, w, h));
	return Math.max(1, Math.floor(s * 100) / 100);
}

/** карта с холста — в PNG */
export async function mapImage(canvas: ImageSource, o: ImageOptions = {}): Promise<MapImage> {
	const stage = canvas.stage;
	const doc = stage.ownerDocument;
	const win = doc.defaultView;
	if (!win) throw new Error("карта не на экране");
	try {
		await (doc as Document & { fonts?: FontFaceSet }).fonts?.ready;
	} catch {
		/* шрифты — как есть */
	}
	const W0 = canvas.width;
	const H0 = canvas.height;
	if (!W0 || !H0) throw new Error("карта ещё не на экране");

	const ops: Op[] = [];
	const scene = new Scene(stage, W0, win, o.depth ?? 0);
	scene.collect(canvas.links, ops);
	await scene.ready();

	const scale = chooseScale(W0, H0, o);
	try {
		return await render(doc, win, ops, scene.page, W0, H0, scale, o);
	} catch (err) {
		// холст «испорчен» значком SVG (так бывает в WebKit) — без значков, но картинка будет
		if (!(err instanceof Error && err.name === "SecurityError")) throw err;
		return render(doc, win, ops.filter((op) => !op.svg), scene.page, W0, H0, scale, o);
	}
}

async function render(doc: Document, win: Window, ops: Op[], page: string, W0: number, H0: number, scale: number, o: ImageOptions): Promise<MapImage> {
	const W = Math.max(1, Math.round(W0 * scale));
	const H = Math.max(1, Math.round(H0 * scale));
	const bandH = Math.max(16, Math.min(H, Math.floor(BAND_PIXELS / W)));
	const cv = doc.createElement("canvas");
	cv.width = W;
	cv.height = bandH;
	const ctx = cv.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | null;
	if (!ctx) throw new Error("холст для картинки не создать");
	const png = new PngWriter(W, H);
	try {
		await bands(ctx, win, ops, page, W, H, bandH, scale, png, o);
	} finally {
		cv.width = cv.height = 0;
	}
	return { png: png.finish(), width: W, height: H, scale };
}

async function bands(ctx: CanvasRenderingContext2D, win: Window, ops: Op[], page: string, W: number, H: number, bandH: number, scale: number, png: PngWriter, o: ImageOptions) {
	for (let y = 0; y < H; y += bandH) {
		const h = Math.min(bandH, H - y);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = page;
		ctx.fillRect(0, 0, W, bandH);
		ctx.setTransform(scale, 0, 0, scale, 0, -y);
		const top = y / scale - 4;
		const bottom = (y + h) / scale + 4;
		for (const op of ops) {
			if (op.y1 < top || op.y0 > bottom) continue;
			ctx.save();
			try {
				op.draw(ctx);
			} catch {
				/* что не нарисовалось — пропускаем, картинка важнее */
			}
			ctx.restore();
		}
		png.rows(ctx.getImageData(0, 0, W, h).data, h);
		o.onProgress?.(Math.min(1, (y + h) / H));
		// дать экрану ожить между полосами
		await new Promise<void>((r) => win.setTimeout(r, 0));
	}
}

/** что нарисовать: собирается один раз из DOM холста */
class Scene {
	readonly page: string;
	private readonly sr: DOMRect;
	private readonly k: number;
	private readonly loading: Promise<void>[] = [];
	private readonly probeParent: HTMLElement;
	private readonly measure: CanvasRenderingContext2D | null;

	constructor(
		private readonly stage: HTMLElement,
		w0: number,
		private readonly win: Window,
		private readonly depth = 0,
	) {
		this.sr = stage.getBoundingClientRect();
		this.k = this.sr.width / w0 || 1;
		this.probeParent = stage;
		this.page = this.probe("var(--mappa-page)", "#f2e9d4");
		this.measure = stage.ownerDocument.createElement("canvas").getContext("2d");
	}

	ready(): Promise<void> {
		return Promise.all(this.loading).then(() => undefined);
	}

	/** цвет по CSS (переменные темы) — через пробный элемент */
	private probe(css: string, fallback: string): string {
		const d = this.stage.ownerDocument;
		const p = d.createElement("span");
		p.style.cssText = `position:absolute;visibility:hidden;color:${css}`;
		this.probeParent.appendChild(p);
		const c = color(this.win.getComputedStyle(p).color);
		p.remove();
		return c ?? fallback;
	}

	/** экранный прямоугольник → место на холсте карты */
	private box(r: DOMRect | DOMRectReadOnly): Box {
		return { x: (r.left - this.sr.left) / this.k, y: (r.top - this.sr.top) / this.k, w: r.width / this.k, h: r.height / this.k };
	}

	collect(links: SVGSVGElement, ops: Op[]) {
		const css = (e: Element) => this.win.getComputedStyle(e);
		// области — под всем
		for (const a of Array.from(this.stage.querySelectorAll<HTMLElement>(".mappa-area"))) this.element(a, ops, { underline: null, strike: null }, null);
		// линии (у схемы — и залитые: области, стрелки)
		for (const p of Array.from(links.querySelectorAll<SVGPathElement>("path"))) {
			const cs = css(p);
			if (cs.display === "none" || cs.visibility === "hidden") continue;
			const stroke = cs.stroke === "none" ? null : color(cs.stroke);
			const fill = cs.fill === "none" ? null : color(cs.fill);
			const d = p.getAttribute("d");
			if ((!stroke && !fill) || !d) continue;
			if (fill) {
				let fb: Box = { x: 0, y: 0, w: 0, h: 1e9 };
				try {
					const b = p.getBBox();
					fb = { x: b.x, y: b.y, w: b.width, h: b.height };
				} catch {
					/* без рамки */
				}
				ops.push({
					y0: fb.y,
					y1: fb.y + fb.h,
					draw: (ctx) => {
						ctx.fillStyle = fill;
						ctx.fill(new Path2D(d));
					},
				});
			}
			if (!stroke) continue;
			const width = parseFloat(cs.strokeWidth) || 1;
			const dash = (cs.strokeDasharray && cs.strokeDasharray !== "none" ? cs.strokeDasharray.split(/[\s,]+/).map((v) => parseFloat(v)).filter((v) => !isNaN(v)) : []) as number[];
			const cap = (cs.strokeLinecap || "round") as CanvasLineCap;
			const join = (cs.strokeLinejoin || "round") as CanvasLineJoin;
			let bb: Box = { x: 0, y: 0, w: 0, h: 1e9 };
			try {
				const b = p.getBBox();
				bb = { x: b.x, y: b.y, w: b.width, h: b.height };
			} catch {
				/* без рамки — рисуем во всех полосах */
			}
			ops.push({
				y0: bb.y - width,
				y1: bb.y + bb.h + width,
				draw: (ctx) => {
					ctx.strokeStyle = stroke;
					ctx.lineWidth = width;
					ctx.lineCap = cap;
					ctx.lineJoin = join;
					if (dash.length) ctx.setLineDash(dash);
					ctx.stroke(new Path2D(d));
				},
			});
		}
		// карточки — по порядку на холсте: пояснения поверх тени своей карточки; у схемы — и подписи связей и областей
		for (const n of Array.from(this.stage.querySelectorAll<HTMLElement>(":scope > .mappa-node, :scope > .mappa-sch-label, :scope > .mappa-sch-area-label"))) this.element(n, ops, { underline: null, strike: null }, null);
	}

	/** элемент со всем содержимым: рамка, фон, тени, текст, значки */
	private element(el: Element, ops: Op[], deco: Deco, clip: Box | null) {
		const cs = this.win.getComputedStyle(el);
		if (cs.display === "none" || cs.visibility === "hidden") return;
		if (skip(el)) return;
		if (el instanceof SVGSVGElement) {
			this.svg(el, cs, ops, clip);
			return;
		}
		if (el.tagName === "BR") return;
		// живая карта в окне доски (0.10): своя картинка — в место её листа
		if (el.classList.contains("mappa-figure") && el.classList.contains("is-bare")) {
			if (this.depth < 1) this.nested(el as HTMLElement, ops, clip);
			return;
		}
		// картинка на карте (0.6.3): рисуется как есть; если WebKit из-за неё запретит читать холст — без неё
		if (el.tagName === "IMG") {
			const img = el as HTMLImageElement;
			const r = img.getBoundingClientRect();
			if (!img.complete || !img.naturalWidth || r.width <= 0 || r.height <= 0) return;
			const b = this.box(r);
			const cut = clip;
			// обложка книги (0.12) обрезана по рамке (object-fit: cover) — и на картинке так же, без растяжки
			const cover = cs.objectFit === "cover";
			ops.push({
				y0: b.y,
				y1: b.y + b.h,
				svg: true,
				draw: (ctx) => {
					ctx.save();
					if (cut) {
						ctx.beginPath();
						ctx.rect(cut.x, cut.y, cut.w, cut.h);
						ctx.clip();
					}
					const iw = img.naturalWidth;
					const ih = img.naturalHeight;
					if (cover && iw > 0 && ih > 0 && b.w > 0 && b.h > 0) {
						const want = b.w / b.h;
						let sw = iw;
						let sh = ih;
						if (iw / ih > want) sw = ih * want;
						else sh = iw / want;
						ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, b.x, b.y, b.w, b.h);
					} else ctx.drawImage(img, b.x, b.y, b.w, b.h);
					ctx.restore();
				},
			});
			return;
		}
		const own = ownDeco(cs);
		const next: Deco = { underline: own.underline ?? deco.underline, strike: own.strike ?? deco.strike };
		const inline = cs.display === "inline";
		const rects = inline ? Array.from(el.getClientRects()) : [el.getBoundingClientRect()];
		for (const r of rects) {
			if (r.width <= 0 || r.height <= 0) continue;
			this.paintBox(this.box(r), cs, ops, inline);
		}
		if (el.classList.contains("mappa-check") && (el as HTMLElement).dataset.task !== " ") this.tick(this.box(el.getBoundingClientRect()), ops, el);
		let inner = clip;
		if (!inline && cs.overflow !== "visible" && cs.overflow !== "") {
			const b = this.box(el.getBoundingClientRect());
			inner = clip ? intersect(clip, b) : b;
		}
		for (const c of Array.from(el.childNodes)) {
			if (c.nodeType === 3) this.text(c as Text, cs, next, ops, inner);
			else if (c.nodeType === 1) this.element(c as Element, ops, next, inner);
		}
	}

	/** фон, тени и рамка одного прямоугольника */
	private paintBox(b: Box, cs: CSSStyleDeclaration, ops: Op[], inline: boolean) {
		const bg = color(cs.backgroundColor);
		const shadows = inline ? [] : parseShadows(cs.boxShadow);
		const radius = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, b.w / 2, b.h / 2);
		const sides = (["Top", "Right", "Bottom", "Left"] as const).map((s) => ({
			side: s,
			w: parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) || 0,
			style: cs.getPropertyValue(`border-${s.toLowerCase()}-style`),
			color: color(cs.getPropertyValue(`border-${s.toLowerCase()}-color`)),
		}));
		const hasBorder = sides.some((s) => s.w > 0 && s.color && s.style !== "none" && s.style !== "hidden");
		if (!bg && !shadows.length && !hasBorder) return;
		const reach = Math.max(0, ...shadows.filter((s) => !s.inset).map((s) => Math.abs(s.y) + Math.abs(s.spread)));
		ops.push({
			y0: b.y - reach,
			y1: b.y + b.h + reach,
			draw: (ctx) => {
				// внешние тени: первая в списке — сверху, рисуем с конца
				for (const s of [...shadows].reverse()) {
					if (s.inset) continue;
					ctx.fillStyle = s.color;
					shape(ctx, b.x + s.x - s.spread, b.y + s.y - s.spread, b.w + 2 * s.spread, b.h + 2 * s.spread, radius ? radius + s.spread : 0);
					ctx.fill();
				}
				if (bg) {
					ctx.fillStyle = bg;
					shape(ctx, b.x, b.y, b.w, b.h, radius);
					ctx.fill();
				}
				// внутренние тени — кольцом внутри рамки (двойная рамка картуша, вдавленная галочка)
				for (const s of [...shadows].reverse()) {
					if (!s.inset) continue;
					const x0 = Math.max(b.x, b.x + s.x + s.spread);
					const y0 = Math.max(b.y, b.y + s.y + s.spread);
					const x1 = Math.min(b.x + b.w, b.x + b.w + s.x - s.spread);
					const y1 = Math.min(b.y + b.h, b.y + b.h + s.y - s.spread);
					ctx.fillStyle = s.color;
					ctx.beginPath();
					ctx.rect(b.x, b.y, b.w, b.h);
					if (x1 > x0 && y1 > y0) ctx.rect(x0, y0, x1 - x0, y1 - y0);
					ctx.fill("evenodd");
				}
				if (!hasBorder) return;
				const uniform = sides.every((s) => s.w === sides[0].w && s.style === sides[0].style && s.color === sides[0].color);
				if (radius > 0 && uniform) {
					const s = sides[0];
					if (!s.color || s.w <= 0) return;
					ctx.strokeStyle = s.color;
					ctx.lineWidth = s.w;
					dashFor(ctx, s.style, s.w);
					shape(ctx, b.x + s.w / 2, b.y + s.w / 2, b.w - s.w, b.h - s.w, Math.max(0, radius - s.w / 2));
					ctx.stroke();
					return;
				}
				// тонкие стороны раньше толстых: цветная кромка ложится поверх углов рамки
				for (const s of [...sides].sort((a, c) => a.w - c.w)) {
					if (s.w <= 0 || !s.color || s.style === "none" || s.style === "hidden") continue;
					const solid = s.style !== "dashed" && s.style !== "dotted";
					if (solid) {
						ctx.fillStyle = s.color;
						if (s.side === "Top") ctx.fillRect(b.x, b.y, b.w, s.w);
						else if (s.side === "Bottom") ctx.fillRect(b.x, b.y + b.h - s.w, b.w, s.w);
						else if (s.side === "Left") ctx.fillRect(b.x, b.y, s.w, b.h);
						else ctx.fillRect(b.x + b.w - s.w, b.y, s.w, b.h);
						continue;
					}
					ctx.strokeStyle = s.color;
					ctx.lineWidth = s.w;
					ctx.lineCap = "butt";
					dashFor(ctx, s.style, s.w);
					ctx.beginPath();
					const m = s.w / 2;
					if (s.side === "Top") {
						ctx.moveTo(b.x, b.y + m);
						ctx.lineTo(b.x + b.w, b.y + m);
					} else if (s.side === "Bottom") {
						ctx.moveTo(b.x, b.y + b.h - m);
						ctx.lineTo(b.x + b.w, b.y + b.h - m);
					} else if (s.side === "Left") {
						ctx.moveTo(b.x + m, b.y);
						ctx.lineTo(b.x + m, b.y + b.h);
					} else {
						ctx.moveTo(b.x + b.w - m, b.y);
						ctx.lineTo(b.x + b.w - m, b.y + b.h);
					}
					ctx.stroke();
					ctx.setLineDash([]);
				}
			},
		});
	}

	/** текст — по словам, там же, где он стоит на экране (переносы строк — как в карточке) */
	private text(t: Text, cs: CSSStyleDeclaration, deco: Deco, ops: Op[], clip: Box | null) {
		const raw = t.data;
		if (!raw.trim()) return;
		const fill = color(cs.color);
		if (!fill) return;
		const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
		const upper = cs.textTransform === "uppercase";
		const spacing = parseFloat(cs.letterSpacing) || 0;
		const range = t.ownerDocument.createRange();
		const words: { s: string; b: Box }[] = [];
		const re = /\S+/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(raw))) {
			range.setStart(t, m.index);
			range.setEnd(t, m.index + m[0].length);
			const rs = Array.from(range.getClientRects()).filter((r) => r.width > 0);
			if (rs.length <= 1) {
				if (rs[0]) words.push({ s: m[0], b: this.box(rs[0]) });
				continue;
			}
			// слово разорвано переносом — по буквам
			for (let i = 0; i < m[0].length; i++) {
				range.setStart(t, m.index + i);
				range.setEnd(t, m.index + i + 1);
				const r = range.getClientRects()[0];
				if (r && r.width > 0) words.push({ s: m[0][i], b: this.box(r) });
			}
		}
		range.detach();
		if (!words.length) return;
		const mctx = this.measure;
		let ascent = 0;
		let descent = 0;
		if (mctx) {
			mctx.font = font;
			const mm = mctx.measureText("Hgй");
			ascent = mm.fontBoundingBoxAscent ?? 0;
			descent = mm.fontBoundingBoxDescent ?? 0;
		}
		const y0 = Math.min(...words.map((w) => w.b.y));
		const y1 = Math.max(...words.map((w) => w.b.y + w.b.h));
		ops.push({
			y0,
			y1,
			draw: (ctx) => {
				if (clip) {
					ctx.beginPath();
					ctx.rect(clip.x, clip.y, clip.w, clip.h);
					ctx.clip();
				}
				ctx.font = font;
				ctx.fillStyle = fill;
				ctx.textBaseline = "alphabetic";
				ctx.textAlign = "left";
				const withSpacing = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
				if (spacing && "letterSpacing" in withSpacing) withSpacing.letterSpacing = `${spacing}px`;
				for (const w of words) {
					const s = upper ? w.s.toUpperCase() : w.s;
					const a = ascent || w.b.h * 0.8;
					const dsc = descent || w.b.h * 0.2;
					const base = w.b.y + (w.b.h - (a + dsc)) / 2 + a;
					ctx.fillText(s, w.b.x, base);
					const lw = Math.max(1, parseFloat(cs.fontSize) / 16);
					if (deco.underline) {
						ctx.fillStyle = deco.underline;
						ctx.fillRect(w.b.x, base + lw * 1.5, w.b.w, lw);
						ctx.fillStyle = fill;
					}
					if (deco.strike) {
						ctx.fillStyle = deco.strike;
						ctx.fillRect(w.b.x, base - a * 0.3, w.b.w, lw);
						ctx.fillStyle = fill;
					}
				}
			},
		});
	}

	/** значок SVG: копия с цветами и толщиной из стилей — картинкой той же чёткости, что и вся карта */
	private svg(el: SVGSVGElement, cs: CSSStyleDeclaration, ops: Op[], clip: Box | null) {
		const r = el.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) return;
		const b = this.box(r);
		const clone = el.cloneNode(true) as SVGSVGElement;
		const src = [el, ...Array.from(el.querySelectorAll("*"))];
		const dst = [clone, ...Array.from(clone.querySelectorAll("*"))];
		src.forEach((s, i) => {
			const c = this.win.getComputedStyle(s);
			const d = dst[i];
			for (const [attr, v] of [
				["fill", c.fill],
				["stroke", c.stroke],
				["stroke-width", c.strokeWidth],
				["stroke-linecap", c.strokeLinecap],
				["stroke-linejoin", c.strokeLinejoin],
			] as const) {
				if (!v) continue;
				const col = attr === "fill" || attr === "stroke" ? (v === "none" ? "none" : (color(v) ?? "none")) : v;
				d.setAttribute(attr, col);
			}
		});
		clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
		// крупнее: картинка той же чёткости, что и весь PNG
		clone.setAttribute("width", String(Math.ceil(b.w * 4)));
		clone.setAttribute("height", String(Math.ceil(b.h * 4)));
		if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${r.width} ${r.height}`);
		const xml = new XMLSerializer().serializeToString(clone);
		const img = new Image();
		let ok = false;
		this.loading.push(
			new Promise<void>((res) => {
				img.onload = () => {
					ok = true;
					res();
				};
				img.onerror = () => res();
				img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
			}),
		);
		void cs;
		ops.push({
			y0: b.y,
			y1: b.y + b.h,
			svg: true,
			draw: (ctx) => {
				if (!ok) return;
				if (clip) {
					ctx.beginPath();
					ctx.rect(clip.x, clip.y, clip.w, clip.h);
					ctx.clip();
				}
				ctx.drawImage(img, b.x, b.y, b.w, b.h);
			},
		});
	}

	/** карта, схема или доска внутри окна (0.10): своя сцена со своим масштабом — картинкой той же чёткости.
	 *  Текст и линии внутри уменьшены ещё раз (окно вписывает карту), поэтому одной сценой их не нарисовать */
	private nested(fig: HTMLElement, ops: Op[], clip: Box | null) {
		const stage = fig.querySelector<HTMLElement>(".mappa-stage");
		const links = stage?.querySelector<SVGSVGElement>(":scope > svg.mappa-links, :scope > svg.mappa-sch-svg") ?? null;
		const w = stage?.offsetWidth ?? 0;
		const h = stage?.offsetHeight ?? 0;
		if (!stage || !links || !w || !h) return;
		const b = this.box(stage.getBoundingClientRect());
		if (b.w <= 0 || b.h <= 0) return;
		let img: HTMLImageElement | null = null;
		// пикселей — как у всей картинки (она крупнее карты втрое)
		const scale = Math.min(4, (b.w * 3) / w);
		this.loading.push(
			mapImage({ stage, links, width: w, height: h }, { scale, maxPixels: 8_000_000, depth: this.depth + 1 })
				.then(
					(m) =>
						new Promise<void>((res) => {
							const url = URL.createObjectURL(new Blob([m.png as Uint8Array<ArrayBuffer>], { type: "image/png" }));
							const i = new Image();
							i.onload = () => {
								img = i;
								res();
							};
							i.onerror = () => {
								URL.revokeObjectURL(url);
								res();
							};
							i.src = url;
						}),
				)
				.catch(() => undefined),
		);
		const cut = clip;
		ops.push({
			y0: b.y,
			y1: b.y + b.h,
			draw: (ctx) => {
				if (!img) return;
				if (cut) {
					ctx.beginPath();
					ctx.rect(cut.x, cut.y, cut.w, cut.h);
					ctx.clip();
				}
				ctx.drawImage(img, b.x, b.y, b.w, b.h);
			},
		});
	}

	/** пиксельная галочка задачи (в CSS она — ::after, в DOM её нет) */
	private tick(b: Box, ops: Op[], el: Element) {
		const ink = color(this.win.getComputedStyle(el.closest(".mappa-node") ?? el).getPropertyValue("--mappa-ink")) ?? this.probe("var(--mappa-ink)", "#2a2016");
		const px = ["......#", ".....##", "#...###", "##.###.", "#####..", ".###...", "..#...."];
		const inset = b.w * 0.12;
		const cell = (b.w - 2 * inset) / 7;
		ops.push({
			y0: b.y,
			y1: b.y + b.h,
			draw: (ctx) => {
				ctx.fillStyle = ink;
				px.forEach((row, y) => {
					for (let x = 0; x < row.length; x++) if (row[x] === "#") ctx.fillRect(b.x + inset + x * cell, b.y + inset + y * cell, cell + 0.02, cell + 0.02);
				});
			},
		});
	}
}

/** что на картинку не идёт: «+», «−» у развёрнутой ветки, «i» у выбранного пояснения, поле правки */
function skip(el: Element): boolean {
	const c = el.classList;
	if (c.contains("mappa-handle")) return true;
	if (c.contains("mappa-note-fold")) return true;
	if (c.contains("mappa-fold") && !el.parentElement?.classList.contains("is-collapsed")) return true;
	return false;
}

function intersect(a: Box, b: Box): Box {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

function ownDeco(cs: CSSStyleDeclaration): { underline: string | null; strike: string | null } {
	const line = cs.textDecorationLine || cs.getPropertyValue("text-decoration-line") || "";
	const c = color(cs.textDecorationColor) ?? color(cs.color);
	return { underline: /underline/.test(line) ? c : null, strike: /line-through/.test(line) ? c : null };
}

function dashFor(ctx: CanvasRenderingContext2D, style: string, w: number) {
	if (style === "dashed") ctx.setLineDash([Math.max(2, w * 3), Math.max(2, w * 2)]);
	else if (style === "dotted") ctx.setLineDash([w, w]);
	else ctx.setLineDash([]);
}

/** прямоугольник или со скруглёнными углами */
function shape(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
	ctx.beginPath();
	if (r <= 0) {
		ctx.rect(x, y, w, h);
		return;
	}
	r = Math.min(r, w / 2, h / 2);
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + w, y, x + w, y + h, r);
	ctx.arcTo(x + w, y + h, x, y + h, r);
	ctx.arcTo(x, y + h, x, y, r);
	ctx.arcTo(x, y, x + w, y, r);
	ctx.closePath();
}

/** цвет из getComputedStyle → то, что понимает canvas; null — прозрачный */
export function color(v: string | null | undefined): string | null {
	if (!v) return null;
	const s = v.trim();
	if (!s || s === "none" || s === "transparent") return null;
	let m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
	if (m) {
		const a = alpha(m[4]);
		return a <= 0 ? null : `rgba(${+m[1]}, ${+m[2]}, ${+m[3]}, ${a})`;
	}
	m = /^color\(\s*srgb\s+([-\d.e]+)\s+([-\d.e]+)\s+([-\d.e]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(s);
	if (m) {
		const a = alpha(m[4]);
		const c = (x: string) => Math.round(Math.max(0, Math.min(1, parseFloat(x))) * 255);
		return a <= 0 ? null : `rgba(${c(m[1])}, ${c(m[2])}, ${c(m[3])}, ${a})`;
	}
	if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
	return s;
}

function alpha(a: string | undefined): number {
	if (a === undefined) return 1;
	return a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
}

/** box-shadow из getComputedStyle: «rgb(…) 2px 2px 0px 0px, rgb(…) 0px 0px 0px 3px inset» */
export function parseShadows(v: string | null | undefined): Shadow[] {
	if (!v || v === "none") return [];
	const parts: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of v) {
		if (ch === "(") depth++;
		if (ch === ")") depth--;
		if (ch === "," && depth === 0) {
			parts.push(cur);
			cur = "";
		} else cur += ch;
	}
	if (cur.trim()) parts.push(cur);
	const out: Shadow[] = [];
	for (const p of parts) {
		const inset = /\binset\b/.test(p);
		const colorMatch = /(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b|transparent)/i.exec(p);
		const c = color(colorMatch?.[1] ?? null);
		const nums = (p.replace(colorMatch?.[1] ?? "", "").match(/-?[\d.]+px|-?[\d.]+(?=\s|$)/g) ?? []).map((n) => parseFloat(n));
		if (!c || nums.length < 2) continue;
		out.push({ x: nums[0], y: nums[1], spread: nums[3] ?? 0, color: c, inset });
	}
	return out;
}

// ── PNG потоком ──

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

function crc32(parts: Uint8Array[]): number {
	let c = 0xffffffff;
	for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

export class PngWriter {
	private readonly parts: Uint8Array[] = [];
	private readonly z: Zlib;
	private size = 0;

	constructor(
		private readonly w: number,
		private readonly h: number,
	) {
		this.push(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
		const ihdr = new Uint8Array(13);
		const v = new DataView(ihdr.buffer);
		v.setUint32(0, w);
		v.setUint32(4, h);
		ihdr[8] = 8; // 8 бит
		ihdr[9] = 2; // RGB: фон карты непрозрачный
		this.chunk("IHDR", ihdr);
		this.z = new Zlib({ level: 6 }, (data) => {
			if (data.length) this.chunk("IDAT", data.slice());
		});
	}

	/** h строк из RGBA холста; фильтр Sub — ровный фон сжимается в ничто */
	rows(rgba: Uint8ClampedArray, h: number) {
		const w = this.w;
		const stride = 1 + w * 3;
		const out = new Uint8Array(stride * h);
		for (let y = 0; y < h; y++) {
			const o = y * stride;
			out[o] = 1;
			let src = y * w * 4;
			let pr = 0;
			let pg = 0;
			let pb = 0;
			for (let x = 0; x < w; x++) {
				const r = rgba[src];
				const g = rgba[src + 1];
				const b = rgba[src + 2];
				const d = o + 1 + x * 3;
				out[d] = (r - pr) & 255;
				out[d + 1] = (g - pg) & 255;
				out[d + 2] = (b - pb) & 255;
				pr = r;
				pg = g;
				pb = b;
				src += 4;
			}
		}
		this.z.push(out);
	}

	finish(): Uint8Array {
		this.z.push(new Uint8Array(0), true);
		this.chunk("IEND", new Uint8Array(0));
		const all = new Uint8Array(this.size);
		let at = 0;
		for (const p of this.parts) {
			all.set(p, at);
			at += p.length;
		}
		void this.h;
		return all;
	}

	private push(p: Uint8Array) {
		this.parts.push(p);
		this.size += p.length;
	}

	private chunk(type: string, data: Uint8Array) {
		const head = new Uint8Array(8);
		const v = new DataView(head.buffer);
		v.setUint32(0, data.length);
		for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
		const tail = new Uint8Array(4);
		new DataView(tail.buffer).setUint32(0, crc32([head.subarray(4), data]));
		this.push(head);
		this.push(data);
		this.push(tail);
	}
}
