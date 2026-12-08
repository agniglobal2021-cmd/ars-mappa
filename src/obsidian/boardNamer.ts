// «Новая доска» (0.10): как назвать — и сразу во вкладку.
// Доска — обычная заметка под меткой `%% доска %%`: список элементов, каждый на своём месте.

import { App, Modal } from "obsidian";

export const NEW_BOARD_NAME = "Новая доска";

export class BoardNamer extends Modal {
	/** всё своё — в одном поле: имена не должны совпасть со служебными у окна Obsidian */
	private readonly mappa: { done: (name: string) => void };

	constructor(app: App, done: (name: string) => void) {
		super(app);
		this.mappa = { done };
	}

	onOpen() {
		this.modalEl.addClass("mappa-collect-modal", "mappa-board-namer");
		this.titleEl.setText("Новая доска");
		const box = this.contentEl.createDiv({ cls: "mappa-collect" });
		box.createDiv({
			cls: "mappa-collect-note",
			text: "Холст для всего: деревья и схемы живыми окнами, заметки, картинки, свободный текст — каждое на своём месте.",
		});
		const name = box.createEl("input", { cls: "mappa-collect-name", type: "text" });
		name.placeholder = NEW_BOARD_NAME;
		name.setAttribute("aria-label", "Название доски");
		const btns = box.createDiv({ cls: "mappa-collect-buttons" });
		btns.createEl("button", { text: "Отмена" }).addEventListener("click", () => this.close());
		const go = btns.createEl("button", { cls: "mod-cta", text: "Создать" });
		go.addEventListener("click", () => {
			const n = name.value.replace(/\s+/g, " ").trim() || NEW_BOARD_NAME;
			this.close();
			this.mappa.done(n);
		});
		name.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				go.click();
			}
		});
		window.setTimeout(() => name.isConnected && name.focus(), 30);
	}

	onClose() {
		this.contentEl.empty();
	}
}
