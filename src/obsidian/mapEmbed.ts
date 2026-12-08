// Вклейка существующей карты в заметку (0.6.4): `![[Путь воина]]` — вся карта, `![[Путь воина#^id]]` — ветка.
// Карта не копируется: рисуется из заметки, где она живёт, и обновляется, когда ту заметку правят.
// Касание открывает правку той самой карты (ветку — с выбранным узлом), так что изменения ложатся в источник.

import { Notice } from "obsidian";
import { MapFigure } from "../core/figure";
import { plainText } from "../core/inline";
import { isPlaced, kindName } from "../core/model";
import { parseList } from "../core/parse";
import type MappaPlugin from "../main";

export class MapEmbed {
	/** своё — в одном поле: имена не должны совпасть со служебными у Obsidian */
	private readonly mappa: { fig: MapFigure | null; sig: string | null };

	constructor(
		readonly host: HTMLElement,
		private readonly plugin: MappaPlugin,
		readonly target: string,
		readonly id: string | null,
		readonly sourcePath: string,
	) {
		this.mappa = { fig: null, sig: null };
		host.classList.add("mappa-widget", "mappa-map-embed");
		host.dataset.target = id ? `${target}#^${id}` : target;
		plugin.mapEmbeds.add(this);
		this.render();
	}

	/** нарисовать заново, если карта в источнике поменялась */
	render() {
		const p = this.plugin;
		const hit = p.mapEmbed(this.target, this.id, this.sourcePath);
		const sig = hit ? `${hit.file.path}\n${hit.map.index}\n${hit.path.join(".")}\n${hit.map.heading}\n${hit.map.src.join("\n")}` : "";
		if (sig === this.mappa.sig) return;
		this.mappa.sig = sig;
		this.drop();
		this.host.replaceChildren();
		this.host.classList.toggle("is-missing", !hit);
		if (!hit) {
			const miss = this.host.ownerDocument.createElement("div");
			miss.className = "mappa-embed-missing";
			miss.textContent = this.id ? `Ветка «${this.target}» не нашлась` : `Карта «${this.target}» не нашлась`;
			this.host.appendChild(miss);
			return;
		}
		const { file, map, path } = hit;
		const full = parseList(map.src, { title: map.heading, defaultUseTab: p.useTabs(), kind: map.kind });
		// схема целиком: узел из неё не вынуть веткой — видна вся схема (0.7.0)
		const node = path.length && !isPlaced(full.kind) ? full.byPath(path) : null;
		const doc = node ? full.extract(node) : full;
		const at = file.path;
		const fig = new MapFigure(this.host, doc, {
			kind: node ? "Ветка" : kindName(full.kind),
			from: file.basename !== plainText(doc.rootLabel()) ? file.basename : undefined,
			onOpen: () => void p.openEmbedded(file, map.index, path),
			onOpenLink: (href, internal) => p.openLink(href, internal, at),
			onSaveImage: async (png, title) => {
				const out = await p.saveMapImage(png, title, this.sourcePath);
				new Notice(`Mappa: картинка карты — ${out}`);
				return out;
			},
			onError: (m) => new Notice(`Mappa: ${m}`),
			linkExists: (t) => p.linkExists(t, at),
			doorOf: (t) => p.doorInfo(t, at),
			embedOf: (t) => p.attacher.info(t, at),
			fillWindow: (b, t) => p.attacher.fill(b, t, at),
			echoOf: (t, id) => p.echoText(t, id, at),
			sourceOf: (l) => p.sources.info(l, at),
			onOpenDoor: (t, sub) => void p.openDoorFrom(file, map.index, full, path.concat(sub), t),
			schemaView: () => p.schemaViewAt(file.path, map.index),
		});
		this.mappa.fig = fig;
		p.figures.add(fig);
	}

	private drop() {
		const fig = this.mappa.fig;
		if (!fig) return;
		this.plugin.figures.delete(fig);
		fig.destroy();
		this.mappa.fig = null;
	}

	destroy() {
		this.drop();
		this.plugin.mapEmbeds.delete(this);
	}
}
