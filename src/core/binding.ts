// Привязка (0.6.0): строка, абзац или заметка ссылается на узел карты обычной блок-ссылкой Obsidian —
// `[[Карта#^id|Бокс]]`. Id узла хранится в конце его строки в карте (parse.ts). Здесь — всё, что про текст:
// id, ссылки, путь. Задач в карте с 0.6.4 нет: чек-листы живут в прикреплённых заметках.
// Модуль не знает про Obsidian.

import { plainText } from "./inline";
import { MapDoc, MapNode } from "./model";

/** id, какой Obsidian сам ставит блокам: шесть знаков, буквы и цифры */
export function newBlockId(taken: (id: string) => boolean, random: () => number = Math.random): string {
	const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
	for (let tries = 0; tries < 1000; tries++) {
		let id = "";
		// первая — буква: так id не спутать с числом
		id += abc[Math.floor(random() * 26)];
		for (let i = 0; i < 5; i++) id += abc[Math.floor(random() * abc.length)];
		if (!taken(id)) return id;
	}
	throw new Error("не нашёлся свободный id узла");
}

/** дописать блок-id в конец строки пункта (после пометок `%%@…%%`) */
export function appendBlockId(line: string, id: string): string {
	return `${line.replace(/[ \t]+$/, "")} ^${id}`;
}

/** подпись ссылки — без знаков, которые ломают `[[…|…]]` */
export function linkLabel(text: string): string {
	return plainText(text).replace(/[|[\]#^]/g, " ").replace(/\s+/g, " ").trim() || "узел";
}

/** ссылка на узел: `[[Карта#^id|Бокс]]` */
export function nodeLink(linktext: string, id: string, label: string): string {
	return `[[${linktext}#^${id}|${linkLabel(label)}]]`;
}

// ── ссылки на узлы в тексте ──

export interface BlockLink {
	/** куда ведёт: имя или путь заметки (без #^id) */
	target: string;
	id: string;
	/** подпись после | (или null) */
	alias: string | null;
	/** где ссылка в строке */
	from: number;
	to: number;
}

const WIKI_BLOCK_RE = /!?\[\[([^\]|#]*)#\^([A-Za-z0-9-]+)(?:\|([^\]]*))?\]\]/g;
const MD_BLOCK_RE = /\[([^\]]*)\]\(([^)\s]*?)#\^([A-Za-z0-9-]+)\)/g;

/** блок-ссылки строки: вики-ссылки и ссылки Markdown */
export function blockLinksOf(line: string): BlockLink[] {
	const out: BlockLink[] = [];
	if (!line.includes("#^")) return out;
	for (const m of line.matchAll(WIKI_BLOCK_RE)) {
		out.push({ target: m[1].trim(), id: m[2], alias: m[3] ?? null, from: m.index!, to: m.index! + m[0].length });
	}
	for (const m of line.matchAll(MD_BLOCK_RE)) {
		let target = m[2];
		try {
			target = decodeURI(target);
		} catch {
			/* как есть */
		}
		out.push({ target, id: m[3], alias: m[1] || null, from: m.index!, to: m.index! + m[0].length });
	}
	return out.sort((a, b) => a.from - b.from);
}

/** переписать блок-ссылки: fix(target, id) — новое имя заметки и/или новый id, либо null, если ссылку не трогать */
export function rewriteBlockRefs(
	text: string,
	fix: (target: string, id: string) => { target?: string; id?: string } | null,
	/** каждая переписанная ссылка: как была и как стала — чтобы потом вернуть слово в слово */
	onRewrite?: (from: string, to: string) => void,
): { text: string; count: number } {
	if (!text.includes("#^")) return { text, count: 0 };
	let count = 0;
	let out = text.replace(WIKI_BLOCK_RE, (all, target: string, id: string, alias: string | undefined) => {
		const fixed = fix(target.trim(), id);
		const nextTarget = fixed?.target ?? target.trim();
		const nextId = fixed?.id ?? id;
		if (!fixed || (nextTarget === target.trim() && nextId === id)) return all;
		count++;
		const bang = all.startsWith("!") ? "!" : "";
		const to = `${bang}[[${nextTarget}#^${nextId}${alias !== undefined ? `|${alias}` : ""}]]`;
		onRewrite?.(all, to);
		return to;
	});
	out = out.replace(MD_BLOCK_RE, (all, label: string, raw: string, id: string) => {
		let target = raw;
		try {
			target = decodeURI(raw);
		} catch {
			/* как есть */
		}
		const fixed = fix(target, id);
		const nextTarget = fixed?.target ?? target;
		const nextId = fixed?.id ?? id;
		if (!fixed || (nextTarget === target && nextId === id)) return all;
		count++;
		const to = `[${label}](${encodeURI(nextTarget)}#^${nextId})`;
		onRewrite?.(all, to);
		return to;
	});
	return { text: out, count };
}

/** переписать блок-ссылки: fix(target, id) — новое имя заметки или null, если ссылку не трогать */
export function rewriteBlockLinks(text: string, fix: (target: string, id: string) => string | null): { text: string; count: number } {
	return rewriteBlockRefs(text, (target, id) => {
		const next = fix(target, id);
		return next === null ? null : { target: next };
	});
}

// ── путь узла ──

/** звенья пути узла от центра: «Путь воина», «Противостояние», «Бокс» */
export function chainOf(doc: MapDoc, node: MapNode): string[] {
	const out: string[] = [];
	let n: MapNode | null = node;
	while (n) {
		// нити ([[…|✦]]) — не часть мысли: в пути и подписях их нет
		out.unshift(plainText(n.isRoot && doc.virtual ? doc.title : withoutThreads(n.text)) || "…");
		n = n.parent;
	}
	return out;
}

/** плашка пути: последние два звена («Противостояние › Бокс»); у центра — он сам */
export function pathLabel(chain: string[]): string {
	return chain.slice(-2).join(" › ");
}

/** перенести id узлов из прежней карты в восстановленную (отмена): id, раз поставленный, не теряется.
 *  skip — id, которые не переносить (после «Влить» они возвращаются во вложенное древо) */
export function carryIds(from: MapDoc, to: MapDoc, skip?: Set<string>) {
	const used = new Set<string>();
	for (const n of to.walk()) if (n.bid) used.add(n.bid);
	for (const n of to.walk()) {
		if (n.bid) continue;
		const was = from.find(n.id);
		if (was?.bid && !used.has(was.bid) && !skip?.has(was.bid)) {
			n.bid = was.bid;
			used.add(was.bid);
		}
	}
}

// ── вклейка карты из другой заметки (0.6.4) ──

const MAP_EMBED_RE = /^[ \t]*!\[\[([^\]|#^]+?)(?:#\^([A-Za-z0-9-]+))?(?:\|[^\]]*)?\]\][ \t]*$/;

/** строка — одна вклейка `![[Карта]]` или `![[Карта#^id]]`: имя и id ветки; иначе null.
 *  Карта ли это на самом деле, решает указатель: `![[Эскиз.png]]` под это тоже подходит */
export function soleMapEmbed(line: string): { target: string; id: string | null } | null {
	const m = MAP_EMBED_RE.exec(line);
	return m ? { target: m[1].trim(), id: m[2] ?? null } : null;
}

/** то, что лежит в src у вклейки Obsidian («Путь воина#^abc123»): имя и id ветки */
export function embedSrc(src: string): { target: string; id: string | null } | null {
	const m = /^([^#|]+?)(?:#\^([A-Za-z0-9-]+))?(?:\|.*)?$/.exec(src.trim());
	return m ? { target: m[1].trim(), id: m[2] ?? null } : null;
}

// ── двойники и нити (0.6.4) ──

/** подпись нити: ссылка [[Карта#^id|✦]] — на карточке видна звёздочка, а не текст ссылки.
 *  С 0.7.0 у нити бывает своя подпись после звёздочки: [[Карта#^id|✦ соответствует]] — так пишутся связи схемы */
export const THREAD_MARK = "✦";

export function isThreadAlias(alias: string | null | undefined): boolean {
	return (alias ?? "").trim().startsWith(THREAD_MARK);
}

/** нити карточки: ссылки на узлы с подписью ✦ */
export function threadLinksOf(text: string): BlockLink[] {
	return blockLinksOf(text).filter((l) => isThreadAlias(l.alias));
}

/** текст карточки без нитей — то, что видно */
export function withoutThreads(text: string): string {
	const links = threadLinksOf(text);
	if (!links.length) return text;
	let out = "";
	let at = 0;
	for (const l of links) {
		out += text.slice(at, l.from).replace(/[ \t]+$/, "");
		at = l.to;
	}
	out += text.slice(at);
	return out.trim();
}

/** двойник: весь текст карточки — одна ссылка на узел (не нить) */
export function echoLinkOf(text: string): BlockLink | null {
	const t = text.trim();
	if (t.startsWith("!")) return null;
	const links = blockLinksOf(t);
	if (links.length !== 1) return null;
	const l = links[0];
	if (l.from !== 0 || l.to !== t.length || isThreadAlias(l.alias)) return null;
	return l;
}

/** ссылка-нить на узел */
export function threadLink(linktext: string, id: string): string {
	return `[[${linktext}#^${id}|${THREAD_MARK}]]`;
}
