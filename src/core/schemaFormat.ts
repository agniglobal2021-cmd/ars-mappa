// Схема (0.7.0): блоки в начале, сразу под `%% схема %%` — как `%%стили` у карты.
//   %%связи
//   путь: линия:тонкая
//   эманирует: стрелка цвет:охра
//   уравновешивает: линия:пунктир цвет:киноварь обе
//   %%
//   %%типы
//   Сефира: Номер, Имя Бога, Архангел, Планета
//   %%
//   %%маршруты
//   Молния: ^ket ^cho ^bin ^ches
//   %%
// Без плагина это скрытые комментарии: в режиме чтения их не видно.

import { LinePattern, LineWidth, PATTERNS, Tone, WIDTHS, sameName, toneName, toneOf, tokenize } from "./deco";

/** тип связи: подпись в легенде и вид линии */
export interface RelType {
	name: string;
	pattern?: LinePattern;
	width?: LineWidth;
	color?: Tone;
	/** стрелка: нет, к концу связи, на обоих концах */
	arrow: "none" | "end" | "both";
	/** незнакомые слова — как были */
	unknown?: string[];
}

/** тип узла: какие поля у него есть */
export interface NodeType {
	name: string;
	fields: string[];
}

/** маршрут обхода: узлы по порядку (их id) */
export interface SchemaRoute {
	name: string;
	ids: string[];
}

export const HEADER_OPEN_RE = /^[ \t]{0,3}%%[ \t]*(стили|связи|типы|маршруты)[ \t]*$/iu;
export const HEADER_CLOSE_RE = /^[ \t]*%%[ \t]*$/;

function norm(s: string): string {
	return s.trim().toLowerCase().replace(/ё/g, "е");
}

/** имя в строке блока: двоеточие — разделитель, поэтому в имени его нет */
function cleanName(s: string): string {
	return s.replace(/[:\n%]/g, " ").replace(/\s+/g, " ").trim();
}

function byName<T extends { id: string; name: string }>(list: T[], word: string): T["id"] | undefined {
	const w = norm(word);
	return list.find((x) => norm(x.name) === w || x.id === w)?.id;
}

/** строка `имя: слова` → имя и слова; null — строка не такая */
function splitLine(raw: string): { name: string; rest: string } | null {
	const m = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(raw);
	if (!m) return null;
	const name = m[1].replace(/^«([\s\S]*)»$/, "$1").trim();
	return name ? { name, rest: m[2] } : null;
}

// ── типы связей ──

export function parseRelLines(lines: string[]): RelType[] {
	const out: RelType[] = [];
	for (const raw of lines) {
		const s = splitLine(raw);
		if (!s) continue;
		const t: RelType = { name: s.name, arrow: "none" };
		const unknown: string[] = [];
		for (const tok of tokenize(s.rest)) {
			const w = norm(tok);
			if (w === "стрелка" || w === "стрелкой") {
				if (t.arrow !== "both") t.arrow = "end";
				continue;
			}
			if (w === "обе" || w === "в-обе-стороны" || w === "двусторонняя") {
				t.arrow = "both";
				continue;
			}
			if (w === "без-стрелки") {
				t.arrow = "none";
				continue;
			}
			const m = /^([^:]+):(.*)$/.exec(tok);
			const key = m ? norm(m[1]) : "";
			const value = m ? m[2] : tok;
			if (key === "цвет") {
				const c = toneOf(value);
				if (c) t.color = c;
				else unknown.push(tok);
				continue;
			}
			if (key === "линия" || !m) {
				let ok = false;
				for (const part of value.split(",")) {
					const p = norm(part);
					if (!p) continue;
					const pat = byName(PATTERNS, p);
					const wd = byName(WIDTHS, p);
					const c = toneOf(p);
					if (pat) t.pattern = pat;
					else if (wd) t.width = wd;
					else if (c && key === "линия") t.color = c;
					else continue;
					ok = true;
				}
				if (!ok) unknown.push(tok);
				continue;
			}
			unknown.push(tok);
		}
		if (unknown.length) t.unknown = unknown;
		const i = out.findIndex((x) => sameName(x.name, t.name));
		if (i >= 0) out[i] = t;
		else out.push(t);
	}
	return out;
}

/** вид типа связи — словами */
export function relTokens(t: RelType): string[] {
	const out: string[] = [];
	const line: string[] = [];
	if (t.pattern && t.pattern !== "solid") line.push(PATTERNS.find((p) => p.id === t.pattern)?.name ?? t.pattern);
	if (t.width && t.width !== "normal") line.push(WIDTHS.find((p) => p.id === t.width)?.name ?? t.width);
	if (line.length) out.push(`линия:${line.join(",")}`);
	if (t.color) out.push(`цвет:${toneName(t.color)}`);
	if (t.arrow === "end") out.push("стрелка");
	else if (t.arrow === "both") out.push("обе");
	if (t.unknown) out.push(...t.unknown);
	return out;
}

export function relLines(types: RelType[]): string[] {
	if (!types.length) return [];
	return ["%%связи", ...types.map((t) => `${cleanName(t.name)}: ${relTokens(t).join(" ")}`.trimEnd()), "%%"];
}

// ── типы узлов ──

export function parseTypeLines(lines: string[]): NodeType[] {
	const out: NodeType[] = [];
	for (const raw of lines) {
		const s = splitLine(raw);
		if (!s) continue;
		const fields: string[] = [];
		for (const f of s.rest.split(",")) {
			const name = cleanName(f);
			if (name && !fields.some((x) => sameName(x, name))) fields.push(name);
		}
		const t: NodeType = { name: s.name, fields };
		const i = out.findIndex((x) => sameName(x.name, t.name));
		if (i >= 0) out[i] = t;
		else out.push(t);
	}
	return out;
}

export function typeLines(types: NodeType[]): string[] {
	if (!types.length) return [];
	return ["%%типы", ...types.map((t) => `${cleanName(t.name)}: ${t.fields.map(cleanName).filter(Boolean).join(", ")}`.trimEnd()), "%%"];
}

// ── маршруты ──

export function parseRouteLines(lines: string[]): SchemaRoute[] {
	const out: SchemaRoute[] = [];
	for (const raw of lines) {
		const s = splitLine(raw);
		if (!s) continue;
		const ids = s.rest
			.split(/[\s,]+/)
			.map((x) => x.trim().replace(/^\^/, ""))
			.filter((x) => /^[A-Za-z0-9-]+$/.test(x));
		const r: SchemaRoute = { name: s.name, ids };
		const i = out.findIndex((x) => sameName(x.name, r.name));
		if (i >= 0) out[i] = r;
		else out.push(r);
	}
	return out;
}

export function routeLines(routes: SchemaRoute[]): string[] {
	if (!routes.length) return [];
	return ["%%маршруты", ...routes.map((r) => `${cleanName(r.name)}: ${r.ids.map((id) => `^${id}`).join(" ")}`.trimEnd()), "%%"];
}

export function findRelType(types: RelType[], name: string): RelType | undefined {
	return types.find((t) => sameName(t.name, name));
}

export function cloneRel(t: RelType): RelType {
	return { ...t, unknown: t.unknown ? [...t.unknown] : undefined };
}
