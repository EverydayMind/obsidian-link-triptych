// @vitest-environment jsdom
import type { App, Scope, WorkspaceLeaf } from 'obsidian';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { CardModel, Side } from '../../src/model/types';
import { capture } from '../../src/view/cardMotion';
import { TransitionRun } from '../../src/view/focusTransition';
import { HostOverlay } from '../../src/view/hostOverlay';
import { TransitionReadiness } from '../../src/view/transitionReadiness';
import { installObsidianDom } from '../mocks/obsidianDom';

const activeAnimations = new Set<Animation>();
const animate = vi.fn(function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
	let resolve!: () => void;
	let reject!: (error: DOMException) => void;
	const animation = {
		el: this, frames, options,
		finished: new Promise<void>((done, fail) => { resolve = done; reject = fail; }),
		finish: () => { window.clearTimeout(timer); resolve(); },
		cancel: () => {
			window.clearTimeout(timer);
			activeAnimations.delete(animation as unknown as Animation);
			reject(new DOMException('Cancelled', 'AbortError'));
		},
	};
	activeAnimations.add(animation as unknown as Animation);
	const timer = window.setTimeout(animation.finish, options.duration as number);
	return animation;
});

beforeAll(() => installObsidianDom(window));
beforeEach(() => {
	vi.useFakeTimers();
	Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true });
});
afterEach(() => {
	for (const animation of activeAnimations) animation.cancel();
	Reflect.deleteProperty(Element.prototype, 'animate');
	document.body.empty();
	vi.useRealTimers();
	vi.restoreAllMocks();
	animate.mockClear();
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => { resolve = done; });
	return { promise, resolve };
}

function fixture(changes: Partial<ConstructorParameters<typeof TransitionRun>[0]> = {}) {
	const container = document.body.createDiv();
	const contentEl = container.createDiv();
	const host = new HostOverlay({ containerEl: container, contentEl }, { left: 'Left', right: 'Right' }, { left: 'Show left', right: 'Show right' });
	const overlay = host.mount();
	host.setFit({ kind: 'full', left: { mode: 'open', width: 300 }, right: { mode: 'open', width: 300 } });
	const leaf = {} as WorkspaceLeaf;
	const activeListeners = new Set<(leaf: WorkspaceLeaf | null) => void>();
	const scopes: Scope[] = [];
	const pushScope = vi.fn((scope: Scope) => scopes.push(scope));
	const popScope = vi.fn((scope: Scope) => scopes.splice(scopes.indexOf(scope), 1));
	const workspace = {
		activeLeaf: leaf as WorkspaceLeaf | null,
		on: (_name: string, listener: (leaf: WorkspaceLeaf | null) => void) => {
			activeListeners.add(listener);
			return listener;
		},
		offref: (listener: (leaf: WorkspaceLeaf | null) => void) => activeListeners.delete(listener),
	};
	const app = { workspace, keymap: { pushScope, popScope } } as unknown as App;
	const makeCard = (side: Side, key: string, title: string, matchKey = key) => ({
		side, key, matchKey, target: { title, path: title + '.md' },
	}) as CardModel;
	const addRow = (side: Side, x: number, y: number, card: CardModel | null) => {
		const el = overlay[side].track.createDiv({ cls: card ? 'lt-card' : 'lt-more', attr: { tabindex: 0 } });
		Object.defineProperty(el, 'getBoundingClientRect', { value: () => new DOMRect(x, y, 200, 50) });
		return { card, el };
	};
	const clicked = makeCard('right', 'destination', '<Destination>');
	const selected = addRow('right', 810, 70, clicked);
	selected.el.createDiv({ cls: 'lt-preview', text: '<text>'.repeat(70) });
	const oldMatch = addRow('right', 810, 130, makeCard('right', 'old-match', 'Related', 'match'));
	const nextMatch = addRow('right', 810, 190, makeCard('right', 'new-match', 'Related', 'match'));
	const oldCenter = addRow('left', 30, 100, makeCard('left', 'old-center', 'Origin'));
	const summary = addRow('left', 30, 160, null);
	const rows = vi.fn((side: Side, arriving: boolean) => {
		expect(overlay.root.classList.contains('is-transitioning')).toBe(true);
		expect(overlay[side].pane.hasAttribute('inert')).toBe(true);
		if (arriving && side === 'right') expect(activeAnimations.size).toBe(0);
		if (!arriving) expect(activeAnimations.size).toBe(0);
		if (side === 'right') return arriving ? [nextMatch] : [selected, oldMatch];
		return arriving ? [oldCenter, summary] : [];
	});
	vi.spyOn(overlay.right.scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(807, 60, 300, 450));
	vi.spyOn(overlay.left.scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 60, 300, 450));
	vi.spyOn(overlay.root, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 1100, 500));
	const originalRect = Element.prototype.getBoundingClientRect;
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
		return this.classList.contains('lt-curtain') ? new DOMRect(310, 20, 500, 500) : originalRect.call(this);
	});
	const open = vi.fn(async () => true);
	const whenPlaced = vi.fn(async () => true);
	const scroll = vi.fn();
	const arrived = vi.fn();
	const focus = vi.fn();
	const onCancel = vi.fn();
	const onEnd = vi.fn();
	const onReveal = vi.fn();
	const atDestination = vi.fn(() => true);
	const options = {
		app, leaf, overlay, container, card: clicked, origin: 'Origin.md', mode: 'source' as const, rows,
		animationMs: 420, composing: false, open, atDestination, whenPlaced, scroll,
		isActive: () => workspace.activeLeaf === leaf,
		sides: ['left', 'right'] as const,
		whenSettled: async () => true, arrived, focus, onCancel, onEnd, onReveal, ...changes,
	};
	return {
		run: new TransitionRun(options), options, open, whenPlaced, scroll, arrived, focus, onCancel, onEnd, atDestination,
		overlay, onReveal, scopes, pushScope, popScope, selected, rows, activeListeners, nextMatch, oldCenter, summary, addRow, makeCard,
		setActive(active: WorkspaceLeaf | null) {
			workspace.activeLeaf = active;
			for (const listener of activeListeners) listener(active);
		},
	};
}

function expectClean(f: ReturnType<typeof fixture>) {
	expect(f.overlay.root.classList.contains('is-transitioning')).toBe(false);
	expect(f.overlay.root.querySelector('[inert], .lt-curtain, .lt-ghost')).toBeNull();
	expect(f.scopes).toHaveLength(0);
	expect(f.activeListeners.size).toBe(0);
	expect(activeAnimations.size).toBe(0);
}

it('does not capture or measure a rail even if its rows have visible rectangles', () => {
	const f = fixture();
	f.overlay.left.pane.addClass('is-rail');
	const rows = vi.fn((side: Side) => [side === 'left' ? f.oldCenter : f.selected]);
	const measure = vi.spyOn(f.overlay.left.scroller, 'getBoundingClientRect');
	const result = capture(f.overlay, new DOMRect(0, 0, 1100, 500), ['left', 'right'], rows, true);
	expect(result.map(row => row.card?.key)).toEqual(['destination']);
	expect(rows).toHaveBeenCalledExactlyOnceWith('right', true, undefined);
	expect(measure).not.toHaveBeenCalled();
});

it('captures before leaving, opens after leaving, then cancels effects before measuring arrival', async () => {
	const f = fixture();
	f.selected.el.focus();
	const finished = f.run.start();
	expect(document.activeElement).toBe(document.body);
	expect(f.pushScope).toHaveBeenCalledTimes(1);
	expect(animate).toHaveBeenCalledTimes(6);
	expect(f.overlay.veil.parentElement).toBe(f.overlay.root);
	const ghost = f.overlay.ghosts.querySelector('.lt-ghost')!;
	expect(ghost.textContent).toBe('<Destination>' + '<text>'.repeat(50));
	expect(ghost.querySelector('text')).toBeNull();
	expect(animate.mock.results.find(({ value }) => value.el === f.overlay.left.track)?.value.frames)
		.toEqual([{ opacity: 1 }, { opacity: 0 }]);
	await vi.advanceTimersByTimeAsync(188);
	expect(f.open).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(f.open).toHaveBeenCalledTimes(1);
	expect(f.scroll).toHaveBeenCalledTimes(1);
	expect(f.rows.mock.calls.map(([side, arrival]) => [side, arrival]))
		.toEqual([['right', false], ['left', false], ['right', true], ['left', true]]);
	expect(animate.mock.results.find(({ value }) => value.el === f.nextMatch.el)?.value.frames[0])
		.toEqual({ opacity: 0.35, transform: 'translate(0px, -60px)' });
	expect(animate.mock.results.find(({ value }) => value.el === f.oldCenter.el)?.value.frames)
		.toEqual([{ opacity: 0 }, { opacity: 0 }]);
	expect(animate.mock.results.find(({ value }) => value.el === f.summary.el)?.value.frames[0])
		.toEqual({ opacity: 0, transform: 'translateX(-16px)' });
	const edges = animate.mock.results.filter(({ value }) => value.el === f.overlay.edges);
	expect(edges.at(-1)?.value.frames).toEqual([{ opacity: 0 }, { opacity: 0 }]);
	expect(f.onReveal).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(231);
	await finished;
	expect(f.focus).toHaveBeenCalledTimes(1);
	expect(f.arrived).toHaveBeenCalledBefore(f.focus);
	expect(f.focus).toHaveBeenCalledBefore(f.onReveal);
	expect(f.popScope).toHaveBeenCalledBefore(f.onReveal);
	expect(f.popScope).toHaveBeenCalledTimes(1);
	expectClean(f);
});

it('flies a backlink snippet to the center and sends the old center from the resized curtain', async () => {
	const f = fixture();
	const clicked = f.makeCard('left', 'backlink', 'Destination');
	const selected = f.addRow('left', 30, 70, clicked);
	selected.el.createDiv({ cls: 'lt-snippets', text: 'The backlink snippet' });
	selected.el.createDiv({ cls: 'lt-preview', text: 'The preview' });
	const left = f.addRow('left', 30, 160, f.makeCard('left', 'new-left', 'Left'));
	const right = f.addRow('right', 810, 160, f.makeCard('right', 'new-right', 'Right'));
	const origin = f.addRow('right', 810, 100, f.makeCard('right', 'old-center', 'Origin'));
	const run = new TransitionRun({ ...f.options, card: clicked, rows: (side, arriving) => {
		if (side === 'left') return arriving ? [left] : [selected];
		return arriving ? [origin, right] : [];
	} });
	const finished = run.start();
	const curtain = f.overlay.ghosts.querySelector('.lt-curtain')!;
	expect(f.overlay.ghosts.querySelector('.lt-ghost .lt-preview')?.textContent).toBe('The backlink snippet');
	const wheel = () => f.overlay.veil.dispatchEvent(new WheelEvent('wheel', { cancelable: true }));
	expect(wheel()).toBe(false);
	Object.defineProperty(curtain, 'getBoundingClientRect', { value: () => new DOMRect(350, 30, 400, 450) });
	await vi.advanceTimersByTimeAsync(189);
	const frameFor = (el: Element) => animate.mock.results.find(({ value }) => value.el === el)?.value.frames[0];
	expect(frameFor(left.el)).toEqual({ opacity: 0, transform: 'translateX(-16px)' });
	expect(frameFor(right.el)).toEqual({ opacity: 0, transform: 'translateX(16px)' });
	const ghosts = f.overlay.ghosts.querySelectorAll('.lt-ghost');
	expect(ghosts).toHaveLength(2);
	expect(ghosts[1]!.textContent).toBe('Origin');
	expect(frameFor(ghosts[1]!)).toEqual({ transform: 'translate(-460px, -70px) scale(2, 9)' });
	await vi.advanceTimersByTimeAsync(231);
	await finished;
	expect(wheel()).toBe(true);
	expectClean(f);
});

it('releases all input locks when the first blur cancels synchronously', async () => {
	const f = fixture();
	f.selected.el.focus();
	f.selected.el.addEventListener('blur', () => f.run.cancel(), { once: true });
	await f.run.start();
	expect(f.open).not.toHaveBeenCalled();
	expect(animate).not.toHaveBeenCalled();
	expectClean(f);
});

it('blurs focus reclaimed during open and restores it once after arrival', async () => {
	const gate = deferred<boolean>();
	const f = fixture({ animationMs: 0, whenPlaced: () => gate.promise });
	const editor = f.options.container.createDiv({ attr: { tabindex: 0 } });
	f.open.mockImplementation(async () => { editor.focus(); return true; });
	const finished = f.run.start();
	await vi.advanceTimersByTimeAsync(0);
	expect(document.activeElement).toBe(document.body);
	expect(f.focus).not.toHaveBeenCalled();
	gate.resolve(true);
	await finished;
	expect(f.arrived).toHaveBeenCalledBefore(f.focus);
	expect(f.focus).toHaveBeenCalledTimes(1);
	expectClean(f);
});

it('restores focus when the document has no active element', async () => {
	const f = fixture({ animationMs: 0 });
	vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null);
	await f.run.start();
	expect(f.focus).toHaveBeenCalledTimes(1);
});

it.each(['zero duration', 'reduced motion', 'composing', 'missing animate'])('locks input and scrolls with %s', async kind => {
	if (kind === 'missing animate') Reflect.deleteProperty(Element.prototype, 'animate');
	if (kind === 'reduced motion') {
		Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
	}
	const f = fixture({ animationMs: kind === 'zero duration' ? 0 : 420, composing: kind === 'composing' });
	try {
		const finished = f.run.start();
		expect(f.pushScope).toHaveBeenCalledTimes(1);
		expect((f.scopes[0] as unknown as { handle(key: string): boolean }).handle('p')).toBe(false);
		await finished;
		expect(f.scroll).toHaveBeenCalledTimes(1);
		expect(f.focus).toHaveBeenCalledTimes(1);
		expect(animate).not.toHaveBeenCalled();
		expectClean(f);
		expect(f.onReveal).not.toHaveBeenCalled();
	} finally {
		if (kind === 'reduced motion') Reflect.deleteProperty(window, 'matchMedia');
	}
});

it('clears visuals immediately on Escape while keeping input blocked until placement and scroll', async () => {
	const gate = deferred<boolean>();
	const f = fixture({ whenPlaced: () => gate.promise });
	const finished = f.run.start();
	expect((f.scopes[0] as unknown as { handle(key: string): boolean }).handle('Escape')).toBe(false);
	expect(f.overlay.ghosts.children).toHaveLength(0);
	expect(activeAnimations.size).toBe(0);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.open).toHaveBeenCalledTimes(1);
	expect(f.scopes).toHaveLength(1);
	expect(f.overlay.left.pane.hasAttribute('inert')).toBe(true);
	gate.resolve(true);
	await finished;
	expect(f.scroll).toHaveBeenCalledTimes(1);
	expect(f.focus).toHaveBeenCalledTimes(1);
	expectClean(f);
});

it('moves the input lock to panes mounted again while the open is pending and releases them at the end', async () => {
	const gate = deferred<boolean>();
	const f = fixture({ whenPlaced: () => gate.promise });
	const finished = f.run.start();
	f.run.finish();
	await vi.advanceTimersByTimeAsync(0);
	// The panes come back in the same view.
	const contentEl = f.options.container.createDiv();
	const host = new HostOverlay({ containerEl: f.options.container, contentEl }, { left: 'Left', right: 'Right' }, { left: 'Show left', right: 'Show right' });
	const next = host.mount();
	const focused = next.right.scroller;
	focused.tabIndex = 0;
	focused.focus();
	f.run.adopt(next);
	expect(next.root.classList.contains('is-transitioning')).toBe(true);
	expect(next.left.pane.hasAttribute('inert') && next.right.pane.hasAttribute('inert')).toBe(true);
	expect(f.overlay.root.classList.contains('is-transitioning')).toBe(false);
	expect(f.overlay.left.pane.hasAttribute('inert')).toBe(false);
	expect(document.activeElement).not.toBe(focused);
	gate.resolve(true);
	await finished;
	expect(f.scroll).toHaveBeenCalledTimes(1);
	expect(next.root.classList.contains('is-transitioning')).toBe(false);
	expect(next.left.pane.hasAttribute('inert') || next.right.pane.hasAttribute('inert')).toBe(false);
	expect(f.scopes).toHaveLength(0);
});

it('cancels without focus or destination scroll and cannot clear a later run on the same overlay', async () => {
	const gate = deferred<boolean>();
	const f = fixture({ whenPlaced: () => gate.promise });
	const finished = f.run.start();
	await vi.advanceTimersByTimeAsync(189);
	f.run.cancel();
	expectClean(f);
	const next = new TransitionRun({ ...f.options, whenPlaced: async () => true });
	const nextFinished = next.start();
	gate.resolve(true);
	await finished;
	expect(f.overlay.root.classList.contains('is-transitioning')).toBe(true);
	expect(f.overlay.ghosts.querySelectorAll('.lt-ghost')).toHaveLength(1);
	expect(f.scroll).not.toHaveBeenCalled();
	expect(f.focus).not.toHaveBeenCalled();
	next.cancel();
	await nextFinished;
	expectClean(f);
});

it.each(['open', 'placement'])('releases input at the cap while waiting for %s and ignores late completion', async phase => {
	const gate = deferred<boolean>();
	const f = fixture(phase === 'open' ? { open: () => gate.promise } : { whenPlaced: () => gate.promise });
	const finished = f.run.start();
	await vi.advanceTimersByTimeAsync(189 + 1499);
	expect(f.scopes).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(1);
	expectClean(f);
	const editor = f.options.container.createDiv({ attr: { tabindex: 0 } });
	editor.focus();
	gate.resolve(true);
	await vi.advanceTimersByTimeAsync(231);
	await finished;
	if (phase === 'open') expect(f.whenPlaced).not.toHaveBeenCalled();
	expect(document.activeElement).toBe(editor);
	expect(f.scroll).not.toHaveBeenCalled();
	expect(f.focus).not.toHaveBeenCalled();
	expect(f.arrived).not.toHaveBeenCalled();
});

it('allows a 1500ms transition to finish after a load that nearly reaches the cap', async () => {
	const gate = deferred<boolean>();
	const f = fixture({ animationMs: 1500, whenPlaced: () => gate.promise });
	const finished = f.run.start();
	await vi.advanceTimersByTimeAsync(675 + 1499);
	gate.resolve(true);
	await vi.advanceTimersByTimeAsync(824);
	expect(f.focus).not.toHaveBeenCalled();
	expect(f.overlay.root.classList.contains('is-transitioning')).toBe(true);
	await vi.advanceTimersByTimeAsync(1);
	await finished;
	expect(f.focus).toHaveBeenCalledTimes(1);
	expectClean(f);
});

it('pops the scope as soon as another leaf is active', async () => {
	const f = fixture();
	const finished = f.run.start();
	f.setActive(null);
	expect(f.popScope).toHaveBeenCalledTimes(1);
	expect(f.overlay.right.pane.hasAttribute('inert')).toBe(true);
	await vi.advanceTimersByTimeAsync(420);
	await finished;
	expect(f.popScope).toHaveBeenCalledTimes(1);
	expectClean(f);
});

it('requests quiet frames to wait for a missing editor and to settle only after stable curve geometry', async () => {
	const request = vi.fn();
	const state = new TransitionReadiness(request);
	state.modelLoaded('Destination.md', 1);
	const placed = vi.fn();
	void state.whenPlaced('Destination.md', 1).then(placed);
	expect(request).toHaveBeenCalledTimes(1);
	state.written('Destination.md', 1, true, { V: 0, pending: false });
	expect(request).toHaveBeenCalledTimes(2);
	await Promise.resolve();
	expect(placed).not.toHaveBeenCalled();
	state.written('Destination.md', 1, true, { V: 0, pending: false });
	await expect(state.whenPlaced('Destination.md', 1)).resolves.toBe(true);
	expect(placed).toHaveBeenCalledWith(true);
	const settled = vi.fn();
	void state.whenSettled(window).then(settled);
	expect(request).toHaveBeenCalledTimes(3);
	state.written('Destination.md', 1, false, { V: 5, pending: false });
	state.written('Destination.md', 1, false, { V: 15, pending: false });
	state.written('Destination.md', 1, false, { V: 15, pending: true });
	await Promise.resolve();
	expect(settled).not.toHaveBeenCalled();
	expect(request).toHaveBeenCalledTimes(6);
	state.written('Destination.md', 1, false, { V: 15, pending: false });
	await Promise.resolve();
	expect(settled).toHaveBeenCalledTimes(1);
});

it('waits for model loading without requesting empty or stale placement frames', async () => {
	const request = vi.fn();
	const state = new TransitionReadiness(request);
	const placed = state.whenPlaced('Destination.md', 2);
	expect(request).not.toHaveBeenCalled();
	state.written('Destination.md', 2, false, { V: 0, pending: false });
	state.modelLoaded('Origin.md', 1);
	state.written('Origin.md', 1, false, { V: 0, pending: false });
	expect(request).not.toHaveBeenCalled();
	state.modelLoaded('Destination.md', 2);
	state.written('Destination.md', 2, false, { V: 0, pending: false });
	await expect(placed).resolves.toBe(true);
});
it('settles at the frame or time limit and releases a failed generation immediately', async () => {
	const state = new TransitionReadiness(vi.fn());
	const failed = state.whenPlaced('Destination.md', 1);
	state.modelFailed(1);
	await expect(failed).resolves.toBe(false);
	await expect(state.whenPlaced('Destination.md', 1)).resolves.toBe(false);

	const framed = state.whenSettled(window);
	for (let V = 0; V < 5; V++) state.written('Destination.md', 2, false, { V, pending: true });
	await framed;
	const settled = vi.fn();
	void state.whenSettled(window).then(settled);
	await vi.advanceTimersByTimeAsync(249);
	expect(settled).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(settled).toHaveBeenCalledTimes(1);
});

it('cancels only the specified owner and rejects old placement from model loads and writes', async () => {
	const request = vi.fn();
	const state = new TransitionReadiness(request);
	const first = {};
	const second = {};
	const canceled = state.whenPlaced('First.md', 2, first);
	const settling = state.whenSettled(window, first);
	const kept = state.whenPlaced('Second.md', 2, second);
	const drawn = state.whenDrawn(second);
	state.cancelWaits(first);
	await expect(canceled).resolves.toBe(false);
	await settling;
	state.modelLoaded('Second.md', 2);
	state.written('Second.md', 2, false, { V: 0, pending: false });
	await expect(kept).resolves.toBe(true);
	await expect(drawn).resolves.toBe(true);

	const staleLoad = state.whenPlaced('Third.md', 3, first);
	state.modelLoaded('Fourth.md', 4);
	await expect(staleLoad).resolves.toBe(false);
	const staleWrite = state.whenPlaced('Fourth.md', 4, second);
	state.written('Fifth.md', 5, false, { V: 0, pending: false });
	await expect(staleWrite).resolves.toBe(false);
	await expect(state.whenPlaced('Second.md', 2, second)).resolves.toBe(false);
});

it('counts only writes started after the draw request and waits for idle geometry or five writes', async () => {
	const state = new TransitionReadiness(vi.fn());
	const owner = {};
	const write = state.startWrite();
	const resolveDraw = vi.fn();
	const first = state.whenDrawn(owner).then(resolveDraw);
	state.written('Center.md', 1, false, { V: 0, pending: false }, write);
	await vi.advanceTimersByTimeAsync(2000);
	expect(resolveDraw).not.toHaveBeenCalled();
	state.written('Center.md', 1, false, { V: 0, pending: true });
	await Promise.resolve();
	expect(resolveDraw).not.toHaveBeenCalled();
	state.written('Center.md', 1, false, { V: 0, pending: false });
	await first;
	expect(resolveDraw).toHaveBeenCalledExactlyOnceWith(true);

	resolveDraw.mockClear();
	const capped = state.whenDrawn(owner).then(resolveDraw);
	for (let count = 0; count < 4; count++) state.written('Center.md', 1, false, { V: 0, pending: true });
	await Promise.resolve();
	expect(resolveDraw).not.toHaveBeenCalled();
	state.written('Center.md', 1, false, { V: 0, pending: true });
	await capped;
	expect(resolveDraw).toHaveBeenCalledExactlyOnceWith(true);
	const canceled = state.whenDrawn(owner);
	state.cancelWaits();
	await expect(canceled).resolves.toBe(false);
});
