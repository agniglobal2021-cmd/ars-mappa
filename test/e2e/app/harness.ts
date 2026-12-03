// Стенд «как в Obsidian»: настоящий плагин (src/main.ts) на классах из ./obsidian.ts.
import MappaPlugin from "../../../src/main";
import { parseList } from "../../../src/core/parse";
import { MapsView } from "../../../src/obsidian/dashboard";
import { ImportReport } from "../../../src/obsidian/importReport";
import { MapView } from "../../../src/obsidian/mapView";
import { MapModal } from "../../../src/obsidian/modal";
import { MapTarget } from "../../../src/obsidian/target";
import { App, Modal, TextFileView, WorkspaceLeaf } from "./obsidian";

declare global {
	interface Window {
		app: App;
		plugin: MappaPlugin;
		boot(files: Record<string, string>): Promise<void>;
		ribbon(title: string): void;
		command(id: string): void;
		fileText(path: string): string | null;
		filePaths(): string[];
		fileBytes(path: string): { size: number; head: number[] } | null;
		ownFields(): Record<string, string[]>;
	}
}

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
	};
};

window.boot = async (files) => {
	const app = new App();
	for (const [p, t] of Object.entries(files)) app.vault.seed(p, t);
	const root = document.getElementById("app")!;
	root.innerHTML = "";
	root.appendChild(app.workspace.el);
	window.app = app;
	const plugin = new MappaPlugin(app as never, { id: "ars-mappa", name: "Mappa", version: "test" } as never);
	window.plugin = plugin;
	(plugin as unknown as { _loaded: boolean })._loaded = true;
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
