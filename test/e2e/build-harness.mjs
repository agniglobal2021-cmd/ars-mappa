import esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
await esbuild.build({
	entryPoints: [path.join(here, "harness.ts")],
	bundle: true,
	format: "iife",
	target: "es2021",
	outfile: path.join(here, "dist/harness.js"),
	alias: { obsidian: path.join(here, "obsidian-mock.ts") },
	loader: { ".css": "text" },
	logLevel: "warning",
});
// настоящий плагин на классах «как в Obsidian»
await esbuild.build({
	entryPoints: [path.join(here, "app/harness.ts")],
	bundle: true,
	format: "iife",
	target: "es2021",
	outfile: path.join(here, "dist/app.js"),
	alias: { obsidian: path.join(here, "app/obsidian.ts") },
	loader: { ".css": "text" },
	logLevel: "warning",
});
console.log("harness built");
