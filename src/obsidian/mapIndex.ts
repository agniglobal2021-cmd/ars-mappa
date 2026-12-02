// Указатель карт хранилища: в каких заметках есть карты, их центры, размер, ссылки и тексты мыслей.
// Нужен дашборду «Карты», дверям (ведёт ли ссылка в древо и сколько в нём мыслей) и входам
// (из каких деревьев ведут двери сюда). Живёт только в памяти: при запуске читает заметки,
// потом следит за правками. Сами заметки не трогает.

import { Events, TFile, getLinkpath } from "obsidian";
import { IndexedMap, indexText } from "../core/catalog";
import type MappaPlugin from "../main";

export type { IndexedMap };

interface FileEntry {
	mtime: number;
	size: number;
	maps: IndexedMap[];
}

export class MapIndex extends Events {
	private files = new Map<string, FileEntry>();
	private started = false;
	private changeTimer: number | null = null;
	private pending = new Map<string, number>();
	/** куда ведут двери: заметка → карты с дверью в неё (считается раз на изменение) */
	private entranceCache: Map<string, { map: IndexedMap; at: number[] }[]> | null = null;
	private resolveReady!: () => void;
	readonly ready: Promise<void>;
	/** указатель уже прочитал всё хранилище */
	isReady = false;

	constructor(private readonly plugin: MappaPlugin) {
		super();
		this.ready = new Promise((r) => (this.resolveReady = r));
	}

	/** прочитать хранилище и следить за правками (после того, как Obsidian загрузился) */
	start() {
		if (this.started) return;
		this.started = true;
		const vault = this.plugin.app.vault;
		this.plugin.registerEvent(vault.on("modify", (f) => f instanceof TFile && this.queue(f)));
		this.plugin.registerEvent(vault.on("create", (f) => f instanceof TFile && this.queue(f)));
		this.plugin.registerEvent(
			vault.on("delete", (f) => {
				if (this.files.delete(f.path)) this.changed();
			}),
		);
		this.plugin.registerEvent(
			vault.on("rename", (f, oldPath) => {
				const had = this.files.delete(oldPath);
				if (f instanceof TFile) this.queue(f);
				if (had) this.changed();
			}),
		);
		// ссылки разрешились заново (переименования, новые заметки) — двери могли поменяться
		this.plugin.registerEvent(
			this.plugin.app.metadataCache.on("resolved", () => {
				if (this.files.size) this.changed();
			}),
		);
		void this.scanAll();
	}

	private async scanAll() {
		const files = this.plugin.app.vault.getMarkdownFiles();
		let i = 0;
		for (const f of files) {
			try {
				await this.read(f);
			} catch (err) {
				console.error("Mappa: указатель карт", f.path, err);
			}
			// не держать интерфейс: отдавать ход каждые 40 заметок
			if (++i % 40 === 0) await new Promise((r) => window.setTimeout(r, 0));
		}
		this.isReady = true;
		this.resolveReady();
		this.changed();
	}

	private async read(file: TFile): Promise<boolean> {
		if (file.extension !== "md") return false;
		const old = this.files.get(file.path);
		if (old && old.mtime === file.stat.mtime && old.size === file.stat.size) return false;
		const text = await this.plugin.app.vault.cachedRead(file);
		const maps = indexText(file.path, file.basename, text, this.plugin.useTabs());
		const before = old ? JSON.stringify(old.maps) : "[]";
		this.files.set(file.path, { mtime: file.stat.mtime, size: file.stat.size, maps });
		return before !== JSON.stringify(maps);
	}

	/** перечитать заметку сейчас (например, только что созданную) */
	async update(file: TFile) {
		if (await this.read(file)) this.changed();
	}

	private queue(file: TFile) {
		if (file.extension !== "md") return;
		const t = this.pending.get(file.path);
		if (t !== undefined) window.clearTimeout(t);
		this.pending.set(
			file.path,
			window.setTimeout(() => {
				this.pending.delete(file.path);
				void this.update(file).catch((err) => console.error("Mappa: указатель карт", file.path, err));
			}, 400),
		);
	}

	private changed() {
		this.entranceCache = null;
		if (this.changeTimer !== null) window.clearTimeout(this.changeTimer);
		this.changeTimer = window.setTimeout(() => {
			this.changeTimer = null;
			this.trigger("changed");
		}, 150);
	}

	/** указатель уже читал эту заметку */
	knows(path: string): boolean {
		return this.files.has(path);
	}

	/** карты заметки */
	mapsOf(path: string): IndexedMap[] {
		return this.files.get(path)?.maps ?? [];
	}

	all(): IndexedMap[] {
		const out: IndexedMap[] = [];
		for (const e of this.files.values()) out.push(...e.maps);
		return out;
	}

	/** заметка, куда ведёт ссылка, если у неё есть карта; null — не дверь */
	resolveMapFile(target: string, sourcePath: string): TFile | null {
		const linkpath = getLinkpath(target);
		if (!linkpath) return null;
		const file = this.plugin.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		if (!file || file.path === sourcePath) return null;
		return this.mapsOf(file.path).length ? file : null;
	}

	/** из каких карт ведут двери в первую карту этой заметки */
	entrances(path: string): { map: IndexedMap; at: number[] }[] {
		if (!this.entranceCache) {
			const cache = new Map<string, { map: IndexedMap; at: number[] }[]>();
			for (const m of this.all()) {
				const seen = new Set<string>();
				for (const l of m.links) {
					const f = this.resolveMapFile(l.target, m.path);
					if (!f || seen.has(f.path)) continue;
					seen.add(f.path);
					const list = cache.get(f.path) ?? [];
					list.push({ map: m, at: l.path });
					cache.set(f.path, list);
				}
			}
			for (const list of cache.values()) list.sort((a, b) => a.map.title.localeCompare(b.map.title, "ru"));
			this.entranceCache = cache;
		}
		return this.entranceCache.get(path) ?? [];
	}

	/** сколько дверей на карте */
	doorCount(m: IndexedMap): number {
		const seen = new Set<string>();
		for (const l of m.links) {
			const f = this.resolveMapFile(l.target, m.path);
			if (f) seen.add(l.path.join("."));
		}
		return seen.size;
	}

	/** отпечаток дверей: заметки с картами и размер их деревьев — перерисовывать двери, только когда он сменился */
	doorSignature(): string {
		const parts: string[] = [];
		for (const [path, e] of this.files) if (e.maps.length) parts.push(`${path}:${e.maps[0].count}:${e.maps[0].title}`);
		return parts.sort().join("|");
	}
}
