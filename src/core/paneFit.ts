import type { Side } from './types';

export const MIN_CENTER = 420;
export const MIN_PANE = 200;
export const RAIL = 32;

export type PaneState = { mode: 'open'; width: number } | { mode: 'rail' };
export type PaneFit =
	| { kind: 'full' | 'shrunk' | 'single'; left: PaneState; right: PaneState }
	| { kind: 'none' };

export function fitPanes(input: {
	contentWidth: number;
	originalPadding: number;
	left: number;
	right: number;
	open: Side;
}): PaneFit {
	const { contentWidth, originalPadding, left, right, open } = input;
	const avail = contentWidth - Math.ceil(originalPadding) - MIN_CENTER;
	if (![contentWidth, originalPadding, left, right].every(Number.isFinite) || avail < MIN_PANE + RAIL) {
		return { kind: 'none' };
	}
	if (left + right <= avail) {
		return { kind: 'full', left: { mode: 'open', width: left }, right: { mode: 'open', width: right } };
	}
	if (avail >= 2 * MIN_PANE) {
		const extra = avail - 2 * MIN_PANE;
		const wanted = left + right - 2 * MIN_PANE;
		return {
			kind: 'shrunk',
			left: { mode: 'open', width: MIN_PANE + Math.floor((left - MIN_PANE) * extra / wanted) },
			right: { mode: 'open', width: MIN_PANE + Math.floor((right - MIN_PANE) * extra / wanted) },
		};
	}
	const rail = { mode: 'rail' } as const;
	const pane = { mode: 'open', width: Math.min(input[open], avail - RAIL) } as const;
	return { kind: 'single', left: open === 'left' ? pane : rail, right: open === 'right' ? pane : rail };
}

export function paneWidth(pane: PaneState): number {
	return pane.mode === 'rail' ? RAIL : pane.width;
}

export function sameFit(a: Exclude<PaneFit, { kind: 'none' }> | null, b: Exclude<PaneFit, { kind: 'none' }>): boolean {
	return a?.kind === b.kind && paneWidth(a.left) === paneWidth(b.left) && paneWidth(a.right) === paneWidth(b.right);
}
