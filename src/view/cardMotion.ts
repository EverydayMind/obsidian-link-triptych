import { flipTransform, matchCards, type PlacedCard } from '../core/transitionPlan';
import type { Rect, Side } from '../core/types';
import type { CardModel } from '../model/types';
import type { OverlayElements } from './hostOverlay';
import type { MotionEffects } from './motionEffects';

export interface TransitionRow {
	el: HTMLElement;
	card: CardModel | null;
}

interface CapturedRow extends TransitionRow {
	side: Side;
	rect: Rect;
	visible: boolean;
	clipTop: number;
	clipBottom: number;
}

interface CapturedCard extends PlacedCard {
	side: Side;
	targetPath: string | null;
	visible: boolean;
}

export type TransitionRows = (side: Side, summaries: boolean, clickedKey?: string) => TransitionRow[];

export function relativeRect(rect: Rect, root: Rect): Rect {
	return { left: rect.left - root.left, right: rect.right - root.left, top: rect.top - root.top, bottom: rect.bottom - root.top };
}

export function transform(from: Rect, to: Rect, scale: boolean): string {
	const { dx, dy, sx, sy } = flipTransform(from, to, scale);
	return `translate(${dx}px, ${dy}px)${scale ? ` scale(${sx}, ${sy})` : ''}`;
}

function overlaps(a: Rect, b: Rect): boolean {
	return Math.min(a.right, b.right) > Math.max(a.left, b.left)
		&& Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
}

export function capture(overlay: OverlayElements, root: Rect, sides: readonly Side[], rows: TransitionRows,
	summaries: boolean, clicked?: CardModel): CapturedRow[] {
	const result: CapturedRow[] = [];
	for (const side of sides) {
		if (overlay[side].pane.classList.contains('is-rail')) continue;
		const key = clicked?.side === side ? clicked.key : undefined;
		const viewport = overlay[side].scroller.getBoundingClientRect();
		for (const row of rows(side, summaries, key)) {
			const rect = row.el.getBoundingClientRect();
			const visible = overlaps(rect, viewport);
			if (visible || (key !== undefined && row.card?.key === key)) {
				result.push({
					...row, side, rect: relativeRect(rect, root), visible,
					clipTop: Math.max(0, viewport.top - rect.top),
					clipBottom: Math.max(0, rect.bottom - viewport.bottom),
				});
			}
		}
	}
	return result;
}

export function placedCards(rows: CapturedRow[]): CapturedCard[] {
	return rows.flatMap(({ card, side, visible, rect }) => card && visible
		? [{ key: card.key, matchKey: card.matchKey, targetPath: card.target.path, side, visible, rect }]
		: []);
}

export function ghostBody(row: TransitionRow, side: Side): string | undefined {
	const selector = side === 'right' ? '.lt-preview' : '.lt-snippets';
	return row.el.querySelector(selector)?.textContent?.slice(0, 300);
}

export function createGhost(layer: HTMLElement, rect: Rect, title: string, body?: string, clipPath?: string): HTMLElement {
	const ghost = layer.createDiv({ cls: 'lt-ghost' });
	ghost.setCssProps({
		left: `${rect.left}px`, top: `${rect.top}px`,
		width: `${rect.right - rect.left}px`, height: `${rect.bottom - rect.top}px`,
		...(clipPath ? { 'clip-path': clipPath } : {}),
	});
	ghost.createDiv({ cls: 'lt-card-title' }).setText(title);
	if (body) ghost.createDiv({ cls: 'lt-preview' }).setText(body);
	return ghost;
}

interface ArrivalOptions {
	offset: number;
	matchedOpacity: number;
	onMatch?: (previousKey: string) => void;
	specialRow?: (row: CapturedRow) => Promise<unknown> | undefined;
}

export function arriveCards(
	rows: CapturedRow[], previous: CapturedCard[], sides: readonly Side[],
	effects: MotionEffects, duration: number, options: ArrivalOptions,
): Promise<unknown>[] {
	const next = placedCards(rows);
	const matched = new Map<string, CapturedCard>();
	for (const side of sides) {
		const old = previous.filter(card => card.side === side);
		const byKey = new Map(old.map(card => [card.key, card]));
		for (const { nextKey, previousKey } of matchCards(old, next.filter(card => card.side === side))) {
			matched.set(nextKey, byKey.get(previousKey)!);
		}
	}
	return rows.map(row => {
		const special = options.specialRow?.(row);
		if (special) return special;
		const from = row.card ? matched.get(row.card.key) : undefined;
		if (from) options.onMatch?.(from.key);
		const offset = row.side === 'left' ? -options.offset : options.offset;
		return effects.animate(row.el, [
			{
				opacity: from ? options.matchedOpacity : 0,
				transform: from ? transform(from.rect, row.rect, false) : offset ? `translateX(${offset}px)` : 'none',
			},
			{ opacity: 1, transform: 'none' },
		], duration);
	});
}
