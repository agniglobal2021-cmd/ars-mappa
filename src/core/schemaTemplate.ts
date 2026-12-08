// Новая схема: один узел посередине, дальше — свои узлы, связи, области и линзы.
// Узких заготовок (древо сефирот, родословная) в Mappa нет: инструмент общий, схема — для любой темы.

import { SCHEMA_MARKER_TEXT } from "./parse";

/** пустая схема: один узел посередине */
export function blankTemplate(first = "Узел"): string {
	return `${SCHEMA_MARKER_TEXT}\n- ${first} %%@0,0%%\n`;
}
