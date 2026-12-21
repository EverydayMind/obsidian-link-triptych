import { describe, expect, it, vi } from 'vitest';
import { buildLeftSide, centerStructureFromCache, centerStructureFromText, snippetBlockFor } from '../../src/model/backlinks';
import { DEFAULT_SETTINGS } from '../../src/settings/schema';
import { FakeSource } from './fakeSource';

const center = 'Center.md';
const document = '# Parent\n\n## Child\n\nblock start\nlast line ^some-id\n\n[[Center]]';

describe('backlink cards', () => {
	it('groups note, nested headings, and block links by their resolved anchor', () => {
		const source = new FakeSource({
			[center]: document,
			'Ref.md': '[[Center]] [[Center#Parent]] [[Center#Parent|again]] [[Center#Parent#Child]] [[Center#^some-id]]',
		});
		const cache = centerStructureFromCache(source.cache(center)!);
		const byCache = buildLeftSide(center, cache, source, DEFAULT_SETTINGS, false);
		const byText = buildLeftSide(center, centerStructureFromText(document), source, DEFAULT_SETTINGS, false);
		expect(byCache).toEqual(byText);
		expect(byText.cards.map(card => card.key)).toEqual([
			'left:Ref.md@title', 'left:Ref.md@h:0', 'left:Ref.md@h:10', 'left:Ref.md@b:some-id',
		]);
		expect(byText.cards.map(card => card.matchKey)).toEqual(Array<string>(4).fill('left:Ref.md'));
		expect(byText.cards[1]!.entries.map(entry => 'original' in entry && entry.original)).toEqual([
			'[[Center#Parent]]', '[[Center#Parent|again]]',
		]);
		expect(byText.cards[2]!.anchors[0]).toMatchObject({ kind: 'heading', from: 10, to: 18, line: 2 });
		expect(byText.cards[3]!.anchors[0]).toMatchObject({ kind: 'block', from: 20, line: 4 });
	});

	it('flags missing locations and marks only property-only cards as in properties', () => {
		const source = new FakeSource({
			[center]: document,
			'Missing.md': '[[Center#Gone]] [[Center]]',
			'Props.md': '---\nlinks:\n  - "[[Center#Parent|prop]]"\n---\n',
			'Mixed.md': '---\nrelated: "[[Center]]"\n---\n![[Center]]',
		});
		const propsCache = source.cache('Props.md')!;
		propsCache.frontmatterReferences[0]!.key = 'links.0';
		const liveCache = source.cache.bind(source);
		vi.spyOn(source, 'cache').mockImplementation(path => path === 'Props.md' ? propsCache : liveCache(path));
		const { cards } = buildLeftSide(center, centerStructureFromText(document), source, DEFAULT_SETTINGS, false);
		expect(cards.map(card => [card.key, card.locationNotFound, card.inProperties])).toEqual([
			['left:Missing.md@title', true, false],
			['left:Mixed.md@title', false, false],
			['left:Props.md@title', false, true],
		]);
		expect(cards[2]!.entries).toEqual([{
			sourcePath: 'Props.md', kind: 'frontmatter', original: '[[Center#Parent|prop]]', displayText: 'prop',
			key: 'links', from: -1, to: -1, line: -1,
		}]);
	});

	it('sorts both groups by their designated keys and uses paths to break ties', () => {
		const source = new FakeSource({ [center]: document });
		for (const [path, mtime] of [['Zebra.md', 3], ['b/Apple.md', 1], ['a/Apple.md', 1]] as const) {
			source.put(path, '[[Center]] [[Center#Child]]', mtime);
		}
		const structure = centerStructureFromText(document);
		const modified = buildLeftSide(center, structure, source, DEFAULT_SETTINGS, true);
		const name = buildLeftSide(center, structure, source, { ...DEFAULT_SETTINGS, backlinkSort: 'name' }, true);
		expect(modified.cards.map(card => card.target.path)).toEqual([
			'Zebra.md', 'a/Apple.md', 'b/Apple.md', 'Zebra.md', 'a/Apple.md', 'b/Apple.md',
		]);
		expect(name.cards.map(card => card.target.path)).toEqual([
			'a/Apple.md', 'b/Apple.md', 'Zebra.md', 'a/Apple.md', 'b/Apple.md', 'Zebra.md',
		]);
	});

	it('applies title collapse before the side cap and ignores a self source even if listed', () => {
		const source = new FakeSource({ [center]: document, 'A.md': '[[Center]] [[Center#Child]]', 'B.md': '[[Center]]' });
		vi.spyOn(source, 'backlinkSourcePaths').mockReturnValue(['A.md', 'B.md', center]);
		const settings = { ...DEFAULT_SETTINGS, titleGroupLimit: 1, maxCardsPerSide: 2 };
		const structure = centerStructureFromText(document);
		const collapsed = buildLeftSide(center, structure, source, settings, false);
		const expanded = buildLeftSide(center, structure, source, settings, true);
		expect(collapsed.cards.map(card => card.group)).toEqual(['title', 'positional']);
		expect(collapsed.hiddenTitleCount).toBe(1);
		expect(collapsed.overflow).toBe(0);
		expect(expanded.cards.map(card => card.target.path)).toEqual(['A.md', 'B.md']);
		expect(expanded.hiddenTitleCount).toBe(0);
		expect(expanded.overflow).toBe(1);
	});

	it('uses the innermost containing list item, then a section, then the raw span', () => {
		const cache = new FakeSource({ [center]: '' }).cache(center)!;
		cache.listItems = [
			{ from: 1, to: 80, line: 0, endLine: 8, parent: -1 },
			{ from: 20, to: 40, line: 2, endLine: 4, parent: 0 },
			{ from: 23, to: 31, line: 3, endLine: 3, parent: 2 },
		];
		cache.sections = [{ from: 1, to: 90, line: 0, endLine: 9, type: 'list' }];
		expect(snippetBlockFor(cache, { from: 25, to: 30, line: 3 })).toEqual({ from: 23, to: 31 });
		expect(snippetBlockFor(cache, { from: 81, to: 88, line: 9 })).toEqual({ from: 1, to: 90 });
		expect(snippetBlockFor(cache, { from: 95, to: 99, line: 10 })).toEqual({ from: 95, to: 99 });
	});
});
