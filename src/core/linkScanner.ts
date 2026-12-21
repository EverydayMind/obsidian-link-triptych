import { findExcludedRanges, frontmatterRange, isEscaped, lineBounds, type ExcludedRange, type FrontmatterRange } from './excludedRanges';

export type ScannedLinkKind = 'wikilink' | 'embed-wikilink' | 'markdown' | 'embed-markdown' | 'frontmatter';

export interface ScannedLink {
	kind: ScannedLinkKind;
	from: number;
	to: number;
	line: number;
	linkpath: string;
	subpath: string;
	display: string;
	frontmatterKey?: string;
}

type LinkKind = Exclude<ScannedLinkKind, 'frontmatter'>;

interface LinkSyntax {
	kind: LinkKind;
	from: number;
	to: number;
	line: number;
	destination: string;
	label: string | null;
	frontmatterKey?: string | null;
}

interface LineSyntax {
	text: string;
	lastWikiClose: number;
	markdown?: MarkdownDelimiters;
}

interface MarkdownDelimiters {
	brackets: Map<number, number>;
	parentheses: Map<number, number>;
	tightParentheses: Map<number, number>;
	angles: Map<number, number>;
}

interface Destination {
	value: string;
	next: number;
}

/** Splits a link target at its first literal hash. */
export function splitLinktext(linktext: string): { linkpath: string; subpath: string } {
	const hash = linktext.indexOf('#');
	return hash < 0
		? { linkpath: linktext, subpath: '' }
		: { linkpath: linktext.slice(0, hash), subpath: linktext.slice(hash) };
}

/** Checks a raw Markdown destination for a URI scheme. */
export function hasUriScheme(destination: string): boolean {
	return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(destination);
}

function decoded(value: string): string | null {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
}

function indexMarkdownDelimiters(text: string): MarkdownDelimiters {
	const brackets = new Map<number, number>();
	const parentheses = new Map<number, number>();
	const tightParentheses = new Map<number, number>();
	const angles = new Map<number, number>();
	const bracketOpens: number[] = [];
	const parenOpens: number[] = [];
	let angleOpens: number[] = [];
	let lastWhitespace = -1;
	let escaped = false;
	for (let offset = 0; offset < text.length; offset++) {
		const char = text[offset]!;
		if (char === '<') {
			angleOpens.push(offset);
		} else if (char === '>' && angleOpens.length) {
			for (const open of angleOpens) {
				angles.set(open, offset);
			}
			angleOpens = [];
		}
		if (/\s/.test(char)) {
			lastWhitespace = offset;
		}
		if (escaped || char === '\\') {
			escaped = !escaped;
		} else if (char === '[') {
			bracketOpens.push(offset);
		} else if (char === ']') {
			const open = bracketOpens.pop();
			if (open !== undefined) {
				brackets.set(open, offset);
			}
		} else if (char === '(') {
			parenOpens.push(offset);
		} else if (char === ')') {
			const open = parenOpens.pop();
			if (open !== undefined) {
				parentheses.set(open, offset);
				if (lastWhitespace < open) {
					tightParentheses.set(open, offset);
				}
			}
		}
	}
	return { brackets, parentheses, tightParentheses, angles };
}

function wikiSyntax(line: LineSyntax, open: number, embed: boolean): Omit<LinkSyntax, 'from' | 'line'> | undefined {
	if (line.lastWikiClose < open + 2) {
		return undefined;
	}
	const close = line.text.indexOf(']]', open + 2);
	const contents = line.text.slice(open + 2, close);
	const bar = contents.indexOf('|');
	const targetEnd = bar >= 0 && contents[bar - 1] === '\\' ? bar - 1 : bar;
	return {
		kind: embed ? 'embed-wikilink' : 'wikilink',
		destination: (bar < 0 ? contents : contents.slice(0, targetEnd)).trim(),
		label: bar < 0 ? null : contents.slice(bar + 1),
		to: close + 2,
	};
}

function markdownDestination(text: string, start: number, delimiters: MarkdownDelimiters): Destination | undefined {
	if (text[start] === '<') {
		const close = delimiters.angles.get(start);
		return close === undefined ? undefined : { value: text.slice(start + 1, close), next: close + 1 };
	}
	let offset = start;
	for (; offset < text.length; offset++) {
		const char = text[offset]!;
		if (char === ')' || /\s/.test(char)) {
			break;
		}
		if (char === '\\' && /[()\\]/.test(text[offset + 1] ?? '')) {
			offset++;
		} else if (char === '(') {
			const close = delimiters.tightParentheses.get(offset);
			if (close === undefined) {
				return undefined;
			}
			offset = close;
		}
	}
	return { value: text.slice(start, offset), next: offset };
}

function skipWhitespace(text: string, offset: number): number {
	while (offset < text.length && /\s/.test(text[offset]!)) {
		offset++;
	}
	return offset;
}

function titleEnd(text: string, start: number, delimiters: MarkdownDelimiters): number {
	const open = text[start];
	if (open === '(') {
		const close = delimiters.parentheses.get(start);
		return close === undefined ? -1 : close + 1;
	}
	if (open !== '"' && open !== "'") {
		return start;
	}
	for (let offset = start + 1; offset < text.length; offset++) {
		if (text[offset] === '\\') {
			offset++;
		} else if (text[offset] === open) {
			return offset + 1;
		}
	}
	return -1;
}

function markdownSyntax(line: LineSyntax, open: number, embed: boolean): Omit<LinkSyntax, 'from' | 'line'> | undefined {
	const text = line.text;
	const delimiters = line.markdown ??= indexMarkdownDelimiters(text);
	const close = delimiters.brackets.get(open);
	if (close === undefined || text[close + 1] !== '(') {
		return undefined;
	}
	const destination = markdownDestination(text, close + 2, delimiters);
	if (!destination) {
		return undefined;
	}
	let offset = skipWhitespace(text, destination.next);
	if (offset !== destination.next && text[offset] !== ')') {
		const afterTitle = titleEnd(text, offset, delimiters);
		if (afterTitle < 0 || afterTitle === offset) {
			return undefined;
		}
		offset = skipWhitespace(text, afterTitle);
	}
	if (text[offset] !== ')') {
		return undefined;
	}
	return {
		kind: embed ? 'embed-markdown' : 'markdown',
		destination: destination.value,
		label: text.slice(open + 1, close),
		to: offset + 1,
	};
}

interface ScanState {
	ranges: ExcludedRange[];
	rangeIndex: number;
	result: LinkSyntax[];
	key: string | null;
}

function scanLine(state: ScanState, text: string, start: number, number: number, inFrontmatter: boolean): void {
	if (inFrontmatter) {
		if (/^\s*#/.test(text)) {
			return;
		}
		const match = /^([^\s#:'"-][^:]*):/.exec(text);
		if (match) {
			state.key = match[1]!.trim();
		}
	}
	const line: LineSyntax = { text, lastWikiClose: text.lastIndexOf(']]') };
	for (let offset = 0; offset < text.length;) {
		const from = start + offset;
		while (state.ranges[state.rangeIndex] && state.ranges[state.rangeIndex]!.to <= from) {
			state.rangeIndex++;
		}
		const range = state.ranges[state.rangeIndex];
		if (!inFrontmatter && range && range.from <= from) {
			offset = range.to - start;
			continue;
		}
		const embed = text[offset] === '!' && !isEscaped(text, offset);
		const open = embed ? offset + 1 : offset;
		if (text[open] !== '[' || isEscaped(text, open)) {
			offset++;
			continue;
		}
		const wiki = text[open + 1] === '[';
		const syntax = wiki ? wikiSyntax(line, open, embed) : inFrontmatter ? undefined : markdownSyntax(line, open, embed);
		if (!syntax) {
			offset = open + (wiki ? 2 : 1);
			continue;
		}
		offset = syntax.to;
		if (!wiki || syntax.destination) {
			const link: LinkSyntax = { ...syntax, from, to: start + offset, line: number };
			if (inFrontmatter) {
				link.frontmatterKey = state.key;
			}
			state.result.push(link);
		}
	}
}

function scanSyntax(text: string, ranges: ExcludedRange[], front: FrontmatterRange | null): LinkSyntax[] {
	const state: ScanState = { ranges, rangeIndex: 0, result: [], key: null };
	let number = 0;
	for (let start = 0; start < text.length;) {
		const { end, next } = lineBounds(text, start);
		const inFrontmatter = front !== null && start >= front.bodyFrom && start < front.bodyTo;
		scanLine(state, text.slice(start, end), start, number, inFrontmatter);
		start = next;
		number++;
	}
	return state.result;
}

/** Scans displayable body links, including external and fragment-only Markdown links. */
export function scanLinkSyntax(text: string, ranges = findExcludedRanges(text, null)): LinkSyntax[] {
	return scanSyntax(text, ranges, null);
}

/** Returns the visible label of a link, expanding unaliased wiki subpaths. */
export function visibleLinkText(link: LinkSyntax): string {
	return link.label ?? link.destination.split('#').filter(Boolean).join(' > ');
}

/** Scans vault link candidates with original UTF-16 offsets and zero-based line numbers. */
export function scanLinks(text: string): ScannedLink[] {
	const front = frontmatterRange(text);
	const ranges = findExcludedRanges(text, front).filter(range => range.kind !== 'comment');
	const syntax = scanSyntax(text, ranges, front);
	const result: ScannedLink[] = [];
	for (const link of syntax) {
		const markdown = link.kind === 'markdown' || link.kind === 'embed-markdown';
		if (markdown && (!link.destination || hasUriScheme(link.destination) || link.destination.startsWith('#'))) {
			continue;
		}
		const parts = splitLinktext(link.destination);
		const linkpath = markdown ? decoded(parts.linkpath) : parts.linkpath;
		const subpath = markdown ? decoded(parts.subpath) : parts.subpath;
		if (linkpath === null || subpath === null) {
			continue;
		}
		const scanned: ScannedLink = {
			kind: link.frontmatterKey === undefined ? link.kind : 'frontmatter',
			from: link.from,
			to: link.to,
			line: link.line,
			linkpath,
			subpath,
			display: link.label ?? link.destination,
		};
		if (typeof link.frontmatterKey === 'string') {
			scanned.frontmatterKey = link.frontmatterKey;
		}
		result.push(scanned);
	}
	return result;
}
