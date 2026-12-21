import { expect, it } from 'vitest';
import { scanLinks } from '../../src/core/linkScanner';

interface ParityCase {
	name: string;
	body: string;
	expected: string[];
}

const cases: ParityCase[] = [
	{ name: 'inline-comment', body: 'a %% [[C01]] %% b', expected: ['C01'] },
	{ name: 'block-comment', body: '%%\n[[C02]]\n%%', expected: ['C02'] },
	{ name: 'html-comment', body: '<!-- [[C03]] -->', expected: [] },
	{ name: 'indented-code', body: 'para\n\n    [[C04]] indented code\n\nafter', expected: [] },
	{ name: 'list-continuation', body: '- item\n\n    [[C05]] continuation', expected: ['C05'] },
	{ name: 'fenced', body: '```\n[[C06]]\n```', expected: [] },
	{ name: 'tilde-fence', body: '~~~\n[[C07]]\n~~~', expected: [] },
	{ name: 'quoted-fence', body: '> ```\n> [[C08]]\n> ```', expected: [] },
	{ name: 'inline-code', body: 'x `[[C09]]` y', expected: [] },
	{ name: 'double-backtick', body: 'x ``a ` [[C10]]`` y', expected: [] },
	{ name: 'inline-math', body: 'x $[[C11]]$ y', expected: [] },
	{ name: 'dollar-space', body: 'cost $ 5 [[C12]] and $6', expected: ['C12'] },
	{ name: 'display-math', body: '$$\n[[C13]]\n$$', expected: [] },
	{ name: 'escaped', body: '\\[[C14]]', expected: [] },
	{ name: 'html-span', body: '<span>[[C15]]</span>', expected: ['C15'] },
	{ name: 'callout', body: '> [!note]\n> [[C16]]', expected: ['C16'] },
	{ name: 'heading', body: '## Head [[C17]]', expected: ['C17'] },
	{ name: 'table-escaped-pipe', body: '| a | b |\n| - | - |\n| [[C18\\|alias]] | x |', expected: ['C18'] },
	{ name: 'md-angle', body: '[t](<C19 x.md>)', expected: ['C19 x.md'] },
	{ name: 'md-encoded', body: '[t](C20%20x.md)', expected: ['C20 x.md'] },
	{ name: 'md-bad-percent', body: '[t](50%.md)', expected: [] },
	{ name: 'md-paren', body: '[t](f(1).md)', expected: ['f(1).md'] },
	{ name: 'md-title', body: '[t](C21.md "title")', expected: ['C21.md'] },
	{ name: 'md-space-raw', body: '[t](C22 x.md)', expected: [] },
	{ name: 'md-hash-only', body: '[t](#Head)', expected: [] },
	{ name: 'md-scheme', body: '[t](obsidian://open?file=x)', expected: [] },
	{ name: 'wikilink-newline', body: '[[C23\nx]]', expected: [] },
	{ name: 'empty-target', body: '[[|alias]]', expected: [] },
	{ name: 'self-heading', body: '[[#Head]]', expected: ['#Head'] },
	{ name: 'spaced', body: '[[ C24 ]]', expected: ['C24'] },
	{ name: 'md-in-wikilink-alias', body: '[[C25|[x](y.md)]]', expected: ['C25'] },
	{ name: 'unclosed-fence-after', body: '```\n[[C26]]', expected: [] },
	{ name: 'quoted-fence-unclosed', body: '> ```\n> [[C27]]\n\nafter [[C28]]', expected: ['C28'] },
	{ name: 'indented-after-heading', body: '# H\n    [[C29]]', expected: [] },
	{ name: 'paragraph-continuation', body: 'para\n    [[C30]]', expected: ['C30'] },
];

it.each(cases)('matches Obsidian 1.14.4 index parity: $name', ({ body, expected }) => {
	const actual = scanLinks(body).map(link => link.linkpath + link.subpath);
	expect(actual).toEqual(expected);
});
