// «Влить» (0.6.2): отдельное древо становится частью другого — граница между ними (дверь) убирается.
// Ветки вложенного древа — теперь обычные ветки карточки-двери. Обратное тому, что делает «В древо»
// (`MapDoc.extract`). Здесь только карта: что делать с заметками и ссылками между ними — дело плагина.

import { Deco, StyleDef, cloneDeco, effectiveStyles, findStyle, sameLook, sameName } from "./deco";
import { linkDisplay, rewriteWikilinks } from "./inline";
import { MapDoc, MapNode } from "./model";

export interface GraftResult {
	/** id узлов (блок-id), что переехали в родительскую карту: ссылки на них теперь должны вести в её заметку */
	moved: Set<string>;
	/** id центра вложенного древа → id двери: узел остался один, а id у него теперь тот, что был у двери */
	renamed: Map<string, string>;
	/** id вложенного древа, которые пришлось снять: такие же уже есть в родительской карте */
	dropped: Set<string>;
	/** стили вложенного древа, переименованные при переезде: прежнее имя → новое */
	restyled: Map<string, string>;
}

/** заменить первую ссылку [[target…]] в тексте мысли; make получает подпись ссылки (или null). null — такой ссылки нет */
export function replaceWikilink(text: string, target: string, make: (alias: string | null) => string): string | null {
	let done = false;
	const res = rewriteWikilinks(text, (l) => {
		if (done || l.embed || l.target !== target) return null;
		done = true;
		return make(l.alias);
	});
	return done ? res.text : null;
}

function sameStyle(a: StyleDef, b: StyleDef): boolean {
	return sameLook(a.look, b.look) && (a.unknown ?? []).join(" ") === (b.unknown ?? []).join(" ");
}

function copyStyle(s: StyleDef, name = s.name): StyleDef {
	return { name, look: { ...s.look }, unknown: s.unknown ? [...s.unknown] : undefined };
}

/**
 * Влить древо nested в карту parent на месте двери door. target — как ссылка на древо написана в тексте двери.
 *
 * - Текст двери: подпись ссылки, если она была, иначе название центра вложенного древа; текст вокруг ссылки остаётся.
 * - Дети двери: ветки первого уровня вложенного древа по порядку (у придуманного центра — все верхние пункты),
 *   свободные блоки — обычными ветками в конце. У веток первого уровня снимаются сторона и место: на новом
 *   месте они раскладываются сами. Направление, оформление и всё глубже остаётся как было.
 * - Оформление центра вложенного древа переходит на дверь только там, где у двери своего нет.
 * - Свои стили вложенного древа переезжают в родительскую карту; занято другим описанием — «Имя 2».
 * - id узлов переезжают вместе с узлами; повторы (такой id уже есть в родительской карте) снимаются.
 *
 * Меняет parent и door; nested не трогает.
 */
export function graftAt(parent: MapDoc, door: MapNode, nested: MapDoc, target: string): GraftResult {
	const src = nested.clone();
	const result: GraftResult = { moved: new Set(), renamed: new Map(), dropped: new Set(), restyled: new Map() };

	// ── id ──
	const taken = new Set<string>();
	for (const n of parent.walk()) if (n.bid) taken.add(n.bid);
	const claim = (bid: string): boolean => {
		if (taken.has(bid)) {
			result.dropped.add(bid);
			return false;
		}
		taken.add(bid);
		result.moved.add(bid);
		return true;
	};
	const rootBid = src.virtual ? null : src.root.bid;
	if (rootBid) {
		if (!door.bid) {
			if (claim(rootBid)) door.bid = rootBid;
		} else if (door.bid !== rootBid) {
			// узел один, id у него остаётся дверной; ссылки на прежний id центра плагин перепишет на него
			result.renamed.set(rootBid, door.bid);
		}
	}

	// ── ветки ──
	const copy = (n: MapNode, up: MapNode, top: boolean): MapNode => {
		const c = new MapNode(n.text);
		c.task = n.task;
		c.marker = n.marker;
		c.extra = n.extra.map((e) => ({ ...e }));
		c.tail = n.tail.map((e) => ({ ...e }));
		c.blankBefore = top ? 0 : n.blankBefore;
		c.collapsed = false;
		// место и сторона ветки первого уровня были про центр другого древа; глубже — от своего родителя, не меняются
		c.pos = top || !n.pos ? null : { ...n.pos };
		c.side = null;
		c.dir = n.dir;
		c.free = false;
		c.deco = cloneDeco(n.deco);
		c.bid = n.bid && claim(n.bid) ? n.bid : null;
		c.srcLine = -1;
		c.parent = up;
		c.children = n.children.map((ch) => copy(ch, c, false));
		return c;
	};
	const tops = src.virtual ? src.root.children : [...src.root.children.filter((c) => !c.free), ...src.root.children.filter((c) => c.free)];
	const grafted = tops.map((t) => copy(t, door, true));

	// ── стили ──
	const parentStyles = effectiveStyles(parent.styles);
	const nestedStyles = effectiveStyles(src.styles);
	const rootStyle = door.deco.style === undefined ? src.root.deco.style : undefined;
	const used: string[] = [];
	const use = (name: string | undefined) => {
		if (name && !used.some((u) => sameName(u, name))) used.push(name);
	};
	const nodes: MapNode[] = [];
	const collect = (n: MapNode) => {
		nodes.push(n);
		use(n.deco.style);
		n.children.forEach(collect);
	};
	grafted.forEach(collect);
	use(rootStyle);
	const rename = new Map<string, string>();
	for (const name of used) {
		const ns = findStyle(nestedStyles, name);
		if (!ns) continue;
		const ps = findStyle(parentStyles, name);
		if (!ps) {
			const def = copyStyle(ns);
			parent.styles.push(def);
			parentStyles.push(def);
		} else if (!sameStyle(ps, ns)) {
			let k = 2;
			while (findStyle(parentStyles, `${ns.name} ${k}`) || findStyle(nestedStyles, `${ns.name} ${k}`)) k++;
			const def = copyStyle(ns, `${ns.name} ${k}`);
			parent.styles.push(def);
			parentStyles.push(def);
			rename.set(name, def.name);
			result.restyled.set(ns.name, def.name);
		}
	}
	const renamed = (name: string): string => {
		for (const [from, to] of rename) if (sameName(from, name)) return to;
		return name;
	};
	for (const n of nodes) if (n.deco.style) n.deco.style = renamed(n.deco.style);
	// стили, которыми ничто не пользуется, не теряются, если им не мешает ничей другой стиль
	for (const s of src.styles) {
		if (used.some((u) => sameName(u, s.name)) || findStyle(parentStyles, s.name)) continue;
		const def = copyStyle(s);
		parent.styles.push(def);
		parentStyles.push(def);
	}

	// ── дверь становится обычной карточкой ──
	const label = (src.virtual ? src.title : src.root.text).trim() || linkDisplay(target);
	const text = replaceWikilink(door.text, target, (alias) => alias ?? label);
	if (text !== null) door.text = text;
	const rd = src.root.deco;
	const dd: Deco = door.deco;
	for (const key of Object.keys(rd) as (keyof Deco)[]) {
		if (key === "unknown" || key === "note" || dd[key] !== undefined) continue;
		const value = key === "area" ? { ...rd.area } : key === "style" ? renamed(rd.style!) : rd[key];
		(dd as Record<string, unknown>)[key] = value;
	}
	if (rd.unknown) {
		const have = new Set(dd.unknown ?? []);
		const more = rd.unknown.filter((u) => !have.has(u));
		if (more.length) dd.unknown = [...(dd.unknown ?? []), ...more];
	}
	// карточка-наклейка с ветками — уже не наклейка
	if (grafted.length) delete dd.note;
	if (door.dir === null) door.dir = src.root.dir;
	if (door.task === null) door.task = src.root.task;
	door.extra = [...door.extra, ...src.root.extra.map((e) => ({ ...e }))];
	door.tail = [...door.tail, ...src.root.tail.map((e) => ({ ...e }))];
	door.children = [...door.children, ...grafted];
	door.collapsed = false;
	return result;
}
