import { expect, it } from 'vitest';
import { scanLinks, splitLinktext, type ScannedLink } from '../../src/core/linkScanner';

type ExpectedLink = Pick<ScannedLink, 'kind' | 'linkpath' | 'subpath' | 'display'> & {
	syntax: string;
	line?: number;
	frontmatterKey?: string;
};

function expectLinks(text: string, expected: ExpectedLink[]): void {
	let next = 0;
	const results = expected.map(({ syntax, line = 0, ...link }) => {
		const from = text.indexOf(syntax, next);
		expect(from).toBeGreaterThanOrEqual(next);
		next = from + syntax.length;
		return { ...link, line, from, to: next };
	});
	const actual = scanLinks(text);
	expect(actual).toEqual(results);
	expect(actual.map(link => text.slice(link.from, link.to))).toEqual(expected.map(link => link.syntax));
}

it('scans wiki targets, subpaths, aliases and embeds on the same line', () => {
	const text = '[[Note]] [[Note|Alias]] [[Note#Heading]] [[Note#^abc-1]] [[Note#A#B]] [[#Heading]] ![[img.png]] [[ Spaced ]] [[Note\\|Alias]] [[한글 노트]]';
	expectLinks(text, [
		{ syntax: '[[Note]]', kind: 'wikilink', linkpath: 'Note', subpath: '', display: 'Note' },
		{ syntax: '[[Note|Alias]]', kind: 'wikilink', linkpath: 'Note', subpath: '', display: 'Alias' },
		{ syntax: '[[Note#Heading]]', kind: 'wikilink', linkpath: 'Note', subpath: '#Heading', display: 'Note#Heading' },
		{ syntax: '[[Note#^abc-1]]', kind: 'wikilink', linkpath: 'Note', subpath: '#^abc-1', display: 'Note#^abc-1' },
		{ syntax: '[[Note#A#B]]', kind: 'wikilink', linkpath: 'Note', subpath: '#A#B', display: 'Note#A#B' },
		{ syntax: '[[#Heading]]', kind: 'wikilink', linkpath: '', subpath: '#Heading', display: '#Heading' },
		{ syntax: '![[img.png]]', kind: 'embed-wikilink', linkpath: 'img.png', subpath: '', display: 'img.png' },
		{ syntax: '[[ Spaced ]]', kind: 'wikilink', linkpath: 'Spaced', subpath: '', display: 'Spaced' },
		{ syntax: '[[Note\\|Alias]]', kind: 'wikilink', linkpath: 'Note', subpath: '', display: 'Alias' },
		{ syntax: '[[한글 노트]]', kind: 'wikilink', linkpath: '한글 노트', subpath: '', display: '한글 노트' },
	]);
	expect(splitLinktext('Note#A#B')).toEqual({ linkpath: 'Note', subpath: '#A#B' });
});

it('ignores escaped, empty and multiline wikilinks', () => {
	expect(scanLinks('\\[[NotLink]] [[]] [[|a]] [[a\nb]] \\[t](Note.md)')).toEqual([]);
});

it('parses Markdown destinations, titles and percent encoding', () => {
	const text = '[t](Note.md) [t](Note.md#Heading) [t](<My Note.md>) [t](My%20Note.md) [t](A%23B.png) [t](f(1).md) [t](Note.md "title") ![alt](pic.png) [t](50%.md) [a [b]](N.md#H%20I) [t](x.md \'title\') [t](x.md (title))';
	expectLinks(text, [
		{ syntax: '[t](Note.md)', kind: 'markdown', linkpath: 'Note.md', subpath: '', display: 't' },
		{ syntax: '[t](Note.md#Heading)', kind: 'markdown', linkpath: 'Note.md', subpath: '#Heading', display: 't' },
		{ syntax: '[t](<My Note.md>)', kind: 'markdown', linkpath: 'My Note.md', subpath: '', display: 't' },
		{ syntax: '[t](My%20Note.md)', kind: 'markdown', linkpath: 'My Note.md', subpath: '', display: 't' },
		{ syntax: '[t](A%23B.png)', kind: 'markdown', linkpath: 'A#B.png', subpath: '', display: 't' },
		{ syntax: '[t](f(1).md)', kind: 'markdown', linkpath: 'f(1).md', subpath: '', display: 't' },
		{ syntax: '[t](Note.md "title")', kind: 'markdown', linkpath: 'Note.md', subpath: '', display: 't' },
		{ syntax: '![alt](pic.png)', kind: 'embed-markdown', linkpath: 'pic.png', subpath: '', display: 'alt' },
		{ syntax: '[a [b]](N.md#H%20I)', kind: 'markdown', linkpath: 'N.md', subpath: '#H I', display: 'a [b]' },
		{ syntax: '[t](x.md \'title\')', kind: 'markdown', linkpath: 'x.md', subpath: '', display: 't' },
		{ syntax: '[t](x.md (title))', kind: 'markdown', linkpath: 'x.md', subpath: '', display: 't' },
	]);
});

it('ignores URI schemes, Markdown fragments and malformed percent encoding', () => {
	expect(scanLinks('[t](https://x.y) [t](mailto:a@b) [t](obsidian://open) [t](#local) [t](#) [t](50%.md) [t](Note.md#50%)')).toEqual([]);
});

it('recovers from nested unmatched Markdown destinations', () => {
	const text = '[x]('.repeat(2000) + ' [[Visible]]';
	expectLinks(text, [
		{ syntax: '[[Visible]]', kind: 'wikilink', linkpath: 'Visible', subpath: '', display: 'Visible' },
	]);
});

it('ignores links starting in fences, HTML comments, code and math while scanning Obsidian comments', () => {
	const text = [
		'```', '[[fence]]', '```',
		'> ~~~', '> [[quote]]', '> ~~~',
		'`[[inline]]` %% [[comment]]\n[[comment]] %% <!-- [[html]] -->',
		'$$\n[[math]]\n$$ $[[inline-math]]$ [[visible]]',
	].join('\n');
	expectLinks(text, [
		{ syntax: '[[comment]]', kind: 'wikilink', linkpath: 'comment', subpath: '', display: 'comment', line: 6 },
		{ syntax: '[[comment]]', kind: 'wikilink', linkpath: 'comment', subpath: '', display: 'comment', line: 7 },
		{ syntax: '[[visible]]', kind: 'wikilink', linkpath: 'visible', subpath: '', display: 'visible', line: 10 },
	]);
});

it('keeps frontmatter keys and UTF-16 offsets across CRLF lines', () => {
	const text = '---\r\nrelated: "[[Front]]"\r\ntags:\r\n  - "[[A]]"\r\n  # [[Fake]]\r\nmd: "[t](Ignore.md)"\r\n---\r\n😀 [[한글 노트]]';
	expectLinks(text, [
		{ syntax: '[[Front]]', kind: 'frontmatter', linkpath: 'Front', subpath: '', display: 'Front', line: 1, frontmatterKey: 'related' },
		{ syntax: '[[A]]', kind: 'frontmatter', linkpath: 'A', subpath: '', display: 'A', line: 3, frontmatterKey: 'tags' },
		{ syntax: '[[한글 노트]]', kind: 'wikilink', linkpath: '한글 노트', subpath: '', display: '한글 노트', line: 7 },
	]);
});

it('reports scanning time for 3000 lines and 1000 links', () => {
	const text = Array.from({ length: 3000 }, (_, index) =>
		index % 3 === 0 ? 'Line ' + index + ' [[Note' + index + ']]' : 'Line ' + index,
	).join('\n');
	const start = performance.now();
	const links = scanLinks(text);
	const elapsed = performance.now() - start;
	console.info('scanLinks 3000 lines, 1000 links: ' + elapsed.toFixed(2) + ' ms');
	expect(links).toHaveLength(1000);
	expect(links.map(link => text.slice(link.from, link.to))).toEqual(
		Array.from({ length: 1000 }, (_, index) => '[[Note' + index * 3 + ']]'),
	);
});
