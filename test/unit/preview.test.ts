import { describe, expect, it } from "vitest";
import { bodyLines, previewLines, renderPreview } from "../../src/core/preview";

describe("0.6.3: начало заметки в окне на карте", () => {
	it("без свойств и скрытых комментариев", () => {
		const text = ["---", "карта: x", "---", "# Заказы", "", "%% карта %%", "%%стили", "Вопрос: цвет:охра", "%%", "- Puffco %%@>%% ^ab12cd", "\t- [ ] эскиз", "\t- [x] счёт", "> [!note] Важно", "Просто абзац"].join("\n");
		expect(bodyLines(text)[0]).toBe("# Заказы");
		const l = previewLines(text);
		expect(l.map((x) => `${x.kind}:${x.level}:${x.text}${x.done ? "✓" : ""}`)).toEqual(["h:0:Заказы", "li:0:Puffco", "task:1:эскиз", "task:1:счёт✓", "q:0:Важно", "p:0:Просто абзац"]);
	});
	it("код пропускается, строк не больше max", () => {
		const text = ["```js", "let a = 1", "```", ...Array.from({ length: 30 }, (_, i) => `строка ${i}`)].join("\n");
		const l = previewLines(text, 5);
		expect(l.length).toBe(5);
		expect(l[0].text).toBe("строка 0");
	});
	it("пустая заметка — подсказка", () => {
		const el = document.createElement("div");
		renderPreview(el, "---\nа: б\n---\n\n");
		expect(el.textContent).toBe("Пусто — открой и пиши");
		renderPreview(el, "1. раз\n2. два");
		expect(el.querySelectorAll(".mappa-pv-li").length).toBe(2);
		expect(el.querySelector(".mappa-pv-mark")!.textContent).toBe("1.");
	});
});

import { soleEmbed } from "../../src/core/render";

describe("0.6.3: мысль-вставка — окно или картинка", () => {
	it("только вставка и больше ничего", () => {
		expect(soleEmbed("![[Заказы]]")).toEqual({ target: "Заказы", alias: null, image: false });
		expect(soleEmbed("  ![[Папка/Эскиз.PNG|набросок]] ")).toEqual({ target: "Папка/Эскиз.PNG", alias: "набросок", image: true });
		expect(soleEmbed("смотри ![[Заказы]]")).toBeNull();
		expect(soleEmbed("[[Заказы]]")).toBeNull();
		expect(soleEmbed("![[Заказы]] ![[Идеи]]")).toBeNull();
	});
});
