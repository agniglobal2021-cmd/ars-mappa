// Правка во весь экран с переходами между деревьями. Дверь — мысль, за которой отдельное древо
// (заметка со своей картой): коснулся — оказался в нём, а путь над картой ведёт назад.
// Каждое изменение через ~⅓ секунды ложится в заметку своего древа.
// Модуль не знает про Obsidian: заметки читает и пишет SessionStore, R — его ссылка на карту.

import { Camera, EditorHost, EditorOptions, LiveWindow, MapEditor, MapEditorLike, SchemaViewPrefs, TrailItem } from "./editor";
import { ExportFile } from "./exportDoc";
import { GraftResult } from "./graft";
import { plainText } from "./inline";
import { MapDoc, MapNode, isPlaced } from "./model";
import { AroundRow, Place, PlaceOf, SameThought } from "./places";
import { serializeDoc } from "./parse";
import { DoorInfo, EmbedInfo } from "./render";
import { StyleDef } from "./deco";
import { SchemaEditor } from "./schemaEditor";
import { SourceInfo, SourceLink } from "./source";
import { ThreadMode } from "./threads";

/** древо, из которого дверь ведёт сюда */
export interface Entrance<R> {
	ref: R;
	/** центр того древа */
	label: string;
	/** где в нём дверь */
	path: number[];
	/** мысли от центра до двери — звенья пути (0.6.4) */
	via?: { label: string; path: number[] }[];
}

/** путь до верхнего древа: деревья сверху вниз (последнее — то, в которое входит это) */
export interface Route<R> {
	steps: Entrance<R>[];
	/** путь замкнулся: первое древо уже было ниже на этом пути */
	loop: boolean;
}

/** сколько путей наверх показывать, и как глубоко искать */
const ROUTES_MAX = 5;
const ROUTE_DEPTH = 8;

/** как прошла запись (0.9): merged — в заметке была правка снаружи, она слита с этой */
export interface SaveResult {
	ok: boolean;
	merged?: boolean;
}

export interface SessionStore<R> {
	load(ref: R): Promise<MapDoc | null>;
	/** false — карта не записалась (молчание, как и void, значит «записалась»).
	 *  base — строки карты, какой её знала правка: заметку поменяли снаружи — слить, а не затереть (0.9) */
	save(ref: R, doc: MapDoc, base?: string[] | null): Promise<boolean | void | SaveResult>;
	same(a: R, b: R): boolean;
	/** куда ведёт дверь; null — ссылка не на древо */
	door(target: string, from: R): R | null;
	doorInfo(target: string, from: R): DoorInfo | null;
	entrances(ref: R): Entrance<R>[];
	// ── двойники и нити (0.6.4) ──
	echoText?(target: string, id: string, from: R): string | null;
	threads?(from: R, doc: MapDoc): {
		inner: { from: number; to: number }[];
		outer: { node: number; key: string; tree: string; dir: "out" | "in"; ref: R; path: number[] }[];
	};
	threadMode?(): ThreadMode;
	setThreadMode?(mode: ThreadMode): void;
	pickNodeLink?(from: R, node: MapNode, doc: MapDoc): Promise<{ linktext: string; id: string; label: string } | null>;
	// ── одна мысль — много мест (1.4) ──
	/** мысли открытой карты, что стоят в нескольких местах, — все их места; styles — свои стили карт этих мест */
	places?(from: R, doc: MapDoc): Map<MapNode, (PlaceOf<R> & { styles: StyleDef[] })[]>;
	/** нити мысли туда и сюда, заметки со ссылкой на неё; go — куда перейти (карта и узел или заметка) */
	around?(from: R, node: MapNode, doc: MapDoc): Promise<(Omit<AroundRow, "go"> & { ref?: R; path?: number[]; href?: string })[]>;
	/** «Такая мысль уже есть»: такая же мысль в другом месте */
	sameThought?(from: R, text: string, node: MapNode, doc: MapDoc): SameThought | null;
	/** «Выше» помнит, откуда пришли в это древо в прошлый раз (0.6.4) */
	lastParent?(ref: R): R | null;
	rememberParent?(ref: R, parent: R): void;
	linkExists?(target: string, from: R): boolean;
	grow?(from: R, node: MapNode, doc: MapDoc): Promise<{ link: string; token: string } | null>;
	unGrow?(token: string): void;
	// ── привязка (0.6.0) ──
	newBlockId?(): string;
	copyLink?(from: R, node: MapNode, doc: MapDoc): Promise<string | null>;
	// ── один холст (0.6.1) ──
	/** древо за дверью — для силуэта */
	doorDoc?(target: string, from: R): MapDoc | null;
	/** «Частью древа…»: дверь в это древо — под мыслью, которую выберут; вернуть подпись той мысли */
	attach?(from: R, doc: MapDoc): Promise<string | null>;
	/** связь мысли с узлом другого древа */
	nodeLink?(from: R, node: MapNode): { label: string; ref: R; path: number[] } | null;
	// ── «Влить» (0.6.2) ──
	/** почему древо за дверью влить нельзя (одной фразой); null — можно */
	mergeCheck?(from: R, target: string, node: MapNode, doc: MapDoc): string | null;
	/** свежее древо за дверью — из хранилища; error — отказ; token — для отмены */
	mergePrepare?(from: R, target: string, node: MapNode, doc: MapDoc): Promise<{ doc: MapDoc; token: string } | { error: string }>;
	/** карта с влитым древом уже записана: ссылки — на новое место, вложенная заметка — в корзину; false — не всё вышло */
	merged?(from: R, token: string, result: GraftResult, doorBid: string | null, doorPath: number[]): Promise<boolean>;
	/** «Влить» отменили: вернуть заметку и ссылки */
	unMerge?(token: string): void;
	// ── вложения (0.6.3) ──
	embedOf?(target: string, from: R): EmbedInfo | null;
	fillWindow?(body: HTMLElement, target: string, from: R): void;
	/** править заметку прямо в окне на карте (0.7.2); null — не вышло */
	editWindow?(body: HTMLElement, target: string, from: R): Promise<LiveWindow | null>;
	/** отметить пункт чек-листа заметки в окне (line — номер строки) */
	toggleTask?(target: string, line: number, from: R): void;
	canEditWindow?(body: HTMLElement): boolean;
	pickNote?(from: R): Promise<string | null>;
	createNote?(from: R, name: string): Promise<string | null>;
	pickImage?(from: R): Promise<string | null>;
	/** доска (0.10): карта, схема или доска целиком; новое древо */
	pickMap?(from: R): Promise<string | null>;
	createMap?(from: R, name: string): Promise<string | null>;
	/** рукописный лист (0.11): новый пустой лист; текст ссылки для ![[…]] */
	createSheet?(from: R): Promise<string | null>;
	// ── источники (0.12) ──
	/** что за ссылкой мысли: книга, место в книге, сайт; null — не источник */
	sourceOf?(link: SourceLink, from: R): SourceInfo | null;
	/** «Прикрепить → Источник…»: текст мысли-источника; null — передумали */
	pickSource?(from: R): Promise<string | null>;
	// ── схема (0.7.0) ──
	/** что было видно на схеме в прошлый раз (линза, спрятанные типы…) */
	schemaView?(ref: R): SchemaViewPrefs | null;
	saveSchemaView?(ref: R, v: SchemaViewPrefs): void;
	/** где стояла карта (0.8) */
	camera?(ref: R): Camera | null;
	saveCamera?(ref: R, c: Camera): void;
	/** древо показали на экране — для «Продолжить» и «Недавних» на дашборде (0.8) */
	opened?(ref: R): void;
	/** жесты (0.8): показать самой один раз после обновления */
	helpOnce?(topic?: "board"): boolean;
}

export interface SessionHost<R> {
	onDone(): void;
	onShowText?(ref: R): void;
	onOpenLink(href: string, internal: boolean, from: R): void;
	/** на экране новый редактор (другое древо или схема) */
	onEditor?(editor: MapEditorLike): void;
	/** «Картинкой»: сохранить PNG карты этого древа; вернуть, где он лежит */
	onSaveImage?(png: Uint8Array, title: string, ref: R): Promise<string | null>;
	/** «Выгрузить» (1.0): PDF, Markdown, OPML, XMind этого древа; вернуть, где он лежит */
	onSaveFile?(file: ExportFile, ref: R): Promise<string | null>;
	onError?(message: string): void;
	/** открыть то, что в окне на карте (заметку или картинку) */
	onOpenEmbed?(target: string, from: R): void;
	/** рукописный лист во весь экран (0.11) */
	onOpenSheet?(target: string, from: R): void;
	/** источник (0.12): книга с места чтения или на месте, страница сайта */
	onOpenSource?(link: SourceLink, info: SourceInfo, from: R): void;
	/** источник: карточка книги, конспект картой */
	onSourceAction?(action: "card" | "outline", link: SourceLink, info: SourceInfo, from: R): void;
	/** «Карты» (⌂): на дашборд со всеми картами (0.6.4) */
	onHome?(from: R): void;
}

/** древо, которое уже было на пути сюда */
export interface ParentFrame<R> {
	ref: R;
	doc: MapDoc;
	/** дверь, через которую ушли дальше */
	selectPath: number[];
}

interface Frame<R> {
	ref: R;
	/** центр древа — звено пути */
	label: string;
	/** где стоял выбор: при возвращении он там же (у пройденного древа — дверь) */
	selectPath: number[] | null;
	/** мысли между центром и дверью, через которую ушли дальше */
	via: { label: string; path: number[] }[];
	/** сколько раз древо меняли */
	changes: number;
	doc: MapDoc | null;
	/** карта (строками), какой её знает правка: с чем сливать, если заметку поменяли снаружи (0.9) */
	base: string[] | null;
	/** вид, каким его оставили, уходя в дверь: вернулись «Выше» — доска и схема на том же месте (0.10) */
	camera?: Camera | null;
}

const SAVE_DELAY = 350;

function labelOf(doc: MapDoc): string {
	return plainText(doc.rootLabel()) || "Карта";
}

/** мысли от центра до двери (не включая центр и саму дверь) */
function viaOf(doc: MapDoc, doorPath: number[]): { label: string; path: number[] }[] {
	const out: { label: string; path: number[] }[] = [];
	for (let k = 1; k < doorPath.length; k++) {
		const path = doorPath.slice(0, k);
		const n = doc.byPath(path);
		if (!n) break;
		out.push({ label: plainText(n.text) || "…", path });
	}
	return out;
}

export class MapSession<R> {
	private frames: Frame<R>[] = [];
	private first: Frame<R> | null = null;
	private trail: { frame: number; path: number[] | null }[] = [];
	/** все пути наверх, кроме того, что над картой (0.6.4) */
	private routes: Route<R>[] = [];
	editor: MapEditorLike | null = null;
	private timer: number | null = null;
	private dirty = false;
	private saving: Promise<void> = Promise.resolve();
	private busy = false;
	private closed = false;
	/** открыто во вкладке: «Готово» не нужно — и после перехода между деревьями тоже */
	/** карта во вкладке: правку снаружи вкладка видит сама (setViewData) */
	inTab = false;

	constructor(
		private readonly parent: HTMLElement,
		private readonly store: SessionStore<R>,
		private readonly host: SessionHost<R>,
	) {}

	/** первое древо — сразу, в том же касании: так iOS покажет клавиатуру.
	 *  parents — деревья, через которые сюда пришли (дверь во вклейке) */
	start(ref: R, doc: MapDoc, opts: EditorOptions = {}, parents: ParentFrame<R>[] = []) {
		this.inTab = !!opts.inTab;
		const frames = parents.map((p) => {
			const f = this.frame(p.ref, p.doc);
			f.selectPath = p.selectPath;
			f.via = viaOf(p.doc, p.selectPath);
			return f;
		});
		const frame = this.frame(ref, doc);
		this.first = frame;
		this.frames = [...frames, frame];
		this.mount(frame, doc, opts);
	}

	get current(): Frame<R> | null {
		return this.frames[this.frames.length - 1] ?? null;
	}

	/** ссылки на деревья пути, от первого к текущему */
	get path(): R[] {
		return this.frames.map((f) => f.ref);
	}

	/** первое открытое древо: правили ли его и каким оно стало (новой карте — имя заметки) */
	firstResult(): { changed: boolean; doc: MapDoc | null; ref: R | null } {
		const f = this.first;
		if (!f) return { changed: false, doc: null, ref: null };
		const live = f === this.current && this.editor ? this.editor.changes : 0;
		const doc = f === this.current && this.editor ? this.editor.committedDoc() : f.doc;
		return { changed: f.changes + live > 0, doc, ref: f.ref };
	}

	/** закрыть: дописать правку и записать; ждать записи можно по возвращённому обещанию */
	close(): Promise<void> {
		if (this.closed) return this.saving;
		this.closed = true;
		if (this.reloadTimer !== null) window.clearTimeout(this.reloadTimer);
		const cur = this.current;
		const ed = this.editor;
		if (cur && ed) this.capture(cur, ed);
		ed?.destroy();
		this.editor = null;
		return this.saving;
	}

	/** заметку древа поменяли снаружи (синхронизация с другого устройства) — перечитать: выбор и вид на месте */
	reload(): Promise<void> | void {
		const cur = this.current;
		if (!cur || !this.editor || this.busy || this.closed) return;
		return this.navigate([...this.frames], this.editor.selectedPath() ?? cur.selectPath, undefined, this.editor.viewCamera?.() ?? null);
	}

	private wantReload = false;
	private reloadTimer: number | null = null;

	/** перечитать, как только правку не перебьёшь (0.9): пока печатают, тянут или открыт лист — ждём.
	 *  Ждать не страшно: каждая запись сливается с тем, что в заметке */
	reloadWhenIdle() {
		this.wantReload = true;
		if (this.reloadTimer !== null) return;
		const step = () => {
			this.reloadTimer = null;
			if (this.closed || !this.wantReload) return;
			const ed = this.editor;
			if (!ed || this.busy || this.dirty || this.timer !== null || !(ed.isIdle?.() ?? true)) {
				this.reloadTimer = window.setTimeout(step, 500);
				return;
			}
			this.wantReload = false;
			void this.reload();
		};
		this.reloadTimer = window.setTimeout(step, 0);
	}

	/** открыть текущее древо на этой мысли (нашлась поиском на дашборде) */
	showAt(path: number[]): Promise<void> | void {
		if (!this.current || !this.editor || this.busy || this.closed) return;
		return this.navigate([...this.frames], path);
	}

	/** заметки изменились: входы — пересчитать; doors — двери могли появиться или исчезнуть */
	refresh(doors = true) {
		if (this.closed || this.busy) return;
		if (doors) this.editor?.refreshDoors();
		else this.editor?.refreshThreads();
		this.renderEntrances();
	}

	/** заметки в окнах поменялись; files — файлы появились или исчезли */
	refreshWindows(files = false) {
		if (this.closed || this.busy) return;
		this.editor?.refreshWindows(files);
	}

	/** открыто ли это древо сейчас */
	shows(match: (ref: R) => boolean): boolean {
		const cur = this.current;
		return !this.closed && !!cur && !!this.editor && match(cur.ref);
	}

	/** поставить id узлу открытого древа (привязали из заметки): в заметку ляжет со своей записью */
	assignBlockId(match: (ref: R) => boolean, path: number[], bid: string): string | null {
		if (!this.shows(match) || this.busy) return null;
		return this.editor!.assignBlockId(path, bid);
	}

	// ── переходы ──

	private frame(ref: R, doc: MapDoc | null): Frame<R> {
		return { ref, label: doc ? labelOf(doc) : "Карта", selectPath: null, via: [], changes: 0, doc, base: null };
	}

	/** мысль под узлом открытого древа (дверь из «Частью древа…»): в заметку ляжет со своей записью */
	appendChild(match: (ref: R) => boolean, path: number[], text: string): number[] | null {
		if (!this.shows(match) || this.busy) return null;
		return this.editor!.appendChildText(path, text);
	}

	private mount(frame: Frame<R>, doc: MapDoc, opts: EditorOptions) {
		this.routes = [];
		frame.doc = doc;
		frame.label = labelOf(doc);
		// с этим текстом карты правка и начинается: приедет правка снаружи — сливать с ним
		frame.base = serializeDoc(doc);
		const ref = frame.ref;
		const store = this.store;
		let ed: MapEditorLike;
		const host: EditorHost = {
			onChange: () => this.scheduleSave(),
			onDone: () => this.host.onDone(),
			onShowText: this.host.onShowText ? () => this.host.onShowText!(ref) : undefined,
			onOpenLink: (href, internal) => this.host.onOpenLink(href, internal, ref),
			linkExists: store.linkExists ? (t) => store.linkExists!(t, ref) : undefined,
			doorOf: (t) => store.doorInfo(t, ref),
			onOpenDoor: (t, node) => void this.openDoor(t, node),
			onGrow: store.grow ? (node, d) => store.grow!(ref, node, d) : undefined,
			onUndoGrow: store.unGrow ? (token) => store.unGrow!(token) : undefined,
			onTrail: (i) => void this.goTrail(i),
			onSaveImage: this.host.onSaveImage ? (png, title) => this.host.onSaveImage!(png, title, ref) : undefined,
			onSaveFile: this.host.onSaveFile ? (file) => this.host.onSaveFile!(file, ref) : undefined,
			newBlockId: store.newBlockId ? () => store.newBlockId!() : undefined,
			onCopyLink: store.copyLink ? (node, d) => store.copyLink!(ref, node, d) : undefined,
			doorDoc: store.doorDoc ? (t) => store.doorDoc!(t, ref) : undefined,
			echoOf: store.echoText ? (t, id) => store.echoText!(t, id, ref) : undefined,
			threadsOf: store.threads
				? (d) => {
						const t = store.threads!(ref, d);
						return {
							inner: t.inner,
							outer: t.outer.map((o) => ({ node: o.node, key: o.key, tree: o.tree, dir: o.dir, go: () => void this.jump(o.ref, o.path) })),
						};
					}
				: undefined,
			threadMode: store.threadMode ? () => store.threadMode!() : undefined,
			setThreadMode: store.setThreadMode ? (m) => store.setThreadMode!(m) : undefined,
			pickNodeLink: store.pickNodeLink ? (node, d) => store.pickNodeLink!(ref, node, d) : undefined,
			placesOf: store.places
				? (d) => {
						const out = new Map<MapNode, Place[]>();
						for (const [n, list] of store.places!(ref, d)) {
							out.set(
								n,
								list.map((p) => ({ ...p, go: p.same ? undefined : (path: number[] | null) => void this.jump(p.ref, path ?? p.path) })),
							);
						}
						return out;
					}
				: undefined,
			aroundOf: store.around
				? async (node, d) =>
						(await store.around!(ref, node, d)).map((r) => ({
							label: r.label,
							kind: r.kind,
							go: () => {
								if (r.href) return this.host.onOpenLink(r.href, true, ref);
								if (r.ref && r.path) void this.jump(r.ref, r.path);
							},
						}))
				: undefined,
			sameThought: store.sameThought ? (text, node, d) => store.sameThought!(ref, text, node, d) : undefined,
			canUp: () => this.canUp(),
			onUp: () => void this.up(),
			onHome: this.host.onHome
				? () =>
						void this.saveNow().then(() => this.host.onHome!(ref))
				: undefined,
			onAttach: store.attach
				? async () => {
						// карта должна лежать в заметке уже со всем, что в ней есть: «Влить» читает и меняет заметки
						await this.saveNow();
						const where = await store.attach!(ref, ed.map);
						if (where) this.renderEntrances();
						return where;
					}
				: undefined,
			mergeCheck: store.mergeCheck ? (t, node, d) => store.mergeCheck!(ref, t, node, d) : undefined,
			onMergePrepare: store.mergePrepare ? (t, node, d) => store.mergePrepare!(ref, t, node, d) : undefined,
			onMerged: store.merged
				? async (token, res, bid, path) => {
						const ok = await store.merged!(ref, token, res, bid, path);
						this.renderEntrances();
						return ok;
					}
				: undefined,
			onUndoMerge: store.unMerge ? (token) => store.unMerge!(token) : undefined,
			saveNow: () => this.saveNow(),
			embedOf: store.embedOf ? (t) => store.embedOf!(t, ref) : undefined,
			fillWindow: store.fillWindow ? (b, t) => store.fillWindow!(b, t, ref) : undefined,
			editEmbed: store.editWindow ? (b, t) => store.editWindow!(b, t, ref) : undefined,
			canEditEmbed: store.canEditWindow ? (b) => store.canEditWindow!(b) : undefined,
			toggleTask: store.toggleTask ? (t, line) => store.toggleTask!(t, line, ref) : undefined,
			onOpenEmbed: this.host.onOpenEmbed ? (t) => this.host.onOpenEmbed!(t, ref) : undefined,
			onOpenSheet: this.host.onOpenSheet ? (t) => this.host.onOpenSheet!(t, ref) : undefined,
			createSheet: store.createSheet ? () => store.createSheet!(ref) : undefined,
			sourceOf: store.sourceOf ? (l) => store.sourceOf!(l, ref) : undefined,
			pickSource: store.pickSource ? () => store.pickSource!(ref) : undefined,
			onOpenSource: this.host.onOpenSource ? (l, i) => this.host.onOpenSource!(l, i, ref) : undefined,
			onSourceAction: this.host.onSourceAction ? (a, l, i) => this.host.onSourceAction!(a, l, i, ref) : undefined,
			pickNote: store.pickNote ? () => store.pickNote!(ref) : undefined,
			createNote: store.createNote ? (name) => store.createNote!(ref, name) : undefined,
			pickImage: store.pickImage ? () => store.pickImage!(ref) : undefined,
			pickMap: store.pickMap ? () => store.pickMap!(ref) : undefined,
			createMap: store.createMap ? (name) => store.createMap!(ref, name) : undefined,
			linkOf: store.nodeLink
				? (node) => {
						const l = store.nodeLink!(ref, node);
						return l ? { label: l.label, go: () => void this.jump(l.ref, l.path) } : null;
					}
				: undefined,
			schemaView: store.schemaView ? () => store.schemaView!(ref) : undefined,
			saveSchemaView: store.saveSchemaView ? (v) => store.saveSchemaView!(ref, v) : undefined,
			camera: store.camera ? () => store.camera!(ref) : undefined,
			saveCamera: store.saveCamera ? (c) => store.saveCamera!(ref, c) : undefined,
			helpOnce: store.helpOnce ? (topic) => store.helpOnce!(topic) : undefined,
		};
		store.opened?.(ref);
		// схема (0.7.0) — свой вид правки над тем же списком
		ed = isPlaced(doc.kind) ? new SchemaEditor(this.parent, doc, host, opts) : new MapEditor(this.parent, doc, host, opts);
		this.editor = ed;
		ed.start();
		this.renderTrail();
		this.renderEntrances();
		this.host.onEditor?.(ed);
	}

	/** уходим из древа: дописать правку, запомнить выбор, записать сразу */
	private capture(frame: Frame<R>, ed: MapEditorLike) {
		ed.flush();
		frame.changes += ed.changes;
		ed.changes = 0;
		frame.doc = ed.committedDoc();
		frame.selectPath = ed.selectedPath();
		frame.camera = ed.viewCamera?.() ?? null;
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.dirty) {
			this.dirty = false;
			void this.write(frame, frame.doc);
		}
	}

	/** есть ли древо выше: путь над картой (по нему пришли или по нему пришли в прошлый раз) */
	canUp(): boolean {
		return this.frames.length > 1;
	}

	/** «Выше»: всегда по пути над картой — без выбора, чтобы не путаться */
	up() {
		if (this.frames.length > 1) {
			const prev = this.frames[this.frames.length - 2];
			return this.navigate(this.frames.slice(0, -1), prev.selectPath, "out", prev.camera ?? null);
		}
		return undefined;
	}

	/** все пути наверх, до деревьев, в которые никто не входит; круг — отмечен и дальше не идёт */
	private routesOf(ref: R): Route<R>[] {
		const out: Route<R>[] = [];
		const same = (a: R, b: R) => this.store.same(a, b);
		const dup = (steps: Entrance<R>[]) =>
			out.some((r) => r.steps.length === steps.length && r.steps.every((s, k) => same(s.ref, steps[k].ref)));
		const push = (steps: Entrance<R>[], loop: boolean) => {
			if (out.length < ROUTES_MAX && steps.length && !dup(steps)) out.push({ steps, loop });
		};
		const walk = (r: R, below: Entrance<R>[], seen: R[]) => {
			if (out.length >= ROUTES_MAX) return;
			const ups = this.store.entrances(r);
			if (!ups.length) return push(below, false);
			for (const e of ups) {
				if (out.length >= ROUTES_MAX) return;
				const steps = [e, ...below];
				if (seen.some((s) => same(s, e.ref))) push(steps, true);
				else if (steps.length >= ROUTE_DEPTH) push(steps, false);
				else walk(e.ref, steps, [...seen, e.ref]);
			}
		};
		walk(ref, [], [ref]);
		return out;
	}

	/** путь — деревьями (без последнего, текущего) */
	private framesOf(route: Route<R>): Frame<R>[] {
		return route.steps.map((s) => {
			const f = this.frame(s.ref, null);
			f.label = s.label;
			f.selectPath = s.path;
			f.via = s.via ?? [];
			return f;
		});
	}

	/** совпадает ли путь с тем, что над картой */
	private isShown(route: Route<R>): boolean {
		const up = this.frames.slice(0, -1);
		return up.length === route.steps.length && route.steps.every((s, k) => this.store.same(s.ref, up[k].ref));
	}

	/** связь с узлом другого древа: путь начинается заново с того древа */
	private jump(ref: R, path: number[]) {
		const cur = this.current;
		if (cur && this.store.same(cur.ref, ref)) return this.navigate([...this.frames], path);
		return this.navigate([this.frame(ref, null)], path, "in");
	}

	private async navigate(next: Frame<R>[], selectPath: number[] | null, arrive?: "in" | "out", camera: Camera | null = null) {
		if (this.busy || this.closed) return;
		const cur = this.current;
		const ed = this.editor;
		if (!cur || !ed) return;
		this.busy = true;
		try {
			this.capture(cur, ed);
			const target = next[next.length - 1];
			await this.saving;
			const doc = await this.store.load(target.ref);
			if (this.closed) return;
			if (!doc) {
				this.host.onError?.("карта в заметке не нашлась");
				return;
			}
			// пока читали заметку, могли ещё что-то поправить
			this.capture(cur, ed);
			this.frames = next;
			ed.destroy();
			this.editor = null;
			this.mount(target, doc, { selectPath, arrive, inTab: this.inTab, camera: camera ?? undefined });
		} catch (err) {
			console.error("Mappa: переход между деревьями", err);
			this.host.onError?.("не удалось открыть древо");
		} finally {
			this.busy = false;
		}
	}

	/** войти в древо за дверью */
	private async openDoor(target: string, node: MapNode) {
		const cur = this.current;
		const ed = this.editor;
		if (!cur || !ed || this.busy) return;
		const ref = this.store.door(target, cur.ref);
		if (!ref) {
			this.host.onOpenLink(target, true, cur.ref);
			return;
		}
		const doorPath = ed.map.pathOf(node);
		// это древо уже на пути — вернуться к нему, а не ходить по кругу
		const j = this.frames.findIndex((f) => this.store.same(f.ref, ref));
		if (j >= 0) return this.navigate(this.frames.slice(0, j + 1), this.frames[j].selectPath, "out", this.frames[j].camera ?? null);
		cur.via = viaOf(ed.map, doorPath);
		await this.navigate([...this.frames, this.frame(ref, null)], null, "in");
	}

	/** звено пути: древо или мысль в нём */
	private goTrail(i: number) {
		const t = this.trail[i];
		if (!t) return;
		const frames = this.frames.slice(0, t.frame + 1);
		// назад к древу — вылетом из двери, через которую ушли
		return this.navigate(frames, t.path ?? frames[t.frame].selectPath, t.path ? undefined : "out", t.path ? null : (frames[t.frame].camera ?? null));
	}

	/** другой путь из «+N»: подняться по нему в древо, из которого дверь ведёт сюда (выбрана дверь) */
	private goRoute(i: number) {
		const r = this.routes[i];
		if (!r) return;
		const frames = this.framesOf(r);
		const last = frames[frames.length - 1];
		return this.navigate(frames, last.selectPath, "out");
	}

	private renderTrail() {
		const items: TrailItem[] = [];
		this.trail = [];
		this.frames.slice(0, -1).forEach((f, i) => {
			items.push({ label: f.label, tree: true });
			this.trail.push({ frame: i, path: null });
			for (const v of f.via) {
				items.push({ label: v.label });
				this.trail.push({ frame: i, path: v.path });
			}
		});
		this.editor?.setTrail(items);
	}

	/** пути наверх: над картой — тот, по которому пришли (или пришли в прошлый раз), остальные — в «+N» */
	private renderEntrances() {
		const cur = this.current;
		if (!cur || !this.editor) return;
		const all = this.routesOf(cur.ref);
		let shown: Route<R> | null = null;
		// открыли древо прямо (с дашборда, из заметки): путь над ним — прошлый, а нет его — первый
		if (this.frames.length === 1 && all.length) {
			const last = this.store.lastParent?.(cur.ref) ?? null;
			const open = all.filter((r) => !r.loop);
			const pool = open.length ? open : all;
			const pick = (last && pool.find((r) => this.store.same(r.steps[r.steps.length - 1].ref, last))) || pool[0];
			// круг: само древо в начале пути не повторяем, путь помечен ↻
			const frames = this.framesOf(pick.loop ? { steps: pick.steps.slice(1), loop: true } : pick);
			if (pick.loop && frames.length) frames[0].label = `↻ ${frames[0].label}`;
			this.frames = [...frames, cur];
			shown = pick;
			this.renderTrail();
		}
		const prev = this.frames[this.frames.length - 2];
		if (prev) this.store.rememberParent?.(cur.ref, prev.ref);
		this.routes = all.filter((r) => r !== shown && !this.isShown(r) && !(r.loop && this.isShown({ steps: r.steps.slice(1), loop: true })));
		this.editor.setRoutes(
			this.routes.map((r) => ({ labels: r.steps.map((s) => s.label), loop: r.loop })),
			(i) => void this.goRoute(i),
		);
	}

	// ── запись ──

	private scheduleSave() {
		this.dirty = true;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			const cur = this.current;
			if (!this.dirty || !cur || !this.editor) return;
			this.dirty = false;
			void this.write(cur, this.editor.committedDoc());
		}, SAVE_DELAY);
	}

	/** записать сейчас и вернуть, получилось ли; записи идут друг за другом, в том порядке, в каком их попросили */
	private write(frame: Frame<R>, doc: MapDoc): Promise<boolean> {
		const run = this.saving.then(async () => {
			try {
				const r = await this.store.save(frame.ref, doc, frame.base);
				const ok = typeof r === "object" && r !== null ? r.ok : r !== false;
				if (ok) {
					// записанное — то, что знает правка: следующая запись сливается от него
					frame.base = serializeDoc(doc);
					// в заметке была правка снаружи — показать её, когда правку не перебьёшь
					if (typeof r === "object" && r?.merged && frame === this.current) this.reloadWhenIdle();
				}
				return ok;
			} catch (err) {
				console.error("Mappa: запись карты", err);
				this.host.onError?.("не удалось записать карту");
				return false;
			}
		});
		this.saving = run.then(() => undefined);
		return run;
	}

	/** записать карту прямо сейчас и дождаться записи; false — не записалась (или карты уже нет на экране) */
	saveNow(): Promise<boolean> {
		const cur = this.current;
		const ed = this.editor;
		if (this.closed || !cur || !ed) return Promise.resolve(false);
		ed.flush();
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		this.dirty = false;
		return this.write(cur, ed.committedDoc());
	}

	/** влить древо за дверью, что на этом пути открытой карты (дверь только что добавили из «Частью древа…») */
	async mergeAt(path: number[]): Promise<boolean> {
		// пока идёт переход между деревьями, редактор меняется: подождать, пока осядет
		for (let i = 0; i < 40 && this.busy && !this.closed; i++) await new Promise((r) => window.setTimeout(r, 50));
		if (this.closed || this.busy || !this.editor) return false;
		return this.editor.mergeAt(path);
	}

	/** древа, которое открыто сейчас, больше нет (влили в другое): пришли через дверь — назад в то древо, иначе закрыть окно
	 *  (вкладку, где древо было единственным, закрывает тот, кто его убрал) */
	dismiss() {
		if (this.frames.length > 1) void this.up();
		else this.host.onDone();
	}
}
