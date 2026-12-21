interface ReadingView {
	containerEl: HTMLElement;
	contentEl: HTMLElement;
}

type ObserverWindow = Window & {
	Node: typeof Node;
	MutationObserver: typeof MutationObserver;
	ResizeObserver: typeof ResizeObserver;
};

/** Tracks reading-view geometry changes without attaching listeners to native view elements. */
export class ReadingWatch {
	private view: ReadingView | null = null;
	private stopScroll: (() => void) | null = null;
	private win: ObserverWindow | null = null;
	private parent: HTMLElement | null = null;
	private container: HTMLElement | null = null;
	private sizer: Element | null = null;
	private parentObserver: MutationObserver | null = null;
	private containerObserver: MutationObserver | null = null;
	private sizerObserver: ResizeObserver | null = null;

	constructor(private readonly invalidate: () => void) {}

	/** Rebinds each watch when its host or owning window changes. */
	update(view: ReadingView | null, container: HTMLElement | null): void {
		const parent = view?.contentEl ?? null;
		const win = parent?.win as ObserverWindow | undefined;
		const sizer = container?.querySelector(':scope > .markdown-preview-view > .markdown-preview-sizer') ?? null;
		const moved = (win ?? null) !== this.win;
		if (moved || view !== this.view || parent !== this.parent) {
			this.stopScroll?.();
			this.stopScroll = view && win ? this.bindScroll(view, win) : null;
		}
		if (moved || parent !== this.parent) {
			this.parentObserver?.disconnect();
			this.parentObserver = parent && win ? this.observeMutations(win, parent, { childList: true }, 'parentObserver') : null;
		}
		if (moved || container !== this.container) {
			this.containerObserver?.disconnect();
			this.containerObserver = container && win ? this.observeMutations(win, container, {
				childList: true, subtree: true, characterData: true, attributes: true,
				attributeFilter: ['data-href', 'data-heading', 'class'],
			}, 'containerObserver') : null;
		}
		if (moved || sizer !== this.sizer) {
			this.sizerObserver?.disconnect();
			this.sizerObserver = sizer && win ? this.observeSize(win, sizer) : null;
		}
		this.view = view;
		this.win = win ?? null;
		this.parent = parent;
		this.container = container;
		this.sizer = sizer;
	}

	/** Counts the bound observers, for debug statistics. */
	observerCount(): number {
		return Number(this.parentObserver !== null) + Number(this.containerObserver !== null) + Number(this.sizerObserver !== null);
	}

	/** Releases all bindings and ignores callbacks from their old targets. */
	dispose(): void {
		this.update(null, null);
	}

	private bindScroll(view: ReadingView, win: ObserverWindow): () => void {
		const doc = view.contentEl.doc;
		const scroll = (event: Event) => {
			const target = event.target as Node | null;
			if (this.stopScroll === stop && target?.instanceOf?.(win.Node) && view.containerEl.contains(target)) this.invalidate();
		};
		const stop = () => doc.removeEventListener('scroll', scroll, true);
		doc.addEventListener('scroll', scroll, { capture: true, passive: true });
		return stop;
	}

	private observeMutations(win: ObserverWindow, target: Element, options: MutationObserverInit,
		slot: 'parentObserver' | 'containerObserver'): MutationObserver {
		const observer = new win.MutationObserver(() => {
			if (this[slot] === observer) this.invalidate();
		});
		observer.observe(target, options);
		return observer;
	}

	private observeSize(win: ObserverWindow, target: Element): ResizeObserver {
		const observer = new win.ResizeObserver(() => {
			if (this.sizerObserver === observer) this.invalidate();
		});
		observer.observe(target);
		return observer;
	}
}
