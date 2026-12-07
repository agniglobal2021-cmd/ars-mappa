// Общие мелочи для кнопок и элементов: и карта, и схема, и панель у выбранного.

export function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
	const e = doc.createElement(tag);
	if (cls) e.className = cls;
	if (text !== undefined) e.textContent = text;
	return e;
}

const touches = new WeakMap<Document, { at: number }>();

/** следить, когда палец отпустили (где угодно в окне) */
export function watchTouches(doc: Document) {
	if (touches.has(doc)) return;
	const st = { at: 0 };
	touches.set(doc, st);
	const mark = (e: PointerEvent) => {
		if (e.pointerType !== "mouse") st.at = Date.now();
	};
	doc.addEventListener("pointerup", mark, true);
	doc.addEventListener("pointercancel", mark, true);
}

/** палец только что отпустили. «Щелчок», который браузер шлёт за касанием, приходит на то, что к этому мигу
 *  оказалось под пальцем: ряд «Стиль» спрятался, панель съехала вниз — и под палец въехала другая кнопка.
 *  Такой щелчок кнопку не нажимает (щелчок без касания — клавиатура, VoiceOver — нажимает) */
export function touchedRecently(doc: Document, ms = 700): boolean {
	const st = touches.get(doc);
	return !!st && Date.now() - st.at < ms;
}

/** кнопка, которая не забирает фокус у поля правки: клавиатура на iPhone и iPad остаётся открытой */
export function bindTap(b: HTMLElement, action: () => void) {
	watchTouches(b.ownerDocument);
	let pressed: number | null = null;
	let fired = 0;
	const disabled = () => (b as HTMLButtonElement).disabled === true;
	b.addEventListener("pointerdown", (e) => {
		e.preventDefault();
		e.stopPropagation();
		if (disabled()) return;
		pressed = e.pointerId;
		b.classList.add("is-pressed");
	});
	b.addEventListener("mousedown", (e) => e.preventDefault());
	b.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
	const release = () => {
		pressed = null;
		b.classList.remove("is-pressed");
	};
	b.addEventListener("pointerup", (e) => {
		e.stopPropagation();
		if (pressed !== e.pointerId) return release();
		release();
		const r = b.getBoundingClientRect();
		if (e.clientX < r.left - 12 || e.clientX > r.right + 12 || e.clientY < r.top - 12 || e.clientY > r.bottom + 12) return;
		if (disabled()) return;
		fired = Date.now();
		action();
	});
	b.addEventListener("pointercancel", release);
	b.addEventListener("pointerleave", release);
	b.addEventListener("click", (e) => {
		e.stopPropagation();
		if (Date.now() - fired > 700 && !disabled() && !touchedRecently(b.ownerDocument)) action();
	});
}
