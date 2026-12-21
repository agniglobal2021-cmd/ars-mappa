// «Выгрузить» (1.0): карта — в чужие форматы. Markdown — список без пометок Mappa; OPML — для MindNode,
// Workflowy, Logseq; XMind — карта для XMind (ветки, пояснения, ссылки, цвета, области, задачи);
// PDF — картинка карты на одной странице. Модуль не знает про Obsidian и экран: на входе карта
// (или PNG картинки), на выходе байты файла. Что выгружено, читает импорт Mappa — карта возвращается.

import { strToU8, zipSync } from "fflate";
import { Look, Tone, effectiveStyles, resolveLook } from "./deco";
import { linkDisplay, parseInline, plainText } from "./inline";
import { DocKind, MapDoc, MapNode } from "./model";

export type ExportKind = "png" | "pdf" | "md" | "opml" | "xmind";

export interface ExportInfo {
	kind: ExportKind;
	/** кнопка в листе «Выгрузить» */
	label: string;
	/** что выйдет — строкой под кнопкой */
	does: string;
	ext: string;
}

export const EXPORTS: ExportInfo[] = [
	{ kind: "png", label: "Картинкой — PNG", does: "вся карта крупно, в цветах темы", ext: "png" },
	{ kind: "pdf", label: "PDF", does: "та же картинка одной страницей — печатать и отправлять", ext: "pdf" },
	{ kind: "md", label: "Markdown", does: "список без пометок Mappa — в любую заметку или приложение", ext: "md" },
	{ kind: "opml", label: "OPML", does: "для MindNode, Workflowy, Logseq, OmniOutliner", ext: "opml" },
	{ kind: "xmind", label: "XMind", does: "карта XMind: ветки, пояснения, ссылки, цвета, области", ext: "xmind" },
];

/** файл выгрузки — хозяину (плагину) сохранить */
export interface ExportFile {
	data: Uint8Array;
	ext: string;
	/** название карты — из него имя файла */
	title: string;
	/** открыть сразу во вкладке: PDF и Markdown Obsidian показывает сам */
	open: boolean;
}

/** что можно выгрузить: у древа — всё; у схемы и доски — картинкой и PDF (у них не ветки, а места) */
export function exportsFor(kind: DocKind): ExportInfo[] {
	return kind === "map" ? EXPORTS : EXPORTS.filter((e) => e.kind === "png" || e.kind === "pdf");
}

// ── общее: мысль без разметки, пояснения отдельно ──

/** название центра: у придуманного центра — заголовок карты */
function rootTitle(doc: MapDoc): string {
	return plainText(doc.rootLabel()) || "Карта";
}

/** текст мысли со строками продолжения — одной строкой */
function wholeText(n: MapNode): string {
	return [n.text, ...n.extra.map((e) => e.text)].filter((t) => t.trim()).join(" ");
}

/** пояснения мысли — текстом: строки сохраняются, пояснения — через пустую строку */
function notesOf(n: MapNode): string {
	return n.children
		.filter((c) => c.isNote)
		.map((c) =>
			[c.text, ...c.extra.map((e) => e.text)]
				.map((t) => plainText(t))
				.join("\n")
				.trim(),
		)
		.filter(Boolean)
		.join("\n\n");
}

/** вся мысль — одна ссылка на сайт: подпись и адрес */
function soleWebLink(text: string): { label: string; href: string } | null {
	const parts = parseInline(text.trim());
	if (parts.length !== 1) return null;
	const p = parts[0];
	if (p.t !== "link" || !/^[a-z][a-z0-9+.-]*:/i.test(p.href)) return null;
	return { label: plainText(text) || p.href, href: p.href };
}

function branches(n: MapNode): MapNode[] {
	return n.children.filter((c) => !c.isNote);
}

// ── Markdown: заголовок — центр, ветки — список; пояснения — курсивом под мыслью ──

/** ссылки Obsidian — их подписью: выгрузка — для любого приложения, а в хранилище копия со ссылками
 *  стала бы вторым источником обратных ссылок у всех заметок карты */
function portable(t: string): string {
	return t.replace(/!?\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => (alias?.trim() || linkDisplay(target.trim())).replace(/[[\]]/g, ""));
}

export function mapMarkdown(doc: MapDoc): string {
	const out: string[] = [`# ${rootTitle(doc)}`, ""];
	const rootNotes = doc.virtual ? "" : notesOf(doc.root);
	if (rootNotes) out.push(...rootNotes.split("\n").map((l) => (l ? `*${l}*` : "")), "");
	const list = (nodes: MapNode[], indent: string) => {
		let k = 0;
		for (const n of nodes) {
			if (n.isNote) continue;
			const numbered = /^\d/.test(n.marker);
			k++;
			const marker = numbered ? `${k}.` : "-";
			const task = n.task !== null ? `[${n.task}] ` : "";
			out.push(`${indent}${marker} ${task}${portable(n.text)}`.trimEnd());
			for (const e of n.extra) out.push(e.text ? `${indent}\t${portable(e.text)}` : "");
			for (const c of n.children) {
				if (!c.isNote) continue;
				const lines = [c.text, ...c.extra.map((e) => e.text)].filter((t) => t.trim()).map(portable);
				if (!lines.length) continue;
				out.push(`${indent}\t- ${italic(lines[0])}`);
				for (const l of lines.slice(1)) out.push(`${indent}\t\t${italic(l)}`);
			}
			list(n.children, indent + "\t");
		}
	};
	// центр — заголовком; его ветки — список первого уровня
	list(doc.root.children, "");
	while (out.length && out[out.length - 1] === "") out.pop();
	return out.join("\n") + "\n";
}

/** курсив, если внутри нет своих звёздочек и подчёркиваний — иначе как есть */
function italic(t: string): string {
	const s = t.trim();
	return /[*_]/.test(s) ? s : `*${s}*`;
}

// ── OPML 2.0 ──

function xmlAttr(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/\r?\n/g, "&#10;")
		.replace(/\t/g, "&#9;")
		// управляющие знаки XML не допускает
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

export function mapOpml(doc: MapDoc): string {
	const title = rootTitle(doc);
	const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<opml version="2.0">', "\t<head>", `\t\t<title>${xmlAttr(title)}</title>`, "\t</head>", "\t<body>"];
	const outline = (n: MapNode, depth: number, text?: string) => {
		const pad = "\t".repeat(depth);
		const link = soleWebLink(n.text);
		const attrs = [`text="${xmlAttr(text ?? (link ? link.label : plainText(wholeText(n))))}"`];
		if (link) attrs.push(`type="link"`, `url="${xmlAttr(link.href)}"`);
		const note = notesOf(n);
		if (note) attrs.push(`_note="${xmlAttr(note)}"`);
		if (n.task !== null) attrs.push(`_status="${n.task === "x" ? "checked" : "unchecked"}"`);
		const kids = branches(n);
		if (!kids.length) {
			out.push(`${pad}<outline ${attrs.join(" ")}/>`);
			return;
		}
		out.push(`${pad}<outline ${attrs.join(" ")}>`);
		for (const c of kids) outline(c, depth + 1);
		out.push(`${pad}</outline>`);
	};
	outline(doc.root, 2, title);
	out.push("\t</body>", "</opml>", "");
	return out.join("\n");
}

// ── XMind (content.json в zip — XMind 2020 и новее) ──

/** цвета палитры для XMind: узнаются импортом Mappa как те же пигменты */
const XMIND_TONE: Record<Tone, string> = {
	red: "#C0392B",
	orange: "#D35400",
	ochre: "#C9A227",
	green: "#3F8F5E",
	blue: "#2F5EA8",
	purple: "#7D3C98",
	brown: "#6E4B2A",
	gray: "#6B6B6B",
};

/** значки Mappa, у которых в XMind есть пара */
const XMIND_MARKER: Record<string, string> = {
	вопрос: "symbol-question",
	важно: "symbol-exclam",
	звезда: "star-red",
	флаг: "flag-red",
	да: "symbol-right",
	нет: "symbol-wrong",
};

interface XTopic {
	id: string;
	class: "topic";
	title: string;
	structureClass?: string;
	extensions?: { provider: string; content: { name: string; content: string }[] }[];
	children?: { attached?: XTopic[]; detached?: XTopic[] };
	notes?: { plain: { content: string } };
	href?: string;
	markers?: { markerId: string }[];
	boundaries?: { id: string; range: string; title?: string; style?: { id: string; properties: Record<string, string> } }[];
	style?: { id: string; properties: Record<string, string> };
	position?: { x: number; y: number };
}

export interface XmindOptions {
	/** сторона ветки первого уровня, как она стоит на экране; нет — как записано (без записи — справа) */
	sideOf?: (n: MapNode) => 1 | -1;
	/** id тем (для проверок); по умолчанию — случайные */
	newId?: () => string;
}

function randomId(): string {
	const c = globalThis.crypto as Crypto | undefined;
	if (c?.randomUUID) return c.randomUUID().replace(/-/g, "").slice(0, 26);
	return Math.random().toString(36).slice(2, 14) + Math.random().toString(36).slice(2, 14);
}

function xmindStyle(look: Look, newId: () => string): XTopic["style"] | undefined {
	const p: Record<string, string> = {};
	if (look.color) {
		const hex = XMIND_TONE[look.color];
		if (look.solid) {
			p["svg:fill"] = hex;
			p["fo:color"] = "#FFFFFF";
		} else {
			p["border-line-color"] = hex;
			p["border-line-width"] = "2pt";
			p["fo:color"] = hex;
		}
	}
	if (look.shape === "oval") p["shape-class"] = "org.xmind.topicShape.ellipserect";
	else if (look.shape === "text") p["shape-class"] = "org.xmind.topicShape.underline";
	if (look.bold) p["fo:font-weight"] = "bold";
	if (look.italic) p["fo:font-style"] = "italic";
	if (look.size === "small") p["fo:font-size"] = "10pt";
	else if (look.size === "big") p["fo:font-size"] = "20pt";
	else if (look.size === "title") p["fo:font-size"] = "28pt";
	if (look.lineColor && look.lineColor !== "branch") p["line-color"] = XMIND_TONE[look.lineColor];
	if (look.linePattern === "dash" || look.linePattern === "dot") p["line-pattern"] = look.linePattern;
	if (look.lineWidth === "thin") p["line-width"] = "1pt";
	else if (look.lineWidth === "thick") p["line-width"] = "4pt";
	return Object.keys(p).length ? { id: newId(), properties: p } : undefined;
}

/** как стоят ветки (1.1–1.2) → структура темы XMind; «рукой» и «по порядку» в XMind не переносятся */
function xmindStructure(n: MapNode): string | undefined {
	switch (n.deco.kids) {
		case "timeline":
			return n.deco.axis?.dir === "down" ? "org.xmind.ui.timeline.vertical" : "org.xmind.ui.timeline.horizontal";
		case "fishbone":
			return n.dir === "left" ? "org.xmind.ui.fishbone.rightHeaded" : "org.xmind.ui.fishbone.leftHeaded";
		case "table":
			return "org.xmind.ui.treetable";
		case "both":
			return "org.xmind.ui.map.unbalanced";
		default:
			return undefined;
	}
}

export function mapXmindContent(doc: MapDoc, o: XmindOptions = {}): unknown[] {
	const newId = o.newId ?? randomId;
	const styles = effectiveStyles(doc.styles);
	const topic = (n: MapNode, title?: string): XTopic => {
		const link = soleWebLink(n.text);
		const t: XTopic = { id: newId(), class: "topic", title: title ?? (link ? link.label : plainText(wholeText(n))) };
		if (link) t.href = link.href;
		const note = notesOf(n);
		if (note) t.notes = { plain: { content: note } };
		const look = resolveLook(n.deco, styles);
		const markers: { markerId: string }[] = [];
		if (n.task !== null) markers.push({ markerId: n.task === "x" ? "task-done" : "task-start" });
		if (look.icon && XMIND_MARKER[look.icon]) markers.push({ markerId: XMIND_MARKER[look.icon] });
		if (markers.length) t.markers = markers;
		const st = xmindStyle(look, newId);
		if (st) t.style = st;
		const area = n.deco.area;
		if (area) {
			const b: NonNullable<XTopic["boundaries"]>[number] = { id: newId(), range: "master" };
			if (area.label) b.title = area.label;
			if (area.color) b.style = { id: newId(), properties: { "svg:fill": XMIND_TONE[area.color] } };
			t.boundaries = [b];
		}
		// как стоят ветки (1.1): линия времени и обе стороны — структурой темы XMind
		const sc = !n.isRoot ? xmindStructure(n) : undefined;
		if (sc) t.structureClass = sc;
		// ветки центра раскладываются ниже: по сторонам и свободные
		const kids = n.isRoot ? [] : branches(n);
		if (kids.length) t.children = { attached: kids.map((c) => topic(c)) };
		return t;
	};
	const root = doc.root;
	const rt = topic(root, rootTitle(doc));
	// ветки первого уровня: справа — первыми, их число XMind берёт из «right-number»
	const tops = branches(root).filter((c) => !c.free);
	const side = (n: MapNode): 1 | -1 => o.sideOf?.(n) ?? (n.side === -1 ? -1 : 1);
	const right = tops.filter((c) => side(c) === 1);
	const left = tops.filter((c) => side(c) === -1);
	const rsc = root.deco.kids && root.deco.kids !== "both" ? xmindStructure(root) : undefined;
	if (rsc) rt.structureClass = rsc;
	else {
		rt.structureClass = "org.xmind.ui.map.unbalanced";
		rt.extensions = [{ provider: "org.xmind.ui.map.unbalanced", content: [{ name: "right-number", content: String(right.length) }] }];
	}
	const attached = [...right, ...left].map((c) => topic(c));
	// свободные блоки — свободными темами там же, где стоят
	const detached = branches(root)
		.filter((c) => c.free)
		.map((c) => {
			const t = topic(c);
			if (c.pos) t.position = { x: Math.round(c.pos.x), y: Math.round(c.pos.y) };
			return t;
		});
	rt.children = {};
	if (attached.length) rt.children.attached = attached;
	if (detached.length) rt.children.detached = detached;
	if (!attached.length && !detached.length) delete rt.children;
	return [{ id: newId(), class: "sheet", title: rootTitle(doc), rootTopic: rt, topicPositioning: "fixed" }];
}

export function mapXmind(doc: MapDoc, o: XmindOptions = {}): Uint8Array {
	const content = mapXmindContent(doc, o);
	return zipSync(
		{
			"content.json": strToU8(JSON.stringify(content)),
			"metadata.json": strToU8(JSON.stringify({ creator: { name: "Mappa", version: "1.0" } })),
			"manifest.json": strToU8(JSON.stringify({ "file-entries": { "content.json": {}, "metadata.json": {} } })),
		},
		{ level: 6 },
	);
}

// ── PDF: картинка карты (PNG из «Картинкой») на одной странице, без пересжатия ──

interface PngInfo {
	width: number;
	height: number;
	colors: 1 | 3;
	/** сжатые строки с фильтрами PNG — PDF понимает их как есть (Predictor 15) */
	data: Uint8Array;
}

function readPng(png: Uint8Array): PngInfo {
	const sig = [137, 80, 78, 71, 13, 10, 26, 10];
	if (png.length < 33 || sig.some((b, i) => png[i] !== b)) throw new Error("это не PNG");
	const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
	let at = 8;
	let width = 0;
	let height = 0;
	let colors: 1 | 3 = 3;
	const idat: Uint8Array[] = [];
	let total = 0;
	while (at + 8 <= png.length) {
		const len = v.getUint32(at);
		const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
		const body = png.subarray(at + 8, at + 8 + len);
		if (type === "IHDR") {
			width = v.getUint32(at + 8);
			height = v.getUint32(at + 12);
			const depth = body[8];
			const ctype = body[9];
			const interlace = body[12];
			if (depth !== 8 || (ctype !== 2 && ctype !== 0) || interlace !== 0) throw new Error("PNG этого вида в PDF без пересжатия не встаёт");
			colors = ctype === 0 ? 1 : 3;
		} else if (type === "IDAT") {
			idat.push(body);
			total += body.length;
		} else if (type === "IEND") break;
		at += 12 + len;
	}
	if (!width || !height || !idat.length) throw new Error("PNG без картинки");
	const data = new Uint8Array(total);
	let o = 0;
	for (const p of idat) {
		data.set(p, o);
		o += p.length;
	}
	return { width, height, colors, data };
}

/** строка PDF для любого текста: UTF-16 с меткой порядка — шестнадцатеричной строкой */
function pdfText(s: string): string {
	let hex = "FEFF";
	for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
	return `<${hex}>`;
}

function num(n: number): string {
	return (Math.round(n * 100) / 100).toString();
}

/** самая большая страница, которую открывают читалки PDF (200 дюймов) */
const PDF_MAX = 14400;

/** PDF из PNG карты. width и height — размер страницы в пунктах (обычно — размер карты на экране) */
export function pngToPdf(png: Uint8Array, o: { title?: string; width?: number; height?: number } = {}): Uint8Array {
	const img = readPng(png);
	let pw = o.width ?? img.width * 0.75;
	let ph = o.height ?? img.height * 0.75;
	const k = Math.min(1, PDF_MAX / Math.max(pw, ph));
	pw *= k;
	ph *= k;
	const enc = new TextEncoder();
	const parts: Uint8Array[] = [];
	const offsets: number[] = [];
	let size = 0;
	const push = (p: Uint8Array | string) => {
		const b = typeof p === "string" ? enc.encode(p) : p;
		parts.push(b);
		size += b.length;
	};
	const obj = (n: number, ...body: (string | Uint8Array)[]) => {
		offsets[n] = size;
		push(`${n} 0 obj\n`);
		for (const b of body) push(b);
		push("\nendobj\n");
	};
	push("%PDF-1.4\n");
	push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
	obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
	obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
	obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(pw)} ${num(ph)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
	obj(
		4,
		`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.colors === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 ` +
			`/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${img.colors} /BitsPerComponent 8 /Columns ${img.width} >> /Length ${img.data.length} >>\nstream\n`,
		img.data,
		"\nendstream",
	);
	const draw = `q\n${num(pw)} 0 0 ${num(ph)} 0 0 cm\n/Im0 Do\nQ\n`;
	obj(5, `<< /Length ${enc.encode(draw).length} >>\nstream\n${draw}endstream`);
	obj(6, `<< /Title ${pdfText(o.title ?? "Карта")} /Creator ${pdfText("Mappa")} /Producer ${pdfText("Mappa")} >>`);
	const xref = size;
	const count = 7;
	let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
	for (let n = 1; n < count; n++) table += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
	push(table);
	push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
	const all = new Uint8Array(size);
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.length;
	}
	return all;
}
