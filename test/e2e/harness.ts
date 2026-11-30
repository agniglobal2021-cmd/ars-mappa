// Стенд для проверки в Chromium: правка во весь экран, вклейка в заметке и режим редактирования (CodeMirror 6).
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MapEditor } from "../../src/core/editor";
import { MapFigure } from "../../src/core/figure";
import { MapDoc } from "../../src/core/model";
import { parseList, serializeDoc } from "../../src/core/parse";
import { mapField } from "../../src/obsidian/livePreview";
import { editorInfoField, editorLivePreviewField } from "./obsidian-mock";

declare global {
	interface Window {
		changes: string[][];
		events: string[];
		mountEditor(list: string, opts?: { editRoot?: boolean; selectRootText?: boolean }): void;
		mountFigure(list: string): void;
		mountLive(text: string): void;
		live: EditorView | null;
		editorApi: MapEditor | null;
		serialize(): string[];
	}
}

window.changes = [];
window.events = [];
window.live = null;
window.editorApi = null;

const linkExists = (t: string) => t !== "Нет такой";

window.mountEditor = (list, opts = {}) => {
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	const shell = document.createElement("div");
	shell.className = "modal mappa-modal";
	shell.style.cssText = "position:fixed;inset:0;";
	const content = document.createElement("div");
	content.className = "modal-content";
	shell.appendChild(content);
	root.appendChild(shell);
	const doc = parseList(list.split("\n"), { title: "Заметка" });
	const ed = new MapEditor(
		content,
		doc,
		{
			onChange: (d: MapDoc) => window.changes.push(serializeDoc(d)),
			onDone: () => window.events.push("done"),
			onShowText: () => window.events.push("text"),
			onOpenLink: (href: string, internal: boolean) => window.events.push(`link:${internal ? "in" : "out"}:${href}`),
			linkExists,
		},
		opts,
	);
	window.editorApi = ed;
	ed.start();
};

window.serialize = () => serializeDoc(window.editorApi!.committedDoc());

window.mountFigure = (list) => {
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	const page = document.createElement("div");
	page.className = "note markdown-rendered";
	page.innerHTML = `<h1 class="inline-title">Tria prima</h1><p>Все вещи, учил Парацельс, состоят из трёх начал: то, что в вещи горит, то, что течёт и связывает, и то, что остаётся, когда огонь погас.</p>`;
	root.appendChild(page);
	const doc = parseList(list.split("\n"), { title: "Tria prima" });
	new MapFigure(page, doc, {
		onOpen: () => window.events.push("open"),
		onShowText: () => window.events.push("text"),
		onOpenLink: (href, internal) => window.events.push(`link:${internal ? "in" : "out"}:${href}`),
		linkExists,
	});
	const p = document.createElement("p");
	p.textContent = "Схема выросла из учения арабских алхимиков о сере и ртути.";
	page.appendChild(p);
};

const fakePlugin = {
	useTabs: () => true,
	linkExists: (t: string) => linkExists(t),
	openLink: (href: string, internal: boolean) => window.events.push(`link:${internal ? "in" : "out"}:${href}`),
	openEditorInView: (_v: EditorView, index: number) => window.events.push(`open:${index}`),
};

window.mountLive = (text) => {
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	const page = document.createElement("div");
	page.className = "note markdown-source-view mod-cm6 is-live-preview";
	root.appendChild(page);
	window.live = new EditorView({
		state: EditorState.create({
			doc: text,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			extensions: [editorLivePreviewField, editorInfoField, mapField(fakePlugin as any), EditorView.lineWrapping],
		}),
		parent: page,
	});
};
