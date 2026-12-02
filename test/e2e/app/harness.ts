// Стенд «как в Obsidian»: настоящий плагин (src/main.ts) на классах из ./obsidian.ts.
import MappaPlugin from "../../../src/main";
import { App } from "./obsidian";

declare global {
	interface Window {
		app: App;
		plugin: MappaPlugin;
		boot(files: Record<string, string>): Promise<void>;
		ribbon(title: string): void;
		command(id: string): void;
		fileText(path: string): string | null;
		filePaths(): string[];
	}
}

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
window.command = (id) => window.app.commands.get(id)!.callback!();
window.fileText = (p) => window.app.vault.data.get(p) ?? null;
window.filePaths = () => [...window.app.vault.data.keys()].sort();
