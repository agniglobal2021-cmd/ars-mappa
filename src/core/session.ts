// Правка во весь экран с переходами между деревьями. Дверь — мысль, за которой отдельное древо
// (заметка со своей картой): коснулся — оказался в нём, а путь над картой ведёт назад.
// Каждое изменение через ~⅓ секунды ложится в заметку своего древа.
// Модуль не знает про Obsidian: заметки читает и пишет SessionStore, R — его ссылка на карту.

import { BranchTask } from "./binding";
import { EditorOptions, MapEditor, TrailItem } from "./editor";
import { GraftResult } from "./graft";
import { plainText } from "./inline";
import { MapDoc, MapNode } from "./model";
import { DoorInfo, EmbedInfo } from "./render";

/** древо, из которого дверь ведёт сюда */
export interface Entrance<R> {
	ref: R;
	/** центр того древа */
	label: string;
	/** где в нём дверь */
	path: number[];
}

export interface SessionStore<R> {
	load(ref: R): Promise<MapDoc | null>;
	/** false — карта не записалась (молчание, как и void, значит «записалась») */
	save(ref: R, doc: MapDoc): Promise<boolean | void>;
	same(a: R, b: R): boolean;
	/** куда ведёт дверь; null — ссылка не на древо */
	door(target: string, from: R): R | null;
	doorInfo(target: string, from: R): DoorInfo | null;
	entrances(ref: R): Entrance<R>[];
	linkExists?(target: string, from: R): boolean;
	grow?(from: R, node: MapNode, doc: MapDoc): Promise<{ link: string; token: string } | null>;
	unGrow?(token: string): void;
	// ── привязка (0.6.0) ──
	newBlockId?(): string;
	taskCounts?(doc: MapDoc, from: R): Map<number, number>;
	taskFrom?(from: R, node: MapNode, doc: MapDoc, text: string): Promise<string | null>;
	branchTasks?(from: R, node: MapNode, doc: MapDoc): BranchTask[];
	doneTask?(task: BranchTask): Promise<void>;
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
	pickNote?(from: R): Promise<string | null>;
	createNote?(from: R, name: string): Promise<string | null>;
	pickImage?(from: R): Promise<string | null>;
}

export interface SessionHost<R> {
	onDone(): void;
	onShowText?(ref: R): void;
	onOpenLink(href: string, internal: boolean, from: R): void;
	/** на экране новый редактор (другое древо) */
	onEditor?(editor: MapEditor): void;
	/** «Картинкой»: сохранить PNG карты этого древа; вернуть, где он лежит */
	onSaveImage?(png: Uint8Array, title: string, ref: R): Promise<string | null>;
	onError?(message: string): void;
	/** открыть заметку с задачей (из списка задач ветки) */
	onOpenTask?(task: BranchTask): void;
	/** открыть то, что в окне на карте (заметку или картинку) */
	onOpenEmbed?(target: string, from: R): void;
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
	private entrances: Entrance<R>[] = [];
	editor: MapEditor | null = null;
	private timer: number | null = null;
	private dirty = false;
	private saving: Promise<void> = Promise.resolve();
	private busy = false;
	private closed = false;
	/** открыто во вкладке: «Готово» не нужно — и после перехода между деревьями тоже */
	private inTab = false;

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
		const cur = this.current;
		const ed = this.editor;
		if (cur && ed) this.capture(cur, ed);
		ed?.destroy();
		this.editor = null;
		return this.saving;
	}

	/** заметку древа поменяли снаружи (синхронизация с другого устройства) — перечитать, выбор на месте */
	reload(): Promise<void> | void {
		const cur = this.current;
		if (!cur || !this.editor || this.busy || this.closed) return;
		return this.navigate([...this.frames], this.editor.selectedPath() ?? cur.selectPath);
	}

	/** открыть текущее древо на этой мысли (нашлась поиском на дашборде) */
	showAt(path: number[]): Promise<void> | void {
		if (!this.current || !this.editor || this.busy || this.closed) return;
		return this.navigate([...this.frames], path);
	}

	/** заметки изменились: входы — пересчитать; doors — двери могли появиться или исчезнуть; tasks — задачи */
	refresh(doors = true, tasks = false) {
		if (this.closed || this.busy) return;
		if (doors) this.editor?.refreshDoors();
		if (tasks) this.editor?.refreshTasks();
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
		return { ref, label: doc ? labelOf(doc) : "Карта", selectPath: null, via: [], changes: 0, doc };
	}

	/** мысль под узлом открытого древа (дверь из «Частью древа…»): в заметку ляжет со своей записью */
	appendChild(match: (ref: R) => boolean, path: number[], text: string): number[] | null {
		if (!this.shows(match) || this.busy) return null;
		return this.editor!.appendChildText(path, text);
	}

	private mount(frame: Frame<R>, doc: MapDoc, opts: EditorOptions) {
		this.entrances = [];
		frame.doc = doc;
		frame.label = labelOf(doc);
		const ref = frame.ref;
		const store = this.store;
		const ed = new MapEditor(
			this.parent,
			doc,
			{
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
				newBlockId: store.newBlockId ? () => store.newBlockId!() : undefined,
				taskCounts: store.taskCounts ? (d) => store.taskCounts!(d, ref) : undefined,
				onTaskFrom: store.taskFrom ? (node, d, text) => store.taskFrom!(ref, node, d, text) : undefined,
				branchTasks: store.branchTasks ? (node, d) => store.branchTasks!(ref, node, d) : undefined,
				onDoneTask: store.doneTask ? (t) => store.doneTask!(t) : undefined,
				onOpenTask: this.host.onOpenTask ? (t) => this.host.onOpenTask!(t) : undefined,
				onCopyLink: store.copyLink ? (node, d) => store.copyLink!(ref, node, d) : undefined,
				doorDoc: store.doorDoc ? (t) => store.doorDoc!(t, ref) : undefined,
				canUp: () => this.canUp(),
				onUp: () => void this.up(),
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
				onOpenEmbed: this.host.onOpenEmbed ? (t) => this.host.onOpenEmbed!(t, ref) : undefined,
				pickNote: store.pickNote ? () => store.pickNote!(ref) : undefined,
				createNote: store.createNote ? (name) => store.createNote!(ref, name) : undefined,
				pickImage: store.pickImage ? () => store.pickImage!(ref) : undefined,
				linkOf: store.nodeLink
					? (node) => {
							const l = store.nodeLink!(ref, node);
							return l ? { label: l.label, go: () => void this.jump(l.ref, l.path) } : null;
						}
					: undefined,
			},
			opts,
		);
		this.editor = ed;
		ed.start();
		this.renderTrail();
		this.renderEntrances();
		this.host.onEditor?.(ed);
	}

	/** уходим из древа: дописать правку, запомнить выбор, записать сразу */
	private capture(frame: Frame<R>, ed: MapEditor) {
		ed.flush();
		frame.changes += ed.changes;
		ed.changes = 0;
		frame.doc = ed.committedDoc();
		frame.selectPath = ed.selectedPath();
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.dirty) {
			this.dirty = false;
			void this.write(frame.ref, frame.doc);
		}
	}

	/** есть ли древо выше: откуда пришли или куда это древо входит дверью */
	canUp(): boolean {
		return this.frames.length > 1 || this.entrances.length > 0;
	}

	/** «Выше» */
	up() {
		if (this.frames.length > 1) {
			const prev = this.frames[this.frames.length - 2];
			return this.navigate(this.frames.slice(0, -1), prev.selectPath, "out");
		}
		if (this.entrances.length) return this.goEntrance(0);
		return undefined;
	}

	/** связь с узлом другого древа: путь начинается заново с того древа */
	private jump(ref: R, path: number[]) {
		const cur = this.current;
		if (cur && this.store.same(cur.ref, ref)) return this.navigate([...this.frames], path);
		return this.navigate([this.frame(ref, null)], path, "in");
	}

	private async navigate(next: Frame<R>[], selectPath: number[] | null, arrive?: "in" | "out") {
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
			this.mount(target, doc, { selectPath, arrive, inTab: this.inTab });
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
		if (j >= 0) return this.navigate(this.frames.slice(0, j + 1), this.frames[j].selectPath, "out");
		cur.via = viaOf(ed.map, doorPath);
		await this.navigate([...this.frames, this.frame(ref, null)], null, "in");
	}

	/** звено пути: древо или мысль в нём */
	private goTrail(i: number) {
		const t = this.trail[i];
		if (!t) return;
		const frames = this.frames.slice(0, t.frame + 1);
		// назад к древу — вылетом из двери, через которую ушли
		return this.navigate(frames, t.path ?? frames[t.frame].selectPath, t.path ? undefined : "out");
	}

	/** древо, из которого ведёт дверь сюда: путь начинается заново с него, выбрана дверь */
	private goEntrance(i: number) {
		const e = this.entrances[i];
		if (!e) return;
		return this.navigate([this.frame(e.ref, null)], e.path, "out");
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

	private renderEntrances() {
		const cur = this.current;
		if (!cur || !this.editor) return;
		const prev = this.frames[this.frames.length - 2];
		this.entrances = this.store.entrances(cur.ref).filter((e) => !(prev && this.store.same(e.ref, prev.ref)));
		this.editor.setEntrances(
			prev ? "Ещё входит в" : "Входит в",
			this.entrances.map((e) => e.label),
			(i) => void this.goEntrance(i),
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
			void this.write(cur.ref, this.editor.committedDoc());
		}, SAVE_DELAY);
	}

	/** записать сейчас и вернуть, получилось ли; записи идут друг за другом, в том порядке, в каком их попросили */
	private write(ref: R, doc: MapDoc): Promise<boolean> {
		const run = this.saving.then(async () => {
			try {
				return (await this.store.save(ref, doc)) !== false;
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
		return this.write(cur.ref, ed.committedDoc());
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
