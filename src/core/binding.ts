// Привязка (0.6.0): строка, абзац или заметка ссылается на узел карты обычной блок-ссылкой Obsidian —
// `[[Карта#^id|Бокс]]`. Id узла хранится в конце его строки в карте (parse.ts), задачи — обычные
// строки `- [ ] …` в любых заметках. Здесь — всё, что про текст: id, ссылки, задачи, счётчики, путь.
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

/** строка задачи для ежедневной заметки; текст можно не писать — тогда только ссылка */
export function taskLine(text: string, link: string): string {
	const t = text.replace(/\s+/g, " ").trim();
	return t ? `- [ ] ${t} ${link}` : `- [ ] ${link}`;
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

// ── задачи ──

export interface TaskLine {
	/** строка в заметке, с нуля */
	line: number;
	/** символ в [ ] */
	status: string;
	/** текст задачи без ссылок на узлы — для списка */
	text: string;
	/** на какие узлы ссылается */
	links: { target: string; id: string; alias: string | null }[];
}

const TASK_LINE_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[(.)\](?:[ \t]+(.*))?$/;

/** открыта ли задача: сделанные (x) и отменённые (-) не считаются */
export function isOpenStatus(status: string): boolean {
	return status !== "x" && status !== "X" && status !== "-";
}

/** задачи заметки, которые ссылаются на узлы карт */
export function boundTasks(text: string): TaskLine[] {
	if (!text.includes("#^")) return [];
	const out: TaskLine[] = [];
	const lines = text.split(/\r?\n/);
	let fence: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i];
		const f = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(l);
		if (fence) {
			if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
			continue;
		}
		if (f) {
			fence = f[1];
			continue;
		}
		if (!l.includes("#^")) continue;
		const m = TASK_LINE_RE.exec(l);
		if (!m) continue;
		const body = m[2] ?? "";
		const links = blockLinksOf(body);
		if (!links.length) continue;
		let shown = body;
		for (const k of [...links].reverse()) shown = shown.slice(0, k.from) + shown.slice(k.to);
		shown = plainText(shown.replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/, "")).replace(/\s+/g, " ").trim();
		out.push({ line: i, status: m[1], text: shown, links: links.map((k) => ({ target: k.target, id: k.id, alias: k.alias })) });
	}
	return out;
}

/** отметить задачу сделанной (или снова открыть) — заменить символ в [ ] на строке line */
export function setTaskStatus(text: string, line: number, done: boolean): string | null {
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	const lines = text.split(/\r?\n/);
	const l = lines[line];
	if (l === undefined) return null;
	const m = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)(.)(\].*)$/.exec(l);
	if (!m) return null;
	lines[line] = `${m[1]}${done ? "x" : " "}${m[3]}`;
	return lines.join(eol);
}

/** вставить строку задачи в заметку: в конец раздела «Задачи», если он есть, иначе в конец заметки */
export function insertTask(note: string, line: string): string {
	const eol = note.includes("\r\n") ? "\r\n" : "\n";
	const lines = note.split(/\r?\n/);
	let section = -1;
	let level = 0;
	for (let i = 0; i < lines.length; i++) {
		const h = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(lines[i]);
		if (h && /задач/i.test(h[2])) {
			section = i;
			level = h[1].length;
			break;
		}
	}
	if (section >= 0) {
		let end = lines.length;
		for (let i = section + 1; i < lines.length; i++) {
			const h = /^(#{1,6})[ \t]/.exec(lines[i]);
			if (h && h[1].length <= level) {
				end = i;
				break;
			}
		}
		// последняя непустая строка раздела
		let at = end;
		while (at > section + 1 && /^[ \t]*$/.test(lines[at - 1])) at--;
		lines.splice(at, 0, line);
		return lines.join(eol);
	}
	while (lines.length && /^[ \t]*$/.test(lines[lines.length - 1])) lines.pop();
	lines.push(line);
	return lines.join(eol) + eol;
}

// ── путь узла и счётчики ──

/** звенья пути узла от центра: «Путь воина», «Противостояние», «Бокс» */
export function chainOf(doc: MapDoc, node: MapNode): string[] {
	const out: string[] = [];
	let n: MapNode | null = node;
	while (n) {
		out.unshift(plainText(n.isRoot && doc.virtual ? doc.title : n.text) || "…");
		n = n.parent;
	}
	return out;
}

/** плашка пути: последние два звена («Противостояние › Бокс»); у центра — он сам */
export function pathLabel(chain: string[]): string {
	return chain.slice(-2).join(" › ");
}

/** ids узлов ветки (с самим узлом) */
export function branchIds(node: MapNode): string[] {
	const out: string[] = [];
	const walk = (n: MapNode) => {
		if (n.bid) out.push(n.bid);
		for (const c of n.children) walk(c);
	};
	walk(node);
	return out;
}

/** счётчик открытых задач у каждой карточки — по всей ветке с вложенными.
 *  direct(node) — ключи задач самого узла (по его id и, у двери, задачи древа за ней);
 *  задача со ссылками на два узла одной ветки считается в ветке один раз */
export function branchCounts(doc: MapDoc, direct: (node: MapNode) => string[]): Map<number, number> {
	const out = new Map<number, number>();
	const walk = (n: MapNode): Set<string> => {
		const keys = new Set(direct(n));
		for (const ch of n.children) for (const k of walk(ch)) keys.add(k);
		if (keys.size) out.set(n.id, keys.size);
		return keys;
	};
	walk(doc.root);
	return out;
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

/** задача ветки — для списка в правке карты */
export interface BranchTask {
	/** заметка, где задача */
	file: string;
	/** строка в заметке */
	line: number;
	/** текст задачи (без ссылки) */
	text: string;
	/** имя заметки — подпись под текстом */
	where: string;
	/** к какому узлу привязана — «Противостояние › Бокс» */
	node: string;
}
