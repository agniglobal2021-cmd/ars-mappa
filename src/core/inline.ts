// Разметка внутри узла карты: **жирный**, *курсив*, ~~зачёркнутый~~, ==выделение==, `код`,
// [[ссылки]], [ссылки](на сайты), #теги. Собирается в DOM без innerHTML — чужой HTML не исполняется.

export type Inline =
	| { t: "text"; v: string }
	| { t: "strong" | "em" | "del" | "mark"; c: Inline[] }
	| { t: "code"; v: string }
	| { t: "wikilink"; target: string; alias: string | null; embed: boolean }
	| { t: "link"; href: string; c: Inline[] }
	| { t: "tag"; v: string };

const ESCAPABLE = "\\`*_{}[]()#+-.!|~=<>\"'%$";
const WORD = /[\p{L}\p{N}]/u;

function isPunct(ch: string | undefined): boolean {
	return ch !== undefined && /[\p{P}\p{S}]/u.test(ch);
}
function isSpace(ch: string | undefined): boolean {
	return ch === undefined || /\s/.test(ch);
}
function runLength(src: string, i: number, ch: string): number {
	let r = 0;
	while (src[i + r] === ch) r++;
	return r;
}
/** может ли серия знаков открывать выделение (правила CommonMark) */
function leftFlanking(src: string, start: number, len: number): boolean {
	const before = src[start - 1];
	const after = src[start + len];
	if (isSpace(after)) return false;
	if (isPunct(after) && !(isSpace(before) || isPunct(before))) return false;
	return true;
}
/** может ли серия знаков закрывать выделение */
function rightFlanking(src: string, start: number, len: number): boolean {
	const before = src[start - 1];
	const after = src[start + len];
	if (start === 0 || isSpace(before)) return false;
	if (isPunct(before) && !(isSpace(after) || isPunct(after))) return false;
	return true;
}

function findClosingRun(src: string, from: number, ch: string, len: number): number {
	let i = from;
	while (i < src.length) {
		const c = src[i];
		if (c === "\\") {
			i += 2;
			continue;
		}
		if (c === "`" && ch !== "`") {
			const run = /^`+/.exec(src.slice(i))![0];
			const end = src.indexOf(run, i + run.length);
			if (end < 0) return -1;
			i = end + run.length;
			continue;
		}
		if (c === ch) {
			const r = runLength(src, i, ch);
			if (r === len && i > from && rightFlanking(src, i, r) && !(ch === "_" && WORD.test(src[i + r] ?? ""))) return i;
			i += r;
			continue;
		}
		i++;
	}
	return -1;
}

function matchBracket(src: string, from: number, open: string, close: string): number {
	let depth = 0;
	for (let i = from; i < src.length; i++) {
		const ch = src[i];
		if (ch === "\\") {
			i++;
			continue;
		}
		if (ch === open) depth++;
		else if (ch === close) {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

export function parseInline(src: string): Inline[] {
	const out: Inline[] = [];
	let buf = "";
	const flush = () => {
		if (buf) {
			out.push({ t: "text", v: buf });
			buf = "";
		}
	};
	let i = 0;
	while (i < src.length) {
		const ch = src[i];
		const rest = src.slice(i);

		if (ch === "\\" && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
			buf += src[i + 1];
			i += 2;
			continue;
		}

		if (ch === "`") {
			const run = /^`+/.exec(rest)![0];
			const end = src.indexOf(run, i + run.length);
			if (end > 0) {
				flush();
				out.push({ t: "code", v: src.slice(i + run.length, end).replace(/^ (.*) $/, "$1") });
				i = end + run.length;
				continue;
			}
			buf += run;
			i += run.length;
			continue;
		}

		if (rest.startsWith("[[") || rest.startsWith("![[")) {
			const embed = ch === "!";
			const start = i + (embed ? 3 : 2);
			const end = src.indexOf("]]", start);
			if (end > start) {
				const inner = src.slice(start, end);
				const bar = inner.indexOf("|");
				const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
				const alias = bar >= 0 ? inner.slice(bar + 1).trim() : null;
				if (target) {
					flush();
					out.push({ t: "wikilink", target, alias: alias || null, embed });
					i = end + 2;
					continue;
				}
			}
		}

		if (ch === "[" || (ch === "!" && src[i + 1] === "[")) {
			const o = ch === "!" ? i + 1 : i;
			const close = matchBracket(src, o, "[", "]");
			if (close > o && src[close + 1] === "(") {
				const pclose = matchBracket(src, close + 1, "(", ")");
				if (pclose > close + 1) {
					let href = src.slice(close + 2, pclose).trim();
					const titled = /^(\S+)\s+["'(].*["')]$/.exec(href);
					if (titled) href = titled[1];
					href = href.replace(/^<(.*)>$/, "$1");
					flush();
					const label = src.slice(o + 1, close);
					out.push({ t: "link", href, c: parseInline(label || href) });
					i = pclose + 1;
					continue;
				}
			}
		}

		if (ch === "*" || ch === "_" || ch === "~" || ch === "=") {
			const run = runLength(src, i, ch);
			let kind: "strong" | "em" | "del" | "mark" | null = null;
			if (ch === "*" || ch === "_") kind = run === 2 ? "strong" : run === 1 ? "em" : null;
			else if (run === 2) kind = ch === "~" ? "del" : "mark";
			const intraword = ch === "_" && i > 0 && WORD.test(src[i - 1]);
			if (kind && !intraword && leftFlanking(src, i, run)) {
				const close = findClosingRun(src, i + run, ch, run);
				if (close >= 0) {
					flush();
					out.push({ t: kind, c: parseInline(src.slice(i + run, close)) });
					i = close + run;
					continue;
				}
			}
			buf += src.slice(i, i + run);
			i += run;
			continue;
		}

		const url = /^https?:\/\/[^\s<>"']+/.exec(rest);
		if (url && (i === 0 || !WORD.test(src[i - 1]))) {
			let u = url[0];
			while (/[.,;:!?)\]]$/.test(u)) u = u.slice(0, -1);
			flush();
			out.push({ t: "link", href: u, c: [{ t: "text", v: u }] });
			i += u.length;
			continue;
		}

		if (ch === "#" && (i === 0 || /\s/.test(src[i - 1]))) {
			const tag = /^#([\p{L}\p{N}_\-/]+)/u.exec(rest);
			if (tag && /[^\d]/.test(tag[1])) {
				flush();
				out.push({ t: "tag", v: tag[1] });
				i += tag[0].length;
				continue;
			}
		}

		buf += ch;
		i++;
	}
	flush();
	return out;
}

/** как Obsidian показывает ссылку без подписи: «Заметка > Заголовок» */
export function linkDisplay(target: string): string {
	const [file, ...sub] = target.split("#");
	const name = file.split("/").pop() || file;
	const shown = name.replace(/\.md$/i, "");
	const tail = sub.filter(Boolean).map((s) => s.replace(/^\^/, ""));
	return tail.length ? [shown || "", ...tail].filter(Boolean).join(" > ") : shown;
}

function textOf(nodes: Inline[]): string {
	let s = "";
	for (const n of nodes) {
		switch (n.t) {
			case "text":
			case "code":
				s += n.v;
				break;
			case "tag":
				s += "#" + n.v;
				break;
			case "wikilink":
				s += n.alias ?? linkDisplay(n.target);
				break;
			default:
				s += textOf(n.c);
		}
	}
	return s;
}

/** текст без разметки: для подписи, заголовка и имени заметки */
export function plainText(src: string): string {
	return textOf(parseInline(src)).replace(/\s+/g, " ").trim();
}

/** имя файла из текста: без символов, запрещённых в Obsidian */
export function sanitizeFileName(src: string): string {
	return plainText(src)
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[. ]+$/, "")
		.slice(0, 100)
		.trim();
}

export interface InlineContext {
	/** есть ли такая заметка — для бледных ссылок на несуществующие */
	linkExists?: (target: string) => boolean;
}

function build(parent: HTMLElement, nodes: Inline[], ctx: InlineContext) {
	const doc = parent.ownerDocument;
	for (const n of nodes) {
		switch (n.t) {
			case "text":
				parent.appendChild(doc.createTextNode(n.v));
				break;
			case "code": {
				const el = doc.createElement("code");
				el.textContent = n.v;
				parent.appendChild(el);
				break;
			}
			case "strong":
			case "em":
			case "del":
			case "mark": {
				const el = doc.createElement(n.t);
				build(el, n.c, ctx);
				parent.appendChild(el);
				break;
			}
			case "wikilink": {
				const a = doc.createElement("a");
				a.className = "internal-link";
				a.dataset.href = n.target;
				a.setAttribute("href", n.target);
				a.textContent = n.alias ?? linkDisplay(n.target);
				if (ctx.linkExists && !ctx.linkExists(n.target)) a.classList.add("is-unresolved");
				parent.appendChild(a);
				break;
			}
			case "link": {
				const a = doc.createElement("a");
				a.className = "external-link";
				a.setAttribute("href", n.href);
				a.setAttribute("rel", "noopener");
				a.setAttribute("target", "_blank");
				build(a, n.c, ctx);
				parent.appendChild(a);
				break;
			}
			case "tag": {
				const a = doc.createElement("a");
				a.className = "tag";
				a.setAttribute("href", "#" + n.v);
				a.textContent = "#" + n.v;
				parent.appendChild(a);
				break;
			}
		}
	}
}

export function renderInline(el: HTMLElement, src: string, ctx: InlineContext = {}): void {
	while (el.firstChild) el.removeChild(el.firstChild);
	build(el, parseInline(src), ctx);
}

export interface WikilinkAt {
	/** куда ведёт, без пробелов по краям (с #раздел или #^id, если они есть) */
	target: string;
	/** подпись после | (или null) */
	alias: string | null;
	/** ![[вставка]] */
	embed: boolean;
	/** ссылка так, как она написана */
	raw: string;
}

/** переписать ссылки [[…]] в тексте: fn получает каждую и возвращает новый текст ссылки (null — не трогать).
 *  Код, ``` и защищённые знаки (\[[…) ссылками не считаются — как в разборе разметки */
export function rewriteWikilinks(src: string, fn: (l: WikilinkAt) => string | null): { text: string; count: number } {
	if (!src.includes("[[")) return { text: src, count: 0 };
	let out = "";
	let count = 0;
	let i = 0;
	let from = 0;
	const cut = (to: number) => {
		out += src.slice(from, to);
		from = to;
	};
	while (i < src.length) {
		const ch = src[i];
		if (ch === "\\" && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
			i += 2;
			continue;
		}
		if (ch === "`") {
			const run = /^`+/.exec(src.slice(i))![0];
			const end = src.indexOf(run, i + run.length);
			i = end > 0 ? end + run.length : i + run.length;
			continue;
		}
		const embed = src.startsWith("![[", i);
		if (embed || src.startsWith("[[", i)) {
			const start = i + (embed ? 3 : 2);
			const end = src.indexOf("]]", start);
			if (end > start) {
				const inner = src.slice(start, end);
				const bar = inner.indexOf("|");
				const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
				if (target) {
					const alias = bar >= 0 ? inner.slice(bar + 1).trim() : null;
					const raw = src.slice(i, end + 2);
					const next = fn({ target, alias: alias || null, embed, raw });
					if (next !== null && next !== raw) {
						cut(i);
						out += next;
						from = end + 2;
						count++;
					}
					i = end + 2;
					continue;
				}
			}
		}
		i++;
	}
	cut(src.length);
	return { text: out, count };
}

/** ссылки [[…]] в тексте мысли (без вставок ![[…]]) — по порядку */
export function wikilinksOf(src: string): { target: string; alias: string | null }[] {
	const out: { target: string; alias: string | null }[] = [];
	if (!src.includes("[[")) return out;
	const walk = (nodes: Inline[]) => {
		for (const n of nodes) {
			if (n.t === "wikilink") {
				if (!n.embed && n.target.trim()) out.push({ target: n.target.trim(), alias: n.alias });
			} else if (n.t === "strong" || n.t === "em" || n.t === "del" || n.t === "mark" || n.t === "link") walk(n.c);
		}
	};
	walk(parseInline(src));
	return out;
}
