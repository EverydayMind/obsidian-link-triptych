import { Scope, type App, type Editor, type EventRef, type MarkdownView, type MarkdownViewModeType, type WorkspaceLeaf } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { pickOldCenterCard, transitionDirection } from '../core/transitionPlan';
import type { Rect, Side } from '../core/types';
import { anchorFlashField, setAnchorFlash } from '../editor/anchorHighlight';
import type { BacklinkEntry, CardModel } from '../model/types';
import { arriveCards, capture, createGhost, ghostBody, placedCards, relativeRect, transform, type TransitionRows } from './cardMotion';
import type { OverlayElements } from './hostOverlay';
import { canAnimate, fadeIn, fadeOut, hiddenFrames, MotionEffects, motionLoadCapMs, type Motion } from './motionEffects';

type Timer = { win: Window; id: number };

interface TransitionOptions {
	app: App;
	leaf: WorkspaceLeaf;
	overlay: OverlayElements;
	container: HTMLElement;
	card: CardModel;
	origin: string;
	mode: MarkdownViewModeType;
	animationMs: number;
	composing: boolean;
	isActive: () => boolean;
	sides: readonly Side[];
	rows: TransitionRows;
	open: (alive: () => boolean) => Promise<boolean>;
	atDestination: () => boolean;
	whenPlaced: () => Promise<boolean>;
	scroll: () => void;
	/** False when the destination could not be placed again (panes mounted again while it settled). */
	whenSettled: () => Promise<boolean>;
	arrived: () => void;
	focus: () => void;
	onCancel: () => void;
	onEnd: () => void;
	onReveal?: () => void;
}

/** Owns the visuals, input lock and lifetime of one same-tab card navigation. */
export class TransitionRun implements Motion {
	private readonly win: Window;
	private readonly scope = new Scope();
	private activeListener: EventRef | null = null;
	private scoped = false;
	private ended = false;
	private skipMotion = false;
	private cap: Timer | null = null;
	private readonly effects = new MotionEffects();
	private waitingForArrival = false;
	private curtain: HTMLElement | null = null;
	private ghosts: HTMLElement[] = [];
	private center: Rect | null = null;
	private previous: ReturnType<typeof placedCards> = [];
	private readonly sides: readonly Side[];

	constructor(private options: TransitionOptions) {
		this.win = options.overlay.root.win;
		const order: Side[] = transitionDirection(options.card.side) === 'forward' ? ['right', 'left'] : ['left', 'right'];
		this.sides = order.filter(side => options.sides.includes(side));
	}

	get hidingCards(): boolean {
		return this.waitingForArrival && !this.skipMotion;
	}

	/** The path of the note the run left. */
	get origin(): string {
		return this.options.origin;
	}

	/** The view mode the run began in. */
	get mode(): MarkdownViewModeType {
		return this.options.mode;
	}

	/** Moves the input lock to panes mounted again while the open is still pending. */
	adopt(overlay: OverlayElements): void {
		if (this.ended || overlay === this.options.overlay) return;
		this.releaseOverlay();
		this.options = { ...this.options, overlay };
		this.lockOverlay();
		this.blurInside();
	}

	/** Locks input and runs the leave, load and arrival phases. */
	async start(): Promise<void> {
		const { overlay, animationMs, composing, open, atDestination, whenPlaced, scroll, whenSettled } = this.options;
		const animated = canAnimate(overlay.root, animationMs, composing);
		const leaveMs = Math.round(animationMs * 0.45);
		try {
			this.lockInput();
			if (this.ended) return;
			if (animated && !this.skipMotion) {
				await this.leave(leaveMs);
				if (this.ended) return;
				this.waitingForArrival = true;
			}
			this.armCap();
			const opened = await open(() => !this.ended);
			if (this.ended) return;
			if (!opened) {
				this.cancel();
				return;
			}
			this.blurInside();
			if (this.ended) return;
			const placed = atDestination() && await whenPlaced();
			if (this.ended) return;
			if (!placed || !atDestination()) {
				this.cancel();
				return;
			}
			// Settling has a cap of its own: panes mounted again meanwhile wait for a placement again.
			this.armCap();
			scroll();
			if (this.ended) return;
			const settled = await whenSettled();
			if (this.ended) return;
			this.clearCap();
			if (!settled || !atDestination()) {
				this.cancel();
				return;
			}
			if (animated && !this.skipMotion) {
				await this.arrive(Math.round(animationMs * 0.55));
				if (this.ended) return;
			}
			if (atDestination()) this.cleanup(true, animated && !this.skipMotion);
			else this.cancel();
		} catch (error) {
			this.cancel();
			console.error(error);
		}
	}

	/** Immediately clears the animation while keeping navigation and input blocking active. */
	finish(): void {
		this.skipMotion = true;
		this.effects.cancel();
		this.curtain?.remove();
		this.curtain = null;
		for (const ghost of this.ghosts.splice(0)) ghost.remove();
	}

	/** Stops navigation follow-up and releases run-owned resources. */
	cancel(): void {
		this.cleanup(false);
	}

	private lockInput(): void {
		const { app, leaf } = this.options;
		this.lockOverlay();
		this.scope.register(null, 'Escape', () => {
			this.finish();
			return false;
		});
		this.scope.register(null, null, () => false);
		this.activeListener = app.workspace.on('active-leaf-change', active => this.setScoped(active === leaf));
		this.setScoped(this.options.isActive());
		this.blurInside();
	}

	private lockOverlay(): void {
		const { overlay } = this.options;
		overlay.root.addClass('is-transitioning');
		overlay.left.pane.setAttribute('inert', '');
		overlay.right.pane.setAttribute('inert', '');
		overlay.veil.addEventListener('wheel', this.blockWheel, { passive: false });
	}

	private releaseOverlay(): void {
		const { overlay } = this.options;
		overlay.veil.removeEventListener('wheel', this.blockWheel);
		overlay.left.pane.removeAttribute('inert');
		overlay.right.pane.removeAttribute('inert');
		overlay.root.removeClass('is-transitioning');
	}

	private blurInside(): void {
		const { container } = this.options;
		const focused = container.doc.activeElement;
		if (focused?.instanceOf(HTMLElement) && container.contains(focused)) focused.blur();
	}

	private readonly blockWheel = (event: WheelEvent) => event.preventDefault();

	private setScoped(scoped: boolean): void {
		if (scoped === this.scoped) return;
		this.scoped = scoped;
		const { keymap } = this.options.app;
		if (scoped) keymap.pushScope(this.scope);
		else keymap.popScope(this.scope);
	}

	private leave(duration: number): Promise<unknown> {
		const { overlay, card } = this.options;
		const curtain = overlay.ghosts.createDiv({ cls: 'lt-curtain' });
		this.curtain = curtain;
		const root = overlay.root.getBoundingClientRect();
		const center = relativeRect(curtain.getBoundingClientRect(), root);
		this.center = center;
		const rows = capture(overlay, root, this.sides, this.options.rows, false, card);
		this.previous = placedCards(rows);
		const clicked = rows.find(row => row.card?.key === card.key && row.side === card.side);
		const leaving = [
			this.effects.animate(curtain, fadeIn, duration),
			...[...this.sides.map(side => overlay[side].track), overlay.edges]
				.map(el => this.effects.animate(el, fadeOut, duration)),
		];
		if (clicked) {
			const body = ghostBody(clicked, card.side);
			const ghost = this.ghost(center, card.target.title, body);
			leaving.push(
				this.effects.animate(ghost, [{ transform: transform(clicked.rect, center, true) }, { transform: 'none' }], duration),
				this.effects.animate(clicked.el, hiddenFrames, 0),
			);
		}
		return Promise.all(leaving);
	}

	private arrive(duration: number): Promise<unknown> {
		const { overlay, origin } = this.options;
		// Restore track opacity, measure and install the new effects before the browser paints.
		this.effects.cancel();
		const leavingGhost = this.ghosts[0];
		const root = overlay.root.getBoundingClientRect();
		const center = this.curtain ? relativeRect(this.curtain.getBoundingClientRect(), root) : this.center;
		const rows = capture(overlay, root, this.sides, this.options.rows, true);
		const oldCenterKey = pickOldCenterCard(placedCards(rows), origin);
		const arriving = arriveCards(rows, this.previous, this.sides, this.effects, duration, {
			offset: 16, matchedOpacity: 0.35, specialRow: row => {
				if (!row.card || row.card.key !== oldCenterKey || !center) return;
				const ghost = this.ghost(row.rect, row.card.target.title);
				return Promise.all([
					this.effects.animate(ghost, [{ transform: transform(center, row.rect, true) }, { transform: 'none' }], duration),
					this.effects.animate(row.el, hiddenFrames, 0),
				]);
			},
		});
		this.waitingForArrival = false;
		void this.effects.animate(overlay.edges, hiddenFrames, 0);
		for (const el of [this.curtain, leavingGhost]) {
			if (el) arriving.push(this.effects.animate(el, fadeOut, duration));
		}
		return Promise.all(arriving);
	}

	private ghost(rect: Rect, title: string, body?: string): HTMLElement {
		const ghost = createGhost(this.options.overlay.ghosts, rect, title, body);
		this.ghosts.push(ghost);
		return ghost;
	}

	private armCap(): void {
		this.clearCap();
		this.cap = { win: this.win, id: this.win.setTimeout(() => this.cancel(), motionLoadCapMs) };
	}

	private clearCap(): void {
		if (this.cap) this.cap.win.clearTimeout(this.cap.id);
		this.cap = null;
	}

	private cleanup(arrived: boolean, reveal = false): void {
		if (this.ended) return;
		this.ended = true;
		const { app, overlay, onCancel, onEnd, focus } = this.options;
		this.clearCap();
		this.finish();
		if (this.activeListener) app.workspace.offref(this.activeListener);
		this.activeListener = null;
		this.setScoped(false);
		this.releaseOverlay();
		onEnd();
		if (!arrived) onCancel();
		else {
			this.options.arrived();
			const { doc } = overlay.root;
			const focused = doc.activeElement;
			if (!focused || focused === doc.body || overlay.root.contains(focused)) focus();
			if (reveal) this.options.onReveal?.();
		}
	}
}

/** Scrolls to a backlink and owns the temporary mark in the destination editor. */
export class DestinationFlash {
	private pending: { editor: EditorView; from: number; to: number; original: string } | null = null;
	private mark: { editor: EditorView; timer: Timer } | null = null;

	/** Scrolls to a verified match, a fallback line, or the properties area. */
	reveal(view: MarkdownView, editor: EditorView | null, entry: BacklinkEntry): void {
		this.clear();
		if (view.getMode() === 'preview') {
			view.previewMode.applyScroll(entry.kind === 'frontmatter' ? 0 : Math.max(0, entry.line));
			return;
		}
		if (entry.kind === 'frontmatter') {
			view.editor.scrollTo(null, 0);
			return;
		}
		if (!editor) {
			this.revealWithEditor(view.editor, entry);
			return;
		}
		const { doc } = editor.state;
		const { from, to, original, line } = entry;
		if (from >= 0 && from < to && to <= doc.length && doc.sliceString(from, to) === original) {
			this.pending = { editor, from, to, original };
			editor.dispatch({ effects: EditorView.scrollIntoView(from, { y: 'center' }) });
		} else if (line >= 0 && line < doc.lines) {
			editor.dispatch({ effects: EditorView.scrollIntoView(doc.line(line + 1).from, { y: 'center' }) });
		}
	}

	private revealWithEditor(editor: Editor, { from, to, original, line }: BacklinkEntry): void {
		if (0 <= from && from < to) {
			const start = editor.offsetToPos(from);
			const end = editor.offsetToPos(to);
			if (editor.getRange(start, end) === original) {
				editor.scrollIntoView({ from: start, to: end }, true);
				return;
			}
		}
		if (0 <= line && line < editor.lineCount()) {
			const start = { line, ch: 0 };
			editor.scrollIntoView({ from: start, to: start }, true);
		}
	}

	/** Marks a destination range that still matches after the arrival animation. */
	show(): void {
		const pending = this.pending;
		this.pending = null;
		if (!pending) return;
		const { editor, from, to, original } = pending;
		const { doc } = editor.state;
		if (!editor.dom.isConnected || from < 0 || from >= to || to > doc.length
			|| doc.sliceString(from, to) !== original) return;
		const win = editor.dom.win;
		this.mark = { editor, timer: { win, id: win.setTimeout(() => this.clear(), 1200) } };
		editor.dispatch({ effects: setAnchorFlash.of({ from, to }) });
	}

	/** Discards a pending range and clears any visible mark owned by the given editor. */
	clear(owner?: EditorView): void {
		if (!owner || this.pending?.editor === owner) this.pending = null;
		if (!this.mark || (owner && this.mark.editor !== owner)) return;
		const { editor, timer } = this.mark;
		this.mark = null;
		timer.win.clearTimeout(timer.id);
		timer.win.queueMicrotask(() => {
			// Detachment can be reported during a CodeMirror update.
			if (editor.dom.isConnected && this.mark?.editor !== editor && editor.state.field(anchorFlashField, false) !== undefined) {
				editor.dispatch({ effects: setAnchorFlash.of(null) });
			}
		});
	}
}
