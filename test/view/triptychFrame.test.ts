// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createTranslator } from '../../src/i18n';
import { CardList } from '../../src/view/cardList';
import { capture } from '../../src/view/cardMotion';
import { HostOverlay } from '../../src/view/hostOverlay';
import { heldCard, TriptychFrame } from '../../src/view/triptychFrame';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));

it('detaches sync and scroll input, clears hover emphasis and retains curve paths', () => {
	const containerEl = document.body.createDiv();
	const contentEl = containerEl.createDiv();
	const host = new HostOverlay({ containerEl, contentEl }, { left: 'Left', right: 'Right' }, { left: 'Show left', right: 'Show right' });
	const overlay = host.mount();
	host.setFit({ kind: 'full', left: { mode: 'open', width: 300 }, right: { mode: 'open', width: 300 } });
	const t = createTranslator('en');
	const actions = { open: vi.fn(), revealAnchor: vi.fn(), expandTitleGroup: vi.fn(), cardVisible: vi.fn() };
	const lists = {
		left: new CardList(overlay.left.track, overlay.left.scroller, 'left', t, actions),
		right: new CardList(overlay.right.track, overlay.right.scroller, 'right', t, actions),
	};
	const invalidate = vi.fn();
	const frame = new TriptychFrame(overlay, lists, true, true, t, invalidate);
	const path = overlay.edges.createSvg('path', { cls: 'is-hover', attr: { d: 'M 0 0 L 10 10' } });
	overlay.root.addClass('has-hover');
	try {
		frame.detach();
		overlay.left.sync.click();
		overlay.right.sync.click();
		overlay.left.scroller.dispatchEvent(new Event('scroll'));
		overlay.right.scroller.dispatchEvent(new Event('scroll'));
		expect(invalidate).not.toHaveBeenCalled();
		expect(frame.stats().sync).toEqual({ left: 'attached', right: 'attached' });
		expect(overlay.root.matches('.has-hover')).toBe(false);
		expect(path.matches('.is-hover')).toBe(false);
		expect(overlay.edges.querySelector('path')).toBe(path);
		expect(path.getAttribute('d')).toBe('M 0 0 L 10 10');
	} finally {
		frame.dispose();
		lists.left.dispose();
		lists.right.dispose();
		host.unmount();
		containerEl.remove();
	}
});

it('keeps a hidden pane out of the open sides and transition capture', () => {
	const containerEl = document.body.createDiv();
	const contentEl = containerEl.createDiv();
	const host = new HostOverlay({ containerEl, contentEl }, { left: '', right: '' }, { left: '', right: '' });
	const overlay = host.mount();
	host.setFit({ kind: 'full', left: { mode: 'open', width: 300 }, right: { mode: 'hidden' } });
	const t = createTranslator('en');
	const actions = { open: vi.fn(), revealAnchor: vi.fn(), expandTitleGroup: vi.fn(), cardVisible: vi.fn() };
	const lists = {
		left: new CardList(overlay.left.track, overlay.left.scroller, 'left', t, actions),
		right: new CardList(overlay.right.track, overlay.right.scroller, 'right', t, actions, true),
	};
	const frame = new TriptychFrame(overlay, lists, true, true, t, vi.fn());
	const rect = new DOMRect(0, 0, 100, 100);
	const row = overlay.left.track.createDiv();
	vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(rect);
	vi.spyOn(overlay.left.scroller, 'getBoundingClientRect').mockReturnValue(rect);
	const hiddenRect = vi.spyOn(overlay.right.scroller, 'getBoundingClientRect');
	const rows = vi.fn(() => [{ el: row, card: null }]);
	try {
		expect(frame.openSides).toEqual(['left']);
		const captured = capture(overlay, rect, ['left', 'right'], rows, false);
		expect(captured.map(row => row.side)).toEqual(['left']);
		expect(rows).toHaveBeenCalledExactlyOnceWith('left', false, undefined);
		expect(hiddenRect).not.toHaveBeenCalled();
	} finally {
		frame.dispose();
		lists.left.dispose();
		lists.right.dispose();
		host.unmount();
		containerEl.remove();
	}
});

describe('heldCard', () => {
	const card = (key: string, top: number, height = 100) => ({ key, top, height, headOffset: 12, anchorY: null, positional: true });
	const visible = { top: 1000, bottom: 1300 };
	// a ends where the view starts, so b is the first visible card.
	const old = [card('a', 900), card('b', 1050), card('c', 1250)];
	const grown = [card('a', 900, 300), card('b', 1250), card('c', 1450)];

	it('keeps the first visible card without a focused one', () => {
		expect(heldCard(old, grown, visible, null)).toEqual({ key: 'b', oldTop: 1050, newTop: 1250 });
	});

	it('keeps a focused card the pane shows, so rows growing above it do not push it out of view', () => {
		expect(heldCard(old, grown, visible, 'c')).toEqual({ key: 'c', oldTop: 1250, newTop: 1450 });
	});

	it('falls back to the first visible card when the focused one is out of view or gone', () => {
		expect(heldCard([...old, card('d', 1400)], [...grown, card('d', 1600)], visible, 'd')).toEqual({ key: 'b', oldTop: 1050, newTop: 1250 });
		expect(heldCard(old, grown.filter(item => item.key !== 'c'), visible, 'c')).toEqual({ key: 'b', oldTop: 1050, newTop: 1250 });
	});
});
