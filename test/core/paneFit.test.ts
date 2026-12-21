import { expect, it } from 'vitest';
import { fitPanes, MIN_CENTER, MIN_PANE, paneWidth, RAIL, sameFit } from '../../src/core/paneFit';

const defaults = { contentWidth: 1020, originalPadding: 0, left: 300, right: 300, open: 'left', panes: 'both' } as const;

it.each([
	[1020, 'full', 300, 300],
	[1019, 'shrunk', 299, 299],
	[820, 'shrunk', 200, 200],
	[819, 'single', 300, 32],
	[652, 'single', 200, 32],
	[651, 'none', 0, 0],
] as const)('fits the width boundary at %i as %s', (contentWidth, kind, left, right) => {
	const fit = fitPanes({ ...defaults, contentWidth });
	expect(fit.kind).toBe(kind);
	if (fit.kind !== 'none') expect([paneWidth(fit.left), paneWidth(fit.right)]).toEqual([left, right]);
});

it('treats fits as the same only for the same kind and the same column widths', () => {
	const fit = (contentWidth: number, open: 'left' | 'right' = 'left') => {
		const result = fitPanes({ ...defaults, contentWidth, open });
		if (result.kind === 'none') throw new Error('unexpected none');
		return result;
	};
	expect(sameFit(null, fit(1100))).toBe(false);
	expect(sameFit(fit(1100), fit(1300))).toBe(true);
	expect(sameFit(fit(1100), fit(900))).toBe(false);
	// Shrunk widths are floored: 900 and 901 both give 240 px columns, 910 gives 245 px.
	expect(sameFit(fit(900), fit(901))).toBe(true);
	expect(sameFit(fit(900), fit(910))).toBe(false);
	// A single pane is capped at its setting (300 px from 752 px up) and otherwise follows the width.
	expect(sameFit(fit(760), fit(800))).toBe(true);
	expect(sameFit(fit(700), fit(720))).toBe(false);
	expect(sameFit(fit(700, 'left'), fit(700, 'right'))).toBe(false);
});

it('rounds the final widths down at the asymmetric 201/202 boundary', () => {
	expect(fitPanes({ ...defaults, contentWidth: 822, left: 201, right: 202 })).toEqual({
		kind: 'shrunk', left: { mode: 'open', width: 200 }, right: { mode: 'open', width: 201 },
	});
});

it('rounds fractional native padding up and honors either side preference', () => {
	const input = { ...defaults, originalPadding: 1.25, contentWidth: 704 };
	expect(fitPanes(input)).toEqual({ kind: 'single', left: { mode: 'open', width: 250 }, right: { mode: 'rail' } });
	expect(fitPanes({ ...input, open: 'right' })).toEqual({
		kind: 'single', left: { mode: 'rail' }, right: { mode: 'open', width: 250 },
	});
	expect(fitPanes({ ...input, contentWidth: 653 })).toEqual({ kind: 'none' });
});

it.each(['left', 'right'] as const)('fits only the %s pane at its width boundaries', panes => {
	const other = panes === 'left' ? 'right' : 'left';
	for (const [contentWidth, kind, width] of [[720, 'full', 300], [719, 'shrunk', 299], [620, 'shrunk', 200]] as const) {
		const fit = fitPanes({ ...defaults, contentWidth, panes, open: other });
		if (fit.kind === 'none') throw new Error('unexpected none');
		expect(fit.kind).toBe(kind);
		expect(fit[panes]).toEqual({ mode: 'open', width });
		expect(fit[other]).toEqual({ mode: 'hidden' });
		expect(paneWidth(fit[other])).toBe(0);
	}
	expect(fitPanes({ ...defaults, contentWidth: 619, panes })).toEqual({ kind: 'none' });
});

it('rounds fractional padding up for one pane and compares hidden and rail states separately', () => {
	const fit = fitPanes({ ...defaults, originalPadding: 0.25, contentWidth: 720, panes: 'left' });
	expect(fit).toEqual({ kind: 'shrunk', left: { mode: 'open', width: 299 }, right: { mode: 'hidden' } });
	if (fit.kind === 'none') throw new Error('unexpected none');
	expect(sameFit(fit, { ...fit, right: { mode: 'rail' } })).toBe(false);
	expect(sameFit(fit, { ...fit, right: { mode: 'hidden' } })).toBe(true);
});

it('keeps the center and pane width invariants across seeded settings and host widths', () => {
	let seed = 2301;
	const int = (limit: number) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed % limit;
	};
	for (let left = 200; left <= 560; left++) {
		for (let sample = 0; sample < 5; sample++) {
			const right = 200 + int(361);
			const originalPadding = int(800) / 10;
			const contentWidth = 600 + int(1100);
			const open = int(2) ? 'left' : 'right';
			for (const panes of ['both', 'left', 'right'] as const) {
				const fit = fitPanes({ contentWidth, originalPadding, left, right, open, panes });
				const enough = contentWidth - Math.ceil(originalPadding) - MIN_CENTER >= MIN_PANE + (panes === 'both' ? RAIL : 0);
				expect(fit.kind !== 'none').toBe(enough);
				if (fit.kind === 'none') continue;
				expect(contentWidth - originalPadding - paneWidth(fit.left) - paneWidth(fit.right)).toBeGreaterThanOrEqual(MIN_CENTER);
				for (const [side, width] of [['left', left], ['right', right]] as const) {
					const pane = fit[side];
					expect(pane.mode === 'hidden').toBe(panes !== 'both' && panes !== side);
					if (pane.mode === 'hidden') expect(paneWidth(pane)).toBe(0);
					else if (pane.mode === 'rail') {
						expect(panes).toBe('both');
						expect(paneWidth(pane)).toBe(32);
					} else {
						expect(Number.isInteger(pane.width)).toBe(true);
						expect(pane.width).toBeGreaterThanOrEqual(MIN_PANE);
						expect(pane.width).toBeLessThanOrEqual(width);
					}
				}
			}
		}
	}
});

it.each(['contentWidth', 'originalPadding', 'left', 'right'] as const)('rejects non-finite %s', key => {
	for (const panes of ['both', 'left', 'right'] as const) {
		for (const value of [NaN, Infinity, -Infinity]) expect(fitPanes({ ...defaults, panes, [key]: value })).toEqual({ kind: 'none' });
	}
});
