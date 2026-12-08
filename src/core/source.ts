// Источники (0.12): мысль, весь текст которой — одна ссылка на книгу, место в книге или сайт, —
// карточка-источник, с первого взгляда видно, откуда мысль.
//   книга — ссылка на карточку книги Читальни: `[[Лев Толстой — Война и мир]]` — корешок с обложкой,
//           автор, полка и сколько прочитано;
//   место — ссылка Читальни на выделение или закладку: `[«Он вошёл…»](obsidian://ars-reader?book=…&at=…)` —
//           закладка цвета выделения, цитата, своя заметка к ней, глава и процент;
//   сайт  — `https://…` или `[подпись](https://…)` — подпись и домен.
// Без плагина это обычные ссылки: карточка книги, книга на этом месте (через Читальню), страница.
// Вид — стиль «Источник» (лазурь, линия точками): поменял его — поменялись все источники карты.
// Модуль не знает про Obsidian: что за книга за ссылкой, говорит sourceOf плагина.

import { Tone } from "./deco";
import { withoutThreads } from "./binding";

/** стиль, который источник получает сам, пока у мысли нет своего */
export const SOURCE_STYLE = "Источник";

/** ссылка мысли-источника, как написана */
export type SourceLink =
	| { kind: "card"; target: string; alias: string | null }
	| { kind: "place"; book: string; at: string; label: string; uri: string }
	| { kind: "web"; url: string; label: string };

/** что за ссылкой (говорит плагин): книга, место в книге или сайт */
export interface SourceInfo {
	kind: "book" | "place" | "web";
	/** название книги или подпись сайта */
	title: string;
	/** авторы книги через запятую */
	author?: string;
	/** полка Читальни: «читаю», «не начал», «дочитал» */
	status?: string;
	/** сколько прочитано, процентов */
	progress?: number;
	/** адрес обложки для <img>; нет — обложка рисуется, как в библиотеке Читальни */
	cover?: string;
	/** место: слова выделения или начало страницы закладки */
	quote?: string;
	/** место: своя заметка к выделению */
	note?: string;
	/** место: «Глава 3 · 42%» */
	where?: string;
	/** место: цвет выделения пигментом темы; у закладки — нет */
	color?: Tone;
	/** место: выделение или закладка */
	mark?: "highlight" | "bookmark";
	/** сайт: домен */
	domain?: string;
	/** книги нет в хранилище (или нет Читальни) — карточка бледная, подпись из ссылки */
	lost?: boolean;
	/** путь к карточке книги */
	card?: string;
}

// ── ссылка мысли ──

const WIKI_RE = /^\[\[([^\]|#^]+?)(?:\|([^\]]*))?\]\]$/;
// подпись со скобками внутри — экранированными; адрес — без пробелов, со скобками одной вложенности
const MD_LINK_RE = /^\[((?:\\.|[^\]\\])*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?\s*\)$/;
const AUTOLINK_RE = /^<((?:https?|obsidian):\/\/[^>\s]+)>$/i;
const BARE_RE = /^((?:https?|obsidian):\/\/\S+)$/i;
const PLACE_URI_RE = /^obsidian:\/\/ars-reader\?(.*)$/;
const WEB_RE = /^https?:\/\/[^\s/?#]+/i;

/** книга и место ссылки Читальни `obsidian://ars-reader?book=…&at=…`; null — не она */
export function parsePlaceUri(uri: string): { book: string; at: string } | null {
	const m = PLACE_URI_RE.exec(uri.trim());
	if (!m) return null;
	let params: URLSearchParams;
	try {
		params = new URLSearchParams(m[1]);
	} catch {
		return null;
	}
	const book = params.get("book") ?? "";
	const at = params.get("at") ?? "";
	return book && at ? { book, at } : null;
}

const unescapeLabel = (s: string) => s.replace(/\\([\\[\]()*_`~])/g, "$1").trim();

/** мысль — источник: весь её видимый текст — одна ссылка на карточку, место в книге или сайт.
 *  Карточка ли книги `[[…]]` — решает плагин (sourceOf); здесь только вид ссылки */
export function soleSource(text: string): SourceLink | null {
	const t = withoutThreads(text).trim();
	if (!t || t.startsWith("!")) return null;
	const w = WIKI_RE.exec(t);
	if (w) {
		const target = w[1].trim();
		return target ? { kind: "card", target, alias: w[2]?.trim() || null } : null;
	}
	let label = "";
	let url = "";
	const md = MD_LINK_RE.exec(t);
	if (md) {
		label = unescapeLabel(md[1]);
		url = md[2];
	} else {
		const a = AUTOLINK_RE.exec(t) ?? BARE_RE.exec(t);
		if (!a) return null;
		url = a[1];
	}
	const place = parsePlaceUri(url);
	if (place) return { kind: "place", book: place.book, at: place.at, label, uri: url };
	if (WEB_RE.test(url)) return { kind: "web", url, label };
	return null;
}

/** домен адреса без www: «ru.wikipedia.org» */
export function domainOf(url: string): string {
	const m = /^https?:\/\/(?:[^@/?#]*@)?([^/?#:]+)/i.exec(url.trim());
	return m ? m[1].replace(/^www\./i, "").toLowerCase() : "";
}

/** имя страницы по адресу: конец пути без расширения, «Каббала»; нет пути — пусто */
export function pageName(url: string): string {
	let path = url.replace(/^https?:\/\/[^/?#]*/i, "").replace(/[?#].*$/, "");
	try {
		path = decodeURIComponent(path);
	} catch {
		// как есть
	}
	const tail = path.split("/").filter(Boolean).pop() ?? "";
	return tail.replace(/\.(html?|php|aspx?)$/i, "").replace(/[_+]/g, " ").replace(/-/g, " ").replace(/\s+/g, " ").trim();
}

/** подпись сайта без своей подписи: домен и конец пути, «ru.wikipedia.org › Каббала» */
export function webTitle(url: string): string {
	const d = domainOf(url);
	const nice = pageName(url);
	return nice ? `${d} › ${nice}` : d;
}

/** сайт на карте: подпись (своя или имя страницы) и домен под ней */
export function webInfo(link: { url: string; label: string }): SourceInfo {
	const domain = domainOf(link.url);
	return { kind: "web", title: link.label || pageName(link.url) || domain || link.url, domain };
}

// ── что пишет мысль-источник ──

/** подпись ссылки, которую Markdown не примет за свою разметку */
export function plainLabel(s: string): string {
	return s
		.replace(/\s+/g, " ")
		.replace(/\[/g, "(")
		.replace(/\]/g, ")")
		.replace(/[*_`~$<>#^\\|]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** начало цитаты: до max букв, по слову, с многоточием */
export function excerpt(text: string, max = 60): string {
	const t = plainLabel(text);
	if (t.length <= max) return t;
	const cut = t.slice(0, max + 1);
	const space = cut.lastIndexOf(" ");
	const head = space > max / 2 ? cut.slice(0, space) : cut.slice(0, max);
	return `${head.replace(/[\s,.;:!?—–…-]+$/, "")}…`;
}

/** мысль-источник на место в книге: подпись — начало цитаты (без плагина видно, что за место) */
export function placeText(uri: string, quote: string, fallback: string): string {
	const q = excerpt(quote);
	const label = q ? `«${q}»` : plainLabel(fallback) || "Место в книге";
	return `[${label}](${uri})`;
}

// ── что в карточке книги: выделения и закладки (формат Читальни 0.7) ──

export interface CardHighlight {
	at: string;
	uri: string;
	/** слово цвета, как в выноске: «жёлтый» */
	color: string;
	text: string;
	note: string;
	/** «Глава 3 · 42%» */
	label: string;
}

export interface CardBookmark {
	at: string;
	uri: string;
	label: string;
	excerpt: string;
}

const HIGHLIGHTS_RE = /^##[ \t]+Выделения[ \t]*#*[ \t]*$/i;
const BOOKMARKS_RE = /^##[ \t]+Закладки[ \t]*#*[ \t]*$/i;
const SECTION_END_RE = /^#{1,2}[ \t]/;
const CALLOUT_RE = /^>[ \t]*\[!quote(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/i;
const PLACE_LINK_RE = /\[([^\]]*)\]\((obsidian:\/\/ars-reader\?[^)\s]*)\)/;
const ITEM_RE = /^[ \t]*[-*+][ \t]/;

function sectionOf(lines: string[], heading: RegExp): [number, number] | null {
	const from = lines.findIndex((l) => heading.test(l));
	if (from < 0) return null;
	let to = from + 1;
	while (to < lines.length && !SECTION_END_RE.test(lines[to])) to++;
	return [from + 1, to];
}

const unescapeQuote = (l: string) => l.replace(/\\([\\`*_#^$<[\]=~|\-+>.)])/g, "$1");

/** выделения и закладки из текста карточки книги — как их пишет Читальня */
export function cardMarks(text: string): { highlights: CardHighlight[]; bookmarks: CardBookmark[] } {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const highlights: CardHighlight[] = [];
	const hs = sectionOf(lines, HIGHLIGHTS_RE);
	if (hs) {
		for (let i = hs[0]; i < hs[1]; i++) {
			const m = CALLOUT_RE.exec(lines[i]);
			if (!m) continue;
			const link = PLACE_LINK_RE.exec(m[2]);
			const place = link ? parsePlaceUri(link[2]) : null;
			let j = i + 1;
			while (j < hs[1] && /^>/.test(lines[j])) j++;
			if (place && link) {
				const body = lines.slice(i + 1, j).map((l) => l.replace(/^>[ \t]?/, ""));
				const gap = body.findIndex((l) => !l.trim());
				const quote = (gap < 0 ? body : body.slice(0, gap)).map(unescapeQuote).join("\n").trim();
				const note = gap < 0 ? "" : body.slice(gap + 1).join("\n").trim();
				highlights.push({ at: place.at, uri: link[2], color: (m[1] ?? "").trim().toLowerCase(), text: quote, note, label: link[1].trim() });
			}
			i = j - 1;
		}
	}
	const bookmarks: CardBookmark[] = [];
	const bs = sectionOf(lines, BOOKMARKS_RE);
	if (bs) {
		for (let i = bs[0]; i < bs[1]; i++) {
			const l = lines[i];
			if (!ITEM_RE.test(l)) continue;
			const link = PLACE_LINK_RE.exec(l);
			const place = link ? parsePlaceUri(link[2]) : null;
			if (!place || !link) continue;
			const rest = l.slice((link.index ?? 0) + link[0].length);
			const ex = /«([^»]*)»/.exec(rest)?.[1]?.trim() ?? "";
			bookmarks.push({ at: place.at, uri: link[2], label: link[1].trim(), excerpt: ex });
		}
	}
	return { highlights, bookmarks };
}

/** цвет выделения Читальни — пигментом темы */
export function toneOfHighlight(color: string): Tone {
	const c = color.trim().toLowerCase().replace(/ё/g, "е");
	if (c.startsWith("зел")) return "green";
	if (c.startsWith("син")) return "blue";
	if (c.startsWith("роз") || c.startsWith("крас")) return "red";
	if (c.startsWith("фиол") || c.startsWith("пурп")) return "purple";
	return "ochre";
}

/** авторы из свойства «Автор»: ссылки на карточки авторов — их имена */
export function authorNames(raw: unknown): string {
	const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
	const names: string[] = [];
	for (const v of list) {
		if (typeof v !== "string") continue;
		for (const part of v.split(/\s*;\s*/)) {
			const m = /^\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]\s*$/.exec(part);
			const name = (m ? m[2]?.trim() || m[1].split("/").pop() || "" : part).trim();
			if (name) names.push(name);
		}
	}
	return names.join(", ");
}

// ── вид ──

const SVG_NS = "http://www.w3.org/2000/svg";
/** глубокие пигменты нарисованных обложек — те же, что в библиотеке Читальни: книга узнаётся */
const COVER_PIGMENTS = ["#4a3626", "#2f5a4c", "#7a5410", "#7d2416", "#2c3f78", "#4b4642"];

function hash(s: string): number {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
	return h >>> 0;
}

function svgIcon(d: Document, paths: string[], size: number): SVGSVGElement {
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("aria-hidden", "true");
	for (const p of paths) {
		const el = d.createElementNS(SVG_NS, "path");
		el.setAttribute("d", p);
		svg.appendChild(el);
	}
	return svg;
}

/** значок сайта: шар с меридианами */
const WEB_ICON = ["M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z", "M1.5 8h13", "M8 1.5c-2.2 2-2.2 11 0 13", "M8 1.5c2.2 2 2.2 11 0 13"];

function span(d: Document, cls: string, text?: string): HTMLSpanElement {
	const s = d.createElement("span");
	s.className = cls;
	if (text !== undefined) s.textContent = text;
	return s;
}

/** длинная цитата на карте — до max букв (обрезаем сами: «Картинкой» рисует всё, что в карточке) */
function shortQuote(text: string, max = 240): string {
	const t = text.replace(/\s+/g, " ").trim();
	if (t.length <= max) return t;
	const cut = t.slice(0, max);
	const space = cut.lastIndexOf(" ");
	return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?—–…-]+$/, "")}…`;
}

/** полка и прогресс: «читаю · 42%», «дочитал», «не начал» */
export function shelfLine(info: SourceInfo): string {
	const status = info.status?.trim().toLowerCase() ?? "";
	const p = info.progress !== undefined && isFinite(info.progress) ? Math.round(Math.max(0, Math.min(100, info.progress))) : null;
	if (status === "дочитал") return "дочитал";
	if (status === "читаю") return p ? `читаю · ${p}%` : "читаю";
	if (status === "не начал") return p ? `не начал · ${p}%` : "не начал";
	return p ? `${p}%` : status;
}

/** обложка книги — картинка, или нарисованная: пигмент и первая буква названия готикой */
function coverEl(d: Document, info: SourceInfo): HTMLElement {
	const box = span(d, "mappa-src-cover");
	box.setAttribute("aria-hidden", "true");
	const drawn = () => {
		box.classList.add("is-drawn");
		box.style.setProperty("--mappa-src-pigment", COVER_PIGMENTS[hash(info.title + (info.author ?? "")) % COVER_PIGMENTS.length]);
		box.appendChild(span(d, "mappa-src-letter", (info.title.trim()[0] ?? "·").toUpperCase()));
	};
	if (info.cover) {
		const img = d.createElement("img");
		img.alt = "";
		img.draggable = false;
		img.decoding = "async";
		// обложка не загрузилась (переехала, ещё не синхронизировалась) — рисуем свою
		img.addEventListener(
			"error",
			() => {
				img.remove();
				drawn();
			},
			{ once: true },
		);
		img.src = info.cover;
		box.appendChild(img);
	} else drawn();
	return box;
}

/** подпись для экранного чтения и подсказки */
export function sourceLabel(info: SourceInfo): string {
	if (info.kind === "web") return `Сайт: ${info.title}${info.domain ? ` · ${info.domain}` : ""}`;
	if (info.kind === "book") return `Книга: ${info.title}${info.author ? ` · ${info.author}` : ""}`;
	const what = info.mark === "bookmark" ? "Закладка" : "Выделение";
	return `${what}: «${shortQuote(info.quote ?? "", 80)}» · ${info.title}${info.where ? ` · ${info.where}` : ""}`;
}

/** карточка-источник: что за ссылкой вместо самой ссылки. Сырой текст мысли — в .mappa-text (для правки) */
export function fillSourceEl(el: HTMLElement, info: SourceInfo): void {
	const d = el.ownerDocument;
	el.classList.add("is-source", `is-src-${info.kind}`);
	if (info.lost) el.classList.add("is-src-lost");
	el.setAttribute("aria-label", sourceLabel(info));
	const body = span(d, "mappa-src-body");
	if (info.kind === "book") {
		el.appendChild(coverEl(d, info));
		body.appendChild(span(d, "mappa-src-title", info.title));
		if (info.author) body.appendChild(span(d, "mappa-src-meta", info.author));
		const shelf = info.lost ? "нет в библиотеке" : shelfLine(info);
		if (shelf) body.appendChild(span(d, "mappa-src-shelf", shelf));
	} else if (info.kind === "place") {
		// закладка сверху — лентой цвета выделения (SVG: «Картинкой» рисует её как есть)
		const ribbon = span(d, "mappa-src-ribbon");
		ribbon.setAttribute("aria-hidden", "true");
		const svg = svgIcon(d, ["M0 0H10V18L5 13.5L0 18Z"], 10);
		svg.setAttribute("viewBox", "0 0 10 18");
		svg.setAttribute("preserveAspectRatio", "none");
		ribbon.appendChild(svg);
		if (info.color) el.style.setProperty("--mappa-src-mark", `var(--mappa-t-${info.color})`);
		else el.style.removeProperty("--mappa-src-mark");
		el.classList.toggle("is-src-bookmark", info.mark === "bookmark");
		el.appendChild(ribbon);
		const q = shortQuote(info.quote ?? "");
		// цитата — будто выделена маркером того же цвета, что в книге
		const quote = span(d, "mappa-src-quote");
		quote.appendChild(span(d, "mappa-src-hl", q ? `«${q}»` : info.where || "Место в книге"));
		body.appendChild(quote);
		if (info.note) body.appendChild(span(d, "mappa-src-note", shortQuote(info.note, 160)));
		const where = [info.title, q ? info.where : ""].filter(Boolean).join(" · ");
		body.appendChild(span(d, "mappa-src-meta", info.lost ? `${where || "книга"} · нет в библиотеке` : where));
	} else {
		const g = span(d, "mappa-src-glyph");
		g.appendChild(svgIcon(d, WEB_ICON, 15));
		el.appendChild(g);
		body.appendChild(span(d, "mappa-src-title", info.title));
		if (info.domain && info.domain !== info.title) body.appendChild(span(d, "mappa-src-meta", info.domain));
	}
	el.appendChild(body);
}

/** что показать, если плагин ничего не знает о ссылке (вклейка без Читальни, сайт) */
export function fallbackInfo(link: SourceLink): SourceInfo | null {
	if (link.kind === "web") return webInfo(link);
	if (link.kind === "place") {
		const q = /^«(.*)»$/.exec(link.label)?.[1] ?? "";
		return { kind: "place", title: "", quote: q, where: q ? "" : link.label, lost: true };
	}
	return null;
}

/** кнопка «открыть» источника */
export function sourceOpenLabel(info: SourceInfo): string {
	return info.kind === "web" ? "Открыть страницу" : info.kind === "place" ? "Открыть на месте" : "Читать";
}

/** подсказка внизу, когда источник выбран */
export function sourceHint(info: SourceInfo): string {
	if (info.kind === "web") return "Сайт: ещё касание — открыть страницу. «⋯» — изменить ссылку";
	if (info.lost) return "Этой книги нет в хранилище — ссылка осталась. «⋯» — изменить ссылку";
	if (info.kind === "place") {
		const what = info.mark === "bookmark" ? "Закладка" : "Цитата";
		return `${what}: ещё касание — книга на этом месте. «⋯» — карточка книги, конспект картой`;
	}
	return "Книга: ещё касание — читать с того места, где остановился. «⋯» — карточка, конспект картой";
}
