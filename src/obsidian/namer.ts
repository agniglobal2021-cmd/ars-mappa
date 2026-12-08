// «Новая доска» (0.10) и «Новая схема» (1.0): как назвать — и сразу во вкладку.
// Доска — заметка под меткой `%% доска %%`, схема — под `%% схема %%`: список, каждое на своём месте.

import { App, Modal } from "obsidian";

export const NEW_BOARD_NAME = "Новая доска";
export const NEW_SCHEMA_NAME = "Новая схема";

export interface NamerText {
	/** заголовок окна */
	title: string;
	/** что это, одной фразой */
	note: string;
	/** имя, если ничего не написать */
	fallback: string;
	/** подпись поля для экранного чтения */
	label: string;
}

export const BOARD_TEXT: NamerText = {
	title: "Новая доска",
	note: "Холст для всего: деревья и схемы живыми окнами, заметки, картинки, свободный текст — каждое на своём месте.",
	fallback: NEW_BOARD_NAME,
	label: "Название доски",
};

export const SCHEMA_TEXT: NamerText = {
	title: "Новая схема",
	note: "Узлы на своих местах, связи разных типов, области и линзы — для любой темы. Начинается с одного узла.",
	fallback: NEW_SCHEMA_NAME,
	label: "Название схемы",
};

export class Namer extends Modal {
	/** всё своё — в одном поле: имена не должны совпасть со служебными у окна Obsidian */
	private readonly mappa: { done: (name: string) => void; text: NamerText };

	constructor(app: App, text: NamerText, done: (name: string) => void) {
		super(app);
		this.mappa = { done, text };
	}

	onOpen() {
		const t = this.mappa.text;
		this.modalEl.addClass("mappa-collect-modal", "mappa-namer");
		this.titleEl.setText(t.title);
		const box = this.contentEl.createDiv({ cls: "mappa-collect" });
		box.createDiv({ cls: "mappa-collect-note", text: t.note });
		const name = box.createEl("input", { cls: "mappa-collect-name", type: "text" });
		name.placeholder = t.fallback;
		name.setAttribute("aria-label", t.label);
		const btns = box.createDiv({ cls: "mappa-collect-buttons" });
		btns.createEl("button", { text: "Отмена" }).addEventListener("click", () => this.close());
		const go = btns.createEl("button", { cls: "mod-cta", text: "Создать" });
		go.addEventListener("click", () => {
			const n = name.value.replace(/\s+/g, " ").trim() || t.fallback;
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
