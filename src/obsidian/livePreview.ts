// Режим редактирования (Live Preview): строки `%% карта %%` и списка под ней заменяются вклейкой.
// Текстом список показывается только по кнопке «Показать списком» (или «Текстом» в правке):
// на iPad касание вклейки ставит курсор рядом с ней, и раскрывать карту по курсору нельзя —
// вместо правки открывался бы текст. Ушёл курсор из списка — снова карта.
// Строка `![[Карта]]` / `![[Карта#^id]]` с другой заметкой-картой — живой картой оттуда (0.6.4).

import { EditorState, Extension, Prec, RangeSetBuilder, StateEffect, StateField, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { Notice, editorInfoField, editorLivePreviewField } from "obsidian";
import { MapFigure } from "../core/figure";
import { MapBlock, findMapBlocks, headingAbove, parseList } from "../core/parse";
import type { DocKind } from "../core/model";
import { soleMapEmbed } from "../core/binding";
import { MapEmbed } from "./mapEmbed";
import type MappaPlugin from "../main";

interface Scan {
	lines: string[];
	blocks: MapBlock[];
	/** строки-вклейки ![[…]] (кандидаты в карты: решает указатель) */
	embeds: { line: number; target: string; id: string | null }[];
}

const scans = new WeakMap<Text, Scan>();

export function scanDoc(doc: Text): Scan {
	let s = scans.get(doc);
	if (!s) {
		const lines: string[] = [];
		const iter = doc.iterLines();
		while (!iter.next().done) lines.push(iter.value);
		const embeds: Scan["embeds"] = [];
		lines.forEach((l, i) => {
			if (!l.includes("![[")) return;
			const e = soleMapEmbed(l);
			if (e) embeds.push({ line: i, ...e });
		});
		s = { lines, blocks: lines.some((l) => l.includes("%%")) ? findMapBlocks(lines) : [], embeds };
		scans.set(doc, s);
	}
	return s;
}

/** диапазон строк карты в документе редактора */
export function blockRange(doc: Text, b: MapBlock): { from: number; to: number } {
	return { from: doc.line(b.markerLine + 1).from, to: doc.line(b.endLine + 1).to };
}

const figures = new WeakMap<HTMLElement, MapFigure>();
const embeds = new WeakMap<HTMLElement, MapEmbed>();

/** какая карта сейчас показана текстом: диапазон в документе или null */
const setRevealed = StateEffect.define<{ from: number; to: number } | null>();
const revealedField = StateField.define<{ from: number; to: number } | null>({
	create: () => null,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setRevealed)) return e.value;
		if (!value) return value;
		let next = value;
		if (tr.docChanged) next = { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) };
		if (tr.selection || tr.docChanged) {
			// курсор ушёл из списка — карта возвращается
			const sel = tr.state.selection.main;
			const { blocks } = scanDoc(tr.state.doc);
			const block = blocks.find((b) => {
				const r = blockRange(tr.state.doc, b);
				return r.from <= next.to && next.from <= r.to;
			});
			if (!block) return null;
			const r = blockRange(tr.state.doc, block);
			if (sel.head < r.from || sel.head > r.to) return null;
			next = r;
		}
		return next;
	},
});

export function mapField(plugin: MappaPlugin): Extension {
	class MapWidget extends WidgetType {
		constructor(
			readonly src: string,
			readonly index: number,
			readonly title: string,
			readonly kind: DocKind = "map",
		) {
			super();
		}

		eq(other: MapWidget): boolean {
			return other.src === this.src && other.index === this.index && other.title === this.title && other.kind === this.kind;
		}

		toDOM(view: EditorView): HTMLElement {
			const wrap = document.createElement("div");
			wrap.className = "mappa-widget";
			const file = view.state.field(editorInfoField, false)?.file ?? null;
			const sourcePath = file?.path ?? "";
			const doc = parseList(this.src.split("\n"), { title: this.title, defaultUseTab: plugin.useTabs(), kind: this.kind });
			const index = this.index;
			const fig = new MapFigure(wrap, doc, {
				onOpen: () => plugin.openEditorInView(view, index),
				onShowText: () => revealInView(view, index),
				onSaveImage: async (png, title) => {
					const p = await plugin.saveMapImage(png, title, sourcePath);
					new Notice(`Mappa: картинка карты — ${p}`);
					return p;
				},
				onError: (m) => new Notice(`Mappa: ${m}`),
				onOpenLink: (href, internal) => plugin.openLink(href, internal, sourcePath),
				linkExists: (t) => plugin.linkExists(t, sourcePath),
				doorOf: (t) => plugin.doorInfo(t, sourcePath),
			embedOf: (t) => plugin.attacher.info(t, sourcePath),
			fillWindow: (b, t) => plugin.attacher.fill(b, t, sourcePath),
			echoOf: (t, id) => plugin.echoText(t, id, sourcePath),
			sourceOf: (l) => plugin.sources.info(l, sourcePath),
				onOpenDoor: (t, path) => {
					if (file) void plugin.openDoorFrom(file, index, doc, path, t);
				},
				schemaView: () => plugin.schemaViewAt(sourcePath, index),
			});
			figures.set(wrap, fig);
			plugin.figures?.add(fig);
			return wrap;
		}

		destroy(dom: HTMLElement) {
			const fig = figures.get(dom);
			if (!fig) return;
			plugin.figures?.delete(fig);
			fig.destroy();
		}

		ignoreEvent(): boolean {
			return true;
		}

		get estimatedHeight(): number {
			return 260;
		}
	}

	/** над картой, показанной списком, — полоска «Карта · …» с кнопкой «Картой»: вернуться к виду картой */
	class StripWidget extends WidgetType {
		constructor(readonly title: string) {
			super();
		}

		eq(other: StripWidget): boolean {
			return other.title === this.title;
		}

		toDOM(view: EditorView): HTMLElement {
			const d = view.dom.ownerDocument;
			const strip = d.createElement("div");
			strip.className = "mappa-list-strip";
			const label = d.createElement("span");
			label.className = "mappa-list-strip-label";
			label.textContent = `Карта · ${this.title}`;
			strip.appendChild(label);
			const b = d.createElement("button");
			b.type = "button";
			b.className = "mappa-list-strip-btn";
			b.textContent = "Картой";
			b.setAttribute("aria-label", "Показать картой");
			// касание не должно уводить курсор: список свернётся сам, когда скажем
			b.addEventListener("pointerdown", (e) => e.preventDefault());
			b.addEventListener("mousedown", (e) => e.preventDefault());
			b.addEventListener("click", (e) => {
				e.preventDefault();
				hideInView(view);
			});
			strip.appendChild(b);
			return strip;
		}

		ignoreEvent(): boolean {
			return true;
		}
	}

	/** вклейка чужой карты: та карта, живая */
	class EmbedWidget extends WidgetType {
		constructor(
			readonly target: string,
			readonly id: string | null,
		) {
			super();
		}

		eq(other: EmbedWidget): boolean {
			return other.target === this.target && other.id === this.id;
		}

		toDOM(view: EditorView): HTMLElement {
			const wrap = document.createElement("div");
			const file = view.state.field(editorInfoField, false)?.file ?? null;
			embeds.set(wrap, new MapEmbed(wrap, plugin, this.target, this.id, file?.path ?? ""));
			return wrap;
		}

		destroy(dom: HTMLElement) {
			embeds.get(dom)?.destroy();
			embeds.delete(dom);
		}

		ignoreEvent(): boolean {
			return true;
		}

		get estimatedHeight(): number {
			return 260;
		}
	}

	const build = (state: EditorState): DecorationSet => {
		if (!state.field(editorLivePreviewField, false)) return Decoration.none;
		const { lines, blocks, embeds: lineEmbeds } = scanDoc(state.doc);
		const file = state.field(editorInfoField, false)?.file ?? null;
		const sourcePath = file?.path ?? "";
		const found = lineEmbeds.filter((e) => !blocks.some((b) => b.markerLine <= e.line && e.line <= b.endLine) && !!plugin.mapEmbed(e.target, e.id, sourcePath));
		if (!blocks.length && !found.length) return Decoration.none;
		const revealed = state.field(revealedField, false) ?? null;
		const items: { from: number; to: number; deco: Decoration }[] = [];
		for (const e of found) {
			const l = state.doc.line(e.line + 1);
			items.push({ from: l.from, to: l.to, deco: Decoration.replace({ widget: new EmbedWidget(e.target, e.id), block: true }) });
		}
		for (const b of blocks) {
			const { from, to } = blockRange(state.doc, b);
			const title = headingAbove(lines, b.markerLine) || file?.basename || "Карта";
			if (revealed && revealed.from <= to && from <= revealed.to) {
				items.push({ from, to: from, deco: Decoration.widget({ widget: new StripWidget(title), block: true, side: -1 }) });
				continue;
			}
			const src = lines.slice(b.startLine, b.endLine + 1).join("\n");
			items.push({ from, to, deco: Decoration.replace({ widget: new MapWidget(src, b.index, title, b.kind), block: true }) });
		}
		items.sort((a, b) => a.from - b.from);
		const builder = new RangeSetBuilder<Decoration>();
		for (const it of items) builder.add(it.from, it.to, it.deco);
		return builder.finish();
	};

	const field = StateField.define<DecorationSet>({
		create: build,
		update(value, tr) {
			const lp = tr.state.field(editorLivePreviewField, false);
			const revealChanged = tr.startState.field(revealedField, false) !== tr.state.field(revealedField, false);
			const recheck = tr.effects.some((e) => e.is(recheckEmbeds));
			if (tr.docChanged || revealChanged || recheck || lp !== tr.startState.field(editorLivePreviewField, false)) return build(tr.state);
			return value;
		},
		provide: (f) => EditorView.decorations.from(f),
	});
	// выше вклеек Obsidian: строка ![[Карта]] — наша карта, а не его вклейка заметки
	return [revealedField, Prec.high(field)];
}

/** указатель карт поменялся: строки ![[…]] могли стать картами (или перестать) */
const recheckEmbeds = StateEffect.define<null>();

export function recheckLiveEmbeds(plugin: MappaPlugin) {
	plugin.app.workspace.iterateAllLeaves((leaf) => {
		if (leaf.view.getViewType() !== "markdown") return;
		const cm = (leaf.view as unknown as { editor?: { cm?: EditorView } }).editor?.cm;
		if (!cm || !scanDoc(cm.state.doc).embeds.length) return;
		cm.dispatch({ effects: recheckEmbeds.of(null) });
	});
}

/** карта снова картой: список свернуть, курсор — перед ней */
export function hideInView(view: EditorView) {
	const revealed = view.state.field(revealedField, false);
	if (!revealed) return;
	const at = Math.max(0, revealed.from - 1);
	view.dispatch({ effects: setRevealed.of(null), selection: { anchor: at } });
}

/** показать список карты текстом и поставить в него курсор */
export function revealInView(view: EditorView, index: number) {
	const { blocks } = scanDoc(view.state.doc);
	const b = blocks[index];
	if (!b) return;
	const range = blockRange(view.state.doc, b);
	const line = view.state.doc.line(b.listStart + 1);
	view.dispatch({ effects: setRevealed.of(range), selection: { anchor: line.to }, scrollIntoView: true });
	view.focus();
}
