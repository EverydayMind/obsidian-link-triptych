import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type { CardModel, TriptychSnapshot } from '../../src/model/types';
import { createTranslator } from '../../src/i18n';
import { DEFAULT_SETTINGS } from '../../src/settings/schema';
import type { CardList } from '../../src/view/cardList';
import { CardContent } from '../../src/view/cardContent';
import { FakeSource } from '../model/fakeSource';

const flush = async () => {
	for (let i = 0; i < 6; i++) await Promise.resolve();
};

function card(side: 'left' | 'right', path: string, extra: Partial<CardModel> = {}): CardModel {
	return {
		key: side + ':' + path, matchKey: path, side,
		target: { path, linkpath: path.replace(/\.md$/, ''), title: path, extension: 'md', resolved: true },
		anchors: [], entries: [], repeat: false, group: 'positional', openSubpath: null, previewSubpath: null,
		hue: 0, locationNotFound: false, inProperties: false, mtime: 1, ...extra,
	};
}

function snapshot(left: CardModel[], right: CardModel[]): TriptychSnapshot {
	return {
		centerPath: 'Center.md', revision: 1, source: 'cache',
		left: { cards: left, hiddenTitleCount: 0, overflow: 0 },
		right: { cards: right, hiddenTitleCount: 0, overflow: 0 },
	};
}

function fixture(notes: Record<string, string>, settings = DEFAULT_SETTINGS, language = 'en') {
	const source = new FakeSource(notes);
	const left = { setSnippets: vi.fn(), clearPreview: vi.fn() };
	const right = { setSnippets: vi.fn(), clearPreview: vi.fn(), setTextPreview: vi.fn(), setMarkdownPreview: vi.fn(), setImagePreview: vi.fn() };
	const app = { vault: { getFileByPath: () => null, getResourcePath: () => '' } } as unknown as App;
	const content = new CardContent(app, source, { left: left as unknown as CardList, right: right as unknown as CardList }, settings, () => 1, createTranslator(language));
	return { source, left, right, content };
}

describe('CardContent', () => {
	it('hands translated code block and query labels to a rendered Markdown preview', async () => {
		const settings = { ...DEFAULT_SETTINGS, previewRendering: 'markdown' as const };
		const { right, content } = fixture({ 'Target.md': '```\nx\n```\n`=q`' }, settings, 'ko');
		const target = card('right', 'Target.md');
		content.update(snapshot([], [target]));
		content.setVisible(target, true);
		await flush();
		expect(right.setMarkdownPreview).toHaveBeenCalledWith(target.key, '*코드 블록*\n⟨쿼리⟩', 'Target.md', expect.anything());
	});

	it('retries a preview whose read failed instead of caching the failure', async () => {
		const { source, right, content } = fixture({ 'Target.md': 'Body text' });
		const target = card('right', 'Target.md');
		const read = vi.spyOn(source, 'read').mockRejectedValueOnce(new Error('busy'));
		content.update(snapshot([], [target]));
		content.setVisible(target, true);
		await flush();
		expect(right.clearPreview).toHaveBeenCalledWith(target.key);
		expect(right.setTextPreview).not.toHaveBeenCalled();
		content.refresh();
		await flush();
		expect(read).toHaveBeenCalledTimes(2);
		expect(right.setTextPreview).toHaveBeenCalledTimes(1);
		content.refresh();
		await flush();
		expect(read).toHaveBeenCalledTimes(2);
	});

	it('retries stale snippets and stops once a load succeeds', async () => {
		const text = 'See [[Center]] here';
		const { source, left, content } = fixture({ 'Source.md': text });
		const entry = { sourcePath: 'Source.md', from: 4, to: 14, line: 0, original: '[[Center]]', kind: 'link' as const };
		const backlink = card('left', 'Source.md', { entries: [entry] });
		const read = vi.spyOn(source, 'read').mockRejectedValueOnce(new Error('busy'));
		content.update(snapshot([backlink], []));
		content.setVisible(backlink, true);
		await flush();
		expect(left.setSnippets).toHaveBeenLastCalledWith(backlink.key, [null], true);
		content.refresh();
		await flush();
		expect(read).toHaveBeenCalledTimes(2);
		expect(left.setSnippets).toHaveBeenLastCalledWith(backlink.key, [expect.objectContaining({})], false);
		const calls = left.setSnippets.mock.calls.length;
		content.refresh();
		await flush();
		expect(left.setSnippets).toHaveBeenCalledTimes(calls);
	});
});
