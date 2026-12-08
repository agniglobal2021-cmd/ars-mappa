import { describe, expect, it } from "vitest";
import { merge3 } from "../../src/core/merge3";
import { FORMAT_VERSION, findMapBlocks, markerVersion, parseMapAt, replaceMapBlock, serializeDoc, splitLines } from "../../src/core/parse";

describe("версия формата в метке (0.9)", () => {
	it("без пометки — первая; с пометкой — её номер", () => {
		expect(markerVersion("%% карта %%")).toBe(1);
		expect(markerVersion("%% карта · v2 %%")).toBe(2);
		expect(markerVersion("%% схема v3 %%")).toBe(3);
		expect(markerVersion("%% карта · %%")).toBeNull();
		expect(markerVersion("- %% карта %%")).toBeNull();
	});

	it("блок знает свою версию; эта Mappa понимает первую", () => {
		const text = "# Путь\n\n%% карта · v2 %%\n- Путь\n\t- Тело\n\n%% схема %%\n- Кетер %%@0,0%%\n";
		const blocks = findMapBlocks(splitLines(text));
		expect(blocks.map((b) => [b.kind, b.version])).toEqual([
			["map", 2],
			["schema", 1],
		]);
		expect(FORMAT_VERSION).toBe(1);
	});
});

const NOTE = [
	"# Путь воина",
	"",
	"%% карта %%",
	"%%стили",
	"Тезис: цвет:ярь жирно",
	"%%",
	"- Путь воина",
	"\t- Тело %%@>%% ^k3x9qa",
	"\t\t- Сила %%@стиль:Тезис%%",
	"\t\t- Бокс",
	"\t\t\t- Почему бокс? %%@пояснение%%",
	"\t- Дух %%@<%%",
	"\t\t- Молитва",
	"\t- Свободно %%@свободно 300,-80%%",
	"",
	"Текст после карты.",
].join("\n");

const map = (text: string) => serializeDoc(parseMapAt(text, 0, { fallbackTitle: "Путь воина" })!.doc);

describe("слияние на настоящей заметке (0.9)", () => {
	it("карта, записанная и прочитанная снова, — те же строки (иначе слияние видело бы мнимые правки)", () => {
		const once = map(NOTE);
		const twice = map(replaceMapBlock(NOTE, 0, once)!);
		expect(twice).toEqual(once);
	});

	it("правка здесь и правка там — обе в заметке, текст вокруг карты на месте", () => {
		const base = map(NOTE);
		const ours = base.map((l) => (l.includes("- Бокс") ? l.replace("Бокс", "Бокс по вторникам") : l));
		const theirsText = NOTE.replace("\t\t- Молитва", "\t\t- Молитва\n\t\t- Пост").replace("Текст после карты.", "Текст после карты, поправленный там.");
		const theirs = map(theirsText);
		const m = merge3(base, ours, theirs);
		expect(m.conflicts).toEqual([]);
		const next = replaceMapBlock(theirsText, 0, m.lines)!;
		expect(next).toContain("\t\t- Бокс по вторникам");
		expect(next).toContain("\t\t- Пост");
		expect(next).toContain("Текст после карты, поправленный там.");
		expect(next).toContain("^k3x9qa");
		expect(map(next)).toEqual(m.lines);
	});
});
