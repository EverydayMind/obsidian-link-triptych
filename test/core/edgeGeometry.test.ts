import { expect, it } from 'vitest';
import { edgeFor, edgePath, shouldDrawEdge, spreadOffsets, type EdgeInput } from '../../src/core/edgeGeometry';

it('draws left to right with rounded coordinates and a 40 px minimum handle', () => {
	const a = { x: -0.04, y: 17.26 };
	const b = { x: 70.02, y: -0.01 };
	expect(edgePath(a, b)).toBe('M 0 17.3 C 40 17.3 30 0 70 0');
	expect(edgePath(b, a)).toBe('M 0 17.3 C 40 17.3 30 0 70 0');
	expect(edgePath({ x: 0, y: 2 }, { x: 200, y: 3 })).toBe('M 0 2 C 100 2 100 3 200 3');
});

it('draws any card overlapping the overscan or explicitly emphasized', () => {
	const visible = { top: 100, bottom: 200 };
	expect(shouldDrawEdge({ top: 20, bottom: 52 }, visible, false)).toBe(true);
	expect(shouldDrawEdge({ top: 20, bottom: 51.9 }, visible, false)).toBe(false);
	expect(shouldDrawEdge({ top: 248, bottom: 400 }, visible, false)).toBe(true);
	expect(shouldDrawEdge({ top: 248.1, bottom: 400 }, visible, false)).toBe(false);
	expect(shouldDrawEdge({ top: 300, bottom: 400 }, visible, true)).toBe(true);
	expect(shouldDrawEdge({ top: 20, bottom: 99 }, visible, false, 0)).toBe(false);
});

const base: EdgeInput = {
	cardPoint: { x: 0, y: 100 }, anchorPoint: { x: 120, y: 120 },
	centerVisible: { top: 80, bottom: 140 }, sideVisible: { top: 90, bottom: 160 },
	emphasized: false, anchorApprox: false,
};

it('classifies visible edges as full or approximate without changing their geometry', () => {
	const d = 'M 0 100 C 60 100 60 120 120 120';
	expect(edgeFor(base)).toEqual({ d, cls: 'full' });
	expect(edgeFor({ ...base, anchorApprox: true })).toEqual({ d, cls: 'approx' });
});

it('skips edges for invisible cards and clips emphasized or overscanned cards to the side boundary', () => {
	const far = { ...base, cardPoint: { x: 0, y: 230 }, anchorApprox: true };
	expect(edgeFor(far)).toBeNull();
	expect(edgeFor({ ...far, emphasized: true })).toEqual({
		d: 'M 0 160 C 60 160 60 120 120 120', cls: 'clipped-side',
	});
	expect(edgeFor({ ...base, cardPoint: { x: 0, y: 42 } })).toEqual({
		d: 'M 0 90 C 60 90 60 120 120 120', cls: 'clipped-side',
	});
});

it('clips both coordinates when needed and gives center clipping precedence', () => {
	expect(edgeFor({
		...base, cardPoint: { x: 0, y: 50 }, anchorPoint: { x: 120, y: 170 }, anchorApprox: true,
	})).toEqual({ d: 'M 0 90 C 60 90 60 140 120 140', cls: 'clipped-center' });
	expect(edgeFor({ ...base, anchorPoint: { x: 120, y: 60 } })).toEqual({
		d: 'M 0 100 C 60 100 60 80 120 80', cls: 'clipped-center',
	});
});

it('spreads offsets symmetrically around zero', () => {
	expect(spreadOffsets(0)).toEqual([]);
	expect(spreadOffsets(1)).toEqual([0]);
	expect(spreadOffsets(2)).toEqual([-2, 2]);
	expect(spreadOffsets(3)).toEqual([-4, 0, 4]);
	expect(spreadOffsets(4, 6)).toEqual([-9, -3, 3, 9]);
});
