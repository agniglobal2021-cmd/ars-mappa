// Заготовки схем (0.7.0): готовый текст заметки — его можно править как угодно.
// «Древо сефирот»: десять сефир на трёх столпах (Даат — по желанию), 22 пути с номерами и буквами,
// типы «Сефира» и «Путь» с полями, маршрут «Молния». Соответствия — герметические, как в Золотой Заре
// (имена Бога, архангелы, сферы планет; у путей — буква, аркан, стихия, планета или знак).
// По желанию — области: лики, части души и столпы, каждая со своей линзой.

import { SCHEMA_MARKER_TEXT } from "./parse";

interface Sefira {
	key: string;
	name: string;
	x: number;
	y: number;
	num: string;
	god: string;
	angel: string;
	sphere: string;
	pair?: string;
}

/** шаг столпов и уровней: схема влезает в экран iPad без щипка */
const X = 200;
const Y = 110;

const SEFIROT: Sefira[] = [
	{ key: "ket", name: "Кетер", x: 0, y: 0, num: "1", god: "Эхейе", angel: "Метатрон", sphere: "Перводвигатель" },
	{ key: "cho", name: "Хокма", x: X, y: Y, num: "2", god: "Йах", angel: "Рациэль", sphere: "Зодиак", pair: "bin" },
	{ key: "bin", name: "Бина", x: -X, y: Y, num: "3", god: "ЙХВХ Элохим", angel: "Цафкиэль", sphere: "Сатурн", pair: "cho" },
	{ key: "ches", name: "Хесед", x: X, y: 3 * Y, num: "4", god: "Эль", angel: "Цадкиэль", sphere: "Юпитер", pair: "gev" },
	{ key: "gev", name: "Гвура", x: -X, y: 3 * Y, num: "5", god: "Элохим Гибор", angel: "Камаэль", sphere: "Марс", pair: "ches" },
	{ key: "tif", name: "Тиферет", x: 0, y: 4 * Y, num: "6", god: "ЙХВХ Элоах ве-Даат", angel: "Рафаэль", sphere: "Солнце" },
	{ key: "net", name: "Нецах", x: X, y: 5 * Y, num: "7", god: "ЙХВХ Цваот", angel: "Ханиэль", sphere: "Венера", pair: "hod" },
	{ key: "hod", name: "Ход", x: -X, y: 5 * Y, num: "8", god: "Элохим Цваот", angel: "Михаэль", sphere: "Меркурий", pair: "net" },
	{ key: "yes", name: "Йесод", x: 0, y: 6 * Y, num: "9", god: "Шаддай Эль Хай", angel: "Габриэль", sphere: "Луна" },
	{ key: "mal", name: "Малхут", x: 0, y: 7 * Y + 30, num: "10", god: "Адонай ха-Арец", angel: "Сандальфон", sphere: "Стихии" },
];

const DAAT = { key: "daat", name: "Даат", x: 0, y: 2 * Y };

/** 22 пути: номер, от какой сефиры к какой, буква, аркан, соответствие (Золотая Заря) */
const PATHS: [number, string, string, string, string, string, string][] = [
	[11, "ket", "cho", "א", "Алеф", "0 Шут", "Воздух"],
	[12, "ket", "bin", "ב", "Бет", "I Маг", "Меркурий"],
	[13, "ket", "tif", "ג", "Гимель", "II Верховная Жрица", "Луна"],
	[14, "cho", "bin", "ד", "Далет", "III Императрица", "Венера"],
	[15, "cho", "tif", "ה", "Хе", "IV Император", "Овен"],
	[16, "cho", "ches", "ו", "Вав", "V Иерофант", "Телец"],
	[17, "bin", "tif", "ז", "Заин", "VI Влюблённые", "Близнецы"],
	[18, "bin", "gev", "ח", "Хет", "VII Колесница", "Рак"],
	[19, "ches", "gev", "ט", "Тет", "VIII Сила", "Лев"],
	[20, "ches", "tif", "י", "Йод", "IX Отшельник", "Дева"],
	[21, "ches", "net", "כ", "Каф", "X Колесо Фортуны", "Юпитер"],
	[22, "gev", "tif", "ל", "Ламед", "XI Справедливость", "Весы"],
	[23, "gev", "hod", "מ", "Мем", "XII Повешенный", "Вода"],
	[24, "tif", "net", "נ", "Нун", "XIII Смерть", "Скорпион"],
	[25, "tif", "yes", "ס", "Самех", "XIV Умеренность", "Стрелец"],
	[26, "tif", "hod", "ע", "Аин", "XV Дьявол", "Козерог"],
	[27, "net", "hod", "פ", "Пе", "XVI Башня", "Марс"],
	[28, "net", "yes", "צ", "Цади", "XVII Звезда", "Водолей"],
	[29, "net", "mal", "ק", "Куф", "XVIII Луна", "Рыбы"],
	[30, "hod", "yes", "ר", "Реш", "XIX Солнце", "Солнце"],
	[31, "hod", "mal", "ש", "Шин", "XX Суд", "Огонь"],
	[32, "yes", "mal", "ת", "Тав", "XXI Мир", "Сатурн"],
];

/** области: лики, части души, столпы — у каждой своя линза */
const AREAS: { key: string; name: string; tone: string; lens: string; members: string[] }[] = [
	{ key: "arikh", name: "Арих Анпин", tone: "пурпур", lens: "Лики", members: ["ket"] },
	{ key: "abba", name: "Абба", tone: "лазурь", lens: "Лики", members: ["cho"] },
	{ key: "imma", name: "Има", tone: "киноварь", lens: "Лики", members: ["bin"] },
	{ key: "zeir", name: "Зеир Анпин", tone: "ярь", lens: "Лики", members: ["ches", "gev", "tif", "net", "hod", "yes"] },
	{ key: "nukva", name: "Нуква", tone: "сепия", lens: "Лики", members: ["mal"] },
	{ key: "yechida", name: "Йехида", tone: "пурпур", lens: "Души", members: ["ket"] },
	{ key: "chaya", name: "Хайя", tone: "лазурь", lens: "Души", members: ["cho"] },
	{ key: "neshama", name: "Нешама", tone: "киноварь", lens: "Души", members: ["bin"] },
	{ key: "ruach", name: "Руах", tone: "ярь", lens: "Души", members: ["ches", "gev", "tif", "net", "hod", "yes"] },
	{ key: "nefesh", name: "Нефеш", tone: "сепия", lens: "Души", members: ["mal"] },
	{ key: "mercy", name: "Столп Милосердия", tone: "лазурь", lens: "Столпы", members: ["cho", "ches", "net"] },
	{ key: "rigor", name: "Столп Строгости", tone: "киноварь", lens: "Столпы", members: ["bin", "gev", "hod"] },
	{ key: "balance", name: "Столп Равновесия", tone: "охра", lens: "Столпы", members: ["ket", "daat", "tif", "yes", "mal"] },
];

export interface TemplateOptions {
	/** Даат на среднем столпе */
	daat?: boolean;
	/** лики, части души и столпы — областями */
	areas?: boolean;
	/** id уже занят в хранилище — тогда к нему добавится «-2», «-3»… */
	taken?: (id: string) => boolean;
}

/** id для заготовки: читаемый, но свободный во всём хранилище */
function idMaker(taken: (id: string) => boolean) {
	const map = new Map<string, string>();
	const used = new Set<string>();
	return (key: string): string => {
		let id = map.get(key);
		if (id) return id;
		id = key;
		for (let n = 2; taken(id) || used.has(id); n++) id = `${key}-${n}`;
		map.set(key, id);
		used.add(id);
		return id;
	};
}

/** текст заметки «Древо сефирот» */
export function sefirotTemplate(o: TemplateOptions = {}): string {
	const id = idMaker(o.taken ?? (() => false));
	const out: string[] = [SCHEMA_MARKER_TEXT, "%%связи", "путь: линия:тонкая", "%%", "%%типы"];
	out.push("Сефира: Номер, Имя Бога, Архангел, Планета, Цвет, Часть тела", "Путь: Буква, Аркан, Соответствие", "%%");
	out.push("%%маршруты", `Молния: ${SEFIROT.map((s) => `^${id(s.key)}`).join(" ")}`, "%%");
	for (const s of SEFIROT) {
		const marks = [`${s.x},${s.y}`, "тип:Сефира"];
		if (s.pair) marks.push(`пара:^${id(s.pair)}`);
		out.push(`- ${s.name} %%@${marks.join(" ")}%% ^${id(s.key)}`);
		out.push(`\t- Номер:: ${s.num}`, `\t- Имя Бога:: ${s.god}`, `\t- Архангел:: ${s.angel}`, `\t- Планета:: ${s.sphere}`);
		for (const [num, from, to, glyph, letter, arcana, attr] of PATHS) {
			if (from !== s.key) continue;
			out.push(`\t- [[#^${id(to)}|✦ ${num} · ${glyph}]] %%@связь:путь%% ^${id(`p${num}`)}`);
			out.push(`\t\t- Буква:: ${letter}`, `\t\t- Аркан:: ${arcana}`, `\t\t- Соответствие:: ${attr}`);
		}
	}
	if (o.daat) out.push(`- ${DAAT.name} %%@${DAAT.x},${DAAT.y} тип:Сефира%% ^${id(DAAT.key)}`);
	if (o.areas) {
		for (const a of AREAS) {
			const members = a.members.filter((m) => o.daat || m !== "daat").map((m) => `^${id(m)}`);
			out.push(`- ${a.name} %%@область:${a.tone} узлы:${members.join(",")} линза:${a.lens}%% ^${id(a.key)}`);
		}
	}
	return out.join("\n") + "\n";
}

/** «Родословная»: я, родители, четыре бабушки-дедушки; линии отца и матери и поколения — областями.
 *  Не про каббалу: так видно, что схема подходит для любых деревьев и связей */
export function familyTemplate(o: TemplateOptions = {}): string {
	const id = idMaker(o.taken ?? (() => false));
	const W = 200;
	const people: [string, string, number, number][] = [
		["dp", "Дед по отцу", -1.5 * W, 0],
		["bp", "Бабка по отцу", -0.5 * W, 0],
		["dm", "Дед по матери", 0.5 * W, 0],
		["bm", "Бабка по матери", 1.5 * W, 0],
		["otec", "Отец", -W, 2 * Y],
		["mat", "Мать", W, 2 * Y],
		["ja", "Я", 0, 4 * Y],
	];
	// связь: от кого, к кому, тип
	const links: [string, string, string][] = [
		["bp", "dp", "брак"],
		["bm", "dm", "брак"],
		["mat", "otec", "брак"],
		["otec", "dp", "родитель"],
		["otec", "bp", "родитель"],
		["mat", "dm", "родитель"],
		["mat", "bm", "родитель"],
		["ja", "otec", "родитель"],
		["ja", "mat", "родитель"],
	];
	const out: string[] = [SCHEMA_MARKER_TEXT, "%%связи", "родитель: линия:тонкая", "брак: линия:пунктир цвет:киноварь", "%%", "%%типы", "Человек: Годы жизни, Место, Занятие", "%%"];
	out.push("%%маршруты", `К предкам: ${["ja", "otec", "dp", "bp", "mat", "dm", "bm"].map((k) => `^${id(k)}`).join(" ")}`, "%%");
	for (const [key, label, x, y] of people) {
		out.push(`- ${label} %%@${x},${y} тип:Человек%% ^${id(key)}`);
		for (const [from, to, type] of links) {
			if (from !== key) continue;
			out.push(`\t- [[#^${id(to)}|✦]] %%@связь:${type}%% ^${id(`${from}-${to}`)}`);
		}
	}
	const areas: [string, string, string, string, string[]][] = [
		["line-f", "Линия отца", "лазурь", "Линии", ["otec", "dp", "bp"]],
		["line-m", "Линия матери", "киноварь", "Линии", ["mat", "dm", "bm"]],
		["gen-gp", "Бабушки и дедушки", "охра", "Поколения", ["dp", "bp", "dm", "bm"]],
		["gen-p", "Родители", "ярь", "Поколения", ["otec", "mat"]],
		["gen-me", "Я", "пурпур", "Поколения", ["ja"]],
	];
	for (const [key, label, tone, lens, members] of areas) {
		out.push(`- ${label} %%@область:${tone} узлы:${members.map((m) => `^${id(m)}`).join(",")} линза:${lens}%% ^${id(key)}`);
	}
	return out.join("\n") + "\n";
}

/** пустая схема: один узел посередине */
export function blankTemplate(first = "Узел"): string {
	return `${SCHEMA_MARKER_TEXT}\n- ${first} %%@0,0%%\n`;
}
