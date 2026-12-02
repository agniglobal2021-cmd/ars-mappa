// Режим редактирования (Live Preview): строки `%% карта %%` и списка под ней заменяются вклейкой.
// Текстом список показывается только по кнопке «Показать списком» (или «Текстом» в правке):
// на iPad касание вклейки ставит курсор рядом с ней, и раскрывать карту по курсору нельзя —
// вместо правки открывался бы текст. Ушёл курсор из списка — снова карта.

import { EditorState, Extension, RangeSetBuilder, StateEffect, StateField, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { MapFigure } from "../core/figure";
import { MapBlock, findMapBlocks, headingAbove, parseList } from "../core/parse";
import type MappaPlugin from "../main";

interface Scan {
	lines: string[];
	blocks: MapBlock[];
}

const scans = new WeakMap<Text, Scan>();

export function scanDoc(doc: Text): Scan {
	let s = scans.get(doc);
	if (!s) {
		const lines: string[] = [];
		const iter = doc.iterLines();
		while (!iter.next().done) lines.push(iter.value);
		s = { lines, blocks: lines.some((l) => l.includes("%%")) ? findMapBlocks(lines) : [] };
		scans.set(doc, s);
	}
	return s;
}

/** диапазон строк карты в документе редактора */
export function blockRange(doc: Text, b: MapBlock): { from: number; to: number } {
	return { from: doc.line(b.markerLine + 1).from, to: doc.line(b.endLine + 1).to };
}

const figures = new WeakMap<HTMLElement, MapFigure>();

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
		) {
			super();
		}

		eq(other: MapWidget): boolean {
			return other.src === this.src && other.index === this.index && other.title === this.title;
		}

		toDOM(view: EditorView): HTMLElement {
			const wrap = document.createElement("div");
			wrap.className = "mappa-widget";
			const file = view.state.field(editorInfoField, false)?.file ?? null;
			const sourcePath = file?.path ?? "";
			const doc = parseList(this.src.split("\n"), { title: this.title, defaultUseTab: plugin.useTabs() });
			const index = this.index;
			const fig = new MapFigure(wrap, doc, {
				onOpen: () => plugin.openEditorInView(view, index),
				onShowText: () => revealInView(view, index),
				onOpenLink: (href, internal) => plugin.openLink(href, internal, sourcePath),
				linkExists: (t) => plugin.linkExists(t, sourcePath),
				doorOf: (t) => plugin.doorInfo(t, sourcePath),
				onOpenDoor: (t, path) => {
					if (file) void plugin.openDoorFrom(file, index, doc, path, t);
				},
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

	const build = (state: EditorState): DecorationSet => {
		if (!state.field(editorLivePreviewField, false)) return Decoration.none;
		const { lines, blocks } = scanDoc(state.doc);
		if (!blocks.length) return Decoration.none;
		const file = state.field(editorInfoField, false)?.file ?? null;
		const revealed = state.field(revealedField, false) ?? null;
		const builder = new RangeSetBuilder<Decoration>();
		for (const b of blocks) {
			const { from, to } = blockRange(state.doc, b);
			if (revealed && revealed.from <= to && from <= revealed.to) continue;
			const src = lines.slice(b.startLine, b.endLine + 1).join("\n");
			const title = headingAbove(lines, b.markerLine) || file?.basename || "Карта";
			builder.add(from, to, Decoration.replace({ widget: new MapWidget(src, b.index, title), block: true }));
		}
		return builder.finish();
	};

	const field = StateField.define<DecorationSet>({
		create: build,
		update(value, tr) {
			const lp = tr.state.field(editorLivePreviewField, false);
			const revealChanged = tr.startState.field(revealedField, false) !== tr.state.field(revealedField, false);
			if (tr.docChanged || revealChanged || lp !== tr.startState.field(editorLivePreviewField, false)) return build(tr.state);
			return value;
		},
		provide: (f) => EditorView.decorations.from(f),
	});
	return [revealedField, field];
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
