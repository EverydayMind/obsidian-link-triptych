import { MapMode } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Keymap, MarkdownView, Notice, type App, type Modal, type TAbstractFile, type TFile, type WorkspaceLeaf } from 'obsidian';
import { fitPanes, sameFit, type PaneFit } from '../core/paneFit';
import { destinationEntry } from '../core/transitionPlan';
import type { Panes, Side } from '../core/types';
import { anchorHighlightField, setAnchorHighlights } from '../editor/anchorHighlight';
import type { EditorRegistry } from '../editor/editorRegistry';
import type { SourceCache } from '../model/graphSource';
import type { MergeProgress } from '../model/noteMerge';
import { ObsidianGraphSource } from '../model/obsidianGraphSource';
import { TriptychModel, type ModelChange } from '../model/triptychModel';
import type { CardModel } from '../model/types';
import { findSimilarNotes, verbexAvailable } from '../model/verbexNotes';
import type { LinkTriptychSettings } from '../settings/schema';
import type { TransitionRows } from './cardMotion';
import { CardContent } from './cardContent';
import { CardList, type CardActions, type Translator } from './cardList';
import { CenterInput } from './centerInput';
import { EdgeReveal } from './edgeReveal';
import { DestinationFlash, TransitionRun } from './focusTransition';
import { FrameScheduler, type DirtyFlag, type FrameClient } from './frameScheduler';
import { HostOverlay } from './hostOverlay';
import { createMergeDialog } from './mergeDialog';
import { EnterMotion, ExitMotion, preserveViewPosition } from './modeMotion';
import { canAnimate, motionLoadCapMs, type Motion } from './motionEffects';
import { decideOpen, type OpenDecision } from './navigation';
import { NavigationMotion } from './navigationMotion';
import { takeAnchor, type CenterPosition } from './positionKeeper';
import type { ReadingSections } from './readingSections';
import { ReadingWatch } from './readingWatch';
import { SimilarNotes } from './similarNotes';
import { TransitionReadiness } from './transitionReadiness';
import { TriptychFrame, type PaneFocusTarget } from './triptychFrame';

type AppliedFit = Exclude<PaneFit, { kind: 'none' }>;

interface MountedTab {
	overlay: HostOverlay;
	lists: { left: CardList; right: CardList };
	frame: TriptychFrame;
	content: CardContent;
	model: TriptychModel;
	similar: SimilarNotes | null;
	mergeDialog: Modal | null;
	path: string | null;
	file: TFile | null;
	mode: ReturnType<MarkdownView['getMode']>;
	fit: AppliedFit;
	paddingDirty: boolean;
	/** The model of this path and mode failed: the active view tries it again on its next refresh. */
	modelFailed: boolean;
	stopRails: () => void;
}

const emptySide = { cards: [], hiddenTitleCount: 0, overflow: 0 };
const sides = ['left', 'right'] as const;

/** Coordinates the overlay, model and editor for a single enabled leaf. */
export class TriptychController implements FrameClient {
	private readonly source: ObsidianGraphSource;
	private view: MarkdownView | null = null;
	/**
	 * The file whose text the editor holds, null when unknown (an editor from before this started).
	 * Obsidian sets view.file first and replaces the text only after reading the disk.
	 */
	private textFile: TFile | null = null;
	/** A refresh came before the text of the new note and waits for it. */
	private awaitingText = false;
	private watchedContent: HTMLElement | null = null;
	private tab: MountedTab | null = null;
	private enabled = false;
	private gen = 0;
	private observer: ResizeObserver | null = null;
	private stopWindowResize: (() => void) | null = null;
	/** The center position from the last frame whose content width matched the applied fit. */
	private settledCenter: CenterPosition | null = null;
	private settledAt = 0;
	private stopMigration: (() => void) | null = null;
	private stopEditor: (() => void) | null = null;
	private observedWidth = -1;
	private failedWidth: number | null = null;
	private lastFile: TFile | null = null;
	private lastMode: MountedTab['mode'] | null = null;
	private warned = false;
	/** The panes picked for this tab; null follows the default setting. */
	private chosen: Panes | null = null;
	private openSide: Side = 'left';
	/** Set while the pane focus command opens a rail: null when not, true once a fit wanted the focus on the center. */
	private heldCenterFocus: boolean | null = null;
	private deletedFile: TFile | null = null;
	private pointerKey: string | null = null;
	private focusKey: string | null = null;
	private highlightedEditor: EditorView | null = null;
	private highlightVersion = 0;
	private navigation = 0;
	private opening: Promise<void> = Promise.resolve();
	private motion: Motion | null = null;
	private ownOpen: { file: TFile; run: TransitionRun } | null = null;
	/** The destination a run's open committed; the run may still wait for its cards there. */
	private landed: { file: TFile; run: TransitionRun } | null = null;
	private enter: { view: WorkspaceLeaf['view']; until: number } | null = null;
	private exit: ExitMotion | null = null;
	private readonly readiness = new TransitionReadiness(() => this.invalidate('geometry'));
	private readonly flash = new DestinationFlash();
	private centerScroll: 'user' | 'plugin' | null = null;
	private readonly centerInput = new CenterInput(() => this.editor());
	private readonly readingWatch = new ReadingWatch(() => this.invalidate('geometry'));

	constructor(
		private readonly app: App,
		private readonly leaf: WorkspaceLeaf,
		private settings: LinkTriptychSettings,
		private readonly t: Translator,
		private readonly scheduler: FrameScheduler,
		private readonly registry: EditorRegistry<MarkdownView>,
		private readonly hoverSource: string,
		private readonly readingSections: ReadingSections,
		private readonly mergeProgress: MergeProgress,
	) {
		this.source = new ObsidianGraphSource(app);
	}

	/** Returns the current host window for frame scheduling. */
	get win(): Window {
		return this.view?.contentEl.win ?? this.leaf.view.containerEl.win;
	}

	/** Reports the loaded center path, if present. */
	get centerPath(): string | null {
		return this.tab?.path ?? null;
	}

	/** Reports whether the enabled leaf currently has side panes. */
	get mounted(): boolean {
		return this.tab !== null;
	}

	/** Starts tracking the leaf and mounts if its view is ready. */
	enable(animate = false): void {
		this.finishExit();
		if (this.enabled) return;
		this.enter = animate ? { view: this.leaf.view, until: performance.now() + motionLoadCapMs } : null;
		this.enabled = true;
		this.gen++;
		this.scheduler.add(this);
		this.stopEditor = this.registry.subscribe({
			docChanged: (owner, { changes }) => {
				if (owner === this.view) this.textArrived(owner);
				const tab = this.tab;
				if (owner !== this.view || !tab || owner.file?.path !== tab.path) return;
				const editor = this.editor();
				if (!editor) return;
				tab.model.mapAnchors(
					(pos, assoc) => changes.mapPos(pos, assoc, MapMode.TrackDel),
					(from, to) => Boolean(changes.touchesRange(from, to)),
				);
				tab.model.editorChanged(editor.state.doc.toString());
			},
			geometryChanged: owner => {
				if (owner === this.view) this.invalidate('geometry');
			},
			scrolled: (owner, editor) => {
				if (!this.tab || owner !== this.view || editor !== this.editor()) return;
				const win = owner.contentEl.win;
				const user = this.centerInput.isUser(win.performance.now());
				this.centerScroll = user ? 'user' : 'plugin';
				// The kept center predates this scroll; the next frame takes a new one. Plugin scrolls keep it:
				// they include the editor's own re-anchoring at an unfitted width, which it exists to undo.
				if (user) this.settledCenter = null;
				this.invalidate('scroll');
			},
			attached: owner => {
				if (owner !== this.view) return;
				this.textArrived(owner);
				this.invalidate('geometry');
				owner.contentEl.win.queueMicrotask(() => {
					if (this.view !== owner) return;
					const tab = this.tab;
					if (!tab) {
						this.failedWidth = null;
						void this.refresh();
					} else if (owner.file && tab.mode === 'source' && tab.file === owner.file
						&& tab.path === owner.file.path && owner.getMode() === 'source') {
						// Obsidian empties the editor of an edited note before leaving it: its cards stay until then.
						// The view's data tells that from a note that is empty.
						const text = owner.editor.getValue();
						if (text !== '' || owner.data === '') tab.model.editorReplaced(text);
					}
				});
			},
			detached: (owner, editor) => {
				if (owner !== this.view) return;
				if (this.highlightedEditor === editor) this.clearHighlight();
				this.flash.clear(editor);
				this.invalidate('geometry');
			},
		});
		void this.refresh();
	}

	/**
	 * Refreshes view identity, center file and mode after workspace changes.
	 * `measure` is false for a resize: the editor may hold a measurement of the unfitted width.
	 */
	async refresh(measure = true): Promise<void> {
		if (!this.enabled) return;
		const view = this.leaf.view instanceof MarkdownView && !this.leaf.isDeferred ? this.leaf.view : null;
		if (view !== this.view || (view && view.contentEl !== this.watchedContent)) {
			if (view !== this.enter?.view || this.view) this.enter = null;
			this.teardown();
			this.unwatch();
			this.view = view;
			this.textFile = null;
			this.awaitingText = false;
			this.failedWidth = null;
			if (view) this.watch(view);
		}
		if (!view?.file || view.file === this.deletedFile) {
			this.teardown();
			return;
		}
		this.deletedFile = null;
		const mode = view.getMode();
		// The center still shows the note it leaves: its cards stay with that text, and the new text brings the refresh back.
		this.awaitingText = mode === 'source' && this.textFile !== null && this.textFile !== view.file;
		if (this.tab && this.tab.file !== view.file) this.tab.mergeDialog?.close();
		if (this.awaitingText) {
			if (this.tab) this.refreshSimilar(this.tab, view);
			return;
		}
		if (view.file !== this.lastFile || mode !== this.lastMode) this.failedWidth = null;
		this.lastFile = view.file;
		this.lastMode = mode;
		const root = this.tab?.overlay.elements?.root;
		if (root && root.parentElement !== view.contentEl) this.teardown();
		// Panes come back after a too narrow width when the width changes: a resize, not an event.
		if (!this.tab && !this.mount(view, mode, measure && this.failedWidth === null)) {
			// The panes stay down: a run this center does not continue ends now, not when they return.
			if (this.motion instanceof TransitionRun && !this.continuesRun(this.motion, view, mode, true)) {
				this.motion.cancel();
				this.navigation++;
			}
			return;
		}
		const tab = this.tab!;
		if (this.app.workspace.getActiveViewOfType(MarkdownView) !== view) tab.frame.cancelFocus();
		const path = view.file.path;
		// A failed model is built again only for the active view, not on every workspace event of every tab.
		const retry = tab.modelFailed && this.app.workspace.getActiveViewOfType(MarkdownView) === view;
		if (tab.path === path && tab.file === view.file && tab.mode === mode && !retry) {
			// Nothing changed: keep in-flight content loads (same generation) and reissue only missing ones.
			tab.content.refresh();
			this.refreshSimilar(tab, view);
			this.invalidate('layout');
			return;
		}
		const sameMode = tab.mode === mode;
		const sameNote = tab.file === view.file && tab.path === path;
		const ownOpen = view.file === this.ownOpen?.file;
		const skipCapture = this.motion?.hidingCards === true;
		tab.frame.cancelDisclosure(sameNote);
		const run = this.motion instanceof TransitionRun ? this.motion : null;
		const continueOpen = run !== null && this.continuesRun(run, view, mode, tab.file === null);
		if (!continueOpen) {
			this.motion?.cancel();
			// Without a run, the open chain may still be committing a recent same-tab click.
			this.navigation++;
		}
		if (!sameMode && !this.applyFit(view, tab.overlay, true, null, measure)) return;
		// Panes mounted again during the run are locked like the ones it started on.
		if (continueOpen && tab.overlay.elements) run.adopt(tab.overlay.elements);
		const gen = ++this.gen;
		if (tab.file !== null || !continueOpen) this.flash.clear();
		this.startCenterMotion(tab, view.file, path, gen, sameMode && !ownOpen, !skipCapture);
		const changedFile = tab.file !== view.file;
		this.clearHighlight();
		tab.path = path;
		tab.file = view.file;
		tab.mode = mode;
		if (mode !== 'preview') this.readingWatch.dispose();
		tab.modelFailed = false;
		tab.frame.recenter();
		tab.content.update(null);
		for (const side of sides) {
			tab.overlay.setPaneStatus(side, 'loading');
			tab.lists[side].update(emptySide, sameNote);
		}
		this.updateCounts(tab, 0, 0);
		if (changedFile) tab.similar?.collapse(true);
		if (this.tab !== tab || this.gen !== gen) return;
		this.refreshSimilar(tab, view);
		if (this.tab !== tab || this.gen !== gen) return;
		this.invalidate('layout');
		try {
			if (mode === 'source') this.textFile = view.file;
			await tab.model.setCenter(path, mode === 'source' ? view.editor.getValue() : null);
			if (gen !== this.gen || this.tab !== tab) return;
			this.invalidate('model');
		} catch (error) {
			if (gen === this.gen && tab === this.tab) {
				this.readiness.modelFailed(gen);
				// No cards come for this center: the panes stop waiting, and so does a pending pane focus.
				for (const side of sides) tab.overlay.setPaneStatus(side, 'ready');
				tab.frame.dropFocus();
				// The tab keeps its path (renames, the run's placement wait), and the next refresh of the active view tries again.
				// The dropped focus can go to the center, whose workspace events may already have started a new one.
				if (gen === this.gen && tab === this.tab) tab.modelFailed = true;
				console.error(error);
			}
		}
	}

	/** Notes whose text the editor holds now, and makes up for a refresh that came before it. */
	private textArrived(view: MarkdownView): void {
		this.textFile = view.file;
		// The editor reports this from inside its own update.
		if (this.awaitingText) view.contentEl.win.queueMicrotask(() => {
			if (this.view === view && this.awaitingText) void this.refresh();
		});
	}

	/**
	 * Whether a card transition goes on, only in the mode it began in: at its own destination as its
	 * open commits it, or while the panes are down or just mounted again, at the note it left while
	 * its open is pending (the open checks that note itself) or, once the open committed, only at that
	 * destination.
	 */
	private continuesRun(run: TransitionRun, view: MarkdownView, mode: MountedTab['mode'], fresh: boolean): boolean {
		if (mode !== run.mode || !view.file) return false;
		if (view.file === this.ownOpen?.file && this.ownOpen.run === run) return true;
		if (!fresh) return false;
		return this.landed?.run === run ? view.file === this.landed.file : view.file.path === run.origin;
	}

	/** Stops work immediately and optionally retains the frozen overlay for the exit. */
	disable({ animate = false, onExitEnd = () => {} } = {}): void {
		this.motion?.cancel();
		this.gen++;
		this.navigation++;
		this.enabled = false;
		this.enter = null;
		const view = this.view;
		const editor = this.editor();
		const returnFocus = this.tab?.similar?.focused && this.app.workspace.getActiveViewOfType(MarkdownView) === view;
		const tab = this.detachTab();
		if (returnFocus) this.focusCenter(tab?.overlay.elements?.root);
		this.unwatch();
		this.stopEditor?.();
		this.stopEditor = null;
		this.view = null;
		this.scheduler.remove(this);
		const overlay = tab?.overlay.elements;
		const { animationMs } = this.settings;
		if (animate && tab && view && overlay && canAnimate(overlay.root, animationMs, editor?.composing ?? false)) {
			const exit = new ExitMotion(this.leaf, view, () => this.editor(view), overlay, () => this.disposeVisuals(tab),
				() => tab.overlay.unmount(), () => {
					this.exit = null;
					onExitEnd();
				});
			this.exit = exit;
			void exit.start(Math.round(animationMs * 0.2), Math.round(animationMs * 0.45));
		} else {
			if (tab) this.unmount(tab, view);
			onExitEnd();
		}
	}

	/** Removes a departing overlay synchronously, including before a fresh mount. */
	finishExit(preservePosition = true): void {
		this.exit?.finish(preservePosition);
	}

	/** Reports whether an exit still belongs to the current view and content element. */
	get hasExitHost(): boolean {
		return this.exit?.hasHost ?? false;
	}

	/** Reattaches both side panes in the next frame. */
	resync(): void {
		this.tab?.frame.resync();
	}

	/** Reports whether the mounted frame can synchronize with the current editor. */
	canResync(): boolean {
		return this.tab?.frame.syncable === true && this.editor() !== null;
	}

	/** Opens a folded pane if needed and queues focus for its next published layout. */
	focusPane(side: Side, checking: boolean): boolean {
		const { tab, view } = this;
		if (!tab || tab.fit[side].mode === 'hidden' || !view || this.leaf.view !== view || tab.file !== view.file
			|| !tab.overlay.elements?.root.isConnected || tab.frame.focusLocked) return false;
		if (!checking) {
			// The focus goes to the pane next: a fit that hides the focused pane does not send it to the center first.
			this.heldCenterFocus = false;
			let wanted = false;
			try {
				this.openRail(view, side);
			} finally {
				wanted = this.releaseCenterFocus();
			}
			if (this.tab !== tab || tab.fit[side].mode !== 'open') {
				if (wanted) this.focusCenter();
				return false;
			}
			this.requestPaneFocus(view, tab, side, 'command', view.contentEl.doc.activeElement, wanted);
		}
		return true;
	}

	/** The panes this tab shows while it is enabled. */
	get panes(): Panes {
		return this.chosen ?? this.settings.defaultPanes;
	}

	/** Picks the panes of this tab, also before it is enabled. */
	showPanes(panes: Panes): void {
		const old = this.panes;
		this.chosen = panes;
		if (old === panes) return;
		this.refit();
		void this.refresh();
	}

	/** Applies updated widths and model and preview options. */
	updateSettings(settings: LinkTriptychSettings): void {
		const old = this.settings;
		const oldPanes = this.panes;
		this.settings = settings;
		if (old.leftWidth !== settings.leftWidth || old.rightWidth !== settings.rightWidth || oldPanes !== this.panes) this.refit();
		this.tab?.content.updateSettings(settings);
		this.tab?.model.updateSettings(settings);
		void this.refresh();
	}

	/** Fits the mounted panes again and lets a refresh retry a width that was too narrow before. */
	private refit(): void {
		this.failedWidth = null;
		if (this.view && this.tab) this.applyFit(this.view, this.tab.overlay);
	}

	/** Remeasures native padding and card header offsets after Obsidian changes its CSS. */
	cssChanged(settled: CenterPosition | null = null, measure = true): void {
		this.failedWidth = null;
		if (this.tab && this.view) {
			const view = this.view;
			if (this.applyFit(view, this.tab.overlay, true, settled, measure) && this.tab) {
				this.tab.lists.left.remeasure();
				this.tab.lists.right.remeasure();
				this.invalidate('layout');
			}
		}
		void this.refresh(measure);
	}

	/** Forwards an indexed file revision to the active model; a new revision of a failed center tries it again. */
	metadataChanged(path: string, data: string, cache: SourceCache): void {
		this.tab?.model.metadataChanged(path, data, cache);
		if (this.tab?.mode === 'preview' && this.tab.path === path) this.invalidate('geometry');
		if (this.tab?.modelFailed && this.tab.path === path) void this.refresh();
	}

	/** Requests a fresh measurement when the reading renderer records one of this tab's sections. */
	readingRecorded(file: TFile): void {
		if (this.view?.file === file && this.view.getMode() === 'preview') this.invalidate('geometry');
	}

	/** Forwards vault graph resolution to the active model. */
	resolved(): void {
		this.tab?.model.resolved();
	}

	/** Handles vault mutations, including a renamed or deleted center file. */
	vaultChanged(kind: 'create' | 'delete' | 'rename', file: TAbstractFile, oldPath?: string): void {
		const center = this.view?.file;
		if (kind === 'delete' && center && (center === file || center.path.startsWith(file.path + '/'))) {
			this.motion?.cancel();
			this.gen++;
			this.deletedFile = center;
			this.teardown();
			return;
		}
		if (kind === 'delete' && center && this.tab?.file !== center
			&& (this.tab?.file === file || this.tab?.path?.startsWith(file.path + '/'))) {
			void this.refresh();
			return;
		}
		if (kind === 'rename' && oldPath && this.centerPath
			&& (oldPath === this.centerPath || this.centerPath.startsWith(oldPath + '/'))) void this.refresh();
		else this.tab?.model.vaultChanged(kind, file.path, oldPath);
	}

	/** Returns the number of bound resize and intersection observers. */
	observerCount(): number {
		return Number(this.observer !== null)
			+ (this.tab?.lists.left.observerCount() ?? 0)
			+ (this.tab?.lists.right.observerCount() ?? 0)
			+ this.readingWatch.observerCount();
	}

	/** Reports curve count and synchronization state for this tab. */
	frameStats() {
		return this.tab?.frame.stats() ?? { edges: 0, sync: { left: 'locked-off', right: 'locked-off' } as const };
	}

	/** Measures the center and reads both pane layouts. */
	read(): void {
		const tab = this.tab;
		const view = this.view;
		if (!tab || !view) return;
		const editor = this.editor();
		tab.frame.configure(editor !== null, this.settings.syncScroll);
		const scroll = this.centerScroll;
		this.centerScroll = null;
		const preview = tab.mode === 'preview' ? view.previewMode : null;
		const previewV = preview?.getScroll() ?? 0;
		const container = preview?.containerEl ?? null;
		this.readingWatch.update(preview ? view : null, container);
		const snapshot = tab.model.snapshot();
		const scroller = container?.querySelector<HTMLElement>(':scope > .markdown-preview-view');
		const file = view.file;
		const reading = scroller && file && tab.file === file && snapshot?.centerPath === file.path
			? { scroller, model: tab.model, sections: this.readingSections, file } : null;
		tab.frame.read(editor, view.contentEl, snapshot, scroll, this.highlightKey, Number.isFinite(previewV) ? previewV : 0, reading);
		// A frame between a window resize and its fit sees the unfitted width; keep the earlier position.
		// A hidden tab has no position to keep.
		const width = view.contentEl.clientWidth;
		if (!editor || width === 0) this.settledCenter = null;
		else if (width === this.observedWidth) {
			this.settledCenter = takeAnchor(editor);
			this.settledAt = view.contentEl.win.performance.now();
		}
	}

	/** Computes both pane layouts. */
	compute(): void {
		this.tab?.frame.compute(this.settings);
	}

	/** Writes both pane layouts. */
	write(): void {
		const tab = this.tab;
		if (!tab) return;
		const write = this.readiness.startWrite();
		const gen = this.gen;
		tab.frame.write(this.settings);
		// The write ends by giving a pending focus, whose workspace events may start a new center or take the tab down.
		if (this.tab !== tab || this.gen !== gen) return;
		const position = tab.frame.settlingPosition();
		if (position) this.readiness.written(tab.path, this.gen, tab.mode === 'source' && !this.editor(), position, write);
	}

	private editor(view = this.view): EditorView | null {
		if (!view || view.getMode() !== 'source') return null;
		const editor = this.registry.get(view);
		return editor && view.contentEl.contains(editor.dom) ? editor : null;
	}

	private invalidate(flag: DirtyFlag): void {
		if (this.tab) this.scheduler.invalidate(this, flag);
	}

	private preserve(view: MarkdownView, change: () => unknown, settled: CenterPosition | null = null, measure = true): void {
		preserveViewPosition(view, this.editor(view), change, settled, measure);
	}

	private mount(view: MarkdownView, mode: MountedTab['mode'], measure = true): boolean {
		const width = view.contentEl.clientWidth;
		if (width === 0 || this.failedWidth === width) return false;
		const { containerEl, contentEl } = view;
		const overlay = new HostOverlay({ containerEl, contentEl },
			{ left: this.t('backlinksTitle'), right: this.t('outlinksTitle') },
			{ left: this.t('showBacklinks'), right: this.t('showOutlinks') });
		const fit = this.applyFit(view, overlay, false, null, measure);
		const panes = overlay.elements;
		if (!fit || !panes) return false;
		const actions: CardActions = {
			open: (card, index, evt) => this.open(card, index, evt),
			revealAnchor: (card, id) => this.reveal(card, id),
			expandTitleGroup: () => this.tab?.model.setTitleGroupExpanded(true),
			cardVisible: (card, visible) => this.tab?.content.setVisible(card, visible),
			hover: (card, entered) => this.setHighlight('pointerKey', card, entered),
			focus: (card, entered) => this.setHighlight('focusKey', card, entered),
			handoffFocus: (side, index, origin) => {
				// The focused row is being removed: its focus is the plugin's to place.
				if (this.tab) this.requestPaneFocus(view, this.tab, side, index, origin, true);
			},
			focusCenter: () => this.focusCenter(),
			hoverTitle: (card, targetEl, event) => this.previewOnHover(card, targetEl, event),
			resized: () => this.invalidate('layout'),
		};
		const lists = {
			left: new CardList(panes.left.track, panes.left.scroller, 'left', this.t, actions, fit.left.mode !== 'open'),
			right: new CardList(panes.right.track, panes.right.scroller, 'right', this.t, actions, fit.right.mode !== 'open'),
		};
		const frame = new TriptychFrame(panes, lists, mode === 'source', this.settings.syncScroll, this.t, flag => this.invalidate(flag ?? 'scroll'));
		const timers = {
			setTimeout: (fn: () => void, ms: number) => {
				const win = view.contentEl.win;
				return { win, id: win.setTimeout(fn, ms) };
			},
			clearTimeout: (handle: unknown) => {
				const { win, id } = handle as { win: Window; id: number };
				win.clearTimeout(id);
			},
		};
		const model = new TriptychModel(this.source, this.settings, timers);
		const content = new CardContent(this.app, this.source, lists, this.settings, () => this.gen, this.t);
		const stopRails = overlay.bindRails(side => this.openRail(view, side));
		const tab: MountedTab = {
			overlay, lists, frame, content, model, path: null, file: null, mode, fit, paddingDirty: false, modelFailed: false, stopRails,
			similar: null, mergeDialog: null,
		};
		this.tab = tab;
		model.subscribe(change => this.modelChanged(tab, change));
		return true;
	}

	private applyFit(view: MarkdownView, overlay: HostOverlay, remeasure = false, settled: CenterPosition | null = null,
		measure = true): AppliedFit | null {
		const { contentEl } = view;
		const tab = this.tab;
		const choice = this.panes;
		// Both panes at a narrow width later keep the one shown now open.
		if (choice !== 'both') this.openSide = choice;
		if (tab && remeasure) tab.paddingDirty = true;
		if (contentEl.clientWidth === 0) return tab?.fit ?? null;
		let applied = tab?.fit ?? null;
		let returnFocus = false;
		this.preserve(view, () => {
			const remeasured = tab?.paddingDirty === true;
			if (tab?.paddingDirty) {
				overlay.remeasureOriginalPadding();
				tab.paddingDirty = false;
			}
			const panes = overlay.mount();
			const before = contentEl.clientWidth;
			if (before === 0) {
				if (!tab) overlay.unmount();
				return remeasured;
			}
			const fit = fitPanes({ contentWidth: before, originalPadding: overlay.originalPadding,
				left: this.settings.leftWidth, right: this.settings.rightWidth, open: this.openSide, panes: choice });
			const same = fit.kind !== 'none' && sameFit(applied, fit);
			// New padding moves the center even when the columns keep their widths: verify and restore.
			if (same && !remeasured) return false;
			const editable = view.getMode() === 'source';
			const editor = this.editor(view);
			if (!tab && fit.kind !== 'none' && editable && !editor) {
				overlay.unmount();
				return false;
			}
			if (!same) this.finishFitMotion();
			returnFocus = overlay.focusWillBeHidden(fit);
			// A focused rail button is hidden when its pane opens: focus moves into the pane once it is shown.
			const active = contentEl.doc.activeElement;
			const railFocus = tab && fit.kind !== 'none'
				? sides.find(side => fit[side].mode === 'open' && tab.fit[side].mode === 'rail' && panes[side].rail === active) ?? null
				: null;
			if (fit.kind !== 'none') {
				const folded = { left: fit.left.mode !== 'open', right: fit.right.mode !== 'open' };
				this.clearFoldedHighlights(tab, folded);
				if (tab) tab.frame.setFolded(folded, () => overlay.setFit(fit));
				else overlay.setFit(fit);
				const scroller = editor?.scrollDOM ?? (editable ? contentEl.querySelector('.cm-scroller') : null);
				if (overlay.matchesFit(before, fit, scroller, editable)) {
					applied = fit;
					if (tab) tab.fit = fit;
					if (railFocus && tab) this.requestPaneFocus(view, tab, railFocus, 'rail', active, true);
					return;
				}
				// A rail that had the focus is hidden by now: the focus has already dropped to the body.
				returnFocus ||= railFocus !== null || panes.root.contains(contentEl.doc.activeElement);
			}
			// A pending focus for focus the plugin hid goes with the panes: the center takes it.
			returnFocus ||= tab?.frame.hiddenFocusPending === true;
			applied = null;
			this.rejectWidth(before, overlay);
			// Without panes before, taking them down again left the center as it was.
			return tab ? undefined : false;
		}, settled, measure);
		if (returnFocus) {
			if (this.heldCenterFocus === null) this.focusCenter();
			else this.heldCenterFocus = true;
		}
		return applied;
	}

	/** Ends holding the center focus and reports whether a fit wanted it on the center meanwhile. */
	private releaseCenterFocus(): boolean {
		const wanted = this.heldCenterFocus === true;
		this.heldCenterFocus = null;
		return wanted;
	}

	private openRail(view: MarkdownView, side: Side): void {
		const tab = this.tab;
		if (!tab || tab.fit[side].mode !== 'rail') return;
		this.openSide = side;
		this.applyFit(view, tab.overlay);
	}

	private focusCenter(root = this.tab?.overlay.elements?.root): void {
		this.app.workspace.setActiveLeaf(this.leaf, { focus: true });
		const active = root?.doc.activeElement;
		if (active?.instanceOf(HTMLElement) && root?.contains(active)) active.blur();
	}

	/**
	 * Keeps a pending pane focus only for this view, note and window, and while nothing else took focus.
	 * A mode change keeps the note and can hide the element that originally had focus. A request that
	 * took the focus from an element the plugin hid or removed (`fromHidden`) gives it to the center when
	 * it is dropped and the focus is still on the body.
	 */
	private requestPaneFocus(view: MarkdownView, tab: MountedTab, side: Side, target: PaneFocusTarget, origin: Element | null, fromHidden = false): void {
		const { contentEl } = view;
		const win = contentEl.win;
		const file = tab.file;
		const panes = tab.overlay.elements;
		const owned = () => this.tab === tab && tab.file === file && view.file === file && this.leaf.view === view
			&& contentEl === this.watchedContent && contentEl.win === win && panes !== null && panes.root.isConnected
			&& this.app.workspace.getActiveViewOfType(MarkdownView) === view;
		const unfocused = () => {
			const active = contentEl.doc.activeElement;
			return active === null || active === contentEl.doc.body;
		};
		tab.frame.requestFocus(side, target, () => owned() && (unfocused() || contentEl.doc.activeElement === origin), fromHidden, () => {
			if (owned() && unfocused()) this.focusCenter();
		});
	}

	private finishFitMotion(): void {
		if (this.motion instanceof TransitionRun) this.motion.finish();
		else this.motion?.cancel();
	}

	private rejectWidth(width: number, overlay: HostOverlay): void {
		this.enter = null;
		this.failedWidth = width;
		const tab = this.detachTab(this.motion instanceof TransitionRun);
		if (tab) this.disposeVisuals(tab);
		overlay.unmount();
		if (this.warned) return;
		this.warned = true;
		new Notice(this.t('narrowWidthWarning'));
	}

	private watch(view: MarkdownView): void {
		const { contentEl } = view;
		this.watchedContent = contentEl;
		this.observedWidth = contentEl.clientWidth;
		this.centerInput.bind(contentEl.win);
		this.bindResize(view);
		this.stopMigration = contentEl.onWindowMigrated(() => {
			if (contentEl !== this.watchedContent) return;
			this.readingWatch.dispose();
			// The new window may already have measured the editor at its own width, so the center is put
			// back where the last fitted frame saw it, without running a measurement, unless input on the
			// center came after that (binding the new window forgets the input).
			const settled = this.centerInput.inputSince(this.settledAt) ? null : this.settledCenter;
			// The editor applies that move at its next measurement, so until a frame reads the center
			// again a resize sends it again too. Without a width or an editor nothing keeps it, and a
			// fit below that takes the tab down (too narrow, torn down) drops it.
			this.settledCenter = contentEl.clientWidth > 0 && this.editor() ? settled : null;
			// The new window's clock starts elsewhere: any input there counts until a frame takes a position.
			this.settledAt = 0;
			this.motion?.cancel();
			this.tab?.mergeDialog?.close();
			this.tab?.similar?.collapse(true);
			this.tab?.frame.windowMigrated();
			this.flash.clear();
			this.centerInput.bind(contentEl.win);
			this.centerScroll = null;
			this.observedWidth = contentEl.clientWidth;
			this.bindResize(view);
			this.tab?.lists.left.bindObservers();
			this.tab?.lists.right.bindObservers();
			const editor = this.editor();
			if (editor) this.tab?.model.editorChanged(editor.state.doc.toString());
			this.cssChanged(settled, false);
		});
	}

	private bindResize(view: MarkdownView): void {
		this.unbindResize();
		const win = view.contentEl.win as Window & { ResizeObserver: typeof ResizeObserver };
		const check = () => {
			if (this.observer !== observer) return;
			const width = view.contentEl.clientWidth;
			if (width > 0) this.invalidate('layout');
			else this.settledCenter = null;
			if (width === this.observedWidth) return;
			// Input on the center since the kept position (a wheel whose scroll is not reported yet) may
			// have moved it.
			if (this.centerInput.inputSince(this.settledAt)) this.settledCenter = null;
			this.observedWidth = width;
			this.failedWidth = null;
			if (this.tab) this.applyFit(view, this.tab.overlay, false, this.settledCenter, false);
			else void this.refresh(false);
		};
		const observer = new win.ResizeObserver(check);
		this.observer = observer;
		observer.observe(view.contentEl, { box: 'border-box' });
		// A window resize reaches the editor's measure frame before the observer: CodeMirror would
		// re-estimate line heights at the unfitted width and drift the first visible line. The resize
		// event runs before that frame, so the fit is already written when the editor measures.
		win.addEventListener('resize', check);
		this.stopWindowResize = () => win.removeEventListener('resize', check);
	}

	private unbindResize(): void {
		this.observer?.disconnect();
		this.observer = null;
		this.stopWindowResize?.();
		this.stopWindowResize = null;
	}

	private unwatch(): void {
		this.centerInput.unbind();
		this.stopMigration?.();
		this.stopMigration = null;
		this.unbindResize();
		this.settledCenter = null;
		this.watchedContent = null;
	}

	private teardown(): void {
		this.motion?.cancel();
		const tab = this.detachTab();
		if (tab) this.unmount(tab, this.view);
	}

	private detachTab(keepNavigation = false): MountedTab | null {
		this.readiness.cancelWaits();
		if (!keepNavigation) this.flash.clear();
		const tab = this.tab;
		if (!tab) return null;
		if (!keepNavigation) this.navigation++;
		this.clearHighlight();
		this.tab = null;
		tab.mergeDialog?.close();
		tab.similar?.detach();
		this.readingWatch.dispose();
		this.centerScroll = null;
		// No frame refreshes the kept anchor without a tab, and the center can scroll meanwhile.
		this.settledCenter = null;
		this.scheduler.remove(this);
		if (this.enabled) this.scheduler.add(this);
		tab.stopRails();
		tab.content.dispose();
		tab.model.dispose();
		tab.frame.detach();
		tab.lists.left.detach();
		tab.lists.right.detach();
		return tab;
	}

	private disposeVisuals(tab: MountedTab): void {
		tab.frame.dispose();
		tab.lists.left.dispose();
		tab.lists.right.dispose();
	}

	private unmount(tab: MountedTab, view: MarkdownView | null): void {
		this.disposeVisuals(tab);
		if (view) this.preserve(view, () => tab.overlay.unmount());
		else tab.overlay.unmount();
	}

	private rows(tab: MountedTab): TransitionRows {
		return (side, summaries, key) => tab.lists[side].transitionRows(summaries, key);
	}

	private startCenterMotion(tab: MountedTab, file: TFile, path: string, gen: number, external: boolean, captureOld: boolean): void {
		const enter = this.enter;
		this.enter = null;
		const overlay = tab.overlay.elements;
		const { animationMs } = this.settings;
		if (!overlay || !canAnimate(overlay.root, animationMs, this.editor()?.composing ?? false)) return;
		const duration = Math.round(animationMs * 0.55);
		if (tab.file === null && enter && performance.now() <= enter.until) {
			const run = new EnterMotion(overlay, this.readiness, arrived => this.completeMotion(run, arrived));
			this.motion = run;
			void run.start(path, gen, duration);
		} else if (external && tab.file && file !== tab.file
			&& this.app.vault.getAbstractFileByPath(tab.file.path) === tab.file) {
			const run = new NavigationMotion(overlay, tab.frame.openSides, this.rows(tab), this.readiness, arrived => this.completeMotion(run, arrived));
			this.motion = run;
			void run.start(path, gen, duration, captureOld);
		}
	}

	private completeMotion(run: Motion, arrived: boolean): void {
		if (this.landed?.run === run) this.landed = null;
		if (this.motion !== run) return;
		this.motion = null;
		this.invalidate('geometry');
		if (arrived) this.revealEdges();
	}

	private revealEdges(): void {
		const overlay = this.tab?.overlay.elements;
		const { animationMs } = this.settings;
		if (!overlay || this.motion || !canAnimate(overlay.root, animationMs, this.editor()?.composing ?? false)) return;
		const run = new EdgeReveal(overlay.edges, this.readiness, () => this.completeMotion(run, false));
		this.motion = run;
		void run.start(Math.round(animationMs * 0.3));
	}

	private modelChanged(tab: MountedTab, change: ModelChange): void {
		if (this.tab !== tab || change.snapshot.centerPath !== tab.path) return;
		this.readiness.modelLoaded(change.snapshot.centerPath, this.gen);
		const { left, right } = change.snapshot;
		const leftCount = left.cards.length + left.hiddenTitleCount + left.overflow;
		const rightCount = right.cards.length + right.overflow;
		tab.overlay.setPaneStatus('left', leftCount ? 'ready' : 'empty', this.t('emptyBacklinks'));
		tab.overlay.setPaneStatus('right', rightCount ? 'ready' : 'empty', this.t('emptyOutlinks'));
		if (change.leftChanged) tab.lists.left.update(left);
		if (change.rightChanged) tab.lists.right.update(right);
		if (change.leftChanged || change.rightChanged) {
			this.updateCounts(tab, leftCount, rightCount);
			this.invalidate('layout');
			if (this.highlightKey) this.queueHighlight();
		}
		tab.content.update(change.snapshot, change.previewPaths);
		// The model recovered by itself (a later index update): the next refresh has nothing to try again.
		tab.modelFailed = false;
	}

	private updateCounts(tab: MountedTab, left: number, right: number): void {
		tab.overlay.setCount('left', this.t('cardCount', { count: left }));
		tab.overlay.setCount('right', this.t('cardCount', { count: right }));
	}

	private open(card: CardModel, entryIndex: number | null, evt: MouseEvent | KeyboardEvent): void {
		const tab = this.tab;
		if (!tab || !tab.model.snapshot()?.[card.side].cards.some(item => item.key === card.key)) return;
		const decision = decideOpen({
			...card.target,
			subpath: card.side === 'right' ? card.openSubpath : null,
			mod: Keymap.isModEvent(evt),
			leafPinned: this.leaf.getViewState().pinned === true,
		});
		if (decision.kind === 'none') return;
		if (decision.kind !== 'same-leaf') {
			// Opening elsewhere leaves this tab, its content loads and any pending same-leaf open alone.
			const file = this.app.vault.getFileByPath(decision.path);
			if (file) this.openElsewhere(file, decision);
			return;
		}
		const { path: origin } = tab;
		const view = this.view;
		const overlay = tab.overlay.elements;
		if (this.motion instanceof TransitionRun || origin === null || !view || !overlay) return;
		this.motion?.cancel();
		const navigation = ++this.navigation;
		const current = () => this.enabled && navigation === this.navigation && this.leaf.view === view;
		let destination: TFile | null = null;
		// The tab whose cards the placement wait saw placed; the settle wait starts from it.
		let placed: MountedTab | null = null;
		const atDestination = () => current() && destination !== null && view.file === destination;
		const entry = card.side === 'left'
			? destinationEntry(card.entries.filter(item => 'sourcePath' in item), entryIndex) : null;
		const run: TransitionRun = new TransitionRun({
			app: this.app, leaf: this.leaf, overlay, container: view.containerEl, card,
			origin, mode: tab.mode, animationMs: this.settings.animationMs,
			composing: this.editor()?.composing ?? false,
			isActive: () => this.app.workspace.getActiveViewOfType(MarkdownView) === view,
			sides: tab.frame.openSides,
			rows: this.rows(tab),
			open: async alive => {
				destination = await this.queueOpen(run, decision.path, decision.subpath, () =>
					alive() && current() && view.file?.path === origin);
				return destination !== null;
			},
			atDestination,
			whenPlaced: async () => {
				const tab = await this.placedForRun(run);
				if (tab === false) return false;
				placed = tab;
				return true;
			},
			whenSettled: () => this.settledForRun(run, placed),
			scroll: () => {
				if (entry && atDestination()) this.flash.reveal(view, this.editor(), entry);
			},
			arrived: () => this.flash.show(),
			focus: () => {
				if (view.getMode() === 'source' && this.app.workspace.getActiveViewOfType(MarkdownView) === view) {
					view.editor.focus();
				}
			},
			onCancel: () => {
				this.readiness.cancelWaits(run);
				this.flash.clear();
			},
			onEnd: () => this.completeMotion(run, false),
			onReveal: () => { if (atDestination()) this.revealEdges(); },
		});
		this.motion = run;
		void run.start();
	}

	private openElsewhere(file: TFile, decision: Extract<OpenDecision, { kind: 'mod' | 'new-tab' }>): void {
		const paneType = decision.kind === 'mod' ? decision.paneType : 'tab';
		this.app.workspace.getLeaf(paneType).openFile(file).catch(error => console.error(error));
	}

	private refreshSimilar(tab: MountedTab, view: MarkdownView): void {
		if (!this.settings.showSimilarNotes || !verbexAvailable(this.app)) {
			this.removeSimilar(tab);
			return;
		}
		if (tab.similar) return;
		const panes = tab.overlay.elements!;
		const similar = new SimilarNotes(panes.root, this.t, {
			toggle: () => {
				if (!verbexAvailable(this.app)) {
					this.removeSimilar(tab);
					return false;
				}
				if (!tab.file || !this.viewing(tab, view, tab.file) || this.motion instanceof TransitionRun) return false;
				this.motion?.cancel();
				return true;
			},
			find: (signal, win) => tab.file && findSimilarNotes(this.app, tab.file.path, signal, win),
			open: (file, event) => this.openSimilar(tab, view, file, event),
			merge: file => this.confirmMerge(tab, view, file),
			resized: () => this.invalidate('layout'),
			focusCenter: () => this.focusCenter(),
		});
		tab.similar = similar;
		tab.overlay.setStrip(similar.el);
		this.invalidate('layout');
	}

	private removeSimilar(tab: MountedTab): void {
		const similar = tab.similar;
		if (!similar) return;
		tab.mergeDialog?.close();
		const focused = similar.focused;
		tab.similar = null;
		similar.detach();
		tab.overlay.setStrip(null);
		this.invalidate('layout');
		if (focused && this.app.workspace.getActiveViewOfType(MarkdownView) === this.view) this.focusCenter();
	}

	private viewing(tab: MountedTab, view: MarkdownView, file: TFile): boolean {
		return this.enabled && this.tab === tab && this.leaf.view === view && view.file === file;
	}

	private openSimilar(tab: MountedTab, view: MarkdownView, file: TFile, event: MouseEvent): void {
		const origin = tab.file;
		if (!origin || !this.viewing(tab, view, origin) || this.motion instanceof TransitionRun
			|| this.app.vault.getFileByPath(file.path) !== file) return;
		const decision = decideOpen({
			resolved: true, path: file.path, extension: file.extension, subpath: null,
			mod: Keymap.isModEvent(event), leafPinned: this.leaf.getViewState().pinned === true,
		});
		if (decision.kind === 'none') return;
		this.motion?.cancel();
		if (decision.kind === 'same-leaf') void this.queueSimilarOpen(tab, view, origin, file);
		else this.openElsewhere(file, decision);
	}

	private queueSimilarOpen(tab: MountedTab, view: MarkdownView, origin: TFile, file: TFile): Promise<boolean> {
		const navigation = ++this.navigation;
		const open = this.opening.then(async () => {
			if (navigation !== this.navigation || !this.viewing(tab, view, origin) || this.app.vault.getFileByPath(file.path) !== file) return false;
			try {
				await this.leaf.openFile(file, { active: this.app.workspace.getActiveViewOfType(MarkdownView) === view });
				return this.viewing(tab, view, file);
			} catch (error) {
				console.error(error);
				return false;
			} finally {
				void this.refresh();
			}
		});
		this.opening = open.then(() => undefined);
		return open;
	}

	private confirmMerge(tab: MountedTab, view: MarkdownView, picked: TFile): void {
		const center = tab.file;
		if (!center || !this.viewing(tab, view, center) || tab.mergeDialog || this.motion instanceof TransitionRun) return;
		const dialog = createMergeDialog(this.app, this.t, view, center, picked, this.mergeProgress, {
			viewing: file => this.viewing(tab, view, file),
			open: file => this.queueSimilarOpen(tab, view, center, file),
			reload: () => {
				if (tab.similar?.expanded) tab.similar.reload();
			},
			closed: () => { tab.mergeDialog = null; },
		});
		if (!dialog) return;
		tab.mergeDialog = dialog;
		dialog.open();
	}

	/**
	 * Waits for a run's destination cards in the tab mounted now: panes mounted again during the wait
	 * place their own cards. Resolves with the tab placed, null with the panes down (nothing to place,
	 * the run arrives without cards), or false when the placement failed or the run ended.
	 */
	private async placedForRun(run: TransitionRun): Promise<MountedTab | null | false> {
		let current = this.tab;
		while (current?.path && this.motion === run) {
			const placed = await this.readiness.whenPlaced(current.path, this.gen, run);
			if (current === this.tab) return placed ? current : false;
			current = this.tab;
		}
		return this.motion === run ? current : false;
	}

	/**
	 * Waits for the center to settle in the tab mounted now. A tab other than the one placed (panes
	 * mounted again, also between the placement and this wait) is placed first; false when that
	 * placement failed or the run ended.
	 */
	private async settledForRun(run: TransitionRun, placed: MountedTab | null): Promise<boolean> {
		let current = placed;
		while (this.motion === run) {
			if (current !== this.tab) {
				const next = await this.placedForRun(run);
				if (next === false) return false;
				current = next;
				continue;
			}
			if (!current) return true;
			await this.readiness.whenSettled(this.win, run);
			if (current === this.tab) return true;
		}
		return false;
	}

	private queueOpen(run: TransitionRun, path: string, subpath: string | null, valid: () => boolean): Promise<TFile | null> {
		const open = this.opening.then(async () => {
			if (!valid()) return null;
			const file = this.app.vault.getFileByPath(path);
			if (!file) return null;
			this.ownOpen = { file, run };
			try {
				await this.leaf.openFile(file, {
					active: this.app.workspace.getActiveViewOfType(MarkdownView) === this.leaf.view,
					eState: subpath ? { subpath } : undefined,
				});
				// A run that ended while the file opened (the load cap, turning off) keeps nothing here.
				if (this.motion === run) this.landed = { file, run };
				return file;
			} finally {
				// Classify the committed file in refresh's synchronous phase before releasing the open chain.
				void this.refresh();
				this.ownOpen = null;
			}
		});
		this.opening = open.then(() => undefined, () => undefined);
		return open;
	}

	private reveal(card: CardModel, id: string): void {
		const anchor = card.anchors.find(item => item.id === id && !item.hidden);
		const editor = this.editor();
		if (!anchor || !editor || anchor.from > editor.state.doc.length) return;
		const from = anchor.kind === 'frontmatter' ? 0 : anchor.from;
		if (from < 0) return;
		// The center moves on purpose. The editor applies the move at its next measurement, and a restore
		// dispatched before that would replace it, so until a frame reads the center again a resize or a
		// window move puts this move back after the fit instead.
		// Input on the center before this move does not discard it.
		const effect = EditorView.scrollIntoView(from, { y: 'center' });
		this.settledCenter = { doc: editor.state.doc, snapshot: effect };
		this.settledAt = this.win.performance.now();
		editor.dispatch({ effects: effect });
	}

	private get highlightKey(): string | null {
		return this.pointerKey ?? this.focusKey;
	}

	private setHighlight(source: 'pointerKey' | 'focusKey', card: CardModel, entered: boolean): void {
		const previous = this.highlightKey;
		if (entered) this[source] = card.key;
		else if (this[source] === card.key) this[source] = null;
		this.updateHighlight(previous);
	}

	private clearFoldedHighlights(tab: MountedTab | null, folded: Record<Side, boolean>): void {
		if (!tab || this.highlightKey === null) return;
		const previous = this.highlightKey;
		const snapshot = tab.model.snapshot();
		for (const side of tab.frame.openSides) {
			if (!folded[side]) continue;
			for (const card of snapshot?.[side].cards ?? []) {
				if (card.key === this.pointerKey) this.pointerKey = null;
				if (card.key === this.focusKey) this.focusKey = null;
			}
		}
		this.updateHighlight(previous);
	}

	private updateHighlight(previous: string | null): void {
		if (previous === this.highlightKey) return;
		this.invalidate('scroll');
		this.queueHighlight();
	}

	private previewOnHover(card: CardModel, targetEl: HTMLElement, event: MouseEvent): void {
		const view = this.view;
		const file = card.target.path && this.app.vault.getFileByPath(card.target.path);
		if (!view?.file || !card.target.resolved || !file) return;
		// Page preview decides whether Mod is required for this source (registered with defaultMod: true).
		this.app.workspace.trigger('hover-link', {
			event,
			source: this.hoverSource,
			hoverParent: view,
			targetEl,
			linktext: file.path + (card.openSubpath ?? ''),
			sourcePath: view.file.path,
		});
	}

	private queueHighlight(): void {
		const version = ++this.highlightVersion;
		this.win.queueMicrotask(() => {
			if (version !== this.highlightVersion) return;
			const editor = this.editor();
			if (!editor) return;
			const snapshot = this.tab?.model.snapshot();
			const card = [...(snapshot?.left.cards ?? []), ...(snapshot?.right.cards ?? [])]
				.find(item => item.key === this.highlightKey);
			const ranges = card?.anchors.filter(anchor => !anchor.hidden)
				.map(({ from, to }) => ({ from, to, cardKey: card.key })) ?? [];
			this.highlightedEditor = ranges.length ? editor : null;
			editor.dispatch({ effects: setAnchorHighlights.of(ranges) });
		});
	}

	private clearHighlight(): void {
		const editor = this.highlightedEditor;
		this.pointerKey = null;
		this.focusKey = null;
		this.highlightedEditor = null;
		this.highlightVersion++;
		if (editor) editor.dom.win.queueMicrotask(() => {
			if (editor.dom.isConnected && editor.state.field(anchorHighlightField, false) !== undefined) {
				editor.dispatch({ effects: setAnchorHighlights.of([]) });
			}
		});
	}
}
