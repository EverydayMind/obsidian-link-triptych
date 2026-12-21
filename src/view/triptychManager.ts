import { MarkdownView, WorkspaceFloating, editorInfoField, type Plugin, type WorkspaceLeaf } from 'obsidian';
import type { Side } from '../core/types';
import { editorBridge } from '../editor/editorBridge';
import { EditorRegistry } from '../editor/editorRegistry';
import { toSourceCache } from '../model/obsidianGraphSource';
import type { LinkTriptychSettings } from '../settings/schema';
import type { Translator } from './cardList';
import { FrameScheduler } from './frameScheduler';
import { ReadingSections } from './readingSections';
import { TriptychController } from './triptychController';

/** Registers the shared editor bridge without using a private editor field. */
export function createEditorBridge(registry: EditorRegistry<MarkdownView>): ReturnType<typeof editorBridge<MarkdownView>> {
	return editorBridge({
		registry,
		ownerOf(view) {
			const info = view.state.field(editorInfoField, false);
			return info instanceof MarkdownView && info.contentEl.contains(view.dom) ? info : null;
		},
	});
}

/** Owns enabled tabs and coordinates plugin-wide workspace and vault events. */
export class TriptychManager {
	private readonly scheduler = new FrameScheduler();
	private readonly controllers = new Map<WorkspaceLeaf, TriptychController>();
	private readonly exiting = new Map<WorkspaceLeaf, TriptychController>();
	private readonly inactive = new WeakMap<WorkspaceLeaf, TriptychController>();
	private readonly optedOut = new WeakSet<WorkspaceLeaf>();
	private readonly buttons = new WeakMap<MarkdownView, HTMLElement>();
	private readonly buttonViews = new Map<WorkspaceLeaf, MarkdownView>();
	private readonly readingSections: ReadingSections;
	private disposed = false;

	constructor(
		private readonly plugin: Plugin,
		private settings: LinkTriptychSettings,
		private readonly t: Translator,
		private readonly registry: EditorRegistry<MarkdownView>,
	) {
		const { workspace, metadataCache, vault } = plugin.app;
		this.readingSections = new ReadingSections(path => vault.getFileByPath(path), file =>
			this.controllers.forEach(controller => controller.readingRecorded(file)));
		plugin.registerMarkdownPostProcessor(this.readingSections.record);
		plugin.registerEvent(workspace.on('file-open', () => this.refreshLeaves()));
		plugin.registerEvent(workspace.on('layout-change', () => this.refreshLeaves()));
		plugin.registerEvent(workspace.on('active-leaf-change', () => this.refreshLeaves()));
		plugin.registerEvent(workspace.on('css-change', () => this.controllers.forEach(controller => controller.cssChanged())));
		plugin.registerEvent(metadataCache.on('changed', (file, data, cache) => {
			// The models work by path: an event for a file object no longer at its path would pass as the new file's.
			if (vault.getFileByPath(file.path) !== file) return;
			const normalized = toSourceCache(cache);
			this.controllers.forEach(controller => controller.metadataChanged(file.path, data, normalized));
		}));
		plugin.registerEvent(metadataCache.on('resolved', () => this.controllers.forEach(controller => controller.resolved())));
		plugin.registerEvent(vault.on('delete', file => {
			this.controllers.forEach(controller => controller.vaultChanged('delete', file));
		}));
		plugin.registerEvent(vault.on('rename', (file, oldPath) => {
			this.controllers.forEach(controller => controller.vaultChanged('rename', file, oldPath));
		}));
		workspace.onLayoutReady(() => {
			if (this.disposed) return;
			// The vault fires 'create' for every existing file while it loads, so listen only afterwards.
			plugin.registerEvent(vault.on('create', file => {
				this.controllers.forEach(controller => controller.vaultChanged('create', file));
			}));
			this.refreshLeaves();
		});
	}

	/** Checks whether a leaf can currently be toggled from a command; an enabled leaf waiting on another view can be turned off. */
	canToggle(leaf: WorkspaceLeaf | null): leaf is WorkspaceLeaf {
		return leaf !== null && (this.controllers.has(leaf) || (this.isTarget(leaf) && leaf.view instanceof MarkdownView));
	}

	/** Checks whether a leaf shows the triptych. */
	isMounted(leaf: WorkspaceLeaf): boolean {
		return this.controllers.get(leaf)?.mounted === true;
	}

	/** Checks whether a leaf has a mounted frame and a synchronizable center editor. */
	canResync(leaf: WorkspaceLeaf): boolean {
		return this.controllers.get(leaf)?.canResync() === true;
	}

	/** Checks or queues the command for the active Markdown leaf. */
	focusPane(side: Side, checking: boolean): boolean {
		const leaf = this.plugin.app.workspace.getActiveViewOfType(MarkdownView)?.leaf;
		return leaf ? this.controllers.get(leaf)?.focusPane(side, checking) === true : false;
	}

	/** Toggles a target Markdown tab and remembers manual opt-outs. */
	toggle(leaf: WorkspaceLeaf): void {
		if (this.disposed || !this.canToggle(leaf)) return;
		if (this.controllers.has(leaf)) {
			this.optedOut.add(leaf);
			this.remove(leaf, true);
		} else {
			this.optedOut.delete(leaf);
			this.enable(leaf, true);
		}
		this.updateButton(leaf);
	}

	/** Reports whether a leaf is enabled, including tabs waiting for a view. */
	isEnabled(leaf: WorkspaceLeaf): boolean {
		return this.controllers.has(leaf);
	}

	/** Reattaches both side panes of the enabled leaf. */
	resync(leaf: WorkspaceLeaf): void {
		this.controllers.get(leaf)?.resync();
	}

	/** Propagates settings to existing leaves and revisits auto-enable and buttons. */
	updateSettings(settings: LinkTriptychSettings): void {
		this.settings = settings;
		for (const controller of this.controllers.values()) controller.updateSettings(settings);
		this.refreshLeaves(false);
	}

	/** Returns counts and frame timings for the isolated GUI checks. */
	debugStats() {
		const controllers = [...this.controllers.values()];
		const { frames, last } = this.scheduler.stats();
		const stats = controllers.map(controller => controller.frameStats());
		return {
			controllers: controllers.length,
			mounted: controllers.filter(controller => controller.mounted).length,
			registeredEditors: this.registry.owners().length,
			frames,
			lastFrame: last,
			observers: controllers.reduce((count, controller) => count + controller.observerCount(), 0),
			edges: stats.reduce((count, tab) => count + tab.edges, 0),
			sync: stats.map(tab => tab.sync),
		};
	}

	/** Removes all overlays, buttons and scheduled work. */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const controller of this.exiting.values()) controller.finishExit();
		for (const leaf of this.controllers.keys()) this.remove(leaf);
		for (const leaf of this.buttonViews.keys()) this.removeButton(leaf);
		this.scheduler.dispose();
		this.registry.clear();
	}

	private isTarget(leaf: WorkspaceLeaf): boolean {
		const root = leaf.getRoot();
		return !leaf.isDeferred && (root === this.plugin.app.workspace.rootSplit || root instanceof WorkspaceFloating);
	}

	private enable(leaf: WorkspaceLeaf, animate = false): void {
		const existing = this.inactive.get(leaf);
		const controller = existing ?? new TriptychController(
			this.plugin.app, leaf, this.settings, this.t, this.scheduler, this.registry, this.plugin.manifest.id, this.readingSections,
		);
		if (existing) {
			this.inactive.delete(leaf);
			existing.updateSettings(this.settings);
		}
		this.controllers.set(leaf, controller);
		controller.enable(animate);
	}

	private remove(leaf: WorkspaceLeaf, animate = false): void {
		const controller = this.controllers.get(leaf);
		if (!controller) return;
		this.inactive.set(leaf, controller);
		this.controllers.delete(leaf);
		if (animate) this.exiting.set(leaf, controller);
		controller.disable({ animate, onExitEnd: () => this.exiting.delete(leaf) });
	}

	private refreshLeaves(refreshControllers = true): void {
		if (this.disposed) return;
		const leaves = new Set<WorkspaceLeaf>();
		this.plugin.app.workspace.iterateAllLeaves(leaf => {
			if (this.isTarget(leaf)) leaves.add(leaf);
		});
		for (const [leaf, controller] of this.exiting) {
			if (!leaves.has(leaf) || !controller.hasExitHost) controller.finishExit(false);
		}
		for (const leaf of this.controllers.keys()) {
			if (!leaves.has(leaf)) this.remove(leaf);
		}
		for (const leaf of this.buttonViews.keys()) {
			if (!leaves.has(leaf)) this.removeButton(leaf);
		}
		for (const leaf of leaves) {
			const controller = this.controllers.get(leaf);
			if (controller) {
				if (refreshControllers) void controller.refresh();
			} else if (this.settings.autoEnable === 'markdown' && !this.optedOut.has(leaf) && leaf.view instanceof MarkdownView) {
				this.enable(leaf);
			}
			this.updateButton(leaf);
		}
	}

	private updateButton(leaf: WorkspaceLeaf): void {
		const view = this.settings.showHeaderButton && leaf.view instanceof MarkdownView ? leaf.view : null;
		if (view !== this.buttonViews.get(leaf)) this.removeButton(leaf);
		if (!view) return;
		let button = this.buttons.get(view);
		if (!button) {
			button = view.addAction('columns-3', this.t('headerButtonTooltip'), () => this.toggle(leaf));
			this.buttons.set(view, button);
			this.buttonViews.set(leaf, view);
		}
		button.toggleClass('is-active', this.isEnabled(leaf));
		button.setAttribute('aria-pressed', String(this.isEnabled(leaf)));
	}

	private removeButton(leaf: WorkspaceLeaf): void {
		const view = this.buttonViews.get(leaf);
		if (!view) return;
		this.buttons.get(view)?.remove();
		this.buttons.delete(view);
		this.buttonViews.delete(leaf);
	}
}
