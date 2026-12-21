import { describe, expect, it, vi } from 'vitest';
import { TFile, type App, type CachedMetadata, type Pos } from 'obsidian';
import { ObsidianGraphSource, toSourceCache } from '../../src/model/obsidianGraphSource';

function pos(from: number, to: number, line: number, endLine = line): Pos {
	return { start: { offset: from, line, col: 0 }, end: { offset: to, line: endLine, col: 0 } };
}

describe('ObsidianGraphSource', () => {
	it('uses empty arrays for missing metadata fields', () => {
		expect(toSourceCache({})).toEqual({
			references: [], frontmatterReferences: [], headings: [], blocks: [], sections: [], listItems: [],
		});
	});

	it('sorts body references and copies positioned and property metadata', () => {
		const cache: CachedMetadata = {
			links: [{ link: 'B', original: '[[B]]', position: pos(32, 37, 6) }],
			embeds: [{ link: 'A.png', original: '![[A.png]]', position: pos(19, 29, 5) }],
			frontmatterLinks: [{ link: 'P', original: '[[P]]', displayText: 'P', key: 'links.0' }],
			headings: [{ heading: 'Heading', level: 2, position: pos(8, 18, 3, 4) }],
			blocks: { indexed: { id: 'block', position: pos(19, 37, 5, 6) } },
			sections: [{ type: 'list', position: pos(19, 37, 5, 6) }],
			listItems: [{ parent: -5, position: pos(19, 37, 5, 6) }],
		};
		expect(toSourceCache(cache)).toEqual({
			references: [
				{ kind: 'embed', link: 'A.png', original: '![[A.png]]', from: 19, to: 29, line: 5 },
				{ kind: 'link', link: 'B', original: '[[B]]', from: 32, to: 37, line: 6 },
			],
			frontmatterReferences: [{ link: 'P', original: '[[P]]', displayText: 'P', key: 'links.0' }],
			headings: [{ heading: 'Heading', level: 2, from: 8, to: 18, line: 3, endLine: 4 }],
			blocks: [{ id: 'block', from: 19, to: 37, line: 5, endLine: 6 }],
			sections: [{ type: 'list', from: 19, to: 37, line: 5, endLine: 6 }],
			listItems: [{ parent: -5, from: 19, to: 37, line: 5, endLine: 6 }],
		});
	});

	it('returns only sorted non-self sources with positive link counts', () => {
		const app = {
			metadataCache: {
				resolvedLinks: {
					'Z.md': { 'Center.md': 2 }, 'B.md': { 'Center.md': 0 }, 'Center.md': { 'Center.md': 1 },
					'A.md': { 'Center.md': 1 }, 'C.md': { 'Other.md': 5 },
				},
			},
		} as unknown as App;
		expect(new ObsidianGraphSource(app).backlinkSourcePaths('Center.md')).toEqual(['A.md', 'Z.md']);
	});

	it('filters folders and reads only through cachedRead', async () => {
		const file = Object.assign(Reflect.construct(TFile, ['Notes/Example.md']) as TFile, { stat: { mtime: 12 } });
		const folder = { path: 'Notes' };
		const lookup = vi.fn((path: string) => path === file.path ? file : folder);
		const cachedRead = vi.fn(async () => 'example');
		const resolve = vi.fn(() => file);
		const app = {
			vault: { getAbstractFileByPath: lookup, cachedRead },
			metadataCache: { getFirstLinkpathDest: resolve, getFileCache: () => ({}) },
		} as unknown as App;
		const source = new ObsidianGraphSource(app);
		const expected = { path: 'Notes/Example.md', basename: 'Example', extension: 'md', mtime: 12 };
		expect(source.file(file.path)).toEqual(expected);
		expect(source.resolve('Example', 'Center.md')).toEqual(expected);
		expect(resolve).toHaveBeenCalledWith('Example', 'Center.md');
		expect(source.file('Notes')).toBeNull();
		expect(source.cache('Notes')).toBeNull();
		expect(source.cache(file.path)).toEqual(toSourceCache({}));
		expect(source.linkpathOf('Example#Heading')).toBe('Example');
		expect(source.stripHeading(' Heading ')).toBe('heading');
		await expect(source.read(file.path)).resolves.toBe('example');
		await expect(source.read('Notes')).rejects.toThrow('File not found');
		expect(cachedRead.mock.calls).toEqual([[file]]);
	});
});
