import type { EditorView } from '@codemirror/view';
import type { MarkdownView, WorkspaceLeaf } from 'obsidian';
import type { OverlayElements } from './hostOverlay';
import { fadeOut, hiddenFrames, MotionEffects, motionLoadCapMs, type Motion } from './motionEffects';
import { keepPosition, type CenterPosition } from './positionKeeper';
import type { TransitionReadiness } from './transitionReadiness';

function slide(overlay: OverlayElements, effects: MotionEffects, duration: number, entering: boolean): Promise<unknown> {
	return Promise.all(([['left', -24], ['right', 24]] as const).map(([side, offset]) => {
		const frames = [{ transform: `translateX(${offset}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }];
		return effects.animate(overlay[side].pane, entering ? frames : frames.reverse(), duration);
	}));
}

export function preserveViewPosition(view: MarkdownView, editor: EditorView | null, change: () => unknown,
	settled: CenterPosition | null = null, measure = true): void {
	const mode = view.getMode();
	if (mode === 'source' && editor?.dom.isConnected) keepPosition(editor, change, settled, measure);
	else if (mode === 'preview') {
		const scroll = view.previewMode.getScroll();
		if (change() !== false) view.previewMode.applyScroll(scroll);
	} else change();
}

/** Hides newly mounted panes until the first placement is committed. */
export class EnterMotion implements Motion {
	private readonly effects = new MotionEffects();
	private readonly win: Window;
	private ended = false;
	private cap: number | undefined;
	hidingCards = true;

	constructor(
		private readonly overlay: OverlayElements,
		private readonly readiness: TransitionReadiness,
		private readonly onEnd: (arrived: boolean) => void,
	) {
		this.win = overlay.root.win;
	}

	async start(path: string, gen: number, duration: number): Promise<void> {
		const { left, right, edges } = this.overlay;
		try {
			this.cap = this.win.setTimeout(() => this.cancel(), motionLoadCapMs);
			for (const pane of [left.pane, right.pane]) pane.setAttribute('inert', '');
			for (const el of [left.pane, right.pane, edges]) void this.effects.animate(el, hiddenFrames, 0);

			const placed = await this.readiness.whenPlaced(path, gen, this);
			if (this.ended) return;
			if (!placed) {
				this.cancel();
				return;
			}
			this.win.clearTimeout(this.cap);
			this.cap = undefined;
			this.effects.cancel();
			void this.effects.animate(edges, hiddenFrames, 0);
			this.hidingCards = false;
			await slide(this.overlay, this.effects, duration, true);
			if (this.ended) return;
			this.cleanup(true);
		} catch (error) {
			this.cancel();
			console.error(error);
		}
	}

	cancel(): void {
		this.cleanup(false);
	}

	private cleanup(arrived: boolean): void {
		if (this.ended) return;
		this.ended = true;
		this.win.clearTimeout(this.cap);
		this.readiness.cancelWaits(this);
		this.effects.cancel();
		this.overlay.left.pane.removeAttribute('inert');
		this.overlay.right.pane.removeAttribute('inert');
		this.onEnd(arrived);
	}
}

/** Owns the frozen overlay and the host position until the exit completes. */
export class ExitMotion {
	private readonly effects = new MotionEffects();
	private readonly contentEl: HTMLElement;
	private readonly win: Window;
	private ended = false;
	private cap: number | undefined;
	private stopMigration: (() => void) | undefined;

	constructor(
		private readonly leaf: WorkspaceLeaf,
		private readonly view: MarkdownView,
		private readonly editor: () => EditorView | null,
		private readonly overlay: OverlayElements,
		private readonly disposeVisuals: () => void,
		private readonly unmount: () => void,
		private readonly onEnd: () => void,
	) {
		this.contentEl = view.contentEl;
		this.win = this.contentEl.win;
	}

	get hasHost(): boolean {
		return this.leaf.view === this.view && this.view.contentEl === this.contentEl;
	}

	async start(edgeMs: number, exitMs: number): Promise<void> {
		const { root, edges, left, right } = this.overlay;
		try {
			this.stopMigration = this.contentEl.onWindowMigrated(() => this.finish());
			this.cap = this.win.setTimeout(() => this.finish(), edgeMs + exitMs + 150);
			root.addClass('is-exiting');
			left.pane.setAttribute('inert', '');
			right.pane.setAttribute('inert', '');
			await this.effects.animate(edges, fadeOut, edgeMs);
			if (this.ended) return;
			await slide(this.overlay, this.effects, exitMs, false);
			if (this.ended) return;
			this.finish();
		} catch (error) {
			this.finish();
			console.error(error);
		}
	}

	finish(preservePosition = true): void {
		if (this.ended) return;
		this.ended = true;
		this.win.clearTimeout(this.cap);
		this.stopMigration?.();
		this.effects.cancel();
		try {
			this.disposeVisuals();
		} finally {
			try {
				if (preservePosition && this.hasHost && this.contentEl.isConnected) {
					preserveViewPosition(this.view, this.editor(), this.unmount);
				} else this.unmount();
			} finally {
				this.onEnd();
			}
		}
	}
}
