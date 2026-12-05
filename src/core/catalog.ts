// Карты в тексте заметки — для указателя: центр, размер, ссылки, тексты мыслей, отдельная ли это заметка-карта.

import { chainOf, threadLinksOf } from "./binding";
import { plainText, wikilinksOf } from "./inline";
import { MapBlock, findMapBlocks, headingAbove, parseList, splitLines } from "./parse";
import { MapProps, mapProps } from "./props";

export interface IndexedMap {
	/** путь заметки */
	path: string;
	/** номер карты в заметке */
	index: number;
	/** центр карты, без разметки */
	title: string;
	/** название для придуманного центра (заголовок над картой или имя заметки) */
	heading: string;
	/** сколько мыслей (придуманный центр не считается) */
	count: number;
	/** ссылки [[…]] в мыслях и где они */
	links: { target: string; path: number[] }[];
	/** нити [[Карта#^id|✦]] в мыслях и где они (0.6.4) */
	threads: { target: string; id: string; path: number[] }[];
	/** тексты мыслей без разметки — для поиска */
	texts: { path: number[]; text: string }[];
	/** строки списка карты — для миниатюры */
	src: string[];
	/** в заметке нет ничего, кроме этой карты (и свойств) — отдельное древо */
	standalone: boolean;
	/** узлы, к которым можно привязать: путь, строка в заметке, id (если уже есть), звенья пути от центра */
	nodes: IndexedNode[];
	/** свойства заметки для дашборда: обложка, закреплено, коллекции (0.6.3) */
	props: MapProps;
}

export interface IndexedNode {
	path: number[];
	/** строка пункта в заметке, с нуля */
	line: number;
	bid: string | null;
	/** звенья от центра до узла, без разметки: «Путь воина», «Противостояние», «Бокс» */
	chain: string[];
}

/** заметка — только карта: вне неё лишь свойства и пустые строки */
function isStandalone(lines: string[], blocks: MapBlock[]): boolean {
	if (blocks.length !== 1) return false;
	const b = blocks[0];
	let start = 0;
	if (/^---[ \t]*$/.test(lines[0] ?? "")) {
		for (let j = 1; j < lines.length; j++) {
			if (/^(---|\.\.\.)[ \t]*$/.test(lines[j])) {
				start = j + 1;
				break;
			}
		}
	}
	for (let i = start; i < lines.length; i++) {
		if (i >= b.markerLine && i <= b.endLine) continue;
		if (lines[i].trim() !== "") return false;
	}
	return true;
}

export function indexText(path: string, basename: string, text: string, useTab: boolean): IndexedMap[] {
	if (!text.includes("%%")) return [];
	const lines = splitLines(text);
	const blocks = findMapBlocks(lines);
	if (!blocks.length) return [];
	const standalone = isStandalone(lines, blocks);
	const props = mapProps(text);
	return blocks.map((b) => {
		const src = lines.slice(b.startLine, b.endLine + 1);
		const heading = headingAbove(lines, b.markerLine) || basename || "Карта";
		const doc = parseList(src, { title: heading, defaultUseTab: useTab });
		const links: IndexedMap["links"] = [];
		const texts: IndexedMap["texts"] = [];
		const nodes: IndexedNode[] = [];
		const threads: IndexedMap["threads"] = [];
		let count = 0;
		for (const n of doc.walk()) {
			if (n.isRoot && doc.virtual) continue;
			count++;
			const path = doc.pathOf(n);
			texts.push({ path, text: plainText(n.text) });
			if (!n.isNote && n.srcLine >= 0) nodes.push({ path, line: b.startLine + n.srcLine, bid: n.bid, chain: chainOf(doc, n) });
			if (n.isRoot) continue;
			for (const l of wikilinksOf(n.text)) links.push({ target: l.target, path });
			for (const t of threadLinksOf(n.text)) threads.push({ target: t.target, id: t.id, path });
		}
		return { path, index: b.index, title: plainText(doc.rootLabel()) || heading, heading, count, links, threads, texts, src, standalone, nodes, props };
	});
}

