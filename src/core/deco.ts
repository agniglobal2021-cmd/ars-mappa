// Оформление карты в самой заметке — короткие скрытые пометки в конце строки мысли, в том же
// комментарии `%%@…%%`, что и место карточки: `- Почему меч? %%@> стиль:Вопрос%%`.
// Без плагина остаётся обычный список, в режиме чтения пометок не видно.
//
// Слова пометок:
//   >  <  120,-40          — сторона ветки и место карточки (как в 0.2)
//   стиль:Вопрос           — готовый стиль (стиль:«Мой стиль» — если в имени пробелы)
//   цвет:охра              — цвет карточки из палитры; заливка:сплошная — залить целиком
//   форма:овал|рамка|текст — форма карточки
//   размер:мелко|крупно|заголовок, жирно, курсив
//   значок:книга           — значок перед текстом
//   линия:пунктир,толстая,киноварь — линия к этой ветке и всему, что на ней
//   размер:обычно, значок:пусто, линия:обычная,ветки — отменить то, что дал стиль
//   ветвление:плавно|уступом|скруглённо|прямо|скобкой — как ветвится эта карточка и всё под ней
//   вправо, влево, вниз, вверх, столбиком — куда растут её ветки (место, не оформление)
//   ветки:порядок|обе|время|рыба|таблица|рукой — как стоят её ветки (1.1–1.2): по порядку сами, в обе
//                          стороны, линией времени, рыбьей костью, таблицей, где поставили рукой
//                          («рукой» — и всё древо под ней)
//   ось:вниз,над,плотно    — линия времени и рыбья кость (1.3): куда идёт ось (вправо, влево, вниз), все ветки на
//                          одной стороне (над/под, у оси вниз — слева/справа; без этого — по очереди), шаг (плотно, просторно)
//   сторона:над|под        — ветка на оси: с какой стороны (у оси вниз — слева/справа); без этого — как велит ось
//   свободно — блок ни с чем не связан (пункт первого уровня после древа)
//   пояснение, пояснение:свёрнуто — мысль-наклейка без линии
//   область:охра«Подпись»  — цветной фон под веткой с подписью
//   ширина:360 высота:240  — размер, заданный уголком (в точках карты); без них размер сам
//   окно:свёрнуто          — окно заметки свёрнуто до шапки (0.7.2)
//   отовсюду               — у мысли видны и ветки из других её мест: подлинника и двойников (1.4)
// Схема (0.7.0, см. schema.ts):
//   тип:Сефира             — тип узла: с ним приходят поля (блок %%типы)
//   связь:путь, связь      — пункт — связь (ссылка на узел) этого типа или без типа (блок %%связи)
//   узлы:^ches,^gev        — область схемы: какие узлы в ней
//   линза:Души             — в какой линзе видна область
//   пара:^bin              — пара для зеркала: двигаешь узел — пара встаёт симметрично
// Незнакомые слова (от будущих версий) сохраняются как есть.
//
// Стили описываются один раз — блоком в начале карты, сразу под `%% карта %%`:
//   %%стили
//   Вопрос: цвет:киноварь форма:овал значок:вопрос линия:пунктир
//   %%
// Четыре стиля встроены («Раздел», «Вопрос», «Источник», «Идея»); блок нужен для своих и для правки встроенных.

export type Tone = "red" | "orange" | "ochre" | "green" | "blue" | "purple" | "brown" | "gray";
export type Shape = "frame" | "oval" | "text";
/** normal — «Обычно» поверх стиля, который делает крупно или мелко */
export type Size = "small" | "big" | "title" | "normal";
export type LinePattern = "solid" | "dash" | "dot";
/** normal — обычная толщина поверх стиля или толстой ветки выше */
export type LineWidth = "thin" | "thick" | "normal";
/** branch — «Цвет ветки» поверх стиля, который красит линию */
export type LineColor = Tone | "branch";
/** как ветвится карточка: плавные кривые, уступом (прямые углы), уступом скруглённо, прямые, скобкой */
export type Fork = "curve" | "elbow" | "round" | "straight" | "brace";
export const FORKS: { id: Fork; name: string }[] = [
	{ id: "curve", name: "плавно" },
	{ id: "elbow", name: "уступом" },
	{ id: "round", name: "скруглённо" },
	{ id: "straight", name: "прямо" },
	{ id: "brace", name: "скобкой" },
];
/** куда растут ветки карточки */
export type Dir = "right" | "left" | "down" | "up" | "column";
export const DIRS: { id: Dir; name: string }[] = [
	{ id: "right", name: "вправо" },
	{ id: "left", name: "влево" },
	{ id: "down", name: "вниз" },
	{ id: "up", name: "вверх" },
	{ id: "column", name: "столбиком" },
];

/** как стоят ветки карточки (1.1): сами по порядку, в обе стороны, вдоль линии времени, рукой */
export type Kids = "auto" | "both" | "timeline" | "fishbone" | "table" | "manual";
export const KIDS: { id: Kids; name: string }[] = [
	{ id: "auto", name: "порядок" },
	{ id: "both", name: "обе" },
	{ id: "timeline", name: "время" },
	{ id: "fishbone", name: "рыба" },
	{ id: "table", name: "таблица" },
	{ id: "manual", name: "рукой" },
];

/** сторона оси: первая — над осью (у оси вниз — слева), вторая — под ней (справа) */
export type Lane = "first" | "second";
/** ось линии времени и рыбьей кости (1.3) */
export interface AxisOpts {
	dir?: "right" | "left" | "down";
	side?: Lane;
	step?: "tight" | "loose";
}

/** палитра под тему Ars Memoria: пигменты старых рукописей — цвет должен значить смысл */
export const TONES: { id: Tone; name: string; aliases: string[] }[] = [
	{ id: "red", name: "киноварь", aliases: ["красный"] },
	{ id: "orange", name: "сурик", aliases: ["оранжевый"] },
	{ id: "ochre", name: "охра", aliases: ["жёлтый", "желтый", "золото"] },
	{ id: "green", name: "ярь", aliases: ["ярь-медянка", "зелёный", "зеленый"] },
	{ id: "blue", name: "лазурь", aliases: ["лазурит", "синий"] },
	{ id: "purple", name: "пурпур", aliases: ["фиолетовый"] },
	{ id: "brown", name: "сепия", aliases: ["коричневый"] },
	{ id: "gray", name: "сажа", aliases: ["серый", "чёрный", "черный"] },
];

export const SHAPES: { id: Shape; name: string }[] = [
	{ id: "frame", name: "рамка" },
	{ id: "oval", name: "овал" },
	{ id: "text", name: "текст" },
];

export const SIZES: { id: Exclude<Size, "normal">; name: string }[] = [
	{ id: "small", name: "мелко" },
	{ id: "big", name: "крупно" },
	{ id: "title", name: "заголовок" },
];

export const PATTERNS: { id: LinePattern; name: string }[] = [
	{ id: "solid", name: "сплошная" },
	{ id: "dash", name: "пунктир" },
	{ id: "dot", name: "точки" },
];

export const WIDTHS: { id: LineWidth; name: string }[] = [
	{ id: "thin", name: "тонкая" },
	{ id: "thick", name: "толстая" },
	{ id: "normal", name: "обычная" },
];

/** значки: имя в заметке → подпись в панели */
export const ICON_NAMES = [
	"вопрос",
	"важно",
	"идея",
	"книга",
	"цитата",
	"звезда",
	"флаг",
	"ключ",
	"глаз",
	"сердце",
	"огонь",
	"да",
	"нет",
	"время",
	"человек",
	"солнце",
	"луна",
] as const;

/** как выглядит карточка: это задают и стиль, и сама мысль */
export interface Look {
	color?: Tone;
	solid?: boolean;
	shape?: Shape;
	size?: Size;
	bold?: boolean;
	italic?: boolean;
	/** "" — без значка поверх стиля со значком */
	icon?: string;
	linePattern?: LinePattern;
	lineWidth?: LineWidth;
	lineColor?: LineColor;
	/** как ветвится карточка (и всё под ней, пока глубже не задали своё) */
	fork?: Fork;
}

/** всё оформление мысли */
export interface Deco extends Look {
	style?: string;
	/** мысль-наклейка: открыта или свёрнута в «i» */
	note?: "open" | "folded";
	/** цветная область под веткой */
	area?: { color?: Tone; label?: string };
	/** размер, заданный уголком: ширина и (у окон и картинок) высота, в точках карты */
	box?: { w?: number; h?: number };
	/** окно заметки свёрнуто до шапки: `окно:свёрнуто` (0.7.2) */
	win?: "folded";
	/** как стоят ветки карточки: `ветки:рукой` (1.1); не оформление, а место — в стили не входит */
	kids?: Kids;
	/** ось линии времени и рыбьей кости (1.3): куда идёт, все ветки на одной стороне, шаг — `ось:вниз,над,плотно` */
	axis?: AxisOpts;
	/** ветка на оси: с какой стороны — первой (над, слева) или второй (под, справа) — `сторона:над` (1.3) */
	lane?: Lane;
	/** у мысли, что стоит в нескольких местах (подлинник и двойники): видны и ветки из других мест — `отовсюду` (1.4) */
	everywhere?: boolean;
	// ── схема (0.7.0) ──
	/** тип узла схемы: `тип:Сефира` */
	ntype?: string;
	/** пункт — связь этого типа: `связь:путь` ("" — связь без типа) */
	rel?: string;
	/** область схемы: id узлов в ней (`узлы:^ches,^gev`) */
	members?: string[];
	/** линза области: `линза:Души` */
	lens?: string;
	/** пара для зеркала: `пара:^bin` */
	pair?: string;
	/** незнакомые слова — как были */
	unknown?: string[];
}

export interface StyleDef {
	name: string;
	look: Look;
	unknown?: string[];
}

export const LOOK_KEYS: (keyof Look)[] = ["color", "solid", "shape", "size", "bold", "italic", "icon", "linePattern", "lineWidth", "lineColor", "fork"];

/** встроенные стили: их можно переопределить в карте */
export const BUILTIN_STYLES: StyleDef[] = [
	{ name: "Раздел", look: { color: "brown", solid: true, size: "big", bold: true, lineWidth: "thick" } },
	{ name: "Вопрос", look: { color: "red", shape: "oval", icon: "вопрос", linePattern: "dash" } },
	{ name: "Источник", look: { color: "blue", icon: "книга", linePattern: "dot" } },
	{ name: "Идея", look: { color: "ochre", icon: "идея" } },
];

function norm(s: string): string {
	return s.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}

export function sameName(a: string, b: string): boolean {
	return norm(a) === norm(b);
}

export function toneOf(word: string): Tone | undefined {
	const w = norm(word);
	for (const t of TONES) if (norm(t.name) === w || t.id === w || t.aliases.some((a) => norm(a) === w)) return t.id;
	return undefined;
}

export function toneName(t: Tone): string {
	return TONES.find((x) => x.id === t)?.name ?? t;
}

function byName<T extends { id: string; name: string }>(list: T[], word: string): T["id"] | undefined {
	const w = norm(word);
	return list.find((x) => norm(x.name) === w || x.id === w)?.id;
}

function nameOf<T extends { id: string; name: string }>(list: T[], id: string): string {
	return list.find((x) => x.id === id)?.name ?? id;
}

export function iconOf(word: string): string | undefined {
	const w = norm(word);
	return (ICON_NAMES as readonly string[]).find((n) => norm(n) === w);
}

/** слова пометки: через пробел, «…» — одним словом вместе с пробелами */
export function tokenize(src: string): string[] {
	const out: string[] = [];
	let cur = "";
	let quote = false;
	for (const ch of src) {
		if (quote) {
			cur += ch;
			if (ch === "»") quote = false;
			continue;
		}
		if (ch === "«") {
			quote = true;
			cur += ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (cur) out.push(cur);
			cur = "";
			continue;
		}
		cur += ch;
	}
	if (cur) out.push(cur);
	return out;
}

function unquote(v: string): string {
	return v.replace(/^«([\s\S]*)»$/, "$1");
}

/** имя или подпись: в кавычках, если там пробел или знаки, ломающие пометку */
function quoteIfNeeded(v: string): string {
	return /[\s«»:%,]/.test(v) || v === "" ? `«${v.replace(/[«»]/g, "")}»` : v;
}

/** одно слово пометки → поля оформления; false — слово незнакомое */
function readToken(tok: string, d: Deco): boolean {
	const lower = norm(tok);
	if (lower === "жирно") return (d.bold = true);
	if (lower === "курсив") return (d.italic = true);
	if (lower === "пояснение") return !!(d.note = "open");
	if (lower === "область") return !!(d.area = d.area ?? {});
	if (lower === "отовсюду") return (d.everywhere = true);
	if (lower === "связь") {
		d.rel = "";
		return true;
	}
	const m = /^([^:«]+):([\s\S]*)$/.exec(tok);
	if (!m) return false;
	const key = norm(m[1]);
	const value = m[2];
	const v = norm(unquote(value));
	switch (key) {
		case "стиль": {
			const name = unquote(value).trim();
			if (!name) return false;
			d.style = name;
			return true;
		}
		case "цвет": {
			const t = toneOf(v);
			if (!t) return false;
			d.color = t;
			return true;
		}
		case "заливка":
			if (v === "сплошная" || v === "сплошь") d.solid = true;
			else if (v === "светлая" || v === "обычная") d.solid = false;
			else return false;
			return true;
		case "форма": {
			const s = byName(SHAPES, v);
			if (!s) return false;
			d.shape = s;
			return true;
		}
		case "размер": {
			const s = v === "обычно" || v === "обычный" ? "normal" : byName(SIZES, v);
			if (!s) return false;
			d.size = s;
			return true;
		}
		case "значок": {
			const i = v === "пусто" || v === "без" ? "" : iconOf(v);
			if (i === undefined) return false;
			d.icon = i;
			return true;
		}
		case "ветвление": {
			const f = byName(FORKS, v === "скругленно" ? "скруглённо" : v);
			if (!f) return false;
			d.fork = f;
			return true;
		}
		case "ветки": {
			const k = byName(KIDS, v);
			if (!k) return false;
			d.kids = k;
			return true;
		}
		case "ось": {
			const a: AxisOpts = {};
			for (const w of v.split(",").map((x) => x.trim()).filter(Boolean)) {
				if (w === "вправо" || w === "влево" || w === "вниз") a.dir = w === "вправо" ? "right" : w === "влево" ? "left" : "down";
				else if (w === "над" || w === "сверху" || w === "слева") a.side = "first";
				else if (w === "под" || w === "снизу" || w === "справа") a.side = "second";
				else if (w === "плотно" || w === "плотнее") a.step = "tight";
				else if (w === "просторно" || w === "просторнее") a.step = "loose";
				else return false;
			}
			d.axis = a;
			return true;
		}
		case "сторона": {
			if (v === "над" || v === "сверху" || v === "слева") d.lane = "first";
			else if (v === "под" || v === "снизу" || v === "справа") d.lane = "second";
			else return false;
			return true;
		}
		case "линия": {
			let ok = false;
			for (const part of value.split(",")) {
				const p = norm(part);
				if (!p) continue;
				const pat = byName(PATTERNS, p);
				const w = byName(WIDTHS, p);
				const t: LineColor | undefined = p === "ветки" || p === "ветка" ? "branch" : toneOf(p);
				if (pat) d.linePattern = pat;
				else if (w) d.lineWidth = w;
				else if (t) d.lineColor = t;
				else continue;
				ok = true;
			}
			return ok;
		}
		case "ширина":
		case "высота": {
			const n = /^\d{1,4}$/.test(v) ? Number(v) : NaN;
			if (!isFinite(n)) return false;
			const lim = key === "ширина" ? BOX_W : BOX_H;
			d.box = { ...d.box, [key === "ширина" ? "w" : "h"]: clampBox(n, lim) };
			return true;
		}
		case "окно":
			if (v !== "свёрнуто" && v !== "свернуто") return false;
			d.win = "folded";
			return true;
		case "пояснение":
			d.note = v === "свёрнуто" || v === "свернуто" ? "folded" : "open";
			return true;
		// ── схема (0.7.0) ──
		case "тип": {
			const name = unquote(value).trim();
			if (!name) return false;
			d.ntype = name;
			return true;
		}
		case "связь":
			d.rel = unquote(value).trim();
			return true;
		case "линза": {
			const name = unquote(value).trim();
			if (!name) return false;
			d.lens = name;
			return true;
		}
		case "узлы": {
			const ids = value
				.split(",")
				.map((s) => s.trim().replace(/^\^/, ""))
				.filter((s) => /^[A-Za-z0-9-]+$/.test(s));
			d.members = [...new Set([...(d.members ?? []), ...ids])];
			return true;
		}
		case "пара": {
			const id = value.trim().replace(/^\^/, "");
			if (!/^[A-Za-z0-9-]+$/.test(id)) return false;
			d.pair = id;
			return true;
		}
		case "область": {
			const am = /^([^«]*)(?:«([\s\S]*)»)?$/.exec(value);
			if (!am) return false;
			const area: { color?: Tone; label?: string } = {};
			// «область:охра:«Подпись»» — лишнее двоеточие перед подписью прощается
			const colorWord = am[1].replace(/:\s*$/, "").trim();
			if (colorWord) {
				const t = toneOf(colorWord);
				if (!t) return false;
				area.color = t;
			}
			if (am[2] !== undefined && am[2].trim()) area.label = am[2].trim();
			d.area = area;
			return true;
		}
	}
	return false;
}

/** пределы размера уголком, в точках карты */
export const BOX_W = { min: 80, max: 1200 };
export const BOX_H = { min: 48, max: 1200 };

export function clampBox(n: number, lim: { min: number; max: number }): number {
	return Math.round(Math.min(lim.max, Math.max(lim.min, n)));
}

export interface ParsedMarks {
	side: 1 | -1 | null;
	pos: { x: number; y: number } | null;
	/** куда растут ветки — записанное у карточки */
	dir: Dir | null;
	/** свободный блок */
	free: boolean;
	deco: Deco;
}

/** содержимое комментария `%%@…%%` → место и оформление */
export function parseMarks(src: string): ParsedMarks {
	const out: ParsedMarks = { side: null, pos: null, dir: null, free: false, deco: {} };
	const unknown: string[] = [];
	for (const tok of tokenize(src)) {
		if (tok === ">" || tok === "<") {
			out.side = tok === "<" ? -1 : 1;
			continue;
		}
		const lower = norm(tok);
		const dir = DIRS.find((x) => x.name === lower);
		if (dir) {
			out.dir = dir.id;
			continue;
		}
		if (lower === "свободно") {
			out.free = true;
			continue;
		}
		const p = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(tok);
		if (p) {
			out.pos = { x: Math.round(parseFloat(p[1])), y: Math.round(parseFloat(p[2])) };
			continue;
		}
		if (!readToken(tok, out.deco)) unknown.push(tok);
	}
	if (unknown.length) out.deco.unknown = unknown;
	return out;
}

/** внешний вид → слова пометки (без места и стиля) */
export function lookTokens(l: Look): string[] {
	const out: string[] = [];
	if (l.color) out.push(`цвет:${toneName(l.color)}`);
	if (l.solid === true) out.push("заливка:сплошная");
	else if (l.solid === false) out.push("заливка:светлая");
	if (l.shape) out.push(`форма:${nameOf(SHAPES, l.shape)}`);
	if (l.size) out.push(`размер:${l.size === "normal" ? "обычно" : nameOf(SIZES, l.size)}`);
	if (l.bold) out.push("жирно");
	if (l.italic) out.push("курсив");
	if (l.icon) out.push(`значок:${l.icon}`);
	else if (l.icon === "") out.push("значок:пусто");
	const line: string[] = [];
	if (l.linePattern) line.push(nameOf(PATTERNS, l.linePattern));
	if (l.lineWidth) line.push(nameOf(WIDTHS, l.lineWidth));
	if (l.lineColor) line.push(l.lineColor === "branch" ? "ветки" : toneName(l.lineColor));
	if (line.length) out.push(`линия:${line.join(",")}`);
	if (l.fork) out.push(`ветвление:${nameOf(FORKS, l.fork)}`);
	return out;
}

/** оформление мысли → слова пометки (без места) */
export function decoTokens(d: Deco): string[] {
	const out: string[] = [];
	if (d.style) out.push(`стиль:${quoteIfNeeded(d.style)}`);
	out.push(...lookTokens(d));
	if (d.note) out.push(d.note === "folded" ? "пояснение:свёрнуто" : "пояснение");
	if (d.area) {
		const c = d.area.color ? toneName(d.area.color) : "";
		const l = d.area.label ? `«${d.area.label.replace(/[«»%]/g, "")}»` : "";
		out.push(c || l ? `область:${c}${l}` : "область");
	}
	if (d.box?.w) out.push(`ширина:${Math.round(d.box.w)}`);
	if (d.box?.h) out.push(`высота:${Math.round(d.box.h)}`);
	if (d.win === "folded") out.push("окно:свёрнуто");
	if (d.kids) out.push(`ветки:${nameOf(KIDS, d.kids)}`);
	if (d.axis) {
		const a = d.axis;
		const w: string[] = [];
		if (a.dir) w.push(a.dir === "right" ? "вправо" : a.dir === "left" ? "влево" : "вниз");
		if (a.side) w.push(a.dir === "down" ? (a.side === "first" ? "слева" : "справа") : a.side === "first" ? "над" : "под");
		if (a.step) w.push(a.step === "tight" ? "плотно" : "просторно");
		if (w.length) out.push(`ось:${w.join(",")}`);
	}
	if (d.lane) out.push(`сторона:${d.lane === "first" ? "над" : "под"}`);
	if (d.everywhere) out.push("отовсюду");
	out.push(...schemaTokens(d));
	if (d.unknown) out.push(...d.unknown);
	return out;
}

/** слова схемы (0.7.0): тип узла, связь, область, линза, пара */
export function schemaTokens(d: Deco): string[] {
	const out: string[] = [];
	if (d.ntype) out.push(`тип:${quoteIfNeeded(d.ntype)}`);
	if (d.rel !== undefined) out.push(d.rel ? `связь:${quoteIfNeeded(d.rel)}` : "связь");
	if (d.members?.length) out.push(`узлы:${d.members.map((m) => `^${m}`).join(",")}`);
	if (d.lens) out.push(`линза:${quoteIfNeeded(d.lens)}`);
	if (d.pair) out.push(`пара:^${d.pair}`);
	return out;
}

export function isEmptyDeco(d: Deco): boolean {
	return decoTokens(d).length === 0;
}

export function cloneDeco(d: Deco): Deco {
	const c: Deco = { ...d };
	if (d.axis) c.axis = { ...d.axis };
	if (d.area) c.area = { ...d.area };
	if (d.box) c.box = { ...d.box };
	if (d.members) c.members = [...d.members];
	if (d.unknown) c.unknown = [...d.unknown];
	return c;
}

export function lookOf(d: Deco): Look {
	const l: Look = {};
	for (const k of LOOK_KEYS) if (d[k] !== undefined) (l as Record<string, unknown>)[k] = d[k];
	return l;
}

// ── блок стилей в начале карты ──

export const STYLES_OPEN_RE = /^[ \t]{0,3}%%[ \t]*стили[ \t]*$/iu;
export const STYLES_CLOSE_RE = /^[ \t]*%%[ \t]*$/;

/** строки между `%%стили` и `%%` → стили */
export function parseStyleLines(lines: string[]): StyleDef[] {
	const out: StyleDef[] = [];
	for (const raw of lines) {
		const m = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(raw);
		if (!m) continue;
		const name = unquote(m[1].trim()).trim();
		if (!name) continue;
		const { deco } = parseMarks(m[2]);
		const look = lookOf(deco);
		const def: StyleDef = { name, look };
		const unknown = [...(deco.unknown ?? []), ...schemaTokens(deco)];
		if (deco.style) unknown.push(`стиль:${quoteIfNeeded(deco.style)}`);
		if (unknown.length) def.unknown = unknown;
		const i = out.findIndex((s) => sameName(s.name, name));
		if (i >= 0) out[i] = def;
		else out.push(def);
	}
	return out;
}

export function styleLines(styles: StyleDef[]): string[] {
	if (!styles.length) return [];
	return ["%%стили", ...styles.map((s) => `${s.name.replace(/:/g, " ")}: ${[...lookTokens(s.look), ...(s.unknown ?? [])].join(" ")}`.trimEnd()), "%%"];
}

/** все стили карты: встроенные, поверх — описанные в карте */
export function effectiveStyles(own: StyleDef[]): StyleDef[] {
	const out = BUILTIN_STYLES.map((s) => ({ ...s, look: { ...s.look } }));
	for (const s of own) {
		const i = out.findIndex((b) => sameName(b.name, s.name));
		if (i >= 0) out[i] = s;
		else out.push(s);
	}
	return out;
}

export function findStyle(styles: StyleDef[], name: string): StyleDef | undefined {
	return styles.find((s) => sameName(s.name, name));
}

export function isBuiltinStyle(name: string): boolean {
	return BUILTIN_STYLES.some((s) => sameName(s.name, name));
}

/** вид без отмен: «обычно», «пусто», «ветки», светлая заливка и рамка — это «ничего».
 *  Нужен, когда вид карточки становится стилем */
export function plainLook(l: Look): Look {
	const out: Look = { ...l };
	if (out.size === "normal") delete out.size;
	if (out.icon === "") delete out.icon;
	if (out.lineColor === "branch") delete out.lineColor;
	if (out.lineWidth === "normal") delete out.lineWidth;
	if (out.solid === false) delete out.solid;
	if (out.shape === "frame") delete out.shape;
	if (out.linePattern === "solid") delete out.linePattern;
	return out;
}

/** стиль, поверх — своё у мысли */
export function resolveLook(d: Deco, styles: StyleDef[]): Look {
	const base = d.style ? findStyle(styles, d.style)?.look ?? {} : {};
	return { ...base, ...lookOf(d) };
}

/** одинаково ли выглядят */
export function sameLook(a: Look, b: Look): boolean {
	return lookTokens(a).join(" ") === lookTokens(b).join(" ");
}

// ── **жирный**, _курсив_, ~~зачёркнутый~~, ==выделение== на весь текст мысли ──

export type Wrap = "strong" | "em" | "del" | "mark";

const WRAPS: { kind: Wrap; open: string[]; write: string }[] = [
	{ kind: "strong", open: ["**", "__"], write: "**" },
	{ kind: "del", open: ["~~"], write: "~~" },
	{ kind: "mark", open: ["=="], write: "==" },
	{ kind: "em", open: ["_", "*"], write: "_" },
];

/** снять обёртки, охватывающие весь текст: «**_мысль_**» → [strong, em] и «мысль» */
export function peelWraps(text: string): { wraps: { kind: Wrap; m: string }[]; core: string } {
	let core = text.trim();
	const wraps: { kind: Wrap; m: string }[] = [];
	const order: { kind: Wrap; m: string }[] = WRAPS.flatMap((w) => w.open.map((m) => ({ kind: w.kind, m })));
	for (;;) {
		const hit = order.find(({ m }) => {
			if (core.length <= m.length * 2 || !core.startsWith(m) || !core.endsWith(m)) return false;
			const inner = core.slice(m.length, -m.length);
			// «*а* и *б*» — не обёртка целиком; пробелы у краёв Markdown не примет
			return !inner.includes(m) && !/^\s|\s$/.test(inner);
		});
		if (!hit) break;
		wraps.push(hit);
		core = core.slice(hit.m.length, -hit.m.length);
	}
	return { wraps, core };
}

/** какие обёртки охватывают весь текст */
export function wrapsOf(text: string): Set<Wrap> {
	return new Set(peelWraps(text).wraps.map((w) => w.kind));
}

/** включить или выключить жирный (курсив, …) у всего текста мысли */
export function toggleWrap(text: string, kind: Wrap): string {
	const { wraps, core } = peelWraps(text);
	const i = wraps.findIndex((w) => w.kind === kind);
	if (i >= 0) wraps.splice(i, 1);
	else {
		const w = WRAPS.find((x) => x.kind === kind)!;
		// внутри уже есть такое оформление кусками — снять его, чтобы не вышло «**а **б****»
		let inner = core;
		if (kind === "strong") inner = inner.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1");
		else if (kind === "del") inner = inner.replace(/~~(.+?)~~/g, "$1");
		else if (kind === "mark") inner = inner.replace(/==(.+?)==/g, "$1");
		if (!inner.trim()) return text;
		const m = kind === "em" && wraps.some((x) => x.m === "_") ? "*" : w.write;
		return rebuild([...wraps, { kind, m }], inner);
	}
	return rebuild(wraps, core);
}

function rebuild(wraps: { kind: Wrap; m: string }[], core: string): string {
	let s = core;
	for (let k = wraps.length - 1; k >= 0; k--) s = wraps[k].m + s + wraps[k].m;
	return s;
}
