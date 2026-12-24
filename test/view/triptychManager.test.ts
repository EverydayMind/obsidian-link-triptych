// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { EditorSelection, EditorState, type StateEffect } from '@codemirror/state';
import { BlockType, EditorView } from '@codemirror/view';
import { MarkdownRenderer, MarkdownView, Plugin, TFile, type App, type CachedMetadata, type MarkdownPostProcessor,
	type MarkdownPostProcessorContext, type Scope, type WorkspaceLeaf } from 'obsidian';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';
import { anchorFlashField, anchorHighlightExtension, highlightedRanges, setAnchorFlash } from '../../src/editor/anchorHighlight';
import { EditorRegistry, notifyEditorDocChanged } from '../../src/editor/editorRegistry';
import { createTranslator } from '../../src/i18n';
import { TriptychModel } from '../../src/model/triptychModel';
import { DEFAULT_SETTINGS, type LinkTriptychSettings } from '../../src/settings/schema';
import { CardList } from '../../src/view/cardList';
import { HostOverlay } from '../../src/view/hostOverlay';
import { PaneLayout } from '../../src/view/paneLayout';
import { PaneSync } from '../../src/view/paneSync';
import { TriptychFrame } from '../../src/view/triptychFrame';
import { TriptychController } from '../../src/view/triptychController';
import { DestinationFlash, TransitionRun } from '../../src/view/focusTransition';
import { TransitionReadiness } from '../../src/view/transitionReadiness';
import { EnterMotion } from '../../src/view/modeMotion';
import { NavigationMotion } from '../../src/view/navigationMotion';
import { TriptychManager } from '../../src/view/triptychManager';
import { Menu } from '../mocks/obsidian';
import { installObsidianDom, notifyWindowMigrated } from '../mocks/obsidianDom';

const notice = vi.hoisted(() => vi.fn());

vi.mock('obsidian', async importOriginal => ({
	...await importOriginal<typeof import('obsidian')>(),
	MarkdownView: class {},
	WorkspaceFloating: class {},
	Keymap: { isModEvent: (evt: MouseEvent) => evt.ctrlKey ? 'tab' : false },
	Notice: class {
		constructor(message: string) { notice(message); }
	},
}));

beforeAll(() => installObsidianDom(window));
afterEach(() => {
	document.body.empty();
	Menu.last = undefined;
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function events() {
	const callbacks = new Map<string, Set<(...args: never[]) => void>>();
	return {
		on(name: string, callback: (...args: never[]) => void) {
			const group = callbacks.get(name) ?? new Set();
			callbacks.set(name, group);
			group.add(callback);
			return { off: () => group.delete(callback) };
		},
		offref(ref: { off(): void }) { ref.off(); },
		emit(name: string, ...args: unknown[]) {
			for (const callback of [...(callbacks.get(name) ?? [])]) callback(...args as never[]);
		},
		has(name: string) {
			return this.count(name) > 0;
		},
		count: (name: string) => callbacks.get(name)?.size ?? 0,
	};
}

function file(path: string): TFile {
	return Object.assign(Reflect.construct(TFile, [path]) as TFile, { stat: { mtime: 1 } });
}

function scheduledFrames() {
	let pending: FrameRequestCallback | undefined;
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending = callback; return 1; });
	vi.stubGlobal('cancelAnimationFrame', () => { pending = undefined; });
	return {
		run() {
			const callback = pending;
			pending = undefined;
			expect(callback).toBeDefined();
			callback?.(performance.now());
		},
		get pending() { return pending !== undefined; },
	};
}

function fixture(settings: Partial<LinkTriptychSettings> = {}, initialWidth = 1100, source = false, layoutReady = true) {
	const readyCallbacks: Array<() => void> = [];
	let width = initialWidth;
	let mismatch = false;
	let paddingChangesWidth = false;
	let resize: ResizeObserverCallback | undefined;
	const disconnect = vi.fn();
	const resizeObservers: Array<{ observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; notify: () => void }> = [];
	vi.stubGlobal('ResizeObserver', class {
		constructor(private readonly callback: ResizeObserverCallback) {
			resizeObservers.push(this);
		}
		observe = vi.fn((target: Element, options?: ResizeObserverOptions) => {
			if (options?.box === 'border-box' && target === contentEl) resize = this.callback;
		});
		unobserve() {}
		disconnect = vi.fn(() => { disconnect(); });
		notify = () => this.callback([], this);
	});
	vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
	vi.stubGlobal('cancelAnimationFrame', vi.fn());
	const center = file('Center.md');
	const target = file('Target.md');
	const leaf = {} as WorkspaceLeaf;
	const view = new MarkdownView(leaf);
	const containerEl = document.body.createDiv();
	const contentEl = containerEl.createDiv();
	const scroller = contentEl.createDiv('cm-scroller');
	const header = containerEl.createDiv();
	const restore = vi.fn();
	Object.defineProperty(contentEl, 'clientWidth', {
		get: () => width + (paddingChangesWidth && contentEl.classList.contains('lt-host-content') ? 600 : 0),
	});
	vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(() => {
		const paneWidths = ['--lt-left-w', '--lt-right-w']
			.reduce((sum, key) => sum + (parseFloat(contentEl.style.getPropertyValue(key)) || 0), 0);
		const padding = ['--lt-orig-pl', '--lt-orig-pr']
			.reduce((sum, key) => sum + (parseFloat(contentEl.style.getPropertyValue(key)) || 0), 0);
		return new DOMRect(0, 0, width - padding - (mismatch ? 0 : paneWidths), 500);
	});
	Object.assign(view, {
		leaf,
		file: center,
		containerEl, contentEl,
		getMode: () => source ? 'source' : 'preview',
		previewMode: { getScroll: () => 15, applyScroll: restore },
		addAction: vi.fn((_icon, _title, callback) => {
			const button = header.createEl('button');
			button.addEventListener('click', callback);
			return button;
		}),
	});
	const rootSplit = {};
	const workspaceEvents = events();
	const vaultEvents = events();
	const metadataEvents = events();
	const files = [center, target];
	const lookup = (path: string) => files.find(file => file.path === path) ?? null;
	const read = vi.fn(async (file: TFile): Promise<string> => file === center ? '[[Target#Section]]' : '# Section\nPreview');
	const leaves = [leaf];
	const open = vi.fn(async (file: TFile) => {
		view.file = file;
		workspaceEvents.emit('file-open', file);
	});
	const newTab = vi.fn(async () => {});
	Object.assign(leaf, {
		view,
		getRoot: () => rootSplit,
		getViewState: () => ({ pinned: false }),
		isDeferred: false,
		openFile: open,
	});
	const getLeaf = vi.fn(() => ({ openFile: newTab }));
	const scopes = new Set<Scope>();
	const workspace = {
		...workspaceEvents, rootSplit, getLeaf,
		activeLeaf: leaf as WorkspaceLeaf | null,
		getActiveViewOfType: () => workspace.activeLeaf?.view ?? null,
		setActiveLeaf: vi.fn(),
		onLayoutReady: (callback: () => void) => layoutReady ? callback() : readyCallbacks.push(callback),
		iterateAllLeaves: (callback: (leaf: WorkspaceLeaf) => void) => leaves.forEach(callback),
	};
	const caches: Record<string, CachedMetadata> = {};
	const resolvedLinks: Record<string, Record<string, number>> = {};
	const app = {
		workspace,
		keymap: { pushScope: (scope: Scope) => scopes.add(scope), popScope: (scope: Scope) => scopes.delete(scope) },
		vault: { ...vaultEvents, getAbstractFileByPath: lookup, getFileByPath: lookup, cachedRead: read },
		metadataCache: {
			...metadataEvents, resolvedLinks,
			getFileCache: (file: TFile) => caches[file.path] ?? null,
			getFirstLinkpathDest: (path: string) => lookup(path + '.md'),
		},
	} as unknown as App;
	const plugin = Reflect.construct(Plugin, [app, { id: 'link-triptych' }]) as Plugin & { postProcessors: Set<MarkdownPostProcessor> };
	const registry = new EditorRegistry<MarkdownView>();
	const doc = '[[Target#Section]]';
	if (source) {
		const editor = {
			dom: scroller,
			scrollDOM: scroller,
			documentTop: 0,
			contentDOM: scroller,
			lineBlockAtHeight: () => ({ from: 0, top: 0, bottom: 20 }),
			viewportLineBlocks: [],
			coordsAtPos: () => null,
			state: { doc: { length: doc.length } },
			requestMeasure: vi.fn(),
		} as unknown as NonNullable<ReturnType<typeof registry.get>>;
		registry.register(view, editor);
		Object.assign(view, { editor: { getValue: () => doc } });
	}
	const manager = new TriptychManager(plugin, { ...DEFAULT_SETTINGS, ...settings }, createTranslator('en'), registry);
	return {
		center, target, files, view, leaf, manager, header, contentEl, leaves, scroller, registry, plugin,
		workspace, workspaceEvents, vaultEvents, metadataEvents, read, restore, open, newTab, getLeaf, disconnect, scopes, caches, resolvedLinks,
		resizeObservers,
		ready() {
			layoutReady = true;
			readyCallbacks.splice(0).forEach(callback => callback());
		},
		changeWidthWithPadding() {
			paddingChangesWidth = true;
		},
		setWidth(nextWidth: number) {
			width = nextWidth;
		},
		resize(nextWidth: number, invalid = false) {
			width = nextWidth;
			mismatch = invalid;
			resize?.([], {} as ResizeObserver);
		},
	};
}

function similarFixture(animationMs = 0) {
	const f = fixture({ animationMs });
	const other = file('Other.md');
	const document = file('Document.pdf');
	f.files.push(other, document);
	const base = vi.fn(async ({ activePath }: { activePath: string; signal: AbortSignal }) => ({
		notes: [f.target, other, document].filter(file => file.path !== activePath)
			.map(file => ({ category: 'similar', title: file.basename, path: file.path, snippet: 'Excerpt' })),
	}));
	const plugins: Record<string, unknown> = {};
	Object.assign(f.plugin.app, { plugins: { plugins } });
	const strip = () => f.contentEl.querySelector<HTMLElement>('.lt-similar');
	const toggle = () => strip()!.querySelector<HTMLButtonElement>('.lt-similar-toggle')!;
	const row = (selector: string) => strip()?.querySelector<HTMLButtonElement>(selector) ?? null;
	return {
		...f, other, document, base, plugins, strip, toggle, row,
		enableVerbex() { plugins.verbex = { getRelatedNotesBase: base }; },
		async expand() {
			toggle().click();
			await vi.waitFor(() => expect(row('.lt-similar-open')).not.toBeNull());
		},
	};
}

function migrateWindow(f: ReturnType<typeof fixture>) {
	const win = document.body.createEl('iframe').contentWindow!;
	installObsidianDom(win);
	Object.assign(win, { ResizeObserver, requestAnimationFrame, cancelAnimationFrame });
	win.document.body.append(f.view.containerEl);
	notifyWindowMigrated(f.contentEl);
}

describe('TriptychManager similar notes', () => {
	it('leaves the pane DOM alone without Verbex and adds or removes the collapsed strip on refresh', () => {
		const f = similarFixture();
		f.manager.toggle(f.leaf);
		expect(f.strip()).toBeNull();
		f.enableVerbex();
		f.workspaceEvents.emit('layout-change');
		expect(f.strip()?.nextElementSibling?.matches('.lt-pane-right .lt-pane-scroller')).toBe(true);
		expect(f.toggle().getAttribute('aria-expanded')).toBe('false');
		expect(f.base).not.toHaveBeenCalled();
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, animationMs: 0, showSimilarNotes: false });
		expect(f.strip()).toBeNull();
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, animationMs: 0 });
		expect(f.toggle().getAttribute('aria-expanded')).toBe('false');
		delete f.plugins.verbex;
		f.workspaceEvents.emit('layout-change');
		expect(f.strip()).toBeNull();
		expect(f.base).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('keeps the list through a rename and a mode change, then collapses on a different note', async () => {
		const f = similarFixture();
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		await f.expand();
		const oldPath = f.center.path;
		f.center.path = 'Renamed.md';
		f.vaultEvents.emit('rename', f.center, oldPath);
		expect(f.toggle().getAttribute('aria-expanded')).toBe('true');
		const doc = '[[Target]]';
		Object.assign(f.view, { getMode: () => 'source', editor: { getValue: () => doc } });
		const cm = {
			dom: f.scroller, scrollDOM: f.scroller, state: { doc: { length: doc.length } },
			requestMeasure: vi.fn(), lineBlockAtHeight: () => ({ from: 0 }),
		} as unknown as EditorView;
		f.registry.register(f.view, cm);
		f.workspaceEvents.emit('layout-change');
		expect(f.toggle().getAttribute('aria-expanded')).toBe('true');
		expect(f.base).toHaveBeenCalledTimes(1);
		Object.assign(f.view, { getMode: () => 'preview' });
		f.row('.lt-similar-open')!.focus();
		externalOpen(f, f.target);
		expect(f.toggle().getAttribute('aria-expanded')).toBe('false');
		expect(f.row('.lt-similar-open')).toBeNull();
		expect(f.workspace.setActiveLeaf).toHaveBeenLastCalledWith(f.leaf, { focus: true });
		f.manager.dispose();
	});

	it('finishes external arrival when the strip is opened', async () => {
		const f = similarFixture(0);
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		await f.expand();
		const root = f.contentEl.querySelector('.lt-root')!;
		const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
		const clock = motionClock();
		onTestFinished(() => {
			vi.useRealTimers();
			if (originalAnimate) Object.defineProperty(Element.prototype, 'animate', originalAnimate);
			else Reflect.deleteProperty(Element.prototype, 'animate');
		});
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, animationMs: 420 });
		externalOpen(f, f.target);
		expect(root.matches('.is-arriving')).toBe(true);
		expect(f.toggle().getAttribute('aria-expanded')).toBe('false');
		f.toggle().click();
		expect(f.toggle().getAttribute('aria-expanded')).toBe('true');
		expect(root.matches('.is-arriving')).toBe(false);
		expect(clock.active.size).toBe(0);
		expect(f.base).toHaveBeenLastCalledWith({ activePath: f.target.path, signal: expect.any(AbortSignal) });
		f.manager.dispose();
	});

	it('returns focus to the center when the strip moves to another pane or is removed', () => {
		const f = similarFixture();
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		f.toggle().focus();
		f.manager.show(f.leaf, 'left');
		expect(f.strip()?.parentElement?.matches('.lt-pane-left')).toBe(true);
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledTimes(1);
		f.manager.show(f.leaf, 'both');
		f.toggle().focus();
		f.resize(710);
		expect(f.strip()?.parentElement?.matches('.lt-pane-left')).toBe(true);
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledTimes(2);
		f.toggle().focus();
		delete f.plugins.verbex;
		f.toggle().click();
		expect(f.strip()).toBeNull();
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledTimes(3);
		expect(f.base).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('does not take the focus from another active view when the strip is removed', () => {
		const f = similarFixture();
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		f.toggle().focus();
		f.workspace.activeLeaf = null;
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, animationMs: 0, showSimilarNotes: false });
		expect(f.strip()).toBeNull();
		expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it.each(['same tab', 'pinned', 'Mod', 'non-Markdown'] as const)('opens a similar note according to %s navigation', async kind => {
		const f = similarFixture();
		f.enableVerbex();
		if (kind === 'pinned') vi.spyOn(f.leaf, 'getViewState').mockReturnValue({ pinned: true } as ReturnType<WorkspaceLeaf['getViewState']>);
		f.manager.toggle(f.leaf);
		await f.expand();
		const button = f.row(kind === 'non-Markdown' ? '.lt-similar-open[title="Document.pdf"]' : '.lt-similar-open')!;
		button.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: kind === 'Mod' }));
		if (kind === 'same tab') {
			await vi.waitFor(() => expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, { active: true }));
			expect(f.view.file).toBe(f.target);
			expect(f.toggle().getAttribute('aria-expanded')).toBe('false');
			expect(f.getLeaf).not.toHaveBeenCalled();
		} else {
			expect(f.getLeaf).toHaveBeenCalledExactlyOnceWith('tab');
			expect(f.newTab).toHaveBeenCalledExactlyOnceWith(kind === 'non-Markdown' ? f.document : f.target);
			expect(f.open).not.toHaveBeenCalled();
			expect(f.toggle().getAttribute('aria-expanded')).toBe('true');
		}
		f.manager.dispose();
	});

	it.each(['external navigation', 'leaving and returning', 'turning off'] as const)('drops a queued same-tab open after %s', async kind => {
		const f = similarFixture();
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		await f.expand();
		let complete!: () => void;
		const pending = new Promise<void>(resolve => { complete = resolve; });
		f.open.mockReturnValueOnce(pending);
		f.row('.lt-similar-open')!.click();
		await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
		f.row('.lt-similar-open[title="Other.md"]')!.click();
		if (kind === 'turning off') f.manager.toggle(f.leaf);
		else externalOpen(f, f.other);
		if (kind === 'leaving and returning') externalOpen(f, f.center);
		complete();
		await new Promise(resolve => window.setTimeout(resolve, 0));
		expect(f.open).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it('keeps the request when the tab returns to its note before the other text arrives', async () => {
		const f = similarFixture();
		const doc = '[[Target]]';
		Object.assign(f.view, { getMode: () => 'source', editor: { getValue: () => doc } });
		const cm = {
			dom: f.scroller, scrollDOM: f.scroller, state: { doc: { length: doc.length } },
			requestMeasure: vi.fn(), lineBlockAtHeight: () => ({ from: 0 }),
		} as unknown as EditorView;
		f.registry.register(f.view, cm);
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		f.toggle().click();
		for (const file of [f.other, f.center]) {
			f.view.file = file;
			f.workspaceEvents.emit('file-open', file);
		}
		expect(f.toggle().getAttribute('aria-expanded')).toBe('true');
		await vi.waitFor(() => expect(f.row('.lt-similar-open')).not.toBeNull());
		expect(f.base).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it.each(['window migration', 'turning off', 'closing the tab', 'disposal'] as const)('aborts the active request on %s', kind => {
		const f = similarFixture();
		f.enableVerbex();
		f.base.mockReturnValue(new Promise(() => {}));
		f.manager.toggle(f.leaf);
		f.toggle().click();
		const [{ signal }] = f.base.mock.calls[0]!;
		if (kind === 'window migration') {
			migrateWindow(f);
			expect(f.toggle().getAttribute('aria-expanded')).toBe('false');
		} else if (kind === 'turning off') f.manager.toggle(f.leaf);
		else if (kind === 'closing the tab') {
			f.leaves.length = 0;
			f.workspaceEvents.emit('layout-change');
		} else f.manager.dispose();
		expect(signal.aborted).toBe(true);
		if (kind !== 'window migration') expect(f.strip()).toBeNull();
		f.manager.dispose();
	});

	it.each(['new center', 'window migration', 'turning off', 'closing the tab', 'disposal'] as const)('closes an unconfirmed merge on %s', async kind => {
		const f = similarFixture();
		const mergeFile = vi.fn();
		Object.assign(f.plugin.app, { internalPlugins: { getEnabledPluginById: () => ({ mergeFile }) } });
		f.enableVerbex();
		f.manager.toggle(f.leaf);
		await f.expand();
		f.row('.lt-similar-merge')!.click();
		expect(document.querySelector('.lt-merge-modal')).not.toBeNull();
		if (kind === 'new center') externalOpen(f, f.other);
		else if (kind === 'window migration') migrateWindow(f);
		else if (kind === 'turning off') f.manager.toggle(f.leaf);
		else if (kind === 'closing the tab') {
			f.leaves.length = 0;
			f.workspaceEvents.emit('layout-change');
		} else f.manager.dispose();
		expect(document.querySelector('.lt-merge-modal')).toBeNull();
		expect(mergeFile).not.toHaveBeenCalled();
		f.manager.dispose();
	});
});

async function flushNavigationFrames(frames: ReturnType<typeof scheduledFrames>, root: Element, stop = () => false) {
	for (let frame = 0; frame < 12 && root.classList.contains('is-transitioning') && !stop(); frame++) {
		// Let the open chain and model reads schedule frames before delivering a browser callback.
		await new Promise(resolve => window.setTimeout(resolve, 0));
		if (!stop() && frames.pending) frames.run();
	}
	await Promise.resolve();
}

const backlinkText = '[[Center]]\n\nDeep [[Center]]';

async function backlinkFixture({ source = true, property = false, liveText = backlinkText, staleOffset = false, animationMs = 0,
	centerText = '[[Target#Section]]' } = {}) {
	const f = fixture({ animationMs }, 1100, source);
	const frames = scheduledFrames();
	const original = '[[Center]]';
	const reference = (line: number, offset: number) => ({
		link: 'Center', original,
		position: {
			start: { line, col: 0, offset },
			end: { line, col: original.length, offset: offset + original.length },
		},
	});
	f.resolvedLinks[f.target.path] = { [f.center.path]: property ? 1 : 2 };
	f.caches[f.target.path] = property
		? { frontmatterLinks: [{ key: 'related', link: 'Center', original }] }
		: { links: [reference(0, 0), reference(2, staleOffset ? 400 : backlinkText.lastIndexOf(original))] };
	f.read.mockImplementation(async file => file === f.center ? centerText : backlinkText);
	let state = EditorState.create({ doc: centerText, extensions: anchorHighlightExtension() });
	const focus = vi.fn();
	const scrollTo = vi.fn();
	const scrollIntoView = vi.fn();
	const dispatch = vi.fn(({ effects }: { effects: StateEffect<unknown> | StateEffect<unknown>[] }) => {
		state = state.update({ effects }).state;
	});
	const editor = f.registry.get(f.view);
	if (editor) {
		Object.defineProperty(editor, 'state', { get: () => state });
		Object.assign(editor, {
			dispatch, lineBlockAtHeight: () => ({ from: 0, top: 0, bottom: 20 }),
			lineBlockAt: () => ({ top: 0, bottom: 20 }),
			coordsAtPos: () => new DOMRect(480, 0, 1, 20),
			viewport: { from: 0, to: 1000 }, defaultLineHeight: 20,
		});
	}
	Object.assign(f.view, { editor: {
		getValue: () => state.doc.toString(), focus, scrollTo, scrollIntoView,
		lineCount: () => state.doc.lines,
		offsetToPos: (offset: number) => {
			const at = Math.min(offset, state.doc.length);
			const line = state.doc.lineAt(at);
			return { line: line.number - 1, ch: at - line.from };
		},
		getRange: (from: { line: number; ch: number }, to: { line: number; ch: number }) =>
			state.doc.sliceString(state.doc.line(from.line + 1).from + from.ch, state.doc.line(to.line + 1).from + to.ch),
	} });
	// Obsidian replaces the whole state for a new note, which makes the bridge plugin again.
	const load = (doc: string) => {
		state = EditorState.create({ doc, extensions: anchorHighlightExtension() });
		const registered = f.registry.get(f.view);
		if (!registered) return;
		f.registry.unregister(f.view, registered);
		f.registry.register(f.view, registered);
	};
	f.open.mockImplementation(async file => {
		f.view.file = file;
		load(liveText);
		f.workspaceEvents.emit('file-open', file);
	});
	f.manager.toggle(f.leaf);
	const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
	const left = root.querySelector<HTMLElement>('.lt-pane-left .lt-pane-scroller')!;
	await vi.waitFor(() => expect(left.querySelectorAll('.lt-snippet')).toHaveLength(property ? 1 : 2));
	frames.run();
	f.restore.mockClear();
	return {
		...f, frames, root, left, focus, scrollTo, scrollIntoView, dispatch, editor, load, state: () => state,
		edit(from: number, to: number, insert = '') { state = state.update({ changes: { from, to, insert } }).state; },
		clickBacklink() { left.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click(); },
	};
}

async function scrollingFixture() {
	const f = fixture({ syncScroll: true, resyncOnCenterScroll: true, resyncMs: 250 }, 1100, true);
	const frames = scheduledFrames();
	const now = vi.spyOn(window.performance, 'now').mockReturnValue(1000);
	const editor = f.registry.get(f.view)!;
	const note = '[[A]]\n[[Target#Section]]';
	const anchorY = (pos: number) => pos < 6 ? 20 : 2020;
	const coordsAtPos = vi.fn((pos: number) => new DOMRect(480 + pos, anchorY(pos) - f.scroller.scrollTop, 1, 20));
	const dispatch = vi.fn();
	Object.assign(editor, {
		state: { doc: { length: note.length } }, viewport: { from: 0, to: note.length }, defaultLineHeight: 20,
		lineBlockAt: (pos: number) => ({ top: anchorY(pos), bottom: anchorY(pos) + 20 }), coordsAtPos,
		lineBlockAtHeight: () => ({ from: 0, top: 0, bottom: 20 }), dispatch,
	});
	Object.defineProperty(editor, 'documentTop', { get: () => -f.scroller.scrollTop });
	Object.assign(f.view, { editor: { getValue: () => note } });
	Object.defineProperties(f.scroller, { clientHeight: { value: 500 }, scrollHeight: { value: 2500 } });
	f.manager.toggle(f.leaf);
	const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right .lt-pane-scroller')!;
	const track = right.querySelector<HTMLElement>('.lt-track')!;
	Object.defineProperties(right, {
		clientHeight: { value: 100 },
		scrollHeight: { get: () => parseFloat(track.style.height) || 100 },
	});
	vi.spyOn(right, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 0, 280, 100));
	vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 0, 280, 100));
	await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(2));
	for (const element of right.querySelectorAll('.lt-card, .lt-card-head')) {
		vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(818, 0, 260, 24));
	}
	frames.run();
	// The tests count dispatches from here on.
	dispatch.mockClear();

	const centerWheel = () => f.scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
	const centerScroll = (top: number) => {
		f.scroller.scrollTop = top;
		f.registry.scrolled(f.view, editor);
		frames.run();
	};
	const detach = () => {
		now.mockReturnValue(1400);
		right.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
		right.scrollTop = 500;
		right.dispatchEvent(new Event('scroll'));
		frames.run();
		expect(f.manager.debugStats().sync[0]?.right).toBe('detached');
	};
	return { f, frames, right, coordsAtPos, note, dispatch, centerWheel, centerScroll, detach, now };
}

describe('pane choice', () => {
	it('fits the explicit choice from the first mount and changes panes in the same overlay', () => {
		const f = fixture({ animationMs: 0 });
		const setFit = vi.spyOn(HostOverlay.prototype, 'setFit');
		expect(f.manager.shown(f.leaf)).toBeNull();
		f.manager.show(f.leaf, 'left');
		expect(setFit).toHaveBeenCalledExactlyOnceWith({ kind: 'full', left: { mode: 'open', width: 300 }, right: { mode: 'hidden' } });
		const root = f.contentEl.querySelector('.lt-root')!;
		const left = root.querySelector('.lt-pane-left')!;
		const right = root.querySelector('.lt-pane-right')!;
		expect(f.manager.shown(f.leaf)).toBe('left');
		expect(right.matches('.is-hidden')).toBe(true);
		expect(f.contentEl.style.getPropertyValue('--lt-right-w')).toBe('0px');
		f.restore.mockClear();
		f.manager.show(f.leaf, 'left');
		expect(f.restore).not.toHaveBeenCalled();
		f.manager.show(f.leaf, 'right');
		expect(f.contentEl.querySelector('.lt-root')).toBe(root);
		expect(left.matches('.is-hidden')).toBe(true);
		expect(right.matches('.is-hidden, .is-rail')).toBe(false);
		expect(f.restore).toHaveBeenCalledExactlyOnceWith(15);
		f.manager.show(f.leaf, 'both');
		expect(f.contentEl.querySelector('.lt-root')).toBe(root);
		expect(root.querySelector('.is-hidden, .is-rail')).toBeNull();
		f.manager.dispose();
	});

	it('remembers an explicit choice across toggle and opts out of automatic enable when turned off', () => {
		const f = fixture({ animationMs: 0, autoEnable: 'markdown' });
		f.manager.show(f.leaf, 'left');
		f.manager.show(f.leaf, null);
		f.workspaceEvents.emit('layout-change');
		expect(f.manager.shown(f.leaf)).toBeNull();
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.toggle(f.leaf);
		expect(f.manager.shown(f.leaf)).toBe('left');
		expect(f.contentEl.querySelector('.lt-pane-right.is-hidden')).not.toBeNull();
		f.manager.dispose();
	});

	it('updates the default for an open tab that has never picked a view', () => {
		const settings = { ...DEFAULT_SETTINGS, animationMs: 0, showHeaderButton: false };
		const f = fixture(settings);
		const other = {} as WorkspaceLeaf;
		const view = new MarkdownView(other);
		const containerEl = document.body.createDiv();
		const contentEl = containerEl.createDiv();
		Object.defineProperty(contentEl, 'clientWidth', { value: 1100 });
		Object.assign(view, { containerEl, contentEl, file: f.center, getMode: f.view.getMode, previewMode: f.view.previewMode });
		Object.assign(other, { view, getRoot: f.leaf.getRoot, isDeferred: false });
		f.leaves.push(other);
		f.manager.toggle(f.leaf);
		// Explicitly picking the current default still records a tab choice.
		f.manager.show(other, 'both');
		f.manager.updateSettings({ ...settings, defaultPanes: 'right' });
		expect(f.manager.shown(f.leaf)).toBe('right');
		expect(f.contentEl.querySelector('.lt-pane-left.is-hidden')).not.toBeNull();
		expect(f.manager.shown(other)).toBe('both');
		expect(contentEl.querySelectorAll('.lt-pane:not(.is-hidden)')).toHaveLength(2);
		f.manager.dispose();
	});

	it('retries a rejected width when one pane fits there', () => {
		const f = fixture({ animationMs: 0 }, 640);
		f.manager.toggle(f.leaf);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		f.manager.show(f.leaf, 'left');
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		expect(f.contentEl.style.getPropertyValue('--lt-left-w')).toBe('220px');
		expect(f.contentEl.querySelector('.lt-pane-right.is-hidden')).not.toBeNull();
		f.manager.dispose();
	});

	it('returns hidden card focus to the center and rejects the hidden pane focus command', async () => {
		const f = fixture({ animationMs: 0 });
		const frames = scheduledFrames();
		f.manager.show(f.leaf, 'both');
		const right = f.contentEl.querySelector('.lt-pane-right')!;
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		const card = right.querySelector<HTMLElement>('.lt-card')!;
		card.focus();
		expect(document.activeElement).toBe(card);
		f.manager.show(f.leaf, 'left');
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		expect(right.contains(document.activeElement)).toBe(false);
		expect(f.manager.focusPane('right', true)).toBe(false);
		expect(f.manager.focusPane('right', false)).toBe(false);
		expect(f.manager.shown(f.leaf)).toBe('left');
		expect(right.matches('.is-hidden')).toBe(true);
		f.manager.dispose();
	});

	it('anchors the four choices, checks only the current one and applies a selection', () => {
		const f = fixture({ animationMs: 0 });
		const button = f.header.querySelector('button')!;
		vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 30, 40));
		expect(button.getAttribute('aria-haspopup')).toBe('menu');
		expect(button.hasAttribute('aria-pressed')).toBe(false);
		button.click();
		const menu = Menu.last!;
		expect(menu.position).toEqual({ x: 10, y: 60 });
		expect(menu.doc).toBe(button.ownerDocument);
		expect(menu.items.map(({ title, icon, checked }) => [title, icon, checked])).toEqual([
			['Note only', 'file-text', true],
			['Note + backlinks', 'panel-left', false],
			['Note + outlinks', 'panel-right', false],
			['Backlinks + note + outlinks', 'columns-3', false],
		]);
		menu.items[2]!.click();
		expect(f.manager.shown(f.leaf)).toBe('right');
		expect(button.matches('.is-active')).toBe(true);
		f.manager.openMenu(f.leaf, button, 'beside');
		expect(menu.hideCalls).toBe(1);
		expect(Menu.last!.position).toEqual({ x: 40, y: 20 });
		expect(Menu.last!.items.filter(item => item.checked).map(item => item.title)).toEqual(['Note + outlinks']);
		f.manager.dispose();
	});

	it('hides the open menu on disposal and ignores a late selection', () => {
		const f = fixture({ animationMs: 0 });
		f.header.querySelector('button')!.click();
		const menu = Menu.last!;
		f.manager.dispose();
		expect(menu.hideCalls).toBe(1);
		menu.items[1]!.click();
		expect(f.manager.shown(f.leaf)).toBeNull();
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
	});

	it('ignores a menu selection for a tab closed meanwhile', () => {
		const f = fixture({ animationMs: 0 });
		f.manager.show(f.leaf, 'both');
		f.header.querySelector('button')!.click();
		const menu = Menu.last!;
		// A detached leaf has no parent: its root is the leaf itself.
		Object.assign(f.leaf, { getRoot: () => f.leaf });
		f.leaves.length = 0;
		f.workspaceEvents.emit('layout-change');
		menu.items[1]!.click();
		expect(f.manager.shown(f.leaf)).toBeNull();
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.dispose();
	});

	it('restores the first visible card and scroll lock after rail → hidden → rail → open', async () => {
		const { f, frames, right, detach } = await scrollingFixture();
		detach();
		const pane = right.closest('.lt-pane')!;
		pane.querySelector<HTMLButtonElement>('.lt-sync-toggle')!.click();
		frames.run();
		expect(f.manager.debugStats().sync[0]?.right).toBe('locked-off');
		const [first, second] = right.querySelectorAll<HTMLElement>('.lt-card');
		const top = (card: HTMLElement) => parseFloat(card.style.translate.split(' ')[1]!);
		const offset = 70;
		const scrolled = top(second!) - offset;
		expect(scrolled).toBeGreaterThan(top(first!) + 100);
		expect(scrolled).toBeLessThanOrEqual(right.scrollHeight - right.clientHeight);
		right.scrollTop = scrolled;
		f.resize(700);
		expect(pane.matches('.is-rail')).toBe(true);
		f.manager.show(f.leaf, 'left');
		expect(pane.matches('.is-hidden')).toBe(true);
		right.scrollTop = 0;
		frames.run();
		f.manager.show(f.leaf, 'both');
		expect(pane.matches('.is-rail')).toBe(true);
		frames.run();
		pane.querySelector<HTMLButtonElement>('.lt-pane-rail')!.click();
		frames.run();
		expect(pane.matches('.is-rail, .is-hidden')).toBe(false);
		expect(top(second!) - right.scrollTop).toBe(offset);
		expect(f.manager.debugStats().sync[0]?.right).toBe('locked-off');
		f.manager.dispose();
	});

	it('keeps the chosen side open when returning to both at a narrow width', () => {
		const f = fixture({ animationMs: 0 }, 700);
		f.manager.show(f.leaf, 'right');
		f.manager.show(f.leaf, 'both');
		expect(f.contentEl.querySelector('.lt-pane-left.is-rail')).not.toBeNull();
		expect(f.contentEl.querySelector('.lt-pane-right:not(.is-rail, .is-hidden)')).not.toBeNull();
		f.manager.dispose();
	});

	it('drops a pending rail focus when its pane is hidden and reopened before placement', async () => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		const rail = right.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		rail.focus();
		rail.click();
		expect(right.matches('.is-rail')).toBe(false);
		// jsdom keeps focus on the rail where a browser would move it to the body.
		rail.blur();
		f.manager.show(f.leaf, 'left');
		f.manager.show(f.leaf, 'right');
		for (let i = 0; i < 4 && frames.pending; i++) frames.run();
		expect(right.contains(document.activeElement)).toBe(false);
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		f.manager.dispose();
	});
});

describe('WP5b pane focus and empty states', () => {
	it('keeps a new center loading until its own snapshot and keeps an empty scroller focusable', async () => {
		const f = fixture({ animationMs: 0 });
		const frames = scheduledFrames();
		f.read.mockResolvedValueOnce('');
		f.manager.toggle(f.leaf);
		const left = f.contentEl.querySelector<HTMLElement>('.lt-pane-left')!;
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		const empty = right.querySelector<HTMLElement>('.lt-pane-empty')!;
		const scroller = right.querySelector<HTMLElement>('.lt-pane-scroller')!;
		expect(empty?.parentElement).toBe(scroller);
		expect(empty.previousElementSibling).toBe(right.querySelector('.lt-track'));
		expect(scroller.getAttribute('tabindex')).toBe('-1');
		expect(right.matches('.is-loading')).toBe(true);
		expect(right.matches('.is-empty')).toBe(false);
		await vi.waitFor(() => expect(right.matches('.is-empty')).toBe(true));
		expect(left.querySelector('.lt-pane-empty')?.textContent).toBe('No notes link here.');
		expect(empty.textContent).toBe('This note has no links.');
		expect(right.matches('.is-loading')).toBe(false);
		expect(right.querySelector('.lt-pane-count')?.textContent).toBe('0');
		let finish!: (text: string) => void;
		f.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
		externalOpen(f, f.target);
		expect(right.matches('.is-empty')).toBe(false);
		expect(right.matches('.is-loading')).toBe(true);
		frames.run();
		expect(right.matches('.is-empty')).toBe(false);
		finish('[[Center]]');
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		expect(right.matches('.is-empty, .is-loading')).toBe(false);
		f.manager.dispose();
	});

	it('hides the empty message in loading, arrival, transition and rail states', () => {
		const style = document.head.createEl('style', { text: readFileSync('styles.css', 'utf8') });
		try {
			const root = document.body.createDiv('lt-root');
			const pane = root.createDiv('lt-pane');
			const scroller = pane.createDiv('lt-pane-scroller');
			const message = scroller.createDiv('lt-pane-empty');
			const display = () => getComputedStyle(message).display;
			expect(display()).toBe('none');
			pane.addClass('is-empty');
			expect(display()).toBe('block');
			expect(getComputedStyle(scroller).display).toBe('block');
			for (const state of ['is-arriving', 'is-transitioning']) {
				root.addClass(state);
				expect(display()).toBe('none');
				root.removeClass(state);
			}
			pane.addClass('is-rail');
			expect(display()).toBe('none');
		} finally {
			style.remove();
		}
	});

	it.each([true, false])('returns card Escape to the active leaf and blurs leftover overlay focus (editor %s)', async source => {
		const f = await backlinkFixture({ source });
		const card = f.left.querySelector<HTMLElement>('.lt-card')!;
		card.focus();
		card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		expect(document.activeElement).toBe(document.body);
		f.manager.dispose();
	});

	it('restores the focused card highlight after leaving a different hovered card', async () => {
		const f = await backlinkFixture({ centerText: '[[Target#Section]] [[Elsewhere]]' });
		const [a, b] = [...f.root.querySelectorAll<HTMLElement>('.lt-card-right')] as [HTMLElement, HTMLElement];
		const key = (el: HTMLElement) => el.dataset.key;
		const highlighted = () => [...new Set(highlightedRanges(f.state()).map(range => range.cardKey))];
		a.focus();
		await Promise.resolve();
		expect(highlighted()).toEqual([key(a)]);
		b.dispatchEvent(new Event('pointerenter'));
		await Promise.resolve();
		expect(highlighted()).toEqual([key(b)]);
		b.dispatchEvent(new Event('pointerleave'));
		await Promise.resolve();
		expect(highlighted()).toEqual([key(a)]);
		a.blur();
		await Promise.resolve();
		expect(highlighted()).toEqual([]);
		f.manager.dispose();
	});

	it('hands off a removed summary and card to the same ordinal, then the last row and scroller', async () => {
		const f = fixture({ animationMs: 0, titleGroupLimit: 1, backlinkSort: 'name' });
		const frames = scheduledFrames();
		const sources = ['A', 'B', 'C'].map(name => file(name + '.md'));
		for (const source of sources) {
			f.files.push(source);
			f.resolvedLinks[source.path] = { [f.center.path]: 1 };
			f.caches[source.path] = { frontmatterLinks: [{ key: 'ref', original: '[[Center]]', link: 'Center' }] };
		}
		f.manager.toggle(f.leaf);
		const scroller = f.contentEl.querySelector<HTMLElement>('.lt-pane-left .lt-pane-scroller')!;
		const cards = () => [...scroller.querySelectorAll<HTMLElement>('.lt-card')];
		const summary = () => scroller.querySelector<HTMLButtonElement>('button.lt-more');
		await vi.waitFor(() => expect(summary()).not.toBeNull());
		frames.run();
		const more = summary()!;
		more.focus();
		more.click();
		expect(summary()).toBeNull();
		expect(document.activeElement).toBe(document.body);
		frames.run();
		expect(document.activeElement).toBe(cards()[1]);
		expect(cards()[1]?.querySelector('.lt-card-title')?.textContent).toBe('B');
		const remove = (source: TFile) => {
			delete f.resolvedLinks[source.path];
			f.files.splice(f.files.indexOf(source), 1);
			f.vaultEvents.emit('delete', source);
		};
		for (const [source, next, count] of [[sources[1]!, 'C', 2], [sources[2]!, 'A', 1], [sources[0]!, null, 0]] as const) {
			remove(source);
			await vi.waitFor(() => expect(cards()).toHaveLength(count));
			expect(document.activeElement).toBe(document.body);
			frames.run();
			expect(document.activeElement).toBe(next === null ? scroller : cards().at(-1));
			expect(document.activeElement?.querySelector('.lt-card-title')?.textContent ?? null)
				.toBe(next === null ? null : next);
		}
		f.manager.dispose();
	});

	it('checks the active mounted pane and rejects commands while entry, arrival or a card transition locks input', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		try {
			expect(f.manager.focusPane('right', true)).toBe(false);
			f.manager.toggle(f.leaf);
			const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
			expect(root.querySelector('.lt-pane[inert]')).not.toBeNull();
			expect(f.manager.focusPane('right', true)).toBe(false);
			await clock.advance();
			frames.run();
			await clock.advance(420);
			expect(f.manager.focusPane('right', true)).toBe(true);
			f.workspace.activeLeaf = null;
			expect(f.manager.focusPane('right', true)).toBe(false);
			f.workspace.activeLeaf = f.leaf;
			externalOpen(f, f.target);
			expect(root.matches('.is-arriving')).toBe(true);
			expect(f.manager.focusPane('left', true)).toBe(false);
			externalOpen(f, f.center);
			await clock.advance();
			root.querySelector<HTMLElement>('.lt-card-right')!.click();
			expect(root.matches('.is-transitioning')).toBe(true);
			expect(f.manager.focusPane('right', true)).toBe(false);
		} finally {
			f.manager.dispose();
			Reflect.deleteProperty(Element.prototype, 'animate');
			vi.useRealTimers();
		}
	});

	it('opens a rail by command and focuses only after the pane is published', async () => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const pane = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		const scroller = pane.querySelector<HTMLElement>('.lt-pane-scroller')!;
		Object.defineProperty(scroller, 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(pane.querySelector('.lt-card')).not.toBeNull());
		expect(f.manager.focusPane('right', true)).toBe(true);
		expect(pane.matches('.is-rail')).toBe(true);
		expect(f.manager.focusPane('right', false)).toBe(true);
		expect(pane.matches('.is-rail')).toBe(false);
		expect(pane.matches('.is-unfolding')).toBe(true);
		expect(document.activeElement).toBe(document.body);
		frames.run();
		expect(pane.matches('.is-unfolding')).toBe(false);
		expect(document.activeElement).toBe(pane.querySelector('.lt-card'));
		f.manager.dispose();
	});

	it('selects a visible head using the written scrollTop and falls back to the tab stop or empty scroller', async () => {
		const { f, frames, right, centerWheel, detach } = await scrollingFixture();
		const [first, second] = [...right.querySelectorAll<HTMLElement>('.lt-card')];
		first!.focus();
		expect(f.manager.focusPane('right', false)).toBe(true);
		const before = right.scrollTop;
		centerWheel();
		f.scroller.scrollTop = 2000;
		f.registry.scrolled(f.view, f.registry.get(f.view)!);
		frames.run();
		expect(right.scrollTop).toBeGreaterThan(before + 100);
		expect(document.activeElement).toBe(second);
		detach();
		const firstTop = Number.parseFloat(first!.style.translate.split(' ')[1]!);
		// The first card's 24px body still intersects the viewport, but its 12px head center is above it.
		right.scrollTop = firstTop + 13;
		second!.blur();
		expect(f.manager.focusPane('right', false)).toBe(true);
		frames.run();
		expect(document.activeElement).toBe(second);
		expect(f.manager.focusPane('left', false)).toBe(true);
		frames.run();
		expect(document.activeElement).toBe(f.contentEl.querySelector('.lt-pane-left .lt-pane-scroller'));
		f.manager.dispose();
	});

	it.each(['close', 'new center', 'new focus'])('drops a command focus request after %s', async reason => {
		const f = fixture({ animationMs: 0 });
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const pane = f.contentEl.querySelector<HTMLElement>('.lt-pane-left')!;
		const scroller = pane.querySelector<HTMLElement>('.lt-pane-scroller')!;
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).not.toBeNull());
		const focus = vi.spyOn(scroller, 'focus');
		expect(f.manager.focusPane('left', false)).toBe(true);
		if (reason === 'close') {
			f.leaves.pop();
			f.workspaceEvents.emit('layout-change');
		} else if (reason === 'new center') {
			// The new note has a backlink: a request kept past the new center would land on its card.
			const original = '[[Target#Section]]';
			f.resolvedLinks[f.center.path] = { [f.target.path]: 1 };
			f.caches[f.center.path] = { links: [{ link: 'Target#Section', original, position: {
				start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: original.length, offset: original.length } } }] };
			externalOpen(f, f.target);
			await vi.waitFor(() => expect(pane.querySelector('.lt-card')).not.toBeNull());
		} else f.contentEl.createEl('input').focus();
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(focus).not.toHaveBeenCalled();
		if (reason !== 'new focus') expect(document.activeElement).toBe(document.body);
		f.manager.dispose();
	});

	it.each(['command', 'rail'] as const)('keeps a %s focus request until the cards of a loading center are placed', async target => {
		const f = fixture({ animationMs: 0 }, target === 'rail' ? 700 : 1100);
		const frames = scheduledFrames();
		const other = file('Other.md');
		f.files.push(other);
		f.manager.toggle(f.leaf);
		const pane = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		Object.defineProperty(pane.querySelector('.lt-pane-scroller'), 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(pane.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		let release = () => {};
		const read = f.read.getMockImplementation()!;
		f.read.mockImplementation(next => next === other
			? new Promise(resolve => { release = () => resolve('[[Target]]'); }) : read(next));
		externalOpen(f, other);
		expect(pane.matches('.is-loading')).toBe(true);
		expect(pane.querySelector('.lt-card')).toBeNull();
		if (target === 'rail') expect(pane.matches('.is-rail')).toBe(true);
		expect(f.manager.focusPane('right', false)).toBe(true);
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(document.activeElement).toBe(document.body);
		release();
		await vi.waitFor(() => expect(pane.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		expect(document.activeElement).toBe(pane.querySelector('.lt-card'));
		f.manager.dispose();
	});

	it.each(['moved focus', 'expired'] as const)('drops a pane focus request waiting for a loading center after %s', async reason => {
		const f = fixture({ animationMs: 0 });
		const frames = scheduledFrames();
		const other = file('Other.md');
		f.files.push(other);
		f.manager.toggle(f.leaf);
		const pane = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		Object.defineProperty(pane.querySelector('.lt-pane-scroller'), 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(pane.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		let release = () => {};
		const read = f.read.getMockImplementation()!;
		f.read.mockImplementation(next => next === other
			? new Promise(resolve => { release = () => resolve('[[Target]]'); }) : read(next));
		externalOpen(f, other);
		expect(f.manager.focusPane('right', false)).toBe(true);
		frames.run();
		if (reason === 'moved focus') {
			// Another input takes the focus and gives it back to the body before the next frame.
			const input = f.contentEl.createEl('input');
			input.focus();
			input.blur();
		} else {
			const now = performance.now();
			vi.spyOn(performance, 'now').mockReturnValue(now + 3001);
		}
		expect(document.activeElement).toBe(document.body);
		release();
		await vi.waitFor(() => expect(pane.querySelector('.lt-card')).not.toBeNull());
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(document.activeElement).toBe(document.body);
		// The command did not take the focus from a hidden element: a dropped request leaves it where it is.
		expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('tries a failed center again only in the active view, and after the failed note is renamed', async () => {
		const f = fixture({ animationMs: 0 });
		const other = file('Other.md');
		f.files.push(other);
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).not.toBeNull());
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		Object.defineProperty(f.caches, other.path, { configurable: true, get: () => { throw new Error('cache'); } });
		const read = f.read.getMockImplementation()!;
		f.read.mockImplementation(async next => next === other ? '[[Target]]' : read(next));
		const setCenter = vi.spyOn(TriptychModel.prototype, 'setCenter');
		externalOpen(f, other);
		await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
		expect(controllerOf(f).centerPath).toBe(other.path);
		const calls = setCenter.mock.calls.length;
		f.workspace.activeLeaf = null;
		f.workspaceEvents.emit('layout-change');
		expect(setCenter).toHaveBeenCalledTimes(calls);
		f.workspace.activeLeaf = f.leaf;
		f.workspaceEvents.emit('layout-change');
		expect(setCenter).toHaveBeenCalledTimes(calls + 1);
		await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(2));
		// The tab kept the failed path, so the rename of that note is seen and the model is built for the new name.
		const oldPath = other.path;
		other.path = 'Fixed.md';
		f.vaultEvents.emit('rename', other, oldPath);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-pane-right .lt-card')).not.toBeNull());
		expect(error).toHaveBeenCalledTimes(2);
		f.manager.dispose();
	});

	it('opens a rail by command without sending the focus to the center when the fit folds the focused pane', async () => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		const original = '[[Center]]';
		f.resolvedLinks[f.target.path] = { [f.center.path]: 1 };
		f.caches[f.target.path] = { links: [{ link: 'Center', original, position: {
			start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: original.length, offset: original.length } } }] };
		f.manager.toggle(f.leaf);
		const left = f.contentEl.querySelector<HTMLElement>('.lt-pane-left')!;
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		for (const pane of [left, right]) Object.defineProperty(pane.querySelector('.lt-pane-scroller'), 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(left.querySelector('.lt-card')).not.toBeNull());
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		expect(right.matches('.is-rail')).toBe(true);
		left.querySelector<HTMLElement>('.lt-card')!.focus();
		expect(f.manager.focusPane('right', false)).toBe(true);
		expect(left.matches('.is-rail')).toBe(true);
		expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(document.activeElement).toBe(right.querySelector('.lt-card'));
		f.manager.dispose();
	});

	it.each([
		['command', 'expires', true],
		['rail', 'expires', true],
		['command on the rail', 'expires', true],
		['command', 'is dropped by another focus', false],
		['command', 'is replaced by a second command and expires', true],
		['rail', 'folds under the other rail', true],
		['command', 'goes with the panes at a too narrow width', true],
		['command', 'fails to load', true],
	] as const)('gives the focus to the center when a %s request whose focused element the plugin hid %s: %s', async (origin, ending, center) => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		const original = '[[Center]]';
		f.resolvedLinks[f.target.path] = { [f.center.path]: 1 };
		f.caches[f.target.path] = { links: [{ link: 'Center', original, position: {
			start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: original.length, offset: original.length } } }] };
		f.manager.toggle(f.leaf);
		const left = f.contentEl.querySelector<HTMLElement>('.lt-pane-left')!;
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		for (const pane of [left, right]) Object.defineProperty(pane.querySelector('.lt-pane-scroller'), 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(left.querySelector('.lt-card')).not.toBeNull());
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		expect(right.matches('.is-rail')).toBe(true);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		if (ending === 'fails to load') {
			// The new center's model fails after the command: its cache lookup throws.
			const other = file('Other.md');
			f.files.push(other);
			Object.defineProperty(f.caches, other.path, { configurable: true, get: () => { throw new Error('cache'); } });
			externalOpen(f, other);
		}
		const rail = right.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		if (origin === 'command') {
			left.querySelector<HTMLElement>('.lt-pane-scroller')!.focus();
			expect(f.manager.focusPane('right', false)).toBe(true);
		} else if (origin === 'rail') {
			rail.focus();
			rail.click();
		} else {
			rail.focus();
			expect(f.manager.focusPane('right', false)).toBe(true);
		}
		expect(left.matches('.is-rail')).toBe(true);
		// The browser drops the focus of the element the fit hid; the DOM mock keeps it.
		(document.activeElement as HTMLElement).blur();
		expect(document.activeElement).toBe(document.body);
		expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		const expire = () => {
			const now = performance.now();
			vi.spyOn(performance, 'now').mockReturnValue(now + 3001);
		};
		if (ending === 'expires') expire();
		else if (ending === 'is dropped by another focus') {
			const input = f.contentEl.createEl('input');
			input.focus();
			input.blur();
		} else if (ending === 'is replaced by a second command and expires') {
			expect(f.manager.focusPane('right', false)).toBe(true);
			expire();
		} else if (ending === 'folds under the other rail') {
			// A click that does not move the focus (the left rail never had it) folds the requested side.
			left.querySelector<HTMLButtonElement>('.lt-pane-rail')!.click();
			expect(right.matches('.is-rail')).toBe(true);
		} else if (ending === 'goes with the panes at a too narrow width') {
			f.resize(500);
			expect(f.manager.isMounted(f.leaf)).toBe(false);
		} else await vi.waitFor(() => expect(error).toHaveBeenCalled());
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(right.querySelector('.lt-card')).not.toBe(document.activeElement);
		if (center) expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		else expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it.each([true, false])('does not focus a side that folded and opened again before the next frame (hidden %s)', async hidden => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		const original = '[[Center]]';
		f.resolvedLinks[f.target.path] = { [f.center.path]: 1 };
		f.caches[f.target.path] = { links: [{ link: 'Center', original, position: {
			start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: original.length, offset: original.length } } }] };
		f.manager.toggle(f.leaf);
		const left = f.contentEl.querySelector<HTMLElement>('.lt-pane-left')!;
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		for (const pane of [left, right]) Object.defineProperty(pane.querySelector('.lt-pane-scroller'), 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(left.querySelector('.lt-card')).not.toBeNull());
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		const leftRail = left.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		const rightRail = right.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		if (hidden) {
			// The rail button opening its pane is hidden by the fit: the request stands for that focus.
			rightRail.focus();
			rightRail.click();
			(document.activeElement as HTMLElement).blur();
			// Clicks that do not move the focus fold the requested side and open it again before any frame.
			leftRail.click();
			rightRail.click();
			// The fold does not send the focus to the center inside the fit: the next frame does.
			expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		} else {
			// Nothing has the focus, and the open side's command asks for it.
			expect(f.manager.focusPane('left', false)).toBe(true);
			rightRail.click();
			leftRail.click();
		}
		expect(document.activeElement).toBe(document.body);
		const side = hidden ? right : left;
		expect(side.matches('.is-rail')).toBe(false);
		frames.run();
		if (hidden) expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		for (let i = 0; i < 4 && frames.pending; i++) frames.run();
		expect(side.contains(document.activeElement)).toBe(false);
		if (hidden) expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		else expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('focuses the other side when its command replaces, in the same frame, a hidden-focus request it folds', async () => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		const original = '[[Center]]';
		f.resolvedLinks[f.target.path] = { [f.center.path]: 1 };
		f.caches[f.target.path] = { links: [{ link: 'Center', original, position: {
			start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: original.length, offset: original.length } } }] };
		f.manager.toggle(f.leaf);
		const left = f.contentEl.querySelector<HTMLElement>('.lt-pane-left')!;
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		for (const pane of [left, right]) Object.defineProperty(pane.querySelector('.lt-pane-scroller'), 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(left.querySelector('.lt-card')).not.toBeNull());
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		const rail = right.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		const controller = (Reflect.get(f.manager, 'controllers') as Map<WorkspaceLeaf, TriptychController>).get(f.leaf)!;
		const frame = Reflect.get(Reflect.get(controller, 'tab') as object, 'frame') as object;
		const request = () => Reflect.get(frame, 'focusRequest') as { side: string; hidden: boolean; folded: boolean } | null;
		expect(right.matches('.is-rail')).toBe(true);
		rail.focus();
		expect(document.activeElement).toBe(rail);
		rail.click();
		expect(right.matches('.is-rail')).toBe(false);
		expect(left.matches('.is-rail')).toBe(true);
		expect(request()).toMatchObject({ side: 'right', hidden: true, folded: false });
		(document.activeElement as HTMLElement).blur();
		// Before any frame, the left command folds the requested right side and asks for the left one.
		expect(f.manager.focusPane('left', false)).toBe(true);
		expect(right.matches('.is-rail')).toBe(true);
		expect(request()).toMatchObject({ side: 'left', hidden: true, folded: false });
		expect(document.activeElement).toBe(document.body);
		frames.run();
		expect(document.activeElement).toBe(left.querySelector('.lt-card'));
		expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('leaves the focus alone when the panes of a tab that is not active go with a hidden-focus request', async () => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		const rail = right.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		rail.focus();
		rail.click();
		(document.activeElement as HTMLElement).blur();
		// Another tab is active now, without a workspace event reaching this one yet.
		f.workspace.activeLeaf = null;
		f.resize(500);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		expect(f.workspace.setActiveLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('gives the focus to the center when a card it was on goes with a mode change whose model fails', async () => {
		const f = fixture({ animationMs: 0 }, 1100, true);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		await vi.waitFor(() => expect(right.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		right.querySelector<HTMLElement>('.lt-card')!.focus();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		Object.defineProperty(f.caches, f.center.path, { configurable: true, get: () => { throw new Error('cache'); } });
		vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
		f.workspaceEvents.emit('layout-change');
		// The mode change emptied the column: the focused card is gone and its focus is the plugin's to place.
		expect(right.querySelector('.lt-card')).toBeNull();
		expect(document.activeElement).toBe(document.body);
		await vi.waitFor(() => expect(error).toHaveBeenCalled());
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		f.manager.dispose();
	});

	it('keeps a center whose model recovered by itself after a failure', async () => {
		const f = fixture({ animationMs: 0 });
		const other = file('Other.md');
		f.files.push(other);
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).not.toBeNull());
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const read = f.read.getMockImplementation()!;
		f.read.mockImplementation(async next => next === other ? '[[Target]]' : read(next));
		const setCenter = TriptychModel.prototype.setCenter;
		const spy = vi.spyOn(TriptychModel.prototype, 'setCenter').mockImplementationOnce(async function (this: TriptychModel, ...args) {
			await setCenter.apply(this, args);
			throw new Error('late');
		});
		externalOpen(f, other);
		await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		expect(right.querySelectorAll('.lt-card')).toHaveLength(1);
		// A later index update of the note publishes a model of its own: the failure is over.
		const data = '[[Target]] [[Center]]';
		const cache: CachedMetadata = { links: [
			{ link: 'Target', original: '[[Target]]', position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 10, offset: 10 } } },
			{ link: 'Center', original: '[[Center]]', position: { start: { line: 0, col: 11, offset: 11 }, end: { line: 0, col: 21, offset: 21 } } },
		] };
		f.caches[other.path] = cache;
		const calls = spy.mock.calls.length;
		const plugin = Reflect.get(f.manager, 'plugin') as Plugin;
		(plugin.app.metadataCache as unknown as ReturnType<typeof events>).emit('changed', other, data, cache);
		await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(2));
		// Neither that update nor the next workspace event builds the recovered model again.
		f.workspaceEvents.emit('layout-change');
		expect(spy).toHaveBeenCalledTimes(calls);
		expect(right.querySelectorAll('.lt-card')).toHaveLength(2);
		f.manager.dispose();
	});

	it.each([true, false])('tries a center whose first cache lookup failed again on its next index update (active view %s)', async active => {
		const f = fixture({ animationMs: 0 });
		const other = file('Other.md');
		f.files.push(other);
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).not.toBeNull());
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		Object.defineProperty(f.caches, other.path, { configurable: true, get: () => { throw new Error('cache'); } });
		const read = f.read.getMockImplementation()!;
		f.read.mockImplementation(async next => next === other ? '[[Target]]' : read(next));
		externalOpen(f, other);
		await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
		const setCenter = vi.spyOn(TriptychModel.prototype, 'setCenter');
		expect(Reflect.deleteProperty(f.caches, other.path)).toBe(true);
		if (!active) f.workspace.activeLeaf = null;
		const plugin = Reflect.get(f.manager, 'plugin') as Plugin;
		(plugin.app.metadataCache as unknown as ReturnType<typeof events>).emit('changed', other, '[[Target]]', {});
		expect(setCenter).toHaveBeenCalledTimes(active ? 1 : 0);
		if (active) await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-pane-right .lt-card')).not.toBeNull());
		f.manager.dispose();
	});

	it('cancels a pending pane focus and stops loading when the model of a new center fails', async () => {
		const f = fixture({ animationMs: 0 });
		const frames = scheduledFrames();
		const other = file('Other.md');
		f.files.push(other);
		f.manager.toggle(f.leaf);
		const panes = [...f.contentEl.querySelectorAll<HTMLElement>('.lt-pane')];
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		Object.defineProperty(f.caches, other.path, { configurable: true, get: () => { throw new Error('cache'); } });
		externalOpen(f, other);
		expect(f.manager.focusPane('right', false)).toBe(true);
		await vi.waitFor(() => expect(error).toHaveBeenCalled());
		expect(panes.map(pane => pane.matches('.is-loading'))).toEqual([false, false]);
		const controller = (Reflect.get(f.manager, 'controllers') as Map<WorkspaceLeaf, TriptychController>).get(f.leaf)!;
		const frame = Reflect.get(Reflect.get(controller, 'tab') as object, 'frame') as object;
		expect(Reflect.get(frame, 'focusRequest')).toBeNull();
		for (let i = 0; i < 3 && frames.pending; i++) frames.run();
		expect(document.activeElement).toBe(document.body);
		// The cache comes back: the next workspace event builds the model instead of finding nothing changed.
		expect(Reflect.deleteProperty(f.caches, other.path)).toBe(true);
		f.read.mockImplementation(async next => next === other ? '[[Target]]' : '# Section\nPreview');
		f.workspaceEvents.emit('layout-change');
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-pane-right .lt-card')).not.toBeNull());
		f.manager.dispose();
	});
});

const readingSource = '---\nflag: old\n---\n[[Target|first]] [[Target|second]]\n## Section\nStable body';

function readingCache(text: string): CachedMetadata {
	const position = (original: string, line: number, endLine = line) => {
		const offset = text.indexOf(original);
		return { start: { line, offset, col: 0 }, end: { line: endLine, offset: offset + original.length, col: 0 } };
	};
	const linkLine = '[[Target|first]] [[Target|second]]';
	const heading = '## Section';
	const properties = text.split('\n').slice(0, 3).join('\n');
	const body = text.split('\n')[5]!;
	return {
		links: ['first', 'second'].map(displayText => {
			const original = `[[Target|${displayText}]]`;
			return { link: 'Target', displayText, original, position: position(original, 3) };
		}),
		headings: [{ heading: 'Section', level: 2, position: position(heading, 4) }],
		sections: [
			{ type: 'yaml', position: position(properties, 0, 2) },
			{ type: 'paragraph', position: position(linkLine, 3) },
			{ type: 'heading', position: position(heading, 4) },
			{ type: 'paragraph', position: position(body, 5) },
		],
	};
}

async function readingManagerFixture({ scan = false, container = true, editor = false } = {}) {
	const f = fixture({ animationMs: 0 }, 1100, editor);
	const mode = vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
	const managerFrames = scheduledFrames();
	const headingSource = file('Heading.md');
	f.files.push(headingSource);
	let source = readingSource;
	f.read.mockImplementation(async candidate =>
		candidate === f.center ? source : candidate === headingSource ? '[[Center#Section]]' : '[[Center]]');
	if (!scan) f.caches[f.center.path] = readingCache(source);
	const backlink = (link: string): CachedMetadata => ({
		links: [{ link, original: `[[${link}]]`, position: { start: { line: 0, col: 0, offset: 0 },
			end: { line: 0, col: link.length + 4, offset: link.length + 4 } } }],
	});
	f.caches[headingSource.path] = backlink('Center#Section');
	f.caches[f.target.path] = backlink('Center');
	f.resolvedLinks[f.target.path] = { [f.center.path]: 1 };
	f.resolvedLinks[headingSource.path] = { [f.center.path]: 1 };
	f.plugin.load();
	f.plugin.register(() => f.manager.dispose());

	const nativeRect = (x: number, y: number, w: number, h: number) => new DOMRect(x, y, w, h);
	// jsdom has no text-layout measurements. The section fixtures give the heading its own text rect.
	const createRange = document.createRange.bind(document);
	vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
		getClientRects: () => [nativeRect(345, 150, 55, 20)],
	}));
	const record = (el: HTMLElement, lineStart: number, lineEnd: number, text: string, sourcePath = f.center.path) => {
		const ctx = { sourcePath, getSectionInfo: () => ({ lineStart, lineEnd, text }) } as unknown as MarkdownPostProcessorContext;
		for (const processor of f.plugin.postProcessors) void processor(el, ctx);
	};
	let outgoingY = 95;
	const render = (host: HTMLElement, text: string) => {
		const header = host.createDiv('mod-header');
		const title = header.createDiv({ cls: 'inline-title', text: 'Synthetic display title' });
		vi.spyOn(title, 'getBoundingClientRect').mockReturnValue(nativeRect(320, 15, 200, 20));
		const properties = header.createDiv('metadata-container');
		properties.setText(text.split('\n')[1]!);
		const propertySection = host.createDiv('mod-frontmatter');
		const paragraph = host.createDiv();
		const wrapper = paragraph.createDiv();
		const links = ['first', 'second'].map((alias, index) => {
			const el = wrapper.createEl('a', { cls: 'internal-link', text: alias, attr: { 'data-href': 'Target' } });
			vi.spyOn(el, 'getClientRects').mockImplementation(() =>
				[nativeRect(450 + index * 90, outgoingY - 5 + index * 20, 50, 10)] as unknown as DOMRectList);
			return el;
		});
		const headingSection = host.createDiv();
		const heading = headingSection.createEl('h2', { text: 'Section', attr: { 'data-heading': 'Section' } });
		vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue(nativeRect(340, 140, 100, 30));
		const body = host.createDiv({ text: text.split('\n')[5]! });
		record(propertySection, 0, 2, text);
		record(paragraph, 3, 3, text);
		record(headingSection, 4, 4, text);
		record(body, 5, 5, text);
		return { properties, paragraph, wrapper, links };
	};
	const addContainer = () => {
		const el = f.contentEl.createDiv();
		Object.assign(f.view.previewMode, { containerEl: el });
		const preview = el.createDiv('markdown-preview-view');
		vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue(nativeRect(290, 0, 520, 500));
		return { el, preview };
	};
	const native = container ? addContainer() : null;
	const host = native?.preview.createDiv('markdown-preview-sizer');
	const rendered = host ? render(host, source) : null;

	f.manager.toggle(f.leaf);
	const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
	vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(nativeRect(0, 0, 1100, 500));
	for (const [side, x] of [['left', 0], ['right', 810]] as const) {
		const scroller = root.querySelector<HTMLElement>(`.lt-pane-${side} .lt-pane-scroller`)!;
		const track = scroller.querySelector<HTMLElement>('.lt-track')!;
		Object.defineProperties(scroller, { clientHeight: { value: 500 }, scrollHeight: { value: 500 } });
		vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(nativeRect(x, 0, 290, 500));
		vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(nativeRect(x, 0, 290, 500));
	}
	await vi.waitFor(() => expect(root.querySelectorAll('.lt-pane-right .lt-card')).toHaveLength(1));
	managerFrames.run();
	return {
		...f, mode, frames: managerFrames, root, native, host, rendered, record, render, addContainer,
		setLinkY(y: number) { outgoingY = y; },
		paths: () => [...root.querySelectorAll('path.lt-edge')].map(el => el.getAttribute('d')!),
		save(text: string) {
			source = text;
			const cache = readingCache(text);
			f.caches[f.center.path] = cache;
			f.metadataEvents.emit('changed', f.center, text, cache);
		},
	};
}

const nextMutation = () => new Promise<void>(resolve => queueMicrotask(resolve));

describe('TriptychManager reading curves', () => {
	it('draws both occurrences, a heading and the displayed title while keeping both panes locked', async () => {
		const f = await readingManagerFixture();
		const report = f.manager.debugStats();
		expect(report.edges).toBe(4);
		expect(report.sync).toEqual([{ left: 'locked-off', right: 'locked-off' }]);
		expect([...f.root.querySelectorAll<HTMLButtonElement>('.lt-sync-toggle')].map(button => button.disabled)).toEqual([true, true]);
		expect(f.paths()).toEqual([
			'M 282 0 C 322 0 280 25 320 25', 'M 282 8 C 322 8 300 160 340 160',
			'M 500 95 C 659 95 659 0 818 0', 'M 590 115 C 704 115 704 2 818 2',
		]);
		const card = f.root.querySelector('.lt-pane-right .lt-card')!;
		card.dispatchEvent(new Event('pointerenter'));
		f.frames.run();
		expect(f.root.classList.contains('has-hover')).toBe(true);
		expect(f.root.querySelectorAll('path.is-hover')).toHaveLength(2);
		f.plugin.unload();
	});

	it('keeps scanner cards with a matching rendered document free of reading edges', async () => {
		const f = await readingManagerFixture({ scan: true });
		expect(f.root.querySelectorAll('.lt-pane-right .lt-card')).toHaveLength(1);
		expect(f.paths()).toEqual([]);
		f.plugin.unload();
	});

	it.each(['DOM first', 'cache first', 'properties first'] as const)(
		'waits for matching text and redraws unchanged cards after %s', async order => {
			const f = await readingManagerFixture();
			const original = f.paths();
			expect(original).toHaveLength(4);
			const card = f.root.querySelector('.lt-pane-right .lt-card');
			const changed = order === 'properties first' ? readingSource.replace('flag: old', 'flag: new')
				: readingSource.replace('Stable body', 'Edited body');
			const redraw = async () => {
				f.host!.replaceChildren();
				f.render(f.host!, changed);
				await nextMutation();
			};
			if (order === 'DOM first') await redraw();
			else {
				if (order === 'properties first') f.rendered!.properties.setText('flag: new');
				f.save(changed);
			}
			f.frames.run();
			expect(f.paths()).toEqual([]);
			// A scroll while the two sources disagree stays empty for a second frame.
			f.native!.preview.dispatchEvent(new Event('scroll'));
			f.frames.run();
			expect(f.paths()).toEqual([]);
			if (order === 'DOM first') f.save(changed);
			else await redraw();
			expect(f.frames.pending).toBe(true);
			f.frames.run();
			expect(f.paths()).toEqual(original);
			expect(f.root.querySelector('.lt-pane-right .lt-card')).toBe(card);
			f.plugin.unload();
		},
	);

	it('retains curves after rename and requests a frame for a section recorded under the new path', async () => {
		const f = await readingManagerFixture();
		const original = f.paths();
		expect(original).toHaveLength(4);
		const oldPath = f.center.path;
		const renamed = 'Folder/Center.md';
		f.caches[renamed] = f.caches[oldPath]!;
		for (const candidate of [f.target, f.files.find(file => file.path === 'Heading.md')!]) {
			f.resolvedLinks[candidate.path] = { [renamed]: 1 };
			const ref = f.caches[candidate.path]!.links![0]!;
			ref.link = ref.link.replace('Center', 'Folder/Center');
		}
		f.center.path = renamed;
		f.vaultEvents.emit('rename', f.center, oldPath);
		await vi.waitFor(() => expect(f.root.querySelectorAll('.lt-card')).toHaveLength(3));
		f.frames.run();
		expect(f.paths()).toEqual(original);
		expect(f.frames.pending).toBe(false);
		f.record(f.rendered!.paragraph, 3, 3, readingSource, renamed);
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		expect(f.paths()).toEqual(original);
		f.plugin.unload();
	});

	it('requests geometry for inner scroll, renderer mutations and owned records', async () => {
		const f = await readingManagerFixture();
		const scheduler = Reflect.get(f.manager, 'scheduler') as import('../../src/view/frameScheduler').FrameScheduler;
		const invalidate = vi.spyOn(scheduler, 'invalidate');
		expect(f.frames.pending).toBe(false);
		const outside = document.body.createDiv();
		outside.dispatchEvent(new Event('scroll'));
		expect(f.frames.pending).toBe(false);
		const { el } = f.native!;
		const { wrapper, links } = f.rendered!;
		const first = links[0]!;
		f.setLinkY(110);
		wrapper.dispatchEvent(new Event('scroll'));
		f.frames.run();
		expect(f.paths().some(path => path.startsWith('M 500 110 '))).toBe(true);
		for (const mutate of [
			() => { el.createDiv(); },
			() => { first.setAttribute('data-href', 'Other'); },
			() => { wrapper.classList.add('changed-classes'); },
			() => { (first.firstChild as Text).data = 'Changed text'; },
			() => { f.record(wrapper, 3, 3, readingSource); },
		]) {
			mutate();
			await nextMutation();
			expect(f.frames.pending).toBe(true);
			f.frames.run();
			expect(f.frames.pending).toBe(false);
		}
		expect(invalidate.mock.calls.map(([, flag]) => flag)).toEqual(Array(6).fill('geometry'));
		const other = document.createElement('div');
		f.record(other, 3, 3, readingSource, f.target.path);
		f.record(other, 3, 3, readingSource, 'Unknown.md');
		expect(f.frames.pending).toBe(false);
		f.metadataEvents.emit('resolved');
		expect(f.frames.pending).toBe(false);
		// The center's own element recorded for another file: the tab that drew from it measures again.
		f.record(wrapper, 3, 3, readingSource, f.target.path);
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		f.plugin.unload();
	});

	it('binds a late container, rebinds a new sizer and container, and settles without input', async () => {
		const f = await readingManagerFixture({ container: false });
		const first = f.addContainer();
		await nextMutation();
		f.frames.run();
		expect(f.frames.pending).toBe(false);
		const firstSizer = first.preview.createDiv('markdown-preview-sizer');
		await nextMutation();
		f.frames.run();
		const observing = (el: Element) => f.resizeObservers.find(observer => observer.observe.mock.calls.some(([target]) => target === el));
		const firstObserver = observing(firstSizer);
		expect(firstObserver).toBeDefined();
		const secondSizer = document.createElement('div');
		secondSizer.className = 'markdown-preview-sizer';
		firstSizer.replaceWith(secondSizer);
		await nextMutation();
		f.frames.run();
		expect(firstObserver!.disconnect).toHaveBeenCalledTimes(1);
		const secondObserver = observing(secondSizer);
		expect(secondObserver).toBeDefined();
		firstObserver!.notify();
		expect(f.frames.pending).toBe(false);
		secondObserver!.notify();
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		expect(observing(secondSizer)).toBe(secondObserver);
		expect(secondObserver!.observe).toHaveBeenCalledTimes(1);
		first.el.remove();
		// The container swap alone, without any renderer record, must request the frame that rebinds.
		const replacement = f.addContainer();
		await nextMutation();
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		expect(secondObserver!.disconnect).toHaveBeenCalledTimes(1);
		const thirdSizer = replacement.preview.createDiv('markdown-preview-sizer');
		await nextMutation();
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		const thirdObserver = observing(thirdSizer);
		expect(thirdObserver).toBeDefined();
		thirdObserver!.notify();
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		f.render(thirdSizer, readingSource);
		await nextMutation();
		f.frames.run();
		expect(f.paths()).toHaveLength(4);
		await nextMutation();
		expect(f.frames.pending).toBe(false);
		f.plugin.unload();
	});

	it('removes the curves of a drawn section once it is recorded for another file or for none', async () => {
		const f = await readingManagerFixture();
		const { paragraph } = f.rendered!;
		// The paragraph section draws the two outgoing curves, which end at the right pane.
		const linkPaths = () => f.paths().filter(path => / 818 \d+$/.test(path));
		expect(linkPaths()).toHaveLength(2);
		for (const [owner, curves] of [[f.target.path, 0], [f.center.path, 2], ['Unknown.md', 0], [f.center.path, 2]] as const) {
			f.record(paragraph, 3, 3, readingSource, owner);
			expect(f.frames.pending).toBe(true);
			f.frames.run();
			expect(linkPaths()).toHaveLength(curves);
		}
		f.plugin.unload();
	});

	it('ignores a changed event for a file object that is no longer at its path', async () => {
		const f = await readingManagerFixture();
		expect(f.paths()).toHaveLength(4);
		const stale = file(f.center.path);
		const edited = readingSource.replace('first', 'other');
		f.metadataEvents.emit('changed', stale, edited, readingCache(edited));
		expect(f.frames.pending).toBe(false);
		f.rendered!.wrapper.dispatchEvent(new Event('scroll'));
		f.frames.run();
		expect(f.paths()).toHaveLength(4);
		f.plugin.unload();
	});

	it('counts the reading observers in the debug statistics and releases them in source mode', async () => {
		const f = await readingManagerFixture();
		const reading = f.manager.debugStats().observers;
		f.mode.mockReturnValue('source');
		f.workspaceEvents.emit('layout-change');
		f.frames.run();
		expect(reading - f.manager.debugStats().observers).toBe(3);
		f.plugin.unload();
	});

	it('forgets the remembered reading texts once a frame has no reading input', async () => {
		const f = await readingManagerFixture();
		const frame = Reflect.get(Reflect.get(controllerOf(f), 'tab') as object, 'frame') as object;
		const memory = Reflect.get(frame, 'readingEdition') as import('../../src/view/readingProbe').ReadingEditionMemory;
		expect(Object.keys(memory).sort()).toEqual(['file', 'links', 'model', 'rendered']);
		f.mode.mockReturnValue('source');
		f.workspaceEvents.emit('layout-change');
		f.frames.run();
		expect(memory).toEqual({});
		f.plugin.unload();
	});

	it.each(['source mode', 'disable', 'animated disable', 'closed leaf', 'narrow width', 'view replacement', 'plugin unload'] as const)(
		'releases reading listeners and observers on %s', async reason => {
			const observe = vi.spyOn(MutationObserver.prototype, 'observe');
			const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
			const add = vi.spyOn(document, 'addEventListener');
			const remove = vi.spyOn(document, 'removeEventListener');
			const f = await readingManagerFixture();
			const [scroll] = add.mock.calls.filter(([name]) => name === 'scroll');
			expect(scroll?.[2]).toEqual({ capture: true, passive: true });
			const parent = observe.mock.contexts[observe.mock.calls.findIndex(([target]) => target === f.contentEl)];
			const container = observe.mock.contexts[observe.mock.calls.findIndex(([target]) => target === f.native!.el)];
			expect(parent).toBeDefined();
			expect(container).toBeDefined();
			const resize = f.resizeObservers.find(observer => observer.observe.mock.calls.some(([el]) => el === f.host));
			expect(resize).toBeDefined();
			switch (reason) {
				case 'source mode':
					f.mode.mockReturnValue('source');
					Object.assign(f.view, { editor: { getValue: () => readingSource } });
					f.workspaceEvents.emit('layout-change');
					break;
				case 'disable':
					f.manager.toggle(f.leaf);
					break;
				case 'animated disable':
					onTestFinished(() => {
						f.plugin.unload();
						Reflect.deleteProperty(Element.prototype, 'animate');
						vi.useRealTimers();
					});
					motionClock();
					f.manager.updateSettings({ ...DEFAULT_SETTINGS, animationMs: 140 });
					f.manager.toggle(f.leaf);
					expect(f.root.classList.contains('is-exiting')).toBe(true);
					expect(f.paths()).toHaveLength(4);
					break;
				case 'closed leaf':
					f.leaves.pop();
					f.workspaceEvents.emit('layout-change');
					break;
				case 'narrow width':
					f.resize(400);
					expect(f.manager.isMounted(f.leaf)).toBe(false);
					break;
				case 'view replacement': {
					const containerEl = document.body.createDiv();
					const contentEl = containerEl.createDiv();
					Object.defineProperty(contentEl, 'clientWidth', { value: 1100 });
					f.leaf.view = Object.assign(new MarkdownView(f.leaf), f.view, {
						containerEl, contentEl, previewMode: { getScroll: () => 0, applyScroll: vi.fn() },
					});
					f.workspaceEvents.emit('layout-change');
					break;
				}
				case 'plugin unload':
					f.plugin.unload();
					expect(f.plugin.postProcessors.size).toBe(0);
					break;
			}
			expect(remove).toHaveBeenCalledWith('scroll', scroll?.[1], true);
			expect(disconnect.mock.contexts).toContain(parent);
			expect(disconnect.mock.contexts).toContain(container);
			expect(resize!.disconnect).toHaveBeenCalledTimes(1);
			if (reason === 'source mode' || reason === 'view replacement') {
				await vi.waitFor(() => expect(f.leaf.view.containerEl.querySelectorAll('.lt-pane-right .lt-card')).toHaveLength(1));
			}
			await nextMutation();
			for (let frame = 0; frame < 5 && f.frames.pending; frame++) {
				f.frames.run();
				await nextMutation();
			}
			expect(f.frames.pending).toBe(false);
			f.native!.preview.dispatchEvent(new Event('scroll'));
			f.native!.preview.createDiv();
			resize!.notify();
			await nextMutation();
			expect(f.frames.pending).toBe(false);
			f.plugin.unload();
		},
	);

	it('moves document capture and observers to the new reading window', async () => {
		const oldObserve = vi.spyOn(MutationObserver.prototype, 'observe');
		const oldDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
		const oldRemove = vi.spyOn(document, 'removeEventListener');
		const f = await readingManagerFixture();
		const otherWindow = document.body.createEl('iframe').contentWindow! as Window & { MutationObserver: typeof MutationObserver };
		installObsidianDom(otherWindow);
		const range = otherWindow.document.createRange.bind(otherWindow.document);
		vi.spyOn(otherWindow.document, 'createRange').mockImplementation(() => Object.assign(range(), {
			getClientRects: () => [new DOMRect(345, 150, 55, 20)],
		}));
		const nextResize = vi.fn(function (callback: ResizeObserverCallback) { return new ResizeObserver(callback); });
		Object.assign(otherWindow, { ResizeObserver: nextResize, requestAnimationFrame, cancelAnimationFrame });
		const nextObserve = vi.spyOn(otherWindow.MutationObserver.prototype, 'observe');
		const nextAdd = vi.spyOn(otherWindow.document, 'addEventListener');
		otherWindow.document.body.append(f.view.containerEl);
		notifyWindowMigrated(f.contentEl);
		expect(oldRemove).toHaveBeenCalledWith('scroll', expect.any(Function), true);
		for (const target of [f.contentEl, f.native!.el]) {
			const observer = oldObserve.mock.contexts[oldObserve.mock.calls.findIndex(([observed]) => observed === target)];
			expect(oldDisconnect.mock.contexts).toContain(observer);
		}
		f.frames.run();
		expect(f.paths()).toHaveLength(4);
		expect(nextObserve.mock.calls.map(([target]) => target)).toEqual([f.contentEl, f.native!.el]);
		expect(nextResize).toHaveBeenCalled();
		expect(nextAdd).toHaveBeenCalledWith('scroll', expect.any(Function), { capture: true, passive: true });
		document.body.dispatchEvent(new Event('scroll'));
		expect(f.frames.pending).toBe(false);
		f.rendered!.wrapper.dispatchEvent(new Event('scroll'));
		expect(f.frames.pending).toBe(true);
		f.frames.run();
		f.plugin.unload();
	});

	it('restores editor curve geometry when returning to source mode', async () => {
		const f = await readingManagerFixture({ editor: true });
		expect(f.paths()).toHaveLength(4);
		const editor = f.registry.get(f.view)!;
		const coordsAtPos = vi.fn((position: number) => ({
			left: 400 + position, right: 401 + position, top: 45, bottom: 65,
		}));
		Object.assign(editor, {
			state: EditorState.create({ doc: readingSource }),
			viewport: { from: 0, to: readingSource.length },
			defaultLineHeight: 20, coordsAtPos,
			lineBlockAt: () => ({ top: 45, bottom: 65 }),
			dispatch: vi.fn(),
		});
		Object.assign(f.view, { editor: { getValue: () => readingSource } });
		Object.defineProperties(f.scroller, { clientHeight: { value: 500 }, scrollHeight: { value: 500 } });
		f.mode.mockReturnValue('source');
		f.workspaceEvents.emit('layout-change');
		await vi.waitFor(() => expect(f.root.querySelectorAll('.lt-pane-right .lt-card')).toHaveLength(1));
		f.frames.run();
		expect(coordsAtPos).toHaveBeenCalledWith(34, -1);
		expect(f.paths().some(path => path.startsWith('M 435 55 '))).toBe(true);
		f.plugin.unload();
	});
});

describe('TriptychManager and controller', () => {
	it('draws only candidates in the pane viewport plus hovered cards, and applies the edge limit', async () => {
		const f = fixture({ syncScroll: false, maxEdges: 10 }, 1100, true);
		const editor = f.registry.get(f.view)!;
		const note = '[[A]]\n[[B]]\n[[C]]';
		const y = (pos: number) => Math.floor(pos / 6) * 1100 + 20;
		const coordsAtPos = vi.fn((pos: number) => ({ left: 500 + pos, right: 501 + pos, top: y(pos), bottom: y(pos) + 20 }));
		Object.assign(editor, {
			state: { doc: { length: note.length } }, viewport: { from: 0, to: note.length }, defaultLineHeight: 20,
			lineBlockAt: (pos: number) => ({ top: y(pos), bottom: y(pos) + 20 }), coordsAtPos,
			lineBlockAtHeight: () => ({ top: 0, bottom: 20 }),
			dispatch: vi.fn(),
		});
		Object.assign(f.view, { editor: { getValue: () => note } });
		Object.defineProperties(f.scroller, { clientHeight: { value: 500 }, scrollHeight: { value: 2700 } });
		const { run: frame } = scheduledFrames();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
		const right = root.querySelector<HTMLElement>('.lt-pane-right .lt-pane-scroller')!;
		Object.defineProperties(right, { clientHeight: { value: 100 }, scrollHeight: { value: 2260 } });
		vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(11, 13, 1100, 500));
		vi.spyOn(right, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 43, 280, 100));
		vi.spyOn(right.querySelector<HTMLElement>('.lt-track')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 43, 280, 2260));
		await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(3));
		for (const element of right.querySelectorAll('.lt-card, .lt-card-head')) {
			vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(818, 43, 260, 24));
		}
		frame();
		expect(f.manager.debugStats().edges).toBe(1);
		expect(root.querySelector('path.lt-edge')?.getAttribute('d')).toBe('M 495 17 C 651 17 651 50 807 50');
		expect(coordsAtPos.mock.calls.map(([pos]) => pos)).toEqual([5, 0]);
		const third = right.querySelectorAll('.lt-card')[2]!;
		third.dispatchEvent(new Event('pointerenter'));
		frame();
		expect(f.manager.debugStats().edges).toBe(2);
		expect(root.classList.contains('has-hover')).toBe(true);
		expect(root.querySelector('path.lt-edge.is-hover')?.classList.contains('lt-edge-clipped')).toBe(true);
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, syncScroll: false, maxEdges: 1 });
		frame();
		expect(f.manager.debugStats().edges).toBe(1);
		expect(root.querySelector('path.lt-edge.is-hover')?.classList.contains('lt-edge-clipped')).toBe(true);
		Object.assign(f.view, { getMode: () => 'preview' });
		// This fixture has no indexed reading edition or renderer records. The clipped editor curves must clear.
		f.workspaceEvents.emit('layout-change');
		frame();
		expect(f.manager.debugStats()).toMatchObject({ edges: 0, sync: [{ left: 'locked-off', right: 'locked-off' }] });
		await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(1));
		frame();
		expect(root.querySelectorAll('path.lt-edge')).toHaveLength(0);
		expect(root.querySelector<HTMLButtonElement>('.lt-sync-toggle')?.disabled).toBe(true);
		f.manager.dispose();
	});

	it('writes mapped scroll and draws a large-jump edge in the same frame', async () => {
		const { f, frames, right, coordsAtPos, note, centerWheel, centerScroll } = await scrollingFixture();
		expect(right.scrollTop).toBe(0);
		expect(coordsAtPos.mock.calls.map(([pos]) => pos)).toEqual([5, 0]);
		coordsAtPos.mockClear();
		centerWheel();
		centerScroll(2000);
		expect(right.scrollTop).toBe(1956);
		expect(coordsAtPos).toHaveBeenCalledWith(note.length, -1);
		expect(f.manager.debugStats().edges).toBe(1);
		expect(f.contentEl.querySelector('path.lt-edge')?.getAttribute('d')).toMatch(/^M 505 30 /);
		expect(frames.pending).toBe(false);
		f.manager.dispose();
	});

	it('keeps a detached pane detached when the center scrolls without editor input', async () => {
		const { f, right, centerScroll, detach, now } = await scrollingFixture();
		detach();
		now.mockReturnValue(1600);
		centerScroll(1500);
		expect(f.manager.debugStats().sync[0]?.right).toBe('detached');
		expect(right.scrollTop).toBe(500);
		f.manager.dispose();
	});

	it('catches up on an editor wheel immediately after a chip scroll', async () => {
		const { f, right, dispatch, centerWheel, centerScroll, detach } = await scrollingFixture();
		detach();
		right.querySelector<HTMLButtonElement>('.lt-card:last-child .lt-chip')!.click();
		expect(dispatch).toHaveBeenCalledTimes(1);
		centerScroll(1500);
		expect(f.manager.debugStats().sync[0]?.right).toBe('detached');
		centerWheel();
		centerScroll(1600);
		expect(f.manager.debugStats().sync[0]?.right).toBe('catching-up');
		f.manager.dispose();
	});

	it('preserves the reading-mode scroll anchor on reflow and recenters a new note', async () => {
		const f = fixture({ syncScroll: true });
		const frames = scheduledFrames();
		f.read.mockResolvedValue('[[A]]\n[[B]]');
		f.manager.toggle(f.leaf);
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right .lt-pane-scroller')!;
		Object.defineProperties(right, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 } });
		await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(2));
		const [first, second] = right.querySelectorAll('.lt-card');
		const firstRect = vi.spyOn(first!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 260, 200));
		vi.spyOn(second!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 260, 200));
		frames.run();
		right.scrollTop = 220;
		firstRect.mockReturnValue(new DOMRect(0, 0, 260, 300));
		f.workspaceEvents.emit('layout-change');
		frames.run();
		expect(right.scrollTop).toBe(320);

		f.view.file = f.target;
		f.workspaceEvents.emit('file-open', f.target);
		await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(2));
		for (const el of right.querySelectorAll('.lt-card')) {
			vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 260, 300));
		}
		frames.run();
		expect(right.scrollTop).toBe(0);
		expect(f.manager.debugStats().sync[0]?.right).toBe('locked-off');
		f.manager.dispose();
	});

	it('highlights occurrences beyond the editor viewport when hovering a card', async () => {
		const f = fixture({}, 1100, true);
		const editor = f.registry.get(f.view)!;
		const note = '[[Target]]\n\n[[Target]]';
		let state = EditorState.create({ doc: note, extensions: anchorHighlightExtension() });
		Object.assign(editor, {
			state, viewport: { from: 0, to: 10 },
			dispatch: ({ effects }: { effects: StateEffect<unknown> }) => { state = state.update({ effects }).state; },
		});
		Object.assign(f.view, { editor: { getValue: () => note } });
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelectorAll('.lt-chip')).toHaveLength(2));
		const card = f.contentEl.querySelector<HTMLElement>('.lt-card')!;
		card.dispatchEvent(new Event('pointerenter'));
		await Promise.resolve();
		expect(highlightedRanges(state)).toEqual([
			{ from: 0, to: 10, cardKey: card.dataset.key },
			{ from: 12, to: 22, cardKey: card.dataset.key },
		]);
		f.manager.dispose();
	});

	it('offers resync only for a mounted source editor', () => {
		const preview = fixture();
		preview.manager.toggle(preview.leaf);
		expect(preview.manager.isMounted(preview.leaf)).toBe(true);
		expect(preview.manager.canResync(preview.leaf)).toBe(false);
		preview.manager.dispose();

		const source = fixture({ syncScroll: false }, 1100, true);
		expect(source.manager.canResync(source.leaf)).toBe(false);
		source.manager.toggle(source.leaf);
		expect(source.manager.canResync(source.leaf)).toBe(true);
		Object.assign(source.view, { getMode: () => 'preview' });
		source.workspaceEvents.emit('layout-change');
		expect(source.manager.canResync(source.leaf)).toBe(false);
		source.manager.dispose();
	});

	it('preserves the reading position and reuses the overlay when a card opens in the same tab', async () => {
		const f = fixture();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root');
		expect(root).not.toBeNull();
		expect(f.restore).toHaveBeenCalledExactlyOnceWith(15);
		await vi.waitFor(() => expect(root?.querySelector('.lt-preview-heading')?.textContent).toBe('Section'));
		root?.querySelector<HTMLElement>('.lt-card')?.click();
		await vi.waitFor(() => expect(root?.querySelector('.lt-card')).toBeNull());
		expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, { active: true, eState: { subpath: '#Section' } });
		expect(f.contentEl.querySelector('.lt-root')).toBe(root);
		expect(f.getLeaf).not.toHaveBeenCalled();
		f.manager.dispose();
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(f.header.children).toHaveLength(0);
		expect(f.manager.debugStats().observers).toBe(0);
	});

	it('keeps automatic opt-outs and sends modified navigation to another leaf', async () => {
		const f = fixture({ autoEnable: 'markdown' });
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		f.contentEl.querySelector('.lt-card')?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
		await vi.waitFor(() => expect(f.newTab).toHaveBeenCalledWith(f.target));
		expect(f.open).not.toHaveBeenCalled();
		expect(f.getLeaf).toHaveBeenCalledExactlyOnceWith('tab');
		f.header.querySelector('button')?.click();
		Menu.last!.items[0]!.click();
		f.workspaceEvents.emit('layout-change');
		expect(f.manager.isEnabled(f.leaf)).toBe(false);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(f.header.children).toHaveLength(1);
		f.manager.dispose();
	});

	it('refreshes after openFile commits even when file-open arrives early', async () => {
		const f = fixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		f.open.mockImplementationOnce(async file => {
			f.workspaceEvents.emit('file-open', file);
			await Promise.resolve();
			f.view.file = file;
		});
		f.contentEl.querySelector<HTMLElement>('.lt-card')?.click();
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).toBeNull());
		expect(f.read.mock.calls.some(([file]) => file === f.target)).toBe(true);
		f.manager.dispose();
	});

	it('refreshes and reports the error when same-leaf openFile changes the file and rejects', async () => {
		const f = fixture();
		const error = new Error('Failed after switching files');
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		f.open.mockImplementationOnce(async file => {
			f.view.file = file;
			throw error;
		});
		f.contentEl.querySelector<HTMLElement>('.lt-card')!.click();
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).toBeNull());
		expect(f.read).toHaveBeenCalledWith(f.target);
		expect(report).toHaveBeenCalledExactlyOnceWith(error);
		f.manager.dispose();
	});

	/** A source tab on Center.md, with a target note whose text the test delivers like Obsidian: file first, text later. */
	function loadingFixture() {
		const f = fixture({}, 1100, true);
		f.files.push(file('Other.md'));
		const texts = new Map([[f.center, '[[Target#Section]]'], [f.target, '[[Other]]']]);
		let text = texts.get(f.center)!;
		Object.assign(f.view, { editor: { getValue: () => text }, data: text });
		f.read.mockImplementation(async file => texts.get(file) ?? '');
		const setCenter = vi.spyOn(TriptychModel.prototype, 'setCenter');
		return {
			...f, texts, setCenter,
			titles: () => [...f.contentEl.querySelectorAll('.lt-pane-right .lt-card-title')].map(el => el.textContent),
			settle: () => new Promise(resolve => window.setTimeout(resolve, 0)),
			/** Replaces the whole editor state: the bridge plugin is made again and no document change is reported. */
			replaceText(next: string, data: string | null = next) {
				text = next;
				Object.assign(f.view, { data });
				const editor = f.registry.get(f.view)!;
				f.registry.unregister(f.view, editor);
				f.registry.register(f.view, editor);
			},
			setText(next: string) { text = next; },
		};
	}

	it('keeps the note whose text the editor holds through an event, and changes with the text of the next one', async () => {
		const f = loadingFixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.titles()).toEqual(['Target']));
		f.view.file = f.target;
		f.workspaceEvents.emit('active-leaf-change', f.leaf);
		await f.settle();
		expect(f.titles()).toEqual(['Target']);
		expect(f.setCenter).toHaveBeenCalledTimes(1);
		// No event follows the text here: an inactive tab gets none of its own.
		f.replaceText('[[Other]]');
		await vi.waitFor(() => expect(f.titles()).toEqual(['Other']));
		expect(f.setCenter).toHaveBeenCalledTimes(2);
		expect(f.setCenter).toHaveBeenLastCalledWith(f.target.path, '[[Other]]');
		f.workspaceEvents.emit('file-open', f.target);
		expect(f.setCenter).toHaveBeenCalledTimes(2);
		f.manager.dispose();
	});

	it('changes with a text that arrives as a document change', async () => {
		const f = loadingFixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.titles()).toEqual(['Target']));
		f.view.file = f.target;
		f.workspaceEvents.emit('layout-change');
		f.setText('[[Other]]');
		const changes = EditorState.create({ doc: '[[Target#Section]]' }).changes({ from: 0, to: 18, insert: '[[Other]]' });
		notifyEditorDocChanged(f.registry, f.view, f.registry.get(f.view)!, changes, 9);
		await vi.waitFor(() => expect(f.titles()).toEqual(['Other']));
		f.manager.dispose();
	});

	it.each([['[[Other]]', ['Other']], ['', []]])('corrects panes turned on before the text "%s" of their note', async (next, expected) => {
		const f = loadingFixture();
		f.texts.set(f.target, next);
		f.texts.set(f.center, '[[Third]]');
		f.files.push(file('Third.md'));
		f.setText('[[Third]]');
		f.view.file = f.target;
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.titles()).toEqual(['Third']));
		f.replaceText(next);
		await vi.waitFor(() => expect(f.titles()).toEqual(expected));
		expect(f.setCenter).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it('keeps the cards of an edited note while Obsidian empties its editor and saves it, then opens the next', async () => {
		const f = loadingFixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.titles()).toEqual(['Target']));
		f.replaceText('', null);
		await f.settle();
		expect(f.titles()).toEqual(['Target']);
		f.view.file = f.target;
		f.workspaceEvents.emit('layout-change');
		await f.settle();
		expect(f.titles()).toEqual(['Target']);
		f.replaceText('[[Other]]');
		await vi.waitFor(() => expect(f.titles()).toEqual(['Other']));
		f.manager.dispose();
	});

	it('keeps reading mode on cache when an editor attaches', async () => {
		const f = fixture();
		const setCenter = vi.spyOn(TriptychModel.prototype, 'setCenter');
		f.caches[f.center.path] = { links: [{ link: 'Target', original: '[[Target]]', position: {
			start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 10, offset: 10 },
		} }] };
		const replace = vi.spyOn(TriptychModel.prototype, 'editorReplaced');
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		const editor = {} as NonNullable<ReturnType<typeof f.registry.get>>;
		f.registry.register(f.view, editor);
		await Promise.resolve();
		expect(replace).not.toHaveBeenCalled();
		expect(setCenter.mock.calls[0]?.[1]).toBeNull();
		expect((setCenter.mock.instances[0] as TriptychModel).snapshot()?.source).toBe('cache');
		f.manager.dispose();
	});

	it('does not publish again when the same editor text attaches', async () => {
		const f = fixture({}, 1100, true);
		const setCenter = vi.spyOn(TriptychModel.prototype, 'setCenter');
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		const model = setCenter.mock.instances[0] as TriptychModel;
		const revision = model.snapshot()?.revision;
		const editor = f.registry.get(f.view)!;
		f.registry.unregister(f.view, editor);
		f.registry.register(f.view, editor);
		await Promise.resolve();
		expect(model.snapshot()?.revision).toBe(revision);
		f.manager.dispose();
	});

	it('opens modified clicks at once beside a same-leaf open in flight, and drops clicks on the old center', async () => {
		const f = fixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async file => {
			await gate;
			f.view.file = file;
			f.workspaceEvents.emit('file-open', file);
		});
		const card = f.contentEl.querySelector<HTMLElement>('.lt-card')!;
		card.click();
		await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
		card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
		card.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
		expect(f.newTab).toHaveBeenCalledTimes(2);
		card.click();
		release();
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).toBeNull());
		await Promise.resolve();
		// The second same-leaf click belonged to the center that was left, so it is dropped.
		expect(f.open).toHaveBeenCalledTimes(1);
		expect(f.view.file).toBe(f.target);
		f.manager.dispose();
	});

	it('completes a right card navigation using only scheduled frame callbacks', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
		await vi.waitFor(() => expect(root.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		frames.run();
		root.querySelector<HTMLElement>('.lt-card')!.click();
		await flushNavigationFrames(frames, root);
		expect(f.view.file).toBe(f.target);
		expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, { active: true, eState: { subpath: '#Section' } });
		expect(root.matches('.is-transitioning')).toBe(false);
		expect(root.querySelector('[inert], .lt-curtain, .lt-ghost')).toBeNull();
		expect(f.scopes.size).toBe(0);
		f.manager.dispose();
	});

	it('scrolls to the clicked second snippet, keeps the panes attached and retains the flash for 1200ms', async () => {
		const f = await backlinkFixture();
		const timer = vi.spyOn(window, 'setTimeout');
		const setScroll = (top: number) => {
			f.left.scrollTop = top;
			f.left.dispatchEvent(new Event('scroll'));
		};
		f.left.dispatchEvent(new WheelEvent('wheel'));
		setScroll(80);
		f.frames.run();
		expect(f.manager.debugStats().sync[0]?.left).toBe('detached');
		f.left.dispatchEvent(new WheelEvent('wheel'));
		f.left.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click();
		await flushNavigationFrames(f.frames, f.root);
		const from = backlinkText.lastIndexOf('[[Center]]');
		expect(f.dispatch).toHaveBeenNthCalledWith(1, { effects: EditorView.scrollIntoView(from, { y: 'center' }) });
		expect(f.dispatch).toHaveBeenNthCalledWith(2, { effects: setAnchorFlash.of({ from, to: backlinkText.length }) });
		expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, { active: true, eState: undefined });
		expect(f.manager.debugStats().sync[0]).toEqual({ left: 'attached', right: 'attached' });
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.focus).toHaveBeenCalledTimes(1);
		expect(f.state().field(anchorFlashField).size).toBe(1);
		expect(timer.mock.calls.filter(([, duration]) => duration === 1200)).toHaveLength(1);
		await vi.waitFor(() => expect(f.state().field(anchorFlashField).size).toBe(0), { timeout: 1700 });
		f.manager.dispose();
	});

	it.each(['animated', 'zero duration', 'reduced motion'])('starts the 1200ms flash clock only on arrival with %s', async motion => {
		let releaseArrival!: () => void;
		const arrival = new Promise<void>(resolve => { releaseArrival = resolve; });
		const animate = vi.fn((_frames: Keyframe[], options: KeyframeAnimationOptions) => {
			let abort!: (error: DOMException) => void;
			const finished = new Promise<void>((resolve, reject) => {
				abort = reject;
				if (options.duration === 231) void arrival.then(resolve);
				else resolve();
			});
			return { finished, cancel: () => abort(new DOMException('Cancelled', 'AbortError')) };
		});
		vi.stubGlobal('matchMedia', () => ({ matches: motion === 'reduced motion' }));
		Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
		try {
			const f = await backlinkFixture({ animationMs: motion === 'zero duration' ? 0 : 420 });
			const timer = vi.spyOn(window, 'setTimeout');
			const flashTimers = () => timer.mock.calls.filter(([, duration]) => duration === 1200);
			f.clickBacklink();
			await flushNavigationFrames(f.frames, f.root, () => f.dispatch.mock.calls.length > 0);
			expect(f.dispatch).toHaveBeenCalledTimes(1);
			expect(f.state().field(anchorFlashField).size).toBe(0);
			expect(flashTimers()).toHaveLength(0);
			if (motion === 'animated') {
				await flushNavigationFrames(f.frames, f.root, () => animate.mock.calls.some(([, options]) => options.duration === 231));
				expect(animate.mock.calls.some(([, options]) => options.duration === 231)).toBe(true);
				expect(f.root.matches('.is-transitioning')).toBe(true);
				expect(f.state().field(anchorFlashField).size).toBe(0);
				expect(flashTimers()).toHaveLength(0);
				releaseArrival();
			} else {
				expect(animate).not.toHaveBeenCalled();
			}
			await flushNavigationFrames(f.frames, f.root);
			expect(f.root.matches('.is-transitioning')).toBe(false);
			expect(f.state().field(anchorFlashField).size).toBe(1);
			expect(flashTimers()).toHaveLength(1);
			expect(f.dispatch.mock.invocationCallOrder[1]).toBeLessThan(f.focus.mock.invocationCallOrder[0]!);
			f.manager.dispose();
		} finally {
			Reflect.deleteProperty(Element.prototype, 'animate');
		}
	});

	it.each(['window migration', 'path change', 'disable', 'editor unregistration', 'document edit', 'document truncation'])
	('discards a pending flash after %s', async reason => {
		const f = await backlinkFixture();
		f.clickBacklink();
		await flushNavigationFrames(f.frames, f.root, () => f.dispatch.mock.calls.length > 0);
		expect(f.dispatch).toHaveBeenCalledTimes(1);
		if (reason === 'window migration') notifyWindowMigrated(f.contentEl);
		if (reason === 'path change') externalOpen(f, f.center);
		if (reason === 'disable') f.manager.toggle(f.leaf);
		if (reason === 'editor unregistration') f.registry.unregister(f.view, f.editor!);
		const from = backlinkText.lastIndexOf('[[Center]]');
		if (reason === 'document edit') f.edit(from + 2, from + 3, 'X');
		if (reason === 'document truncation') f.edit(from + 3, backlinkText.length);
		await flushNavigationFrames(f.frames, f.root);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.state().field(anchorFlashField).size).toBe(0);
		expect(f.dispatch).not.toHaveBeenCalledWith({
			effects: setAnchorFlash.of({ from, to: backlinkText.length }),
		});
		f.manager.dispose();
	});

	it.each(['window migration', 'path change', 'disable', 'editor unregistration', 'disconnected editor'])
	('releases the active flash immediately after %s', async reason => {
		const f = await backlinkFixture();
		const clearTimer = vi.spyOn(window, 'clearTimeout');
		const timer = vi.spyOn(window, 'setTimeout');
		f.clickBacklink();
		await flushNavigationFrames(f.frames, f.root);
		expect(f.state().field(anchorFlashField).size).toBe(1);
		const flashTimer = timer.mock.results[timer.mock.calls.findIndex(([, duration]) => duration === 1200)]?.value;
		expect(flashTimer).toBeDefined();
		f.dispatch.mockClear();
		if (reason === 'window migration') {
			const otherWindow = document.body.createEl('iframe').contentWindow!;
			installObsidianDom(otherWindow);
			Object.assign(otherWindow, { ResizeObserver, requestAnimationFrame, cancelAnimationFrame });
			otherWindow.document.body.append(f.view.containerEl);
			expect(f.scroller.win).toBe(otherWindow);
			notifyWindowMigrated(f.contentEl);
		}
		if (reason === 'path change') externalOpen(f, f.center);
		if (reason === 'disable') f.manager.toggle(f.leaf);
		if (reason === 'disconnected editor') f.scroller.remove();
		if (reason === 'editor unregistration' || reason === 'disconnected editor') f.registry.unregister(f.view, f.editor!);
		await new Promise<void>(resolve => queueMicrotask(resolve));
		expect(clearTimer).toHaveBeenCalledWith(flashTimer);
		if (reason === 'disconnected editor') {
			expect(f.dispatch).not.toHaveBeenCalled();
		} else {
			expect(f.dispatch).toHaveBeenCalledWith({ effects: setAnchorFlash.of(null) });
			expect(f.state().field(anchorFlashField).size).toBe(0);
		}
		f.manager.dispose();
	});

	it.each([false, true])('centers a deep backlink through the public Editor without CodeMirror (stale: %s)', async staleOffset => {
		const f = await backlinkFixture({ staleOffset });
		f.registry.unregister(f.view, f.editor!);
		f.clickBacklink();
		await flushNavigationFrames(f.frames, f.root);
		expect(f.scrollIntoView).toHaveBeenCalledExactlyOnceWith({
			from: { line: 2, ch: staleOffset ? 0 : 5 },
			to: { line: 2, ch: staleOffset ? 0 : 15 },
		}, true);
		expect(f.dispatch).not.toHaveBeenCalled();
		expect(f.state().field(anchorFlashField).size).toBe(0);
		f.manager.dispose();
	});

	it.each([
		{ liveText: 'Changed\n\nDeep [[Other!]]', staleOffset: false },
		{ liveText: backlinkText, staleOffset: true },
	])('scrolls only to the cached line when the original range is stale ($staleOffset)', async options => {
		const f = await backlinkFixture(options);
		f.left.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click();
		await flushNavigationFrames(f.frames, f.root);
		expect(f.dispatch).toHaveBeenCalledExactlyOnceWith({
			effects: EditorView.scrollIntoView(f.state().doc.line(3).from, { y: 'center' }),
		});
		expect(f.state().field(anchorFlashField).size).toBe(0);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		f.manager.dispose();
	});

	it.each([false, true])('scrolls reading mode with applyScroll, including properties (%s)', async property => {
		const f = await backlinkFixture({ source: false, property });
		const snippets = f.left.querySelectorAll<HTMLElement>('.lt-snippet');
		snippets[snippets.length - 1]!.click();
		await flushNavigationFrames(f.frames, f.root);
		expect(f.restore).toHaveBeenCalledExactlyOnceWith(property ? 0 : 2);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.focus).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('scrolls the source-mode properties area to the top', async () => {
		const f = await backlinkFixture({ property: true });
		f.left.querySelector<HTMLElement>('.lt-snippet')!.click();
		await flushNavigationFrames(f.frames, f.root);
		expect(f.scrollTo).toHaveBeenCalledExactlyOnceWith(null, 0);
		expect(f.dispatch).not.toHaveBeenCalled();
		expect(f.focus).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it('uses a placement already written while openFile is still pending', async () => {
		const f = await backlinkFixture({ source: false });
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async file => { await open(file); await gate; });
		f.left.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click();
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		f.frames.run();
		expect(f.restore).not.toHaveBeenCalled();
		release();
		// No new frame runs between openFile resolution and destination scrolling.
		await vi.waitFor(() => expect(f.restore).toHaveBeenCalledExactlyOnceWith(2));
		await flushNavigationFrames(f.frames, f.root);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		f.manager.dispose();
	});

	it('releases the transition when the settling frame throws', async () => {
		const f = await backlinkFixture();
		const nativeEditor = f.registry.get(f.view)!;
		const error = new Error('Frame read failed');
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		const placed = f.dispatch.getMockImplementation()!;
		f.dispatch.mockImplementationOnce(spec => {
			placed(spec);
			nativeEditor.lineBlockAtHeight = () => { throw error; };
		});
		f.left.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click();
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		f.frames.run();
		await vi.waitFor(() => expect(f.dispatch).toHaveBeenCalledTimes(1));
		f.frames.run();
		expect(report).toHaveBeenCalledWith(error);
		expect(f.root.matches('.is-transitioning')).toBe(true);
		await vi.waitFor(() => expect(f.root.matches('.is-transitioning')).toBe(false));
		expect(f.scopes.size).toBe(0);
		f.manager.dispose();
	});

	it.each(['reject', 'non-Markdown'])('clears the transition without destination scroll after %s', async kind => {
		const f = await backlinkFixture({ source: false });
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		const error = new Error('Opening failed');
		f.open.mockImplementationOnce(async file => {
			if (kind === 'reject') {
				f.view.file = file;
				throw error;
			}
			Object.assign(f.leaf, { view: {} });
		});
		f.left.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click();
		await vi.waitFor(() => expect(f.root.matches('.is-transitioning')).toBe(false));
		expect(f.restore).not.toHaveBeenCalledWith(2);
		expect(f.focus).not.toHaveBeenCalled();
		expect(f.scopes.size).toBe(0);
		if (kind === 'reject') expect(report).toHaveBeenCalledExactlyOnceWith(error);
		f.manager.dispose();
	});

	it('keeps an unchanged refresh, drops Enter repeats and cancels a different external path', async () => {
		const f = await backlinkFixture({ source: false });
		f.open.mockImplementationOnce(() => new Promise(() => {}));
		const card = f.left.querySelector<HTMLElement>('.lt-card')!;
		card.focus();
		const enter = () => card.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
		enter();
		enter();
		expect(document.activeElement).toBe(document.body);
		expect(f.left.closest('.lt-pane')?.hasAttribute('inert')).toBe(true);
		f.workspaceEvents.emit('layout-change');
		expect(f.root.matches('.is-transitioning')).toBe(true);
		await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
		f.view.file = file('Elsewhere.md');
		f.workspaceEvents.emit('file-open', f.view.file);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.left.closest('.lt-pane')?.hasAttribute('inert')).toBe(false);
		expect(f.scopes.size).toBe(0);
		expect(f.restore).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('drops a second same-tab request and finishes the first backlink arrival', async () => {
		const f = await backlinkFixture();
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async file => { await gate; await open(file); });
		const listenerCount = f.workspaceEvents.count('active-leaf-change');
		f.clickBacklink();
		await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
		f.left.querySelector<HTMLElement>('.lt-card')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		expect(f.root.matches('.is-transitioning')).toBe(true);
		release();
		await flushNavigationFrames(f.frames, f.root);
		expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, { active: true, eState: undefined });
		expect(f.view.file).toBe(f.target);
		const effects = f.dispatch.mock.calls.flatMap(([spec]) => spec.effects);
		expect(effects).toContainEqual(EditorView.scrollIntoView(backlinkText.lastIndexOf('[[Center]]'), { y: 'center' }));
		expect(f.focus).toHaveBeenCalledTimes(1);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.root.querySelector('[inert], .lt-curtain, .lt-ghost')).toBeNull();
		expect(f.scopes.size).toBe(0);
		expect(f.workspaceEvents.count('active-leaf-change')).toBe(listenerCount);
		f.manager.dispose();
	});

	it.each(['source to preview', 'source to preview with a new fit', 'source to preview with a too narrow fit', 'preview to source',
		'window migration', 'window migration with a new fit'])('cancels a transition during %s', async reason => {
		const f = await backlinkFixture({ source: reason !== 'preview to source' });
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async file => { await gate; await open(file); });
		const listenerCount = f.workspaceEvents.count('active-leaf-change');
		f.clickBacklink();
		await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
		expect(f.root.matches('.is-transitioning')).toBe(true);
		// The reading view's padding or the new window's width changes the fit, which alone only finishes visuals.
		if (reason.endsWith('with a new fit')) {
			if (reason.startsWith('window')) f.setWidth(900);
			else f.contentEl.setCssProps({ 'padding-left': '100px' });
		}
		// The reading view's padding leaves no room for the panes: they come down with the mode change.
		if (reason.endsWith('too narrow fit')) f.contentEl.setCssProps({ 'padding-left': '500px' });
		if (reason.startsWith('window migration')) {
			notifyWindowMigrated(f.contentEl);
		} else {
			vi.spyOn(f.view, 'getMode').mockReturnValue(reason.startsWith('source to preview') ? 'preview' : 'source');
			f.workspaceEvents.emit('layout-change');
		}
		if (reason.endsWith('with a new fit')) expect(f.contentEl.style.getPropertyValue('--lt-left-w')).not.toBe('300px');
		if (reason.endsWith('too narrow fit')) expect(f.manager.isMounted(f.leaf)).toBe(false);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.root.querySelector('[inert], .lt-curtain, .lt-ghost')).toBeNull();
		expect(f.scopes.size).toBe(0);
		expect(f.workspaceEvents.count('active-leaf-change')).toBe(listenerCount);
		release();
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		await flushNavigationFrames(f.frames, f.root);
		expect(f.focus).not.toHaveBeenCalled();
		expect(f.dispatch).not.toHaveBeenCalled();
		expect(f.restore).not.toHaveBeenCalledWith(2);
		f.manager.dispose();
	});

	it.each([NaN, Infinity])('settles reading mode after two stable frames when getScroll returns %s', async position => {
		const f = await backlinkFixture({ source: false });
		const read = vi.spyOn(TriptychFrame.prototype, 'read');
		vi.spyOn(f.view.previewMode, 'getScroll').mockReturnValue(position);
		f.clickBacklink();
		await flushNavigationFrames(f.frames, f.root, () => f.restore.mock.calls.length > 0);
		expect(f.restore).toHaveBeenCalledExactlyOnceWith(2);
		// The run's waits take a few promise steps after a frame; they count frames, not steps.
		const steps = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
		f.frames.run();
		await steps();
		expect(f.root.matches('.is-transitioning')).toBe(true);
		f.frames.run();
		await steps();
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(read.mock.lastCall?.[5]).toBe(0);
		f.manager.dispose();
	});

	it('drops the scope on tab change and opens with active false when the queued open runs', async () => {
		const f = await backlinkFixture({ source: false });
		f.left.querySelector<HTMLElement>('.lt-card')!.click();
		expect(f.scopes.size).toBe(1);
		f.workspace.activeLeaf = null;
		f.workspaceEvents.emit('active-leaf-change', null);
		expect(f.scopes.size).toBe(0);
		await flushNavigationFrames(f.frames, f.root);
		expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, { active: false, eState: undefined });
		expect(f.root.matches('.is-transitioning')).toBe(false);
		f.manager.dispose();
	});

	it('cancels on disable and releases the transition listener and scope', async () => {
		const f = await backlinkFixture({ source: false });
		const listenerCount = f.workspaceEvents.count('active-leaf-change');
		f.open.mockImplementationOnce(() => new Promise(() => {}));
		f.left.querySelector<HTMLElement>('.lt-card')!.click();
		await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
		expect(f.workspaceEvents.count('active-leaf-change')).toBe(listenerCount + 1);
		f.manager.toggle(f.leaf);
		expect(f.scopes.size).toBe(0);
		expect(f.workspaceEvents.count('active-leaf-change')).toBe(listenerCount);
		expect(f.root.querySelector('[inert], .lt-curtain, .lt-ghost')).toBeNull();
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(f.restore).not.toHaveBeenCalledWith(2);
		f.manager.dispose();
	});

	it('turns off an enabled tab that now shows another view and offers resync only when mounted', async () => {
		const f = fixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		Object.assign(f.leaf, { view: {} });
		f.workspaceEvents.emit('layout-change');
		expect(f.manager.isEnabled(f.leaf)).toBe(true);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		expect(f.manager.canToggle(f.leaf)).toBe(true);
		f.manager.toggle(f.leaf);
		expect(f.manager.isEnabled(f.leaf)).toBe(false);
		expect(f.manager.canToggle(f.leaf)).toBe(false);
		f.manager.dispose();
	});

	it('listens for vault creations only after the layout is ready', () => {
		const f = fixture({}, 1100, false, false);
		expect(f.vaultEvents.has('create')).toBe(false);
		expect(f.vaultEvents.has('delete')).toBe(true);
		f.ready();
		expect(f.vaultEvents.has('create')).toBe(true);
		f.manager.dispose();
	});

	it('waits at narrow or invalid widths, warns once and cleans up on leaf closure', async () => {
		const f = fixture({}, 650, true);
		f.manager.toggle(f.leaf);
		expect(f.manager.debugStats()).toMatchObject({ controllers: 1, mounted: 0, observers: 1 });
		expect(notice).toHaveBeenCalledTimes(1);
		f.resize(1020, true);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(f.contentEl.hasAttribute('style')).toBe(false);
		expect(notice).toHaveBeenCalledTimes(1);
		f.resize(1100);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		f.leaves.pop();
		f.workspaceEvents.emit('layout-change');
		expect(f.manager.debugStats()).toMatchObject({ controllers: 0, mounted: 0, observers: 0 });
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(f.header.children).toHaveLength(0);
		expect(f.disconnect).toHaveBeenCalled();
		f.manager.dispose();
	});

	it('refreshes renamed centers and waits after a center file is deleted', async () => {
		const f = fixture();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		const root = f.contentEl.querySelector('.lt-root');
		const oldPath = f.center.path;
		f.center.path = 'Renamed.md';
		f.vaultEvents.emit('rename', f.center, oldPath);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card-title')?.textContent).toBe('Target'));
		expect(f.contentEl.querySelector('.lt-root')).toBe(root);
		expect(f.read.mock.calls.filter(([file]) => file === f.center)).toHaveLength(2);
		f.vaultEvents.emit('delete', f.center);
		f.workspaceEvents.emit('file-open', null);
		expect(f.manager.isEnabled(f.leaf)).toBe(true);
		expect(f.manager.debugStats().mounted).toBe(0);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.dispose();
	});

	it('remeasures both card lists on css-change and skips remeasure when width verification fails', () => {
		const valid = fixture({}, 1100, true);
		Object.assign(valid.registry.get(valid.view)!, {
			viewport: { from: 0, to: 18 },
			defaultLineHeight: 20,
			lineBlockAt: () => ({ top: 0, bottom: 20 }),
			lineBlockAtHeight: () => ({ top: 0, bottom: 20 }),
			coordsAtPos: () => ({ left: 500, right: 501, top: 0, bottom: 20 }),
		});
		const frames = scheduledFrames();
		valid.manager.toggle(valid.leaf);
		expect(valid.manager.isMounted(valid.leaf)).toBe(true);
		frames.run();
		expect(frames.pending).toBe(false);
		const remeasure = vi.spyOn(CardList.prototype, 'remeasure');
		valid.workspaceEvents.emit('css-change');
		expect(remeasure).toHaveBeenCalledTimes(2);
		expect(new Set(remeasure.mock.contexts).size).toBe(2);
		expect(frames.pending).toBe(true);
		valid.manager.dispose();

		remeasure.mockClear();
		const invalid = fixture({}, 1100, true);
		invalid.manager.toggle(invalid.leaf);
		expect(invalid.manager.isMounted(invalid.leaf)).toBe(true);
		vi.spyOn(invalid.scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 500));
		invalid.contentEl.setCssProps({ 'padding-left': '100px' });
		invalid.workspaceEvents.emit('css-change');
		expect(invalid.manager.isMounted(invalid.leaf)).toBe(false);
		expect(remeasure).not.toHaveBeenCalled();
		invalid.manager.dispose();
	});

	it('realigns the curve endpoint on the first animation frame after a card ResizeObserver callback without extra input', async () => {
		const f = fixture({ syncScroll: false }, 1100, true);
		const observers: Array<{
			observed: Set<Element>;
			notify: (entries: Array<{ target: Element; borderBoxSize?: Array<{ blockSize: number }> }>) => void;
		}> = [];
		vi.stubGlobal('ResizeObserver', class {
			observed = new Set<Element>();
			observe = vi.fn((el: Element) => { this.observed.add(el); });
			unobserve = vi.fn((el: Element) => { this.observed.delete(el); });
			disconnect = vi.fn(() => { this.observed.clear(); });
			constructor(callback: (entries: Array<{ target: Element; borderBoxSize?: Array<{ blockSize: number }> }>, observer: ResizeObserver) => void) {
				observers.push({
					observed: this.observed,
					notify: entries => callback(entries, this as unknown as ResizeObserver),
				});
			}
		});
		const editor = f.registry.get(f.view)!;
		const note = '[[Target#Section]]';
		Object.assign(editor, {
			state: { doc: { length: note.length } },
			viewport: { from: 0, to: note.length },
			defaultLineHeight: 20,
			lineBlockAt: () => ({ top: 20, bottom: 40 }),
			lineBlockAtHeight: () => ({ top: 0, bottom: 20 }),
			coordsAtPos: () => ({ left: 500, right: 501, top: 20, bottom: 40 }),
			dispatch: vi.fn(),
		});
		Object.assign(f.view, { editor: { getValue: () => note } });
		Object.defineProperties(f.scroller, { clientHeight: { value: 500 }, scrollHeight: { value: 500 } });
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
		const right = root.querySelector<HTMLElement>('.lt-pane-right .lt-pane-scroller')!;
		Object.defineProperties(right, { clientHeight: { value: 200 }, scrollHeight: { value: 200 } });
		vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 500));
		vi.spyOn(right, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 0, 280, 200));
		vi.spyOn(right.querySelector<HTMLElement>('.lt-track')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 0, 280, 200));
		await vi.waitFor(() => expect(right.querySelectorAll('.lt-card')).toHaveLength(1));
		const cardEl = right.querySelector<HTMLElement>('.lt-card')!;
		const headEl = cardEl.querySelector<HTMLElement>('.lt-card-head')!;
		let headOffsetTop = 6;
		Object.defineProperty(headEl, 'offsetTop', { configurable: true, get: () => headOffsetTop });
		Object.defineProperty(cardEl, 'clientTop', { configurable: true, get: () => 2 });
		vi.spyOn(cardEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(818, 0, 260, 48));
		vi.spyOn(headEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(818, 8, 260, 20));
		frames.run();
		expect(frames.pending).toBe(false);
		// Initial headOffset = 6 + 2 + 20 / 2 = 18; desired top = max(0, 20 - 18) = 2; headY = 0 + 2 - 0 + 18 = 20.
		expect(root.querySelector('path.lt-edge')?.getAttribute('d')).toBe('M 500 30 C 659 30 659 20 818 20');

		headOffsetTop = 20;
		const headObserver = observers.find(observer => observer.observed.has(headEl));
		expect(headObserver).toBeDefined();
		headObserver!.notify([{ target: headEl, borderBoxSize: [{ blockSize: 28 }] }]);
		expect(frames.pending).toBe(true);
		frames.run();
		// New headOffset = 20 + 2 + 28 / 2 = 36; desired top = max(0, 20 - 36) = 0; headY = 0 + 0 - 0 + 36 = 36.
		expect(root.querySelector('path.lt-edge')?.getAttribute('d')).toBe('M 500 30 C 659 30 659 36 818 36');
		f.manager.dispose();
	});
});

function motionClock() {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	type Effect = { el: Element; frames: Keyframe[]; duration: number };
	const active = new Set<Effect>();
	let stalled = false;
	const animate = vi.fn(function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
		const effect = { el: this, frames, duration: Number(options.duration) };
		active.add(effect);
		let finish!: () => void;
		let abort!: (error: DOMException) => void;
		const finished = new Promise<void>((resolve, reject) => { finish = resolve; abort = reject; });
		const timer = stalled ? undefined : window.setTimeout(finish, effect.duration);
		return {
			finished,
			cancel() {
				window.clearTimeout(timer);
				active.delete(effect);
				abort(new DOMException('Cancelled', 'AbortError'));
			},
		};
	});
	Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true });
	return {
		active, animate,
		stall: () => { stalled = true; },
		framesFor: (el: Element | null) => [...active].filter(effect => effect.el === el).at(-1)?.frames,
		advance: (ms = 0) => vi.advanceTimersByTimeAsync(ms),
	};
}

/** Opens a note like Obsidian: the file, then its text in a new editor state, then the event. */
function externalOpen(f: ReturnType<typeof fixture>, target: TFile) {
	f.view.file = target;
	const editor = f.registry.get(f.view);
	if (editor) {
		f.registry.unregister(f.view, editor);
		f.registry.register(f.view, editor);
	}
	f.workspaceEvents.emit('file-open', target);
}

function controllerOf(f: ReturnType<typeof fixture>): TriptychController {
	return (Reflect.get(f.manager, 'controllers') as Map<WorkspaceLeaf, TriptychController>).get(f.leaf)!;
}

function mountedMotion(f: ReturnType<typeof fixture>): unknown {
	const controllers = Reflect.get(f.manager, 'controllers') as Map<WorkspaceLeaf, TriptychController>;
	return Reflect.get(controllers.get(f.leaf)!, 'motion');
}

describe('WP5a pane fit', () => {
	function widths(f: ReturnType<typeof fixture>) {
		return ['--lt-left-w', '--lt-right-w'].map(key => f.contentEl.style.getPropertyValue(key));
	}

	it('fits full, shrunk, single, none and full on resize and warns once', () => {
		const f = fixture({ animationMs: 0 }, 1100, true);
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root');
		expect(root).not.toBeNull();
		expect(widths(f)).toEqual(['300px', '300px']);
		f.resize(986);
		expect(widths(f)).toEqual(['283px', '283px']);
		f.resize(700);
		expect(widths(f)).toEqual(['248px', '32px']);
		expect(root?.querySelector('.is-rail')?.classList.contains('lt-pane-right')).toBe(true);
		expect(f.manager.debugStats().observers).toBe(2);
		f.resize(651);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(widths(f)).toEqual(['', '']);
		f.resize(650);
		expect(notice).toHaveBeenCalledExactlyOnceWith('This tab is too narrow for Link Triptych. Widen it to show the side panes.');
		f.resize(1100);
		expect(f.contentEl.querySelector('.lt-root')).not.toBe(root);
		expect(f.contentEl.querySelector('.is-rail')).toBeNull();
		expect(widths(f)).toEqual(['300px', '300px']);
		f.manager.dispose();
	});

	it('fits on the window resize event before the observer reports and stops listening when turned off', () => {
		const f = fixture({ animationMs: 0 }, 1100, true);
		f.manager.toggle(f.leaf);
		const remove = vi.spyOn(window, 'removeEventListener');
		const set = vi.spyOn(HostOverlay.prototype, 'setFit');
		f.setWidth(700);
		window.dispatchEvent(new Event('resize'));
		expect(widths(f)).toEqual(['248px', '32px']);
		f.resize(700);
		expect(widths(f)).toEqual(['248px', '32px']);
		// The observer's report of the same width does not fit again.
		expect(set).toHaveBeenCalledTimes(1);
		f.manager.toggle(f.leaf);
		expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
		f.setWidth(1100);
		window.dispatchEvent(new Event('resize'));
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(widths(f)).toEqual(['', '']);
		f.manager.dispose();
	});

	it('rejects a preview host whose clientWidth grows when fitted padding is written', () => {
		const f = fixture();
		f.changeWidthWithPadding();
		f.manager.toggle(f.leaf);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(f.contentEl.clientWidth).toBe(1100);
		expect(f.contentEl.hasAttribute('style')).toBe(false);
		expect(notice).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it('warns before the source editor registers and mounts its rail once the editor is ready', async () => {
		const f = fixture({ animationMs: 0 }, 650, true);
		const editor = f.registry.get(f.view)!;
		f.registry.unregister(f.view, editor);
		f.manager.toggle(f.leaf);
		expect(notice).toHaveBeenCalledTimes(1);
		f.resize(700);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		f.registry.register(f.view, editor);
		await Promise.resolve();
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		expect(f.contentEl.querySelector('.lt-pane-right.is-rail')).not.toBeNull();
		expect(notice).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it('does not write or verify a width of zero or an identical fit', () => {
		const f = fixture({ animationMs: 0 }, 0, true);
		const set = vi.spyOn(HostOverlay.prototype, 'setFit');
		const verify = vi.spyOn(HostOverlay.prototype, 'matchesFit');
		f.manager.toggle(f.leaf);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.resize(1100);
		expect(set).toHaveBeenCalledTimes(1);
		verify.mockClear();
		f.resize(1150);
		f.resize(0);
		f.workspaceEvents.emit('css-change');
		expect(set).toHaveBeenCalledTimes(1);
		expect(verify).not.toHaveBeenCalled();
		expect(widths(f)).toEqual(['300px', '300px']);
		expect(notice).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('reuses fitting for width settings, native mode padding, CSS and window migration', () => {
		const f = fixture({ animationMs: 0 });
		f.manager.toggle(f.leaf);
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, animationMs: 0, leftWidth: 400 });
		expect(widths(f)).toEqual(['386px', '293px']);
		f.contentEl.setCssProps({ 'padding-left': '100px' });
		f.workspaceEvents.emit('css-change');
		expect(widths(f)).toEqual(['320px', '260px']);
		vi.spyOn(f.view, 'getMode').mockReturnValue('source');
		Object.assign(f.view, { editor: { getValue: () => '' } });
		f.contentEl.setCssProps({ 'padding-left': '200px' });
		f.workspaceEvents.emit('layout-change');
		expect(widths(f)).toEqual(['253px', '226px']);
		f.setWidth(900);
		notifyWindowMigrated(f.contentEl);
		expect(widths(f)).toEqual(['248px', '32px']);
		expect(f.contentEl.querySelector('.lt-pane-right.is-rail')).not.toBeNull();
		f.manager.dispose();
	});

	it('swaps rails by click, preserves preview position and focuses the first published card', async () => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const right = f.contentEl.querySelector<HTMLElement>('.lt-pane-right')!;
		const rail = right.querySelector<HTMLButtonElement>('.lt-pane-rail')!;
		expect(rail.getAttribute('aria-expanded')).toBe('false');
		expect(rail.getAttribute('aria-label')).toBe('Show outlinks');
		expect(rail.title).toBe('Show outlinks');
		expect(rail.querySelector('.lt-pane-rail-title')?.textContent).toBe('Outlinks');
		await vi.waitFor(() => expect(rail.querySelector('.lt-pane-rail-count')?.textContent).toBe('1'));
		expect(rail.querySelector('.lt-pane-rail-count')?.textContent).toBe(right.querySelector('.lt-pane-count')?.textContent);
		const scroller = right.querySelector<HTMLElement>('.lt-pane-scroller')!;
		Object.defineProperty(scroller, 'clientHeight', { value: 80 });
		rail.focus();
		f.restore.mockClear();
		rail.click();
		expect(f.restore).toHaveBeenCalledExactlyOnceWith(15);
		expect(widths(f)).toEqual(['32px', '248px']);
		expect(right.classList.contains('is-unfolding')).toBe(true);
		expect(document.activeElement).toBe(rail);
		frames.run();
		expect(right.classList.contains('is-unfolding')).toBe(false);
		expect(document.activeElement).toBe(right.querySelector('.lt-card'));
		const leftRail = f.contentEl.querySelector<HTMLButtonElement>('.lt-pane-left.is-rail .lt-pane-rail')!;
		leftRail.focus();
		leftRail.click();
		frames.run();
		expect(widths(f)).toEqual(['248px', '32px']);
		expect(document.activeElement).toBe(f.contentEl.querySelector('.lt-pane-left .lt-pane-scroller'));
		f.manager.toggle(f.leaf);
		f.manager.toggle(f.leaf);
		expect(f.contentEl.querySelector('.lt-pane-right.is-rail')).not.toBeNull();
		f.manager.dispose();
	});

	it.each(['tab', 'view', 'window', 'generation', 'close'])('drops pending rail focus on %s', async reason => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const rail = f.contentEl.querySelector<HTMLButtonElement>('.lt-pane-right .lt-pane-rail')!;
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-card')).not.toBeNull());
		const focus = vi.spyOn(f.contentEl.querySelector<HTMLElement>('.lt-pane-right .lt-pane-scroller')!, 'focus');
		rail.focus();
		rail.click();
		if (reason === 'tab') {
			f.workspace.activeLeaf = null;
			f.workspaceEvents.emit('active-leaf-change', null);
			f.workspace.activeLeaf = f.leaf;
			f.workspaceEvents.emit('active-leaf-change', f.leaf);
		} else if (reason === 'view') {
			Object.assign(f.leaf, { view: { containerEl: f.view.containerEl } });
			f.workspaceEvents.emit('layout-change');
		} else if (reason === 'window') notifyWindowMigrated(f.contentEl);
		else if (reason === 'generation') externalOpen(f, f.target);
		else {
			f.leaves.pop();
			f.workspaceEvents.emit('layout-change');
		}
		if (frames.pending) frames.run();
		expect(focus).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('keeps a CSS padding change pending until the hidden tab has width again', () => {
		const f = fixture({ animationMs: 0 });
		f.manager.toggle(f.leaf);
		f.resize(0);
		f.contentEl.setCssProps({ 'padding-right': '150px' });
		f.workspaceEvents.emit('css-change');
		expect(widths(f)).toEqual(['300px', '300px']);
		f.resize(1100);
		expect(widths(f)).toEqual(['265px', '265px']);
		f.manager.dispose();
	});

	it('drops hover emphasis and hands focus to the center when the hovered card folds', async () => {
		const f = await backlinkFixture();
		const card = f.root.querySelector<HTMLElement>('.lt-card-right')!;
		card.focus();
		card.dispatchEvent(new Event('pointerenter'));
		await Promise.resolve();
		f.frames.run();
		expect(f.root.classList.contains('has-hover')).toBe(true);
		expect(highlightedRanges(f.state())).not.toHaveLength(0);
		f.resize(700);
		await Promise.resolve();
		f.frames.run();
		expect(f.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(f.leaf, { focus: true });
		expect(document.activeElement).toBe(document.body);
		expect(f.root.classList.contains('has-hover')).toBe(false);
		expect(highlightedRanges(f.state())).toEqual([]);
		f.manager.dispose();
	});

	it('restores the center from the last fitted frame when the editor measured the unfitted width first', async () => {
		const { f, dispatch, centerScroll, editor, heads, setBlock } = await linedFixture();
		centerScroll(300);
		// The editor measured the unfitted width first: another line is under the top edge now.
		setBlock({ from: 9, top: 320 });
		f.setWidth(700);
		// A frame between the window resize and its fit sees the unfitted width and keeps the old position.
		centerScroll(320);
		dispatch.mockClear();
		f.resize(700);
		expect(heads()).toEqual([[1, -10]]);
		// Another document: the kept position no longer applies, so the line under the top edge now is used.
		Object.assign(editor, { state: { doc: { length: 3 } } });
		dispatch.mockClear();
		f.resize(1100);
		expect(heads()).toEqual([[9, 0]]);
		f.manager.dispose();
	});

	it('drops the kept center anchor while the panes are unmounted', async () => {
		const { f, dispatch, centerScroll, heads, setBlock } = await linedFixture();
		centerScroll(300);
		f.resize(640);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		// The center scrolls while no frame runs.
		f.scroller.scrollTop = 600;
		setBlock({ from: 9, top: 600 });
		f.resize(1100);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-root')).not.toBeNull());
		dispatch.mockClear();
		f.resize(700);
		expect(heads()).toEqual([[9, 0]]);
		f.manager.dispose();
	});

	async function linedFixture() {
		const scrolling = await scrollingFixture();
		const editor = scrolling.f.registry.get(scrolling.f.view)!;
		let block = { from: 1, top: 290, bottom: 310, type: BlockType.Text };
		Object.defineProperty(editor, 'viewportLineBlocks', { get: () => [block] });
		// The caret of the kept line starts at its top, near the center's left edge at any fit; other
		// positions keep the fixture's anchor geometry.
		const { coordsAtPos } = scrolling;
		Object.assign(editor, { coordsAtPos: (pos: number) => pos === block.from
			? new DOMRect(10, block.top - scrolling.f.scroller.scrollTop, 1, 20) : coordsAtPos(pos) });
		const heads = () => (scrolling.dispatch.mock.calls as Array<[{ effects?: StateEffect<{ range: { head: number }; yMargin: number }> }]>)
			.flatMap(([spec]) => spec.effects ? [[spec.effects.value.range.head, spec.effects.value.yMargin]] : []);
		return { ...scrolling, editor, heads, setBlock(next: { from: number; top: number }) { block = { ...next, bottom: next.top + 20, type: BlockType.Text }; } };
	}

	/** A pending measurement has the unfitted width: it may run only once the fit and its restore are in. */
	function expectMeasuredAfter(flush: Mock, restore: Mock) {
		expect(restore).toHaveBeenCalled();
		expect(flush).toHaveBeenCalled();
		expect(Math.min(...flush.mock.invocationCallOrder)).toBeGreaterThan(restore.mock.invocationCallOrder[0]!);
	}

	it('reads the caret on a CSS change but not in a resize, where a pending measurement has the unfitted width', async () => {
		const { f, dispatch, editor, heads, setBlock } = await linedFixture();
		setBlock({ from: 9, top: 0 });
		// The caret starts 6px below the line box.
		Object.assign(editor, { coordsAtPos: (pos: number) => pos === 9 ? new DOMRect(10, 6, 1, 20) : null });
		const flush = vi.spyOn(editor, 'lineBlockAtHeight');
		f.contentEl.setCssProps({ 'padding-left': '40px' });
		dispatch.mockClear();
		f.workspaceEvents.emit('css-change');
		expect(heads()).toEqual([[9, 6]]);
		f.resize(640);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		flush.mockClear();
		dispatch.mockClear();
		f.resize(1100);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-root')).not.toBeNull());
		expectMeasuredAfter(flush, dispatch);
		expect(heads()).toEqual([[9, 0]]);
		f.manager.dispose();
	});

	it.each(['resize', 'window migration'] as const)('drops the kept center for center input after it, whose scroll is not reported yet: %s', async change => {
		const { f, dispatch, centerScroll, centerWheel, heads, setBlock, now } = await linedFixture();
		centerScroll(300);
		now.mockReturnValue(1200);
		centerWheel();
		f.scroller.scrollTop = 600;
		setBlock({ from: 9, top: 590 });
		dispatch.mockClear();
		if (change === 'resize') {
			f.setWidth(900);
			window.dispatchEvent(new Event('resize'));
		} else notifyWindowMigrated(f.contentEl);
		expect(heads()).toEqual([[9, -10]]);
		f.manager.dispose();
	});

	it.each(['applied', 'not applied yet'] as const)('puts a chip move to its link back after a resize before the next frame: move %s', async applied => {
		const { f, right, dispatch, centerScroll, heads, setBlock } = await linedFixture();
		centerScroll(300);
		dispatch.mockClear();
		right.querySelector<HTMLButtonElement>('.lt-card:last-child .lt-chip')!.click();
		const move = heads();
		expect(move).toHaveLength(1);
		// The editor applies the move at its next measurement; a restore dispatched first would replace it.
		if (applied === 'applied') {
			f.scroller.scrollTop = 600;
			setBlock({ from: 9, top: 590 });
		}
		dispatch.mockClear();
		f.setWidth(900);
		window.dispatchEvent(new Event('resize'));
		expect(heads()).toEqual(move);
		// The next frame reads the center again and keeps that instead.
		f.scroller.scrollTop = 600;
		setBlock({ from: 9, top: 590 });
		centerScroll(600);
		dispatch.mockClear();
		f.setWidth(1100);
		window.dispatchEvent(new Event('resize'));
		expect(heads()).toEqual([[9, -10]]);
		f.manager.dispose();
	});

	it('keeps a chip move through a resize before the next frame after center input that came before it', async () => {
		const { f, right, dispatch, centerScroll, centerWheel, heads, now } = await linedFixture();
		centerScroll(300);
		// Input on the center whose scroll the plugin has not seen, then the chip, which moves the center on purpose.
		now.mockReturnValue(1200);
		centerWheel();
		now.mockReturnValue(1500);
		dispatch.mockClear();
		right.querySelector<HTMLButtonElement>('.lt-card:last-child .lt-chip')!.click();
		const move = heads();
		expect(move).toHaveLength(1);
		dispatch.mockClear();
		f.setWidth(900);
		window.dispatchEvent(new Event('resize'));
		expect(heads()).toEqual(move);
		f.manager.dispose();
	});

	it.each(['no input', 'center input in the new window'] as const)('keeps a chip move that a window migration sent again through a resize before the next frame: %s', async input => {
		const { f, right, dispatch, centerScroll, centerWheel, heads, setBlock, now } = await linedFixture();
		centerScroll(300);
		dispatch.mockClear();
		right.querySelector<HTMLButtonElement>('.lt-card:last-child .lt-chip')!.click();
		const move = heads();
		expect(move).toHaveLength(1);
		notifyWindowMigrated(f.contentEl);
		expect(heads()).toEqual([...move, ...move]);
		if (input === 'center input in the new window') {
			// The new window's clock may read less than the old one's; its input still counts.
			now.mockReturnValue(5);
			centerWheel();
			f.scroller.scrollTop = 600;
			setBlock({ from: 9, top: 590 });
		}
		// The editor has not measured in the new window yet: a resize sends the move again, unless
		// input there may have moved the center since.
		dispatch.mockClear();
		f.setWidth(900);
		window.dispatchEvent(new Event('resize'));
		expect(heads()).toEqual(input === 'no input' ? move : [[9, -10]]);
		f.manager.dispose();
	});

	it.each(['too narrow', 'without a width'] as const)('keeps no chip move through a window migration that leaves the tab %s', async state => {
		const { f, right, centerScroll, heads } = await linedFixture();
		const controller = (Reflect.get(f.manager, 'controllers') as Map<WorkspaceLeaf, TriptychController>).get(f.leaf)!;
		centerScroll(300);
		right.querySelector<HTMLButtonElement>('.lt-card:last-child .lt-chip')!.click();
		expect(heads()).toHaveLength(1);
		expect(Reflect.get(controller, 'settledCenter')).not.toBeNull();
		// The new window takes the panes down, or shows the tab hidden: no frame keeps the move up to date.
		f.setWidth(state === 'too narrow' ? 650 : 0);
		notifyWindowMigrated(f.contentEl);
		expect(Reflect.get(controller, 'settledCenter')).toBeNull();
		f.manager.dispose();
	});

	it('mounts again on a layout change after a too narrow width without running a pending measurement first', async () => {
		const { f, dispatch, editor, heads, setBlock } = await linedFixture();
		f.resize(640);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		setBlock({ from: 9, top: 0 });
		const flush = vi.spyOn(editor, 'lineBlockAtHeight');
		dispatch.mockClear();
		// A sidebar closes: the layout change comes before the observer reports the width.
		f.setWidth(1100);
		f.workspaceEvents.emit('layout-change');
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-root')).not.toBeNull());
		expectMeasuredAfter(flush, dispatch);
		expect(heads()).toEqual([[9, 0]]);
		f.manager.dispose();
	});

	it('takes the center again after a user scroll that no frame has read yet', async () => {
		const { f, dispatch, centerScroll, centerWheel, editor, heads, setBlock } = await linedFixture();
		centerScroll(300);
		centerWheel();
		f.scroller.scrollTop = 600;
		setBlock({ from: 9, top: 590 });
		f.registry.scrolled(f.view, editor);
		dispatch.mockClear();
		f.resize(700);
		expect(heads()).toEqual([[9, -10]]);
		f.manager.dispose();
	});

	it('drops the kept center while the tab is hidden', async () => {
		const { f, frames, dispatch, centerScroll, heads, setBlock } = await linedFixture();
		centerScroll(300);
		f.resize(0);
		expect(frames.pending).toBe(false);
		// Shown again at another width, after the center moved without a frame.
		f.scroller.scrollTop = 600;
		setBlock({ from: 9, top: 600 });
		dispatch.mockClear();
		f.resize(700);
		expect(heads()).toEqual([[9, 0]]);
		f.manager.dispose();
	});

	it('moves the resize listener and the kept center with a window migration', async () => {
		const { f, dispatch, editor, centerScroll, heads, setBlock } = await linedFixture();
		centerScroll(300);
		const add = vi.spyOn(window, 'addEventListener');
		const remove = vi.spyOn(window, 'removeEventListener');
		f.setWidth(900);
		const flush = vi.spyOn(editor, 'lineBlockAtHeight');
		dispatch.mockClear();
		notifyWindowMigrated(f.contentEl);
		// The new window may have measured the editor at its own width: the last fitted frame's position.
		expectMeasuredAfter(flush, dispatch);
		expect(heads()).toEqual([[1, -10]]);
		expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
		expect(add).toHaveBeenCalledWith('resize', expect.any(Function));
		// The new window's frames keep the center again before its observer reports the width.
		setBlock({ from: 9, top: 590 });
		centerScroll(600);
		// The editor then measures the unfitted width of the next window resize first.
		setBlock({ from: 12, top: 600 });
		dispatch.mockClear();
		f.setWidth(1100);
		window.dispatchEvent(new Event('resize'));
		expect(heads()).toEqual([[9, -10]]);
		f.manager.dispose();
	});

	it('restores the center and verifies the width when new padding keeps the same fit', async () => {
		const { f, dispatch, heads } = await linedFixture();
		const set = vi.spyOn(HostOverlay.prototype, 'setFit');
		f.contentEl.setCssProps({ 'padding-left': '40px' });
		dispatch.mockClear();
		f.workspaceEvents.emit('css-change');
		expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'full' }));
		expect(heads()).toEqual([[1, 290]]);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		f.manager.dispose();
	});

	it('rejects a same-fit CSS change that leaves the editor at the wrong width', () => {
		const f = fixture({}, 1100, true);
		f.manager.toggle(f.leaf);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		vi.spyOn(f.scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 500));
		f.workspaceEvents.emit('css-change');
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		f.manager.dispose();
	});

	it('dispatches no center position for a mount that a too narrow width refuses', () => {
		const f = fixture({}, 650, true);
		const editor = f.registry.get(f.view)!;
		const dispatch = vi.fn();
		Object.assign(editor, { scrollSnapshot: () => EditorView.scrollIntoView(0), dispatch });
		f.manager.toggle(f.leaf);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		expect(dispatch).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it.each(['moves into the opened pane', 'moves into the opened pane after the hidden rail dropped it', 'stays where the user put it'])('hands rail focus over on a widening resize: focus %s', async outcome => {
		const f = fixture({ animationMs: 0 }, 700);
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-pane-right .lt-card')).not.toBeNull());
		frames.run();
		const rail = f.contentEl.querySelector<HTMLButtonElement>('.lt-pane-right .lt-pane-rail')!;
		rail.focus();
		f.resize(1100);
		expect(widths(f)).toEqual(['300px', '300px']);
		const elsewhere = document.body.createEl('input');
		if (outcome === 'stays where the user put it') elsewhere.focus();
		// A browser hides the unfolded rail and moves focus to the body; jsdom keeps it on the rail.
		if (outcome === 'moves into the opened pane after the hidden rail dropped it') {
			rail.blur();
			expect(document.activeElement).toBe(document.body);
		}
		frames.run();
		// No card is in view of the zero-height pane, so the pane itself takes focus.
		expect(document.activeElement).toBe(outcome === 'stays where the user put it' ? elsewhere
			: f.contentEl.querySelector('.lt-pane-right .lt-pane-scroller'));
		elsewhere.remove();
		f.manager.dispose();
	});

	it('keeps the card a detached pane folded with when it folds again before its first open frame', async () => {
		const { f, frames, right, detach } = await scrollingFixture();
		detach();
		const cards = [...right.querySelectorAll<HTMLElement>('.lt-card')].map(card => parseFloat(card.style.translate.split(' ')[1] ?? ''));
		right.scrollTop = cards[1]! - 200;
		f.resize(700);
		// Hiding the pane reset its scroller; it opens and folds again before a frame.
		right.scrollTop = 0;
		f.resize(1100);
		f.resize(700);
		f.resize(1100);
		frames.run();
		expect(right.scrollTop).toBe(cards[1]! - 200);
		expect(f.manager.debugStats().sync[0]?.right).toBe('detached');
		f.manager.dispose();
	});

	it('hands rail focus over to a card of the rebuilt model when a mode change opens the rail', async () => {
		const f = fixture({ animationMs: 0 }, 860, true);
		const frames = scheduledFrames();
		f.contentEl.setCssProps({ 'padding-left': '60px' });
		f.manager.toggle(f.leaf);
		const scroller = f.contentEl.querySelector<HTMLElement>('.lt-pane-right .lt-pane-scroller')!;
		Object.defineProperty(scroller, 'clientHeight', { value: 80 });
		await vi.waitFor(() => expect(scroller.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		const rail = f.contentEl.querySelector<HTMLButtonElement>('.lt-pane-right .lt-pane-rail')!;
		expect(rail.closest('.lt-pane')?.matches('.is-rail')).toBe(true);
		rail.focus();
		// The other mode has less padding, and its fit opens the rail.
		f.contentEl.setCssProps({ 'padding-left': '0px' });
		vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
		f.workspaceEvents.emit('layout-change');
		expect(rail.closest('.lt-pane')?.matches('.is-rail')).toBe(false);
		frames.run();
		// The mode change cleared the rows: the request waits for the model of the other mode.
		expect(scroller.contains(document.activeElement)).toBe(false);
		await vi.waitFor(() => expect(scroller.querySelector('.lt-card')).not.toBeNull());
		frames.run();
		expect(document.activeElement).toBe(scroller.querySelector('.lt-card'));
		f.manager.dispose();
	});

	it('keeps a detached pane at the position the user scrolled it to just before it folded', async () => {
		const { f, frames, right, detach } = await scrollingFixture();
		detach();
		const cards = [...right.querySelectorAll<HTMLElement>('.lt-card')].map(card => parseFloat(card.style.translate.split(' ')[1] ?? ''));
		expect(cards[1]).toBeGreaterThan(600);
		// The user scrolls again, and the window narrows before a frame reads it.
		right.scrollTop = cards[1]! - 200;
		f.resize(700);
		f.resize(1100);
		frames.run();
		expect(right.scrollTop).toBe(cards[1]! - 200);
		expect(f.manager.debugStats().sync[0]?.right).toBe('detached');
		f.manager.dispose();
	});

	it('skips folded geometry, scroll writes, curves and settling, then marks the first unfolded layout dirty', async () => {
		const { f, frames, right, coordsAtPos, centerScroll, centerWheel, detach } = await scrollingFixture();
		detach();
		centerWheel();
		centerScroll(1500);
		expect(f.manager.debugStats().sync[0]?.right).toBe('catching-up');
		const positions = vi.spyOn(CardList.prototype, 'positions');
		const compute = vi.spyOn(PaneSync.prototype, 'compute');
		const settling = vi.spyOn(TriptychFrame.prototype, 'settlingPosition');
		const layouts = vi.spyOn(PaneLayout.prototype, 'read');
		const write = vi.fn();
		Object.defineProperty(right, 'scrollTop', { get: () => 0, set: write });
		f.resize(700);
		coordsAtPos.mockClear();
		frames.run();
		expect(positions).toHaveBeenCalledTimes(1);
		expect(layouts).toHaveBeenCalledTimes(1);
		const syncs = compute.mock.contexts as PaneSync[];
		expect(syncs.map(sync => sync.side)).toEqual(['left']);
		expect(write).not.toHaveBeenCalled();
		expect(coordsAtPos).not.toHaveBeenCalled();
		expect(f.manager.debugStats().edges).toBe(0);
		expect(settling.mock.results.at(-1)?.value).toMatchObject({ pending: false });
		expect(frames.pending).toBe(false);

		f.resize(1100);
		frames.run();
		const rightCompute = syncs.findIndex(sync => sync.side === 'right');
		expect(compute.mock.calls[rightCompute]?.[0].layoutChanged).toBe(true);
		expect(f.manager.debugStats().sync[0]?.right).toBe('attached');
		expect(write).toHaveBeenCalled();
		f.manager.dispose();
	});

	it.each([2, 3])('keeps the unfolding track hidden until write %i', async publishAt => {
		const { f, frames, right, centerScroll } = await scrollingFixture();
		const pane = right.closest('.lt-pane')!;
		f.resize(700);
		centerScroll(2000);
		const candidates = vi.spyOn(PaneLayout.prototype, 'candidates').mockImplementation(function* () {});
		f.resize(1100);
		for (let write = 1; write <= publishAt; write++) {
			if (publishAt === 2 && write === 2) candidates.mockRestore();
			frames.run();
			expect(pane.classList.contains('is-unfolding')).toBe(write < publishAt);
			if (publishAt === 3 || write < publishAt) expect(f.manager.debugStats().edges).toBe(0);
		}
		if (publishAt === 3) {
			candidates.mockRestore();
			frames.run();
		}
		expect(f.manager.debugStats().edges).toBeGreaterThan(0);
		f.manager.dispose();
	});

	it('applies configure and recenter received while folded and detaches folded input listeners', async () => {
		const { f, frames, right, detach } = await scrollingFixture();
		detach();
		const remove = vi.spyOn(right, 'removeEventListener');
		f.resize(700);
		f.manager.updateSettings({ ...DEFAULT_SETTINGS, syncScroll: false, animationMs: 0 });
		externalOpen(f, f.target);
		frames.run();
		f.resize(1100);
		frames.run();
		expect(f.manager.debugStats().sync[0]?.right).toBe('locked-off');
		expect(right.scrollTop).toBe(0);
		f.resize(700);
		f.manager.dispose();
		expect(remove.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(['scroll', 'wheel', 'touchmove', 'keydown', 'pointerdown']));
	});
});

describe('WP4b motions', () => {
	const hidden = [{ opacity: 0 }, { opacity: 0 }];
	const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
	const fadeOut = [{ opacity: 1 }, { opacity: 0 }];

	afterEach(() => {
		Reflect.deleteProperty(Element.prototype, 'animate');
		vi.useRealTimers();
	});

	it('finishes a pending backlink transition after switching to outlinks only', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async file => { await gate; await open(file); });
		f.clickBacklink();
		await clock.advance(189);
		expect(f.open).toHaveBeenCalledExactlyOnceWith(f.target, expect.anything());
		expect(f.view.file).toBe(f.center);
		expect(f.root.matches('.is-transitioning')).toBe(true);
		f.manager.show(f.leaf, 'right');
		expect(f.root.querySelector('.lt-pane-left.is-hidden')).not.toBeNull();
		release();
		for (let i = 0; i < 8 && mountedMotion(f); i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		await clock.advance();
		expect(f.view.file).toBe(f.target);
		expect(f.manager.shown(f.leaf)).toBe('right');
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.root.querySelector('[inert]')).toBeNull();
		expect(f.scopes.size).toBe(0);
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('cancels entry effects when the opposite pane is chosen before first placement', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		f.manager.show(f.leaf, 'left');
		const root = f.contentEl.querySelector('.lt-root')!;
		expect(root.querySelector('.lt-pane-right.is-hidden')).not.toBeNull();
		expect(root.querySelector('.lt-pane[inert]')).not.toBeNull();
		expect(clock.active.size).toBeGreaterThan(0);
		f.manager.show(f.leaf, 'right');
		expect(f.contentEl.querySelector('.lt-root')).toBe(root);
		expect(root.querySelector('.lt-pane-left.is-hidden')).not.toBeNull();
		expect(root.querySelector('.lt-pane-right:not(.is-hidden, .is-rail)')).not.toBeNull();
		await clock.advance();
		frames.run();
		await clock.advance(420);
		expect(root.querySelector('.lt-pane-right .lt-card')).not.toBeNull();
		expect(root.querySelector('[inert]')).toBeNull();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	for (const width of [700, 650]) {
		it.each(['leave', 'load', 'arrival'] as const)(`finishes a card transition during %s at width ${width} and still opens the destination`, async stage => {
			const f = await backlinkFixture({ animationMs: 420 });
			const clock = motionClock();
			const finish = vi.spyOn(TransitionRun.prototype, 'finish');
			const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
			const open = f.open.getMockImplementation()!;
			let release = () => {};
			if (stage === 'load') {
				const gate = new Promise<void>(resolve => { release = resolve; });
				f.open.mockImplementationOnce(async file => { await gate; await open(file); });
			}
			f.clickBacklink();
			if (stage !== 'leave') await clock.advance(189);
			if (stage === 'leave') {
				expect(f.open).not.toHaveBeenCalled();
				expect(f.root.querySelector('.lt-curtain')).not.toBeNull();
			} else expect(f.open).toHaveBeenCalledTimes(1);
			if (stage === 'load') expect(f.view.file).toBe(f.center);
			if (stage === 'arrival') {
				f.frames.run();
				await clock.advance();
				for (let i = 0; i < 5 && f.frames.pending; i++) f.frames.run();
				await clock.advance();
				expect(mountedMotion(f)).toMatchObject({ hidingCards: false });
				expect(clock.active.size).toBeGreaterThan(0);
			}
			f.resize(width);
			expect(finish).toHaveBeenCalledTimes(1);
			expect(cancel).not.toHaveBeenCalled();
			expect(clock.active.size).toBe(0);
			expect(f.manager.isMounted(f.leaf)).toBe(width === 700);
			if (width === 700) {
				expect(f.root.classList.contains('is-transitioning')).toBe(true);
				expect(f.scopes.size).toBe(1);
			}
			release();
			for (let i = 0; i < 8 && mountedMotion(f); i++) {
				await clock.advance();
				if (f.frames.pending) f.frames.run();
			}
			await clock.advance();
			expect(f.open).toHaveBeenCalledTimes(1);
			expect(f.view.file).toBe(f.target);
			const marks: Array<[number, number]> = [];
			f.state().field(anchorFlashField).between(0, f.state().doc.length, (from, to) => { marks.push([from, to]); });
			expect(marks).toEqual([[17, 27]]);
			expect(mountedMotion(f)).toBeNull();
			expect(cancel).not.toHaveBeenCalled();
			expect(f.scopes.size).toBe(0);
			f.manager.dispose();
		});
	}

	it.each(['the note it left', 'another note', 'the note it left in another mode'] as const)('keeps a card transition taken down by a too narrow width only while %s is shown', async shown => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async target => { await gate; await open(target); });
		f.clickBacklink();
		await clock.advance(189);
		expect(f.open).toHaveBeenCalledTimes(1);
		f.resize(650);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		const ends = shown !== 'the note it left';
		if (shown === 'another note') externalOpen(f, file('Other.md'));
		if (shown === 'the note it left in another mode') {
			vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
			f.workspaceEvents.emit('layout-change');
		}
		// A center the run does not continue ends it while the panes are still down.
		expect(cancel).toHaveBeenCalledTimes(ends ? 1 : 0);
		expect(f.scopes.size).toBe(ends ? 0 : 1);
		f.resize(1100);
		await vi.waitFor(() => expect(f.manager.isMounted(f.leaf)).toBe(true));
		expect(cancel).toHaveBeenCalledTimes(ends ? 1 : 0);
		expect(f.scopes.size).toBe(ends ? 0 : 1);
		const root = f.contentEl.querySelector<HTMLElement>('.lt-root')!;
		// The run locks the panes it mounted again on.
		expect(root.matches('.is-transitioning')).toBe(!ends);
		expect(root.querySelector('.lt-pane-left')?.hasAttribute('inert')).toBe(!ends);
		if (ends) {
			release();
			await clock.advance();
			f.manager.dispose();
			return;
		}
		release();
		for (let i = 0; i < 8 && mountedMotion(f); i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		await clock.advance();
		expect(f.view.file).toBe(f.target);
		const marks: Array<[number, number]> = [];
		f.state().field(anchorFlashField).between(0, f.state().doc.length, (from, to) => { marks.push([from, to]); });
		expect(marks).toEqual([[17, 27]]);
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
		expect(f.scopes.size).toBe(0);
		expect(f.contentEl.querySelector('[inert], .is-transitioning')).toBeNull();
		f.manager.dispose();
	});

	it.each(['mounted again', 'refreshed while down', 'shown in another mode while down'] as const)('keeps a card transition at its opened destination taken down by a too narrow width: %s', async step => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		f.clickBacklink();
		await clock.advance(189);
		// The open has committed the destination; the run waits for its cards to be placed.
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		expect(mountedMotion(f)).not.toBeNull();
		f.resize(650);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		if (step === 'refreshed while down') f.workspaceEvents.emit('layout-change');
		if (step === 'shown in another mode while down') {
			vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
			f.workspaceEvents.emit('layout-change');
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(f.scopes.size).toBe(0);
			f.manager.dispose();
			return;
		}
		expect(cancel).not.toHaveBeenCalled();
		f.resize(1100);
		await vi.waitFor(() => expect(f.manager.isMounted(f.leaf)).toBe(true));
		expect(cancel).not.toHaveBeenCalled();
		expect(f.contentEl.querySelector('.lt-root')?.matches('.is-transitioning')).toBe(true);
		for (let i = 0; i < 8 && mountedMotion(f); i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		await clock.advance();
		const marks: Array<[number, number]> = [];
		f.state().field(anchorFlashField).between(0, f.state().doc.length, (from, to) => { marks.push([from, to]); });
		expect(marks).toEqual([[17, 27]]);
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
		expect(f.scopes.size).toBe(0);
		expect(f.contentEl.querySelector('[inert], .is-transitioning')).toBeNull();
		f.manager.dispose();
	});

	it('ends a card transition whose open committed when the note it left is shown again while the panes are down', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const origin = f.view.file!;
		f.clickBacklink();
		await clock.advance(189);
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		f.resize(650);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		expect(cancel).not.toHaveBeenCalled();
		externalOpen(f, origin);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(f.scopes.size).toBe(0);
		f.manager.dispose();
	});

	it.each(['the load cap', 'turning off'] as const)('keeps no opened destination for a card transition that %s ended while its file opened', async ending => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const controller = (Reflect.get(f.manager, 'controllers') as Map<WorkspaceLeaf, TriptychController>).get(f.leaf)!;
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async target => { await gate; await open(target); });
		f.clickBacklink();
		await clock.advance(189);
		expect(f.open).toHaveBeenCalledTimes(1);
		if (ending === 'the load cap') await clock.advance(1500);
		else f.manager.toggle(f.leaf);
		expect(Reflect.get(controller, 'motion')).toBeNull();
		release();
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		await clock.advance();
		expect(Reflect.get(controller, 'landed')).toBeNull();
		f.manager.dispose();
	});

	it('waits for the cards of panes mounted again while a card transition settles', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const settle = vi.spyOn(TransitionReadiness.prototype, 'whenSettled');
		f.clickBacklink();
		await clock.advance(189);
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		for (let i = 0; i < 8 && settle.mock.calls.length === 0; i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		expect(settle).toHaveBeenCalledTimes(1);
		// The panes go down and come back in one task while the center settles.
		f.resize(650);
		f.resize(1100);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		// No frame has placed the cards of the panes mounted again, so the run still waits.
		await clock.advance(600);
		expect(mountedMotion(f)).not.toBeNull();
		expect(f.contentEl.querySelector('.lt-root')?.matches('.is-transitioning')).toBe(true);
		for (let i = 0; i < 12 && mountedMotion(f); i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		await clock.advance();
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
		expect(f.scopes.size).toBe(0);
		expect(f.contentEl.querySelector('[inert], .is-transitioning')).toBeNull();
		f.manager.dispose();
	});

	it('places the cards of panes mounted again between the placement and the settle wait before settling', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const settle = vi.spyOn(TransitionReadiness.prototype, 'whenSettled');
		const reveal = DestinationFlash.prototype.reveal;
		// The run scrolls to the destination right before its settle wait: the panes go down and come back there.
		const revealed = vi.spyOn(DestinationFlash.prototype, 'reveal').mockImplementationOnce(function (this: DestinationFlash, ...args) {
			reveal.apply(this, args);
			f.resize(650);
			f.resize(1100);
		});
		f.clickBacklink();
		await clock.advance(189);
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		for (let i = 0; i < 12; i++) {
			await clock.advance();
			// No frame runs after the panes mounted again until the check below.
			if (revealed.mock.calls.length > 0) break;
			if (f.frames.pending) f.frames.run();
		}
		expect(revealed).toHaveBeenCalledTimes(1);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		// No frame has placed the cards of the panes mounted again, so the settle wait has not started.
		await clock.advance(600);
		expect(settle).not.toHaveBeenCalled();
		expect(mountedMotion(f)).not.toBeNull();
		for (let i = 0; i < 12 && mountedMotion(f); i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		await clock.advance();
		expect(settle).toHaveBeenCalled();
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
		expect(f.contentEl.querySelector('[inert], .is-transitioning')).toBeNull();
		f.manager.dispose();
	});

	it.each(['fails to load', 'is not placed within the load cap'] as const)('cancels a settling card transition whose panes mounted again meanwhile when the new tab %s', async ending => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const settle = vi.spyOn(TransitionReadiness.prototype, 'whenSettled');
		f.clickBacklink();
		await clock.advance(189);
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		for (let i = 0; i < 8 && settle.mock.calls.length === 0; i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		expect(settle).toHaveBeenCalledTimes(1);
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		if (ending === 'fails to load') vi.spyOn(TriptychModel.prototype, 'setCenter').mockRejectedValueOnce(new Error('Synthetic model failure'));
		f.resize(650);
		f.resize(1100);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		if (ending === 'fails to load') {
			for (let i = 0; i < 8 && mountedMotion(f); i++) {
				await clock.advance();
				if (f.frames.pending) f.frames.run();
			}
			expect(report).toHaveBeenCalled();
		} else {
			// No frame places the new tab's cards; the cap ends the run.
			await clock.advance(1499);
			expect(mountedMotion(f)).not.toBeNull();
			await clock.advance(1);
		}
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).toHaveBeenCalled();
		expect(f.scopes.size).toBe(0);
		expect(f.contentEl.querySelector('[inert], .is-transitioning')).toBeNull();
		f.manager.dispose();
	});

	it('waits for the cards of panes mounted again before a card transition opened its destination', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async target => { await gate; await open(target); });
		f.clickBacklink();
		await clock.advance(189);
		f.resize(650);
		f.resize(1100);
		await vi.waitFor(() => expect(f.manager.isMounted(f.leaf)).toBe(true));
		release();
		await vi.waitFor(() => expect(f.view.file).toBe(f.target));
		// No frame has placed the destination cards in the panes mounted again, so the run still waits.
		await clock.advance(600);
		expect(mountedMotion(f)).not.toBeNull();
		expect(f.contentEl.querySelector('.lt-root')?.matches('.is-transitioning')).toBe(true);
		for (let i = 0; i < 8 && mountedMotion(f); i++) {
			await clock.advance();
			if (f.frames.pending) f.frames.run();
		}
		await clock.advance();
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).not.toHaveBeenCalled();
		expect(f.scopes.size).toBe(0);
		expect(f.contentEl.querySelector('[inert], .is-transitioning')).toBeNull();
		f.manager.dispose();
	});

	it.each(['placement', 'slide'] as const)('cancels entry at %s when the fit changes', async stage => {
		const f = fixture({}, 700);
		const frames = scheduledFrames();
		const clock = motionClock();
		const cancel = vi.spyOn(EnterMotion.prototype, 'cancel');
		f.manager.toggle(f.leaf);
		const railPane = f.contentEl.querySelector('.lt-pane-right.is-rail')!;
		expect(railPane).not.toBeNull();
		if (stage === 'slide') {
			await clock.advance();
			frames.run();
			await clock.advance();
			expect(clock.framesFor(railPane)?.[0]).toEqual({ transform: 'translateX(24px)', opacity: 0 });
		}
		f.resize(986);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(clock.active.size).toBe(0);
		expect(f.contentEl.querySelector('[inert]')).toBeNull();
		expect(mountedMotion(f)).toBeNull();
		f.manager.dispose();
	});

	it.each(['placement', 'arrival'] as const)('cancels external navigation at %s when the fit changes', async stage => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(NavigationMotion.prototype, 'cancel');
		if (stage === 'arrival') clock.stall();
		const leftTrack = f.left.querySelector<HTMLElement>('.lt-track')!;
		Object.defineProperty(f.left, 'clientHeight', { value: 100 });
		vi.spyOn(f.left, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 100));
		vi.spyOn(leftTrack.querySelector<HTMLElement>('.lt-card')!, 'getBoundingClientRect')
			.mockReturnValue(new DOMRect(8, 0, 284, 24));
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(24);
		externalOpen(f, f.target);
		expect(f.root.classList.contains('is-arriving')).toBe(true);
		if (stage === 'arrival') {
			await clock.advance();
			f.frames.run();
			await clock.advance();
			f.frames.run();
			f.frames.run();
			await clock.advance();
			expect(mountedMotion(f)).toMatchObject({ hidingCards: false });
		}
		f.resize(700);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		expect(f.root.classList.contains('is-arriving')).toBe(false);
		expect(f.root.querySelector('[inert], .lt-ghost')).toBeNull();
		expect(clock.active.size).toBe(0);
		expect(f.view.file).toBe(f.target);
		f.manager.dispose();
	});

	it('slides the rail during exit without recalculating the frozen fit', async () => {
		const f = fixture({}, 700);
		const frames = scheduledFrames();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		await completeEntry(f, frames, clock, root);
		const railPane = root.querySelector('.lt-pane-right.is-rail')!;
		const fit = vi.spyOn(HostOverlay.prototype, 'setFit');
		f.manager.toggle(f.leaf);
		f.resize(1100);
		await clock.advance(84);
		expect(clock.framesFor(railPane)?.at(-1)).toEqual({ transform: 'translateX(24px)', opacity: 0 });
		expect(fit).not.toHaveBeenCalled();
		await clock.advance(189);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.dispose();
	});

	async function completeEntry(f: ReturnType<typeof fixture>, frames: ReturnType<typeof scheduledFrames>,
		clock: ReturnType<typeof motionClock>, root: Element) {
		const edges = root.querySelector('.lt-edges')!;
		const panes = [...root.querySelectorAll('.lt-pane')];
		expect([...clock.active].map(effect => effect.el)).toEqual([...panes, edges]);
		expect(panes.every(pane => pane.hasAttribute('inert'))).toBe(true);
		await clock.advance();
		frames.run();
		await clock.advance();
		expect(clock.framesFor(panes[0]!)).toEqual([{ transform: 'translateX(-24px)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
		expect(clock.framesFor(panes[1]!)).toEqual([{ transform: 'translateX(24px)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
		expect(clock.framesFor(edges)).toEqual(hidden);
		await clock.advance(231);
		expect([...clock.active].map(effect => effect.el)).toEqual([edges]);
		expect(clock.framesFor(edges)).toEqual(hidden);
		expect(root.querySelector('[inert]')).toBeNull();
		frames.run();
		await clock.advance();
		expect(clock.framesFor(edges)).toEqual(fadeIn);
		await clock.advance(126);
		expect(clock.active.size).toBe(0);
		expect(root.querySelector('[inert]')).toBeNull();
		expect(mountedMotion(f)).toBeNull();
	}

	it('completes entry through placement, pane slides, geometry and curve fade', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		await completeEntry(f, frames, clock, f.contentEl.querySelector('.lt-root')!);
		f.manager.dispose();
	});

	it('releases curve reveal at the load cap when its only requested frame fails to read', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		const problem = new Error('Synthetic frame read failure');
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		const read = vi.spyOn(TriptychFrame.prototype, 'read');
		f.manager.toggle(f.leaf);
		const edges = f.contentEl.querySelector('.lt-edges')!;
		await clock.advance();
		frames.run();
		await clock.advance(231);
		expect(clock.framesFor(edges)).toEqual(hidden);
		read.mockImplementationOnce(() => { throw problem; });
		frames.run();
		expect(report).toHaveBeenCalledExactlyOnceWith(problem);
		expect(frames.pending).toBe(false);
		await clock.advance(1499);
		expect(clock.framesFor(edges)).toEqual(hidden);
		await clock.advance(1);
		expect(clock.active.size).toBe(0);
		expect(mountedMotion(f)).toBeNull();
		f.manager.dispose();
	});

	it('runs a geometry frame after entry when reduced motion interrupts curve reveal', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		const write = vi.spyOn(TriptychFrame.prototype, 'write');
		f.manager.toggle(f.leaf);
		await clock.advance();
		frames.run();
		await clock.advance();
		expect(clock.framesFor(f.contentEl.querySelector('.lt-pane-left'))?.[0]?.transform).toBe('translateX(-24px)');
		expect(frames.pending).toBe(false);
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		await clock.advance(231);
		expect(clock.active.size).toBe(0);
		expect(mountedMotion(f)).toBeNull();
		write.mockClear();
		frames.run();
		expect(write).toHaveBeenCalledTimes(1);
		expect(frames.pending).toBe(false);
		f.manager.dispose();
	});

	it('keeps ghosts through external placement, flips matches, then reveals drawn curves', async () => {
		const f = fixture({ animationMs: 1500 });
		const related = file('Related.md');
		f.files.push(related);
		f.read.mockImplementation(async item => item === f.center ? '[[Target]] [[Related]]'
			: item === f.target ? '[[Related]] [[Center]]' : 'Related text');
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		const track = root.querySelector('.lt-pane-right .lt-track')!;
		const scroller = track.parentElement!;
		const edges = root.querySelector('.lt-edges');
		Object.defineProperty(scroller, 'clientHeight', { value: 200 });
		vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 0, 280, 200));
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(24);
		await vi.waitFor(() => expect(track.querySelectorAll('.lt-card')).toHaveLength(2));
		const oldRelated = [...track.querySelectorAll('.lt-card')].find(el => el.textContent?.startsWith('Related'));
		const cardRect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
			if (!this.matches('.lt-card')) return new DOMRect(0, 0, 0, 20);
			const title = this.querySelector('.lt-card-title')?.textContent;
			const y = title === 'Related' ? (f.view.file === f.center || this === oldRelated ? 30 : 90) : -12;
			return new DOMRect(820, y, 250, 24);
		});
		frames.run();
		const clock = motionClock();
		externalOpen(f, f.target);
		expect(oldRelated?.isConnected).toBe(false);
		expect([...root.querySelectorAll('.lt-ghost .lt-card-title')].map(el => el.textContent).sort()).toEqual(['Related', 'Target']);
		const ghosts = [...root.querySelectorAll<HTMLElement>('.lt-ghost')];
		expect(ghosts.find(el => el.querySelector('.lt-card-title')?.textContent === 'Target')?.style.clipPath)
			.toBe('inset(12px 0 0px 0)');
		expect(ghosts.find(el => el.querySelector('.lt-card-title')?.textContent === 'Related')?.style.clipPath).toBe('');
		expect(root.querySelector('.lt-curtain')).toBeNull();
		expect(track.hasAttribute('inert')).toBe(true);
		expect(clock.framesFor(track)).toEqual(hidden);
		expect(clock.framesFor(edges)).toEqual(hidden);
		await clock.advance(1499);
		frames.run();
		await clock.advance();
		frames.run();
		frames.run();
		await clock.advance();
		const [match, entering] = ['Related', 'Center'].map(title => [...track.querySelectorAll('.lt-card')]
			.find(el => el.querySelector('.lt-card-title')?.textContent === title) ?? null);
		expect(clock.framesFor(match ?? null)?.[0]).toEqual({ opacity: 1, transform: 'translate(0px, -60px)' });
		expect(clock.framesFor(entering ?? null)?.[0]).toEqual({ opacity: 0, transform: 'none' });
		expect(root.querySelectorAll('.lt-ghost')).toHaveLength(1);
		expect(root.querySelector('.lt-ghost .lt-card-title')?.textContent).toBe('Target');
		expect(clock.framesFor(root.querySelector('.lt-ghost'))).toEqual(fadeOut);
		expect(track.hasAttribute('inert')).toBe(false);
		expect(clock.framesFor(edges)).toEqual(hidden);
		await clock.advance(824);
		expect(root.matches('.is-arriving')).toBe(true);
		await clock.advance(1);
		expect(root.matches('.is-arriving')).toBe(false);
		expect(root.querySelector('.lt-ghost')).toBeNull();
		expect([...clock.active].map(effect => effect.el)).toEqual([edges]);
		expect(clock.framesFor(edges)).toEqual(hidden);
		frames.run();
		await clock.advance();
		expect(clock.framesFor(edges)).toEqual(fadeIn);
		await clock.advance(450);
		expect(clock.active.size).toBe(0);
		cardRect.mockRestore();
		f.manager.dispose();
	});

	it('discards the old capture on a second external open before placement and releases it at the cap', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		const scroller = root.querySelector('.lt-pane-right .lt-pane-scroller')!;
		Object.defineProperty(scroller, 'clientHeight', { value: 200 });
		vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(810, 0, 280, 200));
		await vi.waitFor(() => expect(root.querySelector('.lt-card')).not.toBeNull());
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(24);
		vi.spyOn(root.querySelector('.lt-card')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(820, 30, 250, 24));
		frames.run();
		const clock = motionClock();
		externalOpen(f, f.target);
		expect(root.querySelector('.lt-ghost')).not.toBeNull();
		externalOpen(f, f.center);
		expect(root.matches('.is-arriving')).toBe(true);
		expect(root.querySelector('.lt-ghost')).toBeNull();
		await clock.advance(1500);
		expect(root.matches('.is-arriving')).toBe(false);
		expect(root.querySelector('[inert]')).toBeNull();
		expect(clock.active.size).toBe(0);
		frames.run();
		await clock.advance();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('captures left snippets, flips the same left card and recaptures visible cards during arrival', async () => {
		const f = fixture({ titleGroupLimit: 1, backlinkSort: 'name' });
		const related = file('Related.md');
		const extra = file('Supplement.md');
		const next = file('Third.md');
		f.files.push(related, extra, next);
		f.resolvedLinks[related.path] = { [f.center.path]: 1, [f.target.path]: 1 };
		f.resolvedLinks[extra.path] = { [f.target.path]: 1 };
		f.caches[related.path] = { frontmatterLinks: [
			{ key: 'old reference', link: 'Center', original: '[[Center]]' },
			{ key: 'new reference', link: 'Target', original: '[[Target]]' },
		] };
		f.caches[extra.path] = { frontmatterLinks: [{ key: 'ref', link: 'Target', original: '[[Target]]' }] };
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		const scroller = root.querySelector('.lt-pane-left .lt-pane-scroller')!;
		Object.defineProperty(scroller, 'clientHeight', { value: 200 });
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(24);
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
			if (this === scroller) return new DOMRect(0, 0, 280, 200);
			if (this.matches('.lt-card-left')) {
				return new DOMRect(10, this.querySelector('.lt-snippets')?.textContent === 'old reference' ? 30 : 70, 250, 24);
			}
			return this.matches('.lt-more') ? new DOMRect(10, 100, 250, 24) : new DOMRect();
		});
		await vi.waitFor(() => expect(scroller.querySelector('.lt-snippets')?.textContent).toBe('old reference'));
		frames.run();
		const clock = motionClock();
		externalOpen(f, f.target);
		expect(root.querySelector('.lt-ghost .lt-preview')?.textContent).toBe('old reference');
		await clock.advance();
		frames.run();
		await clock.advance();
		frames.run();
		frames.run();
		await clock.advance();
		expect(clock.framesFor(scroller.querySelector('.lt-card-left'))?.[0])
			.toEqual({ opacity: 1, transform: 'translate(0px, -40px)' });
		const summary = scroller.querySelector('button.lt-more');
		expect(summary?.textContent).toBe('+1 more');
		expect(clock.framesFor(summary)).toEqual([{ opacity: 0, transform: 'none' }, { opacity: 1, transform: 'none' }]);
		expect(root.querySelector('.lt-ghost')).toBeNull();
		expect(root.matches('.is-arriving')).toBe(true);
		expect(mountedMotion(f)).toMatchObject({ hidingCards: false });
		externalOpen(f, next);
		expect([...root.querySelectorAll('.lt-ghost .lt-card-title')].map(el => el.textContent)).toEqual(['Related']);
		expect(root.querySelector('.lt-ghost .lt-preview')?.textContent).toBe('new reference');
		f.manager.dispose();
	});

	it('refreshes the new center when the former mounted file is deleted before file-open', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const refresh = vi.spyOn(TriptychController.prototype, 'refresh');
		const model = vi.spyOn(TriptychModel.prototype, 'setCenter');
		f.view.file = f.target;
		f.files.splice(f.files.indexOf(f.center), 1);
		f.vaultEvents.emit('delete', f.center);
		expect(refresh).toHaveBeenCalledTimes(1);
		// The editor still holds the text of the deleted note.
		expect(model).not.toHaveBeenCalled();
		f.load('[[Center]] loaded');
		await Promise.resolve();
		expect(model).toHaveBeenCalledExactlyOnceWith(f.target.path, '[[Center]] loaded');
		await clock.advance();
		f.frames.run();
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		expect(f.root.matches('.is-arriving')).toBe(false);
		expect(clock.animate).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it.each(['rename', 'mode change', 'deleted origin', 'IME'])('cancels external placement without restarting after %s', async reason => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		externalOpen(f, f.target);
		expect(f.root.matches('.is-arriving')).toBe(true);
		if (reason === 'rename') {
			const oldPath = f.target.path;
			f.target.path = 'Renamed target.md';
			f.vaultEvents.emit('rename', f.target, oldPath);
		} else if (reason === 'mode change') {
			vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
			f.workspaceEvents.emit('layout-change');
		} else {
			if (reason === 'deleted origin') f.files.splice(f.files.indexOf(f.target), 1);
			else Object.defineProperty(f.editor, 'composing', { value: true });
			externalOpen(f, f.center);
		}
		expect(f.root.matches('.is-arriving')).toBe(false);
		expect(f.root.querySelector('[inert]')).toBeNull();
		expect(clock.active.size).toBe(0);
		await clock.advance(1500);
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('cancels a card transition whose destination model fails, keeping the failed path for a retry', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const cancel = vi.spyOn(TransitionRun.prototype, 'cancel');
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		// Thrown before any await, as a failed cache lookup does: the refresh catches it before the run waits.
		const failing = vi.spyOn(TriptychModel.prototype, 'setCenter').mockImplementation(() => { throw new Error('Synthetic model failure'); });
		f.clickBacklink();
		await clock.advance(189);
		for (let i = 0; i < 12 && mountedMotion(f); i++) {
			await clock.advance(50);
			if (f.frames.pending) f.frames.run();
		}
		expect(report).toHaveBeenCalled();
		expect(mountedMotion(f)).toBeNull();
		expect(cancel).toHaveBeenCalled();
		expect(f.contentEl.querySelector('[inert], .is-transitioning, .is-arriving, .lt-ghost')).toBeNull();
		expect(controllerOf(f).centerPath).toBe(f.target.path);
		failing.mockRestore();
		f.workspaceEvents.emit('active-leaf-change', f.leaf);
		await vi.waitFor(() => expect(f.contentEl.querySelector('.lt-pane-right .lt-card')).not.toBeNull());
		f.manager.dispose();
	});

	it('cleans up a failed external model load without publishing curves', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const problem = new Error('Synthetic model failure');
		vi.spyOn(TriptychModel.prototype, 'setCenter').mockRejectedValueOnce(problem);
		const report = vi.spyOn(console, 'error').mockImplementation(() => {});
		externalOpen(f, f.target);
		expect(f.root.matches('.is-arriving')).toBe(true);
		await clock.advance();
		expect(report).toHaveBeenCalledExactlyOnceWith(problem);
		expect(f.root.matches('.is-arriving')).toBe(false);
		expect(f.root.querySelector('[inert], .lt-ghost')).toBeNull();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('treats a file opened during departure as external even when it is the card destination', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		f.clickBacklink();
		expect(f.root.matches('.is-transitioning')).toBe(true);
		externalOpen(f, f.target);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.root.matches('.is-arriving')).toBe(true);
		await clock.advance(189);
		expect(f.open).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('refreshes a late own open without starting an external motion', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const open = f.open.getMockImplementation()!;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		f.open.mockImplementationOnce(async file => { await gate; await open(file); });
		f.clickBacklink();
		await clock.advance(189 + 1500);
		expect(f.open).toHaveBeenCalledTimes(1);
		expect(clock.active.size).toBe(0);
		clock.animate.mockClear();
		release();
		await clock.advance();
		expect(f.view.file).toBe(f.target);
		expect(clock.animate).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('continues WP4a when the destination is renamed during its own open', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const open = f.open.getMockImplementation()!;
		f.open.mockImplementationOnce(async item => {
			const oldPath = item.path;
			item.path = 'Renamed target.md';
			f.vaultEvents.emit('rename', item, oldPath);
			await open(item);
		});
		f.clickBacklink();
		await clock.advance(189);
		expect(f.view.file?.path).toBe('Renamed target.md');
		expect(f.root.matches('.is-arriving')).toBe(false);
		expect(mountedMotion(f)).toBeInstanceOf(TransitionRun);
		expect(f.root.matches('.is-transitioning')).toBe(true);
		f.frames.run();
		await clock.advance();
		f.frames.run();
		f.frames.run();
		await clock.advance(231);
		expect(f.focus).toHaveBeenCalledTimes(1);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		f.frames.run();
		await clock.advance(126);
		expect(mountedMotion(f)).toBeNull();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('keeps curves hidden during WP4a arrival and starts the fade only after input, flash, focus and a geometry write', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const edges = f.root.querySelector('.lt-edges');
		f.clickBacklink();
		await clock.advance(189);
		expect(f.view.file).toBe(f.target);
		expect(f.root.matches('.is-arriving')).toBe(false);
		f.frames.run();
		await clock.advance();
		f.frames.run();
		f.frames.run();
		await clock.advance();
		expect(clock.framesFor(edges)).toEqual(hidden);
		expect(f.focus).not.toHaveBeenCalled();
		await clock.advance(231);
		expect(f.root.matches('.is-transitioning')).toBe(false);
		expect(f.root.querySelector('[inert]')).toBeNull();
		expect(f.focus).toHaveBeenCalledTimes(1);
		expect(f.state().field(anchorFlashField).size).toBe(1);
		expect(clock.framesFor(edges)).toEqual(hidden);
		f.frames.run();
		await clock.advance();
		expect(clock.framesFor(edges)).toEqual(fadeIn);
		await clock.advance(126);
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('starts toggle entry before placement, slides on the first write, and cancels a pending curve reveal on rename', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		const left = root.querySelector('.lt-pane-left')!;
		const right = root.querySelector('.lt-pane-right')!;
		const edges = root.querySelector('.lt-edges')!;
		expect(left.hasAttribute('inert')).toBe(true);
		expect(clock.framesFor(left)).toEqual(hidden);
		expect(clock.framesFor(right)).toEqual(hidden);
		expect(clock.framesFor(edges)).toEqual(hidden);
		await clock.advance();
		frames.run();
		await clock.advance();
		expect(clock.framesFor(left)).toEqual([{ transform: 'translateX(-24px)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
		expect(clock.framesFor(right)?.[0]).toEqual({ transform: 'translateX(24px)', opacity: 0 });
		expect(clock.framesFor(edges)).toEqual(hidden);
		await clock.advance(231);
		expect(root.querySelector('[inert]')).toBeNull();
		expect([...clock.active].map(effect => effect.el)).toEqual([edges]);
		const path = f.center.path;
		f.center.path = 'Renamed.md';
		f.vaultEvents.emit('rename', f.center, path);
		expect(clock.active.size).toBe(0);
		frames.run();
		await clock.advance();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('skips entry on automatic mount, view replacement, and a mount after width rejection', async () => {
		const clock = motionClock();
		const auto = fixture({ autoEnable: 'markdown' });
		expect(auto.manager.isMounted(auto.leaf)).toBe(true);
		expect(clock.animate).not.toHaveBeenCalled();
		auto.manager.dispose();
		const replacement = fixture({}, 0);
		replacement.manager.toggle(replacement.leaf);
		const view = Object.assign(new MarkdownView(replacement.leaf), replacement.view, {
			contentEl: replacement.view.containerEl.createDiv(),
		});
		Object.defineProperty(view.contentEl, 'clientWidth', { value: 1100 });
		replacement.leaf.view = view;
		replacement.workspaceEvents.emit('layout-change');
		expect(replacement.manager.isMounted(replacement.leaf)).toBe(true);
		expect(clock.animate).not.toHaveBeenCalled();
		replacement.manager.dispose();
		const narrow = fixture({}, 500);
		narrow.manager.toggle(narrow.leaf);
		expect(narrow.manager.isMounted(narrow.leaf)).toBe(false);
		narrow.resize(1100);
		expect(narrow.manager.isMounted(narrow.leaf)).toBe(true);
		expect(clock.animate).not.toHaveBeenCalled();
		narrow.manager.dispose();
		await clock.advance();
	});

	it('does not animate a first mount after the toggle deadline', () => {
		const f = fixture({}, 0);
		const clock = motionClock();
		const now = vi.spyOn(performance, 'now').mockReturnValue(0);
		f.manager.toggle(f.leaf);
		expect(f.manager.isMounted(f.leaf)).toBe(false);
		now.mockReturnValue(1501);
		f.resize(1100);
		expect(f.manager.isMounted(f.leaf)).toBe(true);
		expect(clock.animate).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('clears entry on a mode change or a placement cap without resuming after a write', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		expect(root.querySelector('[inert]')).not.toBeNull();
		vi.spyOn(f.view, 'getMode').mockReturnValue('source');
		Object.assign(f.view, { editor: { getValue: () => '[[Target]]' } });
		f.workspaceEvents.emit('layout-change');
		expect(root.querySelector('[inert]')).toBeNull();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();

		const capped = fixture();
		const cappedFrames = scheduledFrames();
		capped.manager.toggle(capped.leaf);
		const cappedRoot = capped.contentEl.querySelector('.lt-root')!;
		expect(cappedRoot.querySelectorAll('[inert]')).toHaveLength(2);
		await clock.advance(1500);
		expect(cappedRoot.querySelector('[inert]')).toBeNull();
		expect(clock.active.size).toBe(0);
		cappedFrames.run();
		await clock.advance();
		expect(clock.active.size).toBe(0);
		capped.manager.dispose();
		expect(frames.pending).toBe(false);
	});

	it('retains frozen cards and paths, stops work, fades curves first and preserves source position on exit', async () => {
		const intersections: Array<{ root: Element | Document | null; disconnect: ReturnType<typeof vi.fn> }> = [];
		vi.stubGlobal('IntersectionObserver', class {
			root: Element | Document | null;
			constructor(_callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
				this.root = options.root ?? null;
				intersections.push(this);
			}
			observe() {}
			disconnect = vi.fn();
			unobserve() {}
		});
		const { f, frames, right, dispatch } = await scrollingFixture();
		Object.assign(f.registry.get(f.view)!, { viewportLineBlocks: [{ from: 0, top: 0, bottom: 20, type: BlockType.Text }] });
		const clock = motionClock();
		const root = f.contentEl.querySelector('.lt-root')!;
		const edges = root.querySelector('.lt-edges');
		const pane = right.closest('.lt-pane');
		const card = right.querySelector<HTMLElement>('.lt-card')!;
		const anchor = vi.spyOn(EditorView, 'scrollIntoView');
		const hostResize = f.resizeObservers.find(observer => observer.observe.mock.calls.some(([el]) => el === f.contentEl));
		expect(hostResize).toBeDefined();
		const cardResizes = f.resizeObservers.filter(observer => observer !== hostResize);
		expect(cardResizes).toHaveLength(2);
		expect(intersections.map(observer => observer.root)).toEqual([...root.querySelectorAll('.lt-pane-scroller')]);
		for (const observer of [...cardResizes, ...intersections]) expect(observer.disconnect).not.toHaveBeenCalled();
		const listeners = f.workspaceEvents.count('active-leaf-change');
		const freeze = f.manager.debugStats().frames;
		const dispatchCount = dispatch.mock.calls.length;
		f.workspaceEvents.emit('layout-change');
		expect(frames.pending).toBe(true);
		f.manager.toggle(f.leaf);
		expect(f.manager.isEnabled(f.leaf)).toBe(false);
		expect(f.header.querySelector('button')?.classList.contains('is-active')).toBe(false);
		expect(root.matches('.is-exiting')).toBe(true);
		expect(pane?.hasAttribute('inert')).toBe(true);
		expect(root.querySelectorAll('.lt-card').length).toBeGreaterThan(0);
		expect(edges?.querySelectorAll('path').length).toBeGreaterThan(0);
		for (const observer of [...cardResizes, ...intersections]) expect(observer.disconnect).toHaveBeenCalledTimes(1);
		expect(f.workspaceEvents.count('active-leaf-change')).toBe(listeners);
		expect(frames.pending).toBe(false);
		card.click();
		expect(f.open).not.toHaveBeenCalled();
		expect(clock.framesFor(edges)).toEqual(fadeOut);
		expect(clock.framesFor(pane)).toBeUndefined();
		await clock.advance(84);
		expect(clock.framesFor(pane)).toEqual([{ transform: 'none', opacity: 1 }, { transform: 'translateX(24px)', opacity: 0 }]);
		expect(edges?.querySelectorAll('path').length).toBeGreaterThan(0);
		expect(root.querySelectorAll('.lt-card').length).toBeGreaterThan(0);
		expect(f.manager.debugStats().frames).toBe(freeze);
		await clock.advance(189);
		// The fixture draws the caret of position 0 at 20px from the top edge.
		expect(anchor).toHaveBeenCalledExactlyOnceWith(EditorSelection.cursor(0, 1), { y: 'start', yMargin: 20 });
		expect(dispatch.mock.calls.slice(dispatchCount)).toEqual([[{ effects: anchor.mock.results[0]?.value }]]);
		expect(f.view.containerEl.querySelector('[class*="lt-"]')).toBeNull();
		expect(f.contentEl.style.getPropertyValue('--lt-left-w')).toBe('');
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it('isolates a pending Markdown render as soon as toggle exit freezes the card', async () => {
		const f = fixture({ previewRendering: 'markdown' });
		let complete!: () => void;
		const cleanup = vi.fn();
		const render = vi.spyOn(MarkdownRenderer, 'render').mockImplementation((_app, _md, el, _path, component) => {
			component.register(cleanup);
			return new Promise<void>(resolve => {
				complete = () => {
					el.setText('Late Markdown');
					resolve();
				};
			});
		});
		f.manager.toggle(f.leaf);
		await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
		const card = f.contentEl.querySelector('.lt-card-right')!;
		expect(card.querySelector('.lt-preview-md')).not.toBeNull();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		expect(card.isConnected).toBe(true);
		const frozen = card.innerHTML;
		complete();
		await clock.advance();
		expect(card.isConnected).toBe(true);
		expect(card.innerHTML).toBe(frozen);
		expect(card.querySelector('.lt-preview-md')).toBeNull();
		expect(cleanup).toHaveBeenCalledTimes(1);
		await clock.advance(273);
		expect(cleanup).toHaveBeenCalledTimes(1);
		f.manager.dispose();
	});

	it('finishes a departing source overlay before clearing its editor registry on dispose', async () => {
		const f = await backlinkFixture({ animationMs: 420 });
		const clock = motionClock();
		const scrollSnapshot = vi.fn(() => EditorView.scrollIntoView(0));
		Object.assign(f.editor!, { scrollSnapshot });
		const clear = vi.spyOn(f.registry, 'clear');
		f.manager.toggle(f.leaf);
		expect(f.root.matches('.is-exiting')).toBe(true);
		f.manager.dispose();
		expect(scrollSnapshot).toHaveBeenCalledBefore(clear);
		expect(f.root.isConnected).toBe(false);
		expect(clock.active.size).toBe(0);
	});

	it('preserves the reading position when the hidden source editor stays connected during exit', async () => {
		const f = fixture({}, 1100, true);
		const oldEditor = f.registry.get(f.view)!;
		const snapshot = vi.fn(() => EditorView.scrollIntoView(0));
		Object.assign(oldEditor, { scrollSnapshot: snapshot, dispatch: vi.fn() });
		const getScroll = vi.spyOn(f.view.previewMode, 'getScroll').mockReturnValue(37);
		f.manager.toggle(f.leaf);
		snapshot.mockClear();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		vi.spyOn(f.view, 'getMode').mockReturnValue('preview');
		expect(oldEditor.dom.isConnected).toBe(true);
		await clock.advance(273);
		expect(snapshot).not.toHaveBeenCalled();
		expect(getScroll).toHaveBeenCalledTimes(1);
		expect(f.restore).toHaveBeenCalledExactlyOnceWith(37);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.dispose();
	});

	it.each(['preview', 'source'] as const)('preserves the current editor position after switching from %s or replacing its editor', async mode => {
		const f = fixture({}, 1100, mode === 'source');
		const oldEditor = f.registry.get(f.view);
		const oldAnchor = vi.fn(() => [{ from: 0, top: 0, bottom: 20, type: BlockType.Text }]);
		if (oldEditor) {
			Object.defineProperty(oldEditor, 'viewportLineBlocks', { get: oldAnchor });
			Object.assign(oldEditor, { dispatch: vi.fn(), coordsAtPos: () => ({ top: 0, left: 0, right: 0 }) });
		}
		f.manager.toggle(f.leaf);
		oldAnchor.mockClear();
		f.restore.mockClear();
		const getScroll = vi.spyOn(f.view.previewMode, 'getScroll');
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		vi.spyOn(f.view, 'getMode').mockReturnValue('source');
		const block = vi.fn(() => [{ from: 5, top: -4, bottom: 16, type: BlockType.Text }]);
		const dispatch = vi.fn();
		const scrollDOM = f.contentEl.createDiv();
		Object.defineProperty(scrollDOM, 'clientHeight', { value: 500 });
		const replacement = { dom: f.contentEl.createDiv(), scrollDOM, documentTop: 0, state: { doc: {} }, dispatch,
			lineBlockAtHeight: () => ({}), coordsAtPos: () => ({ top: -4, left: 0, right: 0 }) };
		Object.defineProperty(replacement, 'viewportLineBlocks', { get: block });
		f.registry.register(f.view, replacement as unknown as EditorView);
		const anchor = vi.spyOn(EditorView, 'scrollIntoView');
		await clock.advance(273);
		expect(block).toHaveBeenCalledTimes(1);
		expect(anchor).toHaveBeenCalledExactlyOnceWith(EditorSelection.cursor(5, 1), { y: 'start', yMargin: -4 });
		expect(dispatch).toHaveBeenCalledExactlyOnceWith({ effects: anchor.mock.results[0]?.value });
		expect(oldAnchor).not.toHaveBeenCalled();
		expect(getScroll).not.toHaveBeenCalled();
		expect(f.restore).not.toHaveBeenCalled();
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.dispose();
	});

	it.each(['close', 'replace view'])('skips old source position preservation on %s during exit', reason => {
		const f = fixture({}, 1100, true);
		const editor = f.registry.get(f.view)!;
		const snapshot = vi.fn(() => EditorView.scrollIntoView(0));
		const dispatch = vi.fn();
		Object.assign(editor, { scrollSnapshot: snapshot, dispatch });
		f.manager.toggle(f.leaf);
		snapshot.mockClear();
		dispatch.mockClear();
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		if (reason === 'close') f.leaves.splice(0);
		else Object.assign(f.leaf, { view: {} });
		expect(editor.dom.isConnected).toBe(true);
		f.workspaceEvents.emit('layout-change');
		expect(snapshot).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(clock.active.size).toBe(0);
		f.manager.dispose();
	});

	it.each(['timer', 'toggle again', 'close', 'replace view', 'detached host', 'window migration', 'dispose'])('finishes a stalled exit on %s', async reason => {
		const f = fixture();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		const clock = motionClock();
		clock.stall();
		f.restore.mockClear();
		const getScroll = vi.spyOn(f.view.previewMode, 'getScroll');
		f.manager.toggle(f.leaf);
		expect(root.matches('.is-exiting')).toBe(true);
		if (reason === 'timer') {
			await clock.advance(422);
			expect(root.isConnected).toBe(true);
			await clock.advance(1);
		} else if (reason === 'toggle again') f.manager.toggle(f.leaf);
		else if (reason === 'detached host') {
			f.contentEl.remove();
			await clock.advance(423);
		}
		else if (reason === 'window migration') notifyWindowMigrated(f.contentEl);
		else if (reason === 'dispose') f.manager.dispose();
		else {
			if (reason === 'close') f.leaves.splice(0);
			else Object.assign(f.leaf, { view: {} });
			f.workspaceEvents.emit('layout-change');
		}
		expect(root.isConnected).toBe(false);
		expect(root.parentElement).toBeNull();
		expect(f.contentEl.querySelectorAll('.lt-root')).toHaveLength(reason === 'toggle again' ? 1 : 0);
		expect([...clock.active].every(effect => !root.contains(effect.el))).toBe(true);
		if (reason === 'close' || reason === 'replace view' || reason === 'detached host') {
			expect(getScroll).not.toHaveBeenCalled();
			expect(f.restore).not.toHaveBeenCalled();
		} else expect(f.restore).toHaveBeenCalledWith(15);
		f.manager.dispose();
	});

	it('completes a fresh entry and curve reveal when re-enabled during exit', async () => {
		const f = fixture();
		const frames = scheduledFrames();
		f.manager.toggle(f.leaf);
		const oldRoot = f.contentEl.querySelector('.lt-root')!;
		const clock = motionClock();
		f.manager.toggle(f.leaf);
		expect(oldRoot.matches('.is-exiting')).toBe(true);
		expect(clock.framesFor(oldRoot.querySelector('.lt-edges'))).toEqual(fadeOut);
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		expect(root).not.toBe(oldRoot);
		expect(oldRoot.parentElement).toBeNull();
		await completeEntry(f, frames, clock, root);
		f.manager.dispose();
	});

	it.each(['zero duration', 'reduced motion', 'IME'])('uses immediate mode and external changes with %s', async reason => {
		const f = await backlinkFixture({ animationMs: reason === 'zero duration' ? 0 : 420 });
		const clock = motionClock();
		if (reason === 'reduced motion') vi.stubGlobal('matchMedia', () => ({ matches: true }));
		if (reason === 'IME') Object.defineProperty(f.editor, 'composing', { value: true });
		const write = vi.spyOn(TriptychFrame.prototype, 'write');
		f.manager.toggle(f.leaf);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		f.manager.toggle(f.leaf);
		const root = f.contentEl.querySelector('.lt-root')!;
		await clock.advance();
		f.frames.run();
		externalOpen(f, f.target);
		await clock.advance();
		f.frames.run();
		externalOpen(f, f.center);
		await clock.advance();
		f.frames.run();
		root.querySelectorAll<HTMLElement>('.lt-snippet')[1]!.click();
		await clock.advance();
		expect(f.open).toHaveBeenCalledTimes(1);
		expect(f.view.file).toBe(f.target);
		f.frames.run();
		await clock.advance();
		f.frames.run();
		f.frames.run();
		await clock.advance();
		expect(write).toHaveBeenCalledTimes(6);
		expect(mountedMotion(f)).toBeNull();
		expect(root.matches('.is-transitioning, .is-arriving')).toBe(false);
		expect(root.querySelector('[inert]')).toBeNull();
		f.manager.toggle(f.leaf);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(clock.animate).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it.each(['zero duration', 'reduced motion', 'IME'])('uses immediate mode and external changes in the default fixture with %s', async reason => {
		const f = reason === 'IME' ? await backlinkFixture({ animationMs: 420 }) : fixture({ animationMs: reason === 'zero duration' ? 0 : 420 });
		const clock = motionClock();
		if (reason === 'reduced motion') vi.stubGlobal('matchMedia', () => ({ matches: true }));
		if (reason === 'IME') {
			Object.defineProperty(f.registry.get(f.view), 'composing', { value: true });
			f.manager.toggle(f.leaf);
		}
		f.manager.toggle(f.leaf);
		externalOpen(f, f.target);
		await clock.advance();
		f.manager.toggle(f.leaf);
		expect(f.contentEl.querySelector('.lt-root')).toBeNull();
		expect(clock.animate).not.toHaveBeenCalled();
		f.manager.dispose();
	});

	it('makes exiting panes transparent to pointer hit testing in CSS', () => {
		const style = document.head.createEl('style', { text: readFileSync('styles.css', 'utf8') });
		const root = document.body.createDiv({ cls: 'lt-root' });
		const pane = root.createDiv({ cls: 'lt-pane' });
		try {
			expect(getComputedStyle(pane).pointerEvents).toBe('auto');
			root.addClass('is-exiting');
			expect(getComputedStyle(pane).pointerEvents).toBe('none');
		} finally {
			style.remove();
		}
	});
});
