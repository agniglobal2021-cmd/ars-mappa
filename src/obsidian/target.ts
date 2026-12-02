// Куда записывается карта: список номер index в заметке.
// Если заметка открыта в редакторе — правим через редактор (своя отмена, никаких гонок с автосохранением),
// иначе — через vault.process (атомарно: прочитать, заменить, записать).

import { App, MarkdownView, TFile } from "obsidian";
import { findMapBlocks, replaceMapBlock, splitLines } from "../core/parse";

/** что Mappa сама только что записала в заметку: вкладка с картой не перечитывает своё же */
export const recentWrites = new Map<string, string>();

export class MapTarget {
	constructor(
		private readonly app: App,
		public file: TFile | null,
		public index: number,
	) {}

	private sourceView(): MarkdownView | null {
		const file = this.file;
		if (!file) return null;
		let found: MarkdownView | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view;
			if (!found && v instanceof MarkdownView && v.file?.path === file.path && v.getMode() === "source") found = v;
		});
		return found;
	}

	/** текущий текст заметки (из редактора, если она открыта) */
	async read(): Promise<string | null> {
		if (!this.file) return null;
		const view = this.sourceView();
		if (view) return view.editor.getValue();
		return this.app.vault.read(this.file);
	}

	/** заменить строки списка карты; false — карты в заметке больше нет */
	async write(listLines: string[]): Promise<boolean> {
		if (!this.file) return false;
		const view = this.sourceView();
		if (view) {
			const editor = view.editor;
			const text = editor.getValue();
			const lines = splitLines(text);
			const block = findMapBlocks(lines)[this.index];
			if (!block) return false;
			const current = lines.slice(block.startLine, block.endLine + 1).join("\n");
			const next = listLines.join("\n");
			if (current !== next) {
				editor.replaceRange(next, { line: block.startLine, ch: 0 }, { line: block.endLine, ch: lines[block.endLine].length });
			}
			return true;
		}
		let ok = true;
		await this.app.vault.process(this.file, (data) => {
			const next = replaceMapBlock(data, this.index, listLines);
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
