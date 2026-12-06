// Схема (0.7.0) — второй вид Mappa: узлы стоят на своих местах, главное — связи, группы пересекаются.
// В заметке это тот же список под строкой `%% схема %%`:
//   - Кетер %%@0,0 тип:Сефира пара:^…%% ^ket       ← узел: место от начала схемы, тип, пара для зеркала
//   	- Номер:: 1                                   ← поле (как у Dataview)
//   	- [[#^tif|✦ 13 · ג]] %%@связь:путь%% ^p13      ← связь: ссылка на узел, тип, своя подпись
//   		- Буква:: Гимель                           ← поле связи
//   	- ![[Кетер — заметки]]                        ← прикреплённое (окно, картинка, двойник, дверь)
//   - Руах %%@область:ярь узлы:^ches,^tif линза:Души%% ^ruach   ← область: какие узлы в ней
// Без плагина остаётся список: узлы, их поля, связи-ссылки и прикреплённое.
// Здесь — как этот список читается схемой и как правится. Модуль не знает про Obsidian.

import { THREAD_MARK, blockLinksOf, withoutThreads } from "./binding";
import { Tone, sameName } from "./deco";
import { plainText } from "./inline";
import { MapDoc, MapNode } from "./model";
import { NodeType, RelType, SchemaRoute } from "./schemaFormat";

/** поле узла или связи: `Имя Бога:: Эхейе` */
export const FIELD_RE = /^\s*([^:[\]\n%^]{1,48}?)\s*::(?:\s+(.*)|\s*)$/;

export interface SField {
	node: MapNode;
	name: string;
	value: string;
}

interface SBase {
	node: MapNode;
	/** id карточки (MapNode.id) */
	id: number;
	/** блок-id: на него ведут связи и ссылки */
	bid: string | null;
	/** подпись без разметки */
	label: string;
	fields: SField[];
	/** исходящие связи (пункты-связи под этим) */
	links: SLink[];
	/** прикреплённое: заметки, картинки, двойники, двери, просто мысли */
	attachments: MapNode[];
}

export interface SNode extends SBase {
	kind: "node";
	x: number;
	y: number;
	/** место записано в заметке (иначе схема поставила узел сама) */
	placed: boolean;
	type: string | null;
	pair: string | null;
	tone: Tone | null;
}

export interface SArea extends SBase {
	kind: "area";
	tone: Tone | null;
	lens: string | null;
	/** id узлов области — как записаны (могут быть и уже удалённые) */
	members: string[];
}

export type SItem = SNode | SArea;

export interface SLink {
	node: MapNode;
	id: number;
	bid: string | null;
	/** откуда: узел или область, под которой пункт-связь */
	owner: SItem;
	/** заметка в ссылке ("" — эта же) и id узла */
	target: string;
	toBid: string;
	/** куда — в этой же схеме; null — в другой карте (нить) или узла нет */
	to: SItem | null;
	/** тип ("" — без типа) */
	type: string;
	/** подпись связи (после ✦) */
	label: string;
	fields: SField[];
	attachments: MapNode[];
}

export interface SchemaModel {
	nodes: SNode[];
	areas: SArea[];
	links: SLink[];
	byBid: Map<string, SItem>;
	byId: Map<number, SItem | SLink>;
}

export function fieldOf(n: MapNode): { name: string; value: string } | null {
	if (n.deco.rel !== undefined || n.children.length) return null;
	const m = FIELD_RE.exec(n.text);
	if (!m) return null;
	return { name: m[1].trim(), value: (m[2] ?? "").trim() };
}

/** пункт — связь: пометка `связь` или весь текст — ссылка на узел с подписью ✦ */
export function linkOf(n: MapNode): { target: string; id: string; label: string } | null {
	const t = n.text.trim();
	const links = blockLinksOf(t);
	if (!links.length) return null;
	const l = links[0];
	const alias = (l.alias ?? "").trim();
	const starred = alias.startsWith(THREAD_MARK);
	const sole = links.length === 1 && l.from === 0 && l.to === t.length && !t.startsWith("!");
	if (n.deco.rel === undefined && !(sole && starred)) return null;
	const label = starred ? alias.slice(THREAD_MARK.length).trim() : alias;
	return { target: l.target, id: l.id, label };
}

/** схема из документа: узлы, области, связи */
export function readSchema(doc: MapDoc): SchemaModel {
	const nodes: SNode[] = [];
	const areas: SArea[] = [];
	const links: SLink[] = [];
	const byBid = new Map<string, SItem>();
	const byId = new Map<number, SItem | SLink>();
	const pending: { link: SLink }[] = [];
	const kids = (owner: SItem | null, n: MapNode): { fields: SField[]; links: SLink[]; attachments: MapNode[] } => {
		const fields: SField[] = [];
		const out: SLink[] = [];
		const attachments: MapNode[] = [];
		for (const c of n.children) {
			const f = fieldOf(c);
			if (f) {
				fields.push({ node: c, ...f });
				continue;
			}
			const l = owner ? linkOf(c) : null;
			if (l && owner) {
				const sub = kids(null, c);
				const link: SLink = {
					node: c,
					id: c.id,
					bid: c.bid,
					owner,
					target: l.target,
					toBid: l.id,
					to: null,
					type: c.deco.rel ?? "",
					label: l.label,
					fields: sub.fields,
					attachments: sub.attachments,
				};
				out.push(link);
				links.push(link);
				byId.set(c.id, link);
				pending.push({ link });
				continue;
			}
			attachments.push(c);
		}
		return { fields, links: out, attachments };
	};
	for (const n of doc.root.children) {
		const label = plainText(withoutThreads(n.text));
		if (n.deco.area && !n.isNote) {
			const a: SArea = {
				kind: "area",
				node: n,
				id: n.id,
				bid: n.bid,
				label,
				fields: [],
				links: [],
				attachments: [],
				tone: n.deco.area.color ?? null,
				lens: n.deco.lens ?? null,
				members: [...(n.deco.members ?? [])],
			};
			Object.assign(a, kids(a, n));
			areas.push(a);
			byId.set(n.id, a);
			if (n.bid && !byBid.has(n.bid)) byBid.set(n.bid, a);
			continue;
		}
		const s: SNode = {
			kind: "node",
			node: n,
			id: n.id,
			bid: n.bid,
			label,
			fields: [],
			links: [],
			attachments: [],
			x: n.pos?.x ?? 0,
			y: n.pos?.y ?? 0,
			placed: !!n.pos,
			type: n.deco.ntype ?? null,
			pair: n.deco.pair ?? null,
			tone: n.deco.color ?? null,
		};
		Object.assign(s, kids(s, n));
		nodes.push(s);
		byId.set(n.id, s);
		if (n.bid && !byBid.has(n.bid)) byBid.set(n.bid, s);
	}
	for (const { link } of pending) link.to = byBid.get(link.toBid) ?? null;
	placeLoose(nodes);
	return { nodes, areas, links, byBid, byId };
}

/** шаг сетки схемы, в точках */
export const GRID = 10;

/** узлы без места (дописаны текстом) — рядком под схемой */
function placeLoose(nodes: SNode[]) {
	const loose = nodes.filter((n) => !n.placed);
	if (!loose.length) return;
	const placed = nodes.filter((n) => n.placed);
	const bottom = placed.length ? Math.max(...placed.map((n) => n.y)) + 140 : 0;
	const left = placed.length ? Math.min(...placed.map((n) => n.x)) : 0;
	loose.forEach((n, i) => {
		n.x = left + (i % 6) * 150;
		n.y = bottom + Math.floor(i / 6) * 110;
	});
}

/** узлы области (те, что есть на схеме) */
export function membersOf(m: SchemaModel, a: SArea): SNode[] {
	const out: SNode[] = [];
	for (const id of a.members) {
		const it = m.byBid.get(id);
		if (it?.kind === "node" && !out.includes(it)) out.push(it);
	}
	return out;
}

/** области, в которые входит узел */
export function areasOf(m: SchemaModel, n: SNode): SArea[] {
	if (!n.bid) return [];
	return m.areas.filter((a) => a.members.includes(n.bid!));
}

/** все связи, что касаются узла или области: свои и ведущие к нему */
export function linksAt(m: SchemaModel, it: SItem): SLink[] {
	return m.links.filter((l) => l.owner === it || l.to === it);
}

/** линзы схемы — по порядку появления */
export function lensesOf(m: SchemaModel): string[] {
	const out: string[] = [];
	for (const a of m.areas) if (a.lens && !out.some((x) => sameName(x, a.lens!))) out.push(a.lens);
	return out;
}

/** поля, которые показать у узла: поля его типа (пустые тоже) и все свои */
export function fieldsFor(types: NodeType[], type: string | null, have: SField[]): { name: string; value: string; node: MapNode | null }[] {
	const out: { name: string; value: string; node: MapNode | null }[] = [];
	const t = type ? types.find((x) => sameName(x.name, type)) : undefined;
	for (const name of t?.fields ?? []) {
		const f = have.find((x) => sameName(x.name, name));
		out.push({ name, value: f?.value ?? "", node: f?.node ?? null });
	}
	for (const f of have) if (!out.some((x) => sameName(x.name, f.name))) out.push({ name: f.name, value: f.value, node: f.node });
	return out;
}

/** значение поля узла */
export function fieldValue(it: { fields: SField[] }, name: string): string {
	return it.fields.find((f) => sameName(f.name, name))?.value ?? "";
}

/** подпись узла издали: значение выбранного поля (номер, буква — до трёх знаков), а без него — первая буква */
export function abbrOf(n: SNode, far: string | null = null): string {
	const num = far ? fieldValue(n, far) : "";
	if (num) return num.slice(0, 3);
	const t = n.label.replace(/^[^\p{L}\p{N}]+/u, "");
	return t ? [...t][0].toUpperCase() : "·";
}

// ── правка (меняет документ; запись — как обычно, serializeDoc) ──

/** текст связи: ссылка на узел с подписью ✦ */
export function linkText(target: string, bid: string, label = ""): string {
	const l = label.replace(/[|[\]\n]/g, " ").replace(/\s+/g, " ").trim();
	return `[[${target}#^${bid}|${THREAD_MARK}${l ? ` ${l}` : ""}]]`;
}

/** где кончаются поля среди детей (новые поля — туда) */
function afterFields(owner: MapNode): number {
	let i = 0;
	owner.children.forEach((c, k) => {
		if (fieldOf(c)) i = k + 1;
	});
	return i;
}

/** где кончаются поля и связи (новые связи — туда, прикреплённое — после) */
function afterLinks(owner: MapNode): number {
	let i = afterFields(owner);
	owner.children.forEach((c, k) => {
		if (k >= i && (fieldOf(c) || linkOf(c))) i = k + 1;
	});
	return i;
}

function child(owner: MapNode, text: string, at: number): MapNode {
	const n = new MapNode(text);
	n.marker = "-";
	n.parent = owner;
	owner.children.splice(Math.max(0, Math.min(at, owner.children.length)), 0, n);
	owner.collapsed = false;
	return n;
}

/** поставить поле (пустое значение — убрать). true — что-то поменялось */
export function setField(owner: MapNode, name: string, value: string): boolean {
	const v = value.replace(/\s*\n\s*/g, " ").trim();
	const nm = name.replace(/[:[\]\n%^]/g, " ").replace(/\s+/g, " ").trim();
	if (!nm) return false;
	const i = owner.children.findIndex((c) => {
		const f = fieldOf(c);
		return !!f && sameName(f.name, nm);
	});
	if (i >= 0) {
		const old = fieldOf(owner.children[i])!;
		if (!v) {
			owner.children.splice(i, 1);
			return true;
		}
		if (old.value === v) return false;
		owner.children[i].text = `${old.name}:: ${v}`;
		return true;
	}
	if (!v) return false;
	child(owner, `${nm}:: ${v}`, afterFields(owner));
	return true;
}

/** новая связь под узлом или областью */
export function addLink(owner: MapNode, target: string, toBid: string, type: string, label = ""): MapNode {
	const n = child(owner, linkText(target, toBid, label), afterLinks(owner));
	n.deco.rel = type;
	return n;
}

/** подпись связи (её текст) */
export function setLinkLabel(link: SLink, label: string) {
	link.node.text = linkText(link.target, link.toBid, label);
}

/** прикрепить к узлу, области или связи: новой веткой после полей и связей */
export function attachTo(owner: MapNode, text: string): MapNode {
	return child(owner, text, owner.children.length);
}

/** есть ли уже такая связь (тот же конец, тот же тип) */
export function hasLink(m: SchemaModel, owner: SItem, toBid: string, type: string): boolean {
	return owner.links.some((l) => l.toBid === toBid && sameName(l.type, type));
}

/** новый узел схемы — пунктом первого уровня (перед областями) */
export function addNode(doc: MapDoc, label: string, x: number, y: number, type?: string | null): MapNode {
	const n = new MapNode(label);
	n.marker = "-";
	n.parent = doc.root;
	n.pos = { x: Math.round(x), y: Math.round(y) };
	if (type) n.deco.ntype = type;
	const firstArea = doc.root.children.findIndex((c) => !!c.deco.area);
	if (firstArea >= 0) doc.root.children.splice(firstArea, 0, n);
	else doc.root.children.push(n);
	return n;
}

/** новая область — пунктом первого уровня в конце */
export function addArea(doc: MapDoc, label: string, members: string[], tone: Tone | null, lens?: string | null): MapNode {
	const n = new MapNode(label);
	n.marker = "-";
	n.parent = doc.root;
	n.deco.area = tone ? { color: tone } : {};
	n.deco.members = [...new Set(members)];
	if (lens) n.deco.lens = lens;
	doc.root.children.push(n);
	return n;
}

/** убрать узел или область: и связи к нему, и из областей, маршрутов и пар */
export function removeItem(doc: MapDoc, node: MapNode): boolean {
	const i = doc.root.children.indexOf(node);
	if (i < 0) return false;
	doc.root.children.splice(i, 1);
	node.parent = null;
	const bid = node.bid;
	if (!bid) return true;
	for (const n of doc.root.children) {
		n.children = n.children.filter((c) => !(linkOf(c)?.id === bid));
		if (n.deco.members?.includes(bid)) n.deco.members = n.deco.members.filter((m) => m !== bid);
		if (n.deco.pair === bid) delete n.deco.pair;
	}
	for (const r of doc.routes) r.ids = r.ids.filter((id) => id !== bid);
	return true;
}

/** самый частый тип узлов (для нового узла — его же) */
export function commonType(m: SchemaModel): string | null {
	const count = new Map<string, number>();
	for (const n of m.nodes) if (n.type) count.set(n.type, (count.get(n.type) ?? 0) + 1);
	let best: string | null = null;
	let k = 0;
	for (const [t, c] of count) if (c > k) [best, k] = [t, c];
	return best;
}

/** типы связей, что есть на схеме (и описаны в блоке, и встречаются у связей) */
export function relNames(doc: MapDoc, m: SchemaModel): string[] {
	const out: string[] = doc.relTypes.map((t) => t.name);
	for (const l of m.links) if (l.type && !out.some((x) => sameName(x, l.type))) out.push(l.type);
	return out;
}

/** тип связи по имени; нет описания — обычная линия */
export function relOf(types: RelType[], name: string): RelType {
	return types.find((t) => sameName(t.name, name)) ?? { name, arrow: "none" };
}

/** маршрут — узлами схемы, по порядку (пропущенные id выпадают) */
export function routeNodes(m: SchemaModel, r: SchemaRoute): SNode[] {
	const out: SNode[] = [];
	for (const id of r.ids) {
		const it = m.byBid.get(id);
		if (it?.kind === "node") out.push(it);
	}
	return out;
}
