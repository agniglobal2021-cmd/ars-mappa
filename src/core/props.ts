// Свойства заметки с картой для дашборда «Карты» (0.6.3): обложка, закрепление, коллекции.
// Всё — обычные свойства заметки (как коллекции книг в Читальне), отдельного списка нет:
//   обложка: "[[Работа (обложка).jpg]]"
//   закреплено: true
//   коллекции:
//     - Работа
//     - Магия
// Здесь только чтение из текста (указатель читает заметку сам — так быстрее и без кэша Obsidian).

export const PROP_COVER = "обложка";
export const PROP_PINNED = "закреплено";
export const PROP_COLLECTIONS = "коллекции";

export interface MapProps {
	/** ссылка на картинку обложки (что внутри [[…]] или путь) */
	cover: string | null;
	pinned: boolean;
	collections: string[];
}

function unquote(v: string): string {
	const t = v.trim();
	if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
		try {
			return t.startsWith('"') ? JSON.parse(t) : t.slice(1, -1).replace(/''/g, "'");
		} catch {
			return t.slice(1, -1);
		}
	}
	return t;
}

/** значение свойства: строка или список строк (в строку `[a, b]` или пунктами `- a`) */
function readValue(first: string, rest: string[]): string | string[] {
	const v = first.trim();
	if (v.startsWith("[") && v.endsWith("]") && !v.startsWith("[[")) {
		return v
			.slice(1, -1)
			.split(",")
			.map(unquote)
			.filter((x) => x !== "");
	}
	if (v === "" && rest.length) return rest.map((l) => unquote(l.replace(/^\s*-\s*/, ""))).filter((x) => x !== "");
	return unquote(v);
}

/** свойства в начале заметки (--- … ---) → обложка, закреплено, коллекции */
export function mapProps(text: string): MapProps {
	const out: MapProps = { cover: null, pinned: false, collections: [] };
	if (!text.startsWith("---")) return out;
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	if (!/^---[ \t]*$/.test(lines[0])) return out;
	let end = -1;
	for (let j = 1; j < lines.length; j++) {
		if (/^(---|\.\.\.)[ \t]*$/.test(lines[j])) {
			end = j;
			break;
		}
	}
	if (end < 0) return out;
	for (let i = 1; i < end; i++) {
		const m = /^([^\s:#][^:]*):(.*)$/.exec(lines[i]);
		if (!m) continue;
		const key = m[1].trim().toLowerCase();
		if (key !== PROP_COVER && key !== PROP_PINNED && key !== PROP_COLLECTIONS) continue;
		const rest: string[] = [];
		for (let j = i + 1; j < end && /^\s+-\s/.test(lines[j]); j++) rest.push(lines[j]);
		const v = readValue(m[2], rest);
		if (key === PROP_COVER) {
			const s = Array.isArray(v) ? v[0] : v;
			const link = /^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec((s ?? "").trim());
			out.cover = link ? link[1].trim() : (s ?? "").trim() || null;
		} else if (key === PROP_PINNED) {
			const s = String(Array.isArray(v) ? v[0] : v).toLowerCase();
			out.pinned = s === "true" || s === "да" || s === "yes";
		} else {
			const list = Array.isArray(v) ? v : v ? [v] : [];
			const seen = new Set<string>();
			for (const c of list.map((x) => x.replace(/^\[\[|\]\]$/g, "").trim()).filter(Boolean)) {
				const k = collectionKey(c);
				if (seen.has(k)) continue;
				seen.add(k);
				out.collections.push(c);
			}
		}
	}
	return out;
}

/** «магия» и «Магия» — одна коллекция */
export function collectionKey(name: string): string {
	return name.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}
