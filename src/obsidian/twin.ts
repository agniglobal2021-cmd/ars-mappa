// «Такая карта уже есть» (0.6.4): новая карта получила имя существующей — спросить, что делать,
// чтобы не плодить «Путь воина» и «Путь воина 2».

import { App, Modal } from "obsidian";

export type TwinChoice = "use" | "new";

class TwinModal extends Modal {
	private readonly mappa: { name: string; use: string; done: (c: TwinChoice) => void; chosen: boolean };

	constructor(app: App, name: string, use: string, done: (c: TwinChoice) => void) {
		super(app);
		this.mappa = { name, use, done, chosen: false };
	}

	onOpen() {
		const m = this.mappa;
		this.modalEl.addClass("mappa-collect-modal", "mappa-twin-modal");
		this.titleEl.setText("Такая карта уже есть");
		const box = this.contentEl.createDiv({ cls: "mappa-collect" });
		box.createDiv({ cls: "mappa-collect-note", text: `Карта «${m.name}» уже есть. ${m.use} её или создать новую?` });
		const btns = box.createDiv({ cls: "mappa-collect-buttons" });
		const pick = (c: TwinChoice) => {
			m.chosen = true;
			this.close();
			m.done(c);
		};
		btns.createEl("button", { text: "Создать новую" }).addEventListener("click", () => pick("new"));
		btns.createEl("button", { cls: "mod-cta", text: `${m.use} её` }).addEventListener("click", () => pick("use"));
	}

	onClose() {
		this.contentEl.empty();
		// закрыли без выбора — карта остаётся, как сделали
		if (!this.mappa.chosen) this.mappa.done("new");
	}
}

/** спросить: взять существующую карту («Вставить» / «Открыть») или оставить новую */
export function askTwin(app: App, name: string, use: string): Promise<TwinChoice> {
	return new Promise((resolve) => new TwinModal(app, name, use, resolve).open());
}
