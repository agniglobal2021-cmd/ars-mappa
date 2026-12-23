// Одна мысль — много мест (1.4), со стороны хранилища: где ещё стоит мысль (по указателю карт),
// нити и заметки со ссылкой на неё — для листа «Где ещё», такая же мысль в другом месте — «Такая мысль уже есть».
// Ничего не пишет, кроме id узла, когда мысль впервые делают подлинником двойника.

import { TFile } from "obsidian";
import { blockLinksOf, chainOf, threadLinksOf } from "../core/binding";
import type { IndexedMap } from "../core/catalog";
import { StyleDef, effectiveStyles } from "../core/deco";
import { plainText } from "../core/inline";
import { MapDoc, MapNode, isPlaced } from "../core/model";
import { parseList } from "../core/parse";
import { AroundRow, PlaceOf, SameThought, isTwin, placesIn, thoughtKey, thoughtOf, whereOf } from "../core/places";
import type MappaPlugin from "../main";
import { MapTarget } from "./target";

type Outside = Omit<PlaceOf<MapTarget>, "here" | "same"> & { styles: StyleDef[] };

/** строка листа «Где ещё» для сессии: куда вести — карта и узел или заметка */
export type AroundOut = Omit<AroundRow, "go"> & { ref?: MapTarget; path?: number[]; href?: string };

export class Placer {
	/** разобранные карты указателя — по версии их строк (новые строки — новый разбор) */
	private parsed = new WeakMap<string[], MapDoc>();

	constructor(private readonly plugin: MappaPlugin) {}

	docOf(m: IndexedMap): MapDoc {
		let d = this.parsed.get(m.src);
		if (!d) {
			d = parseList(m.src, { title: m.heading, defaultUseTab: this.plugin.useTabs(), kind: m.kind });
			this.parsed.set(m.src, d);
		}
		return d;
	}

	private target(m: IndexedMap): MapTarget | null {
		const f = this.plugin.app.vault.getAbstractFileByPath(m.path);
		return f instanceof TFile ? new MapTarget(this.plugin.app, f, m.index) : null;
	}

	/** места мысли с этим id в других картах: подлинник и двойники */
	outside(id: string, skip: { path: string; index: number } | null): Outside[] {
		const idx = this.plugin.index;
		const out: Outside[] = [];
		const add = (m: IndexedMap, path: number[], role: "original" | "twin") => {
			if (skip && m.path === skip.path && m.index === skip.index) return;
			if (out.some((o) => o.ref.file?.path === m.path && o.ref.index === m.index && o.path.join(".") === path.join("."))) return;
			const ref = this.target(m);
			if (!ref) return;
			const doc = this.docOf(m);
			const node = doc.byPath(path);
			if (!node) return;
			// у двойника бывает и свой id — подлинник он от этого не становится
			if (role === "original" && isTwin(node)) return;
			out.push({ ref, node, doc, path, tree: m.title, chain: chainOf(doc, node), role, styles: effectiveStyles(doc.styles) });
		};
		for (const h of idx.nodesWithId(id)) add(h.map, h.node.path, "original");
		for (const e of idx.echoesOf(id)) add(e.map, e.path, "twin");
		return out;
	}

	/** мысли открытой карты в нескольких местах — все их места */
	places(from: MapTarget, doc: MapDoc): Map<MapNode, (PlaceOf<MapTarget> & { styles: StyleDef[] })[]> {
		const skip = from.file ? { path: from.file.path, index: from.index } : null;
		const tree = plainText(doc.rootLabel()) || from.file?.basename || "Карта";
		const mine = effectiveStyles(doc.styles);
		const map = placesIn<MapTarget>(doc, from, tree, (n) => chainOf(doc, n), (id) => this.outside(id, skip));
		const out = new Map<MapNode, (PlaceOf<MapTarget> & { styles: StyleDef[] })[]>();
		for (const [n, list] of map) out.set(n, list.map((p) => ({ ...p, styles: (p as Partial<Outside>).styles ?? mine })));
		return out;
	}

	/** лист «Где ещё»: нити мысли туда и сюда, заметки со ссылкой на неё */
	async around(from: MapTarget, node: MapNode, doc: MapDoc): Promise<AroundOut[]> {
		const app = this.plugin.app;
		const idx = this.plugin.index;
		const src = from.file?.path ?? "";
		const rows: AroundOut[] = [];
		const seen = new Map<string, AroundOut>();
		const key = (m: { path: string; index: number }, path: number[]) => `${m.path}#${m.index}/${path.join(".")}`;
		// нити отсюда
		for (const l of threadLinksOf(node.text)) {
			const hit = this.plugin.binder.resolve(l.target, l.id, src);
			const ref = hit ? this.target(hit.map) : null;
			if (!hit || !ref) continue;
			const k = key(hit.map, hit.node.path);
			if (seen.has(k)) continue;
			const row: AroundOut = { label: whereOf({ tree: hit.map.title, chain: hit.node.chain }), kind: "out", ref, path: hit.node.path };
			seen.set(k, row);
			rows.push(row);
		}
		// нити сюда: к самой карточке и к мысли (подлиннику)
		const ids = new Set([node.bid, thoughtOf(node)].filter((x): x is string => !!x));
		if (ids.size) {
			for (const m of idx.all()) {
				for (const t of m.threads) {
					if (!ids.has(t.id)) continue;
					const isHere = from.file?.path === m.path && from.index === m.index;
					const other = isHere ? doc.byPath(t.path) : this.docOf(m).byPath(t.path);
					if (!other || other === node) continue;
					const k = key(m, t.path);
					const had = seen.get(k);
					if (had) {
						if (had.kind === "out") had.kind = "both";
						continue;
					}
					const ref = this.target(m);
					if (!ref) continue;
					const chain = chainOf(isHere ? doc : this.docOf(m), other);
					const row: AroundOut = { label: whereOf({ tree: m.title, chain }), kind: "in", ref, path: t.path };
					seen.set(k, row);
					rows.push(row);
				}
			}
			// заметки со ссылкой на мысль: `[[Карта#^id]]` в обычном тексте (ссылки из карт — двойники и нити, они выше)
			for (const f of app.vault.getMarkdownFiles()) {
				const maps = idx.mapsOf(f.path);
				if (maps.length && maps[0].standalone) continue;
				if (await this.linkedOutsideMaps(f, ids)) rows.push({ label: f.basename, kind: "note", href: app.metadataCache.fileToLinktext(f, src, true) });
			}
		}
		return rows;
	}

	/** в заметке есть ссылка на мысль — в её тексте, не в карте */
	private async linkedOutsideMaps(f: TFile, ids: Set<string>): Promise<boolean> {
		const text = await this.plugin.app.vault.cachedRead(f);
		if (![...ids].some((id) => text.includes(`^${id}`))) return false;
		const lines = text.split(/\r?\n/);
		const inMap = new Set<number>();
		for (const m of this.plugin.index.mapsOf(f.path)) for (const n of m.nodes) inMap.add(n.line);
		return lines.some((line, i) => !inMap.has(i) && blockLinksOf(line).some((l) => ids.has(l.id)));
	}

	/** «Такая мысль уже есть»: мысль с тем же текстом — в этой карте или другой (не двойник, не эта карточка) */
	sameThought(from: MapTarget, text: string, node: MapNode, doc: MapDoc): SameThought | null {
		const key = thoughtKey(plainText(text));
		if (!key) return null;
		const idx = this.plugin.index;
		type Cand = { score: number; label: string; where: string; local?: MapNode; m?: IndexedMap; path?: number[]; bid: string | null };
		let best: Cand | null = null;
		const consider = (c: Cand) => {
			if (!best || c.score > best.score) best = c;
		};
		const here = plainText(doc.rootLabel()) || from.file?.basename || "Карта";
		const parentWhere = (tree: string, chain: string[], local: boolean) => {
			const up = chain.slice(0, -1);
			if (local) return up.length > 1 ? `в этой карте, ${whereOf({ tree, chain: up })}` : "в этой карте";
			return up.length ? whereOf({ tree, chain: up }) : `карта «${tree}»`;
		};
		// в этой карте
		for (const n of doc.walk()) {
			if (n === node || n.isNote || isTwin(n) || (n.isRoot && doc.virtual)) continue;
			if (thoughtKey(plainText(n.text)) !== key) continue;
			const chain = chainOf(doc, n);
			const shared = n.bid ? idx.echoesOf(n.bid).length > 0 : false;
			consider({ score: (shared ? 4 : 0) + (n.bid ? 1 : 0), label: plainText(n.text), where: parentWhere(here, chain, true), local: n, bid: n.bid });
		}
		// в других картах
		for (const m of idx.all()) {
			if (isPlaced(m.kind)) continue;
			if (from.file?.path === m.path && from.index === m.index) continue;
			for (const t of m.texts) {
				if (thoughtKey(t.text) !== key) continue;
				if ((m.echoes ?? []).some((e) => e.path.join(".") === t.path.join("."))) continue;
				const info = m.nodes.find((n) => n.path.join(".") === t.path.join("."));
				if (!info) continue;
				const shared = info.bid ? idx.echoesOf(info.bid).length > 0 : false;
				consider({ score: 2 + (shared ? 4 : 0) + (info.bid ? 1 : 0), label: t.text, where: parentWhere(m.title, info.chain, false), m, path: t.path, bid: info.bid });
			}
		}
		const c = best as Cand | null;
		if (!c) return null;
		const binder = this.plugin.binder;
		return {
			label: c.label,
			where: c.where,
			local: c.local,
			link: async (bid?: string) => {
				const file = from.file;
				if (!file) return null;
				if (c.local) return bid ? { linktext: binder.linktext(file, file.path), id: bid, label: c.label } : null;
				if (!c.m || !c.path) return null;
				const id = c.bid ?? (await binder.ensureId(c.m.path, c.m.index, c.path));
				const dest = this.plugin.app.vault.getAbstractFileByPath(c.m.path);
				if (!id || !(dest instanceof TFile)) return null;
				return { linktext: binder.linktext(dest, file.path), id, label: c.label };
			},
		};
	}
}

