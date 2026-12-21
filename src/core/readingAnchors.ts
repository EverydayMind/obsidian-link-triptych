import type { SourceCache } from '../model/graphSource';
import { findExcludedRanges, lineBounds } from './excludedRanges';

interface SectionLines {
	lineStart: number;
	lineEnd: number;
}

interface OffsetRange {
	from: number;
	to: number;
}

/** Finds the sole section that contains a source line. */
export function sectionAt(sections: readonly SectionLines[], line: number): number {
	let found = -1;
	for (const [index, { lineStart, lineEnd }] of sections.entries()) {
		if (line < lineStart || line > lineEnd) continue;
		if (found !== -1) return -1;
		found = index;
	}
	return found;
}

/** Checks that both link sequences can be paired by occurrence order. */
export function sameLinks(
	model: ReadonlyArray<{ link: string; display: string | null }>,
	rendered: ReadonlyArray<{ href: string; text: string }>,
): boolean {
	return model.length === rendered.length && model.every(({ link, display }, index) =>
		display !== null && link === rendered[index]?.href && display === rendered[index]?.text);
}

/** Returns UTF-16 line starts, including the empty line after a final newline. */
export function lineStarts(text: string): number[] {
	const starts = [0];
	for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', newline + 1)) {
		starts.push(newline + 1);
	}
	return starts;
}

/** Rejects known inconsistencies between an opening read and the normalized cache. */
export function cacheConsistent(text: string, cache: SourceCache): boolean {
	const starts = lineStarts(text);
	const onLine = (offset: number, line: number) => {
		const start = starts[line];
		return start !== undefined && offset >= start && offset < (starts[line + 1] ?? text.length + 1);
	};
	const spansLines = ({ from, to, line, endLine }: OffsetRange & { line: number; endLine: number }) =>
		to >= from && onLine(from, line) && onLine(to, endLine);
	for (const ref of cache.references) {
		if (!onLine(ref.from, ref.line) || ref.to < ref.from || ref.to > text.length
			|| text.slice(ref.from, ref.to) !== ref.original) return false;
	}
	for (const heading of cache.headings) {
		if (!spansLines(heading) || !text.slice(heading.from, heading.to).includes(heading.heading)) return false;
	}
	for (const block of cache.blocks) {
		if (!spansLines(block)) return false;
		let found = false;
		for (let line = block.line; line <= block.endLine + 2 && line < starts.length; line++) {
			const start = starts[line]!;
			if (text.slice(start, starts[line + 1]).trimEnd().endsWith('^' + block.id)) {
				found = true;
				break;
			}
		}
		if (!found) return false;
	}
	let lastEnd = 0;
	for (const section of cache.sections) {
		const { from, to } = section;
		// Synthetic sections for rendered footnotes: empty, after the last content. With a final newline,
		// Obsidian 1.14.4 puts them at that newline's offset but on the next line.
		if ((section.type === 'text' || section.type === 'element') && from === to && from <= text.length
			&& !text.slice(from).trim()) continue;
		if (!spansLines(section) || (to !== text.length && text[to] !== '\n' && text[to] !== '\r')) return false;
		lastEnd = Math.max(lastEnd, to);
	}
	const blockIds = new Set(cache.blocks.map(({ id }) => id));
	return text.slice(lastEnd).split('\n').every(line => {
		if (!line.trim()) return true;
		const id = /^\s*\^([A-Za-z0-9-]+)\s*$/.exec(line)?.[1];
		return id !== undefined && blockIds.has(id);
	});
}

/** Finds closed Obsidian comments outside code and math. */
export function commentRanges(text: string): OffsetRange[] {
	return findExcludedRanges(text).filter(({ kind, from, to }) =>
		kind === 'comment' && to - from >= 4 && text.startsWith('%%', to - 2));
}

/** Returns the source span of a section, excluding the final line break. */
export function sectionRange(text: string, starts: readonly number[], lineStart: number, lineEnd: number): [number, number] {
	return [starts[lineStart]!, lineBounds(text, starts[lineEnd]!).end];
}

/** Checks whether a nonempty half-open interval intersects any range. */
export function rangeOverlaps(ranges: readonly OffsetRange[], from: number, to: number): boolean {
	return from < to && ranges.some(range => range.from < to && range.to > from);
}
