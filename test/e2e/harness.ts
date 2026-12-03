// Стенд для проверки в Chromium: правка во весь экран, вклейка в заметке и режим редактирования (CodeMirror 6).
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { BoardItem, MapsBoard } from "../../src/core/board";
import { MapEditor } from "../../src/core/editor";
import { MapFigure } from "../../src/core/figure";
import { plainText, wikilinksOf } from "../../src/core/inline";
import { MapDoc } from "../../src/core/model";
import { parseList, serializeDoc } from "../../src/core/parse";
import { MapSession, SessionStore } from "../../src/core/session";
import { mapField } from "../../src/obsidian/livePreview";
import { indexText } from "../../src/core/catalog";
import { StyleGuard } from "../../src/obsidian/styleGuard";
import STYLES from "../../styles.css";
import { editorInfoField, editorLivePreviewField } from "./obsidian-mock";

declare global {
	interface Window {
		changes: string[][];
		events: string[];
		mountEditor(list: string, opts?: { editRoot?: boolean; selectRootText?: boolean; tab?: boolean }): void;
		mountFigure(list: string): void;
		mountLive(text: string): void;
		live: EditorView | null;
		editorApi: MapEditor | null;
		serialize(): string[];
		/** заметки-карты стенда: имя → строки списка */
		notes: Record<string, string[]>;
		session: MapSession<string> | null;
		mountSession(start: string, opts?: { selectPath?: number[] }): void;
		mountBoard(): void;
		board: MapsBoard | null;
		/** сохранённые картинки карт: название и PNG */
		images: { title: string; png: Uint8Array }[];
		/** стили плагина как их ставит Obsidian (тегом <style>), потом проверка */
		styleGuard(pluginCss: string | null): string;
	}
}

window.styleGuard = (pluginCss) => {
	document.querySelector('link[href="../../styles.css"]')?.remove();
	if (pluginCss !== null) {
		const s = document.createElement("style");
		s.textContent = pluginCss;
		document.head.appendChild(s);
	}
	const g = new StyleGuard(STYLES);
	g.check();
	return g.state;
};

window.changes = [];
window.events = [];
window.images = [];

/** «Картинкой» на стенде: PNG остаётся в памяти страницы */
const saveImage = async (png: Uint8Array, title: string) => {
	window.images.push({ title, png });
	return `06 Other/Archive/Files/${title} (карта).png`;
};
window.live = null;
window.editorApi = null;

const linkExists = (t: string) => t !== "Нет такой";

window.mountEditor = (list, opts = {}) => {
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	const shell = document.createElement("div");
	// во вкладке (отдельная карта) — без окна Obsidian вокруг
	shell.className = opts.tab ? "workspace-leaf-content" : "modal mappa-modal";
	shell.style.cssText = "position:fixed;inset:0;";
	const content = document.createElement("div");
	content.className = opts.tab ? "view-content mappa-map-view" : "modal-content";
	if (opts.tab) content.style.cssText = "position:absolute;inset:0;";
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
			onSaveImage: saveImage,
		},
		{ ...opts, inTab: opts.tab },
	);
	window.editorApi = ed;
	ed.start();
};

window.serialize = () => serializeDoc((window.session?.editor ?? window.editorApi)!.committedDoc());

// ── несколько деревьев с дверями: заметки в памяти ──

window.notes = {};
window.session = null;
window.board = null;

const linkName = (t: string) => t.split("|")[0].split("#")[0].trim();
const docOf = (name: string) => parseList(window.notes[name], { title: name });

const memStore: SessionStore<string> = {
	async load(ref) {
		await new Promise((r) => setTimeout(r, 20));
		return window.notes[ref] ? docOf(ref) : null;
	},
	async save(ref, doc) {
		window.notes[ref] = serializeDoc(doc);
		window.events.push(`save:${ref}`);
	},
	same: (a, b) => a === b,
	door(target, from) {
		const n = linkName(target);
		return window.notes[n] && n !== from ? n : null;
	},
	doorInfo(target, from) {
		const n = this.door(target, from);
		if (!n) return null;
		const d = docOf(n);
		return { count: [...d.walk()].length, title: plainText(d.rootLabel()) };
	},
	entrances(ref) {
		const out: { ref: string; label: string; path: number[] }[] = [];
		for (const name of Object.keys(window.notes)) {
			if (name === ref) continue;
			const d = docOf(name);
			for (const n of d.walk()) {
				if (n.isRoot) continue;
				if (wikilinksOf(n.text).some((l) => linkName(l.target) === ref)) {
					out.push({ ref: name, label: plainText(d.rootLabel()), path: d.pathOf(n) });
					break;
				}
			}
		}
		return out;
	},
	linkExists: (t) => t !== "Нет такой",
	async grow(_from, node, doc) {
		const sub = doc.extract(node);
		const name = plainText(node.text);
		await new Promise((r) => setTimeout(r, 20));
		window.notes[name] = serializeDoc(sub);
		window.events.push(`grow:${name}`);
		return { link: `[[${name}]]`, token: name };
	},
	unGrow(token) {
		delete window.notes[token];
		window.events.push(`ungrow:${token}`);
	},
};

function shell(): HTMLElement {
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	const sh = document.createElement("div");
	sh.className = "modal mappa-modal";
	sh.style.cssText = "position:fixed;inset:0;";
	const content = document.createElement("div");
	content.className = "modal-content";
	sh.appendChild(content);
	root.appendChild(sh);
	return content;
}

window.mountSession = (start, opts = {}) => {
	const content = shell();
	window.editorApi = null;
	const s = new MapSession<string>(content, memStore, {
		onDone: () => window.events.push("done"),
		onShowText: (ref) => window.events.push(`text:${ref}`),
		onOpenLink: (href, internal, from) => window.events.push(`link:${internal ? "in" : "out"}:${href}@${from}`),
		onError: (m) => window.events.push(`error:${m}`),
		onSaveImage: (png, title) => saveImage(png, title),
	});
	window.session = s;
	s.start(start, docOf(start), { selectPath: opts.selectPath ?? null });
};

window.mountBoard = () => {
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	const leaf = document.createElement("div");
	leaf.className = "workspace-leaf-content";
	leaf.style.cssText = "position:fixed;inset:0;";
	const content = document.createElement("div");
	content.className = "view-content mappa-maps-view";
	content.style.cssText = "position:absolute;inset:0;overflow-y:auto;";
	leaf.appendChild(content);
	root.appendChild(leaf);
	const day = 86400000;
	const now = Date.now();
	const items: BoardItem[] = [];
	const names = Object.keys(window.notes);
	names.forEach((name, k) => {
		const text = `%% карта %%\n${window.notes[name].join("\n")}\n`;
		const [m] = indexText(`${name}.md`, name, text, true);
		const entrances = memStore.entrances(name).map((e) => e.label);
		items.push({
			key: `${name}.md#0`,
			title: m.title,
			note: name,
			standalone: !name.startsWith("Заметка"),
			entrances,
			doors: m.links.filter((l) => memStore.door(l.target, name)).length,
			count: m.count,
			mtime: now - k * day * 1.3,
			src: m.src,
			heading: m.heading,
			texts: m.texts,
		});
	});
	window.board = new MapsBoard(content, {
		onOpen: (item, path) => window.events.push(`open:${item.note}:${path ? path.join(".") : "-"}`),
		onNew: () => window.events.push("new"),
		onMenu: (item) => window.events.push(`menu:${item.note}`),
		doorOf: (item, t) => memStore.doorInfo(t, item.note),
		linkExists: () => true,
	});
	window.board.setItems(items, true);
};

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
		onSaveImage: saveImage,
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
	doorInfo: () => null,
	saveMapImage: (png: Uint8Array, title: string) => saveImage(png, title),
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
