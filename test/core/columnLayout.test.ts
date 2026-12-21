import { expect, it } from 'vitest';
import { columnContentHeight, layoutColumn, type LayoutItem } from '../../src/core/columnLayout';

function cost(items: readonly LayoutItem[], tops: readonly number[]): number {
	return items.reduce((sum, { desired }, index) => sum + (tops[index]! - desired) ** 2, 0);
}

function exhaustiveCost(items: readonly LayoutItem[], gap: number): number {
	if (items.length === 0) return 0;
	let offset = 0;
	const shifted = items.map(({ desired, height }) => {
		const z = desired - offset;
		offset += height + gap;
		return z;
	});

	let best = Infinity;
	const partitionCount = 2 ** (items.length - 1);
	for (let mask = 0; mask < partitionCount; mask++) {
		let start = 0;
		let previous = 0;
		let total = 0;
		for (let end = 1; end <= items.length; end++) {
			if (end < items.length && (mask & (1 << (end - 1))) === 0) continue;
			const block = shifted.slice(start, end);
			const level = Math.max(0, block.reduce((sum, z) => sum + z, 0) / block.length);
			if (level < previous) {
				total = Infinity;
				break;
			}
			for (const z of block) total += (z - level) ** 2;
			previous = level;
			start = end;
		}
		best = Math.min(best, total);
	}
	return best;
}

it('matches exhaustive partition search and satisfies spacing over 500 seeded cases', () => {
	let seed = 0x28da4a17;
	const random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 2 ** 32;
	};
	for (let run = 0; run < 500; run++) {
		const items = Array.from({ length: 1 + Math.floor(random() * 7) }, () => ({
			desired: Math.round(random() * 900 - 100) / 4,
			height: Math.round(random() * 240) / 4,
		}));
		const gap = Math.round(random() * 100) / 4;
		const tops = layoutColumn(items, gap);
		expect(tops).toHaveLength(items.length);
		expect(tops[0]).toBeGreaterThanOrEqual(0);
		for (let i = 1; i < tops.length; i++) {
			expect(tops[i]!).toBeGreaterThanOrEqual(tops[i - 1]! + items[i - 1]!.height + gap - 1e-10);
		}
		expect(Math.abs(cost(items, tops) - exhaustiveCost(items, gap)), 'case ' + run).toBeLessThanOrEqual(1e-6);
		expect(layoutColumn(items, gap)).toEqual(tops);
	}
});

it('preserves already spaced desired positions', () => {
	expect(layoutColumn([{ desired: 4, height: 5 }, { desired: 20, height: 12 }], 3)).toEqual([4, 20]);
});

it('centers a crowded group and respects the lower bound', () => {
	const crowded = [{ desired: 30, height: 12 }, { desired: 30, height: 12 }, { desired: 30, height: 12 }];
	expect(layoutColumn(crowded, 3)).toEqual([15, 30, 45]);
	expect(layoutColumn(crowded.map((item) => ({ ...item, desired: -3 })), 3)).toEqual([0, 15, 30]);
	expect(layoutColumn([], 3)).toEqual([]);
});

it('sizes the track from its last card and bottom padding, with the viewport as a minimum', () => {
	expect(columnContentHeight([0, 91], [90, 31], 100, 4)).toBe(126);
	expect(columnContentHeight([12], [30], 100, 4)).toBe(100);
	expect(columnContentHeight([], [], 100, 4)).toBe(100);
});
