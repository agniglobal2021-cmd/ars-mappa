// Значки мыслей: тонкие линии, как значки кнопок Mappa. Имя — то, что пишется в заметке: `значок:книга`.

const SVG_NS = "http://www.w3.org/2000/svg";

export const ICON_PATHS: Record<string, string[]> = {
	вопрос: ["M9 9a3 3 0 1 1 4.6 2.5c-.9.6-1.6 1.3-1.6 2.4V15", "M12 18.6h.01"],
	важно: ["M12 4.5v9.5", "M12 18.6h.01"],
	идея: ["M9.5 18h5", "M10.5 21h3", "M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"],
	книга: ["M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3z", "M21 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z"],
	цитата: ["M5 8h4v4c0 3-1.6 5-4 6", "M14 8h4v4c0 3-1.6 5-4 6"],
	звезда: ["M12 3.2l2.7 5.5 6 .9-4.35 4.25 1 6-5.35-2.85-5.35 2.85 1-6L3.3 9.6l6-.9z"],
	флаг: ["M5 21V4", "M5 4.5h12l-2.5 4 2.5 4H5"],
	ключ: ["M11.5 15.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M10.4 12.6 20 3", "M17 6l3 3", "M14.5 8.5l2 2"],
	глаз: ["M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z", "M14.8 12a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0z"],
	сердце: ["M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.2a4.2 4.2 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"],
	огонь: ["M12 21c-3.9 0-6.8-2.7-6.8-6.3 0-3.6 3-5.5 4.2-9.7 1.9 1.9 2.9 3.9 2.9 6 1-1 1.6-2.4 1.6-3.6 2.6 2.1 4.1 4.6 4.1 7.3 0 3.6-2.6 6.3-6 6.3z"],
	да: ["M4.5 12.5l5 5L20 7"],
	нет: ["M6 6l12 12", "M18 6 6 18"],
	время: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z", "M12 7v5l3.2 3.2"],
	человек: ["M15.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z", "M5 21c0-4 3-6.6 7-6.6s7 2.6 7 6.6"],
	солнце: ["M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0z", "M12.9 12a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0z"],
	луна: ["M15.5 3.5a8.5 8.5 0 1 0 0 17 6.8 6.8 0 0 1 0-17z"],
};

export function glyph(d: Document, name: string, size = 16): SVGSVGElement | null {
	const paths = ICON_PATHS[name];
	if (!paths) return null;
	const svg = d.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("mappa-svg-icon", "mappa-glyph");
	for (const p of paths) {
		const el = d.createElementNS(SVG_NS, "path");
		el.setAttribute("d", p);
		svg.appendChild(el);
	}
	return svg;
}
