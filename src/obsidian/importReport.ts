// После импорта карты — что получилось и что не перенеслось. Окно, а не всплывашка:
// на iPad всплывашка исчезает раньше, чем успеваешь её прочитать.

import { Modal, TFile } from "obsidian";
import { plural } from "../core/board";
import { ImportResult } from "../core/importer";
import type MappaPlugin from "../main";

export class ImportReport extends Modal {
	/** всё своё — в одном поле: имена не должны совпасть со служебными у окна Obsidian */
	private readonly mappa: { plugin: MappaPlugin; fileName: string; result: ImportResult; files: TFile[] };

	constructor(plugin: MappaPlugin, fileName: string, result: ImportResult, files: TFile[]) {
		super(plugin.app);
		this.mappa = { plugin, fileName, result, files };
	}

	onOpen() {
		const { plugin, fileName, result, files } = this.mappa;
		this.modalEl.addClass("mappa-import-report");
		this.titleEl.setText("Импорт карты");
		const el = this.contentEl;
		el.empty();
		const folder = plugin.folderPath() || "корень хранилища";
		const open = (f: TFile) => {
			this.close();
			void plugin.openMapTab(f);
		};
		if (files.length > 1) {
			// несколько листов XMind — несколько карт: каждую можно открыть отсюда
			el.createEl("p", { text: `«${fileName}» (${result.format}) → ${files.length} ${plural(files.length, ["карта", "карты", "карт"])} в папке «${folder}»:` });
			const list = el.createDiv({ cls: "mappa-import-maps" });
			for (const f of files) {
				const b = list.createEl("button", { text: f.basename, cls: "mappa-import-map" });
				b.setAttribute("aria-label", `Открыть карту «${f.basename}»`);
				b.addEventListener("click", () => open(f));
			}
		} else {
			el.createEl("p", { text: `«${fileName}» (${result.format}) → карта «${files[0]?.basename ?? ""}» в папке «${folder}».` });
		}
		el.createEl("p", { text: `Перенесено тем: ${result.count}. Заметки к темам стали пояснениями, ссылки остались ссылками, цвета и значки — ближайшими из палитры Mappa.` });
		if (result.skipped.length) {
			el.createEl("p", { text: "Не перенесено:" });
			const ul = el.createEl("ul");
			for (const s of result.skipped) ul.createEl("li", { text: s });
		} else el.createEl("p", { text: "Перенесено всё." });
		const buttons = el.createDiv({ cls: "mappa-import-buttons" });
		const close = buttons.createEl("button", { text: "Закрыть" });
		close.addEventListener("click", () => this.close());
		if (files.length === 1) {
			const b = buttons.createEl("button", { text: "Открыть карту", cls: "mod-cta" });
			b.addEventListener("click", () => open(files[0]));
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}
