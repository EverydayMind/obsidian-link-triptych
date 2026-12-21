import { findExcludedRanges, isExcluded, lineBounds } from './excludedRanges';

export interface HeadingInfo {
	level: number;
	text: string;
	line: number;
	from: number;
	to: number;
}

export interface BlockIdInfo {
	id: string;
	line: number;
	blockStartLine: number;
	from: number;
}

export type SubpathTarget =
	| { kind: 'heading'; heading: HeadingInfo }
	| { kind: 'block'; block: BlockIdInfo }
	| null;

interface Line {
	text: string;
	from: number;
	to: number;
}

const listItem = /^\s*(?:[-*+]|\d+[.)])\s/;

/** Parses an ATX heading and removes optional closing hashes. */
export function atxHeading(text: string): Pick<HeadingInfo, 'level' | 'text'> | undefined {
	const match = /^ {0,3}(#{1,6})([ \t]+.*)$/.exec(text);
	if (!match || !match[2]!.trim()) {
		return undefined;
	}
	return { level: match[1]!.length, text: match[2]!.replace(/[ \t]+#+[ \t]*$/, '').trim() };
}

function linesOf(text: string): Line[] {
	const lines: Line[] = [];
	for (let from = 0; from < text.length;) {
		const { end, next } = lineBounds(text, from);
		lines.push({ text: text.slice(from, end), from, to: end });
		from = next;
	}
	return lines;
}

/** Scans ATX headings outside excluded syntax, with source line bounds. */
export function scanHeadings(text: string): HeadingInfo[] {
	const ranges = findExcludedRanges(text);
	const headings: HeadingInfo[] = [];
	for (const [line, source] of linesOf(text).entries()) {
		const heading = atxHeading(source.text);
		if (heading && !isExcluded(ranges, source.from)) {
			headings.push({ ...heading, line, from: source.from, to: source.to });
		}
	}
	return headings;
}

function standaloneBlockStart(lines: Line[], index: number): number {
	let start = index - 1;
	while (start >= 0 && !lines[start]!.text.trim()) {
		start--;
	}
	if (start < 0) {
		return index;
	}
	while (start > 0 && lines[start - 1]!.text.trim()) {
		start--;
	}
	return start;
}

/** Scans block IDs outside excluded syntax and locates their block starts. */
export function scanBlockIds(text: string): BlockIdInfo[] {
	const ranges = findExcludedRanges(text);
	const lines = linesOf(text);
	const blocks: BlockIdInfo[] = [];
	let paragraphStart = 0;
	for (const [index, line] of lines.entries()) {
		const isList = listItem.test(line.text);
		const startsAfterBoundary = !line.text.trim() || isList || atxHeading(line.text);
		if (startsAfterBoundary) {
			paragraphStart = index;
		}
		const match = /(?:^|[ \t]+)\^([A-Za-z0-9-]+)[ \t]*$/.exec(line.text);
		if (match && !isExcluded(ranges, line.from + match.index + match[0].indexOf('^'))) {
			const blockStartLine = line.text.startsWith('^') ? standaloneBlockStart(lines, index) : paragraphStart;
			blocks.push({ id: match[1]!, line: index, blockStartLine, from: lines[blockStartLine]!.from });
		}
		if (startsAfterBoundary) {
			paragraphStart = index + 1;
		}
	}
	return blocks;
}

/** Resolves the first matching block or a chain of headings in document order. */
export function resolveSubpathInText(
	subpath: string,
	headings: HeadingInfo[],
	blocks: BlockIdInfo[],
	normalize: (heading: string) => string,
): SubpathTarget {
	if (!subpath.startsWith('#')) {
		return null;
	}
	const path = subpath.slice(1).trim();
	if (path.startsWith('^')) {
		const block = blocks.find(item => item.id === path.slice(1).trim());
		return block ? { kind: 'block', block } : null;
	}
	const parts = path.split('#').map(part => part.trim());
	if (parts.some(part => !part)) {
		return null;
	}
	let current: HeadingInfo | undefined;
	let index = 0;
	for (const part of parts) {
		const expected = normalize(part);
		let match: HeadingInfo | undefined;
		for (; index < headings.length; index++) {
			const heading = headings[index]!;
			if (current && heading.level <= current.level) {
				break;
			}
			if (normalize(heading.text.trim()) === expected) {
				match = heading;
				index++;
				break;
			}
		}
		if (!match) {
			return null;
		}
		current = match;
	}
	return current ? { kind: 'heading', heading: current } : null;
}

/** Finds the source span of the resolved heading section or identified block. */
export function sectionRange(text: string, target: Exclude<SubpathTarget, null>, headings: HeadingInfo[]): { from: number; to: number } {
	if (target.kind === 'heading') {
		const heading = target.heading;
		const next = headings.find(item => item.from > heading.from && item.level <= heading.level);
		return { from: heading.from, to: next?.from ?? text.length };
	}
	const lines = linesOf(text);
	let end = target.block.blockStartLine + 1;
	while (end < lines.length && lines[end]!.text.trim()) {
		end++;
	}
	return { from: target.block.from, to: lines[end]?.from ?? text.length };
}
