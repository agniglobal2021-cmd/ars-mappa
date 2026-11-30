// Режим редактирования (Live Preview): строки `%% карта %%` и списка под ней заменяются вклейкой.
// Курсор внутри списка — вклейка уступает место тексту, как у выносок и таблиц Obsidian.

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

// Есть ли у редактора фокус. Без фокуса курсор стоит в начале заметки «просто так» —
// карту в начале заметки нельзя из-за этого раскрывать текстом.
const setFocused = StateEffect.define<boolean>();
const focusedField = StateField.define<boolean>({
	create: () => false,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setFocused)) value = e.value;
		return value;
	},
});
const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing));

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
			});
			figures.set(wrap, fig);
			return wrap;
		}

		destroy(dom: HTMLElement) {
			figures.get(dom)?.destroy();
		}

		ignoreEvent(): boolean {
			return true;
		}

		get estimatedHeight(): number {
			return 240;
		}
	}

	const build = (state: EditorState): DecorationSet => {
		if (!state.field(editorLivePreviewField, false)) return Decoration.none;
		const { lines, blocks } = scanDoc(state.doc);
		if (!blocks.length) return Decoration.none;
		const file = state.field(editorInfoField, false)?.file ?? null;
		const focused = state.field(focusedField, false) ?? false;
		const builder = new RangeSetBuilder<Decoration>();
		for (const b of blocks) {
			const { from, to } = blockRange(state.doc, b);
			if (focused && state.selection.ranges.some((r) => r.to >= from && r.from <= to)) continue;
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
			const focus = tr.effects.some((e) => e.is(setFocused));
			if (tr.docChanged || tr.selection || focus || lp !== tr.startState.field(editorLivePreviewField, false)) return build(tr.state);
			return value;
		},
		provide: (f) => EditorView.decorations.from(f),
	});
	return [focusedField, focusTracker, field];
}

/** поставить курсор в список карты — вклейка уступит место тексту */
export function revealInView(view: EditorView, index: number) {
	const { blocks } = scanDoc(view.state.doc);
	const b = blocks[index];
	if (!b) return;
	const line = view.state.doc.line(b.startLine + 1);
	view.focus();
	view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true, effects: setFocused.of(true) });
}
