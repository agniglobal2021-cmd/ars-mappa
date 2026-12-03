// Раскладка карты. Центр посередине; у каждой карточки ветки растут в свою сторону:
// вправо и влево — столбиком, вниз и вверх — в ряд (как родословное древо), «столбиком» —
// друг под другом с отступом (как оглавление). Сторону записывают у карточки, и всё древо под ней
// растёт туда же, пока глубже не повернули. Ветки первого уровня без записанной стороны делятся
// поровну вправо и влево.
// Пояснения висят прямо под своей карточкой и вместе с ней — один блок: по блоку считаются места
// и линии (ветки выходят из середины блока).
// Сдвинутая рукой карточка стоит там, куда её поставили (смещение от середины родителя), её ветка
// едет вместе с ней. Свободный блок ни с чем не связан и стоит, где его оставили.
// Область — цветной фон под веткой целиком: соседи раздвигаются, чтобы она их не накрыла.

import type { Dir } from "./deco";
export type { Dir };

/** куда нельзя повернуть ветку: назад, туда, откуда пришла линия */
export const BACK: Record<Dir, Dir> = { right: "left", left: "right", down: "up", up: "down", column: "up" };

export interface LNode {
	id: number;
	depth: number;
	/** размер карточки; после раскладки ширина — ширина всего блока */
	w: number;
	h: number;
	children: LNode[];
	/** пояснения под карточкой — часть её блока */
	notes?: LNode[];
	/** под веткой цветная область; label — с подписью сверху */
	area?: { label: boolean } | null;
	/** сдвиг середины карточки от середины родителя, если её поставили рукой */
	pos: { x: number; y: number } | null;
	/** сторона ветки первого уровня, если записана */
	flag: 1 | -1 | null;
	/** записанное у карточки направление веток */
	own?: Dir | null;
	/** свободный блок: без линии к центру */
	free?: boolean;
	/** пока карточку тянут: насколько она (с веткой) сдвинута от своего места */
	drag?: { x: number; y: number } | null;
	// ── считается раскладкой ──
	cx: number;
	cy: number;
	x: number;
	y: number;
	/** 1 — справа (и вниз, вверх, столбиком), -1 — слева, 0 — центр */
	side: 1 | -1 | 0;
	/** куда растёт ветка этой карточки */
	dir?: Dir;
	/** блок: карточка с пояснениями — середина и размер */
	bx?: number;
	by?: number;
	bw?: number;
	bh?: number;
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

/** вниз и вверх: от края карточки до ряда её веток */
export function gapV(parentDepth: number, u: number): number {
	if (parentDepth === 0) return 2.6 * u;
	if (parentDepth === 1) return 2.1 * u;
	return 1.7 * u;
}

/** вниз и вверх: между соседями в ряду */
export function gapRow(childDepth: number, u: number): number {
	return childDepth <= 1 ? 1.1 * u : 0.7 * u;
}

/** «столбиком»: отступ веток от левого края карточки и зазоры */
export const colIndent = (u: number) => 1.7 * u;
export const colGap = (u: number) => 0.5 * u;
export const colFirst = (u: number) => 0.8 * u;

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

interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

const grow = (a: Box, b: Box) => {
	a.x0 = Math.min(a.x0, b.x0);
	a.y0 = Math.min(a.y0, b.y0);
	a.x1 = Math.max(a.x1, b.x1);
	a.y1 = Math.max(a.y1, b.y1);
};
const moved = (b: Box, dx: number, dy: number): Box => ({ x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy });
const empty = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

/** куда растёт ветка: записанное, если не назад к родителю; иначе как у родителя */
function validDir(own: Dir | null | undefined, parentDir: Dir): Dir {
	if (own && BACK[parentDir] !== own) return own;
	return parentDir;
}

export function layoutMap(root: LNode, opts: LayoutOptions): LayoutResult {
	const u = opts.unit;

	// ── стороны ──
	const setDirs = (n: LNode) => {
		for (const c of n.children) {
			c.dir = validDir(c.own, n.dir ?? "right");
			c.side = c.dir === "left" ? -1 : 1;
			setDirs(c);
		}
	};
	root.dir = "right";
	root.side = 0;
	{
		const lvl = root.children.filter((c) => !c.free);
		const sidewise = lvl.filter((c) => !c.own || c.own === "right" || c.own === "left");
		const sides = rootSides(sidewise.map((c) => ({ pos: c.pos, flag: c.own === "right" ? 1 : c.own === "left" ? -1 : c.flag })));
		sidewise.forEach((c, i) => (c.dir = sides[i] > 0 ? "right" : "left"));
		for (const c of root.children) {
			if (c.free) c.dir = c.own ?? "right";
			else if (!sidewise.includes(c)) c.dir = c.own!;
			c.side = c.dir === "left" ? -1 : 1;
			setDirs(c);
		}
	}

	// ── блок: карточка и пояснения под ней ──
	const block = (n: LNode) => {
		let w = n.w;
		let h = n.h;
		for (const c of n.notes ?? []) {
			w = Math.max(w, c.w);
			h += c.h;
		}
		n.bw = w;
		n.bh = h;
	};

	/** середина ветки относительно середины блока родителя */
	const rel = new Map<LNode, { x: number; y: number }>();
	/** сдвинутая рукой: pos — от середины карточки родителя до середины своей карточки */
	const manualRel = (n: LNode, c: LNode) => ({
		x: c.pos!.x,
		y: -n.bh! / 2 + n.h / 2 + c.pos!.y + c.bh! / 2 - c.h / 2,
	});

	/** раскладывает ветки карточки вокруг её блока; возвращает, сколько места занято (от середины блока) */
	const lay = (n: LNode): Box => {
		block(n);
		const bw = n.bw!;
		const bh = n.bh!;
		const own: Box = { x0: -bw / 2, y0: -bh / 2, x1: bw / 2, y1: bh / 2 };
		const groups: Record<Dir, LNode[]> = { right: [], left: [], down: [], up: [], column: [] };
		const boxes = new Map<LNode, Box>();
		for (const c of n.children) {
			const b = lay(c);
			boxes.set(c, b);
			if (c.free) continue;
			if (c.pos) {
				rel.set(c, manualRel(n, c));
				continue;
			}
			groups[c.dir!].push(c);
		}
		const placed: Box[] = [];
		const total = own;
		/** сдвинуть группу, пока она налезает на уже поставленные */
		const settle = (kids: LNode[], box: Box, axis: "x" | "y", sign: 1 | -1) => {
			const gap = u * 0.8;
			for (let k = 0; k < 8; k++) {
				let need = 0;
				for (const p of placed) {
					if (box.x0 < p.x1 + gap && p.x0 - gap < box.x1 && box.y0 < p.y1 + gap && p.y0 - gap < box.y1) {
						if (axis === "y") need = Math.max(need, sign > 0 ? p.y1 + gap - box.y0 : box.y1 - (p.y0 - gap));
						else need = Math.max(need, sign > 0 ? p.x1 + gap - box.x0 : box.x1 - (p.x0 - gap));
					}
				}
				if (need <= 0.5) break;
				const dx = axis === "x" ? sign * need : 0;
				const dy = axis === "y" ? sign * need : 0;
				for (const c of kids) {
					const r = rel.get(c)!;
					r.x += dx;
					r.y += dy;
				}
				Object.assign(box, moved(box, dx, dy));
			}
		};

		// вправо и влево — столбиком, середина столбика — середина блока
		for (const s of [1, -1] as const) {
			const kids = groups[s > 0 ? "right" : "left"];
			if (!kids.length) continue;
			const gap = gapY(n.depth + 1, u);
			const g = gapX(n.depth, u);
			const sum = kids.reduce((a, c) => a + (boxes.get(c)!.y1 - boxes.get(c)!.y0), 0) + gap * (kids.length - 1);
			let y = -sum / 2;
			const gb = empty();
			for (const c of kids) {
				const b = boxes.get(c)!;
				const x = s > 0 ? bw / 2 + g - b.x0 : -bw / 2 - g - b.x1;
				const cy = y - b.y0;
				rel.set(c, { x, y: cy });
				grow(gb, moved(b, x, cy));
				y += b.y1 - b.y0 + gap;
			}
			placed.push(gb);
		}

		// столбиком — под карточкой, с отступом от её левого края
		let colRight: number | null = null;
		if (groups.column.length) {
			const kids = groups.column;
			let y = bh / 2 + colFirst(u);
			const gb = empty();
			for (const c of kids) {
				const b = boxes.get(c)!;
				const x = -bw / 2 + colIndent(u) - b.x0;
				const cy = y - b.y0;
				rel.set(c, { x, y: cy });
				grow(gb, moved(b, x, cy));
				y += b.y1 - b.y0 + colGap(u);
			}
			settle(kids, gb, "y", 1);
			placed.push(gb);
			colRight = gb.x1;
		}

		// вниз и вверх — в ряд, верхние (нижние) края блоков на одной линии
		for (const s of [1, -1] as const) {
			const kids = groups[s > 0 ? "down" : "up"];
			if (!kids.length) continue;
			const gap = gapRow(n.depth + 1, u);
			const sum = kids.reduce((a, c) => a + (boxes.get(c)!.x1 - boxes.get(c)!.x0), 0) + gap * (kids.length - 1);
			// что у веток выступает за свой блок в сторону родителя — ряд отодвигается на столько
			const extra = Math.max(0, ...kids.map((c) => (s > 0 ? -boxes.get(c)!.y0 : boxes.get(c)!.y1) - c.bh! / 2));
			let x = -sum / 2;
			const gb = empty();
			for (const c of kids) {
				const b = boxes.get(c)!;
				const cx = x - b.x0;
				const cy = s * (bh / 2 + gapV(n.depth, u) + extra + c.bh! / 2);
				rel.set(c, { x: cx, y: cy });
				grow(gb, moved(b, cx, cy));
				x += b.x1 - b.x0 + gap;
			}
			// под карточкой уже столбик — ряд вниз встаёт правее него, линия к ряду его не пересекает
			if (s > 0 && colRight !== null && gb.x0 < colRight + gap) {
				const dx = colRight + 2 * gap - gb.x0;
				for (const c of kids) rel.get(c)!.x += dx;
				Object.assign(gb, moved(gb, dx, 0));
			}
			settle(kids, gb, "y", s);
			placed.push(gb);
		}

		for (const p of placed) grow(total, p);
		if (n.area) {
			const pad = areaPad(u);
			total.x0 -= pad;
			total.x1 += pad;
			total.y0 -= pad + (n.area.label ? areaLabel(u) : 0);
			total.y1 += pad;
		}
		return total;
	};

	const rootBox = lay(root);

	// свободные блоки: где оставили; без места — рядом, под картой
	let spareX = rootBox.x0;
	for (const c of root.children) {
		if (!c.free) continue;
		if (c.pos) rel.set(c, manualRel(root, c));
		else {
			rel.set(c, { x: spareX + c.bw! / 2, y: rootBox.y1 + 2 * u + c.bh! / 2 });
			spareX += c.bw! + u;
		}
	}

	// ── места на холсте ──
	const place = (n: LNode, bx: number, by: number) => {
		n.bx = bx;
		n.by = by;
		n.w = n.bw!;
		n.cx = bx;
		n.cy = by - n.bh! / 2 + n.h / 2;
		let y = n.cy + n.h / 2;
		for (const c of n.notes ?? []) {
			c.w = n.bw!;
			c.side = n.side;
			c.dir = n.dir;
			c.cx = bx;
			c.cy = y + c.h / 2;
			c.bx = c.cx;
			c.by = c.cy;
			c.bw = c.w;
			c.bh = c.h;
			y += c.h;
		}
		for (const c of n.children) {
			const r = rel.get(c);
			if (r) place(c, bx + r.x, by + r.y);
		}
	};
	place(root, 0, 0);

	// карточку тянут — она едет с веткой и пояснениями, соседи пока на местах
	const shift = (n: LNode, dx: number, dy: number) => {
		n.cx += dx;
		n.cy += dy;
		n.bx! += dx;
		n.by! += dy;
		n.notes?.forEach((c) => shift(c, dx, dy));
		n.children.forEach((c) => shift(c, dx, dy));
	};
	const applyDrag = (n: LNode) => {
		if (n.drag) shift(n, n.drag.x, n.drag.y);
		n.children.forEach(applyDrag);
	};
	applyDrag(root);

	// области: рамка вокруг блока и всего, что на ветке (с вложенными областями)
	const pad = areaPad(u);
	const boxOf = (n: LNode): Box => {
		const b: Box = { x0: n.bx! - n.bw! / 2, y0: n.by! - n.bh! / 2, x1: n.bx! + n.bw! / 2, y1: n.by! + n.bh! / 2 };
		for (const c of n.children) grow(b, boxOf(c));
		if (n.area) {
			b.x0 -= pad;
			b.x1 += pad;
			b.y0 -= pad + (n.area.label ? areaLabel(u) : 0);
			b.y1 += pad;
			n.areaBox = { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 };
		} else n.areaBox = null;
		return b;
	};
	const whole = boxOf(root);

	const all: LNode[] = [];
	const walk = (n: LNode) => {
		all.push(n);
		n.notes?.forEach((c) => all.push(c));
		n.children.forEach(walk);
	};
	walk(root);
	const dx = opts.padding - whole.x0;
	const dy = opts.padding - whole.y0;
	for (const n of all) {
		n.cx += dx;
		n.cy += dy;
		n.bx! += dx;
		n.by! += dy;
		n.x = Math.round((n.cx - n.w / 2) * 2) / 2;
		n.y = Math.round((n.cy - n.h / 2) * 2) / 2;
		if (n.areaBox) {
			n.areaBox.x += dx;
			n.areaBox.y += dy;
		}
	}
	return {
		width: Math.ceil(whole.x1 - whole.x0 + opts.padding * 2),
		height: Math.ceil(whole.y1 - whole.y0 + opts.padding * 2),
		originX: dx,
		originY: dy,
	};
}
