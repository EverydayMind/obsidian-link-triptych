import { expect, it } from 'vitest';
import { findExcludedRanges, frontmatterRange, isExcluded } from '../../src/core/excludedRanges';

it('finds frontmatter and respects exclusive ends', () => {
	const text = '---\r\na: b\r\n...\r\nbody';
	expect(frontmatterRange(text)).toEqual({ from: 0, to: 16, bodyFrom: 5, bodyTo: 11 });
	const ranges = findExcludedRanges(text);
	expect(ranges).toEqual([{ from: 0, to: 16, kind: 'frontmatter' }]);
	expect(isExcluded(ranges, -1)).toBe(false);
	expect(isExcluded(ranges, 0)).toBe(true);
	expect(isExcluded(ranges, 15)).toBe(true);
	expect(isExcluded(ranges, 16)).toBe(false);
	expect(frontmatterRange('---\na: b\n---')).toEqual({ from: 0, to: 12, bodyFrom: 4, bodyTo: 9 });
	expect(frontmatterRange('---\na: b\n--- \n')).toBeNull();
	expect(frontmatterRange('---\na: b')).toBeNull();
	expect(findExcludedRanges('---\na: b')).toEqual([]);
});

it('matches fence markers and lengths after quote prefixes', () => {
	const quoted = '> > ````ts\r\n> > %% inside\r\n> > ```\r\n> > ~~~~\r\n> > ```` \r\n';
	const tilde = '  ~~~\ntext\n~~~~\n';
	const unclosed = '```\ntext';
	const text = quoted + tilde + unclosed;
	expect(findExcludedRanges(text)).toEqual([
		{ from: 0, to: quoted.length, kind: 'fence' },
		{ from: quoted.length, to: quoted.length + tilde.length, kind: 'fence' },
		{ from: quoted.length + tilde.length, to: text.length, kind: 'fence' },
	]);
});

it('closes quoted fences when quote depth drops below the opening depth', () => {
	const text = '> ```\n> code [[A]]\n\nafter [[B]]';
	expect(findExcludedRanges(text)).toEqual([
		{ from: 0, to: '> ```\n> code [[A]]\n'.length, kind: 'fence' },
	]);
	const nested = '> > ```\n> > code\n> outside';
	expect(findExcludedRanges(nested)).toEqual([
		{ from: 0, to: '> > ```\n> > code\n'.length, kind: 'fence' },
	]);
	const deeperInside = '> ```\n> > ```\n> ```\n';
	expect(findExcludedRanges(deeperInside)).toEqual([
		{ from: 0, to: deeperInside.length, kind: 'fence' },
	]);
	const quotedInsideTopFence = '```\n> ```\n```\n';
	expect(findExcludedRanges(quotedInsideTopFence)).toEqual([
		{ from: 0, to: quotedInsideTopFence.length, kind: 'fence' },
	]);
});

it('detects indented code blocks outside list context and before fences', () => {
	const atStart = '    code\n\nafter';
	expect(findExcludedRanges(atStart)).toEqual([
		{ from: 0, to: '    code\n'.length, kind: 'indented-code' },
	]);
	const afterFrontmatter = '---\na: b\n---\n\tcode\nnext';
	expect(findExcludedRanges(afterFrontmatter)).toEqual([
		{ from: 0, to: '---\na: b\n---\n'.length, kind: 'frontmatter' },
		{ from: '---\na: b\n---\n'.length, to: '---\na: b\n---\n\tcode\n'.length, kind: 'indented-code' },
	]);
	const withBlankLine = 'para\n\n    line1\n\n    line2\n\nafter';
	expect(findExcludedRanges(withBlankLine)).toEqual([
		{ from: 'para\n\n'.length, to: 'para\n\n    line1\n\n    line2\n'.length, kind: 'indented-code' },
	]);
	const afterHeading = '# Heading\n  \tcode\nnext';
	expect(findExcludedRanges(afterHeading)).toEqual([
		{ from: '# Heading\n'.length, to: '# Heading\n  \tcode\n'.length, kind: 'indented-code' },
	]);
	expect(findExcludedRanges('para\n    continuation')).toEqual([]);
	expect(findExcludedRanges('- item\n\n    continuation')).toEqual([]);
	expect(findExcludedRanges('1. item\n\n    continuation')).toEqual([]);
	const afterListEnds = '- item\n\npara\n\n    code';
	expect(findExcludedRanges(afterListEnds)).toEqual([
		{ from: '- item\n\npara\n\n'.length, to: afterListEnds.length, kind: 'indented-code' },
	]);
	const indentedFence = 'para\n\n    ```\nafter';
	expect(findExcludedRanges(indentedFence)).toEqual([
		{ from: 'para\n\n'.length, to: 'para\n\n    ```\n'.length, kind: 'indented-code' },
	]);
	const listFence = '- item\n\n    ```\n    code\n    ```\n';
	expect(findExcludedRanges(listFence)).toEqual([
		{ from: '- item\n\n'.length, to: listFence.length, kind: 'fence' },
	]);
});

it('matches only equal backtick runs within the same paragraph', () => {
	const text = '`one` ``two ` inner`` `two\r\nlines`\r\n`open\r\n \r\n`other';
	expect(findExcludedRanges(text)).toEqual([
		{ from: 0, to: 5, kind: 'inline-code' },
		{ from: 6, to: 21, kind: 'inline-code' },
		{ from: 22, to: 34, kind: 'inline-code' },
	]);
	expect(findExcludedRanges('`open\n```\ninside\n```')).toEqual([
		{ from: 6, to: 20, kind: 'fence' },
	]);
	expect(findExcludedRanges('`open')).toEqual([]);
});

it('handles multiline comments and math without scanning their contents', () => {
	const text = '%%one\n`x`%% <!--a\nb--> $$m\nn$$';
	expect(findExcludedRanges(text)).toEqual([
		{ from: 0, to: 11, kind: 'comment' },
		{ from: 12, to: 22, kind: 'html-comment' },
		{ from: 23, to: 30, kind: 'math-block' },
	]);
	expect(findExcludedRanges('%%open')).toEqual([{ from: 0, to: 6, kind: 'comment' }]);
	expect(findExcludedRanges('<!--open')).toEqual([{ from: 0, to: 8, kind: 'html-comment' }]);
	expect(findExcludedRanges('$$open')).toEqual([]);
});

it('applies inline math whitespace, digit, line and escape rules', () => {
	expect(findExcludedRanges('$x$')).toEqual([{ from: 0, to: 3, kind: 'inline-math' }]);
	expect(findExcludedRanges('$ x$')).toEqual([]);
	expect(findExcludedRanges('$5 and $6')).toEqual([]);
	expect(findExcludedRanges('$x$6')).toEqual([]);
	expect(findExcludedRanges('$x\r\n$')).toEqual([]);
	expect(findExcludedRanges('\\$x$')).toEqual([]);
	expect(findExcludedRanges('$x\\$y$')).toEqual([{ from: 0, to: 6, kind: 'inline-math' }]);
});
