import type { Panes, Side } from './types';

export const MIN_CENTER = 420;
export const MIN_PANE = 200;
export const RAIL = 32;

export type PaneState = { mode: 'open'; width: number } | { mode: 'rail' } | { mode: 'hidden' };
export type PaneFit =
	| { kind: 'full' | 'shrunk' | 'single'; left: PaneState; right: PaneState }
	| { kind: 'none' };

const hidden = { mode: 'hidden' } as const;

export function fitPanes(input: {
	contentWidth: number;
	originalPadding: number;
	left: number;
	right: number;
	open: Side;
	panes: Panes;
}): PaneFit {
	const { contentWidth, originalPadding, left, right, open, panes } = input;
	const avail = contentWidth - Math.ceil(originalPadding) - MIN_CENTER;
	if (![contentWidth, originalPadding, left, right].every(Number.isFinite)) return { kind: 'none' };
	if (panes !== 'both') {
		if (avail < MIN_PANE) return { kind: 'none' };
		const kind = input[panes] <= avail ? 'full' : 'shrunk';
		const pane = { mode: 'open', width: Math.min(input[panes], avail) } as const;
		return { kind, left: panes === 'left' ? pane : hidden, right: panes === 'right' ? pane : hidden };
	}
	if (avail < MIN_PANE + RAIL) return { kind: 'none' };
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
	if (pane.mode === 'open') return pane.width;
	return pane.mode === 'rail' ? RAIL : 0;
}

export function sameFit(a: Exclude<PaneFit, { kind: 'none' }> | null, b: Exclude<PaneFit, { kind: 'none' }>): boolean {
	return a?.kind === b.kind && a.left.mode === b.left.mode && a.right.mode === b.right.mode
		&& paneWidth(a.left) === paneWidth(b.left) && paneWidth(a.right) === paneWidth(b.right);
}
