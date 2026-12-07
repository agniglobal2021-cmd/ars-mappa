// Окна на карте (0.7.2): рамка окна — забота Mappa (место, размер, уголок, щипок, свернуть, шапка),
// а что внутри — забота «вида окна». Обычная заметка — первый такой вид; другие плагины
// (например, будущий плагин проектов) подключают свои через `api.registerWindow(вид)`.
// Модуль не знает про Obsidian: файл и обстановка — параметры.

/** что вид окна возвращает из mount: им Mappa обновляет, правит и убирает содержимое */
export interface MappaWindowHandle {
	/** файл поменялся — показать заново */
	refresh?(): void;
	/** касание выбранного окна: начать правку прямо в окне. false — правки нет (тогда файл откроется отдельно) */
	edit?(): boolean | Promise<boolean>;
	/** правка в окне закончилась (касание мимо окна): записать и показать как обычно */
	stopEdit?(): void | Promise<void>;
	/** окно ушло с карты */
	destroy?(): void;
}

/** вид окна: какие файлы берёт и как их показывает */
export interface MappaWindowView<F = unknown, C = unknown> {
	/** короткое имя вида, например "projects" */
	id: string;
	/** берёт ли вид этот файл (по расширению, свойствам заметки…) */
	accepts(file: F, ctx: C): boolean;
	/** показать файл в теле окна; el — пустой контейнер внутри рамки */
	mount(el: HTMLElement, file: F, ctx: C): MappaWindowHandle | void;
}

/** виды окон: сначала подключённые другими плагинами (последний подключённый — первым), потом встроенные */
export class WindowRegistry<F, C> {
	private readonly views: MappaWindowView<F, C>[] = [];

	constructor(private readonly builtins: MappaWindowView<F, C>[] = []) {}

	/** подключить вид; вернуть, чем его отключить */
	register(view: MappaWindowView<F, C>): () => void {
		if (!view || typeof view.accepts !== "function" || typeof view.mount !== "function") throw new Error("Mappa: у вида окна нужны accepts и mount");
		this.views.unshift(view);
		return () => {
			const i = this.views.indexOf(view);
			if (i >= 0) this.views.splice(i, 1);
		};
	}

	/** кто покажет этот файл; ошибка в accepts чужого вида — не его файл */
	pick(file: F, ctx: C): MappaWindowView<F, C> | null {
		for (const v of [...this.views, ...this.builtins]) {
			try {
				if (v.accepts(file, ctx)) return v;
			} catch (err) {
				console.warn(`Mappa: вид окна «${v.id}»`, err);
			}
		}
		return null;
	}

	/** подключённые другими плагинами */
	get external(): readonly MappaWindowView<F, C>[] {
		return this.views;
	}
}
