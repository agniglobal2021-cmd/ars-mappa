import { describe, expect, it } from "vitest";
import { unzlibSync } from "fflate";
import { PngWriter, chooseScale, color, parseShadows } from "../../src/core/exportImage";

/** разобрать PNG обратно: размер и точки RGB */
function readPng(png: Uint8Array) {
	const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
	expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
	let at = 8;
	let w = 0;
	let h = 0;
	const idat: Uint8Array[] = [];
	const types: string[] = [];
	while (at < png.length) {
		const len = v.getUint32(at);
		const type = String.fromCharCode(...png.slice(at + 4, at + 8));
		types.push(type);
		const data = png.slice(at + 8, at + 8 + len);
		if (type === "IHDR") {
			w = new DataView(data.buffer).getUint32(0);
			h = new DataView(data.buffer).getUint32(4);
			expect([data[8], data[9]]).toEqual([8, 2]);
		}
		if (type === "IDAT") idat.push(data);
		at += 12 + len;
	}
	const all = new Uint8Array(idat.reduce((a, d) => a + d.length, 0));
	let o = 0;
	for (const d of idat) {
		all.set(d, o);
		o += d.length;
	}
	const raw = unzlibSync(all);
	const stride = 1 + w * 3;
	const rgb = new Uint8Array(w * h * 3);
	for (let y = 0; y < h; y++) {
		expect(raw[y * stride]).toBe(1);
		for (let i = 0; i < w * 3; i++) {
			const left = i >= 3 ? rgb[y * w * 3 + i - 3] : 0;
			rgb[y * w * 3 + i] = (raw[y * stride + 1 + i] + left) & 255;
		}
	}
	return { w, h, rgb, types };
}

describe("картинка карты", () => {
	it("PNG собирается полосами и читается обратно точка в точку", () => {
		const w = 37;
		const h = 23;
		const rgba = new Uint8ClampedArray(w * h * 4);
		for (let i = 0; i < w * h; i++) {
			rgba[i * 4] = (i * 7) & 255;
			rgba[i * 4 + 1] = (i * 13) & 255;
			rgba[i * 4 + 2] = (i * 29) & 255;
			rgba[i * 4 + 3] = 255;
		}
		const p = new PngWriter(w, h);
		// три полосы: 10, 10 и 3 строки
		for (const [from, n] of [
			[0, 10],
			[10, 10],
			[20, 3],
		]) p.rows(rgba.slice(from * w * 4, (from + n) * w * 4), n);
		const r = readPng(p.finish());
		expect([r.w, r.h]).toEqual([w, h]);
		expect(r.types[0]).toBe("IHDR");
		expect(r.types[r.types.length - 1]).toBe("IEND");
		for (let i = 0; i < w * h; i++) expect([r.rgb[i * 3], r.rgb[i * 3 + 1], r.rgb[i * 3 + 2]]).toEqual([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
	});

	it("крупность: втрое у обычной карты, меньше у большой, но не мельче экрана", () => {
		expect(chooseScale(1100, 400)).toBe(3);
		const big = chooseScale(1900, 9000);
		expect(big).toBeGreaterThan(1);
		expect(big).toBeLessThan(3);
		expect(1900 * big * 9000 * big).toBeLessThanOrEqual(24_000_000);
		expect(chooseScale(9000, 9000)).toBe(1);
		expect(chooseScale(6000, 300) * 6000).toBeLessThanOrEqual(16_000);
	});

	it("цвета и тени из стилей — так, как их понимает холст", () => {
		expect(color("rgba(0, 0, 0, 0)")).toBeNull();
		expect(color("rgb(10, 20, 30)")).toBe("rgba(10, 20, 30, 1)");
		expect(color("color(srgb 1 0.5 0 / 0.62)")).toBe("rgba(255, 128, 0, 0.62)");
		expect(parseShadows("rgba(0, 0, 0, 0.3) 2px 2px 0px 0px, rgb(1, 2, 3) 0px 0px 0px 3px inset")).toEqual([
			{ x: 2, y: 2, spread: 0, color: "rgba(0, 0, 0, 0.3)", inset: false },
			{ x: 0, y: 0, spread: 3, color: "rgba(1, 2, 3, 1)", inset: true },
		]);
		expect(parseShadows("none")).toEqual([]);
	});
});
