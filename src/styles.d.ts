// styles.css собирается в main.js текстом (см. esbuild.config.mjs)
declare module "*.css" {
	const css: string;
	export default css;
}
