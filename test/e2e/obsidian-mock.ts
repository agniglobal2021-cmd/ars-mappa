// Заглушка модуля obsidian для стенда: только то, что нужно вклейке в режиме редактирования.
import { StateField } from "@codemirror/state";

export const editorLivePreviewField = StateField.define<boolean>({ create: () => true, update: (v) => v });
export const editorInfoField = StateField.define<{ file: { path: string; basename: string } | null }>({
	create: () => ({ file: { path: "Заметка.md", basename: "Заметка" } }),
	update: (v) => v,
});
export class Events {
	on() {
		return {};
	}
	trigger() {}
}
export class TFile {}
export function getLinkpath(s: string): string {
	return s.split("|")[0].split("#")[0];
}

/** окошко Obsidian — на стенде пишется в события */
export class Notice {
	constructor(message: string) {
		(window as unknown as { events?: string[] }).events?.push(`notice:${message}`);
	}
}
