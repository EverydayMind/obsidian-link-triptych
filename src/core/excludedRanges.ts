export type ExcludedKind = 'frontmatter' | 'fence' | 'indented-code' | 'inline-code' | 'comment' | 'html-comment' | 'math-block' | 'inline-math';

export interface ExcludedRange {
	from: number;
	to: number;
	kind: ExcludedKind;
}

export interface FrontmatterRange {
	from: number;
	to: number;
	bodyFrom: number;
	bodyTo: number;
}

interface SourceLine {
	end: number;
	next: number;
}

/** Gets the content end and the next line start in UTF-16 offsets. */
export function lineBounds(text: string, start: number): SourceLine {
	const newline = text.indexOf('\n', start);
	if (newline < 0) {
		return { end: text.length, next: text.length };
	}
	return { end: text[newline - 1] === '\r' ? newline - 1 : newline, next: newline + 1 };
}

/** Checks whether an odd number of backslashes precedes an offset. */
export function isEscaped(text: string, offset: number): boolean {
	let start = offset;
	while (start > 0 && text[start - 1] === '\\') {
		start--;
	}
	return (offset - start) % 2 === 1;
}

/** Finds the leading frontmatter and the source bounds of its contents. */
export function frontmatterRange(text: string): FrontmatterRange | null {
	if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) {
		return null;
	}
	const bodyFrom = text.indexOf('\n') + 1;
	for (let start = bodyFrom; start < text.length;) {
		const { end, next } = lineBounds(text, start);
		const line = text.slice(start, end);
		if (line === '---' || line === '...') {
			return { from: 0, to: next, bodyFrom, bodyTo: start };
		}
		start = next;
	}
	return null;
}

const fencePattern = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})/;
const quotePrefixPattern = /^[ \t]*(?:>[ \t]*)*/;
const listItemPattern = /^\s*(?:[-*+]|\d+[.)])\s/;
const atxHeadingPattern = /^ {0,3}#{1,6}(?:[ \t]|$)/;

function quoteDepth(line: string): number {
	const prefix = quotePrefixPattern.exec(line)![0];
	let depth = 0;
	for (let offset = 0; offset < prefix.length; offset++) {
		if (prefix[offset] === '>') {
			depth++;
		}
	}
	return depth;
}

function indentWidth(line: string): number {
	let width = 0;
	for (let offset = 0; offset < line.length; offset++) {
		const char = line[offset];
		if (char === ' ') {
			width++;
		} else if (char === '\t') {
			width += 4 - (width % 4);
		} else {
			break;
		}
	}
	return width;
}

function indentedCodeEnd(text: string, start: number): number {
	let lineStart = start;
	let codeEnd = start;
	while (lineStart < text.length) {
		const { end, next } = lineBounds(text, lineStart);
		const line = text.slice(lineStart, end);
		if (!line.trim()) {
			lineStart = next;
			continue;
		}
		if (indentWidth(line) < 4) {
			break;
		}
		codeEnd = next;
		lineStart = next;
	}
	return codeEnd;
}

function fenceEnd(text: string, next: number, marker: string, depth: number): number {
	while (next < text.length) {
		const bounds = lineBounds(text, next);
		const line = text.slice(next, bounds.end);
		const lineDepth = quoteDepth(line);
		if (depth > 0 && lineDepth < depth) {
			return next;
		}
		if (lineDepth === depth) {
			const close = fencePattern.exec(line);
			if (close && close[1]!.startsWith(marker) && !line.slice(close[0].length).trim()) {
				return bounds.next;
			}
		}
		next = bounds.next;
	}
	return text.length;
}

interface CodeRuns {
	until: number;
	closingEnds: Map<number, number>;
}

function indexCodeRuns(text: string, start: number): CodeRuns {
	const closingEnds = new Map<number, number>();
	const previousByLength = new Map<number, number>();
	const backticks = /`+/g;
	let lineStart = start;
	do {
		const { end, next } = lineBounds(text, lineStart);
		const line = text.slice(lineStart, end);
		if (lineStart !== start && (!line.trim() || fencePattern.test(line))) {
			break;
		}
		backticks.lastIndex = 0;
		for (const run of line.matchAll(backticks)) {
			const offset = lineStart + run.index;
			const length = run[0].length;
			const previous = previousByLength.get(length);
			if (previous !== undefined) {
				closingEnds.set(previous, offset + length);
			}
			previousByLength.set(length, offset);
		}
		lineStart = next;
	} while (lineStart < text.length);
	return { until: lineStart, closingEnds };
}

function delimitedRange(text: string, from: number): ExcludedRange | undefined {
	if (text.startsWith('%%', from)) {
		const close = text.indexOf('%%', from + 2);
		return { from, to: close < 0 ? text.length : close + 2, kind: 'comment' };
	}
	if (text.startsWith('<!--', from)) {
		const close = text.indexOf('-->', from + 4);
		return { from, to: close < 0 ? text.length : close + 3, kind: 'html-comment' };
	}
	if (text.startsWith('$$', from) && !isEscaped(text, from)) {
		let close = text.indexOf('$$', from + 2);
		while (close >= 0 && isEscaped(text, close)) {
			close = text.indexOf('$$', close + 2);
		}
		if (close >= 0) {
			return { from, to: close + 2, kind: 'math-block' };
		}
	}
	return undefined;
}

function inlineMathEnd(text: string, from: number): number {
	const first = text[from + 1];
	if (!first || /[\s$]/.test(first) || isEscaped(text, from)) {
		return -1;
	}
	for (let offset = from + 1; offset < text.length && text[offset] !== '\n'; offset++) {
		if (text[offset] !== '$' || isEscaped(text, offset)) {
			continue;
		}
		return /\s/.test(text[offset - 1]!) || /[0-9]/.test(text[offset + 1] ?? '')
			? -1
			: offset + 1;
	}
	return -1;
}

/** Returns sorted, disjoint source ranges that suppress nested syntax. */
export function findExcludedRanges(text: string, front = frontmatterRange(text)): ExcludedRange[] {
	const ranges: ExcludedRange[] = [];
	let offset = front?.to ?? 0;
	let codeRuns: CodeRuns | undefined;
	let canStartIndentedCode = true;
	let inListContext = false;
	if (front) {
		ranges.push({ from: front.from, to: front.to, kind: 'frontmatter' });
	}
	while (offset < text.length) {
		const from = offset;
		if (from === 0 || text[from - 1] === '\n') {
			const { end, next } = lineBounds(text, from);
			const line = text.slice(from, end);
			if (!line.trim()) {
				canStartIndentedCode = true;
				offset = next;
				continue;
			}
			const indent = indentWidth(line);
			if (indent >= 4 && canStartIndentedCode && !inListContext) {
				offset = indentedCodeEnd(text, from);
				ranges.push({ from, to: offset, kind: 'indented-code' });
				canStartIndentedCode = true;
				continue;
			}
			if (listItemPattern.test(line)) {
				inListContext = true;
			} else if (indent === 0) {
				inListContext = false;
			}
			canStartIndentedCode = atxHeadingPattern.test(line);
			const fence = fencePattern.exec(line);
			if (fence) {
				offset = fenceEnd(text, next, fence[1]!, quoteDepth(line));
				ranges.push({ from, to: offset, kind: 'fence' });
				canStartIndentedCode = true;
				continue;
			}
		}
		const char = text[from];
		const block = char === '%' || char === '<' || char === '$' ? delimitedRange(text, from) : undefined;
		if (block) {
			ranges.push(block);
			offset = block.to;
		} else if (char === '`') {
			if (!codeRuns || from >= codeRuns.until) {
				codeRuns = indexCodeRuns(text, from);
			}
			const end = codeRuns.closingEnds.get(from);
			if (end !== undefined && !isEscaped(text, from)) {
				ranges.push({ from, to: end, kind: 'inline-code' });
				offset = end;
			} else {
				do {
					offset++;
				} while (text[offset] === '`');
			}
		} else if (char === '$' && text[from + 1] !== '$') {
			const end = inlineMathEnd(text, from);
			if (end > from) {
				ranges.push({ from, to: end, kind: 'inline-math' });
			}
			offset = end > from ? end : from + 1;
		} else {
			offset += char === '$' && !isEscaped(text, from) ? 2 : 1;
		}
	}
	return ranges;
}

/** Tests membership in sorted half-open exclusion ranges by binary search. */
export function isExcluded(ranges: ExcludedRange[], pos: number): boolean {
	let low = 0;
	let high = ranges.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (ranges[mid]!.from <= pos) {
			low = mid + 1;
		} else {
			high = mid;
		}
	}
	return low > 0 && pos < ranges[low - 1]!.to;
}
