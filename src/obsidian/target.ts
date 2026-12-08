// Куда записывается карта: список номер index в заметке.
// Если заметка открыта в редакторе — правим через редактор (своя отмена, никаких гонок с автосохранением),
// иначе — через vault.process (атомарно: прочитать, заменить, записать).

import { App, Editor, MarkdownView, TFile } from "obsidian";
import { MapDoc } from "../core/model";
import { outlineDocLines, outlineFromLines, outlineLines, parseOutline, writeOutline } from "../core/outline";
import { FORMAT_VERSION, findMapBlocks, replaceMapBlock, serializeDoc, splitLines } from "../core/parse";

/** что Mappa сама только что записала в заметку: вкладка с картой не перечитывает своё же */
export const recentWrites = new Map<string, string>();

export class MapTarget {
	constructor(
		protected readonly app: App,
		public file: TFile | null,
		public index: number,
	) {}

	protected sourceView(): MarkdownView | null {
		const file = this.file;
		if (!file) return null;
		let found: MarkdownView | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view;
			if (!found && v instanceof MarkdownView && v.file?.path === file.path && v.getMode() === "source") found = v;
		});
		return found;
	}

	/** строки карты, как их записала бы карта: с ними сравнивает и сливает запись (0.9) */
	docLines(doc: MapDoc): string[] {
		return serializeDoc(doc);
	}

	/** текст заметки, где карта — эти строки; null — карты в заметке нет */
	withLines(text: string, lines: string[]): string | null {
		return replaceMapBlock(text, this.index, lines);
	}

	/** текущий текст заметки (из редактора, если она открыта) */
	async read(): Promise<string | null> {
		if (!this.file) return null;
		const view = this.sourceView();
		if (view) return view.editor.getValue();
		return this.app.vault.read(this.file);
	}

	/** заменить строки карты (стили и список). merge — что записать, зная, что в заметке сейчас (0.9: слияние
	 *  с правкой, приехавшей синхронизацией); без него — listLines как есть.
	 *  false — карты в заметке больше нет или она в формате новее этой Mappa (такую не трогаем) */
	async write(listLines: string[], merge?: (current: string[], text: string) => string[]): Promise<boolean> {
		if (!this.file) return false;
		const view = this.sourceView();
		if (view) {
			const editor = view.editor;
			const text = editor.getValue();
			const lines = splitLines(text);
			const block = findMapBlocks(lines)[this.index];
			if (!block || block.version > FORMAT_VERSION) return false;
			const cur = lines.slice(block.startLine, block.endLine + 1);
			const next = (merge ? merge(cur, text) : listLines).join("\n");
			if (cur.join("\n") !== next) {
				editor.replaceRange(next, { line: block.startLine, ch: 0 }, { line: block.endLine, ch: lines[block.endLine].length });
			}
			return true;
		}
		let ok = true;
		await this.app.vault.process(this.file, (data) => {
			const lines = splitLines(data);
			const block = findMapBlocks(lines)[this.index];
			if (!block || block.version > FORMAT_VERSION) {
				ok = false;
				return data;
			}
			const cur = lines.slice(block.startLine, block.endLine + 1);
			const next = replaceMapBlock(data, this.index, merge ? merge(cur, data) : listLines);
			if (next === null) {
				ok = false;
				return data;
			}
			if (this.file) recentWrites.set(this.file.path, next);
			return next;
		});
		return ok;
	}
}

/** заменить в редакторе только то, что поменялось: курсор, прокрутка и отмена у того, кто правит рядом, — на месте */
function replaceMinimal(editor: Editor, old: string, next: string) {
	const a = old.split("\n");
	const b = next.split("\n");
	let p = 0;
	while (p < a.length - 1 && p < b.length - 1 && a[p] === b[p]) p++;
	let s = 0;
	while (s < a.length - 1 - p && s < b.length - 1 - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
	const last = a.length - 1 - s;
	editor.replaceRange(b.slice(p, b.length - s).join("\n"), { line: p, ch: 0 }, { line: last, ch: a[last].length });
}

/** конспект книги картой (0.12): карта — вся заметка конспекта, главы — её заголовки */
export class OutlineTarget extends MapTarget {
	constructor(
		app: App,
		file: TFile | null,
		/** центр карты — название книги */
		public readonly title: string,
	) {
		super(app, file, 0);
	}

	/** карта конспекта; null — в конспекте есть не только главы и списки */
	parse(text: string): MapDoc | null {
		return parseOutline(text, this.title);
	}

	docLines(doc: MapDoc): string[] {
		return outlineDocLines(doc);
	}

	withLines(text: string, lines: string[]): string | null {
		return outlineLines(text, this.title) === null ? null : writeOutline(outlineFromLines(lines, this.title), text);
	}

	/** записать карту в конспект; false — в конспекте появился текст не списком (его не трогаем) */
	async write(listLines: string[], merge?: (current: string[], text: string) => string[]): Promise<boolean> {
		if (!this.file) return false;
		const apply = (text: string): string | null => {
			const cur = outlineLines(text, this.title);
			if (cur === null) return null;
			return writeOutline(outlineFromLines(merge ? merge(cur, text) : listLines, this.title), text);
		};
		const view = this.sourceView();
		if (view) {
			const text = view.editor.getValue();
			const next = apply(text);
			if (next === null) return false;
			if (next !== text) replaceMinimal(view.editor, text, next);
			return true;
		}
		let ok = true;
		await this.app.vault.process(this.file, (data) => {
			const next = apply(data);
			if (next === null) {
				ok = false;
				return data;
			}
			if (this.file) recentWrites.set(this.file.path, next);
			return next;
		});
		return ok;
	}
}
