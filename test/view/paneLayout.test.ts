// @vitest-environment jsdom

import type { EditorView } from '@codemirror/view';
import { beforeAll, expect, it, vi } from 'vitest';
import type { CardModel, CenterAnchor } from '../../src/model/types';
import type { CardList } from '../../src/view/cardList';
import { PaneLayout } from '../../src/view/paneLayout';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));

function card(key: string, anchor: CenterAnchor): CardModel {
	return {
		key, matchKey: key, side: 'right',
		target: { path: key + '.md', linkpath: key, title: key, extension: 'md', resolved: true },
		anchors: [anchor], entries: [], repeat: false, group: 'positional', openSubpath: null, previewSubpath: null,
		hue: 0, locationNotFound: false, inProperties: false, mtime: 1,
	};
}

it('places title and property cards at their native rows and body cards at their lines', () => {
	const cards = [
		card('title', { id: 'title', kind: 'title', from: 0, to: 0, line: 0, hidden: false }),
		card('property', { id: 'fm:related:0', kind: 'frontmatter', from: -1, to: -1, line: -1, hidden: false }),
		card('body', { id: 'body', kind: 'outgoing', from: 40, to: 45, line: 3, hidden: false }),
	];
	const scroller = document.body.createDiv();
	Object.defineProperty(scroller, 'clientHeight', { value: 500 });
	const list = {
		positions: () => cards.map(({ key }) => ({ key, el: document.body.createDiv(), height: 20 })),
		headOffset: () => 10,
		summaries: () => [],
		place: vi.fn(),
	} as unknown as CardList;
	const view = { state: { doc: { length: 100 } }, lineBlockAt: (pos: number) => ({ top: pos * 10 }) } as unknown as EditorView;
	const layout = new PaneLayout(list, scroller);
	layout.read(cards, view, { document: 100, title: 40, frontmatter: 160 });
	layout.compute();
	expect(layout.cards.map(({ key, anchorY, top }) => ({ key, anchorY, top }))).toEqual([
		{ key: 'title', anchorY: 40, top: 30 },
		{ key: 'property', anchorY: 160, top: 150 },
		{ key: 'body', anchorY: 500, top: 490 },
	]);
});

it('tracks focus when activeElement is inside a card without calling el.contains per card', () => {
	const cards = [
		card('first', { id: 'a', kind: 'outgoing', from: 0, to: 5, line: 0, hidden: false }),
		card('second', { id: 'b', kind: 'outgoing', from: 10, to: 15, line: 1, hidden: false }),
	];
	const scroller = document.body.createDiv();
	Object.defineProperty(scroller, 'clientHeight', { value: 500 });
	const firstEl = document.body.createDiv({ cls: 'lt-card', attr: { tabindex: 0 } });
	const secondEl = document.body.createDiv({ cls: 'lt-card', attr: { tabindex: 0 } });
	const chip = secondEl.createEl('button', { cls: 'lt-chip', text: 'L2' });
	const containsFirst = vi.spyOn(firstEl, 'contains');
	const containsSecond = vi.spyOn(secondEl, 'contains');
	const list = {
		positions: () => [
			{ key: 'first', el: firstEl, height: 20 },
			{ key: 'second', el: secondEl, height: 20 },
		],
		headOffset: () => 10,
		summaries: () => [],
		place: vi.fn(),
	} as unknown as CardList;
	const layout = new PaneLayout(list, scroller);
	try {
		chip.focus();
		expect(document.activeElement).toBe(chip);
		layout.read(cards, null, null);
		expect(layout.focused).toBe('second');
		expect(containsFirst).not.toHaveBeenCalled();
		expect(containsSecond).not.toHaveBeenCalled();

		firstEl.focus();
		layout.read(cards, null, null);
		expect(layout.focused).toBe('first');

		firstEl.blur();
		layout.read(cards, null, null);
		expect(layout.focused).toBeNull();
	} finally {
		firstEl.remove();
		secondEl.remove();
		scroller.remove();
	}
});
