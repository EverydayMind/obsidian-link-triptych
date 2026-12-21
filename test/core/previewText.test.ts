import { expect, it } from 'vitest';
import { buildPreviewText, prepareMarkdownPreview } from '../../src/core/previewText';

it('removes frontmatter and classifies headings, lists and quotes', () => {
	const text = '---\r\nsecret: skip\r\n...\r\n### Title ###\r\n- [ ] Item\r\n> Quote\r\n\r\nPlain';
	expect(buildPreviewText(text, { maxChars: 100 })).toEqual({
		lines: [
			{ kind: 'heading', text: 'Title', level: 3 },
			{ kind: 'list', text: 'Item' },
			{ kind: 'quote', text: 'Quote' },
			{ kind: 'text', text: 'Plain' },
		],
		truncated: false,
	});
	expect(prepareMarkdownPreview(text, { maxChars: 100 })).toEqual({
		markdown: '### Title ###\r\n- [ ] Item\r\n> Quote\r\n\r\nPlain',
		truncated: false,
	});
});

it('intersects the requested original offsets with the body', () => {
	const text = '---\na: b\n---\nkeep\nignore';
	const range = { from: 5, to: 17 };
	expect(buildPreviewText(text, { range, maxChars: 100 })).toEqual({
		lines: [{ kind: 'text', text: 'keep' }],
		truncated: false,
	});
	expect(prepareMarkdownPreview(text, { range, maxChars: 100 })).toEqual({ markdown: 'keep', truncated: false });
});

it('replaces fences, math, images, embeds and contiguous table rows', () => {
	const text = '  ```js\ncode\n  ```\n  $$\nx\n$$\n![[image.AVIF|thumb]]\n![[note#heading]]\n![external](https://x/image.svg?v=2)\n| a |\n| b |\n\n| c |';
	expect(buildPreviewText(text, { maxChars: 100 })).toEqual({
		lines: [
			{ kind: 'placeholder', text: '', placeholder: 'code' },
			{ kind: 'placeholder', text: '', placeholder: 'math' },
			{ kind: 'placeholder', text: '', placeholder: 'image' },
			{ kind: 'placeholder', text: '', placeholder: 'embed' },
			{ kind: 'placeholder', text: '', placeholder: 'image' },
			{ kind: 'placeholder', text: '', placeholder: 'table' },
			{ kind: 'placeholder', text: '', placeholder: 'table' },
		],
		truncated: false,
	});
});

it('uses visible labels, removes comments and preserves literal inline code', () => {
	const text = 'Before %% hidden\n[[no]] %% [shown](https://x.y) `![[literal]] **raw**`\n[[a#h]] ![[pic.png]]';
	expect(buildPreviewText(text, { maxChars: 100 })).toEqual({
		lines: [
			{ kind: 'text', text: 'Before' },
			{ kind: 'text', text: 'shown ![[literal]] **raw**' },
			{ kind: 'text', text: 'a > h pic.png' },
		],
		truncated: false,
	});
});

it('keeps multiline code content literal across preview lines', () => {
	const text = '``first\n# [[literal]] **raw**\n| still code``\n# Heading';
	expect(buildPreviewText(text, { maxChars: 100 })).toEqual({
		lines: [
			{ kind: 'text', text: 'first' },
			{ kind: 'text', text: '# [[literal]] **raw**' },
			{ kind: 'text', text: '| still code' },
			{ kind: 'heading', text: 'Heading', level: 1 },
		],
		truncated: false,
	});
});

it('shares a code-point budget across preview lines', () => {
	expect(buildPreviewText('# 한글\n😀😀😀\nend', { maxChars: 4 })).toEqual({
		lines: [
			{ kind: 'heading', text: '한글', level: 1 },
			{ kind: 'text', text: '😀😀' },
		],
		truncated: true,
	});
	expect(buildPreviewText('😀', { maxChars: 1 })).toEqual({
		lines: [{ kind: 'text', text: '😀' }],
		truncated: false,
	});
});

it('prepares Markdown fences, embeds, external images and Dataview code', () => {
	const text = '```\nx\n```\n![[Note|Alias]] ![[a#h]] ![alt](<https://x/a b> "title") ![local](pic.png) `=query` ``$=other`` `![[literal]] ![code](https://x)`';
	expect(prepareMarkdownPreview(text, { maxChars: 200 })).toEqual({
		markdown: '*Code block*\n⟨Alias⟩ ⟨a > h⟩ alt ![local](pic.png) ⟨Query⟩ ⟨Query⟩ `![[literal]] ![code](https://x)`',
		truncated: false,
	});
});

it('uses the given labels for code blocks and queries, every punctuation mark kept literal', () => {
	const labels = { codeBlock: 'A ** B', query: 'a*b_' };
	expect(prepareMarkdownPreview('```\nx\n```\n`=q`', { maxChars: 200, labels })).toEqual({
		markdown: '*A \\*\\* B*\n⟨a\\*b\\_⟩',
		truncated: false,
	});
});

it('truncates prepared Markdown at a line or a Unicode code-point boundary', () => {
	expect(prepareMarkdownPreview('first\r\n😀😀', { maxChars: 8 })).toEqual({ markdown: 'first', truncated: true });
	expect(prepareMarkdownPreview('😀😀😀', { maxChars: 2 })).toEqual({ markdown: '😀😀', truncated: true });
	expect(prepareMarkdownPreview('one\ntwo\nthree', { maxChars: 7 })).toEqual({ markdown: 'one\ntwo', truncated: true });
	expect(prepareMarkdownPreview('😀', { maxChars: 1 })).toEqual({ markdown: '😀', truncated: false });
});
