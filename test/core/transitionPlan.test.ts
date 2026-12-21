import { expect, it } from 'vitest';
import { destinationEntry, flipTransform, matchCards, pickOldCenterCard, transitionDirection, type PlacedCard } from '../../src/core/transitionPlan';
import type { BacklinkEntry } from '../../src/model/types';

function card(key: string, matchKey: string, x: number, y: number): PlacedCard {
	return { key, matchKey, rect: { left: x - 3, right: x + 3, top: y - 5, bottom: y + 5 } };
}

it('greedily takes the closest rect centers one-to-one and omits unmatched cards', () => {
	const previous = [card('p1', 'same', 0, 0), card('p2', 'same', 0, 11), card('p3', 'different', 0, 9)];
	const next = [card('z', 'same', 0, 14), card('a', 'same', 0, 10), card('b', 'same', 0, 90)];
	expect(matchCards(previous, next)).toEqual([
		{ nextKey: 'a', previousKey: 'p2' }, { nextKey: 'z', previousKey: 'p1' },
	]);
	expect(matchCards([], next)).toEqual([]);
	expect(matchCards(previous, [])).toEqual([]);
});

it('uses both axes and rect centers even when cards have different dimensions', () => {
	const short = card('short', 'same', 20, 0);
	const wide = { key: 'wide', matchKey: 'same', rect: { left: 2, right: 198, top: -10, bottom: 10 } };
	expect(matchCards([short, wide], [card('next', 'same', 100, 5)])).toEqual([
		{ nextKey: 'next', previousKey: 'wide' },
	]);
});

it('breaks ties by next key and then previous key independent of input order', () => {
	const previous = [card('old-z', 'same', 0, 0), card('old-A', 'same', 0, 0)];
	const next = [card('new-z', 'same', 0, 0), card('new-B', 'same', 0, 0), card('new-A', 'same', 0, 0)];
	const matches = [{ nextKey: 'new-A', previousKey: 'old-A' }, { nextKey: 'new-B', previousKey: 'old-z' }];
	expect(matchCards(previous, next)).toEqual(matches);
	expect(matchCards([...previous].reverse(), [...next].reverse())).toEqual(matches);
});

it('picks the uppermost visible card with the exact old center path', () => {
	const cards = [
		{ ...card('lower', 'same', 0, 80), targetPath: 'Note.md', visible: true },
		{ ...card('hidden', 'same', 0, 0), targetPath: 'Note.md', visible: false },
		{ ...card('other', 'same', 0, 5), targetPath: 'note.md', visible: true },
		{ ...card('unresolved', 'same', 0, 10), targetPath: null, visible: true },
		{ ...card('upper', 'same', 0, 30), targetPath: 'Note.md', visible: true },
	];
	expect(pickOldCenterCard(cards, 'Note.md')).toBe('upper');
	expect(pickOldCenterCard(cards, 'Missing.md')).toBeNull();
});

it('moves forward from the right and back from the left', () => {
	expect(transitionDirection('right')).toBe('forward');
	expect(transitionDirection('left')).toBe('back');
});

it('calculates translation with optional scaling and avoids zero-size scale factors', () => {
	const start = { left: 8, top: 12, right: 88, bottom: 62 };
	const end = { left: 108, top: 2, right: 148, bottom: 102 };
	expect(flipTransform(start, end, false)).toEqual({ dx: -100, dy: 10, sx: 1, sy: 1 });
	expect(flipTransform(start, end, true)).toEqual({ dx: -100, dy: 10, sx: 2, sy: 0.5 });
	expect(flipTransform({ ...start, right: start.left }, { ...end, bottom: end.top }, true))
		.toEqual({ dx: -100, dy: 10, sx: 1, sy: 1 });
});

it('chooses the explicit occurrence or falls back to text before properties', () => {
	const text: BacklinkEntry = { sourcePath: 'Note.md', from: 2, to: 7, line: 1, original: '[[A]]', kind: 'link' };
	const property: BacklinkEntry = { ...text, from: -1, to: -1, line: -1, kind: 'frontmatter' };
	expect(destinationEntry([property, text], 0)).toBe(property);
	expect(destinationEntry([property, text], 1)).toBe(text);
	expect(destinationEntry([property, text], 2)).toBe(text);
	expect(destinationEntry([property, text], null)).toBe(text);
	expect(destinationEntry([property], -1)).toBe(property);
	expect(destinationEntry([], 0)).toBeNull();
});
