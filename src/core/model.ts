// Дерево карты. Узел — пункт списка Markdown: текст, отметка задачи, маркер, строки-продолжения.
// Всё, что знает карта, записывается обратно в список (см. parse.ts → serializeDoc).

import { Deco, Dir, StyleDef, cloneDeco } from "./deco";
import { NodeType, RelType, SchemaRoute, cloneRel } from "./schemaFormat";

/** что под строкой-меткой: карта (`%% карта %%`), схема (`%% схема %%`, 0.7.0) или доска (`%% доска %%`, 0.10) */
export type DocKind = "map" | "schema" | "board";

/** узлы стоят на своих местах (схема и доска): движок схемы, а не раскладка древа */
export function isPlaced(kind: DocKind | null | undefined): boolean {
	return kind === "schema" || kind === "board";
}

/** как назвать вид: «Карта», «Схема», «Доска» */
export function kindName(kind: DocKind | null | undefined): string {
	return kind === "schema" ? "Схема" : kind === "board" ? "Доска" : "Карта";
}

export interface ExtraLine {
	/** текст строки без отступа содержимого пункта; пустая строка — пустая */
	text: string;
	/** сколько пустых строк стояло перед ней */
	blankBefore: number;
}

let nextId = 1;

export class MapNode {
	id: number;
	/** текст пункта (первая строка) — сырой Markdown */
	text: string;
	/** символ в [ ] у задачи, null — не задача */
	task: string | null = null;
	/** маркер пункта: «-», «*», «+», «1.», «1)» */
	marker = "-";
	/** строки-продолжения до вложенных пунктов */
	extra: ExtraLine[] = [];
	/** строки-продолжения после вложенных пунктов */
	tail: ExtraLine[] = [];
	/** пустые строки перед пунктом (свободный список) */
	blankBefore = 0;
	children: MapNode[] = [];
	parent: MapNode | null = null;
	/** свёрнута ли ветка — только на экране, в файл не пишется */
	collapsed = false;
	/** карточку сдвинули рукой: смещение её центра от центра родителя, px */
	pos: { x: number; y: number } | null = null;
	/** сторона ветки первого уровня: 1 — справа от центра, -1 — слева, null — как разложится само */
	side: 1 | -1 | null = null;
	/** куда растёт ветка этой карточки (и всё под ней), если записано: вниз, вверх, столбиком, вправо, влево */
	dir: Dir | null = null;
	/** свободный блок: пункт первого уровня без линии к центру, стоит там, где оставили */
	free = false;
	/** оформление: стиль, цвет, форма, линия, пояснение, область (см. deco.ts) */
	deco: Deco = {};
	/** id узла для ссылок `[[Карта#^id]]` — блок-id Obsidian в конце строки; ставится, когда узел впервые привязывают */
	bid: string | null = null;
	/** строка пункта в разобранном тексте (от начала строк карты); -1 — узел создан в правке */
	srcLine = -1;

	constructor(text = "", id?: number) {
		this.text = text;
		this.id = id ?? nextId++;
	}

	get isRoot(): boolean {
		return this.parent === null;
	}

	get depth(): number {
		let d = 0;
		let n: MapNode | null = this.parent;
		while (n) {
			d++;
			n = n.parent;
		}
		return d;
	}

	get index(): number {
		return this.parent ? this.parent.children.indexOf(this) : 0;
	}

	/** мысль-наклейка: светлая плашка у родителя, без линии (у пояснения не бывает своих веток) */
	get isNote(): boolean {
		return !!this.deco.note && !!this.parent && this.children.length === 0;
	}

	/** узел первого уровня, к которому относится ветка; у корня — null */
	get branch(): MapNode | null {
		let n: MapNode = this;
		if (!n.parent) return null;
		while (n.parent && n.parent.parent) n = n.parent;
		return n;
	}

	isAncestorOf(other: MapNode): boolean {
		let n: MapNode | null = other.parent;
		while (n) {
			if (n === this) return true;
			n = n.parent;
		}
		return false;
	}

	/** число мыслей под карточкой — пояснения не считаются: «+N» у свёрнутой ветки про мысли */
	countDescendants(): number {
		let c = 0;
		for (const ch of this.children) if (!ch.isNote) c += 1 + ch.countDescendants();
		return c;
	}
}

export interface MapStyle {
	/** вложенность табами (как по умолчанию в Obsidian) или пробелами */
	useTab: boolean;
	/** шаг вложенности пробелами, если не табы */
	spaceUnit: number;
	/** отступ пунктов верхнего уровня (обычно пустой) */
	baseIndent: string;
}

export class MapDoc {
	root: MapNode;
	/** корень не записан в файле: у списка несколько пунктов верхнего уровня */
	virtual: boolean;
	/** название для придуманного корня: заголовок над картой или имя заметки */
	title: string;
	style: MapStyle;
	/** стили, описанные в начале карты (встроенные — в deco.ts) */
	styles: StyleDef[] = [];
	/** карта или схема (0.7.0). У схемы центр всегда придуманный: узлы — пункты первого уровня */
	kind: DocKind = "map";
	/** схема: типы связей, типы узлов, маршруты — блоки в начале (schemaFormat.ts) */
	relTypes: RelType[] = [];
	nodeTypes: NodeType[] = [];
	routes: SchemaRoute[] = [];
	/** конспект книги картой (0.12): главы — заголовки заметки, у них нет пометок, id и своих стилей */
	outline = false;

	constructor(root: MapNode, virtual: boolean, title: string, style: MapStyle) {
		this.root = root;
		this.virtual = virtual;
		this.title = title;
		this.style = style;
	}

	*walk(node: MapNode = this.root): Generator<MapNode> {
		yield node;
		for (const c of node.children) yield* this.walk(c);
	}

	find(id: number): MapNode | null {
		for (const n of this.walk()) if (n.id === id) return n;
		return null;
	}

	/** путь индексов от корня — переживает пересборку дерева */
	pathOf(node: MapNode): number[] {
		const p: number[] = [];
		let n: MapNode | null = node;
		while (n && n.parent) {
			p.unshift(n.index);
			n = n.parent;
		}
		return p;
	}

	byPath(path: number[]): MapNode | null {
		let n: MapNode = this.root;
		for (const i of path) {
			const c = n.children[i];
			if (!c) return null;
			n = c;
		}
		return n;
	}

	/** текст, который виден в центре карты */
	rootLabel(): string {
		return this.virtual ? this.title : this.root.text;
	}

	// ── правка ──

	private makeLike(siblings: MapNode[], parent: MapNode, ref: MapNode | null): MapNode {
		const n = new MapNode("");
		const model = ref ?? siblings[siblings.length - 1] ?? null;
		if (model) {
			n.marker = model.marker;
			n.task = model.task !== null ? " " : null;
		} else {
			n.marker = parent.isRoot || /^\d/.test(parent.marker) ? "-" : parent.marker;
		}
		return n;
	}

	addChild(parent: MapNode, index = parent.children.length): MapNode {
		const n = this.makeLike(parent.children, parent, null);
		n.parent = parent;
		parent.children.splice(index, 0, n);
		parent.collapsed = false;
		return n;
	}

	/** новый пункт сразу после узла (у корня — первый уровень) */
	addSiblingAfter(node: MapNode): MapNode {
		if (!node.parent) return this.addChild(node);
		const parent = node.parent;
		const n = this.makeLike(parent.children, parent, node);
		n.parent = parent;
		n.side = node.side;
		n.dir = node.dir;
		parent.children.splice(node.index + 1, 0, n);
		return n;
	}

	addSiblingBefore(node: MapNode): MapNode {
		if (!node.parent) return this.addChild(node, 0);
		const parent = node.parent;
		const n = this.makeLike(parent.children, parent, node);
		n.parent = parent;
		n.side = node.side;
		n.dir = node.dir;
		parent.children.splice(node.index, 0, n);
		return n;
	}

	/** есть ли что выравнивать: сдвинутые карточки или записанные стороны веток */
	needsTidy(): boolean {
		for (const n of this.walk()) if ((n.pos && !n.free) || n.side !== null) return true;
		return false;
	}

	/** «Выровнять»: все карточки на свои места, ветки первого уровня поровну справа и слева.
	 *  Направления (вниз, вверх, столбиком) и свободные блоки остаются, где были */
	tidy(): boolean {
		let any = false;
		for (const n of this.walk()) {
			if (n.free) continue;
			if (n.pos || n.side !== null) any = true;
			n.pos = null;
			n.side = null;
		}
		return any;
	}

	/** есть ли на карте сдвинутые рукой карточки */
	hasManualPositions(): boolean {
		for (const n of this.walk()) if (n.pos) return true;
		return false;
	}

	/** «Выровнять»: все карточки возвращаются на свои места в раскладке */
	clearPositions(): boolean {
		let any = false;
		for (const n of this.walk()) {
			if (n.pos) {
				// ветка первого уровня остаётся на своей стороне
				if (n.parent?.isRoot) n.side = n.pos.x < 0 ? -1 : 1;
				n.pos = null;
				any = true;
			}
		}
		return any;
	}

	remove(node: MapNode): boolean {
		if (!node.parent) return false;
		const parent = node.parent;
		const i = node.index;
		parent.children.splice(i, 1);
		node.parent = null;
		// первая строка после удалённой не должна наследовать его пустые строки как «разрыв» списка
		if (i === 0 && parent.children[0]) parent.children[0].blankBefore = 0;
		return true;
	}

	canMove(node: MapNode, newParent: MapNode): boolean {
		if (!node.parent) return false;
		if (node === newParent) return false;
		if (node.isAncestorOf(newParent)) return false;
		return true;
	}

	/** переносит ветку со всем, что на ней */
	move(node: MapNode, newParent: MapNode, index: number): boolean {
		if (!this.canMove(node, newParent)) return false;
		const oldParent = node.parent!;
		const oldIndex = node.index;
		oldParent.children.splice(oldIndex, 1);
		if (oldParent === newParent && index > oldIndex) index--;
		index = Math.max(0, Math.min(index, newParent.children.length));
		newParent.children.splice(index, 0, node);
		node.parent = newParent;
		newParent.collapsed = false;
		if (oldParent !== newParent) {
			node.pos = null;
			node.free = false;
			if (!newParent.isRoot) node.side = null;
		}
		// маркер под стать новым соседям
		const sib = newParent.children.find((c) => c !== node);
		if (sib && /^\d/.test(sib.marker) !== /^\d/.test(node.marker)) node.marker = sib.marker;
		node.blankBefore = 0;
		return true;
	}

	/** сделать вложенным в предыдущий пункт */
	indent(node: MapNode): boolean {
		if (!node.parent) return false;
		const i = node.index;
		if (i === 0) return false;
		const prev = node.parent.children[i - 1];
		return this.move(node, prev, prev.children.length);
	}

	/** поднять на уровень выше: встаёт сразу после бывшего родителя */
	outdent(node: MapNode): boolean {
		const parent = node.parent;
		if (!parent || !parent.parent) return false;
		return this.move(node, parent.parent, parent.index + 1);
	}

	/** ветка отдельной картой: узел становится центром, всё, что на нём, — с ним.
	 *  Своё место и сторону ветка теряет: в новой карте она в центре */
	extract(node: MapNode): MapDoc {
		const copy = this.clone();
		const path = this.pathOf(node);
		const sub = copy.byPath(path) ?? copy.root;
		sub.parent = null;
		sub.pos = null;
		sub.side = null;
		sub.dir = null;
		sub.free = false;
		sub.blankBefore = 0;
		sub.collapsed = false;
		// ветки первого уровня новой карты раскладываются поровну сами
		for (const c of sub.children) {
			c.side = null;
			c.blankBefore = 0;
		}
		for (const n of new MapDoc(sub, false, "", copy.style).walk()) n.collapsed = false;
		const out = new MapDoc(sub, false, "", { ...this.style, baseIndent: "" });
		// стили, которыми пользуется ветка, едут с ней
		const used = new Set<string>();
		for (const n of out.walk()) if (n.deco.style) used.add(n.deco.style.toLowerCase());
		out.styles = copy.styles.filter((s) => used.has(s.name.toLowerCase()));
		return out;
	}

	clone(): MapDoc {
		const copy = (n: MapNode, parent: MapNode | null): MapNode => {
			const c = new MapNode(n.text, n.id);
			c.task = n.task;
			c.marker = n.marker;
			c.extra = n.extra.map((e) => ({ ...e }));
			c.tail = n.tail.map((e) => ({ ...e }));
			c.blankBefore = n.blankBefore;
			c.collapsed = n.collapsed;
			c.pos = n.pos ? { ...n.pos } : null;
			c.side = n.side;
			c.dir = n.dir;
			c.free = n.free;
			c.deco = cloneDeco(n.deco);
			c.bid = n.bid;
			c.srcLine = n.srcLine;
			c.parent = parent;
			c.children = n.children.map((ch) => copy(ch, c));
			return c;
		};
		const out = new MapDoc(copy(this.root, null), this.virtual, this.title, { ...this.style });
		out.styles = this.styles.map((s) => ({ name: s.name, look: { ...s.look }, unknown: s.unknown ? [...s.unknown] : undefined }));
		out.kind = this.kind;
		out.relTypes = this.relTypes.map(cloneRel);
		out.nodeTypes = this.nodeTypes.map((t) => ({ name: t.name, fields: [...t.fields] }));
		out.routes = this.routes.map((r) => ({ name: r.name, ids: [...r.ids] }));
		out.outline = this.outline;
		return out;
	}
}

// ── многострочные пояснения: первая строка — текст пункта, остальные — строки-продолжения ──

/** строка продолжения, которая без защиты стала бы новым пунктом списка или концом карты */
const ITEM_LIKE = /^(\s*)([-*+]|\d{1,9}[.)])(\s|$)/;

/** текст для правки: у пояснения — все его строки через перенос */
export function editText(node: MapNode, multiline: boolean): string {
	if (!multiline || !node.extra.length) return node.text;
	const lines = [node.text];
	for (const e of node.extra) {
		for (let k = 0; k < e.blankBefore; k++) lines.push("");
		lines.push(e.text.replace(/^\\(?=[-*+\d])/, ""));
	}
	return lines.join("\n");
}

/** напечатанное в пояснении → текст пункта и строки-продолжения */
export function splitNote(raw: string): { text: string; extra: ExtraLine[] } {
	const lines = raw.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));
	while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
	const text = (lines.shift() ?? "").replace(/^\s+/, "");
	const extra: ExtraLine[] = [];
	let blank = 0;
	for (const l of lines) {
		if (l.trim() === "") {
			blank++;
			continue;
		}
		const t = l.replace(/^\s+/, "");
		extra.push({ text: ITEM_LIKE.test(t) ? `\\${t}` : t, blankBefore: blank });
		blank = 0;
	}
	return { text, extra };
}

export function sameExtra(a: ExtraLine[], b: ExtraLine[]): boolean {
	return a.length === b.length && a.every((e, i) => e.text === b[i].text && e.blankBefore === b[i].blankBefore);
}
