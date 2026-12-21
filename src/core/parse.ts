// Карта в заметке — обычный вложенный список сразу под строкой `%% карта %%`.
// Здесь: поиск таких блоков в тексте, разбор списка в дерево и запись дерева обратно в строки.

import { Dir, decoTokens, parseMarks, parseStyleLines, styleLines } from "./deco";
import { DocKind, ExtraLine, MapDoc, MapNode, MapStyle, kindName } from "./model";
import { HEADER_CLOSE_RE, HEADER_OPEN_RE, parseRelLines, parseRouteLines, parseTypeLines, relLines, routeLines, typeLines } from "./schemaFormat";

export const MARKER_TEXT = "%% карта %%";
/** схема (0.7.0): узлы на своих местах, связи, области */
export const SCHEMA_MARKER_TEXT = "%% схема %%";
/** строка-метка доски (0.10) */
export const BOARD_MARKER_TEXT = "%% доска %%";
/** метка, необязательно с версией формата (0.9): `%% карта %%` — версия 1, `%% карта · v2 %%` — вторая */
export const MARKER_RE = /^[ \t]{0,3}%%[ \t]*(карта|схема|доска)(?:[ \t]*·?[ \t]*v(\d{1,3}))?[ \t]*%%[ \t]*$/iu;

/** версия формата, которую понимает эта Mappa. Без пометки в метке — 1: заметки ради версии не правятся.
 *  Пометка появится, только когда формат поменяется так, что старая Mappa испортила бы заметку, — тогда
 *  старая (с 0.9) откроет такую карту только для чтения и попросит обновиться */
export const FORMAT_VERSION = 1;

/** строка-метка: карта или схема; null — не метка */
export function markerKind(line: string): DocKind | null {
	const m = MARKER_RE.exec(line);
	if (!m) return null;
	const k = m[1].toLowerCase();
	return k === "схема" ? "schema" : k === "доска" ? "board" : "map";
}

/** версия формата в метке (без пометки — 1); null — не метка */
export function markerVersion(line: string): number | null {
	const m = MARKER_RE.exec(line);
	if (!m) return null;
	return m[2] ? Number(m[2]) : 1;
}
const ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const TASK_RE = /^\[([^\]])\](?:[ \t]+(.*))?$/;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
/** пометки карточки в конце строки пункта: %%@>%% — сторона, %%@120,-40%% — место, %%@стиль:Вопрос%% — оформление (deco.ts) */
const MARKS_RE = /[ \t]*%%@((?:[^%]|%(?!%))*)%%[ \t]*$/;
/** блок-id Obsidian в конце строки пункта: `- Бокс %%@>%% ^ab12cd` — на него ведут ссылки `[[Карта#^ab12cd]]` */
const BLOCK_ID_RE = /(?:^|[ \t]+)\^([A-Za-z0-9-]+)[ \t]*$/;
/** строка, которая начинает новый блок и не может быть ленивым продолжением пункта */
const BLOCK_START_RE = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|%%|\||<|(?:[-*_][ \t]*){3,}$|\[\^[^\]]+\]:)/;

export interface MapBlock {
	/** номер карты в заметке, с нуля */
	index: number;
	/** строка `%% карта %%` (с нуля) */
	markerLine: number;
	/** первая строка карты: блок стилей `%%стили`, если он есть, иначе первая строка списка */
	startLine: number;
	/** первая строка списка */
	listStart: number;
	/** последняя непустая строка списка (включительно) */
	endLine: number;
	/** карта или схема */
	kind: DocKind;
	/** версия формата из метки (0.9): без пометки — 1 */
	version: number;
}

export function splitLines(text: string): string[] {
	return text.split(/\r?\n/);
}

export function isBlank(line: string): boolean {
	return /^[ \t]*$/.test(line);
}

/** ширина отступа в колонках; таб — до следующей кратной 4 */
export function columnWidth(s: string, startCol = 0): number {
	let col = startCol;
	for (const ch of s) {
		if (ch === "\t") col += 4 - (col % 4);
		else col += 1;
	}
	return col;
}

/** индекс символа в строке, на котором достигается колонка col (для срезания отступа) */
function indexAtColumn(line: string, col: number): number {
	let c = 0;
	let i = 0;
	while (i < line.length && c < col) {
		const ch = line[i];
		if (ch === " ") c += 1;
		else if (ch === "\t") c += 4 - (c % 4);
		else break;
		i++;
	}
	return i;
}

interface ItemMatch {
	indentStr: string;
	indent: number;
	marker: string;
	contentOffset: number;
	rest: string;
}

function matchItem(line: string): ItemMatch | null {
	const m = ITEM_RE.exec(line);
	if (!m) return null;
	const indentStr = m[1];
	const marker = m[2];
	const indent = columnWidth(indentStr);
	const afterMarker = indent + marker.length;
	let contentOffset: number;
	if (m[3] === undefined) {
		contentOffset = afterMarker + 1;
	} else {
		const spaces = columnWidth(m[3], afterMarker) - afterMarker;
		contentOffset = spaces >= 5 ? afterMarker + 1 : afterMarker + spaces;
	}
	return { indentStr, indent, marker, contentOffset, rest: m[4] ?? "" };
}

export function isMarkerLine(line: string): boolean {
	return MARKER_RE.test(line);
}

/** все карты в тексте заметки (строки уже разбиты) */
export function findMapBlocks(lines: string[]): MapBlock[] {
	const blocks: MapBlock[] = [];
	let i = 0;
	const n = lines.length;
	// свойства в начале заметки
	if (n > 0 && /^---[ \t]*$/.test(lines[0])) {
		for (let j = 1; j < n; j++) {
			if (/^(---|\.\.\.)[ \t]*$/.test(lines[j])) {
				i = j + 1;
				break;
			}
		}
	}
	let fence: string | null = null;
	for (; i < n; i++) {
		const line = lines[i];
		const f = FENCE_RE.exec(line);
		if (fence) {
			if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^[ \t]*[`~]+[ \t]*$/.test(line)) fence = null;
			continue;
		}
		if (f) {
			fence = f[1];
			continue;
		}
		const kind = markerKind(line);
		if (!kind) continue;
		let s = i + 1;
		while (s < n && isBlank(lines[s])) s++;
		if (s >= n) continue;
		const body = s;
		// стили карты (у схемы ещё связи, типы, маршруты) — комментариями сразу под меткой
		let broken = false;
		while (s < n && HEADER_OPEN_RE.test(lines[s])) {
			let close = s + 1;
			while (close < n && !HEADER_CLOSE_RE.test(lines[close])) close++;
			if (close >= n) {
				broken = true;
				break;
			}
			s = close + 1;
			while (s < n && isBlank(lines[s])) s++;
		}
		if (broken || s >= n) continue;
		const first = matchItem(lines[s]);
		if (!first || first.indent > 3) continue;
		const end = listEnd(lines, s, first.indent);
		blocks.push({ index: blocks.length, markerLine: i, startLine: body, listStart: s, endLine: end, kind, version: markerVersion(line) ?? 1 });
		i = end;
	}
	return blocks;
}

/** где кончается список, начатый на строке start */
function listEnd(lines: string[], start: number, baseIndent: number): number {
	let last = start;
	let prevBlank = false;
	for (let j = start + 1; j < lines.length; j++) {
		const line = lines[j];
		if (isBlank(line)) {
			prevBlank = true;
			continue;
		}
		const item = matchItem(line);
		const indent = columnWidth(/^[ \t]*/.exec(line)![0]);
		if (item && item.indent >= baseIndent) {
			last = j;
		} else if (indent > baseIndent && indent >= baseIndent + 2) {
			// отступ — продолжение пункта
			last = j;
		} else if (!prevBlank && !item && !BLOCK_START_RE.test(line)) {
			// ленивое продолжение абзаца пункта (как в Markdown)
			last = j;
		} else {
			break;
		}
		prevBlank = false;
	}
	return last;
}

/** ближайший заголовок над строкой — название для придуманного корня */
export function headingAbove(lines: string[], line: number): string {
	for (let i = line - 1; i >= 0; i--) {
		const m = /^[ \t]{0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(lines[i]);
		if (m) return m[2].trim();
	}
	return "";
}

export interface ParseOptions {
	/** вложенность по умолчанию, если в списке её ещё нет */
	defaultUseTab?: boolean;
	/** название корня, если пунктов верхнего уровня несколько и заголовка над картой нет */
	fallbackTitle?: string;
	/** карта или схема (по строке-метке) */
	kind?: DocKind;
}

/** разбор строк карты (startLine..endLine: блоки стилей, связей, типов, маршрутов и список) в дерево */
export function parseList(bodyLines: string[], opts: ParseOptions & { title?: string } = {}): MapDoc {
	let k = 0;
	const head: Record<string, string[]> = {};
	for (;;) {
		while (k < bodyLines.length && isBlank(bodyLines[k])) k++;
		const m = k < bodyLines.length ? HEADER_OPEN_RE.exec(bodyLines[k]) : null;
		if (!m) break;
		let close = k + 1;
		while (close < bodyLines.length && !HEADER_CLOSE_RE.test(bodyLines[close])) close++;
		if (close >= bodyLines.length) break;
		head[m[1].toLowerCase()] = bodyLines.slice(k + 1, close);
		k = close + 1;
	}
	const listLines = Object.keys(head).length ? bodyLines.slice(k) : bodyLines;
	const doc = parseItems(listLines, opts);
	// строки пунктов — от начала строк карты (с блоками в начале)
	const shift = bodyLines.length - listLines.length;
	if (shift) for (const n of doc.walk()) if (n.srcLine >= 0) n.srcLine += shift;
	doc.styles = parseStyleLines(head["стили"] ?? []);
	doc.relTypes = parseRelLines(head["связи"] ?? []);
	doc.nodeTypes = parseTypeLines(head["типы"] ?? []);
	doc.routes = parseRouteLines(head["маршруты"] ?? []);
	return doc;
}

function parseItems(listLines: string[], opts: ParseOptions & { title?: string }): MapDoc {
	const tops: MapNode[] = [];
	const stack: { node: MapNode; contentOffset: number }[] = [];
	let pendingBlank = 0;
	let usesTab = false;
	let spaceUnit = 0;
	let baseIndent = "";
	let lastNode: MapNode | null = null;
	const indentOf = new Map<MapNode, number>();

	for (let lineNo = 0; lineNo < listLines.length; lineNo++) {
		const line = listLines[lineNo];
		if (isBlank(line)) {
			pendingBlank++;
			continue;
		}
		const m = matchItem(line);
		if (m) {
			const node = new MapNode("");
			node.marker = m.marker;
			let rest = m.rest;
			// id узла стоит последним, после пометок; написанный руками до них — тоже id
			let bid = BLOCK_ID_RE.exec(rest);
			if (bid) rest = rest.slice(0, bid.index);
			const marks = MARKS_RE.exec(rest);
			if (marks) {
				rest = rest.slice(0, marks.index);
				const p = parseMarks(marks[1]);
				node.side = p.side;
				node.pos = p.pos;
				node.dir = p.dir;
				node.free = p.free;
				node.deco = p.deco;
			}
			if (!bid) {
				bid = BLOCK_ID_RE.exec(rest);
				if (bid) rest = rest.slice(0, bid.index);
			}
			if (bid) node.bid = bid[1];
			node.srcLine = lineNo;
			const t = TASK_RE.exec(rest);
			if (t) {
				node.task = t[1];
				node.text = (t[2] ?? "").replace(/[ \t]+$/, "");
			} else {
				node.text = rest.replace(/[ \t]+$/, "");
			}
			node.blankBefore = tops.length === 0 && stack.length === 0 ? 0 : pendingBlank;
			pendingBlank = 0;
			while (stack.length && m.indent < stack[stack.length - 1].contentOffset) stack.pop();
			if (m.indentStr.includes("\t")) usesTab = true;
			if (stack.length) {
				const parent = stack[stack.length - 1].node;
				if (!usesTab && spaceUnit === 0 && parent.children.length === 0) {
					const parentIndent = indentOf.get(parent);
					if (parentIndent !== undefined) spaceUnit = Math.max(1, m.indent - parentIndent);
				}
				node.parent = parent;
				parent.children.push(node);
			} else {
				if (tops.length === 0) baseIndent = m.indentStr;
				tops.push(node);
			}
			indentOf.set(node, m.indent);
			stack.push({ node, contentOffset: m.contentOffset });
			lastNode = node;
			continue;
		}
		if (!lastNode) continue;
		// продолжение: самый глубокий открытый пункт, чьё содержимое начинается не правее строки
		const indent = columnWidth(/^[ \t]*/.exec(line)![0]);
		let owner: { node: MapNode; contentOffset: number } | null = null;
		for (let k = stack.length - 1; k >= 0; k--) {
			if (stack[k].contentOffset <= indent) {
				owner = stack[k];
				break;
			}
		}
		let target: MapNode;
		let text: string;
		if (owner) {
			target = owner.node;
			text = line.slice(indexAtColumn(line, owner.contentOffset));
			// всё глубже владельца закрыто
			while (stack.length && stack[stack.length - 1] !== owner) stack.pop();
		} else {
			target = lastNode;
			text = line.replace(/^[ \t]+/, "");
		}
		const extra: ExtraLine = { text: text.replace(/[ \t]+$/, ""), blankBefore: pendingBlank };
		pendingBlank = 0;
		if (target.children.length) target.tail.push(extra);
		else target.extra.push(extra);
		lastNode = target;
	}

	const style: MapStyle = {
		useTab: usesTab || (spaceUnit === 0 && (opts.defaultUseTab ?? true)),
		spaceUnit: spaceUnit || 4,
		baseIndent,
	};
	// схема и доска: центра нет — узлы и области пункты первого уровня, у каждого своё место
	if (opts.kind === "schema" || opts.kind === "board") {
		const root = new MapNode(opts.title || opts.fallbackTitle || kindName(opts.kind));
		for (const t of tops) {
			t.free = false;
			t.side = null;
			t.parent = root;
			root.children.push(t);
		}
		const doc = new MapDoc(root, true, root.text, style);
		doc.kind = opts.kind;
		return doc;
	}
	// свободные блоки — пункты первого уровня с пометкой «свободно»: на карте они дети центра без линии
	for (const t of tops) for (const n of walkTree(t)) if (n !== t) n.free = false;
	const linked = tops.filter((t) => !t.free);
	const free = tops.filter((t) => t.free);
	if (linked.length === 1) {
		const root = linked[0];
		root.parent = null;
		for (const f of free) {
			f.parent = root;
			root.children.push(f);
		}
		return new MapDoc(root, false, "", style);
	}
	const root = new MapNode(opts.title || opts.fallbackTitle || "Карта");
	for (const t of tops) {
		t.parent = root;
		root.children.push(t);
	}
	return new MapDoc(root, true, root.text, style);
}

function* walkTree(n: MapNode): Generator<MapNode> {
	yield n;
	for (const c of n.children) yield* walkTree(c);
}

/** карта номер index из текста заметки */
export function parseMapAt(text: string, index: number, opts: ParseOptions = {}): { doc: MapDoc; block: MapBlock; lines: string[] } | null {
	const lines = splitLines(text);
	const block = findMapBlocks(lines)[index];
	if (!block) return null;
	const doc = parseList(lines.slice(block.startLine, block.endLine + 1), {
		...opts,
		kind: block.kind,
		title: headingAbove(lines, block.markerLine) || opts.fallbackTitle,
	});
	return { doc, block, lines };
}

// ── запись обратно ──

const DIR_WORD: Record<Dir, string> = { right: "вправо", left: "влево", down: "вниз", up: "вверх", column: "столбиком" };

function childIndent(indentStr: string, marker: string, style: MapStyle): string {
	if (style.useTab) return indentStr + "\t";
	const w = columnWidth(indentStr);
	const need = marker.length + 1;
	return " ".repeat(w + Math.max(style.spaceUnit, need));
}

function emitExtras(out: string[], extras: ExtraLine[], indent: string) {
	for (const e of extras) {
		for (let k = 0; k < e.blankBefore; k++) out.push("");
		out.push(e.text === "" ? "" : indent + e.text);
	}
}

/** пометки для строки пункта — место и оформление; в режиме чтения их не видно */
export function marksComment(item: MapNode): string {
	const tokens: string[] = [];
	if (item.parent) {
		const free = item.free && item.parent.isRoot;
		if (free) tokens.push("свободно");
		if (item.pos) tokens.push(`${Math.round(item.pos.x)},${Math.round(item.pos.y)}`);
		else if (!free && item.side !== null && item.parent.isRoot) tokens.push(item.side < 0 ? "<" : ">");
		if (item.dir) tokens.push(DIR_WORD[item.dir]);
	}
	const deco = decoTokens(item.deco);
	// у оси вниз стороны — слева и справа
	if (item.deco.lane && item.parent?.deco.axis?.dir === "down") {
		const i = deco.indexOf(`сторона:${item.deco.lane === "first" ? "над" : "под"}`);
		if (i >= 0) deco[i] = `сторона:${item.deco.lane === "first" ? "слева" : "справа"}`;
	}
	tokens.push(...deco);
	return tokens.length ? `%%@${tokens.join(" ")}%%` : "";
}

function emitGroup(out: string[], items: MapNode[], indentStr: string, style: MapStyle) {
	if (!items.length) return;
	const numbered = /^\d/.exec(items[0].marker);
	let start = 1;
	let delim = ".";
	if (numbered) {
		start = parseInt(items[0].marker, 10);
		if (!isFinite(start)) start = 1;
		delim = items[0].marker.endsWith(")") ? ")" : ".";
	}
	const bullet = items.find((i) => !/^\d/.test(i.marker))?.marker ?? "-";
	items.forEach((item, i) => {
		for (let k = 0; k < item.blankBefore; k++) out.push("");
		const marker = numbered ? `${start + i}${delim}` : /^\d/.test(item.marker) ? bullet : item.marker;
		const task = item.task !== null ? `[${item.task}] ` : "";
		const layout = marksComment(item);
		const line = `${indentStr}${marker} ${task}${item.text}`;
		const body = item.text === "" && !task && !layout && !item.bid ? line : line.replace(/[ \t]+$/, "");
		const withMarks = layout ? `${body} ${layout}` : body;
		out.push(item.bid ? `${withMarks} ^${item.bid}` : withMarks);
		const inner = childIndent(indentStr, marker, style);
		emitExtras(out, item.extra, inner);
		emitGroup(out, item.children, inner, style);
		emitExtras(out, item.tail, inner);
	});
}

/** строки карты: блоки в начале (стили; у схемы — связи, типы, маршруты) и список */
export function serializeDoc(doc: MapDoc): string[] {
	const out: string[] = [...styleLines(doc.styles), ...relLines(doc.relTypes), ...typeLines(doc.nodeTypes), ...routeLines(doc.routes)];
	if (doc.virtual && doc.root.children.length === 0) return [...out, `${doc.style.baseIndent}- ${doc.title}`];
	if (doc.virtual) {
		emitGroup(out, doc.root.children, doc.style.baseIndent, doc.style);
		return out;
	}
	// свободные блоки — пунктами первого уровня после древа
	const root = doc.root;
	const free = root.children.filter((c) => c.free);
	if (free.length) root.children = root.children.filter((c) => !c.free);
	try {
		emitGroup(out, [root], doc.style.baseIndent, doc.style);
	} finally {
		if (free.length) root.children = [...root.children, ...free];
	}
	if (free.length) emitGroup(out, free, doc.style.baseIndent, doc.style);
	return out;
}

/** заменить карту номер index (стили и список) на новые строки; null — карты нет */
export function replaceMapBlock(text: string, index: number, newList: string[]): string | null {
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	const lines = splitLines(text);
	const block = findMapBlocks(lines)[index];
	if (!block) return null;
	const next = [...lines.slice(0, block.startLine), ...newList, ...lines.slice(block.endLine + 1)];
	return next.join(eol);
}

export interface Insertion {
	from: { line: number; ch: number };
	to: { line: number; ch: number };
	text: string;
	/** строка, на которой окажется `%% карта %%` */
	markerLine: number;
}

/** куда и что вставить, чтобы под курсором появилась новая карта, отделённая пустыми строками */
export function mapInsertion(lines: string[], cursorLine: number, rootText: string): Insertion {
	const cur = lines[cursorLine] ?? "";
	const count = lines.length;
	const body = `${MARKER_TEXT}\n- ${rootText}`;
	if (isBlank(cur)) {
		const prev = cursorLine > 0 ? lines[cursorLine - 1] : "";
		const next = cursorLine + 1 < count ? lines[cursorLine + 1] : "";
		const before = cursorLine > 0 && !isBlank(prev) ? "\n" : "";
		// после списка всегда остаётся строка: туда встанет курсор, а карта не раскроется текстом
		const after = cursorLine + 1 >= count || !isBlank(next) ? "\n" : "";
		return {
			from: { line: cursorLine, ch: 0 },
			to: { line: cursorLine, ch: cur.length },
			text: `${before}${body}${after}`,
			markerLine: cursorLine + (before ? 1 : 0),
		};
	}
	const next = cursorLine + 1 < count ? lines[cursorLine + 1] : "";
	const after = cursorLine + 1 >= count || !isBlank(next) ? "\n" : "";
	const end = { line: cursorLine, ch: cur.length };
	return { from: end, to: end, text: `\n\n${body}${after}`, markerLine: cursorLine + 2 };
}

const ITEM_START = /^[ \t]{0,3}([-*+]|\d{1,9}[.)])([ \t]|$)/;
const LIST_PART = /^[ \t]*([-*+]|\d{1,9}[.)])([ \t]|$)|^[ \t]{2,}\S/;

/** верхняя строка списка под курсором; null — курсор не в списке или список уже карта */
export function listTopAt(lines: string[], at: number): number | null {
	if (!LIST_PART.test(lines[at] ?? "")) return null;
	let top = at;
	for (let j = at - 1; j >= 0; j--) {
		const l = lines[j];
		if (isBlank(l)) {
			if (j > 0 && LIST_PART.test(lines[j - 1])) continue;
			break;
		}
		if (LIST_PART.test(l)) top = j;
		else break;
	}
	while (top <= at && !ITEM_START.test(lines[top])) top++;
	if (top > at) return null;
	if (findMapBlocks(lines).some((b) => b.markerLine <= at && at <= b.endLine)) return null;
	return top;
}
