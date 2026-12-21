export interface ScrollControl {
	anchorY: number; // Center content coordinate.
	cardTop: number; // Side content coordinate.
}

export interface ScrollMapInput {
	controls: readonly ScrollControl[];
	centerRange: number;
	centerViewport: number;
	sideRange: number;
	sideViewport: number;
	focusRatio: number;
}

interface ControlPoint {
	v: number;
	s: number;
}

export interface ScrollMap {
	enabled: boolean;
	points: ReadonlyArray<{ v: number; s: number }>;
	map(v: number): number;
}

const mergeDistance = 0.5;

function clamp(value: number, range: number): number {
	return Math.min(range, Math.max(0, value));
}

export function buildScrollMap(input: ScrollMapInput): ScrollMap {
	const { controls, centerRange, centerViewport, sideViewport, focusRatio } = input;
	if (!Number.isFinite(centerRange) || centerRange <= 1) return { enabled: false, points: [], map: () => 0 };

	// A non-finite side range would poison both endpoints, so fall back to a flat map.
	const sideRange = Number.isFinite(input.sideRange) ? Math.max(0, input.sideRange) : 0;
	const centerFocus = focusRatio * centerViewport;
	const sideFocus = focusRatio * sideViewport;
	const candidates = controls
		.map(({ anchorY, cardTop }) => ({
			v: clamp(anchorY - centerFocus, centerRange),
			s: clamp(cardTop - sideFocus, sideRange),
		}))
		// Drop controls built from non-finite measurements before they reach the monotone pass.
		.filter(({ v, s }) => Number.isFinite(v) && Number.isFinite(s) && v > mergeDistance && centerRange - v > mergeDistance)
		.sort((a, b) => a.v - b.v || a.s - b.s);

	const points: ControlPoint[] = [{ v: 0, s: 0 }];
	for (const candidate of candidates) {
		const previous = points[points.length - 1]!;
		// Compare with the first coordinate in the group to avoid chaining nearby points.
		if (candidate.v - previous.v <= mergeDistance) {
			previous.s = Math.min(previous.s, candidate.s);
		} else {
			points.push(candidate);
		}
	}
	points.push({ v: centerRange, s: sideRange });

	let maxSideTop = 0;
	for (const point of points) {
		maxSideTop = Math.max(maxSideTop, point.s);
		point.s = maxSideTop;
	}

	return {
		enabled: true,
		points,
		map(v) {
			if (Number.isNaN(v)) return 0;
			const position = clamp(v, centerRange);
			let low = 0;
			let high = points.length - 1;
			while (high - low > 1) {
				const middle = Math.floor((low + high) / 2);
				if (points[middle]!.v <= position) low = middle;
				else high = middle;
			}
			const a = points[low]!;
			const b = points[high]!;
			if (position === b.v) return b.s;
			const progress = (position - a.v) / (b.v - a.v);
			return a.s + (b.s - a.s) * progress;
		},
	};
}
