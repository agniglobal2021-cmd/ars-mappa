// «?» — жесты прямо поверх карты или схемы (0.8). Окно в духе листов Mappa: заголовок, ✕,
// строки «жест — что делает», «Понятно». В первый раз после обновления показывается само —
// с коротким «Новое»; потом только по «?» в углу.

import { bindTap, el } from "./dom";

/** какую подсказку пользователь уже видел: новая версия жестов — показать ещё раз, сама */
export const HELP_VERSION = "1.3";

export interface GestureRow {
	/** жест или место: «Двойное касание», «Уголок» */
	gesture: string;
	does: string;
	/** клавиши iPad: на iPhone строки нет */
	keys?: boolean;
}

export const MAP_GESTURES: GestureRow[] = [
	{ gesture: "Касание", does: "выбрать карточку. Ещё касание — писать в ней" },
	{ gesture: "Двойное касание", does: "по пустому месту — новая карточка прямо там" },
	{ gesture: "Долгое касание", does: "всё о карточке: изменить, прикрепить, связать, удалить — то же, что «⋯»" },
	{ gesture: "Долгое касание пустого места", does: "и вести — рамка: несколько карточек «Рукой» поедут вместе" },
	{ gesture: "Тянуть карточку", does: "переставить среди соседей. На другую карточку — станет её веткой. У «Рукой» — встанет, где отпустишь" },
	{ gesture: "«+» по бокам", does: "новая ветка с этой стороны" },
	{ gesture: "Уголок выбранной", does: "тянуть — размер. Двойное касание — размер сам" },
	{ gesture: "Значок колоды", does: "войти в древо за дверью. «Выше» — вернуться" },
	{ gesture: "Окно заметки", does: "ещё касание — писать прямо в окне. Лист — рисовать во весь экран" },
	{ gesture: "Источник", does: "книга, цитата или сайт: ещё касание — книга на этом месте или страница" },
	{ gesture: "Щипок", does: "крупнее и мельче. Палец по пустому месту — двигать карту" },
	{
		gesture: "Клавиатура",
		does: "Tab — ветка, Return — рядом, пробел — писать, стрелки — по карте, ⌘⇧↑↓ — выше и ниже, ⌘↑↓ — свернуть и развернуть, ⌘Z и ⇧⌘Z — отменить и вернуть",
		keys: true,
	},
];

export const SCHEMA_GESTURES: GestureRow[] = [
	{ gesture: "Касание", does: "выбрать узел (в «Смотреть» — сводка). Ещё касание — подпись или открыть" },
	{ gesture: "Двойное касание", does: "в «Выборе» по пустому месту — новый узел" },
	{ gesture: "Долгое касание", does: "«Свойства»: всё об узле, области или связи" },
	{ gesture: "Тянуть узел", does: "в «Выборе» — переставить. От пустого места — рамка: выбрать несколько" },
	{ gesture: "«Связь»", does: "тяни от узла к узлу. Касание линии — её тип и подпись" },
	{ gesture: "«Область»", does: "обведи узлы пальцем" },
	{ gesture: "Щипок", does: "крупнее и мельче. Двумя пальцами — двигать; в «Смотреть» — и одним" },
	{
		gesture: "Клавиатура",
		does: "стрелки — к соседнему узлу, ⇧ и стрелки — сдвинуть (в «Выборе»), Return — открыть, пробел — подпись, ⌘Z и ⇧⌘Z — отменить и вернуть",
		keys: true,
	},
];

export const BOARD_GESTURES: GestureRow[] = [
	{ gesture: "Касание", does: "выбрать. Ещё касание: древо или схема — войти, окно заметки — писать прямо в нём, лист — рисовать, источник — книга на месте, текст — править (в «Выборе»)" },
	{ gesture: "Двойное касание", does: "в «Выборе» по пустому месту — текст прямо там" },
	{ gesture: "Долгое касание", does: "«Свойства»: всё об элементе" },
	{ gesture: "Тянуть", does: "в «Выборе» — переставить. От пустого места — рамка: выбрать несколько" },
	{ gesture: "Уголок выбранного", does: "тянуть — размер окна, карты, картинки или текста. Двойное касание — размер сам" },
	{ gesture: "«＋ Добавить»", does: "текст, древо или схема, заметка, картинка, рукописный лист, источник" },
	{ gesture: "Мини-карта", does: "где ты на большой доске; коснись или веди — туда" },
	{ gesture: "Щипок", does: "крупнее и мельче. Двумя пальцами — двигать; в «Смотреть» — и одним" },
	{
		gesture: "Клавиатура",
		does: "стрелки — к соседнему, ⇧ и стрелки — сдвинуть (в «Выборе»), Return — открыть, пробел — править текст, ⌘Z и ⇧⌘Z — отменить и вернуть",
		keys: true,
	},
];

/** первая открытая доска (0.10) — что это и с чего начать */
export const NEWS_BOARD: string[] = [
	"Доска — холст для всего: деревья и схемы живыми окнами, заметки, картинки, свободный текст.",
	"«＋ Добавить» внизу — древо, заметку, картинку. Ещё касание выбранного древа — войти, «Выше» — назад на доску.",
	"Уголок выбранного — размер. На большой доске в углу мини-карта: где ты, касание — туда.",
];

/** что нового в 1.1–1.3 — только в первый показ после обновления */
export const NEWS_13: string[] = [
	"«Стиль» → «Структура»: у каждой ветки своя — по порядку, в обе стороны, линия времени, рыбья кость, таблица или «Рукой».",
	"Линия времени: перетащи ветку через ось — встанет с той стороны, соседи не перескакивают. В «Структура» — ось вниз, все с одной стороны, шаг.",
	"«Рукой»: карточка встаёт, где отпустишь. Долгое касание пустого места и вести — рамка: несколько карточек едут вместе.",
];

/** что нового в 1.0 */
export const NEWS_10: string[] = [
	"«Выгрузить» вверху: картинкой, PDF, Markdown, OPML и XMind — файл ложится к вложениям.",
	"«Показ» — карта, схема или доска по шагам во весь экран. На iPhone — в меню вкладки.",
	"Клавиатура iPad: стрелки — по карте, ⌘Z и ⇧⌘Z, ⌘⇧↑↓ — ветка выше и ниже.",
];

/** что поменялось в 0.8 */
export const NEWS_08: string[] = [
	"Панель у выбранной карточки: «+ Ветка», «+ Рядом», «Стиль», «⋯». На iPhone — внизу экрана.",
	"Клавиатура больше не закрывает карточку: карта сама поднимает её повыше.",
	"Карта открывается там же, где её оставили.",
];

export class GestureHelp {
	private veil: HTMLElement | null = null;
	private offKey: (() => void) | null = null;

	constructor(
		private readonly parent: HTMLElement,
		private readonly rows: GestureRow[],
		private readonly onClose?: () => void,
	) {}

	get isOpen(): boolean {
		return !!this.veil;
	}

	/** news — строки «Новое» сверху (первый показ после обновления) */
	show(news: string[] = []) {
		this.close(true);
		const d = this.parent.ownerDocument;
		const veil = el(d, "div", "mappa-help-veil");
		const box = el(d, "div", "mappa-sheet mappa-help");
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-label", "Жесты");
		const head = el(d, "div", "mappa-sheet-head");
		head.appendChild(el(d, "div", "mappa-sheet-title", "Жесты"));
		const x = el(d, "button", "mappa-btn mappa-sheet-close", "✕");
		x.type = "button";
		x.setAttribute("aria-label", "Закрыть");
		bindTap(x, () => this.close());
		head.appendChild(x);
		box.appendChild(head);
		if (news.length) {
			const n = el(d, "div", "mappa-help-news");
			n.appendChild(el(d, "div", "mappa-help-news-title", "Новое"));
			for (const line of news) n.appendChild(el(d, "div", "mappa-help-news-line", line));
			box.appendChild(n);
		}
		const list = el(d, "div", "mappa-help-list");
		const phone = d.body.classList.contains("is-phone");
		for (const r of this.rows) {
			if (r.keys && phone) continue;
			const row = el(d, "div", "mappa-help-row");
			row.append(el(d, "div", "mappa-help-what", r.gesture), el(d, "div", "mappa-help-does", r.does));
			list.appendChild(row);
		}
		box.appendChild(list);
		const ok = el(d, "button", "mappa-btn mod-cta mappa-help-ok", "Понятно");
		ok.type = "button";
		bindTap(ok, () => this.close());
		box.appendChild(ok);
		veil.appendChild(box);
		// касание мимо окна — закрыть; карта под окном жестов не получает
		veil.addEventListener("pointerdown", (e) => {
			e.stopPropagation();
			if (e.target === veil) e.preventDefault();
		});
		veil.addEventListener("pointerup", (e) => {
			e.stopPropagation();
			if (e.target === veil) this.close();
		});
		veil.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
		veil.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				this.close();
			}
		};
		d.addEventListener("keydown", key, true);
		this.offKey = () => d.removeEventListener("keydown", key, true);
		this.parent.appendChild(veil);
		this.veil = veil;
		ok.focus({ preventScroll: true });
	}

	close(silent = false) {
		if (!this.veil) return;
		this.veil.remove();
		this.veil = null;
		this.offKey?.();
		this.offKey = null;
		if (!silent) this.onClose?.();
	}
}

/** «?» в углу: открывает жесты. Виден, пока ничего не выбрано и не печатают */
export function helpButton(parent: HTMLElement, action: () => void): HTMLButtonElement {
	const d = parent.ownerDocument;
	const b = el(d, "button", "mappa-btn mappa-help-btn", "?");
	b.type = "button";
	b.title = "Жесты";
	b.setAttribute("aria-label", "Жесты");
	bindTap(b, action);
	parent.appendChild(b);
	return b;
}
