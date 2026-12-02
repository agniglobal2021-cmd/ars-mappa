// Стили плагина всегда той же версии, что и код. Obsidian берёт styles.css из папки плагина,
// но на iPad там может остаться старый файл (BRAT, синхронизация папки .obsidian, кэш до перезапуска):
// тогда новый код рисуется старыми стилями — карточек нет, «+» в углу. Здесь проверяем, что на странице
// стоят именно эти стили; если нет — старые выключаем и ставим свои, встроенные в main.js.

const MARK = "Mappa — карты мыслей для Obsidian";

export class StyleGuard {
	private injected: HTMLStyleElement | null = null;
	private disabled: HTMLStyleElement[] = [];
	/** что было при последней проверке — для команды «Проверить дашборд» */
	state = "не проверялись";

	constructor(private readonly css: string) {}

	check(doc: Document = document) {
		const want = this.css.trim();
		const ours = [...doc.head.querySelectorAll("style")].filter((s) => s !== this.injected && (s.textContent ?? "").includes(MARK));
		const fresh = ours.some((s) => (s.textContent ?? "").includes(want));
		if (fresh) {
			// файл стилей свежий — встроенные не нужны
			this.injected?.remove();
			this.injected = null;
			this.state = "из styles.css, свежие";
			return;
		}
		for (const s of ours) {
			if (!s.disabled) {
				s.disabled = true;
				this.disabled.push(s);
			}
		}
		if (!this.injected) {
			const el = doc.createElement("style");
			el.id = "mappa-styles";
			el.textContent = this.css;
			doc.head.appendChild(el);
			this.injected = el;
		}
		this.state = ours.length ? "styles.css устарел — стоят встроенные" : "styles.css не загружен — стоят встроенные";
	}

	remove() {
		this.injected?.remove();
		this.injected = null;
		for (const s of this.disabled) s.disabled = false;
		this.disabled = [];
	}
}
