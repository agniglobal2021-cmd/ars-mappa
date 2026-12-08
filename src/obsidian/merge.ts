// «Влить» (0.6.2): всё, что про хранилище. Саму карту сливает редактор (core/graft.ts); здесь — проверки
// до слияния, ссылки на переехавшие узлы и на саму заметку, корзина и возврат из корзины при отмене.
//
// Порядок такой, чтобы при любом сбое ничего не пропало: редактор записывает родительскую карту уже со всем
// влитым, и только потом здесь перенаправляются ссылки, а заметка древа уходит в корзину Obsidian.
// Сбой после записи — дубль (ветки есть и в карте, и в заметке), но не потеря. Отмена возвращает заметку
// из текста, который запомнен в момент слияния, и ссылки — слово в слово по записи.

import { App, MarkdownView, Modal, Notice, TFile, WorkspaceLeaf, getLinkpath } from "obsidian";
import { nodeLink, rewriteBlockRefs } from "../core/binding";
import { indexText } from "../core/catalog";
import { GraftResult } from "../core/graft";
import { linkDisplay, rewriteWikilinks, wikilinksOf } from "../core/inline";
import { MapDoc, MapNode, isPlaced, kindName } from "../core/model";
import { parseMapAt } from "../core/parse";
import type MappaPlugin from "../main";
import { MapView } from "./mapView";
import { freePath } from "./modal";
import { MapTarget } from "./target";

/** что запомнено про слияние: по этому отмена возвращает всё как было */
interface MergeRecord {
	/** заметка вложенного древа: где лежала и что в ней было */
	nestedPath: string;
	nestedText: string;
	/** id узлов, ссылки на которые переписаны с вложенной заметки на родительскую */
	moved: string[];
	/** что переписано точно (как было → как стало): отмена возвращает слово в слово */
	rewrites: { path: string; pairs: { from: string; to: string }[] }[];
	/** слияние дошло до конца: заметка ушла в корзину */
	done: boolean;
}

export class Merger {
	private readonly records = new Map<string, MergeRecord>();

	constructor(private readonly plugin: MappaPlugin) {}

	private get app(): App {
		return this.plugin.app;
	}

	// ── проверки ──

	/** заметка — только карта (и свойства), и древо не ведёт обратно сюда */
	private checkTree(nested: TFile, parentPath: string): string | null {
		const maps = this.plugin.index.mapsOf(nested.path);
		const placed = maps.find((m) => isPlaced(m.kind));
		if (placed) return `«${nested.basename}» — ${kindName(placed.kind).toLowerCase()}: её узлы стоят на своих местах, ветками древа они не станут. Влить нельзя`;
		const host = this.plugin.index.mapsOf(parentPath).find((m) => isPlaced(m.kind));
		if (host) return `Это ${kindName(host.kind).toLowerCase()}: древо в неё не вливается — оно остаётся за дверью`;
		if (maps.length !== 1 || !maps[0].standalone) return `В заметке «${nested.basename}» кроме карты есть другой текст — влить нельзя, чтобы его не потерять`;
		if (this.plugin.treesBelow(nested.path).has(parentPath)) return `Древо «${nested.basename}» само ведёт дверью в эту карту — влить нельзя: вышел бы круг`;
		return null;
	}

	/** из каких карт ведут двери в это древо, кроме этой карты */
	private otherDoors(nested: TFile, here: { path: string; index: number } | null): string[] {
		const out: string[] = [];
		for (const e of this.plugin.index.entrances(nested.path)) {
			if (here && e.map.path === here.path && e.map.index === here.index) continue;
			const title = `«${e.map.title}»`;
			if (!out.includes(title)) out.push(title);
		}
		return out;
	}

	private doorsMessage(nested: TFile, from: string[]): string {
		return `В древо «${nested.basename}» ведут и другие двери — из ${from.join(", ")}. Сперва уберите их: иначе они останутся ни с чем`;
	}

	/** почему древо за дверью влить нельзя; null — можно */
	check(from: MapTarget, target: string, node: MapNode, doc: MapDoc): string | null {
		const parent = from.file;
		if (!parent) return "Сначала карта должна записаться в заметку";
		const nested = this.plugin.index.resolveMapFile(target, parent.path);
		if (!nested) return "Древо за этой дверью не нашлось";
		const why = this.checkTree(nested, parent.path);
		if (why) return why;
		const doors = this.otherDoors(nested, { path: parent.path, index: from.index });
		// другие двери в это древо — в этой же карте (в указателе они под одной записью с дверью, которую вливаем)
		let more = 0;
		for (const n of doc.walk()) {
			if (n === node) continue;
			if (wikilinksOf(n.text).some((l) => this.plugin.index.resolveMapFile(l.target, parent.path)?.path === nested.path)) more++;
		}
		if (more) doors.push(`этой же карты (ещё ${more})`);
		return doors.length ? this.doorsMessage(nested, doors) : null;
	}

	/** «Частью древа…» → «Влить»: можно ли влить это древо в карту с узлом, который выбрали */
	checkAttach(nested: TFile, parentPath: string): string | null {
		const why = this.checkTree(nested, parentPath);
		if (why) return why;
		const doors = this.otherDoors(nested, null);
		return doors.length ? this.doorsMessage(nested, doors) : null;
	}

	// ── подготовка ──

	/** свежее древо из хранилища (а не из указателя): вливается то, что на самом деле лежит в заметке */
	async prepare(from: MapTarget, target: string, node: MapNode, doc: MapDoc): Promise<{ doc: MapDoc; token: string } | { error: string }> {
		const why = this.check(from, target, node, doc);
		if (why) return { error: why };
		const parent = from.file;
		const nested = parent ? this.plugin.index.resolveMapFile(target, parent.path) : null;
		if (!parent || !nested) return { error: "Древо за этой дверью не нашлось" };
		// то, что правят в открытых окнах, — в заметку прямо сейчас: вливается то, что человек видит
		for (const s of this.plugin.sessions) if (s.shows((r) => r.file?.path === nested.path)) await s.saveNow();
		const text = await new MapTarget(this.app, nested, 0).read();
		if (text === null) return { error: `Заметка «${nested.basename}» не прочиталась` };
		const fresh = indexText(nested.path, nested.basename, text, this.plugin.useTabs());
		if (fresh.length !== 1 || !fresh[0].standalone) return { error: `В заметке «${nested.basename}» кроме карты есть другой текст — влить нельзя, чтобы его не потерять` };
		const parsed = parseMapAt(text, 0, { fallbackTitle: nested.basename, defaultUseTab: this.plugin.useTabs() });
		if (!parsed) return { error: `В заметке «${nested.basename}» карта не нашлась` };
		// мысли древа, что ссылались друг на друга по имени заметки, теперь в одной заметке: [[Древо#^id]] → [[#^id]]
		for (const n of parsed.doc.walk()) {
			if (!n.text.includes("#^")) continue;
			n.text = rewriteBlockRefs(n.text, (target) => (target && this.app.metadataCache.getFirstLinkpathDest(getLinkpath(target), nested.path)?.path === nested.path ? { target: "" } : null)).text;
		}
		this.records.set(nested.path, { nestedPath: nested.path, nestedText: text, moved: [], rewrites: [], done: false });
		return { doc: parsed.doc, token: nested.path };
	}

	// ── слияние состоялось: карта записана ──

	/** родительская карта со всем влитым уже в заметке: перенаправить ссылки, заметку древа — в корзину */
	async finish(from: MapTarget, token: string, res: GraftResult, doorBid: string | null, doorPath: number[]): Promise<boolean> {
		const rec = this.records.get(token);
		const parent = from.file;
		const nested = this.app.vault.getAbstractFileByPath(token);
		if (!rec || !parent || !(nested instanceof TFile)) return false;
		let links = 0;
		try {
			// id узлов уехали вместе с ветками: ссылки на них — в родительскую заметку
			await this.plugin.index.update(parent);
			if (res.moved.size) {
				rec.moved = [...res.moved];
				links += await this.plugin.binder.relink(res.moved, parent);
			}
			if (res.renamed.size) links += await this.renameIds(rec, parent, res.renamed);
			// обычные ссылки [[древо]] из других заметок — на карточку: [[Карта#^id|древо]]
			const plain = await this.plainLinkFiles(nested);
			if (plain.length) {
				const bid = doorBid ?? (await this.plugin.binder.ensureId(parent.path, from.index, doorPath));
				if (bid) {
					for (const s of this.plugin.sessions) if (s.shows((r) => r.file?.path === parent.path && r.index === from.index)) await s.saveNow();
					links += await this.rewritePlain(rec, nested, parent, bid, plain);
				} else new Notice(`Mappa: не удалось поставить id карточке — ссылки на «${nested.basename}» в других заметках остались прежними`, 10000);
			}
			await this.app.fileManager.trashFile(nested);
		} catch (err) {
			console.error("Mappa: влить древо", err);
			new Notice(`Mappa: влить до конца не вышло — заметка «${nested.basename}» осталась на месте.\n${err instanceof Error ? err.message : String(err)}`, 15000);
			return false;
		}
		rec.done = true;
		this.closeViews(nested.path);
		new Notice(`«${nested.basename}» влито в карту. Заметка в корзине Obsidian${links ? `, ссылок перенаправлено: ${links}` : ""}. «Отменить» вернёт всё как было`, 8000);
		return true;
	}

	/** ссылки на id центра вложенного древа — на id двери (узел один, id у него теперь дверной) */
	private async renameIds(rec: MergeRecord, parent: TFile, renamed: Map<string, string>): Promise<number> {
		let total = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.path === parent.path) continue;
			const text = await this.app.vault.cachedRead(f);
			if (!text.includes("#^") || ![...renamed.keys()].some((id) => text.includes(`^${id}`))) continue;
			total += await this.rewrite(rec, f, (data, note) =>
				rewriteBlockRefs(
					data,
					(target, id) => {
						const to = renamed.get(id);
						return to === undefined ? null : { target: this.plugin.binder.linktext(parent, f.path), id: to };
					},
					note,
				).text,
			);
		}
		return total;
	}

	/** заметки с обычными ссылками [[древо]] (без #раздела и вставок) */
	private async plainLinkFiles(nested: TFile): Promise<TFile[]> {
		const out: TFile[] = [];
		const needle = nested.basename.toLowerCase();
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.path === nested.path) continue;
			const text = await this.app.vault.cachedRead(f);
			if (!text.includes("[[") || !text.toLowerCase().includes(needle)) continue;
			let any = false;
			rewriteWikilinks(text, (l) => {
				if (this.isPlainLinkTo(l, f.path, nested)) any = true;
				return null;
			});
			if (any) out.push(f);
		}
		return out;
	}

	private isPlainLinkTo(l: { target: string; embed: boolean }, sourcePath: string, nested: TFile): boolean {
		if (l.embed || l.target.includes("#")) return false;
		return this.app.metadataCache.getFirstLinkpathDest(getLinkpath(l.target), sourcePath)?.path === nested.path;
	}

	private async rewritePlain(rec: MergeRecord, nested: TFile, parent: TFile, bid: string, files: TFile[]): Promise<number> {
		let total = 0;
		for (const f of files) {
			total += await this.rewrite(rec, f, (data, note) =>
				rewriteWikilinks(data, (l) => {
					if (!this.isPlainLinkTo(l, f.path, nested)) return null;
					const to = nodeLink(this.plugin.binder.linktext(parent, f.path), bid, l.alias ?? linkDisplay(l.target));
					note(l.raw, to);
					return to;
				}).text,
			);
		}
		return total;
	}

	/** переписать заметку и запомнить каждую правку ссылки: как было → как стало */
	private async rewrite(rec: MergeRecord, f: TFile, make: (data: string, note: (from: string, to: string) => void) => string): Promise<number> {
		const pairs: { from: string; to: string }[] = [];
		await this.app.vault.process(f, (data) => make(data, (from, to) => pairs.push({ from, to })));
		if (pairs.length) rec.rewrites.push({ path: f.path, pairs });
		return pairs.length;
	}

	/** закрыть вкладки и окна, где открыто древо, которого больше нет */
	private closeViews(path: string) {
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view;
			if ((v instanceof MapView || v instanceof MarkdownView) && v.file?.path === path) leaves.push(leaf);
		});
		for (const leaf of leaves) leaf.detach();
		for (const s of [...this.plugin.sessions]) if (s.shows((r) => r.file?.path === path)) s.dismiss();
	}

	// ── отмена ──

	/** отменили «Влить»: заметка древа возвращается из запомненного текста, ссылки — как были */
	async undo(token: string) {
		const rec = this.records.get(token);
		if (!rec) return;
		this.records.delete(token);
		try {
			const existing = this.app.vault.getAbstractFileByPath(rec.nestedPath);
			let file: TFile;
			if (existing instanceof TFile && !rec.done) file = existing;
			else {
				const slash = rec.nestedPath.lastIndexOf("/");
				const folder = slash >= 0 ? rec.nestedPath.slice(0, slash) : "";
				const base = rec.nestedPath.slice(slash + 1).replace(/\.md$/i, "");
				// на старом месте уже что-то лежит — рядом, под свободным именем
				const path = existing ? freePath(this.plugin, folder, base) : rec.nestedPath;
				if (folder) await this.plugin.ensureFolder(folder);
				file = await this.app.vault.create(path, rec.nestedText);
			}
			await this.plugin.index.update(file);
			// сперва — то, что переписано слово в слово (иначе «relink» изменит эти ссылки и по записи их уже не найти),
			// потом — ссылки на узлы, что уехали обратно
			await this.revertRewrites(rec);
			if (rec.moved.length) await this.plugin.binder.relink(new Set(rec.moved), file);
			new Notice(`Древо «${file.basename}» вернулось отдельной заметкой`, 6000);
		} catch (err) {
			console.error("Mappa: отменить «Влить»", err);
			new Notice(`Mappa: не удалось вернуть заметку «${rec.nestedPath}».\n${err instanceof Error ? err.message : String(err)}\nЕё текст остался в журнале (консоль).`, 15000);
			console.log("Mappa: текст заметки древа", rec.nestedText);
		}
	}

	private async revertRewrites(rec: MergeRecord) {
		for (const r of rec.rewrites) {
			const f = this.app.vault.getAbstractFileByPath(r.path);
			if (!(f instanceof TFile)) continue;
			await this.app.vault.process(f, (data) => {
				let out = data;
				for (const p of r.pairs) {
					const i = out.indexOf(p.to);
					if (i >= 0) out = out.slice(0, i) + p.from + out.slice(i + p.to.length);
				}
				return out;
			});
		}
		rec.rewrites = [];
	}

	/** «Частью древа…»: как соединить — дверью или влить */
	askHow(nested: string, into: string, mergeWhy: string | null): Promise<"door" | "merge" | null> {
		return new Promise((resolve) => new JoinModal(this.app, nested, into, mergeWhy, resolve).open());
	}
}

/** «Как соединить?»: дверью (заметка остаётся отдельной) или влить (ветки станут ветками, заметка — в корзину) */
class JoinModal extends Modal {
	private chosen: "door" | "merge" | null = null;
	private readonly state: { nested: string; into: string; mergeWhy: string | null; done: (how: "door" | "merge" | null) => void };

	constructor(app: App, nested: string, into: string, mergeWhy: string | null, done: (how: "door" | "merge" | null) => void) {
		super(app);
		this.state = { nested, into, mergeWhy, done };
	}

	onOpen() {
		const { nested, into, mergeWhy } = this.state;
		this.modalEl.addClass("mappa-join");
		this.titleEl.setText("Как соединить?");
		const box = this.contentEl;
		box.empty();
		box.createEl("p", { cls: "mappa-join-lead", text: `«${nested}» станет частью «${into}».` });
		const pick = (how: "door" | "merge") => {
			this.chosen = how;
			this.close();
		};
		const door = box.createEl("button", { cls: "mod-cta mappa-join-door", text: "Дверью" });
		door.addEventListener("click", () => pick("door"));
		box.createEl("p", { cls: "mappa-join-hint", text: "Древо останется отдельной заметкой, на карточке появится дверь в него." });
		const merge = box.createEl("button", { cls: "mappa-join-merge", text: "Влить" });
		if (mergeWhy) merge.setAttribute("disabled", "true");
		else merge.addEventListener("click", () => pick("merge"));
		box.createEl("p", {
			cls: mergeWhy ? "mappa-join-hint is-warn" : "mappa-join-hint",
			text: mergeWhy ?? `Ветки станут обычными ветками «${into}», заметка «${nested}» уйдёт в корзину Obsidian. Отменить можно.`,
		});
		const cancel = box.createEl("button", { cls: "mappa-join-cancel", text: "Отмена" });
		cancel.addEventListener("click", () => this.close());
	}

	onClose() {
		this.contentEl.empty();
		this.state.done(this.chosen);
	}
}
