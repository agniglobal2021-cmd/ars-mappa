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
// Как стоят ветки карточки (1.1): по порядку (как выше), в обе стороны (половина вправо, половина
// влево — как у центра), вдоль линии времени (ось от карточки, ветки по очереди над ней и под ней),
// рукой (каждая там, где поставили; для раскладки это те же сдвинутые рукой карточки).
// 1.2: рыбья кость (хребет из карточки, рёбра наискосок парами — над ним и под ним, ветки на концах рёбер),
// таблица (ветки — столбцами под карточкой, их ветки — строками в ячейках, сетка вокруг).

import type { AxisOpts, Dir, Kids, Lane } from "./deco";
export type { Dir, Kids };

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
	/** записанное у карточки, как стоят её ветки (1.1) */
	kids?: Kids | null;
	/** ось её линии времени или рыбьей кости: куда идёт, все на одной стороне, шаг (1.3) */
	axisOpt?: AxisOpts | null;
	/** с какой стороны оси эта ветка — записанное у неё (1.3) */
	laneOwn?: Lane | null;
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
	/** как стоят ветки этой карточки на деле (1.1) */
	arr?: Kids;
	/** откуда к карточке приходит линия — как направление ветки (там цветная кромка);
	 *  не задано — как dir. У карточки на линии времени — сверху или снизу, у поставленной рукой — с ближней стороны */
	inDir?: Dir;
	/** линия времени у этой карточки: s — куда идёт ось, ay — высота оси от середины блока, d1 — длина оси от середины блока */
	tl?: { s: 1 | -1; ay: number; d1: number; vert?: boolean } | null;
	/** карточка на линии времени или рыбьей кости: над осью (-1) или под ней (1); у оси вниз — слева (-1) или справа (1) */
	lane?: 1 | -1;
	/** рыбья кость у этой карточки: хребет — как ось линии времени; у веток — где их ребро на хребте (от середины блока) */
	fish?: { s: 1 | -1; ay: number; d1: number } | null;
	/** ребро к ветке рыбьей кости: от хребта (d — расстояние по хребту от середины блока родителя) */
	rib?: number;
	/** таблица у этой карточки: края, границы столбцов, низ строки заголовков (от середины блока) */
	tb?: { x0: number; y0: number; x1: number; y1: number; cols: number[]; yh: number } | null;
	/** заголовок столбца таблицы: его ветки — строками в ячейке под ним */
	cell?: boolean;
	/** строка в ячейке таблицы: без линии и кромки */
	bare?: boolean;
	/** «в обе стороны» у ветки сбоку: линия к ней приходит сверху, ветки с обратной стороны висят ниже линии */
	topIn?: boolean;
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

/** линия времени: от оси до блока ветки, первый шаг от карточки, наименьший шаг между ветками, хвост оси за последней */
export const tlGap = (u: number) => 1.5 * u;
export const tlFirst = (u: number) => 2.2 * u;
export const tlStep = (u: number) => 2.4 * u;
export const tlTail = (u: number) => 1.6 * u;

/** рыбья кость: подъём ребра от хребта до ветки, наклон (ход вперёд на единицу подъёма), хвост */
export const fbRise = (u: number) => 2.1 * u;
export const fbSlant = 0.58;
/** таблица: поля ячейки, от карточки до таблицы, наименьшая ширина столбца */
export const tbPad = (u: number) => 0.55 * u;
export const tbGap = (u: number) => 1.4 * u;
export const tbMinCol = (u: number) => 4 * u;
/** «в обе стороны» у ветки сбоку: на сколько над карточкой проходит линия к ней */
export const topGap = (u: number) => 0.9 * u;

/** шаг оси (1.3): плотнее, обычно, просторнее — во сколько раз отступы */
export const stepOf = (a: AxisOpts | null | undefined) => (a?.step === "tight" ? 0.6 : a?.step === "loose" ? 1.6 : 1);
/** куда идёт ось линии времени и рыбьей кости: записанное у карточки, а без него — вдоль её ветки */
export function axisDirOf(n: { axisOpt?: AxisOpts | null; dir?: Dir; depth: number; arr?: Kids }): "right" | "left" | "down" {
	const d = n.axisOpt?.dir;
	if (d === "down" && n.arr === "timeline") return "down";
	if (d === "left" || d === "right") return d;
	return n.dir === "left" && n.depth > 0 ? "left" : "right";
}

/** как стоят ветки карточки на деле: записанное у неё, а «рукой» и «по порядку» — от родителя, пока не задали своё.
 *  «В обе стороны» — у центра, у свободного блока и у карточки, к которой линия приходит сверху или снизу:
 *  иначе левые ветки легли бы на линию к ней */
export function arrangementOf(own: Kids | null | undefined, inherited: Kids, bothOk: boolean): Kids {
	if (own === "timeline" || own === "fishbone" || own === "table") return own;
	if (own === "both") return bothOk ? "both" : inherited === "manual" ? "manual" : "auto";
	if (own === "manual" || own === "auto") return own;
	return inherited === "manual" ? "manual" : "auto";
}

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

	// ── стороны и как стоят ветки ──
	/** ветки поровну вправо и влево (у центра и у карточки «в обе стороны»); остальные — куда записано */
	const split = (n: LNode) => {
		const lvl = n.children.filter((c) => !c.free);
		const sidewise = lvl.filter((c) => !c.own || c.own === "right" || c.own === "left");
		const sides = rootSides(sidewise.map((c) => ({ pos: c.pos, flag: c.own === "right" ? 1 : c.own === "left" ? -1 : c.flag })));
		sidewise.forEach((c, i) => (c.dir = sides[i] > 0 ? "right" : "left"));
		for (const c of n.children) {
			if (c.free) c.dir = c.own ?? "right";
			else if (!sidewise.includes(c)) c.dir = c.own!;
		}
	};
	/** можно ли у карточки ветки в обе стороны: не в столбике («столбиком» линия приходит слева) и не строкой таблицы */
	const bothable = (n: LNode) => !n.bare && n.dir !== "column";
	const setDirs = (n: LNode, inherited: Kids) => {
		const rootOwn = n.kids === "manual" || n.kids === "timeline" || n.kids === "fishbone" || n.kids === "table" ? n.kids : "auto";
		n.arr = n.depth === 0 ? rootOwn : arrangementOf(n.kids, inherited, bothable(n));
		// заголовок столбца: его ветки — строки ячейки, они стоят сами и под «рукой» сверху
		if (n.cell) n.arr = "auto";
		// строки ячейки таблицы стоят столбиком в ячейке: своё «как стоят» у них — для их собственных веток
		// «рукой» и «по порядку» переходят ниже, пока не задали своё; остальное — только у этой карточки
		const keep: Kids = n.arr === "manual" || n.arr === "auto" ? n.arr : inherited;
		// линия к ветке сбоку приходит сверху, если у неё ветки в обе стороны
		n.topIn = n.arr === "both" && n.depth > 0 && !n.free && !n.pos && n.lane === undefined && !n.bare && (n.dir === "right" || n.dir === "left");
		for (const c of n.children) {
			c.lane = undefined;
			c.cell = false;
			c.bare = false;
		}
		if (n.cell) {
			// заголовок столбца: его ветки — строки ячейки; их ветки растут вправо, пока не задали своё
			for (const c of n.children) {
				c.dir = c.own && c.own !== "up" && c.own !== "left" ? c.own : "right";
				if (!c.pos && !c.free) c.bare = true;
			}
		} else if (n.arr === "timeline" || n.arr === "fishbone") {
			// сторона оси (1.3): записанная у ветки; иначе — у оси «все сверху» или «все снизу»; иначе — по очереди,
			// напротив предыдущей. Ветки растут вдоль оси (у оси вниз — от неё в свою сторону), пока не задали своё
			const ad = axisDirOf(n);
			const vert = ad === "down";
			const runs: Dir = ad === "left" ? "left" : "right";
			const all = n.axisOpt?.side;
			let prev: 1 | -1 = 1;
			for (const c of n.children) {
				if (c.free || c.pos) {
					c.dir = c.own ?? (c.free ? "right" : runs);
					continue;
				}
				const lane: 1 | -1 = c.laneOwn ? (c.laneOwn === "first" ? -1 : 1) : all ? (all === "first" ? -1 : 1) : ((-prev) as 1 | -1);
				c.lane = lane;
				prev = lane;
				c.dir = c.own ?? (vert ? (lane < 0 ? "left" : "right") : runs);
			}
			// ось вниз у ветки сбоку: ветки со стороны, откуда пришла линия, — под карточкой, линия к ней входит сверху
			if (vert && n.depth > 0 && !n.free && !n.pos && n.lane === undefined && !n.bare && (n.dir === "right" || n.dir === "left")) {
				const back = n.dir === "right" ? -1 : 1;
				n.topIn = n.children.some((c) => c.lane === back);
			}
		} else if (n.arr === "table") {
			for (const c of n.children) {
				c.dir = c.free ? c.own ?? "right" : "down";
				if (!c.pos && !c.free) c.cell = true;
			}
		} else if (n.depth === 0 || n.arr === "both") split(n);
		else for (const c of n.children) c.dir = validDir(c.own, n.dir ?? "right");
		for (const c of n.children) {
			c.side = c.dir === "left" ? -1 : 1;
			setDirs(c, keep);
		}
	};
	root.dir = "right";
	root.side = 0;
	root.lane = undefined;
	root.cell = false;
	root.bare = false;
	setDirs(root, "auto");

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
		const line: LNode[] = [];
		const fish: LNode[] = [];
		const heads: LNode[] = [];
		const cells: LNode[] = [];
		for (const c of n.children) {
			const b = lay(c);
			boxes.set(c, b);
			if (c.free) continue;
			if (c.pos) {
				rel.set(c, manualRel(n, c));
				continue;
			}
			if (n.cell) cells.push(c);
			else if (n.arr === "timeline") line.push(c);
			else if (n.arr === "fishbone") fish.push(c);
			else if (n.arr === "table") heads.push(c);
			else groups[c.dir!].push(c);
		}
		const placed: Box[] = [];
		const total = own;
		n.tl = null;
		n.fish = null;
		n.tb = null;

		// заголовок столбца таблицы: его ветки — строки ячейки, столбиком под ним, вровень с его левым краем
		if (cells.length) {
			let y = bh / 2 + 2 * tbPad(u);
			const gb = empty();
			for (const c of cells) {
				const b = boxes.get(c)!;
				const x = -bw / 2 - b.x0;
				const cy = y - b.y0;
				rel.set(c, { x, y: cy });
				grow(gb, moved(b, x, cy));
				y += b.y1 - b.y0 + tbPad(u);
			}
			placed.push(gb);
		}

		// рыбья кость: хребет из края карточки, рёбра наискосок парами — над ним и под ним; ветка — на конце ребра
		if (fish.length) {
			const s: 1 | -1 = axisDirOf(n) === "left" ? -1 : 1;
			const k = stepOf(n.axisOpt);
			const ay = -bh / 2 + n.h / 2;
			const gap = gapRow(n.depth + 1, u) * k;
			const start = bw / 2 + tlFirst(u) * 0.8 * k;
			const cur = { [-1]: start, [1]: start } as Record<number, number>;
			let last = -Infinity;
			let reach = start;
			const gb = empty();
			// пара — две ветки подряд по разные стороны хребта; две подряд с одной стороны — каждая на своём ребре
			for (let i = 0; i < fish.length; ) {
				const pair = fish[i + 1] && fish[i + 1].lane !== fish[i].lane ? fish.slice(i, i + 2) : fish.slice(i, i + 1);
				i += pair.length;
				const d = Math.max(start, cur[-1], cur[1], last + tlStep(u) * k);
				for (const c of pair) {
					const b = boxes.get(c)!;
					const lane = c.lane ?? -1;
					// блок ветки — на высоте ребра, а вся её ветка — по свою сторону хребта
					const lift = lane < 0 ? Math.max(fbRise(u) + c.bh! / 2, b.y1 + tlGap(u) * 0.6) : Math.max(fbRise(u) + c.bh! / 2, -b.y0 + tlGap(u) * 0.6);
					const y = ay + lane * lift;
					const run = (lift - c.bh! / 2) * fbSlant;
					const x = s * (d + run + c.bw! / 2);
					c.rib = d;
					rel.set(c, { x, y });
					const mb = moved(b, x, y);
					grow(gb, mb);
					cur[lane] = (s > 0 ? mb.x1 : -mb.x0) + gap;
					reach = Math.max(reach, d + run + 1.2 * u);
				}
				last = d;
			}
			const d1 = reach;
			n.fish = { s, ay, d1 };
			grow(gb, { x0: Math.min(s * (bw / 2), s * (d1 + u)), y0: ay - u, x1: Math.max(s * (bw / 2), s * (d1 + u)), y1: ay + u });
			placed.push(gb);
		}

		// таблица: заголовки — столбцами под карточкой, их ветки — строками под ними, сетка вокруг
		if (heads.length) {
			const pad = tbPad(u);
			const widths = heads.map((c) => Math.max(tbMinCol(u), boxes.get(c)!.x1 - boxes.get(c)!.x0) + 2 * pad);
			const headH = Math.max(...heads.map((c) => c.bh! + 2 * pad));
			const totalW = widths.reduce((a, w) => a + w, 0);
			// у ветки сбоку таблица идёт от её края в ту же сторону; у центра и в ряду — посередине
			const x0 = n.depth > 0 && n.dir === "right" ? -bw / 2 : n.depth > 0 && n.dir === "left" ? bw / 2 - totalW : -totalW / 2;
			const y0 = bh / 2 + tbGap(u);
			const yh = y0 + headH;
			const cols: number[] = [x0];
			let x = x0;
			let bottom = yh;
			heads.forEach((c, i) => {
				const b = boxes.get(c)!;
				const cx = x + pad - b.x0;
				const cy = y0 + pad + c.bh! / 2;
				rel.set(c, { x: cx, y: cy });
				// строки ячейки — ниже строки заголовков, даже если этот заголовок ниже других
				const drop = headH - (c.bh! + 2 * pad);
				if (drop > 0) for (const k of c.children) if (!k.pos && !k.free && rel.has(k)) rel.get(k)!.y += drop;
				const rows = b.y1 - c.bh! / 2 > 0.5 ? b.y1 + drop : -Infinity;
				if (rows > -Infinity) bottom = Math.max(bottom, cy + rows + pad);
				x += widths[i];
				cols.push(x);
			});
			n.tb = { x0, y0, x1: x, y1: bottom, cols, yh };
			placed.push({ x0, y0, x1: x, y1: bottom });
		}

		// линия времени: ось из края карточки, ветки над ней и под ней, каждая — не раньше предыдущей
		if (line.length && axisDirOf(n) === "down") {
			// ось вниз из-под карточки (1.3): ветки слева и справа от неё, каждая — не выше предыдущей
			const k = stepOf(n.axisOpt);
			const gap = gapY(n.depth + 1, u) * k;
			const start = bh / 2 + tlFirst(u) * k;
			const cur = { [-1]: start, [1]: start } as Record<number, number>;
			let last = -Infinity;
			const gb = empty();
			for (const c of line) {
				const b = boxes.get(c)!;
				const lane = c.lane ?? -1;
				const d = Math.max(start, cur[lane] - b.y0, last + tlStep(u) * 0.6 * k);
				const x = lane < 0 ? -tlGap(u) * Math.sqrt(k) - b.x1 : tlGap(u) * Math.sqrt(k) - b.x0;
				rel.set(c, { x, y: d });
				grow(gb, moved(b, x, d));
				cur[lane] = d + b.y1 + gap;
				last = d;
			}
			const d1 = last + tlTail(u) * k;
			n.tl = { s: 1, ay: 0, d1, vert: true };
			grow(gb, { x0: -2, y0: bh / 2, x1: 2, y1: d1 + u });
			placed.push(gb);
		} else if (line.length) {
			const s: 1 | -1 = axisDirOf(n) === "left" ? -1 : 1;
			const k = stepOf(n.axisOpt);
			const ay = -bh / 2 + n.h / 2;
			const gap = gapRow(n.depth + 1, u) * k;
			const start = bw / 2 + tlFirst(u) * k;
			const cur = { [-1]: start, [1]: start } as Record<number, number>;
			let last = -Infinity;
			const gb = empty();
			for (const c of line) {
				const b = boxes.get(c)!;
				const lane = c.lane ?? -1;
				const near = s > 0 ? -b.x0 : b.x1;
				const far = s > 0 ? b.x1 : -b.x0;
				const d = Math.max(start, cur[lane] + near, last + tlStep(u) * k);
				const x = s * d;
				const y = lane < 0 ? ay - tlGap(u) * Math.sqrt(k) - b.y1 : ay + tlGap(u) * Math.sqrt(k) - b.y0;
				rel.set(c, { x, y });
				grow(gb, moved(b, x, y));
				cur[lane] = d + far + gap;
				last = d;
			}
			const d1 = last + tlTail(u) * k;
			n.tl = { s, ay, d1 };
			grow(gb, { x0: Math.min(s * (bw / 2), s * d1), y0: ay - 2, x1: Math.max(s * (bw / 2), s * d1), y1: ay + 2 });
			placed.push(gb);
		}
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
			// «в обе стороны» у ветки сбоку: ветки с той стороны, откуда пришла линия, висят от верха карточки вниз —
			// линия к карточке проходит над ними
			const hang = n.topIn && (n.dir === "right" ? s < 0 : s > 0);
			let y = hang ? -bh / 2 : -sum / 2;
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
		// над веткой с линией сверху — место для линии
		if (n.topIn) total.y0 = Math.min(total.y0, -bh / 2 - topGap(u) - 0.4 * u);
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

	// края карты — до переноса: пока карточку тянут, начало холста не меняется. Иначе ветка у края карты
	// сдвигала бы весь холст, и карточка уезжала бы из-под пальца вместе со всей картой
	const pad0 = areaPad(u);
	const edgeOf = (n: LNode): Box => {
		const b: Box = { x0: n.bx! - n.bw! / 2, y0: n.by! - n.bh! / 2, x1: n.bx! + n.bw! / 2, y1: n.by! + n.bh! / 2 };
		for (const c of n.children) grow(b, edgeOf(c));
		if (n.area) {
			b.x0 -= pad0;
			b.x1 += pad0;
			b.y0 -= pad0 + (n.area.label ? areaLabel(u) : 0);
			b.y1 += pad0;
		}
		return b;
	};
	const still = edgeOf(root);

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

	// откуда приходит линия: на линии времени — сверху или снизу, к поставленной рукой — с ближней стороны
	const facing = (p: LNode, c: LNode): Dir => {
		const a = { x0: p.bx! - p.bw! / 2, y0: p.by! - p.bh! / 2, x1: p.bx! + p.bw! / 2, y1: p.by! + p.bh! / 2 };
		const b = { x0: c.bx! - c.bw! / 2, y0: c.by! - c.bh! / 2, x1: c.bx! + c.bw! / 2, y1: c.by! + c.bh! / 2 };
		const right = b.x0 - a.x1;
		const left = a.x0 - b.x1;
		const down = b.y0 - a.y1;
		const up = a.y0 - b.y1;
		// сбоку есть хоть немного места — линия идёт сбоку (так столбик веток читается строками);
		// карточка прямо над или под родителем — сверху или снизу
		const clear = u * 0.5;
		if (right >= clear || left >= clear) return right >= left ? "right" : "left";
		if (down >= 0 || up >= 0) return down >= up ? "down" : "up";
		return right >= left ? "right" : "left";
	};
	const setIn = (n: LNode) => {
		for (const c of n.children) {
			if (c.lane !== undefined && n.tl?.vert) c.inDir = c.lane < 0 ? "left" : "right";
			else if (c.lane !== undefined) c.inDir = c.lane < 0 ? "up" : "down";
			else if (c.pos && !c.free) c.inDir = facing(n, c);
			else if (c.cell || c.topIn) c.inDir = "down";
			else c.inDir = c.dir;
			setIn(c);
		}
	};
	root.inDir = undefined;
	setIn(root);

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
	boxOf(root);
	const whole = still;

	const all: LNode[] = [];
	const walk = (n: LNode) => {
		all.push(n);
		n.notes?.forEach((c) => all.push(c));
		n.children.forEach(walk);
	};
	walk(root);
	// начало холста — целым числом: карта выросла с краю — карточки сдвигаются целиком, без дрожи на полточки
	const dx = Math.round(opts.padding - whole.x0);
	const dy = Math.round(opts.padding - whole.y0);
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
		width: Math.ceil(whole.x1 + dx + opts.padding),
		height: Math.ceil(whole.y1 + dy + opts.padding),
		originX: dx,
		originY: dy,
	};
}
