import type { Rect } from './types';
import type { BacklinkEntry } from '../model/types';

export interface PlacedCard {
	key: string;
	matchKey: string;
	rect: Rect;
}

interface CardMatch {
	nextKey: string;
	previousKey: string;
}

function compareKeys(a: string, b: string): number {
	if (a < b) return -1;
	return a === b ? 0 : 1;
}

function centerDistance(a: Rect, b: Rect): number {
	return Math.hypot((a.left + a.right - b.left - b.right) / 2, (a.top + a.bottom - b.top - b.bottom) / 2);
}

export function matchCards(previous: readonly PlacedCard[], next: readonly PlacedCard[]): CardMatch[] {
	const previousByMatchKey = new Map<string, PlacedCard[]>();
	for (const card of previous) {
		const group = previousByMatchKey.get(card.matchKey);
		if (group) group.push(card);
		else previousByMatchKey.set(card.matchKey, [card]);
	}

	const pairs: Array<CardMatch & { distance: number }> = [];
	for (const card of next) {
		for (const old of previousByMatchKey.get(card.matchKey) ?? []) {
			pairs.push({ nextKey: card.key, previousKey: old.key, distance: centerDistance(old.rect, card.rect) });
		}
	}
	pairs.sort((a, b) => a.distance - b.distance ||
		compareKeys(a.nextKey, b.nextKey) || compareKeys(a.previousKey, b.previousKey));

	const matches: CardMatch[] = [];
	const usedNext = new Set<string>();
	const usedPrevious = new Set<string>();
	for (const { nextKey, previousKey } of pairs) {
		if (usedNext.has(nextKey) || usedPrevious.has(previousKey)) continue;
		matches.push({ nextKey, previousKey });
		usedNext.add(nextKey);
		usedPrevious.add(previousKey);
	}
	return matches.sort((a, b) => compareKeys(a.nextKey, b.nextKey));
}

export function pickOldCenterCard(
	next: ReadonlyArray<PlacedCard & { targetPath: string | null; visible: boolean }>,
	oldCenterPath: string,
): string | null {
	let first: PlacedCard | undefined;
	for (const card of next) {
		if (card.visible && card.targetPath === oldCenterPath && (!first || card.rect.top < first.rect.top)) {
			first = card;
		}
	}
	return first?.key ?? null;
}

export function transitionDirection(clickedSide: 'left' | 'right'): 'forward' | 'back' {
	return clickedSide === 'right' ? 'forward' : 'back';
}

/** Maps a box at its destination back to its starting geometry. */
export function flipTransform(from: Rect, to: Rect, scale: boolean): { dx: number; dy: number; sx: number; sy: number } {
	const ratio = (start: number, end: number) => scale && start > 0 && end > 0 ? start / end : 1;
	return {
		dx: from.left - to.left,
		dy: from.top - to.top,
		sx: ratio(from.right - from.left, to.right - to.left),
		sy: ratio(from.bottom - from.top, to.bottom - to.top),
	};
}

/** Selects the requested backlink occurrence or the first available text reference. */
export function destinationEntry(entries: readonly BacklinkEntry[], entryIndex: number | null): BacklinkEntry | null {
	return (entryIndex === null ? undefined : entries[entryIndex])
		?? entries.find(entry => entry.kind !== 'frontmatter') ?? entries[0] ?? null;
}
