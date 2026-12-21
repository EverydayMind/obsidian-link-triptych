import { findExcludedRanges, frontmatterRange, lineBounds, type ExcludedRange } from './excludedRanges';
import { hasUriScheme, scanLinkSyntax, splitLinktext, visibleLinkText } from './linkScanner';
import { renderVisibleLine, type VisibleEdit } from './snippet';
import { atxHeading } from './subpath';

export type PreviewPlaceholder = 'code' | 'embed' | 'image' | 'math' | 'table';

export interface PreviewLine {
	kind: 'heading' | 'list' | 'quote' | 'text' | 'placeholder';
	text: string;
	level?: number;
	placeholder?: PreviewPlaceholder;
}

export interface PreviewText {
	lines: PreviewLine[];
	truncated: boolean;
}

interface PreviewOptions {
	range?: { from: number; to: number } | null;
	maxChars: number;
	/** Visible text for a fenced code block and a Dataview inline query in Markdown previews. */
	labels?: MarkdownLabels;
}

interface MarkdownLabels {
	codeBlock: string;
	query: string;
}

const defaultLabels: MarkdownLabels = { codeBlock: 'Code block', query: 'Query' };

type Links = ReturnType<typeof scanLinkSyntax>;

function selected(text: string, range: PreviewOptions['range']): string {
	const from = Math.max(frontmatterRange(text)?.to ?? 0, range?.from ?? 0);
	return text.slice(from, Math.max(from, range?.to ?? text.length));
}

function placeholder(kind: PreviewPlaceholder): PreviewLine {
	return { kind: 'placeholder', text: '', placeholder: kind };
}

function embedPlaceholder(link: Links[number]): PreviewLine {
	const destination = link.kind === 'embed-wikilink'
		? splitLinktext(link.destination).linkpath
		: link.destination.split(/[?#]/, 1)[0]!;
	return placeholder(/\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(destination) ? 'image' : 'embed');
}

function codeDelimiterLength(source: string, from: number): number {
	let end = from;
	while (source[end] === '`') {
		end++;
	}
	return end - from;
}

function plainEdits(source: string, links: Links, ranges: ExcludedRange[]): VisibleEdit[] {
	const edits: VisibleEdit[] = links.map(link => ({ from: link.from, to: link.to, text: visibleLinkText(link) }));
	for (const range of ranges) {
		if (range.kind === 'comment' || range.kind === 'html-comment') {
			edits.push({ from: range.from, to: range.to, text: '' });
		} else if (range.kind === 'inline-code') {
			const delimiter = codeDelimiterLength(source, range.from);
			const content = source.slice(range.from + delimiter, range.to - delimiter);
			edits.push({ from: range.from, to: range.to, text: content, literal: true });
		}
	}
	return edits.sort((left, right) => left.from - right.from);
}

function editsForLine(edits: VisibleEdit[], index: number, from: number, to: number): VisibleEdit[] {
	const result: VisibleEdit[] = [];
	for (; index < edits.length && edits[index]!.from < to; index++) {
		const edit = edits[index]!;
		if (!edit.literal) {
			result.push({ from: Math.max(0, edit.from - from), to: Math.min(to, edit.to) - from, text: edit.text });
			continue;
		}
		const delimiter = (edit.to - edit.from - edit.text.length) / 2;
		const contentFrom = edit.from + delimiter;
		const contentTo = edit.to - delimiter;
		result.push({
			from: Math.max(0, edit.from - from),
			to: Math.min(to, edit.to) - from,
			text: edit.text.slice(Math.max(0, from - contentFrom), Math.max(0, Math.min(to, contentTo) - contentFrom)),
			literal: true,
		});
	}
	return result;
}

function plainLine(line: string, edits: VisibleEdit[], table: boolean, continuedCode: boolean): PreviewLine | undefined {
	if (table) {
		return placeholder('table');
	}
	const heading = continuedCode ? undefined : atxHeading(line);
	if (heading?.text === '') {
		return undefined;
	}
	const content = heading ? line.replace(/[ \t]+#+[ \t]*$/, '') : line;
	const text = renderVisibleLine(content, edits, !continuedCode);
	if (!text) {
		return undefined;
	}
	if (heading) {
		return { kind: 'heading', text, level: heading.level };
	}
	if (!continuedCode && /^\s*(?:[-*+]|\d+[.)])\s/.test(line)) {
		return { kind: 'list', text };
	}
	if (!continuedCode && /^\s*>/.test(line)) {
		return { kind: 'quote', text };
	}
	return { kind: 'text', text };
}

function* previewEntries(source: string, links: Links, ranges: ExcludedRange[]): Generator<PreviewLine> {
	const blocks = ranges.filter(range => range.kind === 'fence' || range.kind === 'math-block');
	const edits = plainEdits(source, links, ranges);
	let blockIndex = 0;
	let editIndex = 0;
	let linkIndex = 0;
	let previousTable = false;
	for (let from = 0; from < source.length;) {
		const block = blocks[blockIndex];
		if (block?.from === from) {
			yield placeholder(block.kind === 'fence' ? 'code' : 'math');
			from = block.to;
			blockIndex++;
			previousTable = false;
			continue;
		}
		const { end, next } = lineBounds(source, from);
		const to = Math.min(end, block?.from ?? end);
		while (edits[editIndex] && edits[editIndex]!.to <= from) {
			editIndex++;
		}
		while (links[linkIndex] && links[linkIndex]!.to <= from) {
			linkIndex++;
		}
		const line = source.slice(from, to);
		const first = from + line.length - line.trimStart().length;
		const link = links[linkIndex];
		const edit = edits[editIndex];
		const continuedCode = edit?.literal === true && edit.from < from;
		const table = line.trimStart().startsWith('|') && !(edit && edit.from <= first);
		if (link?.kind.startsWith('embed-') && link.from === first && link.to === from + line.trimEnd().length) {
			yield embedPlaceholder(link);
		} else if (!table || !previousTable) {
			const entry = plainLine(line, editsForLine(edits, editIndex, from, to), table, continuedCode);
			if (entry) {
				yield entry;
			}
		}
		previousTable = table;
		from = block && block.from <= end ? block.from : next;
	}
}

/** Builds a structured plain-text preview within a shared code-point budget. */
export function buildPreviewText(text: string, options: PreviewOptions): PreviewText {
	const source = selected(text, options.range);
	const ranges = findExcludedRanges(source, null);
	const links = scanLinkSyntax(source, ranges);
	const lines: PreviewLine[] = [];
	let remaining = Math.max(0, Math.floor(options.maxChars));
	for (const entry of previewEntries(source, links, ranges)) {
		const points = Array.from(entry.text);
		if (points.length > remaining) {
			if (remaining > 0) {
				lines.push({ ...entry, text: points.slice(0, remaining).join('') });
			}
			return { lines, truncated: true };
		}
		lines.push(entry);
		remaining -= points.length;
	}
	return { lines, truncated: false };
}

function markdownPlainText(text: string): string {
	return text.replace(/\*\*|__|==/g, '')
		.replace(/[\\`*[\]~<]/g, '\\$&')
		.replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
		.replace(/^( {0,3})([#>+-])(?=\s)/, '$1\\$2');
}

/** Backslash-escapes every ASCII punctuation mark (CommonMark allows it for all of them), so a label stays literal. */
function literalMarkdown(text: string): string {
	return text.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, '\\$&');
}

function markdownEdits(source: string, links: Links, ranges: ExcludedRange[], labels: MarkdownLabels): VisibleEdit[] {
	const edits: VisibleEdit[] = [];
	for (const range of ranges) {
		if (range.kind === 'fence') {
			const newline = /\r?\n$/.exec(source.slice(range.from, range.to))?.[0] ?? '';
			edits.push({ from: range.from, to: range.to, text: '*' + literalMarkdown(labels.codeBlock) + '*' + newline });
		} else if (range.kind === 'inline-code') {
			const content = range.from + codeDelimiterLength(source, range.from);
			if (source.startsWith('=', content) || source.startsWith('$=', content)) {
				edits.push({ from: range.from, to: range.to, text: '⟨' + literalMarkdown(labels.query) + '⟩' });
			}
		}
	}
	for (const link of links) {
		if (link.kind === 'embed-wikilink') {
			const label = markdownPlainText(visibleLinkText(link));
			edits.push({ from: link.from, to: link.to, text: '⟨' + label + '⟩' });
		} else if (link.kind === 'embed-markdown' && hasUriScheme(link.destination)) {
			edits.push({ from: link.from, to: link.to, text: markdownPlainText(visibleLinkText(link)) });
		}
	}
	return edits.sort((left, right) => left.from - right.from);
}

function applyEdits(source: string, edits: VisibleEdit[]): string {
	const output: string[] = [];
	let offset = 0;
	for (const edit of edits) {
		if (edit.from >= offset) {
			output.push(source.slice(offset, edit.from), edit.text);
			offset = edit.to;
		}
	}
	output.push(source.slice(offset));
	return output.join('');
}

/** Prepares Markdown with preview substitutions and a line-aware code-point limit. */
export function prepareMarkdownPreview(text: string, options: PreviewOptions): { markdown: string; truncated: boolean } {
	const source = selected(text, options.range);
	const ranges = findExcludedRanges(source, null);
	const markdown = applyEdits(source, markdownEdits(source, scanLinkSyntax(source, ranges), ranges, options.labels ?? defaultLabels));
	const points = Array.from(markdown);
	const limit = Math.max(0, Math.floor(options.maxChars));
	if (points.length <= limit) {
		return { markdown, truncated: false };
	}
	const prefix = points.slice(0, limit).join('');
	const atLineEnd = /^\r?\n/.test(markdown.slice(prefix.length));
	const newline = atLineEnd ? -1 : prefix.lastIndexOf('\n');
	const cut = newline > 0 ? prefix.slice(0, newline) : prefix;
	return { markdown: cut.replace(/\r$/, ''), truncated: true };
}
