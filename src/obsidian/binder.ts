// Привязка (0.6.0): строки, абзацы и заметки ссылаются на узлы карт блок-ссылкой `[[Карта#^id|Бокс]]`.
// Здесь всё, что про хранилище: id узлов, «Задача отсюда» в ежедневную заметку, счётчики и задачи веток,
// окно «Привязать к…», плашки пути и переписывание ссылок, когда узел уехал в другую карту.
//
// Узел находится по id, а не по имени файла: id уникален во всём хранилище, указатель знает, где он.
// Поэтому плашки и счётчики не ломаются, даже если ссылка в тексте устарела. А чтобы ссылка оставалась
// верной и без плагина, «В древо» сразу переписывает ссылки на переехавшие узлы (и обратно при отмене);
// для остального — команда «Починить ссылки на узлы».

import { App, Editor, MarkdownView, Notice, SuggestModal, TFile, getLinkpath, moment, normalizePath } from "obsidian";
import {
	BranchTask,
	appendBlockId,
	branchCounts,
	insertTask,
	linkLabel,
	newBlockId,
	nodeLink,
	pathLabel,
	rewriteBlockLinks,
	setTaskStatus,
	taskLine,
	boundTasks,
} from "../core/binding";
import { IndexedMap, IndexedNode } from "../core/catalog";
import { plainText } from "../core/inline";
import { MapDoc, MapNode } from "../core/model";
import { findMapBlocks, parseList, splitLines, headingAbove } from "../core/parse";
import type MappaPlugin from "../main";
import { NodeHit } from "./mapIndex";
import { MapTarget } from "./target";

/** ежедневные заметки — как в ТЗ, если в настройках Obsidian ничего не сказано */
const DAILY_DEFAULT = { folder: "04 Personal/Daily Notes", format: "DD MMMM YYYY", template: "06 Other/Templates/Шаблон ежедневной заметки" };

const RECENT_LIMIT = 15;

export class Binder {
	constructor(private readonly plugin: MappaPlugin) {}

	private get app(): App {
		return this.plugin.app;
	}

	// ── id ──

	/** свободный id: нет ни в указателе, ни в открытых картах */
	newId(): string {
		const open = new Set<string>();
		for (const s of this.plugin.sessions) {
			const doc = s.editor?.map;
			if (doc) for (const n of doc.walk()) if (n.bid) open.add(n.bid);
		}
		return newBlockId((id) => open.has(id) || this.plugin.index.hasId(id));
	}

	/** узлу карты — id (если ещё нет): в открытой карте — через неё, иначе одной строкой в заметке */
	async ensureId(mapPath: string, mapIndex: number, path: number[]): Promise<string | null> {
		const file = this.app.vault.getAbstractFileByPath(mapPath);
		if (!(file instanceof TFile)) return null;
		const match = (r: MapTarget) => r.file?.path === mapPath && r.index === mapIndex;
		for (const s of this.plugin.sessions) {
			if (!s.shows(match)) continue;
			const node = s.editor?.map.byPath(path);
			if (node?.bid) return node.bid;
			const got = s.assignBlockId(match, path, this.newId());
			if (got) return got;
		}
		const target = new MapTarget(this.app, file, mapIndex);
		const text = await target.read();
		if (text === null) return null;
		const lines = splitLines(text);
		const block = findMapBlocks(lines)[mapIndex];
		if (!block) return null;
		const body = lines.slice(block.startLine, block.endLine + 1);
		const doc = parseList(body, { title: headingAbove(lines, block.markerLine) || file.basename, defaultUseTab: this.plugin.useTabs() });
		const node = doc.byPath(path);
		if (!node || (node.isRoot && doc.virtual) || node.srcLine < 0) return null;
		if (node.bid) return node.bid;
		const bid = this.newId();
		body[node.srcLine] = appendBlockId(body[node.srcLine], bid);
		if (!(await target.write(body))) return null;
		await this.plugin.index.update(file);
		return bid;
	}

	// ── ссылки ──

	/** как сослаться на заметку-карту из заметки sourcePath */
	linktext(mapFile: TFile, sourcePath: string): string {
		return this.app.metadataCache.fileToLinktext(mapFile, sourcePath, true);
	}

	/** куда ведёт блок-ссылка: узел по id (сначала — в заметке, на которую она указывает) */
	resolve(target: string, id: string, sourcePath: string): NodeHit | null {
		const linkpath = getLinkpath(target);
		const file = linkpath ? this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath) : null;
		return this.plugin.index.findNode(id, file?.path ?? (linkpath ? undefined : sourcePath));
	}

	/** плашка: «Противостояние › Бокс», подсказка — весь путь и карта */
	pill(hit: NodeHit): { label: string; title: string } {
		const chain = hit.node.chain;
		return { label: pathLabel(chain), title: `${chain.join(" › ")} · карта «${hit.map.title}» — открыть на этом узле` };
	}

	/** открыть карту на узле */
	async openNode(hit: NodeHit) {
		const file = this.app.vault.getAbstractFileByPath(hit.map.path);
		if (!(file instanceof TFile)) return;
		if (hit.map.standalone && hit.map.index === 0) await this.plugin.openMapTab(file, hit.node.path);
		else await this.plugin.openMap(file, hit.map.index, { selectPath: hit.node.path });
	}

	/** узел из правки (файл карты, документ, узел) → ссылка из заметки sourcePath */
	linkFromDoc(mapFile: TFile, doc: MapDoc, node: MapNode, sourcePath: string): string | null {
		if (!node.bid) return null;
		const label = plainText(node.isRoot && doc.virtual ? doc.title : node.text);
		return nodeLink(this.linktext(mapFile, sourcePath), node.bid, label);
	}

	/** переписать ссылки на эти id так, чтобы они вели в dest (узлы уехали туда) */
	async relink(ids: Set<string>, dest: TFile): Promise<number> {
		if (!ids.size) return 0;
		let total = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.path === dest.path) continue;
			const text = await this.app.vault.cachedRead(f);
			if (!text.includes("#^") || ![...ids].some((id) => text.includes(`^${id}`))) continue;
			await this.app.vault.process(f, (data) => {
				const res = rewriteBlockLinks(data, (target, id) => {
					if (!ids.has(id)) return null;
					const now = target ? this.app.metadataCache.getFirstLinkpathDest(getLinkpath(target), f.path) : f;
					return now?.path === dest.path ? null : this.linktext(dest, f.path);
				});
				total += res.count;
				return res.text;
			});
		}
		return total;
	}

	/** «Починить ссылки на узлы»: ссылка ведёт не в ту заметку, а узел с этим id есть ровно в одной — поправить */
	async repairLinks(): Promise<number> {
		await this.plugin.index.ready;
		let total = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			const text = await this.app.vault.cachedRead(f);
			if (!text.includes("#^")) continue;
			await this.app.vault.process(f, (data) => {
				const res = rewriteBlockLinks(data, (target, id) => {
					const hit = this.plugin.index.findNode(id);
					if (!hit) return null;
					const now = target ? this.app.metadataCache.getFirstLinkpathDest(getLinkpath(target), f.path) : f;
					if (now && this.plugin.index.idsIn(now.path).has(id)) return null;
					const dest = this.app.vault.getAbstractFileByPath(hit.map.path);
					return dest instanceof TFile ? this.linktext(dest, f.path) : null;
				});
				total += res.count;
				return res.text;
			});
		}
		return total;
	}

	// ── задачи ──

	/** ключи открытых задач узла: по его id; у двери — и задачи древа за ней */
	private directKeys(node: MapNode, sourcePath: string): string[] {
		const keys: string[] = [];
		const add = (id: string) => {
			for (const h of this.plugin.index.tasksOf(id)) keys.push(`${h.path}:${h.task.line}`);
		};
		if (node.bid) add(node.bid);
		const door = !node.isRoot ? this.doorMap(node, sourcePath) : null;
		if (door) for (const n of door.nodes) if (n.bid) add(n.bid);
		return keys;
	}

	/** древо за дверью (первая карта заметки по ссылке в тексте мысли) */
	private doorMap(node: MapNode, sourcePath: string): IndexedMap | null {
		const m = /\[\[([^\]|#]+)(#)?/.exec(node.text);
		if (!m || m[2]) return null;
		const file = this.plugin.index.resolveMapFile(m[1], sourcePath);
		return file ? (this.plugin.index.mapsOf(file.path)[0] ?? null) : null;
	}

	/** счётчики открытых задач по веткам */
	taskCounts(doc: MapDoc, sourcePath: string): Map<number, number> {
		return branchCounts(doc, (n) => this.directKeys(n, sourcePath));
	}

	/** открытые задачи ветки, по заметкам */
	branchTasks(doc: MapDoc, node: MapNode, sourcePath: string): BranchTask[] {
		const out = new Map<string, BranchTask>();
		const visit = (n: MapNode) => {
			const ids: string[] = [];
			if (n.bid) ids.push(n.bid);
			const door = !n.isRoot ? this.doorMap(n, sourcePath) : null;
			if (door) for (const x of door.nodes) if (x.bid) ids.push(x.bid);
			for (const id of ids) {
				for (const h of this.plugin.index.tasksOf(id)) {
					const key = `${h.path}:${h.task.line}`;
					if (out.has(key)) continue;
					const hit = this.plugin.index.findNode(id);
					const f = this.app.vault.getAbstractFileByPath(h.path);
					out.set(key, {
						file: h.path,
						line: h.task.line,
						text: h.task.text,
						where: f instanceof TFile ? f.basename : h.path,
						node: hit ? pathLabel(hit.node.chain) : plainText(n.text),
					});
				}
			}
			for (const c of n.children) visit(c);
		};
		visit(node);
		// свежие ежедневные заметки — сверху
		return [...out.values()].sort((a, b) => this.mtime(b.file) - this.mtime(a.file) || a.line - b.line);
	}

	private mtime(path: string): number {
		const f = this.app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? f.stat.mtime : 0;
	}

	/** отметить задачу сделанной — та же строка, если она на месте; иначе — по тексту */
	async doneTask(t: BranchTask) {
		const f = this.app.vault.getAbstractFileByPath(t.file);
		if (!(f instanceof TFile)) return;
		let ok = false;
		await this.app.vault.process(f, (data) => {
			const tasks = boundTasks(data);
			const same = tasks.find((x) => x.line === t.line && x.text === t.text) ?? tasks.find((x) => x.text === t.text);
			const next = same ? setTaskStatus(data, same.line, true) : null;
			ok = next !== null;
			return next ?? data;
		});
		if (!ok) new Notice("Mappa: задача в заметке не нашлась — её уже поменяли");
		await this.plugin.index.update(f);
	}

	/** открыть заметку с задачей на её строке */
	async openTask(t: BranchTask) {
		const f = this.app.vault.getAbstractFileByPath(t.file);
		if (!(f instanceof TFile)) return;
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(f, { active: true, eState: { line: t.line } });
		const view = leaf.view;
		if (view instanceof MarkdownView && view.getMode() === "source") view.editor.setCursor({ line: t.line, ch: view.editor.getLine(t.line)?.length ?? 0 });
	}

	/** ежедневная заметка на сегодня: путь, имя и шаблон — из настроек Obsidian «Ежедневные заметки» */
	private daily(): { path: string; name: string; folder: string; template: string } {
		const internal = (this.app as unknown as { internalPlugins?: { getPluginById?: (id: string) => { instance?: { options?: Record<string, string> } } | null } }).internalPlugins;
		const opts = internal?.getPluginById?.("daily-notes")?.instance?.options ?? {};
		const folder = (opts.folder || DAILY_DEFAULT.folder).trim().replace(/^\/+|\/+$/g, "");
		const format = (opts.format || DAILY_DEFAULT.format).trim();
		const template = (opts.template || DAILY_DEFAULT.template).trim();
		const name = moment().format(format);
		return { path: normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`), name, folder, template };
	}

	/** «Задача отсюда»: строка `- [ ] текст [[Карта#^id|Бокс]]` в сегодняшнюю ежедневную заметку */
	async taskFrom(mapFile: TFile | null, doc: MapDoc, node: MapNode, text: string): Promise<string | null> {
		if (!mapFile || !node.bid) return null;
		const d = this.daily();
		const link = this.linkFromDoc(mapFile, doc, node, d.path);
		if (!link) return null;
		const line = taskLine(text, link);
		try {
			const existing = this.app.vault.getAbstractFileByPath(d.path);
			let file: TFile;
			if (existing instanceof TFile) {
				await this.app.vault.process(existing, (data) => insertTask(data, line));
				file = existing;
			} else {
				await this.plugin.ensureFolder(d.folder);
				// новая ежедневная заметка — по шаблону, сразу с задачей: Templater обработает её целиком
				file = await this.app.vault.create(d.path, insertTask(await this.templateText(d.template, d.name), line));
			}
			this.remember(node.bid);
			await this.plugin.index.update(file);
			return d.name;
		} catch (err) {
			console.error("Mappa: задача отсюда", err);
			return null;
		}
	}

	private async templateText(template: string, title: string): Promise<string> {
		if (!template) return "";
		const path = normalizePath(template.endsWith(".md") ? template : `${template}.md`);
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return "";
		const raw = await this.app.vault.read(f);
		// подстановки, как у ежедневных заметок Obsidian
		return raw
			.replace(/{{\s*title\s*}}/gi, title)
			.replace(/{{\s*date\s*(?::\s*([^}]+?))?\s*}}/gi, (_a, fmt?: string) => moment().format(fmt?.trim() || "YYYY-MM-DD"))
			.replace(/{{\s*time\s*(?::\s*([^}]+?))?\s*}}/gi, (_a, fmt?: string) => moment().format(fmt?.trim() || "HH:mm"));
	}

	/** «Скопировать ссылку» на узел */
	async copyLink(mapFile: TFile | null, doc: MapDoc, node: MapNode): Promise<string | null> {
		if (!mapFile) return null;
		const link = this.linkFromDoc(mapFile, doc, node, "");
		if (!link) return null;
		try {
			await navigator.clipboard.writeText(link);
		} catch {
			return null;
		}
		if (node.bid) this.remember(node.bid);
		return link;
	}

	// ── «Привязать к…» ──

	/** недавние узлы — сверху в окне выбора */
	remember(bid: string) {
		const list = this.plugin.settings.recent.filter((x) => x !== bid);
		list.unshift(bid);
		this.plugin.settings.recent = list.slice(0, RECENT_LIMIT);
		void this.plugin.saveSettings();
	}

	/** узлы всех карт для окна выбора */
	choices(): NodeHit[] {
		const out: NodeHit[] = [];
		for (const m of this.plugin.index.all()) {
			if (this.plugin.isDashboardPath(m.path)) continue;
			for (const n of m.nodes) out.push({ map: m, node: n });
		}
		return out;
	}

	/** узел выбран: поставить ему id и вернуть ссылку из заметки sourcePath */
	async linkTo(hit: NodeHit, sourcePath: string): Promise<string | null> {
		const bid = hit.node.bid ?? (await this.ensureId(hit.map.path, hit.map.index, hit.node.path));
		const file = this.app.vault.getAbstractFileByPath(hit.map.path);
		if (!bid || !(file instanceof TFile)) {
			new Notice("Mappa: узел не нашёлся — карту поменяли. Попробуй ещё раз.");
			return null;
		}
		this.remember(bid);
		return nodeLink(this.linktext(file, sourcePath), bid, hit.node.chain[hit.node.chain.length - 1] ?? "");
	}

	/** «Привязать к…» из заметки: ссылка на узел — в конец строки под курсором */
	pickForLine(editor: Editor, file: TFile) {
		const line = editor.getCursor().line;
		new NodePicker(this.plugin, async (hit) => {
			const link = await this.linkTo(hit, file.path);
			if (!link) return;
			const text = editor.getLine(line) ?? "";
			// свой блок-id строки остаётся последним
			const own = /[ \t]+\^[A-Za-z0-9-]+[ \t]*$/.exec(text);
			const at = own ? own.index : text.replace(/[ \t]+$/, "").length;
			const before = text.slice(0, at);
			const insert = before.trim() ? ` ${link}` : link;
			editor.replaceRange(insert, { line, ch: at }, { line, ch: own ? at : text.length });
			new Notice(`Привязано: ${linkLabel(hit.node.chain.slice(-2).join(" › "))}`);
		}).open();
	}

	/** «Привязать заметку к…»: свойство `карта` (первая ссылка — главный узел) */
	pickForNote(file: TFile) {
		new NodePicker(this.plugin, async (hit) => {
			const link = await this.linkTo(hit, file.path);
			if (!link) return;
			await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				const cur = fm["карта"];
				if (cur === undefined || cur === null || cur === "") fm["карта"] = link;
				else if (Array.isArray(cur)) {
					if (!cur.includes(link)) cur.push(link);
				} else if (cur !== link) fm["карта"] = [cur, link];
			});
			new Notice(`Заметка привязана: ${hit.node.chain.slice(-2).join(" › ")}`);
		}).open();
	}
}

/** строка окна: «Бокс · Противостояние · карта Путь» */
export function choiceLine(hit: NodeHit): { name: string; rest: string } {
	const chain = hit.node.chain;
	const name = chain[chain.length - 1] ?? "…";
	const parts: string[] = [];
	if (chain.length > 2) parts.push(chain[chain.length - 2]);
	parts.push(`карта ${hit.map.title}`);
	return { name, rest: parts.join(" · ") };
}

/** окно «Привязать к…»: поиск по узлам всех карт, недавние сверху */
export class NodePicker extends SuggestModal<NodeHit> {
	/** своё — в одном поле: имена не должны совпасть со служебными у окна Obsidian */
	private readonly mappa: { plugin: MappaPlugin; onPick: (hit: NodeHit) => void | Promise<void>; all: NodeHit[]; picked: boolean; onCancel?: () => void };

	constructor(
		plugin: MappaPlugin,
		onPick: (hit: NodeHit) => void | Promise<void>,
		o: { placeholder?: string; filter?: (hit: NodeHit) => boolean; onCancel?: () => void } = {},
	) {
		super(plugin.app);
		const all = plugin.binder.choices();
		this.mappa = { plugin, onPick, all: o.filter ? all.filter(o.filter) : all, picked: false, onCancel: o.onCancel };
		this.setPlaceholder(o.placeholder ?? "Привязать к… — узел любой карты");
		this.setInstructions([
			{ command: "касание", purpose: "привязать" },
			{ command: "сверху", purpose: "недавние" },
		]);
		this.modalEl.addClass("mappa-picker");
		this.limit = 80;
	}

	getSuggestions(query: string): NodeHit[] {
		const all = this.mappa.all;
		const recent = this.mappa.plugin.settings.recent;
		const rank = (h: NodeHit) => {
			const i = h.node.bid ? recent.indexOf(h.node.bid) : -1;
			return i < 0 ? 1000 : i;
		};
		const q = query.trim().toLowerCase().replace(/ё/g, "е");
		if (!q) return [...all].sort((a, b) => rank(a) - rank(b));
		const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
		const scored: { h: NodeHit; s: number }[] = [];
		for (const h of all) {
			const name = norm(h.node.chain[h.node.chain.length - 1] ?? "");
			const path = norm(h.node.chain.join(" ") + " " + h.map.title);
			let s: number;
			if (name.startsWith(q)) s = 0;
			else if (name.includes(q)) s = 1;
			else if (q.split(/\s+/).every((w) => path.includes(w))) s = 2;
			else continue;
			scored.push({ h, s });
		}
		return scored.sort((a, b) => a.s - b.s || rank(a.h) - rank(b.h)).map((x) => x.h);
	}

	renderSuggestion(hit: NodeHit, el: HTMLElement) {
		const { name, rest } = choiceLine(hit);
		el.addClass("mappa-picker-item");
		el.createSpan({ cls: "mappa-picker-name", text: name });
		el.createSpan({ cls: "mappa-picker-rest", text: ` · ${rest}` });
		if (hit.node.bid && this.mappa.plugin.settings.recent.includes(hit.node.bid)) el.addClass("is-recent");
	}

	onClose() {
		// Obsidian сначала закрывает окно, потом сообщает выбор — «отмена» только если выбора так и не было
		window.setTimeout(() => {
			if (!this.mappa.picked) this.mappa.onCancel?.();
		}, 0);
	}

	onChooseSuggestion(hit: NodeHit) {
		this.mappa.picked = true;
		void Promise.resolve(this.mappa.onPick(hit)).catch((err) => this.mappa.plugin.reportError("привязка не удалась", err));
	}
}

export type { IndexedNode };
