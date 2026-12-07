// Начало заметки в окне на карте (0.6.3): заголовки, списки, задачи, цитаты, абзацы — коротко, без свойств.
// Рисуем сами, а не движком Obsidian: окно на карте маленькое, а таких окон может быть много,
// и миниатюры дашборда и «Картинкой» должны выглядеть так же. Модуль не знает про Obsidian.

import { InlineContext, renderInline } from "./inline";

/** строки заметки без свойств (--- … --- в начале) */
export function bodyLines(text: string): string[] {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	return lines.slice(bodyStart(lines));
}

/** с какой строки начинается текст заметки (после свойств) */
function bodyStart(lines: string[]): number {
	if (/^---[ \t]*$/.test(lines[0] ?? "")) {
		for (let j = 1; j < lines.length; j++) {
			if (/^(---|\.\.\.)[ \t]*$/.test(lines[j])) return j + 1;
		}
	}
	return 0;
}

const TASK_LINE = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)(.)(\](?:[ \t]|$))/;

/** отметить пункт чек-листа в строке line (номер строки во всём тексте) или снять отметку (0.7.2).
 *  null — в этой строке нет пункта (заметку поправили, пока смотрели) */
export function toggleTaskLine(text: string, line: number): string | null {
	const nl = text.includes("\r\n") ? "\r\n" : "\n";
	const lines = text.split(/\r?\n/);
	const raw = lines[line];
	if (raw === undefined) return null;
	const m = TASK_LINE.exec(raw);
	if (!m) return null;
	lines[line] = m[1] + (m[2] === " " ? "x" : " ") + m[3] + raw.slice(m[0].length);
	return lines.join(nl);
}

/** чек-лист заметки: сколько пунктов отмечено и сколько всего (код в ``` не считаем) */
export function checklistOf(text: string): { done: number; total: number } {
	let done = 0;
	let total = 0;
	let fence = false;
	for (const line of bodyLines(text)) {
		if (/^[ \t]*(```|~~~)/.test(line)) {
			fence = !fence;
			continue;
		}
		if (fence) continue;
		const m = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[(.)\](?:[ \t]|$)/.exec(line);
		if (!m) continue;
		total++;
		if (m[1] !== " ") done++;
	}
	return { done, total };
}

/** «3/5» в шапке окна заметки, если в ней есть чек-лист; нет чек-листа — убрать */
export function setChecklist(body: HTMLElement, text: string) {
	const head = body.parentElement?.querySelector<HTMLElement>(":scope > .mappa-win-head");
	if (!head) return;
	const c = checklistOf(text);
	let el = head.querySelector<HTMLElement>(":scope > .mappa-win-count");
	if (!c.total) {
		el?.remove();
		return;
	}
	if (!el) {
		el = head.ownerDocument.createElement("span");
		el.className = "mappa-win-count";
		head.appendChild(el);
	}
	el.textContent = `${c.done}/${c.total}`;
	el.classList.toggle("is-done", c.done === c.total);
	el.setAttribute("aria-label", `Отмечено ${c.done} из ${c.total}`);
}

/** правку из окна записать, не потеряв свойства: если редактор показывал заметку без них — свойства остаются как были */
export function keepFrontmatter(old: string, edited: string): string {
	const fm = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(old);
	if (!fm || /^---[ \t]*\r?\n/.test(edited)) return edited;
	return fm[0] + edited;
}

export interface PreviewLine {
	kind: "h" | "li" | "task" | "q" | "p";
	text: string;
	/** уровень вложенности пункта (0 — верхний) */
	level: number;
	/** задача сделана */
	done?: boolean;
	/** номер нумерованного пункта ("1.") */
	num?: string;
	/** номер строки во всём тексте заметки (для отметки пункта касанием) */
	line: number;
}

/** что показать в окне: первые строки заметки по смыслу */
export function previewLines(text: string, max = 14): PreviewLine[] {
	const out: PreviewLine[] = [];
	let fence = false;
	let comment = false;
	const all = text.replace(/\r\n?/g, "\n").split("\n");
	const start = bodyStart(all);
	for (let at = start; at < all.length; at++) {
		const raw = all[at];
		if (out.length >= max) break;
		if (/^\s*(```|~~~)/.test(raw)) {
			fence = !fence;
			continue;
		}
		if (fence) continue;
		// скрытые комментарии %% … %% (метка карты, блок стилей) не показываем
		const t = raw.trim();
		if (comment) {
			if (t.includes("%%")) comment = false;
			continue;
		}
		if (t.startsWith("%%")) {
			// «%% карта %%» — одна строка; «%%стили» или «%%» — до строки с закрывающим %%
			if ((t.match(/%%/g) ?? []).length < 2) comment = true;
			continue;
		}
		if (!t) continue;
		const clean = (s: string) => s.replace(/\s*%%[\s\S]*?%%/g, "").replace(/\s\^[A-Za-z0-9-]+$/, "").trim();
		const h = /^(#{1,6})\s+(.*)$/.exec(t);
		if (h) {
			out.push({ kind: "h", text: clean(h[2]), level: h[1].length - 1, line: at });
			continue;
		}
		const indent = (/^[ \t]*/.exec(raw)?.[0] ?? "").replace(/ {4}|\t/g, "\t").replace(/ +/g, "").length;
		const task = /^[-*+]\s+\[(.)\]\s*(.*)$/.exec(t);
		if (task) {
			out.push({ kind: "task", text: clean(task[2]), level: indent, done: task[1] !== " ", line: at });
			continue;
		}
		const li = /^([-*+]|\d+[.)])\s+(.*)$/.exec(t);
		if (li) {
			const num = /^\d/.test(li[1]) ? li[1] : undefined;
			out.push({ kind: "li", text: clean(li[2]), level: indent, num, line: at });
			continue;
		}
		const q = /^>\s?(.*)$/.exec(t);
		if (q) {
			// выноска [!note] — её заголовок
			const call = /^\[![^\]]+\][+-]?\s*(.*)$/.exec(q[1]);
			out.push({ kind: "q", text: clean(call ? call[1] : q[1]), level: 0, line: at });
			continue;
		}
		out.push({ kind: "p", text: clean(t), level: 0, line: at });
	}
	return out.filter((l) => l.text !== "" || l.kind === "task");
}

/** нарисовать начало заметки в окне */
export function renderPreview(el: HTMLElement, text: string, ctx: InlineContext = {}, max = 14, title?: string) {
	const d = el.ownerDocument;
	while (el.firstChild) el.removeChild(el.firstChild);
	const lines = previewLines(text, max + 1);
	// заголовок, совпадающий с названием в шапке окна, второй раз не показываем
	const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[*_=~`]/g, "").trim();
	if (title && lines[0]?.kind === "h" && norm(lines[0].text) === norm(title)) lines.shift();
	if (lines.length > max) lines.length = max;
	if (!lines.length) {
		const e = d.createElement("span");
		e.className = "mappa-win-empty";
		e.textContent = "Пусто — открой и пиши";
		el.appendChild(e);
		return;
	}
	for (const l of lines) {
		const row = d.createElement("span");
		row.className = `mappa-pv mappa-pv-${l.kind}`;
		if (l.level && (l.kind === "li" || l.kind === "task")) row.style.paddingLeft = `${l.level * 0.9 + 0.9}em`;
		if (l.kind === "li" || l.kind === "task") {
			const m = d.createElement("span");
			m.className = "mappa-pv-mark";
			m.textContent = l.kind === "task" ? (l.done ? "☑" : "☐") : (l.num ?? "•");
			// пункт чек-листа отмечается касанием прямо в окне (0.7.2)
			if (l.kind === "task") {
				m.dataset.line = String(l.line);
				m.setAttribute("role", "checkbox");
				m.setAttribute("aria-checked", l.done ? "true" : "false");
			}
			row.appendChild(m);
			if (l.done) row.classList.add("is-done");
		}
		const t = d.createElement("span");
		t.className = "mappa-pv-text";
		renderInline(t, l.text, ctx);
		row.appendChild(t);
		el.appendChild(row);
	}
}
