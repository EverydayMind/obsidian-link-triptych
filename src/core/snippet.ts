import { lineBounds } from './excludedRanges';
import { scanLinkSyntax, visibleLinkText } from './linkScanner';

export interface SnippetInput {
	text: string;
	blockFrom: number;
	blockTo: number;
	linkFrom: number;
	linkTo: number;
	maxChars: number;
}

interface Span {
	from: number;
	to: number;
}

export interface Snippet {
	text: string;
	highlight: Span | null;
	truncatedStart: boolean;
	truncatedEnd: boolean;
}

export interface VisibleEdit extends Span {
	text: string;
	literal?: boolean;
}

interface VisiblePoint extends Span {
	value: string;
}

const linePrefix = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?)?(?:#{1,6}[ \t]+)?/;
const blockIdSuffix = /(?:^|[ \t]+)\^[A-Za-z0-9-]+[ \t]*$/;
const formatMarker = /\*\*|__|==/g;

function addPoint(points: VisiblePoint[], value: string, from: number, to: number): void {
	if (/\s/.test(value)) {
		if (points.length && points[points.length - 1]!.value !== ' ') {
			points.push({ value: ' ', from, to });
		}
	} else {
		points.push({ value, from, to });
	}
}

function visiblePoints(source: string, edits: VisibleEdit[], stripPrefix = true): VisiblePoint[] {
	const points: VisiblePoint[] = [];
	let editIndex = 0;
	for (let lineFrom = 0; lineFrom < source.length;) {
		const { end, next } = lineBounds(source, lineFrom);
		const line = source.slice(lineFrom, end);
		const prefix = stripPrefix ? linePrefix.exec(line)![0].length : 0;
		const suffix = blockIdSuffix.exec(line)?.index;
		const protectedSuffix = suffix !== undefined && edits.some(edit =>
			edit.literal && edit.from <= lineFrom + suffix && edit.to > lineFrom + suffix,
		);
		const lineTo = lineFrom + (protectedSuffix ? line.length : suffix ?? line.length);
		let offset = lineFrom + prefix;
		while (offset < lineTo) {
			while (edits[editIndex] && edits[editIndex]!.to <= offset) {
				editIndex++;
			}
			const edit = edits[editIndex];
			if (edit && edit.from <= offset) {
				if (edit.from === offset) {
					for (const value of edit.literal ? edit.text : edit.text.replace(formatMarker, '')) {
						addPoint(points, value, edit.from, edit.to);
					}
				}
				offset = edit.to;
			} else if (source.startsWith('**', offset) || source.startsWith('__', offset) || source.startsWith('==', offset)) {
				offset += 2;
			} else {
				const value = String.fromCodePoint(source.codePointAt(offset)!);
				addPoint(points, value, offset, offset + value.length);
				offset += value.length;
			}
		}
		if (next > end) {
			addPoint(points, ' ', end, next);
		}
		lineFrom = next;
	}
	if (points[points.length - 1]?.value === ' ') {
		points.pop();
	}
	return points;
}

/** Converts a line to plain visible text using the supplied source edits. */
export function renderVisibleLine(source: string, edits: VisibleEdit[], stripPrefix = true): string {
	return pointsText(visiblePoints(source, edits, stripPrefix));
}

function pointsText(points: VisiblePoint[]): string {
	return points.map(point => point.value).join('');
}

function highlightedPoints(points: VisiblePoint[], link: Span, sourceLength: number): Span | null {
	if (link.from < 0 || link.to > sourceLength || link.from >= link.to) {
		return null;
	}
	const from = points.findIndex(point => point.from < link.to && point.to > link.from);
	if (from < 0) {
		return null;
	}
	let to = from + 1;
	while (to < points.length && points[to]!.from < link.to) {
		to++;
	}
	return { from, to };
}

function wordBoundary(points: VisiblePoint[], offset: number, start: boolean): boolean {
	return offset === (start ? 0 : points.length) || points[start ? offset - 1 : offset]?.value === ' ';
}

function nearbyCuts(points: VisiblePoint[], offset: number, bounds: Span, start: boolean): number[] {
	const cuts = [offset];
	if (offset === (start ? 0 : points.length)) {
		return cuts;
	}
	const from = Math.max(bounds.from, offset - 12);
	const to = Math.min(bounds.to, offset + 12);
	for (let candidate = from; candidate <= to; candidate++) {
		if (candidate !== offset && wordBoundary(points, candidate, start)) {
			cuts.push(candidate);
		}
	}
	return cuts;
}

function trimWindow(points: VisiblePoint[], limit: number, highlight: Span | null): Span {
	if (points.length <= limit || limit === 0) {
		return { from: 0, to: Math.min(points.length, limit) };
	}
	if (highlight && highlight.to - highlight.from >= limit) {
		return { from: highlight.from, to: highlight.from + limit };
	}
	const center = highlight ? Math.floor((limit - (highlight.to - highlight.from)) / 2) : 0;
	const start = Math.min(points.length - limit, Math.max(0, (highlight?.from ?? 0) - center));
	const end = start + limit;
	const starts = nearbyCuts(points, start, { from: 0, to: highlight?.from ?? points.length - 1 }, true);
	const ends = nearbyCuts(points, end, { from: highlight?.to ?? 1, to: points.length }, false);
	let best = { from: start, to: end };
	let bestBoundaries = -1;
	let bestDistance = Infinity;
	for (const from of starts) {
		for (const to of ends) {
			if (to <= from || to - from > limit) {
				continue;
			}
			const boundaries = Number(wordBoundary(points, from, true)) + Number(wordBoundary(points, to, false));
			const distance = Math.abs(start - from) + Math.abs(end - to);
			if (boundaries > bestBoundaries || (boundaries === bestBoundaries && distance < bestDistance)) {
				best = { from, to };
				bestBoundaries = boundaries;
				bestDistance = distance;
			}
		}
	}
	return best;
}

function visibleHighlight(points: VisiblePoint[], window: Span, highlight: Span | null): Span | null {
	if (!highlight || highlight.from >= window.to || highlight.to <= window.from) {
		return null;
	}
	const from = pointsText(points.slice(window.from, Math.max(window.from, highlight.from))).length;
	const length = pointsText(points.slice(Math.max(window.from, highlight.from), Math.min(window.to, highlight.to))).length;
	return { from, to: from + length };
}

/** Builds a plain-text snippet with a code-point budget and UTF-16 highlight. */
export function buildSnippet(input: SnippetInput): Snippet {
	const source = input.text.slice(input.blockFrom, input.blockTo);
	const edits = scanLinkSyntax(source).map(link => ({ from: link.from, to: link.to, text: visibleLinkText(link) }));
	const points = visiblePoints(source, edits);
	const link = { from: input.linkFrom - input.blockFrom, to: input.linkTo - input.blockFrom };
	const highlight = highlightedPoints(points, link, source.length);
	const window = trimWindow(points, Math.max(0, Math.floor(input.maxChars)), highlight);
	return {
		text: pointsText(points.slice(window.from, window.to)),
		highlight: visibleHighlight(points, window, highlight),
		truncatedStart: window.from > 0,
		truncatedEnd: window.to < points.length,
	};
}
