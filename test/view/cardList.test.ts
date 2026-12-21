// @vitest-environment jsdom
import { Component, MarkdownRenderer, type App } from 'obsidian';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTranslator } from '../../src/i18n';
import type { CardModel, Side } from '../../src/model/types';
import { CardList } from '../../src/view/cardList';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function card(key: string, side: Side = 'left', partial: Partial<CardModel> = {}): CardModel {
	return {
		key,
		matchKey: key,
		side,
		target: { path: `${key}.md`, linkpath: key, title: key, extension: 'md', resolved: true },
		anchors: [],
		entries: [],
		group: 'positional',
		repeat: false,
		openSubpath: null,
		previewSubpath: null,
		hue: 31,
		locationNotFound: false,
		inProperties: false,
		mtime: 0,
		...partial,
	};
}

function setup(side: Side, folded = false, language = 'en') {
	const scroller = document.createElement('div');
	const track = scroller.createDiv();
	const actions = {
		open: vi.fn(),
		revealAnchor: vi.fn(),
		expandTitleGroup: vi.fn(),
		cardVisible: vi.fn(),
		hover: vi.fn(),
		hoverTitle: vi.fn(),
	};
	const list = new CardList(track, scroller, side, createTranslator(language), actions, folded);
	return { list, actions, scroller, track };
}

describe('card keyboard navigation', () => {
	function key(target: HTMLElement, value: string, modifiers: KeyboardEventInit = {}) {
		const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...modifiers });
		target.dispatchEvent(event);
		return event;
	}

	it('keeps one row tab stop through reordering and deletion, and follows it with the chips', () => {
		const { list, scroller, track } = setup('right');
		document.body.appendChild(scroller);
		const entry = { anchorId: 'a', display: 'A', line: 1, kind: 'link' as const, subpath: '' };
		const a = card('a', 'right', { group: 'title', entries: [entry] });
		const b = card('b', 'right', { group: 'title', entries: [entry, { ...entry, line: 2 }] });
		const update = (cards: CardModel[]) => list.update({ cards, hiddenTitleCount: 1, overflow: 2 });
		update([a, b]);
		const first = track.querySelector<HTMLElement>('[data-key="a"]')!;
		const second = track.querySelector<HTMLElement>('[data-key="b"]')!;
		const summary = track.querySelector<HTMLButtonElement>('button.lt-more')!;
		const tabStops = () => [...track.querySelectorAll('[tabindex="0"]')];
		expect(tabStops()).toEqual([first, first.querySelector('.lt-chip')]);
		expect(track.querySelector('div.lt-more')?.hasAttribute('tabindex')).toBe(false);
		update([b, a]);
		expect(tabStops()).toEqual([second, ...second.querySelectorAll('.lt-chip')]);
		update([a, b]);
		expect(tabStops()).toEqual([first, first.querySelector('.lt-chip')]);
		second.focus();
		expect(tabStops()).toEqual([second, ...second.querySelectorAll('.lt-chip')]);
		update([b, a]);
		expect(document.activeElement).toBe(second);
		expect(tabStops()).toEqual([second, ...second.querySelectorAll('.lt-chip')]);
		update([a]);
		expect(tabStops()).toEqual([first, first.querySelector('.lt-chip')]);
		summary.focus();
		expect(tabStops()).toEqual([summary]);
		list.dispose();
		scroller.remove();
	});

	it.each([
		['an earlier card is deleted', (b: CardModel, c: CardModel) => [b, c]],
		['a card is inserted before it', (b: CardModel, c: CardModel) => [card('d', 'right'), b, c]],
	])('keeps the focus on the same card when its chips are drawn again and %s', (_name, next) => {
		const { list, actions, scroller, track } = setup('right');
		const handoffFocus = vi.fn();
		Object.assign(actions, { handoffFocus });
		document.body.appendChild(scroller);
		const entry = { anchorId: 'a', display: 'A', line: 1, kind: 'link' as const, subpath: '' };
		const b = card('b', 'right', { entries: [entry, { ...entry, line: 2 }] });
		const c = card('c', 'right', { entries: [{ ...entry, line: 3 }] });
		list.update({ cards: [card('a', 'right', { entries: [entry] }), b, c], hiddenTitleCount: 0, overflow: 0 });
		const second = track.querySelector<HTMLElement>('[data-key="b"]')!;
		second.querySelectorAll<HTMLElement>('.lt-chip')[1]!.focus();
		const moved = { ...b, entries: [{ ...entry, line: 0 }, { ...entry, line: 1 }] };
		list.update({ cards: next(moved, c), hiddenTitleCount: 0, overflow: 0 });
		const chips = second.querySelectorAll<HTMLElement>('.lt-chip');
		expect([...chips].map(chip => chip.textContent)).toEqual(['L1', 'L2']);
		expect(document.activeElement).toBe(chips[1]);
		expect(handoffFocus).not.toHaveBeenCalled();
		expect([...track.querySelectorAll('[tabindex="0"]')]).toEqual([second, ...chips]);
		list.dispose();
		scroller.remove();
	});

	it('gives the focus to the card when its focused chip goes, and keeps that card in place while the others move', () => {
		const { list, actions, scroller, track } = setup('right');
		const handoffFocus = vi.fn();
		Object.assign(actions, { handoffFocus });
		document.body.appendChild(scroller);
		const entry = { anchorId: 'a', display: 'A', line: 1, kind: 'link' as const, subpath: '' };
		const a = card('a', 'right', { entries: [entry] });
		const b = card('b', 'right', { entries: [entry, { ...entry, line: 2 }] });
		const c = card('c', 'right', { entries: [{ ...entry, line: 3 }] });
		list.update({ cards: [a, b, c], hiddenTitleCount: 0, overflow: 0 });
		const second = track.querySelector<HTMLElement>('[data-key="b"]')!;
		second.querySelectorAll<HTMLElement>('.lt-chip')[1]!.focus();
		list.update({ cards: [{ ...b, entries: [entry] }, c, a], hiddenTitleCount: 0, overflow: 0 });
		expect(document.activeElement).toBe(second);
		expect([...track.children].map(el => el.getAttribute('data-key'))).toEqual(['b', 'c', 'a']);
		expect(handoffFocus).not.toHaveBeenCalled();
		list.dispose();
		scroller.remove();
	});

	it('moves with arrows, Home and End, clamps at the ends, and bubbles the prevented key', () => {
		const { list, scroller, track } = setup('left');
		document.body.appendChild(scroller);
		list.update({ cards: [card('a', 'left', { group: 'title' }), card('b')], hiddenTitleCount: 1, overflow: 1 });
		const [a, more, b] = [...track.querySelectorAll<HTMLElement>('.lt-card, button.lt-more')] as [HTMLElement, HTMLElement, HTMLElement];
		const onKey = vi.fn();
		scroller.addEventListener('keydown', onKey);
		a.focus();
		const up = key(a, 'ArrowUp');
		expect(document.activeElement).toBe(a);
		expect(up.defaultPrevented).toBe(true);
		expect(onKey).toHaveBeenCalledExactlyOnceWith(up);
		key(a, 'ArrowDown');
		expect(document.activeElement).toBe(more);
		key(more, 'ArrowDown');
		expect(document.activeElement).toBe(b);
		key(b, 'ArrowDown');
		expect(document.activeElement).toBe(b);
		key(b, 'Home');
		expect(document.activeElement).toBe(a);
		key(a, 'End');
		expect(document.activeElement).toBe(b);
		list.dispose();
		scroller.remove();
	});

	it('leaves modified movement, chip keys and native summary activation to their owners', () => {
		const { list, actions, scroller, track } = setup('right');
		document.body.appendChild(scroller);
		const a = card('a', 'right', { entries: [{ anchorId: 'a', display: 'A', line: 1, kind: 'link', subpath: '' }] });
		list.update({ cards: [a, card('b', 'right')], hiddenTitleCount: 1, overflow: 0 });
		const first = track.querySelector<HTMLElement>('.lt-card')!;
		const chip = first.querySelector<HTMLButtonElement>('.lt-chip')!;
		const more = track.querySelector<HTMLButtonElement>('button.lt-more')!;
		first.focus();
		for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
			expect(key(first, 'End', { [modifier]: true }).defaultPrevented).toBe(false);
			expect(document.activeElement).toBe(first);
		}
		chip.focus();
		for (const value of ['End', 'Enter', ' ', 'Escape']) {
			expect(key(chip, value).defaultPrevented).toBe(false);
			expect(document.activeElement).toBe(chip);
		}
		expect(actions.open).not.toHaveBeenCalled();
		more.focus();
		expect(key(more, 'Enter').defaultPrevented).toBe(false);
		expect(key(more, ' ').defaultPrevented).toBe(false);
		expect(actions.expandTitleGroup).not.toHaveBeenCalled();
		// jsdom does not synthesize a button click from a keyboard event.
		more.click();
		expect(actions.expandTitleGroup).toHaveBeenCalledTimes(1);
		list.dispose();
		scroller.remove();
	});

	it('opens a card on Space with its modifiers and stops the scroll input', () => {
		const { list, actions, scroller, track } = setup('left');
		const a = card('a');
		list.update({ cards: [a], hiddenTitleCount: 0, overflow: 0 });
		const onKey = vi.fn();
		scroller.addEventListener('keydown', onKey);
		const space = key(track.querySelector<HTMLElement>('.lt-card')!, ' ', { ctrlKey: true });
		expect(space.defaultPrevented).toBe(true);
		expect(onKey).not.toHaveBeenCalled();
		expect(actions.open).toHaveBeenCalledExactlyOnceWith(a, null, space);
		list.dispose();
	});

	it('writes the deferred top before asking the browser to focus the destination', () => {
		const { list, scroller, track } = setup('left');
		document.body.appendChild(scroller);
		list.update({ cards: [card('a'), card('b')], hiddenTitleCount: 0, overflow: 0 });
		const a = track.querySelector<HTMLElement>('[data-key="a"]')!;
		const b = track.querySelector<HTMLElement>('[data-key="b"]')!;
		list.place(new Map([['b', { top: 800, height: 24 }]]), 1200);
		list.place(new Map([['b', { top: 1000, height: 24 }]]), 1200, { top: 0, bottom: 100 });
		expect(b.style.translate).toBe('0 800px');
		const focus = b.focus.bind(b);
		const observe = vi.spyOn(b, 'focus').mockImplementation(() => {
			expect(b.style.translate).toBe('0 1000px');
			focus();
		});
		a.focus();
		key(a, 'ArrowDown');
		expect(observe).toHaveBeenCalledTimes(1);
		expect(document.activeElement).toBe(b);
		list.dispose();
		scroller.remove();
	});
});

describe('CardList', () => {
	it('skips fallback visibility and observer binding for an initially folded list', () => {
		vi.stubGlobal('IntersectionObserver', undefined);
		const observe = vi.fn();
		const construct = vi.fn();
		vi.stubGlobal('ResizeObserver', class {
			observe = observe;
			disconnect() {}
			constructor() { construct(); }
		});
		const { list, actions, track } = setup('left', true);
		const a = card('a');
		list.update({ cards: [a], hiddenTitleCount: 2, overflow: 1 });
		list.bindObservers();
		expect(construct).not.toHaveBeenCalled();
		expect(observe).not.toHaveBeenCalled();
		expect(actions.cardVisible).not.toHaveBeenCalled();
		list.setFolded(false);
		expect(construct).toHaveBeenCalledTimes(1);
		expect(observe.mock.calls.map(([el]) => el)).toEqual([
			track.querySelector('.lt-card'), track.querySelector('.lt-card-head'), ...track.querySelectorAll('.lt-more'),
		]);
		expect(actions.cardVisible).toHaveBeenCalledExactlyOnceWith(a, true);
		list.dispose();
	});
	it('uses text for hostile titles and preserves keyed nodes in model order', () => {
		const { list, track } = setup('left');
		const title = '<img src=x onerror=alert(1)>';
		const a = card('a');
		const b = card('b', 'left', {
			target: { ...a.target, title, path: null, resolved: false },
			locationNotFound: true,
			repeat: true,
			group: 'title',
			inProperties: true,
		});
		list.update({ cards: [a, b], hiddenTitleCount: 0, overflow: 0 });
		const [originalA, originalB] = [...track.children];
		expect(track.querySelector('.is-unresolved .lt-card-title')?.textContent).toBe(title);
		expect(track.querySelector('img')).toBeNull();
		expect(track.querySelector('.lt-card-left.is-unresolved.is-repeat.is-title-group.is-location-missing.in-properties')).toBe(originalB);
		expect([...track.querySelectorAll('.lt-card-badge')].map(el => el.textContent))
			.toEqual(['Not created yet', 'Location not found', 'In properties']);
		expect(originalB?.getAttribute('role')).toBe('button');
		expect(originalA?.getAttribute('tabindex')).toBe('0');
		expect(originalB?.getAttribute('tabindex')).toBe('-1');
		expect(list.positions()[1]?.el.style.getPropertyValue('--lt-hue')).toBe('31');
		list.update({ cards: [{ ...b, repeat: false }, a], hiddenTitleCount: 0, overflow: 0 });
		expect([...track.children]).toEqual([originalB, originalA]);
		expect(originalB?.classList.contains('is-repeat')).toBe(false);
		list.update({ cards: [b], hiddenTitleCount: 0, overflow: 0 });
		expect([...track.children]).toEqual([originalB]);
		expect(track.contains(originalA!)).toBe(false);
		list.dispose();
		expect(track.children).toHaveLength(0);
	});

	it('maps snippet jobs around property rows and toggles staleness', () => {
		const { list, actions, track } = setup('left');
		const link = { sourcePath: 'Source.md', from: 13, to: 19, line: 4, original: '[[B]]', kind: 'link' as const };
		const property = { ...link, from: -1, to: -1, kind: 'frontmatter' as const, key: 'related' };
		const source = card('source', 'left', { entries: [property, link, { ...link, original: '<em>placeholder</em>' }] });
		list.update({ cards: [source], hiddenTitleCount: 0, overflow: 0 });
		expect([...track.querySelectorAll('.lt-snippet')].map(el => el.textContent))
			.toEqual(['related', '[[B]]', '<em>placeholder</em>']);
		expect(track.querySelector('em')).toBeNull();
		expect(track.querySelector('.lt-snippet.is-property')?.textContent).toBe('related');
		list.setSnippets('source', [{ text: 'Before B after', highlight: { from: 7, to: 8 }, truncatedStart: false, truncatedEnd: false }, null], true);
		const highlight = track.querySelector('mark.lt-snippet-hl');
		expect(highlight?.textContent).toBe('B');
		expect(highlight?.previousSibling?.textContent).toBe('Before ');
		expect(highlight?.nextSibling?.textContent).toBe(' after');
		expect(track.querySelector('.lt-card')?.classList.contains('is-stale')).toBe(true);
		const snippet = highlight?.parentElement;
		const click = new MouseEvent('click', { bubbles: true });
		snippet?.dispatchEvent(click);
		expect(actions.open).toHaveBeenCalledExactlyOnceWith(source, 1, click);
		list.setSnippets('source', [], false);
		expect(track.querySelector('.is-stale')).toBeNull();
	});

	it('opens a card on Enter and routes occurrence chips without opening the card', () => {
		const { list, actions, track } = setup('right');
		const target = card('target', 'right', {
			entries: [
				{ anchorId: 'body', display: 'Target', line: 11, kind: 'link', subpath: '' },
				{ anchorId: 'prop', display: 'Target', line: -1, kind: 'frontmatter', key: 'related', subpath: '' },
			],
		});
		list.update({ cards: [target], hiddenTitleCount: 0, overflow: 0 });
		const [body, property] = track.querySelectorAll<HTMLButtonElement>('.lt-chip');
		expect(body?.textContent).toBe('L12');
		expect(property?.textContent).toBe('related');
		body?.click();
		property?.click();
		expect(actions.revealAnchor.mock.calls).toEqual([[target, 'body'], [target, 'prop']]);
		expect(actions.open).not.toHaveBeenCalled();
		const enter = new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' });
		track.querySelector('.lt-card')?.dispatchEvent(enter);
		expect(actions.open).toHaveBeenCalledExactlyOnceWith(target, null, enter);
	});

	it('opens on a middle-click and keeps the middle button from starting autoscroll', () => {
		const { list, actions, track } = setup('left');
		const link = { sourcePath: 'Source.md', from: 13, to: 19, line: 4, original: '[[B]]', kind: 'link' as const };
		const source = card('source', 'left', { entries: [link] });
		list.update({ cards: [source], hiddenTitleCount: 0, overflow: 0 });
		const el = track.querySelector('.lt-card')!;
		const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 });
		el.dispatchEvent(press);
		expect(press.defaultPrevented).toBe(true);
		const right = new MouseEvent('auxclick', { bubbles: true, button: 2 });
		el.dispatchEvent(right);
		expect(actions.open).not.toHaveBeenCalled();
		const middle = new MouseEvent('auxclick', { bubbles: true, button: 1 });
		el.dispatchEvent(middle);
		expect(actions.open).toHaveBeenCalledExactlyOnceWith(source, null, middle);
		const row = new MouseEvent('auxclick', { bubbles: true, button: 1 });
		track.querySelector('.lt-snippet')?.dispatchEvent(row);
		expect(actions.open).toHaveBeenLastCalledWith(source, 0, row);
		expect(actions.open).toHaveBeenCalledTimes(2);
	});

	it('puts the expandable summary after titles and the display-only overflow last', () => {
		const { list, actions, track } = setup('left');
		list.update({ cards: [card('title', 'left', { group: 'title' }), card('position')], hiddenTitleCount: 2, overflow: 3 });
		expect([...track.children].map(el => el.textContent)).toEqual(['title', '+2 more', 'position', '+3 more']);
		track.querySelector<HTMLButtonElement>('button.lt-more')?.click();
		track.querySelector<HTMLElement>('div.lt-more')?.click();
		expect(actions.expandTitleGroup).toHaveBeenCalledTimes(1);
		expect(actions.open).not.toHaveBeenCalled();
	});

	it('renders preview placeholders and skips subpixel writes to card and track', () => {
		const { list, track } = setup('right');
		list.update({ cards: [card('target', 'right')], hiddenTitleCount: 0, overflow: 0 });
		list.setTextPreview('target', {
			lines: [{ kind: 'heading', text: 'Heading' }, { kind: 'placeholder', text: '', placeholder: 'table' }],
			truncated: true,
		});
		expect(track.querySelector('.lt-preview-line.lt-preview-heading')?.textContent).toBe('Heading');
		expect(track.querySelector('.lt-preview-line .lt-preview-ph')?.textContent).toBe('Table');
		const korean = setup('right', false, 'ko');
		korean.list.update({ cards: [card('target', 'right')], hiddenTitleCount: 0, overflow: 0 });
		const kinds = ['code', 'math', 'image', 'embed', 'table'] as const;
		korean.list.setTextPreview('target', { lines: kinds.map(placeholder => ({ kind: 'placeholder', text: '', placeholder })), truncated: false });
		expect([...korean.track.querySelectorAll('.lt-preview-ph')].map(el => el.textContent)).toEqual(['코드', '수식', '그림', '임베드', '표']);
		expect(track.querySelector('.lt-preview.is-truncated')).not.toBeNull();
		const first = list.positions()[0]!;
		const cardWrite = vi.spyOn(first.el, 'setCssProps');
		const trackWrite = vi.spyOn(track, 'setCssProps');
		const at = (top: number) => new Map([['target', { top, height: 40 }]]);
		list.place(at(12), 100);
		list.place(at(12.25), 100.25);
		expect(cardWrite).toHaveBeenCalledExactlyOnceWith({ translate: '0 12px' });
		expect(trackWrite).toHaveBeenCalledExactlyOnceWith({ height: '100px' });
		list.place(at(12.5), 100.5);
		expect(first.el.style.getPropertyValue('translate')).toBe('0 12.5px');
		expect(track.style.getPropertyValue('height')).toBe('100.5px');
		// A move far outside the window waits; one that starts or ends near it is written.
		const window = { top: 1000, bottom: 1600 };
		list.place(at(300), 100.5, window);
		expect(first.el.style.getPropertyValue('translate')).toBe('0 12.5px');
		list.place(at(980), 100.5, window);
		expect(first.el.style.getPropertyValue('translate')).toBe('0 980px');
		list.place(at(3000), 100.5, window);
		expect(first.el.style.getPropertyValue('translate')).toBe('0 3000px');
		list.place(at(4000), 100.5, window);
		expect(first.el.style.getPropertyValue('translate')).toBe('0 3000px');
	});

	it('captures visible cards, an offscreen clicked card and optional summaries', () => {
		const { list, scroller, track } = setup('left');
		const visible = card('visible');
		const hidden = card('hidden');
		const clicked = card('clicked');
		list.update({ cards: [visible, hidden, clicked], hiddenTitleCount: 1, overflow: 2 });
		Object.defineProperty(scroller, 'clientHeight', { value: 100 });
		scroller.scrollTop = 100;
		const [visibleEl, hiddenEl, clickedEl] = track.querySelectorAll<HTMLElement>('.lt-card');
		for (const el of [visibleEl!, hiddenEl!, clickedEl!]) Object.defineProperty(el, 'offsetHeight', { value: 40 });
		list.place(new Map([
			[visible.key, { top: 90, height: 40 }],
			[hidden.key, { top: 60, height: 40 }],
			[clicked.key, { top: 200, height: 40 }],
		]), 240);
		const visibleRow = { el: visibleEl, card: visible };
		const clickedRow = { el: clickedEl, card: clicked };
		expect(list.transitionRows(false)).toEqual([visibleRow]);
		expect(list.transitionRows(false, clicked.key)).toEqual([visibleRow, clickedRow]);
		expect(list.transitionRows(true)).toEqual([
			visibleRow, ...Array.from(track.querySelectorAll('.lt-more'), el => ({ el, card: null })),
		]);
		list.dispose();
	});

	it('excludes unplaced cards from captures even when requested by key', () => {
		const { list, scroller, track } = setup('left');
		const target = card('unplaced');
		list.update({ cards: [target], hiddenTitleCount: 0, overflow: 0 });
		Object.defineProperty(scroller, 'clientHeight', { value: 100 });
		Object.defineProperty(track.querySelector('.lt-card'), 'offsetHeight', { value: 40 });
		expect(list.transitionRows(false)).toEqual([]);
		expect(list.transitionRows(false, target.key)).toEqual([]);
		list.dispose();
	});

	it('uses the scroller as its visibility root and releases each observed card', () => {
		let notify: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | undefined;
		const observe = vi.fn();
		const unobserve = vi.fn();
		const disconnect = vi.fn();
		const options = vi.fn();
		vi.stubGlobal('IntersectionObserver', class {
			constructor(callback: typeof notify, init: IntersectionObserverInit) {
				notify = callback;
				options(init);
			}
			observe = observe;
			unobserve = unobserve;
			disconnect = disconnect;
		});
		const { list, actions, scroller } = setup('left');
		const source = card('source');
		list.update({ cards: [source], hiddenTitleCount: 0, overflow: 0 });
		const el = list.positions()[0]!.el;
		expect(options).toHaveBeenCalledWith({ root: scroller });
		expect(observe).toHaveBeenCalledWith(el);
		expect(actions.cardVisible).not.toHaveBeenCalled();
		notify?.([{ target: el, isIntersecting: true }]);
		expect(actions.cardVisible).toHaveBeenLastCalledWith(source, true);
		list.update({ cards: [], hiddenTitleCount: 0, overflow: 0 });
		expect(actions.cardVisible).toHaveBeenLastCalledWith(source, false);
		expect(unobserve).toHaveBeenCalledWith(el);
		list.dispose();
		expect(disconnect).toHaveBeenCalledTimes(1);
	});

	it('commits the latest deferred card position on descendant focus and removes the listener', () => {
		const { list, track } = setup('right');
		list.update({
			cards: [card('target', 'right', {
				entries: [{ anchorId: 'body', display: 'Target', line: 4, kind: 'link', subpath: '' }],
			})],
			hiddenTitleCount: 0, overflow: 0,
		});
		const el = list.positions()[0]!.el;
		const chip = el.querySelector('.lt-chip')!;
		const write = vi.spyOn(el, 'setCssProps');
		const remove = vi.spyOn(track, 'removeEventListener');
		const at = (top: number) => new Map([['target', { top, height: 40 }]]);
		const visible = { top: 0, bottom: 100 };
		list.place(at(1000), 2000);
		list.placeCards(at(1200), visible);
		list.placeCards(at(1500), visible);
		expect(write).toHaveBeenCalledExactlyOnceWith({ translate: '0 1000px' });
		const focus = () => chip.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		focus();
		focus();
		expect(write.mock.calls).toEqual([[{ translate: '0 1000px' }], [{ translate: '0 1500px' }]]);
		list.placeCards(at(1700), visible);
		list.placeCards(at(1500), visible);
		focus();
		expect(write).toHaveBeenCalledTimes(2);
		list.dispose();
		expect(remove).toHaveBeenCalledWith('focusin', expect.any(Function));
	});

	it('unloads the card renderer and discards late Markdown after removal', async () => {
		const { list, track } = setup('right');
		let complete: (() => void) | undefined;
		const cleanup = vi.fn();
		const lateCleanup = vi.fn();
		const render = vi.spyOn(MarkdownRenderer, 'render').mockImplementation((_app, _md, el, _path, component: Component) => {
			component.register(cleanup);
			return new Promise<void>(resolve => {
				complete = () => {
					component.register(lateCleanup);
					el.createEl('p', { text: 'Late preview' });
					resolve();
				};
			});
		});
		const target = card('target', 'right');
		list.update({ cards: [target], hiddenTitleCount: 0, overflow: 0 });
		list.setMarkdownPreview('target', '# Content', 'Target.md', {} as App);
		expect(render.mock.calls[0]?.[3]).toBe('Target.md');
		expect(track.querySelector('.lt-preview-md')?.hasAttribute('inert')).toBe(true);
		list.update({ cards: [], hiddenTitleCount: 0, overflow: 0 });
		expect(cleanup).toHaveBeenCalledTimes(1);
		list.update({ cards: [target], hiddenTitleCount: 0, overflow: 0 });
		complete?.();
		await Promise.resolve();
		expect(lateCleanup).toHaveBeenCalledTimes(1);
		expect(track.querySelector('.lt-preview-md')).toBeNull();
		expect(track.textContent).toBe('target');
	});

	it('detaches card, snippet, chip and summary input while retaining rows and deferred positions', () => {
		const left = setup('left');
		const right = setup('right');
		const source = card('source', 'left', {
			entries: [{ sourcePath: 'Source.md', from: 0, to: 5, line: 0, original: '[[B]]', kind: 'link' }],
		});
		const target = card('target', 'right', {
			entries: [{ anchorId: 'body', display: 'Target', line: 4, kind: 'link', subpath: '' }],
		});
		left.list.update({ cards: [source], hiddenTitleCount: 3, overflow: 0 });
		right.list.update({ cards: [target], hiddenTitleCount: 0, overflow: 0 });
		const el = left.list.positions()[0]!.el;
		const chip = right.track.querySelector<HTMLButtonElement>('.lt-chip')!;
		left.list.place(new Map([[source.key, { top: 1000, height: 40 }]]), 2000);
		left.list.placeCards(new Map([[source.key, { top: 1500, height: 40 }]]), { top: 0, bottom: 100 });
		left.list.detach();
		right.list.detach();
		const rows = [...left.track.children, ...right.track.children];
		const before = rows.map(row => row.outerHTML);
		const actions = [...Object.values(left.actions), ...Object.values(right.actions)];
		for (const action of actions) action.mockClear();
		el.click();
		el.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
		el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
		el.querySelector<HTMLElement>('.lt-snippet')!.click();
		chip.click();
		left.track.querySelector<HTMLButtonElement>('button.lt-more')!.click();
		el.dispatchEvent(new Event('pointerenter'));
		el.dispatchEvent(new Event('pointerleave'));
		el.querySelector('.lt-card-title')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		for (const action of actions) expect(action).not.toHaveBeenCalled();
		expect([...left.track.children, ...right.track.children]).toEqual(rows);
		expect(rows.map(row => row.outerHTML)).toEqual(before);
		left.list.dispose();
		right.list.dispose();
	});

	it('removes pending Markdown targets at detach and isolates late render writes', async () => {
		const { list, track } = setup('right');
		let complete!: () => void;
		const cleanup = vi.fn();
		vi.spyOn(MarkdownRenderer, 'render').mockImplementation((_app, _md, el, _path, component) => {
			component.register(cleanup);
			return new Promise<void>(resolve => {
				complete = () => {
					el.createEl('p', { text: 'Late preview' });
					resolve();
				};
			});
		});
		list.update({ cards: [card('target', 'right')], hiddenTitleCount: 0, overflow: 0 });
		list.setMarkdownPreview('target', '# Content', 'Target.md', {} as App);
		const renderTarget = track.querySelector('.lt-preview-md')!;
		expect(renderTarget).not.toBeNull();
		list.detach();
		const frozen = track.innerHTML;
		complete();
		await Promise.resolve();
		expect(renderTarget.textContent).toBe('Late preview');
		expect(track.innerHTML).toBe(frozen);
		expect(track.contains(renderTarget)).toBe(false);
		expect(cleanup).toHaveBeenCalledTimes(1);
		list.dispose();
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it('unloads a completed Markdown preview child at detach and keeps the rendered DOM until disposal', async () => {
		const { list, track } = setup('right');
		const child = new Component();
		const unload = vi.spyOn(child, 'onunload');
		vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, _md, el, _path, component) => {
			component.addChild(child);
			el.createEl('p', { text: 'Rendered preview' });
		});
		list.update({ cards: [card('target', 'right')], hiddenTitleCount: 0, overflow: 0 });
		list.setMarkdownPreview('target', '# Content', 'Target.md', {} as App);
		await Promise.resolve();
		const content = track.querySelector('.lt-preview-md');
		expect(content?.textContent).toBe('Rendered preview');
		list.detach();
		list.detach();
		expect(unload).toHaveBeenCalledTimes(1);
		expect(track.querySelector('.lt-preview-md')).toBe(content);
		expect(content?.textContent).toBe('Rendered preview');
		list.dispose();
		list.dispose();
		expect(track.children).toHaveLength(0);
		expect(unload).toHaveBeenCalledTimes(1);
	});
});

describe('CardList headOffset cache', () => {
	type ResizeEntry = { target: Element; borderBoxSize?: Array<{ blockSize: number }> };

	function stubResizeObserver() {
		const observers: Array<{
			notify: (entries: ResizeEntry[]) => void;
			observe: ReturnType<typeof vi.fn>;
			unobserve: ReturnType<typeof vi.fn>;
			disconnect: ReturnType<typeof vi.fn>;
		}> = [];
		vi.stubGlobal('ResizeObserver', class {
			observe = vi.fn();
			unobserve = vi.fn();
			disconnect = vi.fn();
			constructor(callback: (entries: ResizeEntry[], observer: ResizeObserver) => void) {
				observers.push({
					notify: entries => callback(entries, this as unknown as ResizeObserver),
					observe: this.observe,
					unobserve: this.unobserve,
					disconnect: this.disconnect,
				});
			}
		});
		return observers;
	}

	function setupObserved(side: Side) {
		const scroller = document.createElement('div');
		const track = scroller.createDiv();
		const actions = {
			open: vi.fn(),
			revealAnchor: vi.fn(),
			expandTitleGroup: vi.fn(),
			cardVisible: vi.fn(),
			hover: vi.fn(),
			hoverTitle: vi.fn(),
			resized: vi.fn(),
		};
		const list = new CardList(track, scroller, side, createTranslator('en'), actions);
		return { list, actions, scroller, track };
	}

	function instrumentCard(el: HTMLElement, initial: { offsetTop: number; clientTop: number; headHeight: number; cardHeight?: number }) {
		const head = el.querySelector<HTMLElement>('.lt-card-head')!;
		const state = { ...initial, cardHeight: initial.cardHeight ?? 80 };
		const counts = { offsetTop: 0, clientTop: 0, headRect: 0, cardRect: 0 };
		Object.defineProperty(head, 'offsetTop', {
			configurable: true,
			get: () => {
				counts.offsetTop++;
				return state.offsetTop;
			},
		});
		Object.defineProperty(el, 'clientTop', {
			configurable: true,
			get: () => {
				counts.clientTop++;
				return state.clientTop;
			},
		});
		vi.spyOn(head, 'getBoundingClientRect').mockImplementation(() => {
			counts.headRect++;
			return new DOMRect(0, 0, 200, state.headHeight);
		});
		vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => {
			counts.cardRect++;
			return new DOMRect(0, 0, 200, state.cardHeight);
		});
		return { el, head, state, counts };
	}

	it('keeps folded heights, ignores stale observers, and measures cards, heads and summaries anew', () => {
		const resize = stubResizeObserver();
		const intersections: Array<{
			observe: ReturnType<typeof vi.fn>;
			disconnect: ReturnType<typeof vi.fn>;
			notify: (target: Element) => void;
		}> = [];
		vi.stubGlobal('IntersectionObserver', class {
			observe = vi.fn();
			unobserve = vi.fn();
			disconnect = vi.fn();
			constructor(callback: IntersectionObserverCallback) {
				intersections.push({ observe: this.observe, disconnect: this.disconnect,
					notify: target => callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) });
			}
		});
		const { list, actions, track } = setupObserved('left');
		const a = card('a');
		const b = card('b');
		list.update({ cards: [a], hiddenTitleCount: 1, overflow: 0 });
		const measured = instrumentCard(track.querySelector<HTMLElement>('.lt-card')!, { offsetTop: 2, clientTop: 1, headHeight: 20 });
		const summary = track.querySelector<HTMLElement>('.lt-more')!;
		const summaryRect = vi.spyOn(summary, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 37));
		resize[0]!.notify([
			{ target: measured.el, borderBoxSize: [{ blockSize: 100 }] },
			{ target: measured.head, borderBoxSize: [{ blockSize: 30 }] },
			{ target: summary, borderBoxSize: [{ blockSize: 22 }] },
		]);
		intersections[0]!.notify(measured.el);
		expect(list.headOffset('a')).toBe(18);
		list.setFolded(true);
		list.update({ cards: [a, b], hiddenTitleCount: 1, overflow: 1 });
		list.bindObservers();
		expect(resize).toHaveLength(1);
		expect(intersections).toHaveLength(1);
		expect(resize[0]!.disconnect).toHaveBeenCalledTimes(1);
		expect(intersections[0]!.disconnect).toHaveBeenCalledTimes(1);
		expect(resize[0]!.observe).toHaveBeenCalledTimes(3);
		expect(intersections[0]!.observe).toHaveBeenCalledTimes(1);
		intersections[0]!.notify(measured.el);
		resize[0]!.notify([{ target: measured.el, borderBoxSize: [{ blockSize: 0 }] }]);
		expect(actions.cardVisible.mock.calls).toEqual([[a, true], [a, false]]);
		expect(list.positions()[0]?.height).toBe(100);
		expect(list.summaries()[0]?.height).toBe(22);
		expect(summaryRect).not.toHaveBeenCalled();
		list.setFolded(false);
		expect(resize[1]!.observe).toHaveBeenCalledTimes(6);
		expect(intersections[1]!.observe).toHaveBeenCalledTimes(2);
		expect(list.positions()[0]?.height).toBe(80);
		expect(list.headOffset('a')).toBe(13);
		expect(list.summaries()[0]?.height).toBe(37);
		list.dispose();
	});

	it('caches headOffset across repeated reads and sums offsetTop, clientTop and half head height', () => {
		stubResizeObserver();
		const { list } = setupObserved('right');
		list.update({ cards: [card('a', 'right')], hiddenTitleCount: 0, overflow: 0 });
		const a = instrumentCard(list.positions()[0]!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		expect(list.headOffset('a')).toBe(22);
		expect(list.headOffset('a')).toBe(22);
		expect(list.headOffset('a')).toBe(22);
		expect(a.counts).toMatchObject({ offsetTop: 1, clientTop: 1, headRect: 1 });
		list.dispose();
	});

	it('invalidates only the affected card on observer, header, preview, hover and focus changes', () => {
		const observers = stubResizeObserver();
		const { list, actions, track } = setupObserved('right');
		const cardA = card('a', 'right', {
			entries: [{ anchorId: 'occ', display: 'A', line: 2, kind: 'link', subpath: '' }],
		});
		const cardB = card('b', 'right');
		list.update({ cards: [cardA, cardB], hiddenTitleCount: 0, overflow: 0 });
		const [rowA, rowB] = list.positions();
		const a = instrumentCard(rowA!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		const b = instrumentCard(rowB!.el, { offsetTop: 11, clientTop: 5, headHeight: 20 });
		const expectBUnchanged = () => {
			expect(list.headOffset('b')).toBe(26);
			expect(b.counts).toMatchObject({ offsetTop: 1, clientTop: 1, headRect: 1 });
		};
		expect(list.headOffset('a')).toBe(22);
		expectBUnchanged();

		// ResizeObserver notification for head updates cached height and invalidates headOffset.
		observers[0]!.notify([{ target: a.head, borderBoxSize: [{ blockSize: 30 }] }]);
		expect(actions.resized).toHaveBeenCalledTimes(1);
		expect(list.headOffset('a')).toBe(25);
		expect(a.counts).toMatchObject({ offsetTop: 2, clientTop: 2, headRect: 1 });
		expectBUnchanged();

		// ResizeObserver notification for el invalidates headOffset.
		a.state.clientTop = 5;
		observers[0]!.notify([{ target: a.el, borderBoxSize: [{ blockSize: 96 }] }]);
		expect(list.headOffset('a')).toBe(27);
		expect(a.counts).toMatchObject({ offsetTop: 3, clientTop: 3, headRect: 1 });
		expectBUnchanged();

		// Header update (title and badge change) invalidates both head height and headOffset.
		a.state.offsetTop = 9;
		a.state.headHeight = 32;
		list.update({
			cards: [{ ...cardA, target: { ...cardA.target, title: 'Renamed A' }, locationNotFound: true }, cardB],
			hiddenTitleCount: 0,
			overflow: 0,
		});
		expect(list.headOffset('a')).toBe(30);
		expect(a.counts).toMatchObject({ offsetTop: 4, clientTop: 4, headRect: 2 });
		expectBUnchanged();

		// Preview update calling contentResized invalidates headOffset.
		a.state.offsetTop = 13;
		list.setTextPreview('a', { lines: [{ kind: 'text', text: 'Preview body' }], truncated: false });
		expect(list.headOffset('a')).toBe(34);
		expect(a.counts).toMatchObject({ offsetTop: 5, clientTop: 5, headRect: 3 });
		expectBUnchanged();

		// Hover enter and leave invalidate headOffset before notifying actions.hover.
		a.state.offsetTop = 17;
		a.el.dispatchEvent(new Event('pointerenter'));
		expect(list.headOffset('a')).toBe(38);
		expect(a.counts).toMatchObject({ offsetTop: 6, clientTop: 6 });
		expectBUnchanged();

		a.state.clientTop = 9;
		a.el.dispatchEvent(new Event('pointerleave'));
		expect(list.headOffset('a')).toBe(42);
		expect(a.counts).toMatchObject({ offsetTop: 7, clientTop: 7 });
		expectBUnchanged();

		// Focus enter and leave from a descendant invalidate headOffset.
		const chip = a.el.querySelector('.lt-chip')!;
		a.state.offsetTop = 21;
		chip.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		expect(list.headOffset('a')).toBe(46);
		expect(a.counts).toMatchObject({ offsetTop: 8, clientTop: 8 });
		expectBUnchanged();

		a.state.clientTop = 13;
		chip.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		expect(list.headOffset('a')).toBe(50);
		expect(a.counts).toMatchObject({ offsetTop: 9, clientTop: 9 });
		expectBUnchanged();

		const removeListener = vi.spyOn(track, 'removeEventListener');
		list.dispose();
		expect(removeListener).toHaveBeenCalledWith('focusout', expect.any(Function));
	});

	it('invalidates all cards when update changes card order and keeps cache when order is unchanged', () => {
		stubResizeObserver();
		const { list } = setupObserved('left');
		const cardA = card('a');
		const cardB = card('b');
		list.update({ cards: [cardA, cardB], hiddenTitleCount: 0, overflow: 0 });
		const [rowA, rowB] = list.positions();
		const a = instrumentCard(rowA!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		const b = instrumentCard(rowB!.el, { offsetTop: 11, clientTop: 5, headHeight: 20 });
		expect(list.headOffset('a')).toBe(22);
		expect(list.headOffset('b')).toBe(26);

		a.state.offsetTop = 15;
		b.state.offsetTop = 19;
		list.update({ cards: [cardA, cardB], hiddenTitleCount: 0, overflow: 0 });
		expect(list.headOffset('a')).toBe(22);
		expect(list.headOffset('b')).toBe(26);
		expect(a.counts.offsetTop).toBe(1);
		expect(b.counts.offsetTop).toBe(1);

		list.update({ cards: [cardB, cardA], hiddenTitleCount: 0, overflow: 0 });
		expect(list.headOffset('a')).toBe(30);
		expect(list.headOffset('b')).toBe(34);
		expect(a.counts.offsetTop).toBe(2);
		expect(b.counts.offsetTop).toBe(2);
		list.dispose();
	});

	it('invalidates all cards when a summary row changes the track child order with the same card keys', () => {
		stubResizeObserver();
		const { list, track } = setupObserved('left');
		const titleA = card('a', 'left', { group: 'title' });
		const bodyB = card('b');
		list.update({ cards: [titleA, bodyB], hiddenTitleCount: 0, overflow: 0 });
		const [rowA, rowB] = list.positions();
		const a = instrumentCard(rowA!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		const b = instrumentCard(rowB!.el, { offsetTop: 11, clientTop: 5, headHeight: 20 });
		expect(list.headOffset('a')).toBe(22);
		expect(list.headOffset('b')).toBe(26);

		// A hidden title card inserts the expandable summary between A and B: B becomes the third child.
		b.state.offsetTop = 5;
		list.update({ cards: [titleA, bodyB], hiddenTitleCount: 1, overflow: 0 });
		expect([...track.children].indexOf(b.el)).toBe(2);
		expect(list.headOffset('b')).toBe(20);
		expect(b.counts.offsetTop).toBe(2);
		expect(list.headOffset('a')).toBe(22);
		expect(a.counts.offsetTop).toBe(2);

		// Removing the summary moves B back; an unchanged child order keeps the caches.
		b.state.offsetTop = 11;
		list.update({ cards: [titleA, bodyB], hiddenTitleCount: 0, overflow: 0 });
		expect(list.headOffset('b')).toBe(26);
		expect(b.counts.offsetTop).toBe(3);
		list.update({ cards: [titleA, bodyB], hiddenTitleCount: 0, overflow: 0 });
		expect(list.headOffset('b')).toBe(26);
		expect(b.counts.offsetTop).toBe(3);
		list.dispose();
	});

	it('invalidates the cached head offset when only the preview is cleared', () => {
		stubResizeObserver();
		const { list } = setupObserved('right');
		list.update({ cards: [card('a', 'right')], hiddenTitleCount: 0, overflow: 0 });
		list.setTextPreview('a', { lines: [{ kind: 'text', text: 'Preview body' }], truncated: false });
		const a = instrumentCard(list.positions()[0]!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		expect(list.headOffset('a')).toBe(22);

		a.state.offsetTop = 13;
		list.clearPreview('a');
		expect(list.headOffset('a')).toBe(28);
		expect(a.counts.offsetTop).toBe(2);
		list.dispose();
	});

	it('remeasures all header offsets without clearing ResizeObserver height entries', () => {
		const observers = stubResizeObserver();
		const { list } = setupObserved('left');
		list.update({ cards: [card('a'), card('b')], hiddenTitleCount: 0, overflow: 0 });
		const [rowA, rowB] = list.positions();
		const a = instrumentCard(rowA!.el, { offsetTop: 7, clientTop: 3, headHeight: 24, cardHeight: 92 });
		const b = instrumentCard(rowB!.el, { offsetTop: 11, clientTop: 5, headHeight: 20, cardHeight: 84 });
		observers[0]!.notify([
			{ target: a.el, borderBoxSize: [{ blockSize: 92 }] },
			{ target: a.head, borderBoxSize: [{ blockSize: 24 }] },
			{ target: b.el, borderBoxSize: [{ blockSize: 84 }] },
			{ target: b.head, borderBoxSize: [{ blockSize: 20 }] },
		]);
		expect(list.headOffset('a')).toBe(22);
		expect(list.headOffset('b')).toBe(26);
		expect(a.counts.headRect).toBe(0);
		expect(b.counts.headRect).toBe(0);

		a.state.offsetTop = 17;
		b.state.offsetTop = 23;
		list.remeasure();
		expect(list.headOffset('a')).toBe(32);
		expect(list.headOffset('b')).toBe(38);
		expect(a.counts.offsetTop).toBe(2);
		expect(b.counts.offsetTop).toBe(2);
		expect(a.counts.headRect).toBe(0);
		expect(b.counts.headRect).toBe(0);

		for (let i = 0; i < 3; i++) {
			expect(list.positions().map(row => row.height)).toEqual([92, 84]);
		}
		expect(a.counts.cardRect).toBe(0);
		expect(b.counts.cardRect).toBe(0);
		list.dispose();
	});

	it('invalidates cache on bindObservers and ignores late callbacks from the previous observer', () => {
		const observers = stubResizeObserver();
		const { list, actions } = setupObserved('left');
		list.update({ cards: [card('a')], hiddenTitleCount: 0, overflow: 0 });
		const a = instrumentCard(list.positions()[0]!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		expect(list.headOffset('a')).toBe(22);
		const firstObserver = observers[0]!;

		a.state.offsetTop = 15;
		list.bindObservers();
		expect(firstObserver.disconnect).toHaveBeenCalledTimes(1);
		expect(observers).toHaveLength(2);
		expect(list.headOffset('a')).toBe(30);
		expect(a.counts.offsetTop).toBe(2);

		actions.resized.mockClear();
		a.state.offsetTop = 29;
		firstObserver.notify([{ target: a.head, borderBoxSize: [{ blockSize: 40 }] }]);
		expect(actions.resized).not.toHaveBeenCalled();
		expect(list.headOffset('a')).toBe(30);
		expect(a.counts.offsetTop).toBe(2);
		list.dispose();
	});

	it('reads header accessors on every call when ResizeObserver is unavailable', () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const { list } = setupObserved('left');
		list.update({ cards: [card('a')], hiddenTitleCount: 0, overflow: 0 });
		const a = instrumentCard(list.positions()[0]!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		expect(list.headOffset('a')).toBe(22);
		a.state.offsetTop = 13;
		expect(list.headOffset('a')).toBe(28);
		a.state.clientTop = 5;
		expect(list.headOffset('a')).toBe(30);
		expect(a.counts).toMatchObject({ offsetTop: 3, clientTop: 3, headRect: 3 });
		list.dispose();
	});

	it('returns 0 for a removed card and measures freshly when recreated with the same key', () => {
		stubResizeObserver();
		const { list } = setupObserved('left');
		const cardA = card('a');
		list.update({ cards: [cardA], hiddenTitleCount: 0, overflow: 0 });
		instrumentCard(list.positions()[0]!.el, { offsetTop: 7, clientTop: 3, headHeight: 24 });
		expect(list.headOffset('a')).toBe(22);

		list.update({ cards: [], hiddenTitleCount: 0, overflow: 0 });
		expect(list.headOffset('a')).toBe(0);

		list.update({ cards: [cardA], hiddenTitleCount: 0, overflow: 0 });
		const recreated = instrumentCard(list.positions()[0]!.el, { offsetTop: 13, clientTop: 5, headHeight: 30 });
		expect(list.headOffset('a')).toBe(33);
		expect(recreated.counts).toMatchObject({ offsetTop: 1, clientTop: 1, headRect: 1 });
		list.dispose();
	});
});
