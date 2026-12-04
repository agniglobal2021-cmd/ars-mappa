// Режим редактирования (Live Preview): строки `%% карта %%` и списка под ней заменяются вклейкой.
// Текстом список показывается только по кнопке «Показать списком» (или «Текстом» в правке):
// на iPad касание вклейки ставит курсор рядом с ней, и раскрывать карту по курсору нельзя —
// вместо правки открывался бы текст. Ушёл курсор из списка — снова карта.

import { EditorState, Extension, RangeSetBuilder, StateEffect, StateField, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { Notice, editorInfoField, editorLivePreviewField } from "obsidian";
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
				taskCounts: (d) => plugin.binder?.taskCounts(d, sourcePath) ?? new Map(),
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

	const build = (state: EditorState): DecorationSet => {
		if (!state.field(editorLivePreviewField, false)) return Decoration.none;
		const { lines, blocks } = scanDoc(state.doc);
		if (!blocks.length) return Decoration.none;
		const file = state.field(editorInfoField, false)?.file ?? null;
		const revealed = state.field(revealedField, false) ?? null;
		const builder = new RangeSetBuilder<Decoration>();
		for (const b of blocks) {
			const { from, to } = blockRange(state.doc, b);
			const title = headingAbove(lines, b.markerLine) || file?.basename || "Карта";
			if (revealed && revealed.from <= to && from <= revealed.to) {
				builder.add(from, from, Decoration.widget({ widget: new StripWidget(title), block: true, side: -1 }));
				continue;
			}
			const src = lines.slice(b.startLine, b.endLine + 1).join("\n");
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
