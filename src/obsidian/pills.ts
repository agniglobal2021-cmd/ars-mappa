// Плашка пути у привязанных строк (0.6.0): ссылка `[[Карта#^id|Бокс]]` на узел карты показывается
// полоской «Противостояние › Бокс», как подпись «Карта · …» у вклейки. Касание открывает карту на узле.
// В режиме чтения ссылка заменяется плашкой; в режиме редактирования — тоже, пока курсор не на ней
// (тогда видно саму ссылку, её можно править). Без плагина остаётся обычная ссылка.

import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { MarkdownView, editorInfoField, editorLivePreviewField } from "obsidian";
import { blockLinksOf } from "../core/binding";
import type MappaPlugin from "../main";
import { NodeHit } from "./mapIndex";

/** узлы появились или переехали — перерисовать плашки */
const refreshEffect = StateEffect.define<null>();

/** значок плашки: та же картуш-и-ветки, что у Mappa */
function pillEl(plugin: MappaPlugin, hit: NodeHit): HTMLElement {
	const { label, title } = plugin.binder.pill(hit);
	const el = document.createElement("span");
	el.className = "mappa-bind";
	el.setAttribute("role", "link");
	el.setAttribute("aria-label", title);
	el.title = title;
	el.tabIndex = 0;
	const icon = document.createElement("span");
	icon.className = "mappa-bind-icon";
	icon.setAttribute("aria-hidden", "true");
	el.append(icon, document.createTextNode(label));
	// касание ловим сами: иначе iPad ставит курсор в строку и раскрывает ссылку текстом
	let down: { x: number; y: number } | null = null;
	el.addEventListener("pointerdown", (e) => {
		e.preventDefault();
		e.stopPropagation();
		down = { x: e.clientX, y: e.clientY };
	});
	el.addEventListener("mousedown", (e) => {
		e.preventDefault();
		e.stopPropagation();
	});
	el.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
	el.addEventListener("pointerup", (e) => {
		e.preventDefault();
		e.stopPropagation();
		if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12) return;
		down = null;
		void plugin.binder.openNode(hit);
	});
	el.addEventListener("click", (e) => {
		e.preventDefault();
		e.stopPropagation();
	});
	el.addEventListener("keydown", (e) => {
		if (e.key === "Enter") {
			e.preventDefault();
			void plugin.binder.openNode(hit);
		}
	});
	return el;
}

/** режим чтения: ссылка на узел — плашкой */
export function registerPills(plugin: MappaPlugin) {
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		const links = el.querySelectorAll<HTMLAnchorElement>("a.internal-link");
		for (const a of Array.from(links)) {
			const href = a.dataset.href ?? a.getAttribute("href") ?? "";
			const i = href.indexOf("#^");
			if (i < 0 || a.closest(".mappa-widget")) continue;
			const hit = plugin.binder.resolve(href.slice(0, i), href.slice(i + 2), ctx.sourcePath);
			if (!hit) continue;
			a.replaceWith(pillEl(plugin, hit));
		}
	});
}

class PillWidget extends WidgetType {
	constructor(
		private readonly plugin: MappaPlugin,
		private readonly hit: NodeHit,
		readonly key: string,
	) {
		super();
	}
	eq(other: PillWidget): boolean {
		return other.key === this.key;
	}
	toDOM(): HTMLElement {
		return pillEl(this.plugin, this.hit);
	}
	ignoreEvent(): boolean {
		return true;
	}
}

/** режим редактирования: ссылка на узел — плашкой, пока курсор не на ней */
export function pillField(plugin: MappaPlugin) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = this.build(view);
			}
			update(u: ViewUpdate) {
				const refresh = u.transactions.some((t) => t.effects.some((e) => e.is(refreshEffect)));
				const mode = u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false);
				if (u.docChanged || u.viewportChanged || u.selectionSet || refresh || mode) this.decorations = this.build(u.view);
			}
			build(view: EditorView): DecorationSet {
				const b = new RangeSetBuilder<Decoration>();
				if (!view.state.field(editorLivePreviewField, false)) return b.finish();
				const source = view.state.field(editorInfoField, false)?.file?.path ?? "";
				const sel = view.state.selection;
				const doc = view.state.doc;
				for (const { from, to } of view.visibleRanges) {
					let pos = from;
					while (pos <= to) {
						const line = doc.lineAt(pos);
						if (line.text.includes("#^")) {
							for (const l of blockLinksOf(line.text)) {
								if (line.text[l.from] === "!") continue;
								const a = line.from + l.from;
								const z = line.from + l.to;
								// курсор на ссылке — видна сама ссылка
								if (sel.ranges.some((r) => r.from <= z && r.to >= a)) continue;
								const hit = plugin.binder.resolve(l.target, l.id, source);
								if (!hit) continue;
								const key = `${l.id}|${hit.map.path}|${hit.node.chain.join(">")}`;
								b.add(a, z, Decoration.replace({ widget: new PillWidget(plugin, hit, key) }));
							}
						}
						pos = line.to + 1;
					}
				}
				return b.finish();
			}
		},
		{ decorations: (v) => v.decorations },
	);
}

/** узлы поменялись: перерисовать плашки в открытых заметках (и в режиме чтения) */
export function refreshPills(plugin: MappaPlugin) {
	plugin.app.workspace.iterateAllLeaves((leaf) => {
		const v = leaf.view;
		if (!(v instanceof MarkdownView)) return;
		const cm = (v.editor as unknown as { cm?: EditorView }).cm;
		cm?.dispatch({ effects: refreshEffect.of(null) });
		const preview = (v as unknown as { previewMode?: { rerender?: (full: boolean) => void } }).previewMode;
		if (v.getMode() === "preview") preview?.rerender?.(true);
	});
}
