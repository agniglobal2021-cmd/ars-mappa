// Одна мысль — много мест (1.4). Мысль может стоять в нескольких деревьях: подлинник — узел с id,
// двойники — мысли, весь текст которых ссылка на него `[[Ереси#^k3x9qa|Арианство]]`.
// Здесь — без хранилища: кто чья мысль, копии чужих веток для холста, ярлычок «откуда».
//
// Ветки другого места на холсте — копии с новыми номерами узлов: одна и та же ветка бывает видна
// под несколькими двойниками сразу, а карточки холста различаются по номеру узла.
// В документ копии не попадают и в заметку не пишутся — правят их там, где они живут.

import { echoLinkOf } from "./binding";
import { StyleDef, cloneDeco } from "./deco";
import { MapDoc, MapNode, isPlaced } from "./model";

export type PlaceRole = "original" | "twin";

/** чья это мысль: id подлинника. У двойника — id из его ссылки, у подлинника — свой id; null — мысль одна */
export function thoughtOf(node: MapNode): string | null {
	if (node.isNote) return null;
	const echo = node.isRoot ? null : echoLinkOf(node.text);
	return echo ? echo.id : node.bid;
}

/** двойник ли это (а не подлинник) */
export function isTwin(node: MapNode): boolean {
	return !node.isRoot && !node.isNote && !!echoLinkOf(node.text);
}

/** место мысли: подлинник или двойник в какой-то карте (R — как сессия зовёт карту) */
export interface PlaceOf<R> {
	ref: R;
	/** узел места: в открытой карте — живой, в другой — из её разбора */
	node: MapNode;
	doc: MapDoc;
	path: number[];
	/** название карты */
	tree: string;
	/** звенья от центра до узла: «Соборы», «IV Вселенский Собор», «Арианство» */
	chain: string[];
	role: PlaceRole;
	/** это и есть карточка, у которой спрашивают */
	here: boolean;
	/** в той же карте, что открыта */
	same: boolean;
}

/** ветки места, которые видны в других местах: мысли, без пояснений и свободных блоков; у схемы и доски — нет */
export function branchesOf(place: { node: MapNode; doc: MapDoc }): MapNode[] {
	if (isPlaced(place.doc.kind)) return [];
	return place.node.children.filter((c) => !c.isNote && !c.free);
}

/** откуда ветки — коротко, для ярлычка над ними: «Ереси», «Соборы › IV Вселенский Собор», в этой же карте — «› IV Вселенский Собор» */
export function tagOf(p: { tree: string; chain: string[]; same: boolean }): string {
	const parent = p.chain.length >= 2 ? p.chain[p.chain.length - 2] : "";
	if (p.same) return parent ? `› ${parent}` : p.tree;
	return parent && p.chain.length > 2 ? `${p.tree} › ${parent}` : p.tree;
}

/** где место — полностью, для листа «Где ещё»: «Соборы › IV Вселенский Собор › Арианство» */
export function whereOf(p: { tree: string; chain: string[] }): string {
	const chain = p.chain.length && p.chain[0] === p.tree ? p.chain.slice(1) : p.chain;
	return [p.tree, ...chain].join(" › ");
}

/** какие места показывают свои ветки у этого: у двойника — подлинник; с пометкой `отовсюду` — все остальные */
export function shownPlaces<P extends PlaceOf<unknown>>(node: MapNode, places: P[]): P[] {
	const others = places.filter((p) => !p.here && branchesOf(p).length);
	if (node.deco.everywhere) return others;
	if (isTwin(node)) return others.filter((p) => p.role === "original");
	return [];
}

/** копия ветки с новыми номерами узлов; back — копия → узел, с которого она снята */
export function cloneBranch(n: MapNode, back?: Map<MapNode, MapNode>): MapNode {
	const c = new MapNode(n.text);
	c.task = n.task;
	c.marker = n.marker;
	c.extra = n.extra.map((e) => ({ ...e }));
	c.tail = n.tail.map((e) => ({ ...e }));
	c.pos = n.pos ? { ...n.pos } : null;
	c.side = n.side;
	c.dir = n.dir;
	c.free = false;
	c.deco = cloneDeco(n.deco);
	c.bid = n.bid;
	c.collapsed = n.collapsed;
	back?.set(c, n);
	for (const ch of n.children) {
		const cc = cloneBranch(ch, back);
		cc.parent = c;
		c.children.push(cc);
	}
	return c;
}

/** ветки другого места под карточкой этого — для холста */
export interface AwayGroup {
	/** то же место — тот же ключ (карта и путь узла) */
	key: string;
	/** ярлычок над ветками: откуда они */
	tag: string;
	role: PlaceRole;
	/** копии веток; их узлы — не узлы открытой карты */
	nodes: MapNode[];
	/** свои стили той карты: ветки выглядят как там */
	styles: StyleDef[];
	/** путь узла копии в той карте; null — не из этой группы */
	pathOf(copy: MapNode): number[] | null;
	/** перейти туда: к узлу по пути в той карте, null — к самому месту */
	go(path: number[] | null): void;
}

/** группа чужих веток для холста: копии веток места и как от копии вернуться к подлинному узлу */
export function awayGroup<R>(p: PlaceOf<R>, styles: StyleDef[], go: (path: number[] | null) => void): AwayGroup {
	const back = new Map<MapNode, MapNode>();
	const nodes = branchesOf(p).map((b) => {
		const c = cloneBranch(b, back);
		// место ветки на том холсте здесь не значит ничего: встаёт по раскладке этого
		c.pos = null;
		c.side = null;
		return c;
	});
	return {
		key: `${p.path.join(".")}@${p.tree}`,
		tag: tagOf(p),
		role: p.role,
		nodes,
		styles,
		pathOf: (copy) => {
			const orig = back.get(copy);
			return orig ? p.doc.pathOf(orig) : null;
		},
		go,
	};
}

/** сколько мыслей в чужих ветках (для «+N» у свёрнутой карточки) */
export function awayCount(groups: AwayGroup[] | null | undefined): number {
	let n = 0;
	for (const g of groups ?? []) for (const r of g.nodes) n += 1 + r.countDescendants();
	return n;
}

/** места мыслей открытой карты: на каждую мысль, что стоит больше чем в одном месте, — все её места.
 *  outside(id) — места этой мысли в других картах (из указателя) */
export function placesIn<R>(
	doc: MapDoc,
	ref: R,
	tree: string,
	chainOf: (n: MapNode) => string[],
	outside: (id: string) => Omit<PlaceOf<R>, "here" | "same">[],
): Map<MapNode, PlaceOf<R>[]> {
	const here = new Map<string, MapNode[]>();
	for (const n of doc.walk()) {
		if (n.isRoot && doc.virtual) continue;
		const id = thoughtOf(n);
		if (!id) continue;
		const list = here.get(id) ?? [];
		list.push(n);
		here.set(id, list);
	}
	const out = new Map<MapNode, PlaceOf<R>[]>();
	for (const [id, nodes] of here) {
		const away = outside(id);
		if (nodes.length + away.length < 2) continue;
		for (const n of nodes) {
			const list: PlaceOf<R>[] = [];
			for (const m of nodes) {
				list.push({ ref, node: m, doc, path: doc.pathOf(m), tree, chain: chainOf(m), role: isTwin(m) ? "twin" : "original", here: m === n, same: true });
			}
			for (const a of away) list.push({ ...a, here: false, same: false });
			// подлинник — первым, потом двойники по картам
			list.sort((a, b) => (a.role === b.role ? 0 : a.role === "original" ? -1 : 1));
			out.set(n, list);
		}
	}
	return out;
}

/** место мысли для правки: как сессия передаёт его карте (1.4) */
export interface Place extends PlaceOf<unknown> {
	/** стили той карты */
	styles: StyleDef[];
	/** перейти в другую карту: к узлу по пути, null — к самому месту. В этой же карте правка выбирает сама */
	go?(path: number[] | null): void;
}

/** строка листа «Где ещё»: нить или заметка со ссылкой на мысль */
export interface AroundRow {
	label: string;
	/** что это: «нить сюда», «нить туда», «заметка» */
	kind: "in" | "out" | "both" | "note";
	go(): void;
}

/** мысль с тем же текстом в другом месте — «Такая мысль уже есть» */
export interface SameThought {
	/** как она называется */
	label: string;
	/** где она: «Ереси › Арианство» */
	where: string;
	/** она в этой же карте: id ей ставит правка (bid в link) */
	local?: MapNode;
	/** сделать её двойником здесь: текст ссылки, id (ставится, если не было) и подпись */
	link(bid?: string): Promise<{ linktext: string; id: string; label: string } | null>;
}

/** текст мысли для сравнения: без разметки, регистра, «ё» и лишних пробелов */
export function thoughtKey(text: string): string {
	return text
		.toLowerCase()
		.replace(/ё/g, "е")
		.replace(/[*_~=`>#]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** стоит ли искать такую же мысль: не пустая, не короче пяти букв, не ссылка и не вставка */
export function worthMatching(text: string): boolean {
	const t = text.trim();
	if (/^!?\[\[/.test(t) || /^\[.*\]\(.*\)$/.test(t)) return false;
	return (thoughtKey(t).match(/[\p{L}\p{N}]/gu) ?? []).length >= 5;
}

/** отпечаток мест мыслей карты: где они и что в показанных ветках — перестраивать карточки, только когда он сменился */
export function placesSignature(map: Map<MapNode, PlaceOf<unknown>[]> | null): string {
	if (!map) return "";
	const parts: string[] = [];
	const walk = (n: MapNode, out: string[]) => {
		out.push(`${n.text}|${n.collapsed ? 1 : 0}|${n.children.length}`);
		for (const c of n.children) walk(c, out);
	};
	for (const [n, list] of map) {
		parts.push(`${n.id}>${list.map((p) => `${p.tree}:${p.path.join(".")}:${p.role}${p.here ? "*" : ""}`).join(",")}`);
		for (const p of shownPlaces(n, list)) {
			const out: string[] = [];
			for (const b of branchesOf(p)) walk(b, out);
			parts.push(out.join("\n"));
		}
	}
	return parts.join("\u0001");
}
