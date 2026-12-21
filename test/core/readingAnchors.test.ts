import { describe, expect, it } from 'vitest';
import { cacheConsistent, commentRanges, lineStarts, rangeOverlaps, sameLinks, sectionAt, sectionRange } from '../../src/core/readingAnchors';
import type { SourceCache } from '../../src/model/graphSource';

function cache(fields: Partial<SourceCache> = {}): SourceCache {
	return { references: [], frontmatterReferences: [], headings: [], blocks: [], sections: [], listItems: [], ...fields };
}

function paragraph(text: string, from = 0, line = 0, endLine = line, type = 'paragraph') {
	return { type, from, to: from + text.length, line, endLine };
}

function link(original: string, from: number, name = 'Hub|표시'): SourceCache['references'][number] {
	const [target, displayText] = name.split('|');
	return { kind: 'link', link: target!, displayText, original, from, to: from + original.length, line: 0 };
}

describe('reading anchor sequences', () => {
	it('selects inclusive section boundaries and rejects gaps and overlaps', () => {
		const sections = [{ lineStart: 1, lineEnd: 3 }, { lineStart: 5, lineEnd: 7 }, { lineStart: 7, lineEnd: 8 }];
		expect([0, 1, 3, 4, 5, 7, 8, 9].map(line => sectionAt(sections, line))).toEqual([-1, 0, 0, -1, 1, -1, 2, -1]);
	});

	const model = [{ link: 'Hub', display: 'a' }, { link: 'Hub', display: 'b' }];
	const rendered = [{ href: 'Hub', text: 'a' }, { href: 'Hub', text: 'b' }];
	it.each([
		['equal sequences', model, rendered, true],
		['both empty', [], [], true],
		['a missing rendered link', model, rendered.slice(0, 1), false],
		['a generated link', model.slice(0, 1), rendered, false],
		['different display text at the same length', model, [rendered[0]!, { href: 'Hub', text: 'c' }], false],
		['different target at the same length', model, [rendered[0]!, { href: 'Away', text: 'b' }], false],
		['reversed links', model, [...rendered].reverse(), false],
		['missing model display text', [{ link: 'Hub', display: null }], rendered.slice(0, 1), false],
	] as const)('checks %s', (_name, indexed, dom, result) => {
		expect(sameLinks(indexed, dom)).toBe(result);
	});
});

describe('cacheConsistent', () => {
	it('accepts matching originals and rejects a lengthened link line and changed embeds', () => {
		const text = 'x [[Hub|표시]] x';
		const indexed = cache({ references: [link('[[Hub|표시]]', 2)], sections: [paragraph(text)] });
		expect(cacheConsistent(text, indexed)).toBe(true);
		expect(cacheConsistent('` [[Hub|표시]] ` [[Hub|표시]]', indexed)).toBe(false);
		const embed = '![[Img]]';
		const withEmbed = cache({ references: [{ ...link(embed, 0, 'Img'), kind: 'embed' }], sections: [paragraph(embed)] });
		expect(cacheConsistent(embed, withEmbed)).toBe(true);
		expect(cacheConsistent('![[Pic]]', withEmbed)).toBe(false);
	});

	it('rejects shifted line positions in a note without links', () => {
		const text = 'A word';
		const indexed = cache({ sections: [paragraph(text)] });
		expect(cacheConsistent('\n' + text, indexed)).toBe(false);
	});

	it.each([
		['## Alpha', 'Alpha', 0],
		['## **굵게**', '**굵게**', 0],
		['## Title ##', 'Title', 0],
		['Setext\n------', 'Setext', 1],
	])('accepts the source heading %j with its indexed bounds', (text, heading, endLine) => {
		const bounds = paragraph(text, 0, 0, endLine, 'heading');
		const indexed = cache({ sections: [bounds], headings: [{ ...bounds, heading, level: 2 }] });
		expect(cacheConsistent(text, indexed)).toBe(true);
		if (heading === 'Alpha') expect(cacheConsistent('## Bravo', indexed)).toBe(false);
	});

	it('allows a known block marker two lines after the last section and rejects a changed marker', () => {
		const section = paragraph('> quote', 0, 0, 0, 'blockquote');
		const indexed = cache({ sections: [section], blocks: [{ ...section, id: 'old' }] });
		expect(cacheConsistent('> quote\n\n^old  ', indexed)).toBe(true);
		expect(cacheConsistent('> quote\n\n^new  ', indexed)).toBe(false);
		expect(cacheConsistent('> quote\n\n^old\n^nope', indexed)).toBe(false);
		expect(cacheConsistent('> quote\n\n\n^old', indexed)).toBe(false);
	});

	it.each([
		['CRLF, trailing spaces, blank tabs and no terminal newline', 'a  \r\n \t\r\nb', [paragraph('a  '), paragraph('b', 9, 2)]],
		['a terminal newline', 'a\n', [paragraph('a')]],
		['blank text with no sections', ' \t\r\n', []],
		['a link reference definition', '[ref]: /somewhere', [paragraph('[ref]: /somewhere', 0, 0, 0, 'definition')]],
		['an HTML comment', '<!-- c -->', [paragraph('<!-- c -->', 0, 0, 0, 'html')]],
		['an Obsidian comment', '%%c%%', [paragraph('%%c%%')]],
	] as const)('accepts %s', (_name, text, sections) => {
		expect(cacheConsistent(text, cache({ sections: [...sections] }))).toBe(true);
	});

	it('ignores synthetic footnote sections at EOF while checking the source section', () => {
		const text = '[^1]: a';
		const sections = [paragraph(text, 0, 0, 0, 'footnoteDefinition'),
			paragraph('', text.length, 1, 1, 'text'), paragraph('', text.length, 1, 1, 'element')];
		expect(cacheConsistent(text, cache({ sections }))).toBe(true);
	});

	it('ignores synthetic footnote sections at the final newline, which Obsidian puts on the next line', () => {
		// Measured in Obsidian 1.14.4: offset of the final newline, line of the empty line after it.
		const text = 'Body.[^1]\n\n[^1]: a\n';
		const definition = text.indexOf('[^1]: a');
		const sections = [paragraph('Body.[^1]'), paragraph('[^1]: a', definition, 2, 2, 'footnoteDefinition'),
			paragraph('', text.length - 1, 3, 3, 'text'), paragraph('', text.length - 1, 3, 3, 'element')];
		expect(cacheConsistent(text, cache({ sections }))).toBe(true);
		expect(cacheConsistent(text + 'tail', cache({ sections }))).toBe(false);
		const crlf = text.replace(/\n/g, '\r\n');
		const crlfDefinition = crlf.indexOf('[^1]: a');
		for (const offset of [crlf.length - 2, crlf.length - 1, crlf.length]) {
			const shaped = [paragraph('Body.[^1]'), paragraph('[^1]: a', crlfDefinition, 2, 2, 'footnoteDefinition'),
				paragraph('', offset, 3, 3, 'text'), paragraph('', offset, 3, 3, 'element')];
			expect(cacheConsistent(crlf, cache({ sections: shaped }))).toBe(true);
		}
	});

	it('checks other empty sections at the end, and synthetic sections past the end, like any section', () => {
		const text = '[[Hub]]\n';
		const body = [paragraph('[[Hub]]')];
		expect(cacheConsistent(text, cache({ sections: [...body, paragraph('', 7, 1, 1)] }))).toBe(false);
		expect(cacheConsistent(text, cache({ sections: [...body, paragraph('', 7, 0, 0)] }))).toBe(true);
		expect(cacheConsistent(text, cache({ sections: [...body, paragraph('', 12, 3, 3, 'text')] }))).toBe(false);
	});

	it.each(['\n\nnew paragraph', '\n## Alpha', '\n^nope', '\n` [[Hub|a]]'])('rejects uncached trailing source %j', tail => {
		const text = '` x [[Hub|a]]';
		const indexed = cache({ references: [link('[[Hub|a]]', 4, 'Hub|a')], sections: [paragraph(text)] });
		expect(cacheConsistent(text, indexed)).toBe(true);
		expect(cacheConsistent(text + tail, indexed)).toBe(false);
	});

	it('documents the same-length code boundary change that can pass before changed', () => {
		const text = '  [[Hub|a]] ` [[Hub|a]] `';
		const changed = '` [[Hub|a]] ` [[Hub|a]]  ';
		const indexed = cache({ references: [link('[[Hub|a]]', 2, 'Hub|a')], sections: [paragraph(text)] });
		expect(cacheConsistent(changed, indexed)).toBe(true);
	});
});

describe('reading source ranges', () => {
	it('keeps only closed comments and includes blank lines inside a comment', () => {
		const text = 'before\r\n%% first\r\n\r\nlast %%\r\nafter';
		const starts = lineStarts(text);
		const comments = commentRanges(text);
		expect(starts).toEqual([0, 8, 18, 20, 29]);
		expect(comments).toMatchObject([{ from: 8, to: 27 }]);
		expect(rangeOverlaps(comments, ...sectionRange(text, starts, 0, 0))).toBe(false);
		expect(rangeOverlaps(comments, ...sectionRange(text, starts, 1, 3))).toBe(true);
		expect(rangeOverlaps(comments, ...sectionRange(text, starts, 4, 4))).toBe(false);
		expect(sectionRange(text, starts, 0, 0)).toEqual([0, 6]);
		expect(sectionRange(text, starts, 4, 4)).toEqual([29, text.length]);
	});

	it('ignores percent delimiters in code, math, and unclosed comments', () => {
		expect(commentRanges('`%%` $%%$\n%% unclosed\n[[Hub]]')).toEqual([]);
	});

	it('does not overlap at a shared endpoint or when the section is empty', () => {
		const ranges = [{ from: 5, to: 10 }];
		expect(rangeOverlaps(ranges, 0, 5)).toBe(false);
		expect(rangeOverlaps(ranges, 10, 20)).toBe(false);
		expect(rangeOverlaps(ranges, 6, 6)).toBe(false);
	});
});
