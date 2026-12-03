// Раскладка карты: центр посередине, ветки первого уровня справа и слева, дальше каждая ветка
// уходит в свою сторону. Сдвинутая рукой карточка стоит там, куда её поставили (смещение от центра
// родителя), её ветка едет вместе с ней, а соседи смыкаются без неё.
// Пояснения (наклейки) висят под своей карточкой, а ветки этой карточки начинаются правее них.
// Область — цветной фон под веткой целиком: соседи раздвигаются, чтобы она их не накрыла.

export interface LNode {
	id: number;
	depth: number;
	w: number;
	h: number;
	children: LNode[];
	/** пояснения под карточкой (без линий) */
	notes?: LNode[];
	/** под веткой цветная область; label — с подписью сверху */
	area?: { label: boolean } | null;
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
	/** где область под веткой */
	areaBox?: { x: number; y: number; w: number; h: number } | null;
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

/** зазор между карточкой и пояснением под ней */
// просвет под карточкой — в нём видна пунктирная нить к пояснению
export const noteGap = (u: number) => 0.75 * u;
/** поля области вокруг ветки и высота её подписи */
export const areaPad = (u: number) => 0.6 * u;
export const areaLabel = (u: number) => 1.15 * u;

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
	const ng = noteGap(u);
	const notesH = (n: LNode) => (n.notes ?? []).reduce((s, c) => s + ng + c.h, 0);
	const notesW = (n: LNode) => (n.notes ?? []).reduce((m, c) => Math.max(m, c.w), 0);
	/** от середины карточки до внешнего края карточки с пояснениями: туда идут ветки */
	const outerHalf = (n: LNode, side: 1 | -1 | 0) => {
		const nw = notesW(n);
		if (!nw) return n.w / 2;
		return side === 0 ? Math.max(n.w / 2, nw / 2) : Math.max(n.w / 2, nw - n.w / 2);
	};

	const ext = new Map<LNode, { above: number; below: number }>();
	/** сколько места ветке нужно выше и ниже середины своей карточки */
	const extent = (n: LNode): { above: number; below: number } => {
		const cached = ext.get(n);
		if (cached) return cached;
		const auto = n.children.filter((c) => !c.pos);
		let s = 0;
		if (auto.length) s = auto.reduce((sum, c) => sum + blockH(c), 0) + gapY(n.depth + 1, u) * (auto.length - 1);
		let above = Math.max(n.h / 2, s / 2);
		let below = Math.max(n.h / 2 + notesH(n), s / 2);
		if (n.area) {
			above += areaPad(u) + (n.area.label ? areaLabel(u) : 0);
			below += areaPad(u);
		}
		const e = { above, below };
		ext.set(n, e);
		return e;
	};
	const blockH = (n: LNode): number => {
		const e = extent(n);
		return e.above + e.below;
	};

	const stack = (parent: LNode, kids: LNode[], side: 1 | -1) => {
		if (!kids.length) return;
		const gap = gapY(parent.depth + 1, u);
		const total = kids.reduce((s, c) => s + blockH(c), 0) + gap * (kids.length - 1);
		let y = parent.cy - total / 2;
		const out = outerHalf(parent, parent.side === 0 ? 0 : side);
		for (const c of kids) {
			c.side = side;
			c.cx = parent.cx + side * (out + gapX(parent.depth, u) + c.w / 2);
			c.cy = y + extent(c).above;
			placeChildren(c);
			y += blockH(c) + gap;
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

	// пояснения — под своей карточкой, от её края со стороны родителя
	const placeNotes = (n: LNode) => {
		let y = n.cy + n.h / 2;
		for (const c of n.notes ?? []) {
			y += ng;
			c.side = n.side;
			c.cy = y + c.h / 2;
			if (n.side === 0) c.cx = n.cx;
			else if (n.side > 0) c.cx = n.cx - n.w / 2 + c.w / 2;
			else c.cx = n.cx + n.w / 2 - c.w / 2;
			y += c.h;
		}
		n.children.forEach(placeNotes);
	};
	placeNotes(root);

	// карточку тянут — она едет с веткой и пояснениями, соседи пока на местах
	const shift = (n: LNode, dx: number, dy: number) => {
		n.cx += dx;
		n.cy += dy;
		n.notes?.forEach((c) => shift(c, dx, dy));
		n.children.forEach((c) => shift(c, dx, dy));
	};
	const applyDrag = (n: LNode) => {
		if (n.drag) shift(n, n.drag.x, n.drag.y);
		n.children.forEach(applyDrag);
	};
	applyDrag(root);

	// области: рамка вокруг карточки, пояснений и всего, что на ветке (с вложенными областями)
	const pad = areaPad(u);
	const boxOf = (n: LNode): { x0: number; y0: number; x1: number; y1: number } => {
		let x0 = n.cx - n.w / 2;
		let y0 = n.cy - n.h / 2;
		let x1 = n.cx + n.w / 2;
		let y1 = n.cy + n.h / 2;
		const add = (b: { x0: number; y0: number; x1: number; y1: number }) => {
			x0 = Math.min(x0, b.x0);
			y0 = Math.min(y0, b.y0);
			x1 = Math.max(x1, b.x1);
			y1 = Math.max(y1, b.y1);
		};
		for (const c of n.notes ?? []) add({ x0: c.cx - c.w / 2, y0: c.cy - c.h / 2, x1: c.cx + c.w / 2, y1: c.cy + c.h / 2 });
		for (const c of n.children) add(boxOf(c));
		if (n.area) {
			x0 -= pad;
			x1 += pad;
			y0 -= pad + (n.area.label ? areaLabel(u) : 0);
			y1 += pad;
			n.areaBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
		} else n.areaBox = null;
		return { x0, y0, x1, y1 };
	};
	const whole = boxOf(root);

	const all: LNode[] = [];
	const walk = (n: LNode) => {
		all.push(n);
		n.notes?.forEach((c) => all.push(c));
		n.children.forEach(walk);
	};
	walk(root);
	const minX = whole.x0;
	const minY = whole.y0;
	const maxX = whole.x1;
	const maxY = whole.y1;
	const dx = opts.padding - minX;
	const dy = opts.padding - minY;
	for (const n of all) {
		n.cx += dx;
		n.cy += dy;
		n.x = Math.round((n.cx - n.w / 2) * 2) / 2;
		n.y = Math.round((n.cy - n.h / 2) * 2) / 2;
		if (n.areaBox) {
			n.areaBox.x += dx;
			n.areaBox.y += dy;
		}
	}
	return {
		width: Math.ceil(maxX - minX + opts.padding * 2),
		height: Math.ceil(maxY - minY + opts.padding * 2),
		originX: dx,
		originY: dy,
	};
}
