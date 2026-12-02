// Печать прямо в карточке. Раньше поверх карточки лежало отдельное поле (textarea): Obsidian и тема
// оформляют поля по-своему (у темы Ars Memoria — вдавленная рамка и фон в окнах), поле выходило
// меньше текста, текст уходил на вторую строку, и видно было только последние буквы.
// Теперь правится сам текст карточки: тот же шрифт, те же отступы, карточка растёт вместе с текстом.

export interface CardInputHandlers {
	/** текст поменялся */
	onInput(): void;
	/** Return (в многострочной — не бывает: там Return переносит строку) */
	onEnter(): void;
	/** остальные клавиши: Tab, Escape, Backspace в пустой */
	onKey(e: KeyboardEvent): void;
	/** фокус ушёл из карточки */
	onBlur(): void;
}

export interface AttachOptions {
	placeholder: string;
	/** пояснение: Return переносит строку */
	multiline?: boolean;
	/** выделить весь текст — печать заменит его */
	selectAll?: boolean;
}

/** текст правящейся карточки: переносы — из <br> и блоков, неразрывные пробелы — обычные */
export function readEditable(el: HTMLElement): string {
	let out = "";
	const walk = (n: Node) => {
		if (n.nodeType === 3) out += (n as Text).data;
		else if (n.nodeName === "BR") out += "\n";
		else if (n.nodeType === 1) {
			const block = /^(DIV|P|LI)$/.test(n.nodeName);
			if (block && out && !out.endsWith("\n")) out += "\n";
			n.childNodes.forEach(walk);
		}
	};
	el.childNodes.forEach(walk);
	// последний <br> браузер ставит, чтобы показать пустую строку в конце
	if (el.lastChild?.nodeName === "BR" && out.endsWith("\n")) out = out.slice(0, -1);
	return out.replace(/ /g, " ");
}

let plaintextOnly: boolean | null = null;
function supportsPlaintextOnly(d: Document): boolean {
	if (plaintextOnly === null) {
		const probe = d.createElement("span");
		try {
			probe.contentEditable = "plaintext-only";
			plaintextOnly = probe.contentEditable === "plaintext-only";
		} catch {
			plaintextOnly = false;
		}
	}
	return plaintextOnly;
}

export class CardInput {
	/** текст карточки, в который сейчас печатают; null — правки нет */
	el: HTMLElement | null = null;
	multiline = false;
	private off: (() => void)[] = [];

	constructor(private readonly h: CardInputHandlers) {}

	/** сделать текст карточки полем: в нём сырой Markdown мысли */
	attach(el: HTMLElement, value: string, o: AttachOptions) {
		this.detach();
		this.el = el;
		this.multiline = !!o.multiline;
		el.classList.add("mappa-input");
		el.classList.remove("is-empty");
		el.textContent = value;
		el.contentEditable = supportsPlaintextOnly(el.ownerDocument) ? "plaintext-only" : "true";
		el.setAttribute("role", "textbox");
		el.setAttribute("aria-label", "Текст мысли");
		if (this.multiline) el.setAttribute("aria-multiline", "true");
		el.setAttribute("enterkeyhint", this.multiline ? "enter" : "next");
		el.setAttribute("autocapitalize", "sentences");
		el.dataset.placeholder = o.placeholder;
		el.spellcheck = true;
		this.markBlank();
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
			el.addEventListener(type, fn as EventListener);
			this.off.push(() => el.removeEventListener(type, fn as EventListener));
		};
		on("beforeinput", (e) => {
			const t = (e as InputEvent).inputType;
			if (t === "insertParagraph" || t === "insertLineBreak") {
				e.preventDefault();
				if (this.multiline) this.insert("\n");
				else this.h.onEnter();
			}
		});
		on("input", () => {
			const v = this.value;
			if (!this.multiline && v.includes("\n")) {
				// клавиатура вставила перенос вместо нажатия Return
				this.value = v.replace(/\n/g, "");
				this.caretToEnd();
				this.h.onEnter();
				return;
			}
			this.markBlank();
			this.h.onInput();
		});
		on("keydown", (e) => {
			if (e.isComposing) return;
			if (e.key === "Enter" && !e.shiftKey && !this.multiline) {
				e.preventDefault();
				this.h.onEnter();
				return;
			}
			if (e.key === "Enter" && this.multiline) {
				e.preventDefault();
				this.insert("\n");
				return;
			}
			this.h.onKey(e);
		});
		// вставка — только текст, без оформления и (в обычной мысли) без переносов
		on("paste", (e) => {
			const text = e.clipboardData?.getData("text/plain");
			if (text === undefined) return;
			e.preventDefault();
			this.insert(this.multiline ? text.replace(/\r\n?/g, "\n") : text.replace(/\s*[\r\n]+\s*/g, " "));
		});
		on("focusout", () => this.h.onBlur());
		this.select(!!o.selectAll);
	}

	/** правка кончилась: текст карточки снова обычный */
	detach() {
		for (const f of this.off) f();
		this.off = [];
		const el = this.el;
		this.el = null;
		if (!el) return;
		el.removeAttribute("contenteditable");
		el.removeAttribute("role");
		el.removeAttribute("aria-label");
		el.removeAttribute("aria-multiline");
		el.removeAttribute("enterkeyhint");
		el.removeAttribute("autocapitalize");
		el.classList.remove("mappa-input", "is-blank");
		delete el.dataset.placeholder;
	}

	get value(): string {
		return this.el ? readEditable(this.el) : "";
	}

	set value(v: string) {
		if (!this.el) return;
		this.el.textContent = v;
		this.markBlank();
	}

	get focused(): boolean {
		const el = this.el;
		return !!el && el.ownerDocument.activeElement === el;
	}

	contains(target: EventTarget | null): boolean {
		return !!this.el && target instanceof Node && this.el.contains(target);
	}

	focus() {
		this.el?.focus({ preventScroll: true });
	}

	blur() {
		if (this.focused) this.el!.blur();
	}

	/** курсор в конец или весь текст выделен */
	select(all: boolean) {
		const el = this.el;
		if (!el) return;
		const d = el.ownerDocument;
		const sel = d.getSelection();
		if (!sel) return;
		const r = d.createRange();
		r.selectNodeContents(el);
		if (!all) r.collapse(false);
		sel.removeAllRanges();
		sel.addRange(r);
	}

	caretToEnd() {
		this.select(false);
	}

	/** вставить текст на место курсора (с отменой браузера, если она есть) */
	private insert(text: string) {
		const el = this.el;
		if (!el) return;
		const d = el.ownerDocument;
		let done = false;
		try {
			done = d.execCommand("insertText", false, text);
		} catch {
			done = false;
		}
		if (!done) {
			const sel = d.getSelection();
			if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) {
				el.append(d.createTextNode(text));
				this.caretToEnd();
			} else {
				const r = sel.getRangeAt(0);
				r.deleteContents();
				const t = d.createTextNode(text);
				r.insertNode(t);
				r.setStartAfter(t);
				r.collapse(true);
				sel.removeAllRanges();
				sel.addRange(r);
			}
			el.dispatchEvent(new Event("input", { bubbles: true }));
		}
	}

	/** пустая — показать подсказку; лишний <br> от браузера убрать */
	private markBlank() {
		const el = this.el;
		if (!el) return;
		const blank = this.value === "";
		if (blank && el.childNodes.length && !this.multiline) el.textContent = "";
		el.classList.toggle("is-blank", blank);
	}
}
