// «Новая схема» (0.7.0): какую заготовку взять — «Древо сефирот», «Родословная» или пустую, и как назвать.
// Заготовка — просто готовый текст заметки: её можно править как угодно.

import { App, Modal } from "obsidian";

export interface SchemaChoice {
	template: "sefirot" | "family" | "blank";
	name: string;
	/** Даат на среднем столпе */
	daat: boolean;
	/** лики, части души и столпы — областями, у каждой своя линза */
	areas: boolean;
}

const NAMES: Record<SchemaChoice["template"], string> = { sefirot: "Древо жизни", family: "Родословная", blank: "Новая схема" };

export class SchemaChooser extends Modal {
	/** всё своё — в одном поле: имена не должны совпасть со служебными у окна Obsidian */
	private readonly mappa: { done: (c: SchemaChoice) => void; choice: SchemaChoice };

	constructor(app: App, done: (c: SchemaChoice) => void) {
		super(app);
		this.mappa = { done, choice: { template: "sefirot", name: "", daat: false, areas: true } };
	}

	onOpen() {
		const m = this.mappa;
		this.modalEl.addClass("mappa-collect-modal", "mappa-schema-chooser");
		this.titleEl.setText("Новая схема");
		const box = this.contentEl.createDiv({ cls: "mappa-collect" });
		const name = box.createEl("input", { cls: "mappa-collect-name", type: "text" });
		name.placeholder = NAMES[m.choice.template];
		name.setAttribute("aria-label", "Название схемы");
		const cards = box.createDiv({ cls: "mappa-schema-cards" });
		const opts = box.createDiv({ cls: "mappa-schema-opts" });
		const check = (label: string, value: boolean, set: (v: boolean) => void) => {
			const row = opts.createEl("label", { cls: "mappa-collect-row" });
			const c = row.createEl("input", { type: "checkbox" });
			c.checked = value;
			c.addEventListener("change", () => set(c.checked));
			row.createSpan({ text: label });
		};
		check("Даат — на среднем столпе", m.choice.daat, (v) => (m.choice.daat = v));
		check("Лики, части души и столпы — областями (линзы вверху)", m.choice.areas, (v) => (m.choice.areas = v));
		const card = (id: SchemaChoice["template"], title: string, text: string) => {
			const b = cards.createEl("button", { cls: "mappa-schema-card" });
			b.type = "button";
			b.createDiv({ cls: "mappa-schema-card-title", text: title });
			b.createDiv({ cls: "mappa-schema-card-text", text });
			b.addEventListener("click", () => {
				m.choice.template = id;
				name.placeholder = NAMES[id];
				opts.toggleClass("is-hidden", id !== "sefirot");
				for (const x of Array.from(cards.children)) x.classList.remove("is-on");
				b.classList.add("is-on");
			});
			if (m.choice.template === id) b.classList.add("is-on");
		};
		card("sefirot", "Древо сефирот", "10 сефир на трёх столпах, 22 пути с буквами и арканами, поля и маршрут «Молния»");
		card("family", "Родословная", "Я, родители и четыре бабушки-дедушки: годы жизни, место, занятие; линии отца и матери — областями");
		card("blank", "Пустая", "Один узел, а дальше — свои узлы, связи и области");
		const btns = box.createDiv({ cls: "mappa-collect-buttons" });
		btns.createEl("button", { text: "Отмена" }).addEventListener("click", () => this.close());
		const go = btns.createEl("button", { cls: "mod-cta", text: "Создать" });
		go.addEventListener("click", () => {
			m.choice.name = name.value.replace(/\s+/g, " ").trim() || NAMES[m.choice.template];
			const c = { ...m.choice };
			this.close();
			m.done(c);
		});
		name.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				go.click();
			}
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}
