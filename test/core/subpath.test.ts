import { expect, it } from 'vitest';
import { resolveSubpathInText, scanBlockIds, scanHeadings, sectionRange } from '../../src/core/subpath';

const identity = (heading: string) => heading;

it('scans all ATX levels and preserves CRLF source bounds', () => {
	const text = '# one\r\n ## two ##\r\n### three#\r\n#### four\r\n##### five\r\n###### six\r\n#nospace\r\n    # indent\r\n```\r\n# hidden\r\n```';
	expect(scanHeadings(text)).toEqual([
		{ level: 1, text: 'one', line: 0, from: 0, to: 5 },
		{ level: 2, text: 'two', line: 1, from: 7, to: 17 },
		{ level: 3, text: 'three#', line: 2, from: 19, to: 29 },
		{ level: 4, text: 'four', line: 3, from: 31, to: 40 },
		{ level: 5, text: 'five', line: 4, from: 42, to: 52 },
		{ level: 6, text: 'six', line: 5, from: 54, to: 64 },
	]);
});

it('ignores headings inside frontmatter and comments', () => {
	const text = '---\n# YAML\n---\n%%\n# Comment\n%%\n<!--\n# HTML\n-->\n# Visible';
	expect(scanHeadings(text)).toEqual([{ level: 1, text: 'Visible', line: 9, from: 47, to: 56 }]);
});

it('resolves the first heading and confines nested normalized matches', () => {
	const headings = scanHeadings('# **A**\n## B\n### C\n# **A**\n## B\n# D\n## E');
	const normalize = (heading: string) => heading.replaceAll('**', '').toLowerCase();
	expect(resolveSubpathInText('# a ', headings, [], normalize)).toEqual({ kind: 'heading', heading: headings[0] });
	expect(resolveSubpathInText('# A # b ', headings, [], normalize)).toEqual({ kind: 'heading', heading: headings[1] });
	expect(resolveSubpathInText('#a#b#c', headings, [], normalize)).toEqual({ kind: 'heading', heading: headings[2] });
	expect(resolveSubpathInText('#a#e', headings, [], normalize)).toBeNull();
	expect(resolveSubpathInText('#a#c#b', headings, [], normalize)).toBeNull();
	expect(resolveSubpathInText('', headings, [], normalize)).toBeNull();
	expect(resolveSubpathInText('#', headings, [], normalize)).toBeNull();
	expect(resolveSubpathInText('#a##b', headings, [], normalize)).toBeNull();
});

it('finds paragraph, list and standalone block IDs outside fences', () => {
	const text = '# Head\nfirst\nsecond ^abc\n- item ^list\n1) ordered ^ordered\nnext\nlast ^paragraph\n\n| table |\n| row |\n \n\n^table\n\n```\n예제 ^item\n```';
	const blocks = scanBlockIds(text);
	expect(blocks).toEqual([
		{ id: 'abc', line: 2, blockStartLine: 1, from: 7 },
		{ id: 'list', line: 3, blockStartLine: 3, from: 25 },
		{ id: 'ordered', line: 4, blockStartLine: 4, from: 38 },
		{ id: 'paragraph', line: 6, blockStartLine: 5, from: 58 },
		{ id: 'table', line: 12, blockStartLine: 8, from: 80 },
	]);
	expect(resolveSubpathInText('#^abc', [], blocks, identity)).toEqual({ kind: 'block', block: blocks[0] });
	expect(resolveSubpathInText('#^ABC', [], blocks, identity)).toBeNull();
});

it('resolves the first duplicate block ID case-sensitively', () => {
	const blocks = scanBlockIds('one ^id\n\ntwo ^id\n\nthree ^ID');
	expect(resolveSubpathInText('#^id', [], blocks, identity)).toEqual({ kind: 'block', block: blocks[0] });
	expect(resolveSubpathInText('#^ID', [], blocks, identity)).toEqual({ kind: 'block', block: blocks[2] });
});

it('bounds heading sections by the next peer or ancestor and document end', () => {
	const text = '# A\n## B ##\nbody\n# D\nlast';
	const headings = scanHeadings(text);
	expect(sectionRange(text, { kind: 'heading', heading: headings[0]! }, headings)).toEqual({ from: 0, to: 17 });
	expect(sectionRange(text, { kind: 'heading', heading: headings[1]! }, headings)).toEqual({ from: 4, to: 17 });
	expect(sectionRange(text, { kind: 'heading', heading: headings[2]! }, headings)).toEqual({ from: 17, to: 25 });
});

it('bounds blocks by the next blank line or document end', () => {
	const text = 'one\nlast ^id\ncontinued\n\n| row |\n\n^table\n\nlast ^end';
	const blocks = scanBlockIds(text);
	expect(sectionRange(text, { kind: 'block', block: blocks[0]! }, [])).toEqual({ from: 0, to: 23 });
	expect(sectionRange(text, { kind: 'block', block: blocks[1]! }, [])).toEqual({ from: 24, to: 32 });
	expect(sectionRange(text, { kind: 'block', block: blocks[2]! }, [])).toEqual({ from: 41, to: 50 });
});
