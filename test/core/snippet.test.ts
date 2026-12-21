import { expect, it } from 'vitest';
import { buildSnippet } from '../../src/core/snippet';

function snippet(text: string, link: string | null, maxChars = 100) {
	const linkFrom = link === null ? -1 : text.indexOf(link);
	return buildSnippet({ text, blockFrom: 0, blockTo: text.length, linkFrom, linkTo: linkFrom + (link?.length ?? 0), maxChars });
}

it('converts wiki syntax, aliases, subpaths and Markdown labels with UTF-16 highlights', () => {
	const cases = [
		['[[a|b]]', 'b'],
		['[[a]]', 'a'],
		['[[a#h]]', 'a > h'],
		['[[#h]]', 'h'],
		['[[a#h#i]]', 'a > h > i'],
		['![[x]]', 'x'],
		['[t](note.md)', 't'],
		['![alt](pic.png)', 'alt'],
		['[t](https://x.y)', 't'],
		['[t](#local)', 't'],
		['[😀한](<https://x.y/a b>)', '😀한'],
		['[[a\\|**bold**]]', 'bold'],
	] as const;
	for (const [syntax, display] of cases) {
		expect(snippet('😀한 ' + syntax + ' end', syntax)).toEqual({
			text: '😀한 ' + display + ' end',
			highlight: { from: 4, to: 4 + display.length },
			truncatedStart: false,
			truncatedEnd: false,
		});
	}
});

it('removes line markers, tasks, format markers and block IDs', () => {
	const text = '## **Heading**\r\n- [ ] Read [[Note#Head|Alias]] and ![[pic.png]] ^id\r\n1. __Item__\r\n>  > ==Quote==\r\n^id2';
	expect(snippet(text, '[[Note#Head|Alias]]')).toEqual({
		text: 'Heading Read Alias and pic.png Item Quote',
		highlight: { from: 13, to: 18 },
		truncatedStart: false,
		truncatedEnd: false,
	});
});

it('centers a long snippet and cuts on nearby spaces', () => {
	const text = 'discard before first [[note|TARGET]] last after discard';
	expect(snippet(text, '[[note|TARGET]]', 22)).toEqual({
		text: 'first TARGET last',
		highlight: { from: 6, to: 12 },
		truncatedStart: true,
		truncatedEnd: true,
	});
	expect(snippet('leftcontext AAAAA [[note|TARGET]] bb ccccccccc', '[[note|TARGET]]', 15)).toEqual({
		text: 'AAAAA TARGET bb',
		highlight: { from: 6, to: 12 },
		truncatedStart: true,
		truncatedEnd: true,
	});
});

it('starts at the highlight when its label exceeds the budget', () => {
	expect(snippet('prefix [[x|😀한글 label]] suffix', '[[x|😀한글 label]]', 3)).toEqual({
		text: '😀한글',
		highlight: { from: 0, to: 4 },
		truncatedStart: true,
		truncatedEnd: true,
	});
});

it('preserves surrogate pairs when truncating plain text', () => {
	expect(snippet('😀'.repeat(400) + '한글', null, 20)).toEqual({
		text: '😀'.repeat(20),
		highlight: null,
		truncatedStart: false,
		truncatedEnd: true,
	});
});

it('highlights inside a sliced block and rejects links outside it', () => {
	const text = '[[outside]]\r\n- [[inside]] text';
	const block = { text, blockFrom: 13, blockTo: text.length, maxChars: 30 };
	expect(buildSnippet({ ...block, linkFrom: 15, linkTo: 25 })).toEqual({
		text: 'inside text',
		highlight: { from: 0, to: 6 },
		truncatedStart: false,
		truncatedEnd: false,
	});
	expect(buildSnippet({ ...block, linkFrom: 0, linkTo: 11 })).toEqual({
		text: 'inside text',
		highlight: null,
		truncatedStart: false,
		truncatedEnd: false,
	});
});
