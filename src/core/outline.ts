// Конспект книги картой (0.12). Конспект Читальни — обычная заметка: главы книги заголовками `## Глава`,
// под ними скелет списком (тезисы — жирные пункты первого уровня). Картой: центр — книга, главы — ветки,
// пункты — глубже. Правка ложится обратно в конспект: главы — заголовками, как были (по тексту заголовка
// Читальня узнаёт главу — пометок Mappa в них нет), пункты — списком, со всем, что умеет карта.
// Если под главами есть что-то кроме списка (абзац, заголовок поглубже, цитата, код), карта не открывается:
// записать такое обратно без потерь нельзя — конспект правят в заметке.

import { MapDoc, MapNode, MapStyle } from "./model";
import { parseList, serializeDoc, splitLines } from "./parse";

/** ветка карты для пунктов до первой главы (Читальня пишет туда мысли, прочитанные до первой главы) */
export const PREAMBLE = "Вне глав";

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const DEFAULT_STYLE: MapStyle = { useTab: true, spaceUnit: 4, baseIndent: "" };

/** где начинается текст: после свойств */
export function bodyStart(lines: string[]): number {
	if (lines[0]?.trimEnd() !== "---") return 0;
	for (let i = 1; i < lines.length; i++) {
		const l = lines[i].trimEnd();
		if (l === "---" || l === "...") return i + 1;
	}
	return 0;
}

export interface OutlineShape {
	/** первая строка после свойств */
	body: number;
	/** главы: заголовки первого и второго уровня — строка, уровень, текст как написан */
	heads: { line: number; level: number; text: string }[];
	/** первая строка, которая не глава, не пункт списка и не пустая; null — конспект ложится в карту целиком */
	problem: { line: number; text: string } | null;
}

/** из чего сделан конспект: главы и списки — или есть что-то ещё */
export function outlineShape(text: string): OutlineShape {
	const lines = splitLines(text);
	const body = bodyStart(lines);
	const heads: OutlineShape["heads"] = [];
	let inList = false;
	for (let i = body; i < lines.length; i++) {
		const l = lines[i];
		if (!l.trim()) continue;
		if (FENCE.test(l)) return { body, heads, problem: { line: i, text: l } };
		const m = ATX.exec(l);
		if (m && m[1].length <= 2) {
			heads.push({ line: i, level: m[1].length, text: (m[2] ?? "").trim() });
			inList = false;
			continue;
		}
		if (!m && ITEM.test(l)) {
			inList = true;
			continue;
		}
		// строка-продолжение пункта (с отступом)
		if (!m && inList && /^[ \t]/.test(l)) continue;
		return { body, heads, problem: { line: i, text: l } };
	}
	return { body, heads, problem: null };
}

/** конспект — карта: центр — книга (title), главы — ветки первого уровня; null — в конспекте есть не только списки */
export function parseOutline(text: string, title: string): MapDoc | null {
	const shape = outlineShape(text);
	if (shape.problem) return null;
	const lines = splitLines(text);
	const root = new MapNode("");
	let style: MapStyle | null = null;
	const take = (from: number, to: number): MapNode[] => {
		const part = lines.slice(from, to);
		if (!part.some((l) => ITEM.test(l))) return [];
		const d = parseList(part, { defaultUseTab: true });
		style ??= d.style;
		const tops = d.virtual ? d.root.children : [d.root];
		// под главой пункты — ветки второго уровня: стороны и «свободно» центра им не нужны
		for (const t of tops) {
			t.side = null;
			t.free = false;
		}
		return tops;
	};
	const add = (label: string, kids: MapNode[]) => {
		const n = new MapNode(label);
		n.parent = root;
		root.children.push(n);
		for (const k of kids) {
			k.parent = n;
			n.children.push(k);
		}
	};
	const first = shape.heads[0]?.line ?? lines.length;
	const pre = take(shape.body, first);
	if (pre.length) add(PREAMBLE, pre);
	shape.heads.forEach((h, k) => add(h.text, take(h.line + 1, shape.heads[k + 1]?.line ?? lines.length)));
	const doc = new MapDoc(root, true, title, style ?? { ...DEFAULT_STYLE });
	doc.outline = true;
	return doc;
}

/** пункты ветки — строками списка, как их пишет карта */
function listLines(kids: MapNode[], style: MapStyle): string[] {
	if (!kids.length) return [];
	const tmp = new MapDoc(new MapNode(""), true, "", style);
	tmp.root.children = kids;
	return serializeDoc(tmp);
}

/** карта — обратно в конспект: свойства как были, главы — заголовками (тем же, что был, если текст тот же), пункты — списком */
export function writeOutline(doc: MapDoc, old: string): string {
	const eol = old.includes("\r\n") ? "\r\n" : "\n";
	const lines = splitLines(old);
	const shape = outlineShape(old);
	const raw = new Map<string, string>();
	for (const h of shape.heads) if (!raw.has(h.text)) raw.set(h.text, lines[h.line]);
	const out = lines.slice(0, shape.body);
	const head = out.length;
	const chapters = doc.root.children;
	const pre = chapters.filter((c) => c.text === PREAMBLE).flatMap((c) => listLines(c.children, doc.style));
	if (pre.length) out.push(...pre, "");
	for (const c of chapters) {
		if (c.text === PREAMBLE) continue;
		out.push(raw.get(c.text) ?? `## ${c.text.replace(/\s+/g, " ").trim()}`);
		const body = listLines(c.children, doc.style);
		if (body.length) out.push("", ...body);
		out.push("");
	}
	while (out.length > head && out[out.length - 1].trim() === "") out.pop();
	return out.length ? out.join(eol) + eol : "";
}

/** строки «карты» конспекта (как их видит слияние, 0.9): главы — пунктами первого уровня; без глав — ничего */
export function outlineDocLines(doc: MapDoc): string[] {
	return doc.root.children.length ? serializeDoc(doc) : [];
}

/** строки «карты» конспекта из его текста; null — в конспекте есть не только списки */
export function outlineLines(text: string, title: string): string[] | null {
	const doc = parseOutline(text, title);
	return doc ? outlineDocLines(doc) : null;
}

/** строки «карты» — снова карта конспекта (главы — пункты первого уровня, даже если глава одна) */
export function outlineFromLines(lines: string[], title: string): MapDoc {
	const empty = () => {
		const d = new MapDoc(new MapNode(""), true, title, { ...DEFAULT_STYLE });
		d.outline = true;
		return d;
	};
	if (!lines.some((l) => ITEM.test(l))) return empty();
	const d = parseList(lines, { defaultUseTab: true, fallbackTitle: title });
	if (d.virtual) {
		d.title = title;
		d.outline = true;
		return d;
	}
	const root = new MapNode("");
	const only = d.root;
	only.parent = root;
	root.children = [only];
	const out = new MapDoc(root, true, title, d.style);
	out.outline = true;
	return out;
}
