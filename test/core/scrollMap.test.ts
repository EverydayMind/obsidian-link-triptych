import { expect, it } from 'vitest';
import { buildScrollMap, type ScrollMapInput } from '../../src/core/scrollMap';

const base: ScrollMapInput = {
	controls: [],
	centerRange: 800,
	centerViewport: 400,
	sideRange: 320,
	sideViewport: 200,
	focusRatio: 0.35,
};

it.each([0, 0.5, 1])('disables mapping when the center range is %s', (centerRange) => {
	const result = buildScrollMap({ ...base, centerRange, controls: [{ anchorY: 230, cardTop: 200 }] });
	expect(result.enabled).toBe(false);
	expect(result.points).toEqual([]);
	expect([-10, 0, centerRange, 500].map(result.map)).toEqual([0, 0, 0, 0]);
});

it('interpolates endpoints in a straight line without controls and clamps its input', () => {
	const result = buildScrollMap(base);
	expect(result.enabled).toBe(true);
	expect(result.points).toEqual([{ v: 0, s: 0 }, { v: 800, s: 320 }]);
	expect([-20, 0, 200, 400, 800, 900].map(result.map)).toEqual([0, 0, 80, 160, 320, 320]);
});

it.each([0, -30])('maps all positions to zero when the side range is %s', (sideRange) => {
	const result = buildScrollMap({ ...base, sideRange, controls: [{ anchorY: 200, cardTop: 300 }] });
	expect(result.enabled).toBe(true);
	expect(result.points).toEqual([{ v: 0, s: 0 }, { v: 60, s: 0 }, { v: 800, s: 0 }]);
	expect([0, 50, 100, 800].map(result.map)).toEqual([0, 0, 0, 0]);
});

it('keeps endpoints and uses the minimum side coordinate in each nearby group', () => {
	const controls = [
		{ anchorY: 140.5, cardTop: 200 },
		{ anchorY: 240.5, cardTop: 115 },
		{ anchorY: 240, cardTop: 140 },
		{ anchorY: 240, cardTop: 130 },
		{ anchorY: 240.75, cardTop: 170 },
		{ anchorY: 340, cardTop: 2 },
		{ anchorY: 939.5, cardTop: 75 },
	];
	const result = buildScrollMap({ ...base, controls });
	expect(result.points).toEqual([
		{ v: 0, s: 0 }, { v: 100, s: 45 }, { v: 100.75, s: 100 }, { v: 200, s: 100 }, { v: 800, s: 320 },
	]);
	expect(result.map(50)).toBe(22.5);
	expect(result.map(100)).toBe(45);
	expect(result.map(100.375)).toBe(72.5);
	expect(buildScrollMap({ ...base, controls: [...controls].reverse() }).points).toEqual(result.points);
});

it('preserves aligned positional controls with equal viewports and ranges', () => {
	const controls = [180, 280, 550, 900].map((y) => ({ anchorY: y, cardTop: y }));
	const input = { ...base, controls, sideViewport: base.centerViewport, sideRange: base.centerRange };
	const result = buildScrollMap(input);
	expect(result.points).toEqual([
		{ v: 0, s: 0 }, { v: 40, s: 40 }, { v: 140, s: 140 }, { v: 410, s: 410 }, { v: 760, s: 760 }, { v: 800, s: 800 },
	]);
	for (const { anchorY, cardTop } of controls) {
		expect(result.map(anchorY - input.focusRatio * input.centerViewport)).toBe(cardTop - input.focusRatio * input.sideViewport);
	}
});

it.each([Number.NaN, Number.POSITIVE_INFINITY])('disables mapping when the center range is %s', (centerRange) => {
	const result = buildScrollMap({ ...base, centerRange });
	expect(result.enabled).toBe(false);
	expect(result.map(100)).toBe(0);
});

it('ignores controls built from NaN measurements and keeps both endpoints', () => {
	const controls = [
		{ anchorY: 240, cardTop: Number.NaN },
		{ anchorY: Number.NaN, cardTop: 100 },
		{ anchorY: 440, cardTop: 170 },
	];
	const result = buildScrollMap({ ...base, controls });
	expect(result.points).toEqual([{ v: 0, s: 0 }, { v: 300, s: 100 }, { v: 800, s: 320 }]);
	expect(result.map(0)).toBe(0);
	expect(result.map(800)).toBe(320);
	expect(result.map(Number.NaN)).toBe(0);
});

it.each([Number.NaN, Number.POSITIVE_INFINITY])('flattens the map when the side range is %s', (sideRange) => {
	const result = buildScrollMap({ ...base, sideRange, controls: [{ anchorY: 440, cardTop: 170 }] });
	expect(result.enabled).toBe(true);
	for (const v of [0, 300, 800]) expect(result.map(v)).toBe(0);
});

it('starts at zero with 300 title cards above the first positional card (A-D2)', () => {
	const input = {
		...base, centerRange: 3200, centerViewport: 800, sideViewport: 800, sideRange: 32400 - 800,
	};
	const withHeading = buildScrollMap({ ...input, controls: [{ anchorY: 500, cardTop: 32300 }] });
	expect(withHeading.map(0)).toBe(0);
	expect(withHeading.map(220)).toBe(31600);
	expect(buildScrollMap(input).map(0)).toBe(0);

	const stacked = Array.from({ length: 300 }, (_, i) => ({ anchorY: 0, cardTop: i * 108 }));
	expect(buildScrollMap({ ...input, controls: stacked }).points).toEqual([{ v: 0, s: 0 }, { v: 3200, s: 31600 }]);
});

it('preserves both endpoints and remains monotonic on 300 dense sets of samples', () => {
	let seed = 0x42d126fb;
	const random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 2 ** 32;
	};
	for (let run = 0; run < 300; run++) {
		const centerRange = 2 + random() * 1200;
		const sideRange = random() * 1600;
		const controls = Array.from({ length: 40 }, () => ({
			anchorY: (random() * 1.2 - 0.1) * centerRange + 140,
			cardTop: (random() * 1.2 - 0.1) * sideRange + 70,
		}));
		const { map } = buildScrollMap({ ...base, controls, centerRange, sideRange });
		expect(map(0)).toBe(0);
		expect(map(centerRange)).toBe(sideRange);
		let previous = 0;
		for (let sample = 1; sample <= 256; sample++) {
			const current = map(centerRange * sample / 256);
			expect(current, 'case ' + run + ', sample ' + sample).toBeGreaterThanOrEqual(previous);
			previous = current;
		}
	}
});
