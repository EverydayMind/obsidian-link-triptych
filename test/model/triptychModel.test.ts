import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TriptychModel, type ModelChange, type ModelTimers } from '../../src/model/triptychModel';
import type { SourceCache } from '../../src/model/graphSource';
import { DEFAULT_SETTINGS } from '../../src/settings/schema';
import { FakeSource } from './fakeSource';

const center = 'Center.md';
const indexed = '---\nrelated: "[[Property]]"\n---\n# Target\n[[Other]]';
const edited = 'Intro\n' + indexed.slice(indexed.indexOf('# Target')).replace('[[Other]]', '[[Live]]');
const timers: ModelTimers = {
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function deferredRead() {
	let resolve!: (text: string) => void;
	const promise = new Promise<string>(done => {
		resolve = done;
	});
	return { promise, resolve };
}

function fixture() {
	const source = new FakeSource({
		[center]: indexed,
		'Backlink.md': '[[Center#Target|a]]',
		'Title.md': '[[Center]]',
		'Other.md': '',
		'Property.md': '',
		'Live.md': '',
	});
	const model = new TriptychModel(source, DEFAULT_SETTINGS, timers);
	const changes: ModelChange[] = [];
	model.subscribe(change => changes.push(change));
	return { model, source, changes };
}

describe('TriptychModel reading data', () => {
	it('keeps uncapped, unresolved and self-link occurrences across settings and excludes embeds and properties', async () => {
		const text = '---\nrelated: "[[Property]]"\n---\n[[A|a]] [[B|b]] [[Missing]] [[Center]] ![[Embed]]';
		const source = new FakeSource({ [center]: text, 'A.md': '', 'B.md': '', 'Embed.md': '', 'Property.md': '' });
		const indexed = source.cache(center)!;
		indexed.references.reverse();
		indexed.sections = [{ type: 'paragraph', from: text.indexOf('[[A|a]]'), to: text.length, line: 3, endLine: 3 }];
		const readCache = source.cache.bind(source);
		vi.spyOn(source, 'cache').mockImplementation(path => path === center ? indexed : readCache(path));
		const settings = { ...DEFAULT_SETTINGS, maxCardsPerSide: 1, includeFrontmatterLinks: false, includeEmbeds: false, showUnresolved: false };
		const model = new TriptychModel(source, settings, timers);
		await model.setCenter(center, null);
		expect(model.readingText()).toBe(text);
		expect(model.snapshot()?.right.cards.map(card => card.target.linkpath)).toEqual(['A']);
		const links = model.readingLinks();
		expect(links).toEqual([
			{ id: '32:39', link: 'A', display: 'a', line: 3 },
			{ id: '40:47', link: 'B', display: 'b', line: 3 },
			{ id: '48:59', link: 'Missing', display: 'Missing', line: 3 },
			{ id: '60:70', link: 'Center', display: 'Center', line: 3 },
		]);
		model.updateSettings({ ...settings, maxCardsPerSide: 8, showUnresolved: true });
		expect(model.readingLinks()).toBe(links);
		expect(model.snapshot()?.right.cards.map(card => [card.target.linkpath, card.anchors[0]?.id])).toEqual([
			['A', '32:39'], ['B', '40:47'], ['Missing', '48:59'],
		]);
	});

	it('withholds unpaired opening text and scan text, then uses the changed event pair', async () => {
		const { model, source } = fixture();
		const indexed = source.cache(center)!;
		const read = vi.spyOn(source, 'read').mockResolvedValue('different file text');
		await model.setCenter(center, null);
		expect(model.snapshot()?.source).toBe('cache');
		expect(model.readingText()).toBeNull();
		expect(model.readingLinks()).toEqual([]);
		model.metadataChanged(center, 'changed data', indexed);
		expect(model.readingText()).toBe('changed data');
		const readCache = source.cache.bind(source);
		vi.spyOn(source, 'cache').mockImplementation(path => path === center ? null : readCache(path));
		read.mockResolvedValue('[[Other]]');
		await model.setCenter(center, null);
		expect(model.snapshot()?.source).toBe('scan');
		expect(model.readingText()).toBeNull();
		expect(model.readingLinks()).toEqual([]);
	});

	it('looks up the full Setext span and distinguishes blocks with the same start line by ID', async () => {
		const { model, source } = fixture();
		const cache: SourceCache = {
			...source.cache(center)!,
			headings: [{ from: 0, to: 10, line: 0, endLine: 1, heading: 'Setext', level: 2 }],
			blocks: [{ from: 21, to: 30, line: 10, endLine: 10, id: 'a' },
				{ from: 21, to: 47, line: 10, endLine: 12, id: 'b' }],
		};
		await model.setCenter(center, null);
		model.metadataChanged(center, 'Setext\n---', cache);
		expect(model.readingHeading(0)).toEqual({ heading: 'Setext', line: 0, endLine: 1 });
		expect(model.readingHeading(1)).toBeNull();
		expect(model.readingBlock('a')).toEqual({ line: 10, endLine: 10 });
		expect(model.readingBlock('b')).toEqual({ line: 10, endLine: 12 });
		expect(model.readingBlock('c')).toBeNull();
	});
});

describe('TriptychModel', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('publishes replacement text immediately and cancels a pending scan', async () => {
		const { model, changes } = fixture();
		await model.setCenter(center, indexed);
		model.editorChanged('[[Discarded]]');
		model.editorReplaced(edited);
		expect(changes).toHaveLength(2);
		expect(model.snapshot()?.right.cards.map(card => card.target.path)).toEqual(['Live.md']);
		expect(vi.getTimerCount()).toBe(0);
		vi.runAllTimers();
		expect(changes).toHaveLength(2);
		model.editorReplaced(edited);
		expect(changes).toHaveLength(2);
	});

	it('uses replacement text received while the center is being read', async () => {
		const { model, source, changes } = fixture();
		const read = deferredRead();
		vi.spyOn(source, 'read').mockReturnValue(read.promise);
		const opening = model.setCenter(center, null);
		model.editorReplaced(edited);
		expect(changes).toHaveLength(0);
		read.resolve(indexed);
		await opening;
		expect(changes).toHaveLength(1);
		expect(model.snapshot()?.source).toBe('scan');
		expect(model.snapshot()?.right.cards.map(card => card.target.path)).toEqual(['Live.md']);
	});

	it('publishes one initial cache snapshot and debounces both columns before returning to cache on undo', async () => {
		const { model, changes } = fixture();
		await model.setCenter(center, indexed);
		expect(changes).toHaveLength(1);
		expect(changes[0]).toMatchObject({ leftChanged: true, rightChanged: true, snapshot: { source: 'cache', revision: 1 } });
		expect(model.snapshot()!.right.cards.map(card => card.target.path)).toEqual(['Property.md', 'Other.md']);
		model.editorChanged('[[Discarded]]');
		vi.advanceTimersByTime(299);
		model.editorChanged(edited);
		vi.advanceTimersByTime(299);
		expect(changes).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(changes).toHaveLength(2);
		expect(changes[1]).toMatchObject({ leftChanged: true, rightChanged: true, snapshot: { source: 'scan', revision: 2 } });
		expect(model.snapshot()!.right.cards.map(card => card.target.path)).toEqual(['Live.md']);
		expect(model.snapshot()!.left.cards[1]!.anchors[0]!.from).toBe(6);
		model.editorChanged(indexed);
		vi.advanceTimersByTime(300);
		expect(changes).toHaveLength(3);
		expect(model.snapshot()!.source).toBe('cache');
		expect(model.snapshot()!.right).toEqual(changes[0]!.snapshot.right);
	});

	it('uses the cache from the center event and publishes a cache transition even for equal cards', async () => {
		const { model, changes } = fixture();
		await model.setCenter(center, indexed);
		model.editorChanged(edited);
		vi.advanceTimersByTime(300);
		const saved = new FakeSource({ [center]: edited }).cache(center)!;
		model.metadataChanged(center, edited, saved);
		expect(changes).toHaveLength(3);
		expect(changes[2]).toMatchObject({
			leftChanged: false, rightChanged: false, previewPaths: [], snapshot: { source: 'cache', revision: 3 },
		});
		model.metadataChanged(center, edited, saved);
		expect(changes).toHaveLength(3);
	});

	it('refreshes only the known source side and detects equal-length entry edits in the event cache', async () => {
		const { model, changes, source } = fixture();
		await model.setCenter(center, null);
		const changed = '[[Center#Target|b]]';
		const cache = new FakeSource({ 'Backlink.md': changed }).cache('Backlink.md')!;
		model.metadataChanged('Backlink.md', changed, cache);
		expect(changes).toHaveLength(2);
		expect(changes[1]).toMatchObject({ leftChanged: true, rightChanged: false, previewPaths: [] });
		expect(changes[1]!.snapshot.left.cards[1]!.entries[0]).toMatchObject({ original: changed, displayText: 'b' });
		expect(changes[1]!.snapshot.right).toBe(changes[0]!.snapshot.right);
		expect(source.cache('Backlink.md')!.references[0]!.original).toBe('[[Center#Target|a]]');
		model.resolved();
		expect(changes).toHaveLength(2);
	});

	it('emits a preview-only change for current targets and ignores unrelated metadata', async () => {
		const { model, changes, source } = fixture();
		await model.setCenter(center, null);
		model.metadataChanged('Unrelated.md', '', source.cache('Other.md')!);
		expect(changes).toHaveLength(1);
		model.metadataChanged('Other.md', 'updated', source.cache('Other.md')!);
		expect(changes).toHaveLength(2);
		expect(changes[1]).toMatchObject({ leftChanged: false, rightChanged: false, previewPaths: ['Other.md'] });
		expect(changes[1]!.snapshot.left).toBe(changes[0]!.snapshot.left);
		expect(changes[1]!.snapshot.right).toBe(changes[0]!.snapshot.right);
	});

	it('signals both roles when an edited note is a known source and a current preview target', async () => {
		const { model, changes, source } = fixture();
		source.put('Other.md', '[[Center|a]]');
		await model.setCenter(center, null);
		source.put('Other.md', '[[Center|b]]');
		model.metadataChanged('Other.md', '[[Center|b]]', source.cache('Other.md')!);
		expect(changes).toHaveLength(2);
		expect(changes[1]).toMatchObject({ leftChanged: true, rightChanged: false, previewPaths: ['Other.md'] });
	});

	it('updates the source set on resolved and ignores a second unchanged notification', async () => {
		const { model, changes, source } = fixture();
		await model.setCenter(center, null);
		source.put('New Source.md', '[[Center]]');
		model.metadataChanged('New Source.md', '[[Center]]', source.cache('New Source.md')!);
		expect(changes).toHaveLength(1);
		model.resolved();
		expect(changes).toHaveLength(2);
		expect(changes[1]).toMatchObject({ leftChanged: true, rightChanged: false, previewPaths: [] });
		expect(changes[1]!.snapshot.left.cards.map(card => card.target.path)).toEqual(['New Source.md', 'Title.md', 'Backlink.md']);
		model.resolved();
		expect(changes).toHaveLength(2);
	});

	it('drops the previous note when the cache lookup of a new center fails', async () => {
		const { model, changes, source } = fixture();
		source.notes.delete('Other.md');
		await model.setCenter(center, null);
		expect(model.snapshot()!.right.cards.map(card => card.target.linkpath)).toContain('Other');
		const cache = source.cache.bind(source);
		vi.spyOn(source, 'cache').mockImplementation(path => {
			if (path === 'Broken.md') throw new Error('cache');
			return cache(path);
		});
		await expect(model.setCenter('Broken.md', null)).rejects.toThrow('cache');
		expect(model.snapshot()).toBeNull();
		source.put('Other.md', '');
		model.vaultChanged('create', 'Other.md');
		model.metadataChanged('Title.md', '[[Center]]', source.cache('Title.md')!);
		expect(changes).toHaveLength(1);
		expect(model.snapshot()).toBeNull();
	});

	it('re-resolves outgoing links on create and delete and ignores center delete or rename', async () => {
		const { model, changes, source } = fixture();
		source.notes.delete('Other.md');
		await model.setCenter(center, null);
		expect(model.snapshot()!.right.cards[1]!.target.resolved).toBe(false);
		source.put('Other.md', '');
		model.vaultChanged('create', 'Other.md');
		expect(changes[1]).toMatchObject({ leftChanged: false, rightChanged: true });
		expect(model.snapshot()!.right.cards[1]!.target.path).toBe('Other.md');
		source.notes.delete('Other.md');
		model.vaultChanged('rename', 'Elsewhere.md', 'Other.md');
		expect(model.snapshot()!.right.cards[1]!.target.resolved).toBe(false);
		model.vaultChanged('delete', center);
		model.vaultChanged('rename', 'Renamed.md', center);
		expect(changes).toHaveLength(3);
	});

	it('maps position endpoints, hides touched and deleted anchors, and preserves synthetic anchors', async () => {
		const { model, changes } = fixture();
		await model.setCenter(center, indexed);
		const initial = model.snapshot()!;
		const body = initial.right.cards[1]!.anchors[0]!;
		const heading = initial.left.cards[1]!.anchors[0]!;
		const map = vi.fn((pos: number) => pos + 2);
		model.mapAnchors(map, () => false);
		expect(map.mock.calls).toEqual([[heading.from, 1], [heading.to, -1], [body.from, 1], [body.to, -1]]);
		expect(changes[1]).toMatchObject({ leftChanged: true, rightChanged: true });
		const moved = model.snapshot()!;
		expect(moved.left.cards[0]!.anchors[0]).toBe(initial.left.cards[0]!.anchors[0]);
		expect(moved.right.cards[0]!.anchors[0]).toBe(initial.right.cards[0]!.anchors[0]);
		expect(moved.left.cards[1]!.anchors[0]).toMatchObject({ from: heading.from + 2, to: heading.to + 2, hidden: false });
		expect(moved.right.cards[1]!.anchors[0]).toMatchObject({ from: body.from + 2, to: body.to + 2, hidden: false });
		model.mapAnchors(pos => pos === body.from + 2 ? null : pos, from => from === heading.from + 2);
		expect(changes[2]).toMatchObject({ leftChanged: true, rightChanged: true });
		expect(model.snapshot()!.left.cards[1]!.anchors[0]!.hidden).toBe(true);
		expect(model.snapshot()!.right.cards[1]!.anchors[0]!.hidden).toBe(true);
		model.mapAnchors(pos => pos, () => false);
		expect(changes).toHaveLength(3);
		model.editorChanged(indexed);
		vi.advanceTimersByTime(300);
		expect(model.snapshot()!.left.cards[1]!.anchors[0]).toEqual(heading);
		expect(model.snapshot()!.right.cards[1]!.anchors[0]).toEqual(body);
		expect(body.hidden).toBe(false);
	});

	it('preserves active mapped anchors when a graph event lands during the debounce', async () => {
		const { model, source } = fixture();
		await model.setCenter(center, indexed);
		const before = model.snapshot()!.right.cards[1]!.anchors[0]!;
		model.mapAnchors(pos => pos + 2, () => false);
		model.editorChanged(indexed + ' later');
		source.notes.delete('Other.md');
		model.vaultChanged('delete', 'Other.md');
		expect(model.snapshot()!.right.cards[1]!.anchors[0]!.from).toBe(before.from + 2);
		expect(model.snapshot()!.right.cards[1]!.target.resolved).toBe(false);
	});

	it('applies settings and title expansion, suppressing unchanged updates', async () => {
		const { model, source, changes } = fixture();
		source.put('Second Title.md', '[[Center]]');
		await model.setCenter(center, null);
		model.updateSettings({ ...DEFAULT_SETTINGS, titleGroupLimit: 1, includeFrontmatterLinks: false });
		expect(changes[1]).toMatchObject({ leftChanged: true, rightChanged: true });
		expect(changes[1]!.snapshot.left.hiddenTitleCount).toBe(1);
		expect(changes[1]!.snapshot.right.cards.map(card => card.target.path)).toEqual(['Other.md']);
		model.setTitleGroupExpanded(true);
		expect(changes[2]).toMatchObject({ leftChanged: true, rightChanged: false });
		expect(changes[2]!.snapshot.left.hiddenTitleCount).toBe(0);
		model.setTitleGroupExpanded(true);
		expect(changes).toHaveLength(3);
	});

	it('collapses an expanded title group when the center changes, not when it is reopened', async () => {
		const { model, source } = fixture();
		source.put('Second Title.md', '[[Center]]');
		source.put('Next.md', '');
		source.put('Next Title A.md', '[[Next]]');
		source.put('Next Title B.md', '[[Next]]');
		model.updateSettings({ ...DEFAULT_SETTINGS, titleGroupLimit: 1 });
		await model.setCenter(center, null);
		model.setTitleGroupExpanded(true);
		await model.setCenter(center, null);
		expect(model.snapshot()!.left.hiddenTitleCount).toBe(0);
		await model.setCenter('Next.md', null);
		expect(model.snapshot()!.left.hiddenTitleCount).toBe(1);
	});

	it('scans available text if the center has no cache and no editor', async () => {
		const { model, source } = fixture();
		const cache = source.cache.bind(source);
		vi.spyOn(source, 'cache').mockImplementation(path => path === center ? null : cache(path));
		await model.setCenter(center, null);
		expect(model.snapshot()!.source).toBe('scan');
		expect(model.snapshot()!.right.cards.map(card => card.target.path)).toEqual(['Property.md', 'Other.md']);
	});

	it('ignores stale initial reads and uses newer metadata received before initialization', async () => {
		const { model, source, changes } = fixture();
		const oldRead = deferredRead();
		const newRead = deferredRead();
		source.put('New.md', '[[Live]]');
		vi.spyOn(source, 'read').mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
		const first = model.setCenter(center, indexed);
		const second = model.setCenter('New.md', '[[Other]]');
		source.put('New.md', '[[Other]]');
		model.metadataChanged('New.md', '[[Other]]', source.cache('New.md')!);
		newRead.resolve('[[Live]]');
		await second;
		oldRead.resolve(indexed);
		await first;
		expect(changes).toHaveLength(1);
		expect(model.snapshot()).toMatchObject({ centerPath: 'New.md', source: 'cache', revision: 1 });
		expect(model.snapshot()!.right.cards.map(card => card.target.path)).toEqual(['Other.md']);
	});

	it('cancels timers and ignores late reads and calls after disposal', async () => {
		const { model, source, changes } = fixture();
		await model.setCenter(center, indexed);
		model.editorChanged(edited);
		const pending = deferredRead();
		const read = vi.spyOn(source, 'read').mockReturnValue(pending.promise);
		const opening = model.setCenter(center, edited);
		model.dispose();
		pending.resolve(indexed);
		await opening;
		await model.setCenter(center, indexed);
		model.metadataChanged(center, indexed, source.cache(center)!);
		model.editorChanged(indexed);
		model.resolved();
		model.vaultChanged('create', 'Another.md');
		model.updateSettings({ ...DEFAULT_SETTINGS, titleGroupLimit: 2 });
		model.setTitleGroupExpanded(true);
		model.mapAnchors(pos => pos + 1, () => true);
		vi.advanceTimersByTime(300);
		expect(read).toHaveBeenCalledTimes(1);
		expect(changes).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0);
		expect(model.snapshot()).toBeNull();
	});
});
