// Раскладка карты вправо: корень слева, ветки уходят вправо, каждая ветка — по вертикали.
// Узел встаёт посередине между своими крайними детьми, как в макете «Карта мыслей внутри заметки».

export interface LNode {
	id: number;
	depth: number;
	w: number;
	h: number;
	children: LNode[];
	x: number;
	y: number;
	/** высота полосы, которую занимает ветка */
	blockH: number;
	childrenH: number;
}

export interface LayoutOptions {
	/** размер «единицы» — обычно размер шрифта заметки в px */
	unit: number;
	padding: number;
}

/** расстояние по горизонтали от правого края узла до его детей */
export function gapX(parentDepth: number, u: number): number {
	return parentDepth <= 1 ? 5.2 * u : 3.4 * u;
}

/** расстояние по вертикали между соседними ветками */
export function gapY(childDepth: number, u: number): number {
	return childDepth <= 2 ? 1.0 * u : 0.6 * u;
}

/** где к узлу подходит линия: у корня — середина, у остальных — подчёркивание */
export function anchorOffset(n: { depth: number; h: number }): number {
	return n.depth === 0 ? n.h / 2 : n.h;
}

function measure(n: LNode, u: number) {
	if (!n.children.length) {
		n.childrenH = 0;
		n.blockH = n.h;
		return;
	}
	for (const c of n.children) measure(c, u);
	const gap = gapY(n.depth + 1, u);
	n.childrenH = n.children.reduce((s, c) => s + c.blockH, 0) + gap * (n.children.length - 1);
	n.blockH = Math.max(n.h, n.childrenH);
}

function place(n: LNode, x: number, top: number, u: number) {
	n.x = x;
	if (!n.children.length) {
		n.y = top + (n.blockH - n.h) / 2;
		return;
	}
	const gap = gapY(n.depth + 1, u);
	let cy = top + (n.blockH - n.childrenH) / 2;
	const cx = x + n.w + gapX(n.depth, u);
	for (const c of n.children) {
		place(c, cx, cy, u);
		cy += c.blockH + gap;
	}
	const first = n.children[0];
	const last = n.children[n.children.length - 1];
	const mid = (first.y + anchorOffset(first) + last.y + anchorOffset(last)) / 2;
	const y = mid - anchorOffset(n);
	n.y = Math.min(Math.max(y, top), top + n.blockH - n.h);
}

export interface LayoutResult {
	width: number;
	height: number;
}

/** раскладывает дерево на месте: заполняет x и y, возвращает размер холста */
export function layoutTree(root: LNode, opts: LayoutOptions): LayoutResult {
	const u = opts.unit;
	measure(root, u);
	place(root, 0, 0, u);
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	const all: LNode[] = [];
	const walk = (n: LNode) => {
		all.push(n);
		minX = Math.min(minX, n.x);
		minY = Math.min(minY, n.y);
		maxX = Math.max(maxX, n.x + n.w);
		maxY = Math.max(maxY, n.y + n.h);
		n.children.forEach(walk);
	};
	walk(root);
	const dx = opts.padding - minX;
	const dy = opts.padding - minY;
	for (const n of all) {
		n.x = Math.round((n.x + dx) * 2) / 2;
		n.y = Math.round((n.y + dy) * 2) / 2;
	}
	return {
		width: Math.ceil(maxX - minX + opts.padding * 2),
		height: Math.ceil(maxY - minY + opts.padding * 2),
	};
}
