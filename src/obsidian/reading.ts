// Режим чтения: список под `%% карта %%` показывается вклейкой карты,
// а вклейка `![[Карта]]` другой заметки-карты — живой картой оттуда (0.6.4).

import { MarkdownPostProcessorContext, MarkdownRenderChild, Notice, TFile } from "obsidian";
import { MapFigure } from "../core/figure";
import { MapBlock, findMapBlocks, headingAbove, parseList, splitLines } from "../core/parse";
import { embedSrc } from "../core/binding";
import { kindName } from "../core/model";
import { MapEmbed } from "./mapEmbed";
import type MappaPlugin from "../main";

class EmbedChild extends MarkdownRenderChild {
	private readonly mappa: { embed: MapEmbed };
	constructor(el: HTMLElement, embed: MapEmbed) {
		super(el);
		this.mappa = { embed };
	}
	onunload() {
		this.mappa.embed.destroy();
	}
}

/** вклейки Obsidian ![[…]], ведущие на заметки-карты, — картой из той заметки */
function mapEmbeds(plugin: MappaPlugin, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
	for (const span of Array.from(el.querySelectorAll<HTMLElement>(".internal-embed[src]"))) {
		if (span.closest(".mappa-widget")) continue;
		const ref = embedSrc(span.getAttribute("src") ?? "");
		if (!ref || !plugin.mapEmbed(ref.target, ref.id, ctx.sourcePath)) continue;
		const host = span.ownerDocument.createElement("div");
		span.replaceWith(host);
		const embed = new MapEmbed(host, plugin, ref.target, ref.id, ctx.sourcePath);
		ctx.addChild(new EmbedChild(host, embed));
	}
}

class FigureChild extends MarkdownRenderChild {
	/** своё — в одном поле: имена не должны совпасть со служебными у Obsidian */
	private readonly mappa: { fig: MapFigure; plugin: MappaPlugin };
	constructor(el: HTMLElement, fig: MapFigure, plugin: MappaPlugin) {
		super(el);
		this.mappa = { fig, plugin };
		plugin.figures.add(fig);
	}
	onunload() {
		this.mappa.plugin.figures.delete(this.mappa.fig);
		this.mappa.fig.destroy();
	}
}

let cache: { text: string; lines: string[]; blocks: MapBlock[] } | null = null;

function scan(text: string) {
	if (cache && cache.text === text) return cache;
	const lines = splitLines(text);
	cache = { text, lines, blocks: text.includes("%%") ? findMapBlocks(lines) : [] };
	return cache;
}

export function registerReading(plugin: MappaPlugin) {
	plugin.registerMarkdownPostProcessor((el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
		if (el.querySelector(".internal-embed[src]")) mapEmbeds(plugin, el, ctx);
		const list = el.querySelector(":scope > ul, :scope > ol");
		if (!list || !el.textContent?.trim()) return;
		const info = ctx.getSectionInfo(el);
		if (!info) return;
		const { lines, blocks } = scan(info.text);
		// стили карты — отдельный комментарий над списком: карту узнаём по первой строке списка
		const block = blocks.find((b) => b.listStart >= info.lineStart && b.listStart <= info.lineEnd);
		if (!block) return;
		const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
		const basename = file instanceof TFile ? file.basename : "";
		const doc = parseList(lines.slice(block.startLine, block.endLine + 1), {
			title: headingAbove(lines, block.markerLine) || basename || kindName(block.kind),
			defaultUseTab: plugin.useTabs(),
			kind: block.kind,
		});
		const host = createDiv({ cls: "mappa-widget" });
		list.replaceWith(host);
		const fig = new MapFigure(host, doc, {
			onOpen: () => {
				if (file instanceof TFile) plugin.openEditorForFile(file, block.index, info.text);
			},
			onOpenLink: (href, internal) => plugin.openLink(href, internal, ctx.sourcePath),
			onSaveImage: async (png, title) => {
				const p = await plugin.saveMapImage(png, title, ctx.sourcePath);
				new Notice(`Mappa: картинка карты — ${p}`);
				return p;
			},
			onError: (m) => new Notice(`Mappa: ${m}`),
			linkExists: (t) => plugin.linkExists(t, ctx.sourcePath),
			doorOf: (t) => plugin.doorInfo(t, ctx.sourcePath),
			embedOf: (t) => plugin.attacher.info(t, ctx.sourcePath),
			fillWindow: (b, t) => plugin.attacher.fill(b, t, ctx.sourcePath),
			echoOf: (t, id) => plugin.echoText(t, id, ctx.sourcePath),
			sourceOf: (l) => plugin.sources.info(l, ctx.sourcePath),
			schemaView: () => plugin.schemaViewAt(ctx.sourcePath, block.index),
			onOpenDoor: (t, path) => {
				if (file instanceof TFile) void plugin.openDoorFrom(file, block.index, doc, path, t);
			},
		});
		ctx.addChild(new FigureChild(host, fig, plugin));
	});
}
