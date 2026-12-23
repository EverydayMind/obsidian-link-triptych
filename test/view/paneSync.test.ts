// @vitest-environment jsdom

import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { PaneSync } from '../../src/view/paneSync';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));
afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

function fixture(enabled = true) {
	const scroller = document.body.createDiv();
	scroller.tabIndex = 0;
	let top = 0;
	let now = 0;
	let scrollHeight = 1000;
	let viewport = 200;
	const write = vi.fn((value: number) => { top = Math.min(Math.max(0, value), Math.max(0, scrollHeight - scroller.clientHeight)); });
	const change = vi.fn();
	Object.defineProperties(scroller, {
		scrollTop: { get: () => top, set: write },
		clientHeight: { get: () => viewport },
		scrollHeight: { get: () => scrollHeight },
	});
	vi.spyOn(window.performance, 'now').mockImplementation(() => now);
	const sync = new PaneSync('left', scroller, enabled, change);
	const options = { resyncOnCenterScroll: true, resyncMs: 250, reducedMotion: false };
	const defaults = { V: 500, Rc: 1000, Hc: 400, controls: [], S: 1000, options,
		centerScroll: null, layoutChanged: false, firstVisible: null };
	return {
		sync, scroller, write, change, options,
		setViewport(value: number) { viewport = value; },
		scroll(value: number, at: number, input?: 'wheel' | 'touchmove' | (() => void)) {
			now = at;
			if (typeof input === 'function') input();
			else if (input) scroller.dispatchEvent(new Event(input));
			top = value;
			scroller.dispatchEvent(new Event('scroll'));
		},
		frame(at: number, input: Partial<Parameters<PaneSync['compute']>[0]> = {}) {
			now = at;
			sync.read(now);
			sync.compute({ ...defaults, now, ...input });
			if (input.layoutChanged) {
				scrollHeight = input.S ?? defaults.S;
				const max = Math.max(0, scrollHeight - scroller.clientHeight);
				if (top > max) {
					top = max;
					scroller.dispatchEvent(new Event('scroll'));
				}
			}
			sync.write();
		},
	};
}

it.each([
	['cut from the old end', 1000, 300, undefined, 'attached'],
	['cut from the old end with a wheel', 1000, 300, 'wheel', 'detached'],
	['moved down to the new end', 0, 300, undefined, 'detached'],
	['moved to the end without growth', 0, 200, undefined, 'detached'],
] as const)('classifies a focused card scroll %s', (_kind, V, viewport, input, mode) => {
	const f = fixture();
	f.frame(10, { V, centerScroll: 'user' });
	expect(f.scroller.scrollTop).toBe(V * 0.8);
	const card = f.scroller.createEl('button');
	card.focus();
	f.setViewport(viewport);
	f.scroll(1000 - viewport, 20, input);
	f.frame(21);
	expect(f.sync.mode).toBe(mode);
});

const foldCases = [
	{ mode: 'attached', same: 400, recenter: 400, resync: 400 },
	{ mode: 'catching-up', same: 400, recenter: 400, resync: 400 },
	{ mode: 'detached', same: 120, recenter: 400, resync: 400 },
	{ mode: 'locked-off', same: 120, recenter: 0, resync: 400 },
] as const;

for (const { mode, ...targets } of foldCases) {
	it.each(['same', 'recenter', 'resync'] as const)(`restores ${mode} on unfold with %s`, event => {
		const f = fixture(mode !== 'locked-off');
		f.scroll(120, 10, mode === 'detached' || mode === 'catching-up' ? 'wheel' : undefined);
		f.frame(12);
		if (mode === 'catching-up') f.frame(20, { centerScroll: 'user' });
		expect(f.sync.mode).toBe(mode);
		f.sync.fold();
		expect(f.sync.needsFrame()).toBe(false);
		if (event === 'recenter') f.sync.recenter();
		if (event === 'resync') f.sync.resync();
		expect(f.sync.mode).toBe(mode);
		f.scroll(0, 25);
		f.sync.unfold();
		f.frame(30, { layoutChanged: true, centerScroll: 'user', firstVisible: { key: 'a', oldTop: 10, newTop: 200 } });
		expect(f.scroller.scrollTop).toBe(targets[event]);
		expect(f.sync.mode).toBe(event === 'same' && mode === 'detached' ? 'detached'
			: mode === 'locked-off' && event !== 'resync' ? 'locked-off' : 'attached');
	});
}

it('restores an independent pane to the position derived from its first visible card', () => {
	const f = fixture();
	f.scroll(120, 10, 'wheel');
	f.frame(12);
	f.sync.fold();
	// Ignored while still folded: the frame derives the position only after the pane is laid out again.
	f.sync.restoreTo(500);
	f.scroll(0, 25);
	f.sync.unfold();
	f.sync.restoreTo(300);
	f.frame(30, { layoutChanged: true });
	expect(f.scroller.scrollTop).toBe(300);
	expect(f.sync.mode).toBe('detached');
	f.sync.restoreTo(50);
	f.frame(40);
	expect(f.scroller.scrollTop).toBe(300);
});

it('keeps an attached pane on the mapped target when a fold anchor is offered', () => {
	const f = fixture();
	f.frame(10, { centerScroll: 'user' });
	f.scroll(400, 11);
	f.frame(12);
	f.sync.fold();
	f.scroll(0, 20);
	f.sync.unfold();
	f.sync.restoreTo(90);
	f.frame(30, { layoutChanged: true });
	expect(f.scroller.scrollTop).toBe(400);
	expect(f.sync.mode).toBe('attached');
});

it.each([['a button', 'attached'], ['the pane', 'detached']] as const)('takes Space on %s for its own scroll as %s', (on, mode) => {
	const f = fixture();
	const button = f.scroller.createEl('button');
	f.frame(10, { centerScroll: 'user' });
	expect(f.write).toHaveBeenLastCalledWith(400);
	// The scroll of the write above arrives after a Space that activated a summary row or a chip.
	f.scroll(400, 11, () => (on === 'a button' ? button : f.scroller)
		.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })));
	f.frame(12);
	expect(f.sync.mode).toBe(mode);
});

it('discards scroll and drag input around hiding and restores a focused pane as attached', () => {
	const f = fixture();
	f.scroller.focus();
	f.scroll(100, 10, 'wheel');
	f.sync.fold();
	f.change.mockClear();
	f.scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
	f.scroller.dispatchEvent(new MouseEvent('pointerdown', { button: 0 }));
	f.scroll(0, 20, 'touchmove');
	expect(f.change).not.toHaveBeenCalled();
	f.sync.unfold();
	f.scroll(0, 21);
	f.frame(22, { layoutChanged: true });
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
	f.scroll(400, 23);
	f.frame(24);
	expect(f.sync.mode).toBe('attached');
});

it('clamps an independent position to the new track and applies a queued lock after restoring', () => {
	const f = fixture();
	f.scroll(790, 10, 'wheel');
	f.frame(11);
	f.sync.fold();
	f.sync.toggle();
	f.scroll(0, 20);
	f.sync.unfold();
	f.frame(30, { layoutChanged: true, S: 600 });
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
	expect(f.sync.mode).toBe('locked-off');
});

it.each(['resync', 'toggle'] as const)('attaches a locked pane on a %s queued with a new center while folded', action => {
	const f = fixture(false);
	f.frame(10);
	expect(f.sync.mode).toBe('locked-off');
	f.sync.fold();
	f.sync.recenter();
	f.sync[action]();
	f.sync.unfold();
	f.frame(30, { layoutChanged: true });
	expect(f.sync.mode).toBe('attached');
	expect(f.scroller.scrollTop).toBe(400);
});

it.each(['recenter', 'resync'] as const)('starts a folded pane at the top of a new center that cannot scroll when the %s comes first', first => {
	const f = fixture(false);
	f.scroll(500, 10);
	f.frame(12);
	f.sync.fold();
	for (const step of first === 'recenter' ? ['recenter', 'resync'] as const : ['resync', 'recenter'] as const) f.sync[step]();
	f.sync.unfold();
	f.frame(30, { layoutChanged: true, Rc: 1 });
	expect(f.sync.mode).toBe('attached');
	expect(f.scroller.scrollTop).toBe(0);
});

it.each([
	{ order: ['resync', 'toggle', 'recenter'], top: 0 },
	{ order: ['recenter', 'resync', 'toggle'], top: 400 },
] as const)('applies the actions queued while folded in order around a new center: $order', ({ order, top }) => {
	const f = fixture(false);
	f.scroll(120, 10);
	f.frame(12);
	f.sync.fold();
	for (const step of order) f.sync[step]();
	f.sync.unfold();
	f.frame(30, { layoutChanged: true });
	expect(f.sync.mode).toBe('locked-off');
	expect(f.scroller.scrollTop).toBe(top);
});

it('drops a toggle queued while folded when the sync default is reset', () => {
	const f = fixture();
	f.frame(10, { centerScroll: 'user' });
	f.scroll(400, 11);
	f.frame(12);
	f.sync.fold();
	f.sync.toggle();
	f.sync.reset(true);
	f.scroll(0, 20);
	f.sync.unfold();
	f.frame(30, { layoutChanged: true });
	expect(f.sync.mode).toBe('attached');
});

it('restores an unfolded pane in a frame that reports no layout change', () => {
	const f = fixture();
	f.scroll(120, 10, 'wheel');
	f.frame(12);
	f.sync.fold();
	f.scroll(0, 20);
	f.sync.unfold();
	f.frame(30);
	expect(f.scroller.scrollTop).toBe(120);
	expect(f.sync.mode).toBe('detached');
});

it('writes the mapped target and recognizes expected notifications within two pixels', () => {
	const f = fixture();
	f.scroller.focus();
	f.frame(10, { centerScroll: 'user' });
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
	f.scroll(400, 16);
	f.frame(17);
	f.scroll(402, 21);
	f.frame(22);
	expect(f.sync.mode).toBe('attached');
	expect(f.write).toHaveBeenCalledTimes(1);
});

it('keeps a focused pane attached after a delayed scroll from before recentering', () => {
	const f = fixture();
	f.scroller.focus();
	f.frame(10, { centerScroll: 'user' });
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
	f.sync.recenter();
	f.scroll(400, 16);
	f.frame(17, { V: 250 });
	expect(f.sync.mode).toBe('attached');
	expect(f.write).toHaveBeenLastCalledWith(200);
});

it('detaches on wheel scroll, ignores a plugin center scroll, and catches up on user center scroll', () => {
	const f = fixture();
	f.scroll(100, 10, 'wheel');
	f.frame(12);
	expect(f.sync.mode).toBe('detached');
	f.frame(25, { centerScroll: 'plugin' });
	expect(f.sync.mode).toBe('detached');
	f.frame(50, { centerScroll: 'user' });
	expect(f.sync.mode).toBe('catching-up');
	expect(f.sync.needsFrame()).toBe(true);
	expect(f.write).not.toHaveBeenCalled();
	f.frame(175);
	expect(f.write).toHaveBeenLastCalledWith(362.5);
	f.scroll(363, 176);
	f.frame(180);
	expect(f.sync.mode).toBe('catching-up');
	f.frame(300);
	expect(f.sync.mode).toBe('attached');
	expect(f.sync.needsFrame()).toBe(false);
	expect(f.write).toHaveBeenLastCalledWith(400);
});

it('reattaches immediately with reduced motion', () => {
	const f = fixture();
	f.scroll(100, 5, 'touchmove');
	f.frame(10);
	f.frame(20, { centerScroll: 'user', options: { ...f.options, reducedMotion: true } });
	expect(f.sync.mode).toBe('attached');
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
});

it('toggles off, ignores center updates, and reattaches on resync', () => {
	const f = fixture();
	f.sync.toggle();
	f.frame(10, { centerScroll: 'user' });
	expect(f.sync.mode).toBe('locked-off');
	expect(f.write).not.toHaveBeenCalled();
	f.sync.resync();
	f.frame(20);
	expect(f.sync.mode).toBe('attached');
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
});

it('starts locked and skips writes when the center cannot scroll', () => {
	const f = fixture(false);
	expect(f.sync.mode).toBe('locked-off');
	f.sync.toggle();
	f.frame(10, { Rc: 1 });
	expect(f.sync.mode).toBe('attached');
	expect(f.write).not.toHaveBeenCalled();
});

it('preserves the first visible card through a reflow while detached', () => {
	const f = fixture();
	f.scroll(300, 10, 'wheel');
	f.frame(15);
	f.frame(30, { layoutChanged: true, S: 650, firstVisible: { key: 'a', oldTop: 285, newTop: 410 } });
	expect(f.write).toHaveBeenCalledExactlyOnceWith(425);
	expect(f.sync.plannedScrollTop()).toBe(425);
	expect(f.sync.mode).toBe('detached');
});

it('skips subpixel writes and clamps against a newly computed range', () => {
	const f = fixture();
	f.scroll(399.75, 5);
	f.frame(10, { centerScroll: 'user' });
	expect(f.write).not.toHaveBeenCalled();
	f.frame(20, { centerScroll: 'user', layoutChanged: true, S: 640, V: 500 });
	expect(f.sync.plannedScrollTop()).toBe(220);
	expect(f.write).toHaveBeenCalledExactlyOnceWith(220);
});

it('treats an unmarked scroll as user input only when focus is inside', () => {
	const f = fixture();
	f.scroll(300, 10);
	f.frame(15);
	expect(f.sync.mode).toBe('attached');
	f.scroller.focus();
	f.scroll(320, 20);
	f.frame(25);
	expect(f.sync.mode).toBe('detached');
});

it('tracks a pointer drag beyond the wheel threshold until release outside the scroller', () => {
	const f = fixture();
	const pointer = (name: string) => Object.assign(new MouseEvent(name), { pointerId: 5 });
	f.scroller.dispatchEvent(pointer('pointerdown'));
	f.scroll(300, 1000);
	f.frame(1005);
	expect(f.sync.mode).toBe('detached');
	window.dispatchEvent(pointer('pointerup'));
	f.sync.resync();
	f.frame(1500);
	f.scroll(310, 1600);
	f.frame(1700);
	expect(f.sync.mode).toBe('attached');
});

it('removes owned listeners on dispose', () => {
	const f = fixture();
	const remove = vi.spyOn(f.scroller, 'removeEventListener');
	f.sync.dispose();
	f.scroll(100, 10, 'wheel');
	expect(f.change).not.toHaveBeenCalled();
	expect(remove.mock.calls.map(([name]) => name)).toEqual(['scroll', 'wheel', 'touchmove', 'keydown', 'pointerdown']);
});

it('reattaches a detached pane on a new center and sends a locked pane back to the top', () => {
	const detached = fixture();
	detached.frame(10, { centerScroll: 'user' });
	detached.scroll(650, 40, 'wheel');
	detached.frame(41);
	expect(detached.sync.mode).toBe('detached');
	detached.sync.recenter();
	expect(detached.change).toHaveBeenCalled();
	detached.frame(60, { layoutChanged: true });
	expect(detached.sync.mode).toBe('attached');
	expect(detached.write).toHaveBeenLastCalledWith(400);

	const locked = fixture(false);
	locked.scroll(300, 5);
	locked.frame(6);
	expect(locked.write).not.toHaveBeenCalled();
	locked.sync.recenter();
	// The lock holds and the pane starts at the top even though no map is consulted.
	locked.frame(20, { Rc: 0 });
	expect(locked.sync.mode).toBe('locked-off');
	expect(locked.write).toHaveBeenCalledExactlyOnceWith(0);
});

it('keeps a focused pane attached when a shrinking track clamps scrollTop', () => {
	const f = fixture();
	f.scroller.focus();
	f.frame(10, { centerScroll: 'user', V: 1000 });
	expect(f.scroller.scrollTop).toBe(800);
	f.frame(600, { layoutChanged: true, S: 600, V: 1000 });
	expect(f.scroller.scrollTop).toBe(400);
	expect(f.write).toHaveBeenCalledExactlyOnceWith(800);
	f.frame(610);
	expect(f.sync.mode).toBe('attached');
});

it('prioritizes a locked recenter over preserving a shared visible card', () => {
	const f = fixture(false);
	f.scroll(300, 10);
	f.sync.recenter();
	f.frame(20, { layoutChanged: true, firstVisible: { key: 'a', oldTop: 290, newTop: 290 } });
	expect(f.sync.mode).toBe('locked-off');
	expect(f.write).toHaveBeenCalledExactlyOnceWith(0);
});

it('recenters an attached pane to the top even without a scroll map', () => {
	const f = fixture();
	f.scroll(300, 10);
	f.sync.recenter();
	f.frame(20, { Rc: 1 });
	expect(f.sync.mode).toBe('attached');
	expect(f.write).toHaveBeenCalledExactlyOnceWith(0);
});

it('forgets a card pointer drag and recent input when moving to a new center', () => {
	const f = fixture();
	const pointer = (name: string) => Object.assign(new MouseEvent(name), { pointerId: 5 });
	f.scroller.dispatchEvent(pointer('pointerdown'));
	f.scroll(650, 40, 'wheel');
	f.sync.recenter();
	f.frame(50);
	window.dispatchEvent(pointer('pointerup'));
	f.scroll(380, 60);
	f.frame(70);
	expect(f.sync.mode).toBe('attached');
	f.sync.dispose();
});

it('preserves the visible card of a detached pane even without a scroll map', () => {
	const f = fixture();
	f.scroll(300, 10, 'wheel');
	f.frame(11);
	f.frame(20, { Rc: 1, layoutChanged: true, firstVisible: { key: 'a', oldTop: 280, newTop: 350 } });
	expect(f.sync.mode).toBe('detached');
	expect(f.write).toHaveBeenCalledExactlyOnceWith(370);
});

it('finishes catch-up on the new window clock after migration', () => {
	const f = fixture();
	f.scroll(300, 600_000, 'wheel');
	f.frame(600_010);
	f.frame(600_020, { centerScroll: 'user' });
	expect(f.sync.mode).toBe('catching-up');
	const newDoc = document.body.appendChild(document.createElement('iframe')).contentDocument!;
	newDoc.body.appendChild(newDoc.adoptNode(f.scroller));
	f.frame(50);
	expect(f.sync.mode).toBe('catching-up');
	f.frame(50 + f.options.resyncMs);
	expect(f.sync.mode).toBe('attached');
	expect(f.write).toHaveBeenCalledExactlyOnceWith(400);
});

it('predicts an attached pane position from the last scroll map and nothing otherwise', () => {
	const f = fixture();
	expect(f.sync.predictTop(500)).toBeNull();
	f.frame(10, { centerScroll: 'user' });
	expect(f.sync.predictTop(500)).toBe(400);
	expect(f.sync.predictTop(1000)).toBe(800);
	f.scroll(300, 20, 'wheel');
	f.frame(21);
	expect(f.sync.mode).toBe('detached');
	expect(f.sync.predictTop(1000)).toBeNull();
	const locked = fixture(false);
	locked.frame(10, { centerScroll: 'user' });
	expect(locked.sync.predictTop(1000)).toBeNull();
});
