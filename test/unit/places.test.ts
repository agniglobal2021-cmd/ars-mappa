import { describe, expect, it } from "vitest";
import { indexText } from "../../src/core/catalog";
import { chainOf } from "../../src/core/binding";
import { MapDoc, MapNode } from "../../src/core/model";
import { parseList, serializeDoc } from "../../src/core/parse";
import {
	PlaceOf,
	awayCount,
	awayGroup,
	branchesOf,
	cloneBranch,
	isTwin,
	placesIn,
	placesSignature,
	shownPlaces,
	tagOf,
	thoughtKey,
	thoughtOf,
	whereOf,
	worthMatching,
} from "../../src/core/places";

const HER = ["- Ереси", "\t- Арианство ^arian1", "\t\t- Сын — творение", "\t\t- Арий", "\t- Несторианство ^nest01", "\t\t- Две личности"];
const SOB = [
	"- Вселенские Соборы",
	"\t- I Вселенский Собор",
	"\t\t- [[Ереси#^arian1|Арианство]]",
	"\t- III Вселенский Собор",
	"\t\t- [[Ереси#^nest01|Несторианство]]",
	"\t\t\t- Богородица",
	"\t- IV Вселенский Собор",
	"\t\t- [[Ереси#^nest01|Несторианство]]",
];

/** места мысли из другой карты — как их отдаёт указатель */
function outsideFrom(doc: MapDoc, tree: string) {
	return (id: string) => {
		const out: Omit<PlaceOf<string>, "here" | "same">[] = [];
		for (const n of doc.walk()) {
			if (n.isNote) continue;
			const role = isTwin(n) ? "twin" : "original";
			if (thoughtOf(n) !== id) continue;
			out.push({ ref: tree, node: n, doc, path: doc.pathOf(n), tree, chain: chainOf(doc, n), role });
		}
		return out;
	};
}

describe("одна мысль — много мест (1.4)", () => {
	it("чья мысль: у двойника — id из ссылки, у подлинника — свой", () => {
		const doc = parseList(SOB);
		const tw = doc.byPath([0, 0])!;
		expect(isTwin(tw)).toBe(true);
		expect(thoughtOf(tw)).toBe("arian1");
		const her = parseList(HER);
		expect(thoughtOf(her.byPath([0])!)).toBe("arian1");
		expect(isTwin(her.byPath([0])!)).toBe(false);
		expect(thoughtOf(her.byPath([0, 0])!)).toBeNull();
	});

	it("указатель знает двойников каждой карты и где они", () => {
		const [m] = indexText("Соборы.md", "Соборы", ["%% карта %%", ...SOB].join("\n"), true);
		expect(m.echoes.map((e) => [e.id, e.path])).toEqual([
			["arian1", [0, 0]],
			["nest01", [1, 0]],
			["nest01", [2, 0]],
		]);
		expect(m.echoes[0].chain).toEqual(["Вселенские Соборы", "I Вселенский Собор", "Арианство"]);
	});

	it("места мысли: подлинник первым, потом двойники; у мысли в одном месте мест нет", () => {
		const sob = parseList(SOB);
		const her = parseList(HER);
		const map = placesIn(sob, "Соборы", "Вселенские Соборы", (n) => chainOf(sob, n), outsideFrom(her, "Ереси"));
		const ar = sob.byPath([0, 0])!;
		const nes = [sob.byPath([1, 0])!, sob.byPath([2, 0])!];
		expect([...map.keys()].sort((a, b) => a.id - b.id)).toEqual([ar, ...nes].sort((a, b) => a.id - b.id));
		expect(map.get(ar)!.map((p) => [p.tree, p.role, p.here, p.same])).toEqual([
			["Ереси", "original", false, false],
			["Вселенские Соборы", "twin", true, true],
		]);
		const n1 = map.get(nes[0])!;
		expect(n1.map((p) => [p.role, p.here])).toEqual([
			["original", false],
			["twin", true],
			["twin", false],
		]);
		// у двойника видны ветки подлинника; с «отовсюду» — и ветки другого двойника
		expect(shownPlaces(nes[1], map.get(nes[1])!).map((p) => p.role)).toEqual(["original"]);
		nes[1].deco.everywhere = true;
		expect(shownPlaces(nes[1], map.get(nes[1])!).map((p) => [p.role, p.path])).toEqual([
			["original", [1]],
			["twin", [1, 0]],
		]);
		// у подлинника без «отовсюду» — ничего чужого
		const map2 = placesIn(her, "Ереси", "Ереси", (n) => chainOf(her, n), outsideFrom(sob, "Соборы"));
		const orig = her.byPath([1])!;
		expect(map2.get(orig)!.length).toBe(3);
		expect(shownPlaces(orig, map2.get(orig)!)).toEqual([]);
		orig.deco.everywhere = true;
		expect(shownPlaces(orig, map2.get(orig)!).map((p) => p.chain.join(" › "))).toEqual(["Вселенские Соборы › III Вселенский Собор › Несторианство"]);
	});

	it("ветки другого места — копии с новыми номерами: одна ветка бывает видна в нескольких местах", () => {
		const her = parseList(HER);
		const place: PlaceOf<string> = { ref: "Ереси", node: her.byPath([0])!, doc: her, path: [0], tree: "Ереси", chain: ["Ереси", "Арианство"], role: "original", here: false, same: false };
		let went: number[] | null | undefined;
		const g1 = awayGroup(place, [], (p) => (went = p));
		const g2 = awayGroup(place, [], () => {});
		expect(g1.nodes.map((n) => n.text)).toEqual(["Сын — творение", "Арий"]);
		expect(g1.nodes[0].id).not.toBe(g2.nodes[0].id);
		expect(g1.nodes[0].id).not.toBe(her.byPath([0, 0])!.id);
		expect(g1.pathOf(g1.nodes[1])).toEqual([0, 1]);
		expect(g1.pathOf(g2.nodes[1])).toBeNull();
		g1.go(g1.pathOf(g1.nodes[1]));
		expect(went).toEqual([0, 1]);
		expect(g1.tag).toBe("Ереси");
		expect(awayCount([g1, g2])).toBe(4);
		// копия не трогает подлинник
		g1.nodes[0].text = "другое";
		expect(her.byPath([0, 0])!.text).toBe("Сын — творение");
		expect(serializeDoc(her).join("\n")).toContain("Сын — творение");
	});

	it("ветки места: мысли без пояснений и свободных блоков; копия — со всем, что глубже", () => {
		const doc = parseList(["- Центр", "\t- А", "\t\t- пояснение %%@пояснение%%", "\t\t- Б", "\t\t\t- В"]);
		const a = doc.byPath([0])!;
		expect(branchesOf({ node: a, doc }).map((n) => n.text)).toEqual(["Б"]);
		const back = new Map<MapNode, MapNode>();
		const c = cloneBranch(a, back);
		expect(c.children.map((n) => n.text)).toEqual(["пояснение", "Б"]);
		expect(c.children[1].children[0].text).toBe("В");
		expect(back.get(c.children[1].children[0])).toBe(doc.byPath([0, 1, 0]));
	});

	it("ярлычок и путь места", () => {
		expect(tagOf({ tree: "Ереси", chain: ["Ереси", "Арианство"], same: false })).toBe("Ереси");
		expect(tagOf({ tree: "Соборы", chain: ["Соборы", "IV Собор", "Арианство"], same: false })).toBe("Соборы › IV Собор");
		expect(tagOf({ tree: "Соборы", chain: ["Соборы", "IV Собор", "Арианство"], same: true })).toBe("› IV Собор");
		expect(whereOf({ tree: "Соборы", chain: ["Соборы", "IV Собор", "Арианство"] })).toBe("Соборы › IV Собор › Арианство");
	});

	it("такая же мысль: текст без разметки, регистра и «ё»; короткое и ссылки — не сравниваем", () => {
		expect(thoughtKey("**Ёлка**  зелёная")).toBe("елка зеленая");
		expect(worthMatching("Арианство")).toBe(true);
		expect(worthMatching("Бог")).toBe(false);
		expect(worthMatching("[[Ереси#^arian1|Арианство]]")).toBe(false);
		expect(worthMatching("![[Эскиз.png]]")).toBe(false);
	});

	it("отпечаток мест меняется, когда меняются ветки подлинника", () => {
		const sob = parseList(SOB);
		const her = parseList(HER);
		const sig = () => placesSignature(placesIn(sob, "Соборы", "Вселенские Соборы", (n) => chainOf(sob, n), outsideFrom(her, "Ереси")));
		const a = sig();
		expect(sig()).toBe(a);
		her.byPath([0, 1])!.text = "Арий Александрийский";
		expect(sig()).not.toBe(a);
	});

	it("пометка «отовсюду» читается и пишется", () => {
		const lines = ["- Ереси", "\t- Несторианство %%@отовсюду%% ^nest01"];
		const doc = parseList(lines);
		expect(doc.byPath([0])!.deco.everywhere).toBe(true);
		expect(serializeDoc(doc)).toEqual(lines);
	});
});
