// Стенд «как в Obsidian»: настоящий плагин (src/main.ts) на классах из ./obsidian.ts.
import { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import MappaPlugin from "../../../src/main";
import { HELP_VERSION } from "../../../src/core/gestures";
import { parseList } from "../../../src/core/parse";
import { MapsView } from "../../../src/obsidian/dashboard";
import { ImportReport } from "../../../src/obsidian/importReport";
import { MapView } from "../../../src/obsidian/mapView";
import { MapModal } from "../../../src/obsidian/modal";
import { BOARD_TEXT, Namer } from "../../../src/obsidian/namer";
import { familyTemplate, sefirotTemplate } from "../../fixtures/schemaTemplates";
import { MapTarget } from "../../../src/obsidian/target";
import { App, Modal, TextFileView, WorkspaceLeaf, editorInfoField, editorLivePreviewField } from "./obsidian";

declare global {
	interface Window {
		app: App;
		plugin: MappaPlugin;
		/** data — настройки плагина, как в data.json; по умолчанию жесты уже видели (окно само не всплывает) */
		boot(files: Record<string, string>, data?: Record<string, unknown>): Promise<void>;
		ribbon(title: string): void;
		command(id: string): void;
		fileText(path: string): string | null;
		filePaths(): string[];
		fileBytes(path: string): { size: number; head: number[] } | null;
		ownFields(): Record<string, string[]>;
		/** большие схемы для тестов (в Mappa 1.0 заготовок нет): текст заметки */
		schemaTemplate(name: "sefirot" | "family", o?: { daat?: boolean; areas?: boolean }): string;
		/** заметка в режиме редактирования (CodeMirror 6 с расширениями плагина) */
		cmEditor(path: string): EditorView;
		/** «Привязать к…» для строки line заметки path (редактор Obsidian — над текстом в памяти) */
		bindLine(path: string, line: number): void;
		/** «Вставить карту…» для строки line заметки path */
		embedLine(path: string, line: number): void;
	}
}

window.cmEditor = (path) => {
	const app = window.app;
	const file = app.vault.getAbstractFileByPath(path);
	const host = document.createElement("div");
	host.className = "markdown-source-view mod-cm6 is-live-preview mock-cm";
	host.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:40%;overflow:auto;background:var(--background-primary);z-index:50;";
	document.body.appendChild(host);
	return new EditorView({
		parent: host,
		state: EditorState.create({
			doc: window.fileText(path) ?? "",
			extensions: [editorLivePreviewField, editorInfoField.init(() => ({ file: file as never })), ...(app.editorExtensions as Extension[])],
		}),
	});
};

/** редактор Obsidian над текстом заметки в памяти: курсор на строке line */
function memEditor(path: string, line: number) {
	const app = window.app;
	const lines = () => (window.fileText(path) ?? "").split("\n");
	return {
		getCursor: () => ({ line, ch: 0 }),
		getLine: (n: number) => lines()[n],
		replaceRange: (text: string, from: { line: number; ch: number }, to?: { line: number; ch: number }) => {
			const ls = lines();
			const l = ls[from.line];
			const end = to ? to.ch : from.ch;
			ls[from.line] = l.slice(0, from.ch) + text + l.slice(end);
			void app.vault.modify(app.vault.getAbstractFileByPath(path) as never, ls.join("\n"));
		},
	};
}

window.embedLine = (path, line) => {
	const file = window.app.vault.getAbstractFileByPath(path) as never;
	window.plugin.binder.pickEmbed(memEditor(path, line) as never, file);
};

window.bindLine = (path, line) => {
	const app = window.app;
	const file = app.vault.getAbstractFileByPath(path) as never as { path: string };
	const lines = () => (window.fileText(path) ?? "").split("\n");
	const editor = {
		getCursor: () => ({ line, ch: 0 }),
		getLine: (n: number) => lines()[n],
		replaceRange: (text: string, from: { line: number; ch: number }, to?: { line: number; ch: number }) => {
			const ls = lines();
			const l = ls[from.line];
			const end = to ? to.ch : from.ch;
			ls[from.line] = l.slice(0, from.ch) + text + l.slice(end);
			void app.vault.modify(app.vault.getAbstractFileByPath(path) as never, ls.join("\n"));
		},
	};
	window.plugin.binder.pickForLine(editor as never, file as never);
};

/** свои поля наших подклассов Obsidian сверх тех, что заводит сам Obsidian: должно быть только «mappa».
 *  Любое другое имя может совпасть со служебным свойством в новой версии Obsidian и уронить окно или вкладку */
window.ownFields = () => {
	const app = window.app;
	const plugin = window.plugin;
	const leaf = new WorkspaceLeaf(app);
	class BareText extends TextFileView {
		getViewType() {
			return "bare";
		}
		setViewData() {}
		getViewData() {
			return "";
		}
		clear() {}
	}
	const extra = (obj: object, base: object) => Object.keys(obj).filter((k) => !(k in base));
	return {
		MapModal: extra(new MapModal(plugin, parseList(["- x"]), new MapTarget(app as never, null, 0)), new Modal(app)),
		ImportReport: extra(new ImportReport(plugin, "x.opml", { format: "OPML", maps: [], count: 0, skipped: [] }, []), new Modal(app)),
		MapView: extra(new MapView(leaf as never, plugin), new BareText(leaf)),
		MapsView: extra(new MapsView(leaf as never, plugin), new BareText(leaf)),
		Namer: extra(new Namer(app as never, BOARD_TEXT, () => {}), new Modal(app)),
	};
};

window.schemaTemplate = (name, o) => {
	// id — свободные во всём хранилище, как делала заготовка в плагине
	const taken = (id: string) => window.plugin.index.hasId(id);
	return name === "family" ? familyTemplate({ taken }) : sefirotTemplate({ areas: true, ...o, taken });
};

window.boot = async (files, data) => {
	const app = new App();
	for (const [p, t] of Object.entries(files)) app.vault.seed(p, t);
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	root.appendChild(app.workspace.el);
	window.app = app;
	const plugin = new MappaPlugin(app as never, { id: "ars-mappa", name: "Mappa", version: "test" } as never);
	window.plugin = plugin;
	(plugin as unknown as { _loaded: boolean })._loaded = true;
	await plugin.saveData(data ?? { helpSeen: HELP_VERSION, boardHelpSeen: true });
	await plugin.onload();
	plugin.index.start();
	await plugin.index.ready;
};
window.ribbon = (title) => window.app.ribbon.find((r) => r.title === title)!.cb();
window.command = (id) => {
	const c = window.app.commands.get(id)! as { callback?: () => void; checkCallback?: (checking: boolean) => boolean };
	if (c.checkCallback) return void c.checkCallback(false);
	c.callback!();
};
window.fileBytes = (p) => {
	const b = window.app.vault.binary.get(p);
	return b ? { size: b.length, head: [...b.slice(0, 8)] } : null;
};
window.fileText = (p) => window.app.vault.data.get(p) ?? null;
window.filePaths = () => [...window.app.vault.data.keys()].sort();
