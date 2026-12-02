// Раскладка карты: центр посередине, ветки первого уровня справа и слева, дальше каждая ветка
// уходит в свою сторону. Сдвинутая рукой карточка стоит там, куда её поставили (смещение от центра
// родителя), её ветка едет вместе с ней, а соседи смыкаются без неё.

export interface LNode {
	id: number;
	depth: number;
	w: number;
	h: number;
	children: LNode[];
	/** сдвиг центра карточки от центра родителя, если её поставили рукой */
	pos: { x: number; y: number } | null;
	/** сторона ветки первого уровня, если записана */
	flag: 1 | -1 | null;
	/** пока карточку тянут: насколько она (с веткой) сдвинута от своего места */
	drag?: { x: number; y: number } | null;
	// ── считается раскладкой ──
	cx: number;
	cy: number;
	x: number;
	y: number;
	/** 1 — справа от родителя, -1 — слева, 0 — центр */
	side: 1 | -1 | 0;
}

export interface LayoutOptions {
	/** размер «единицы» — обычно размер шрифта заметки в px */
	unit: number;
	padding: number;
}

export interface LayoutResult {
	width: number;
	height: number;
	/** где центр карты на холсте (для привязки вида) */
	originX: number;
	originY: number;
}

/** расстояние по горизонтали от края карточки до её детей */
export function gapX(parentDepth: number, u: number): number {
	if (parentDepth === 0) return 3.4 * u;
	if (parentDepth === 1) return 2.6 * u;
	return 2.1 * u;
}

/** расстояние по вертикали между соседними ветками */
export function gapY(childDepth: number, u: number): number {
	return childDepth <= 1 ? 1.1 * u : 0.55 * u;
}

/** стороны веток первого уровня: записанные — как записаны, остальные — первая половина справа, вторая слева */
export function rootSides(children: { pos: { x: number } | null; flag: 1 | -1 | null }[]): (1 | -1)[] {
	const free = children.filter((c) => !c.pos && c.flag === null);
	const right = Math.ceil(free.length / 2);
	let k = 0;
	return children.map((c) => {
		if (c.pos) return c.pos.x < 0 ? -1 : 1;
		if (c.flag !== null) return c.flag;
		return k++ < right ? 1 : -1;
	});
}

export function layoutMap(root: LNode, opts: LayoutOptions): LayoutResult {
	const u = opts.unit;
	const block = new Map<LNode, number>();
	const blockH = (n: LNode): number => {
		const cached = block.get(n);
		if (cached !== undefined) return cached;
		const auto = n.children.filter((c) => !c.pos);
		let h = n.h;
		if (auto.length) {
			const sum = auto.reduce((s, c) => s + blockH(c), 0) + gapY(n.depth + 1, u) * (auto.length - 1);
			h = Math.max(h, sum);
		}
		block.set(n, h);
		return h;
	};

	const stack = (parent: LNode, kids: LNode[], side: 1 | -1) => {
		if (!kids.length) return;
		const gap = gapY(parent.depth + 1, u);
		const total = kids.reduce((s, c) => s + blockH(c), 0) + gap * (kids.length - 1);
		let y = parent.cy - total / 2;
		for (const c of kids) {
			const bh = blockH(c);
			c.side = side;
			c.cx = parent.cx + side * (parent.w / 2 + gapX(parent.depth, u) + c.w / 2);
			c.cy = y + bh / 2;
			placeChildren(c);
			y += bh + gap;
		}
	};

	const placeManual = (parent: LNode, c: LNode) => {
		c.cx = parent.cx + c.pos!.x;
		c.cy = parent.cy + c.pos!.y;
		c.side = c.pos!.x < 0 ? -1 : 1;
		placeChildren(c);
	};

	const placeChildren = (n: LNode) => {
		const side: 1 | -1 = n.side === -1 ? -1 : 1;
		stack(
			n,
			n.children.filter((c) => !c.pos),
			side,
		);
		for (const c of n.children) if (c.pos) placeManual(n, c);
	};

	root.cx = 0;
	root.cy = 0;
	root.side = 0;
	const sides = rootSides(root.children);
	const right = root.children.filter((c, i) => !c.pos && sides[i] === 1);
	const left = root.children.filter((c, i) => !c.pos && sides[i] === -1);
	stack(root, right, 1);
	stack(root, left, -1);
	for (const c of root.children) if (c.pos) placeManual(root, c);

	// карточку тянут — она едет с веткой, соседи пока на местах
	const shift = (n: LNode, dx: number, dy: number) => {
		n.cx += dx;
		n.cy += dy;
		n.children.forEach((c) => shift(c, dx, dy));
	};
	const applyDrag = (n: LNode) => {
		if (n.drag) shift(n, n.drag.x, n.drag.y);
		n.children.forEach(applyDrag);
	};
	applyDrag(root);

	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	const all: LNode[] = [];
	const walk = (n: LNode) => {
		all.push(n);
		minX = Math.min(minX, n.cx - n.w / 2);
		minY = Math.min(minY, n.cy - n.h / 2);
		maxX = Math.max(maxX, n.cx + n.w / 2);
		maxY = Math.max(maxY, n.cy + n.h / 2);
		n.children.forEach(walk);
	};
	walk(root);
	const dx = opts.padding - minX;
	const dy = opts.padding - minY;
	for (const n of all) {
		n.cx += dx;
		n.cy += dy;
		n.x = Math.round((n.cx - n.w / 2) * 2) / 2;
		n.y = Math.round((n.cy - n.h / 2) * 2) / 2;
	}
	return {
		width: Math.ceil(maxX - minX + opts.padding * 2),
		height: Math.ceil(maxY - minY + opts.padding * 2),
		originX: dx,
		originY: dy,
	};
}
