import { describe, expect, it } from 'vitest';
import { anchorPoint, type AnchorRectInput } from '../../src/core/anchorPoint';

const base: AnchorRectInput = {
	side: 'right',
	rect: { left: 100, right: 104, top: 20, bottom: 34 },
	startRect: { left: 80, top: 20, bottom: 34 },
	empty: false,
	blockRect: null,
	defaultLineHeight: 16,
	contentLeft: 40,
	contentRight: 450,
};

describe('anchorPoint', () => {
	it('uses the right edge for an outgoing link', () => {
		expect(anchorPoint(base)).toEqual({ x: 104, y: 27, approx: false });
	});

	it('uses the left edge for a backlink anchor', () => {
		expect(anchorPoint({ ...base, side: 'left' })).toEqual({ x: 100, y: 27, approx: false });
	});

	it('uses the first line of a block when coordinates are unavailable', () => {
		expect(anchorPoint({ ...base, rect: null, blockRect: { top: 50, bottom: 120 } }))
			.toEqual({ x: 450, y: 58, approx: true });
	});

	it('uses the first line of a tall widget', () => {
		expect(anchorPoint({ ...base, side: 'left', rect: { ...base.rect!, bottom: 100 } }))
			.toEqual({ x: 40, y: 28, approx: true });
	});

	it('treats identical endpoints of a nonempty range as approximate', () => {
		expect(anchorPoint({ ...base, startRect: { left: 100, top: 20, bottom: 34 } }))
			.toEqual({ x: 450, y: 28, approx: true });
	});

	it('keeps an empty range with a zero-width endpoint exact', () => {
		const rect = { left: 100, right: 100, top: 20, bottom: 34 };
		expect(anchorPoint({ ...base, rect, startRect: rect, empty: true }))
			.toEqual({ x: 100, y: 27, approx: false });
	});

	it('does not infer a collapsed range from matching x at different heights', () => {
		expect(anchorPoint({ ...base, startRect: { left: 100, top: 20, bottom: 36 } }))
			.toEqual({ x: 104, y: 27, approx: false });
	});

	it('returns null when there is no measured rectangle', () => {
		expect(anchorPoint({ ...base, rect: null })).toBeNull();
	});

	it.each([20, 19])('uses the block or returns null when the rectangle ends at %s', bottom => {
		const rect = { ...base.rect!, bottom };
		expect(anchorPoint({ ...base, rect, blockRect: { top: 50, bottom: 120 } }))
			.toEqual({ x: 450, y: 58, approx: true });
		expect(anchorPoint({ ...base, rect })).toBeNull();
	});
});
