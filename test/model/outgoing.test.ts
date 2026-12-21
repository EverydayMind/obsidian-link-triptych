import { describe, expect, it } from 'vitest';
import { hueFor } from '../../src/core/hue';
import { buildRightSide, outgoingFromCache, outgoingFromScan } from '../../src/model/outgoing';
import { DEFAULT_SETTINGS, type LinkTriptychSettings } from '../../src/settings/schema';
import { FakeSource } from './fakeSource';

const center = 'Center.md';

function right(text: string, notes: Record<string, string> = {}, settings: Partial<LinkTriptychSettings> = {}) {
	const source = new FakeSource({ [center]: text, ...notes });
	return buildRightSide(outgoingFromScan(text), center, source, { ...DEFAULT_SETTINGS, ...settings });
}

describe('outgoing cards', () => {
	it('produces identical cache and scan cards, including indexed property keys and occurrence IDs', () => {
		const text = [
			'---', 'links:', '  - "[[Alpha#Title|one]]"', '  - "[[Beta|two]]"', 'related: "[[Alpha#Title]]"',
			'---', '[[Alpha#Title]] [shown](Beta.md) ![[Media.png]]',
		].join('\n');
		const source = new FakeSource({ [center]: text, 'Alpha.md': '', 'Beta.md': '', 'Media.png': '' });
		const cache = source.cache(center)!;
		cache.frontmatterReferences[0]!.key = 'links.0';
		cache.frontmatterReferences[1]!.key = 'links.1';
		delete cache.references[0]!.displayText;
		const cached = buildRightSide(outgoingFromCache(cache, source), center, source, DEFAULT_SETTINGS);
		const scanned = buildRightSide(outgoingFromScan(text), center, source, DEFAULT_SETTINGS);
		expect(cached).toEqual(scanned);
		const first = cached.cards[0]!;
		expect(first.key).toBe('right:r:Alpha.md@fm:links:0');
		expect(first.matchKey).toBe('right:r:Alpha.md');
		expect(first.anchors[0]).toEqual({
			id: 'fm:links:0', kind: 'frontmatter', from: -1, to: -1, line: -1, hidden: false,
		});
		expect(first.entries[0]).toEqual({
			anchorId: 'fm:links:0', kind: 'frontmatter', key: 'links', display: 'one', line: -1, subpath: '#Title',
		});
		expect(cached.cards[1]!.anchors[0]!.id).toBe('fm:links:1');
		expect(first.entries[1]).toMatchObject({ anchorId: 'fm:related:0', key: 'related' });
		expect(first.openSubpath).toBe('#Title');
		expect(first.previewSubpath).toBe('#Title');
		expect(first.hue).toBe(hueFor('r:Alpha.md'));
	});

	it('excludes resolved self links, empty link paths, and indexed alias-only links', () => {
		const text = '[[Center#Heading]] [[#Heading]] [[|별칭]] [section](#Heading) [[Valid]]';
		const source = new FakeSource({ [center]: text, 'Valid.md': '' });
		const cache = source.cache(center)!;
		const from = text.indexOf('[[|');
		cache.references.push({ kind: 'link', link: '|별칭', original: '[[|별칭]]', from, to: from + 7, line: 0 });
		const indexed = outgoingFromCache(cache, source);
		expect(indexed.map(ref => ref.linkpath)).toEqual(['Center', 'Valid']);
		expect(buildRightSide(indexed, center, source, DEFAULT_SETTINGS).cards.map(card => card.target.path)).toEqual(['Valid.md']);
		expect(right(text, { 'Valid.md': '' }).cards.map(card => card.target.path)).toEqual(['Valid.md']);
	});

	it('keeps property IDs aligned when the cache includes an alias-only link that the scanner skips', () => {
		const text = '---\nlinks.extra:\n  - "[[|별칭]]"\n  - "[[Valid]]"\n---';
		const source = new FakeSource({ [center]: text });
		const cache = source.cache(center)!;
		cache.frontmatterReferences[0]!.key = 'links.extra.1';
		cache.frontmatterReferences.unshift({ link: '|별칭', original: '[[|별칭]]', key: 'links.extra.0' });
		const scanned = outgoingFromScan(text);
		expect(outgoingFromCache(cache, source)).toEqual(scanned);
		expect(scanned).toEqual([{
			id: 'fm:links:0', key: 'links', kind: 'frontmatter', line: -1, from: -1, to: -1,
			display: 'Valid', linkpath: 'Valid', subpath: '',
		}]);
	});

	it.each([
		['includeEmbeds', ['Property.md', 'Body.md', null]],
		['includeFrontmatterLinks', ['Body.md', 'File.png', null]],
		['showUnresolved', ['Property.md', 'Body.md', 'File.png']],
	] as const)('applies the %s filter independently', (key, paths) => {
		const text = '---\nrelated: "[[Property]]"\n---\n[[Body]] ![[File.png]] [[Missing]]';
		const result = right(text, { 'Property.md': '', 'Body.md': '', 'File.png': '' }, { [key]: false });
		expect(result.cards.map(card => card.target.path)).toEqual(paths);
	});

	it('combines unresolved paths without case or .md differences', () => {
		const { cards } = right('[[Missing Note]] [[missing note]] [[MISSING NOTE.md]]');
		expect(cards).toHaveLength(1);
		expect(cards[0]!.target).toEqual({
			path: null, linkpath: 'Missing Note', title: 'Missing Note', extension: '', resolved: false,
		});
		expect(cards[0]!.entries.map(entry => 'display' in entry && entry.display)).toEqual([
			'Missing Note', 'missing note', 'MISSING NOTE.md',
		]);
	});

	it('opens a subpath only when the whole cluster agrees and separates distant repetitions', () => {
		const { cards } = right('[[Alpha#One]] [[Alpha#Two]]' + '\n'.repeat(31) + '[[Alpha#One]] [[Alpha#One]]', { 'Alpha.md': '' });
		expect(cards.map(card => card.repeat)).toEqual([false, true]);
		expect(cards.map(card => card.openSubpath)).toEqual([null, '#One']);
		expect(cards.map(card => card.previewSubpath)).toEqual([null, '#One']);
		expect(cards.map(card => card.entries.length)).toEqual([2, 2]);
		expect(cards[1]!.matchKey).toBe(cards[0]!.matchKey);
	});

	it('keeps property cards before body cards and counts trailing overflow', () => {
		const text = '---\nrelated: "[[Props]]"\n---\n[[First]] [[Second]] [[Third]]';
		const side = right(text, {}, { maxCardsPerSide: 2 });
		expect(side.cards.map(card => card.target.title)).toEqual(['Props', 'First']);
		expect(side.cards[0]!.anchors[0]!.kind).toBe('frontmatter');
		expect(side.overflow).toBe(2);
	});
});
