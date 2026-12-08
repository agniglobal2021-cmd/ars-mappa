// «Выгрузить» (1.0): лист выбора поверх карты, схемы или доски — как окно «Жесты»: заголовок, ✕,
// крупные кнопки «формат — что выйдет». Касание мимо или Escape — закрыть.

import { bindTap, el } from "./dom";
import { ExportInfo, ExportKind } from "./exportDoc";

export class ExportSheet {
	private veil: HTMLElement | null = null;
	private offKey: (() => void) | null = null;

	constructor(
		private readonly parent: HTMLElement,
		private readonly onPick: (kind: ExportKind) => void,
		private readonly onClose?: () => void,
	) {}

	get isOpen(): boolean {
		return !!this.veil;
	}

	show(items: ExportInfo[], title = "Выгрузить") {
		this.close(true);
		const d = this.parent.ownerDocument;
		const veil = el(d, "div", "mappa-help-veil mappa-export-veil");
		const box = el(d, "div", "mappa-sheet mappa-help mappa-export");
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-label", title);
		const head = el(d, "div", "mappa-sheet-head");
		head.appendChild(el(d, "div", "mappa-sheet-title", title));
		const x = el(d, "button", "mappa-btn mappa-sheet-close", "✕");
		x.type = "button";
		x.setAttribute("aria-label", "Закрыть");
		bindTap(x, () => this.close());
		head.appendChild(x);
		box.appendChild(head);
		for (const it of items) {
			const b = el(d, "button", `mappa-btn mappa-sheet-item mappa-export-item mappa-export-${it.kind}`);
			b.type = "button";
			b.setAttribute("aria-label", it.label);
			b.title = it.does;
			b.append(el(d, "span", "mappa-export-label", it.label), el(d, "span", "mappa-export-does", it.does));
			bindTap(b, () => {
				this.close(true);
				this.onPick(it.kind);
			});
			box.appendChild(b);
		}
		box.appendChild(el(d, "div", "mappa-sheet-note", "Файл ляжет в папку вложений Obsidian — туда же, где картинки карт."));
		veil.appendChild(box);
		// касание мимо листа — закрыть; карта под листом его не получает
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
		(box.querySelector(".mappa-export-item") as HTMLElement | null)?.focus({ preventScroll: true });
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
