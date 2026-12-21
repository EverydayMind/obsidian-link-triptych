import type { Side } from './types';

/** Geometry sampled at an anchor in client coordinates. */
export interface AnchorRectInput {
	side: Side;
	rect: { left: number; right: number; top: number; bottom: number } | null;
	startRect: { left: number; top: number; bottom: number } | null;
	empty: boolean;
	blockRect: { top: number; bottom: number } | null;
	defaultLineHeight: number;
	contentLeft: number;
	contentRight: number;
}

/** Chooses an exact text endpoint or an approximate widget endpoint. */
export function anchorPoint(input: AnchorRectInput): { x: number; y: number; approx: boolean } | null {
	const { side, startRect, empty, blockRect, defaultLineHeight, contentLeft, contentRight } = input;
	const rect = input.rect && input.rect.bottom > input.rect.top ? input.rect : null;
	const box = rect ?? blockRect;
	if (!box) return null;
	if (rect) {
		const height = rect.bottom - rect.top;
		const collapsed = !empty && startRect && rect.left === startRect.left && height === startRect.bottom - startRect.top;
		if (height <= 1.5 * defaultLineHeight && !collapsed) {
			return { x: side === 'right' ? rect.right : rect.left, y: (rect.top + rect.bottom) / 2, approx: false };
		}
	}
	return { x: side === 'right' ? contentRight : contentLeft, y: box.top + defaultLineHeight / 2, approx: true };
}
