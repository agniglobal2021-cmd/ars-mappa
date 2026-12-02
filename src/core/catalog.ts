// Карты в тексте заметки — для указателя: центр, размер, ссылки, тексты мыслей, отдельная ли это заметка-карта.

import { plainText, wikilinksOf } from "./inline";
import { MapBlock, findMapBlocks, headingAbove, parseList, splitLines } from "./parse";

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
	/** тексты мыслей без разметки — для поиска */
	texts: { path: number[]; text: string }[];
	/** строки списка карты — для миниатюры */
	src: string[];
	/** в заметке нет ничего, кроме этой карты (и свойств) — отдельное древо */
	standalone: boolean;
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
	return blocks.map((b) => {
		const src = lines.slice(b.startLine, b.endLine + 1);
		const heading = headingAbove(lines, b.markerLine) || basename || "Карта";
		const doc = parseList(src, { title: heading, defaultUseTab: useTab });
		const links: IndexedMap["links"] = [];
		const texts: IndexedMap["texts"] = [];
		let count = 0;
		for (const n of doc.walk()) {
			if (n.isRoot && doc.virtual) continue;
			count++;
			const path = doc.pathOf(n);
			texts.push({ path, text: plainText(n.text) });
			if (n.isRoot) continue;
			for (const l of wikilinksOf(n.text)) links.push({ target: l.target, path });
		}
		return { path, index: b.index, title: plainText(doc.rootLabel()) || heading, heading, count, links, texts, src, standalone };
	});
}

