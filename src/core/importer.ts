// Импорт карт из XMind (новый — content.json, старый — content.xml и styles.xml внутри zip),
// OPML (его выгружают MindNode, Miro и другие) и FreeMind / Freeplane (.mm). Работает без сети.
// На выходе — обычные карты Mappa: темы и вложенность, заметки к темам — пояснениями,
// ссылки, цвета, формы, линии и значки — в ближайшее из палитры Mappa. Что перенести нельзя
// (стрелки между темами, картинки…), считается и называется. Свободные темы XMind — свободными блоками.
// Модуль не знает про Obsidian: на входе байты файла, на выходе карты.

import { unzipSync, strFromU8 } from "fflate";
import { Deco, LinePattern, LineWidth, Shape, Size, Tone } from "./deco";
import { MapDoc, MapNode, splitNote } from "./model";

/** тема карты из чужого файла — до того, как стать мыслью */
interface Topic {
	title: string;
	href?: string;
	note?: string;
	task?: " " | "x";
	deco: Deco;
	side?: 1 | -1;
	children: Topic[];
	/** пояснения-выноски (callout в XMind) */
	callouts: string[];
	/** свободные темы (detached в XMind) — станут свободными блоками карты */
	detached?: Topic[];
	/** где стоит свободная тема — от центра карты */
	pos?: { x: number; y: number };
}

/** место свободной темы XMind: числа или ничего */
function topicPos(x: unknown, y: unknown): { x: number; y: number } | undefined {
	const nx = Number(x);
	const ny = Number(y);
	return Number.isFinite(nx) && Number.isFinite(ny) && (x ?? "") !== "" && (y ?? "") !== "" ? { x: Math.round(nx), y: Math.round(ny) } : undefined;
}

export interface ImportedMap {
	/** центр карты — имя новой заметки */
	title: string;
	doc: MapDoc;
}

export interface ImportResult {
	format: "XMind" | "OPML" | "FreeMind";
	maps: ImportedMap[];
	/** сколько мыслей перенесено (во всех картах) */
	count: number;
	/** что не перенесено — строки для отчёта */
	skipped: string[];
}

/** что пропущено — по видам */
class Skips {
	relations = 0;
	images = 0;
	summaries = 0;
	wideAreas = 0;
	internalLinks = 0;
	attachments = 0;
	markers = new Map<string, number>();
	other = new Map<string, number>();

	marker(id: string) {
		this.markers.set(id, (this.markers.get(id) ?? 0) + 1);
	}

	add(what: string, n = 1) {
		this.other.set(what, (this.other.get(what) ?? 0) + n);
	}

	lines(): string[] {
		const out: string[] = [];
		if (this.relations) out.push(`стрелки между темами — ${this.relations}`);
		if (this.images) out.push(`картинки — ${this.images}`);
		if (this.summaries) out.push(`итоги (скобки над несколькими темами) — ${this.summaries}`);
		if (this.wideAreas) out.push(`области на несколько веток сразу — ${this.wideAreas} (в Mappa область — под одной веткой)`);
		if (this.internalLinks) out.push(`ссылки на другие темы внутри файла — ${this.internalLinks}`);
		if (this.attachments) out.push(`вложенные файлы — ${this.attachments}`);
		if (this.markers.size) {
			const n = [...this.markers.values()].reduce((a, b) => a + b, 0);
			out.push(`значки без пары в Mappa — ${n}: ${[...this.markers.keys()].slice(0, 6).join(", ")}${this.markers.size > 6 ? "…" : ""}`);
		}
		for (const [what, n] of this.other) out.push(`${what} — ${n}`);
		return out;
	}
}

// ── текст: из чужого заголовка — в строку пункта, которая не сломает список ──

/** заголовок темы → текст мысли: переносы — пробелами, разметка Markdown — как обычные знаки */
export function escapeText(src: string): string {
	let s = src.replace(/\r\n?/g, "\n").replace(/\s*\n\s*/g, " ").replace(/[\t ]+/g, " ").trim();
	s = s
		.replace(/\\(?=[\\`*_{}[\]()#+\-.!|~=<>"'%$])/g, "\\\\")
		.replace(/[`*[\]<$]/g, (c) => `\\${c}`)
		.replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (m) => m.replace("_", "\\_"))
		.replace(/~~/g, "~\\~")
		.replace(/==/g, "=\\=")
		.replace(/%%/g, "%\\%")
		.replace(/(^|\s)#(?=[^\s#])/g, "$1\\#");
	// то, что в начале строки пункта стало бы заголовком, цитатой, списком или задачей
	s = s.replace(/^(#{1,6}\s|>|[-+]\s|\d{1,9}[.)](\s|$))/, (m) => (/^\d/.test(m) ? m.replace(/([.)])/, "\\$1") : `\\${m}`));
	return s;
}

function linkText(title: string, href: string): string {
	const t = escapeText(title) || escapeText(href);
	const h = /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, "")}>` : href;
	return `[${t}](${h})`;
}

// ── цвета: любой цвет → ближайший пигмент палитры ──

function parseColor(raw: string | null | undefined): [number, number, number, number] | null {
	if (!raw) return null;
	const s = raw.trim().toLowerCase();
	if (!s || s === "none" || s === "transparent" || s === "inherited") return null;
	let m = /^#([0-9a-f]{3,8})$/.exec(s);
	if (m) {
		let h = m[1];
		if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
		const n = parseInt(h.slice(0, 6), 16);
		const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
		return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
	}
	m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
	if (m) {
		const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
		return [+m[1], +m[2], +m[3], a];
	}
	return null;
}

/** ближайший цвет палитры; белое, прозрачное и почти серое светлое — без цвета */
export function nearestTone(raw: string | null | undefined): Tone | undefined {
	const c = parseColor(raw);
	if (!c || c[3] < 0.15) return undefined;
	const [r, g, b] = [c[0] / 255, c[1] / 255, c[2] / 255];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	const d = max - min;
	const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
	if (l > 0.93) return undefined;
	if (sat < 0.12 || d < 0.06) return l > 0.85 ? undefined : "gray";
	let h = 0;
	if (max === r) h = ((g - b) / d) % 6;
	else if (max === g) h = (b - r) / d + 2;
	else h = (r - g) / d + 4;
	h = (h * 60 + 360) % 360;
	if (h >= 15 && h < 50 && (l < 0.32 || sat < 0.3)) return "brown";
	if (h < 15 || h >= 340) return "red";
	if (h < 38) return "orange";
	if (h < 68) return "ochre";
	if (h < 165) return "green";
	if (h < 255) return "blue";
	return "purple";
}

// ── значки ──

/** значок или задача из чужого значка; null — пары нет */
export function iconFor(id: string): { icon?: string; task?: " " | "x" } | null {
	const s = id.toLowerCase();
	if (/^task-done|^task-finish|button_ok-done/.test(s)) return { task: "x" };
	if (/^task-/.test(s)) return { task: " " };
	const rules: [RegExp, string][] = [
		[/question|help/, "вопрос"],
		[/exclam|warning|priority|full-\d|important|attention/, "важно"],
		[/idea|bulb|lamp/, "идея"],
		[/book|read|list/, "книга"],
		[/quote/, "цитата"],
		[/star|bookmark/, "звезда"],
		[/flag/, "флаг"],
		[/key|password|lock|encrypted/, "ключ"],
		[/eye|xmag|view|look/, "глаз"],
		[/heart|love/, "сердце"],
		[/fire|hot|clanbomber/, "огонь"],
		[/right|tick|yes|button_ok|check|done|ok\b/, "да"],
		[/wrong|cross|button_cancel|stop|cancel|no\b|closed/, "нет"],
		[/clock|time|hourglass|calendar|date/, "время"],
		[/people|person|user|addressbook|family|male|female|man|woman/, "человек"],
		[/sun/, "солнце"],
		[/moon/, "луна"],
	];
	for (const [re, icon] of rules) if (re.test(s)) return { icon };
	return null;
}

function applyMarkers(t: Topic, ids: string[], skips: Skips) {
	for (const id of ids) {
		const m = iconFor(id);
		if (m?.task && t.task === undefined) t.task = m.task;
		else if (m?.icon && !t.deco.icon) t.deco.icon = m.icon;
		else skips.marker(id);
	}
}

// ── стили XMind и FreeMind → оформление Mappa ──

interface RawStyle {
	fill?: string | null;
	border?: string | null;
	text?: string | null;
	lineColor?: string | null;
	linePattern?: string | null;
	lineWidth?: string | null;
	shape?: string | null;
	bold?: string | null;
	italic?: string | null;
	strike?: string | null;
	size?: string | null;
}

function styleDeco(st: RawStyle, base: Deco = {}): Deco {
	const d: Deco = { ...base };
	// цвет текста или рамки — только если это заметный цвет: чёрный текст в FreeMind стоит почти у каждой темы
	const edgeTone = nearestTone(st.border);
	const tone = nearestTone(st.fill) ?? (edgeTone && edgeTone !== "gray" && edgeTone !== "brown" ? edgeTone : undefined);
	if (tone) d.color = tone;
	const lc = nearestTone(st.lineColor);
	if (lc) d.lineColor = lc;
	const pat = (st.linePattern ?? "").toLowerCase();
	const lp: LinePattern | undefined = /dot/.test(pat) && !/dash/.test(pat) ? "dot" : /dash/.test(pat) ? "dash" : undefined;
	if (lp) d.linePattern = lp;
	const w = parseFloat(st.lineWidth ?? "");
	const lw: LineWidth | undefined = /thin/i.test(st.lineWidth ?? "") || (isFinite(w) && w <= 1) ? "thin" : isFinite(w) && w >= 3 ? "thick" : undefined;
	if (lw) d.lineWidth = lw;
	const shape = (st.shape ?? "").toLowerCase();
	const sh: Shape | undefined = /ellipse|circle|stadium|bubble|round/.test(shape) && !/roundedrect/.test(shape) ? "oval" : /underline|noborder|fork|none/.test(shape) ? "text" : undefined;
	if (sh) d.shape = sh;
	if (/bold|^[6-9]00$/i.test(st.bold ?? "") || st.bold === "true") d.bold = true;
	if (/italic/i.test(st.italic ?? "") || st.italic === "true") d.italic = true;
	const size = parseFloat(st.size ?? "");
	const sz: Size | undefined = isFinite(size) ? (size >= 26 ? "title" : size >= 19 ? "big" : size <= 10 ? "small" : undefined) : undefined;
	if (sz) d.size = sz;
	return d;
}

// ── XML ──

export type XmlParser = (text: string) => Document;

function kids(el: Element, name?: string): Element[] {
	return Array.from(el.children).filter((c) => !name || c.localName === name);
}

function kid(el: Element, name: string): Element | null {
	return kids(el, name)[0] ?? null;
}

/** атрибут с приставкой или без: svg:fill, fill */
function attr(el: Element | null, name: string): string | null {
	if (!el) return null;
	const v = el.getAttribute(name);
	if (v !== null) return v;
	const local = name.includes(":") ? name.split(":")[1] : name;
	for (const a of Array.from(el.attributes)) if (a.localName === local || a.name.endsWith(`:${local}`)) return a.value;
	return null;
}

/** текст из HTML заметки: абзацы — строками */
function htmlText(el: Element | null): string {
	if (!el) return "";
	const out: string[] = [];
	let line = "";
	const walk = (n: Node) => {
		if (n.nodeType === 3) line += (n.textContent ?? "").replace(/\s+/g, " ");
		else if (n.nodeType === 1) {
			const tag = (n as Element).localName.toLowerCase();
			if (tag === "br") {
				out.push(line);
				line = "";
				return;
			}
			const block = /^(p|div|li|h[1-6]|tr|blockquote)$/.test(tag);
			if (block && line.trim()) {
				out.push(line);
				line = "";
			}
			n.childNodes.forEach(walk);
			if (block) {
				out.push(line);
				line = "";
			}
		}
	};
	walk(el);
	if (line) out.push(line);
	return out
		.map((l) => l.trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

// ── XMind: новый (content.json) ──

/* eslint-disable @typescript-eslint/no-explicit-any */
function xmindJsonTopic(j: any, skips: Skips): Topic {
	const t: Topic = { title: String(j?.title ?? ""), deco: {}, children: [], callouts: [] };
	const p = j?.style?.properties ?? {};
	t.deco = styleDeco({
		fill: p["svg:fill"],
		border: p["border-line-color"],
		lineColor: p["line-color"],
		linePattern: p["line-pattern"],
		lineWidth: p["line-width"],
		shape: p["shape-class"],
		bold: p["fo:font-weight"],
		italic: p["fo:font-style"],
		size: p["fo:font-size"],
	});
	if (/line-through/.test(p["fo:text-decoration"] ?? "")) t.title = t.title ? `~~${t.title}~~` : t.title;
	const kids = kidsOfStructure(j?.structureClass);
	if (kids) t.deco.kids = kids;
	if (kids === "timeline" && /vertical/i.test(String(j?.structureClass ?? ""))) t.deco.axis = { dir: "down" };
	const href = typeof j?.href === "string" ? j.href : "";
	if (href) linkOf(t, href, skips);
	const note = j?.notes?.plain?.content ?? (j?.notes?.realHTML?.content ? String(j.notes.realHTML.content).replace(/<[^>]+>/g, "\n") : "");
	const extras: string[] = [];
	if (note && String(note).trim()) extras.push(String(note).trim());
	if (Array.isArray(j?.labels) && j.labels.length) extras.push(`Метки: ${j.labels.join(", ")}`);
	if (extras.length) t.note = extras.join("\n\n");
	if (Array.isArray(j?.markers)) applyMarkers(t, j.markers.map((m: any) => String(m?.markerId ?? "")).filter(Boolean), skips);
	if (j?.image) skips.images++;
	if (Array.isArray(j?.summaries)) skips.summaries += j.summaries.length;
	const ch = j?.children ?? {};
	for (const c of ch.attached ?? []) t.children.push(xmindJsonTopic(c, skips));
	for (const c of ch.callout ?? []) {
		const ct = String(c?.title ?? "").trim();
		if (ct) t.callouts.push(ct);
	}
	if (Array.isArray(ch.summary)) {
		/* итоги — темы-скобки: уже посчитаны выше */
	}
	for (const c of ch.detached ?? []) {
		const f = xmindJsonTopic(c, skips);
		f.pos = topicPos(c?.position?.x, c?.position?.y);
		(t.detached ??= []).push(f);
	}
	if (Array.isArray(j?.boundaries)) for (const b of j.boundaries) boundary(t, String(b?.range ?? ""), b?.title, b?.style?.properties?.["svg:fill"], skips);
	return t;
}

function linkOf(t: Topic, href: string, skips: Skips) {
	if (/^xmind:#|^#/i.test(href)) skips.internalLinks++;
	else if (/^(xap:|file:)/i.test(href)) skips.attachments++;
	else t.href = href;
}

/** граница XMind — область: под одной веткой или под самой темой; на несколько веток — не переносится */
function boundary(t: Topic, range: string, title: unknown, fill: string | null | undefined, skips: Skips) {
	const label = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
	const area = { color: nearestTone(fill), label: label || undefined };
	if (/master/i.test(range)) {
		t.deco.area = area;
		return;
	}
	const m = /\((\d+)\s*,\s*(\d+)\)/.exec(range);
	if (!m) {
		skips.wideAreas++;
		return;
	}
	const a = +m[1];
	const b = +m[2];
	if (a === b && t.children[a]) t.children[a].deco.area = area;
	else if (a === 0 && b >= t.children.length - 1 && t.children.length) t.deco.area = area;
	else skips.wideAreas++;
}

/** структура темы XMind → как стоят её ветки (1.1–1.2): линия времени, рыбья кость, таблица, в обе стороны; остальное — по порядку */
function kidsOfStructure(cls: unknown): Deco["kids"] | undefined {
	const c = typeof cls === "string" ? cls : "";
	if (/timeline/i.test(c)) return "timeline";
	if (/fishbone/i.test(c)) return "fishbone";
	if (/tree-?table|matrix|spreadsheet/i.test(c)) return "table";
	if (/\.map\./i.test(c)) return "both";
	return undefined;
}

/** у несимметричной карты XMind сколько первых веток справа (остальные — слева); null — не записано */
function rightNumber(root: any): number | null {
	if (!Array.isArray(root?.extensions)) return null;
	for (const ext of root.extensions) {
		if (!/unbalanced/i.test(String(ext?.provider ?? "")) || !Array.isArray(ext?.content)) continue;
		for (const c of ext.content) {
			const n = Number(c?.content);
			if (c?.name === "right-number" && Number.isInteger(n) && n >= 0) return n;
		}
	}
	return null;
}

function xmindJson(text: string, skips: Skips): Topic[] {
	const data = JSON.parse(text);
	const sheets: any[] = Array.isArray(data) ? data : [data];
	const out: Topic[] = [];
	for (const s of sheets) {
		if (!s?.rootTopic) continue;
		if (Array.isArray(s.relationships)) skips.relations += s.relationships.length;
		const t = xmindJsonTopic(s.rootTopic, skips);
		// стороны веток: сколько справа — записано у центра (1.0: так выгружает и Mappa)
		const right = rightNumber(s.rootTopic);
		if (right !== null && right < t.children.length) t.children.forEach((c, i) => (c.side = i < right ? 1 : -1));
		out.push(t);
	}
	return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ── XMind 8 (content.xml и styles.xml) ──

function xmindXmlStyles(xml: Document | null): Map<string, RawStyle> {
	const out = new Map<string, RawStyle>();
	if (!xml) return out;
	for (const st of Array.from(xml.getElementsByTagName("*")).filter((e) => e.localName === "style")) {
		const id = st.getAttribute("id");
		const props = kids(st).find((k) => k.localName.endsWith("-properties")) ?? null;
		if (!id || !props) continue;
		out.set(id, {
			fill: attr(props, "svg:fill"),
			border: attr(props, "border-line-color"),
			lineColor: attr(props, "line-color"),
			linePattern: attr(props, "line-pattern"),
			lineWidth: attr(props, "line-width"),
			shape: attr(props, "shape-class"),
			bold: attr(props, "fo:font-weight"),
			italic: attr(props, "fo:font-style"),
			strike: attr(props, "fo:text-decoration"),
			size: attr(props, "fo:font-size"),
		});
	}
	return out;
}

function xmindXmlTopic(el: Element, styles: Map<string, RawStyle>, skips: Skips): Topic {
	const t: Topic = { title: (kid(el, "title")?.textContent ?? "").trim(), deco: {}, children: [], callouts: [] };
	const st = styles.get(el.getAttribute("style-id") ?? "");
	if (st) {
		t.deco = styleDeco(st);
		if (/line-through/.test(st.strike ?? "") && t.title) t.title = `~~${t.title}~~`;
	}
	const kidsArr = kidsOfStructure(el.getAttribute("structure-class"));
	if (kidsArr) t.deco.kids = kidsArr;
	if (kidsArr === "timeline" && /vertical/i.test(el.getAttribute("structure-class") ?? "")) t.deco.axis = { dir: "down" };
	const href = attr(el, "xlink:href");
	if (href) linkOf(t, href, skips);
	const notes = kid(el, "notes");
	const extras: string[] = [];
	const plain = (kid(notes ?? el, "plain")?.textContent ?? "").trim() || htmlText(kid(notes ?? el, "html"));
	if (notes && plain) extras.push(plain);
	const labels = kids(kid(el, "labels") ?? el, "label").map((l) => (l.textContent ?? "").trim()).filter(Boolean);
	if (kid(el, "labels") && labels.length) extras.push(`Метки: ${labels.join(", ")}`);
	if (extras.length) t.note = extras.join("\n\n");
	const refs = kid(el, "marker-refs");
	if (refs) applyMarkers(t, kids(refs, "marker-ref").map((m) => m.getAttribute("marker-id") ?? "").filter(Boolean), skips);
	if (kids(el, "img").length) skips.images += kids(el, "img").length;
	const summaries = kid(el, "summaries");
	if (summaries) skips.summaries += kids(summaries, "summary").length;
	const children = kid(el, "children");
	for (const group of children ? kids(children, "topics") : []) {
		const type = group.getAttribute("type");
		for (const c of kids(group, "topic")) {
			if (type === "attached") t.children.push(xmindXmlTopic(c, styles, skips));
			else if (type === "callout") {
				const ct = (kid(c, "title")?.textContent ?? "").trim();
				if (ct) t.callouts.push(ct);
			} else if (type === "detached") {
				const f = xmindXmlTopic(c, styles, skips);
				const p = kid(c, "position");
				if (p) f.pos = topicPos(attr(p, "svg:x"), attr(p, "svg:y"));
				(t.detached ??= []).push(f);
			}
		}
	}
	const bounds = kid(el, "boundaries");
	for (const b of bounds ? kids(bounds, "boundary") : []) {
		const bs = styles.get(b.getAttribute("style-id") ?? "");
		boundary(t, b.getAttribute("range") ?? "", kid(b, "title")?.textContent ?? "", bs?.fill, skips);
	}
	return t;
}

function xmindXml(text: string, stylesText: string | null, parse: XmlParser, skips: Skips): Topic[] {
	const xml = parse(text);
	const styles = xmindXmlStyles(stylesText ? parse(stylesText) : null);
	const out: Topic[] = [];
	for (const sheet of kids(xml.documentElement, "sheet")) {
		const root = kid(sheet, "topic");
		if (!root) continue;
		const rel = kid(sheet, "relationships");
		if (rel) skips.relations += kids(rel, "relationship").length;
		out.push(xmindXmlTopic(root, styles, skips));
	}
	return out;
}

// ── OPML ──

function opmlTopic(el: Element, skips: Skips): Topic {
	const title = attr(el, "text") ?? attr(el, "title") ?? "";
	const t: Topic = { title: title.replace(/<[^>]+>/g, "").trim(), deco: {}, children: [], callouts: [] };
	const url = attr(el, "url") ?? attr(el, "htmlUrl") ?? attr(el, "xmlUrl") ?? attr(el, "link");
	if (url) linkOf(t, url, skips);
	const note = attr(el, "_note") ?? attr(el, "note") ?? attr(el, "description");
	if (note && note.trim()) t.note = note.trim();
	const status = (attr(el, "_status") ?? attr(el, "status") ?? "").toLowerCase();
	if (status === "checked" || status === "done") t.task = "x";
	else if (status === "unchecked" || status === "todo") t.task = " ";
	for (const c of kids(el, "outline")) t.children.push(opmlTopic(c, skips));
	return t;
}

function opml(text: string, fileTitle: string, parse: XmlParser, skips: Skips): Topic[] {
	const xml = parse(text);
	const body = kid(xml.documentElement, "body");
	if (!body) throw new ImportError("в OPML нет тела <body>");
	const tops = kids(body, "outline").map((o) => opmlTopic(o, skips));
	if (tops.length === 1) return tops;
	const head = kid(xml.documentElement, "head");
	const title = (head ? kid(head, "title")?.textContent : "")?.trim() || fileTitle;
	return [{ title, deco: {}, children: tops, callouts: [] }];
}

// ── FreeMind / Freeplane ──

function mmTopic(el: Element, depth: number, skips: Skips): Topic {
	let title = attr(el, "TEXT") ?? attr(el, "LOCALIZED_TEXT") ?? "";
	const rich = kids(el, "richcontent");
	const nodeHtml = rich.find((r) => (r.getAttribute("TYPE") ?? "").toUpperCase() === "NODE");
	if (!title && nodeHtml) title = htmlText(nodeHtml).replace(/\n+/g, " ");
	const t: Topic = { title: title.trim(), deco: {}, children: [], callouts: [] };
	const font = kid(el, "font");
	const edge = kid(el, "edge");
	const style = (attr(el, "STYLE") ?? "").toLowerCase();
	t.deco = styleDeco({
		fill: attr(el, "BACKGROUND_COLOR"),
		border: attr(el, "COLOR"),
		lineColor: attr(edge, "COLOR"),
		linePattern: attr(edge, "DASH"),
		lineWidth: attr(edge, "WIDTH"),
		shape: style === "bubble" ? "bubble" : style === "fork" && depth > 0 ? "fork" : null,
		bold: attr(font, "BOLD"),
		italic: attr(font, "ITALIC"),
		size: attr(font, "SIZE"),
	});
	const pos = (attr(el, "POSITION") ?? "").toLowerCase();
	if (depth === 1 && (pos === "left" || pos === "right")) t.side = pos === "left" ? -1 : 1;
	const link = attr(el, "LINK");
	if (link) linkOf(t, link, skips);
	const extras: string[] = [];
	const noteHtml = rich.find((r) => /NOTE|DETAILS/i.test(r.getAttribute("TYPE") ?? ""));
	const noteText = htmlText(noteHtml ?? null) || (kid(el, "text")?.textContent ?? "").trim();
	if (noteText) extras.push(noteText);
	const attrs = kids(el, "attribute").map((a) => `${a.getAttribute("NAME") ?? ""}: ${a.getAttribute("VALUE") ?? ""}`.trim());
	if (attrs.length) extras.push(attrs.join("\n"));
	if (extras.length) t.note = extras.join("\n\n");
	applyMarkers(t, kids(el, "icon").map((i) => i.getAttribute("BUILTIN") ?? "").filter(Boolean), skips);
	const cloud = kid(el, "cloud");
	if (cloud) t.deco.area = { color: nearestTone(attr(cloud, "COLOR")) };
	skips.relations += kids(el, "arrowlink").length;
	const hooks = kids(el, "hook").filter((h) => /ExternalObject|image/i.test(h.getAttribute("NAME") ?? "") || h.getAttribute("URI"));
	skips.images += hooks.length;
	for (const c of kids(el, "node")) t.children.push(mmTopic(c, depth + 1, skips));
	return t;
}

function freemind(text: string, parse: XmlParser, skips: Skips): Topic[] {
	const xml = parse(text);
	const root = kid(xml.documentElement, "node");
	if (!root) throw new ImportError("в файле FreeMind нет корневой темы");
	return [mmTopic(root, 0, skips)];
}

// ── темы → карта Mappa ──

/** тема без текста, ссылки, заметки и веток — пустая карточка ничего не несёт */
function isBlankTopic(t: Topic): boolean {
	return !t.title.trim() && !t.href && !t.note?.trim() && !t.callouts.length && !t.children.length;
}

function toDoc(root: Topic, useTab: boolean, fallback: string, skips: Skips): { doc: MapDoc; count: number } {
	let count = 0;
	const make = (t: Topic): MapNode => {
		count++;
		// id узла Mappa в конце темы (карта, выгруженная из Mappa и вернувшаяся) — остаётся id
		const bid = /[ \t]\^([A-Za-z0-9-]+)[ \t]*$/.exec(t.title);
		const title = bid ? t.title.slice(0, bid.index) : t.title;
		const text = escapeText(title);
		const n = new MapNode(t.href ? linkText(title, t.href) : text);
		if (bid) n.bid = bid[1];
		n.deco = { ...t.deco };
		// у центра «в обе стороны» и так: обычная карта XMind не пишет лишнего
		if (t === root && n.deco.kids === "both") delete n.deco.kids;
		if (t.task !== undefined) n.task = t.task;
		if (t.side) n.side = t.side;
		const notes: MapNode[] = [];
		const addNote = (raw: string, folded: boolean) => {
			const lines = raw.replace(/\r\n?/g, "\n").split("\n").map((l) => escapeText(l));
			const { text: first, extra } = splitNote(lines.join("\n"));
			if (!first && !extra.length) return;
			const c = new MapNode(first || "…");
			c.extra = extra;
			// длинные заметки — свёрнутыми в «i», чтобы карта не тонула в тексте
			c.deco = { note: folded ? "folded" : "open" };
			notes.push(c);
		};
		if (t.note) addNote(t.note, t.note.length > 140 || t.note.includes("\n"));
		for (const c of t.callouts) addNote(c, false);
		const kept = t.children.filter((c) => !isBlankTopic(c));
		if (kept.length < t.children.length) skips.add("пустые темы без текста", t.children.length - kept.length);
		const children = kept.map(make);
		for (const c of [...notes, ...children]) {
			c.parent = n;
			n.children.push(c);
		}
		return n;
	};
	const rootNode = make(root);
	// центр без названия — по имени файла: «Карта» ничего не говорит
	if (!rootNode.text) rootNode.text = escapeText(fallback) || "Карта";
	// сторона — только у веток первого уровня
	for (const n of walk(rootNode)) if (n.parent !== rootNode) n.side = null;
	// свободные темы (с любой глубины) — свободными блоками после древа, там же, где стояли
	const free: Topic[] = [];
	const gather = (t: Topic) => {
		for (const f of t.detached ?? []) {
			free.push(f);
			gather(f);
		}
		for (const c of t.children) gather(c);
	};
	gather(root);
	for (const f of free) {
		if (isBlankTopic(f)) continue;
		const n = make(f);
		for (const d of walk(n)) d.side = null;
		n.free = true;
		if (f.pos) n.pos = f.pos;
		n.parent = rootNode;
		rootNode.children.push(n);
	}
	const doc = new MapDoc(rootNode, false, "", { useTab, spaceUnit: 4, baseIndent: "" });
	return { doc, count };
}

function* walk(n: MapNode): Generator<MapNode> {
	yield n;
	for (const c of n.children) yield* walk(c);
}

function plainTitle(t: Topic, fallback: string): string {
	return t.title.replace(/[~*_]/g, "").trim() || fallback || "Карта";
}

/** какой это файл: по содержимому, имя — подсказка */
export function sniff(name: string, data: Uint8Array): "xmind" | "opml" | "mm" | null {
	if (data[0] === 0x50 && data[1] === 0x4b) return "xmind";
	const head = strFromU8(data.subarray(0, 2048)).replace(/^﻿/, "").trimStart().toLowerCase();
	if (/<opml[\s>]/.test(head)) return "opml";
	if (/<map[\s>]/.test(head) && /<node[\s>]/.test(head + strFromU8(data.subarray(2048, 8192)).toLowerCase())) return "mm";
	const ext = name.toLowerCase().split(".").pop();
	if (ext === "opml") return "opml";
	if (ext === "mm") return "mm";
	return null;
}

export class ImportError extends Error {}

/** разобрать XML; испорченный — понятной ошибкой */
function safeXml(parse: XmlParser, what: string): XmlParser {
	return (text) => {
		let xml: Document;
		try {
			xml = parse(text.replace(/^\uFEFF/, ""));
		} catch {
			throw new ImportError(`${what}: файл повреждён`);
		}
		if (!xml?.documentElement || xml.documentElement.localName === "parsererror" || xml.getElementsByTagName("parsererror").length) {
			throw new ImportError(`${what}: файл повреждён — не читается как XML`);
		}
		return xml;
	};
}

/** файл карты → карты Mappa и отчёт о пропущенном */
export function importMap(name: string, data: Uint8Array, opts: { parseXml: XmlParser; useTab?: boolean }): ImportResult {
	const kind = sniff(name, data);
	const skips = new Skips();
	const fileTitle = name.replace(/\.[^.]+$/, "") || "Карта";
	let topics: Topic[];
	let format: ImportResult["format"];
	if (kind === "xmind") {
		format = "XMind";
		let files: Record<string, Uint8Array>;
		try {
			files = unzipSync(data, { filter: (f) => /^(content\.json|content\.xml|styles\.xml)$/i.test(f.name) });
		} catch {
			throw new ImportError("файл XMind повреждён — не открывается как архив");
		}
		const pick = (n: string) => Object.entries(files).find(([k]) => k.toLowerCase() === n)?.[1];
		const json = pick("content.json");
		const xml = pick("content.xml");
		if (json) {
			try {
				topics = xmindJson(strFromU8(json), skips);
			} catch {
				throw new ImportError("XMind: карта в файле повреждена");
			}
		} else if (xml) {
			const st = pick("styles.xml");
			topics = xmindXml(strFromU8(xml), st ? strFromU8(st) : null, safeXml(opts.parseXml, "XMind"), skips);
		} else throw new ImportError("в файле XMind нет карты (нет content.json и content.xml)");
	} else if (kind === "opml") {
		format = "OPML";
		topics = opml(strFromU8(data), fileTitle, safeXml(opts.parseXml, "OPML"), skips);
	} else if (kind === "mm") {
		format = "FreeMind";
		topics = freemind(strFromU8(data), safeXml(opts.parseXml, "FreeMind"), skips);
	} else throw new ImportError("файл не похож на карту XMind, OPML или FreeMind");
	if (!topics.length) throw new ImportError("в файле не нашлось ни одной карты");
	let count = 0;
	const maps = topics.map((t) => {
		const r = toDoc(t, opts.useTab ?? true, fileTitle, skips);
		count += r.count;
		return { title: plainTitle(t, fileTitle), doc: r.doc };
	});
	return { format, maps, count, skipped: skips.lines() };
}
