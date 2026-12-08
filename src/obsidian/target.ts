// Куда записывается карта: список номер index в заметке.
// Если заметка открыта в редакторе — правим через редактор (своя отмена, никаких гонок с автосохранением),
// иначе — через vault.process (атомарно: прочитать, заменить, записать).

import { App, MarkdownView, TFile } from "obsidian";
import { FORMAT_VERSION, findMapBlocks, replaceMapBlock, splitLines } from "../core/parse";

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
