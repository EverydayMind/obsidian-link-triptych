import type { Point, Span } from './types';

export type EdgeClass = 'full' | 'clipped-center' | 'clipped-side' | 'approx';

export interface EdgeInput {
	cardPoint: Point;
	anchorPoint: Point;
	anchorApprox: boolean;
	centerVisible: Span;
	sideVisible: Span;
	emphasized: boolean;
}

function formatPoint(x: number, y: number): string {
	return [x, y].map((value) => String(Math.round(value * 10) / 10)).join(' ');
}

export function edgePath(a: Point, b: Point): string {
	const [start, end] = a.x <= b.x ? [a, b] : [b, a];
	const distance = Math.max(40, (end.x - start.x) * 0.5);
	return 'M ' + formatPoint(start.x, start.y) + ' C ' +
		formatPoint(start.x + distance, start.y) + ' ' +
		formatPoint(end.x - distance, end.y) + ' ' + formatPoint(end.x, end.y);
}

export function shouldDrawEdge(card: Span, sideVisible: Span, emphasized: boolean, overscan = 48): boolean {
	return emphasized || (card.bottom >= sideVisible.top - overscan && card.top <= sideVisible.bottom + overscan);
}

export function edgeFor(input: EdgeInput): { d: string; cls: EdgeClass } | null {
	const { cardPoint, anchorPoint, sideVisible, centerVisible, emphasized, anchorApprox } = input;
	if (!shouldDrawEdge({ top: cardPoint.y, bottom: cardPoint.y }, sideVisible, emphasized)) return null;

	const anchorY = Math.min(centerVisible.bottom, Math.max(centerVisible.top, anchorPoint.y));
	const cardY = Math.min(sideVisible.bottom, Math.max(sideVisible.top, cardPoint.y));
	let cls: EdgeClass = anchorApprox ? 'approx' : 'full';
	if (anchorY !== anchorPoint.y) cls = 'clipped-center';
	else if (cardY !== cardPoint.y) cls = 'clipped-side';

	return { d: edgePath({ x: cardPoint.x, y: cardY }, { x: anchorPoint.x, y: anchorY }), cls };
}

export function spreadOffsets(count: number, spacing = 4): number[] {
	return Array.from({ length: count }, (_, index) => (index - (count - 1) / 2) * spacing);
}
