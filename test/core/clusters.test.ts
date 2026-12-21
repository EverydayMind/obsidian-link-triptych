import { expect, it } from 'vitest';
import { clusterOccurrences, normalizeUnresolvedKey, type OccurrenceInput } from '../../src/core/clusters';

function occurrence(id: string, targetKey: string, from: number, line: number, subpath = ''): OccurrenceInput {
	return { id, targetKey, from, to: from + 4, line, subpath };
}

it('splits by distance from the first occurrence and numbers clusters per target', () => {
	const first = occurrence('a', 'Folder/one.md', 10, 10, '#heading');
	const atLimit = occurrence('b', 'Folder/one.md', 40, 40, '#heading');
	const next = occurrence('c', 'Folder/one.md', 41, 41, '#^block');
	const other = occurrence('d', 'two.md', 20, 20);
	const input = Object.freeze([next, atLimit, other, first]);
	const result = [
		{ key: 'Folder/one.md@a', targetKey: 'Folder/one.md', occurrences: [first, atLimit], index: 0, repeat: false, openSubpath: '#heading' },
		{ key: 'two.md@d', targetKey: 'two.md', occurrences: [other], index: 0, repeat: false, openSubpath: null },
		{ key: 'Folder/one.md@c', targetKey: 'Folder/one.md', occurrences: [next], index: 1, repeat: true, openSubpath: '#^block' },
	];
	expect(clusterOccurrences(input, 30)).toEqual(result);
	expect(clusterOccurrences([...input].reverse(), 30)).toEqual(result);
});

it('orders equal offsets by id and opens only a unanimous nonempty subpath', () => {
	const targets = [
		occurrence('b', 'with-empty', -1, 0, '#section'),
		occurrence('a', 'with-empty', -1, 0),
		occurrence('c', 'mixed', 15, 8, '#section'),
		occurrence('d', 'mixed', 20, 8, '#other'),
		occurrence('e', 'mixed', 25, 8, '#section'),
	];
	const actual = clusterOccurrences(targets, 30);
	expect(actual.map((cluster) => [cluster.key, cluster.openSubpath])).toEqual([
		['with-empty@a', null], ['mixed@c', null],
	]);
	expect(actual[0]?.occurrences.map(({ id }) => id)).toEqual(['a', 'b']);
	expect(clusterOccurrences([...targets].reverse(), 30)).toEqual(actual);
	expect(clusterOccurrences([], 30)).toEqual([]);
});

it('orders equal offsets by line before id so frontmatter distance stays forward-only', () => {
	const late = occurrence('a', 'target', -1, 50);
	const early = occurrence('b', 'target', -1, 1);
	const actual = clusterOccurrences([late, early], 30);
	expect(actual.map((cluster) => [cluster.key, cluster.occurrences.map(({ id }) => id), cluster.repeat])).toEqual([
		['target@b', ['b'], false], ['target@a', ['a'], true],
	]);
});

it.each([
	['  Folder\\Foo.Md ', 'folder/foo'],
	['Foo', 'foo'],
	['foo', 'foo'],
	['Foo.md', 'foo'],
	['가\\노트.MD', '가/노트'],
	['Foo.md.png', 'foo.md.png'],
	['   ', ''],
])('normalizes unresolved key %j to %j', (path, expected) => {
	expect(normalizeUnresolvedKey(path)).toBe(expected);
});
