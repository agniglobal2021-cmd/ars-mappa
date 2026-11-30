// Заглушка модуля obsidian для стенда: только то, что нужно вклейке в режиме редактирования.
import { StateField } from "@codemirror/state";

export const editorLivePreviewField = StateField.define<boolean>({ create: () => true, update: (v) => v });
export const editorInfoField = StateField.define<{ file: { path: string; basename: string } | null }>({
	create: () => ({ file: { path: "Заметка.md", basename: "Заметка" } }),
	update: (v) => v,
});
