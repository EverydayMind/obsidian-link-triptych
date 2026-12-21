import { scanLinks, splitLinktext } from '../../src/core/linkScanner';
import { scanBlockIds, scanHeadings } from '../../src/core/subpath';
import type { GraphSource, SourceCache, SourceFile } from '../../src/model/graphSource';

/** An in-memory graph with deterministic lookup and scan-derived metadata. */
export class FakeSource implements GraphSource {
	readonly notes = new Map<string, { text: string; mtime: number }>();

	constructor(notes: Record<string, string> = {}) {
		for (const [path, text] of Object.entries(notes)) this.put(path, text);
	}

	/** Adds or updates a file and its modification time. */
	put(path: string, text: string, mtime = (this.notes.get(path)?.mtime ?? 0) + 1): void {
		this.notes.set(path, { text, mtime });
	}

	/** Returns synthetic file metadata. */
	file(path: string): SourceFile | null {
		const note = this.notes.get(path);
		if (!note) return null;
		const name = path.split('/').pop()!;
		const dot = name.lastIndexOf('.');
		return {
			path, basename: dot < 0 ? name : name.slice(0, dot), extension: dot < 0 ? '' : name.slice(dot + 1),
			mtime: note.mtime,
		};
	}

	/** Resolves paths and basenames with optional .md extensions. */
	resolve(linkpath: string): SourceFile | null {
		const normalize = (path: string) => path.replace(/\.md$/i, '').toLowerCase();
		const key = normalize(linkpath);
		const paths = [...this.notes.keys()].sort();
		const path = paths.find(candidate => normalize(candidate) === key)
			?? paths.find(candidate => normalize(candidate.split('/').pop()!) === key);
		return path === undefined ? null : this.file(path);
	}

	/** Builds a positioned cache using the core scanner. */
	cache(path: string): SourceCache | null {
		const note = this.notes.get(path);
		if (!note) return null;
		const { text } = note;
		const cache: SourceCache = {
			references: [],
			frontmatterReferences: [],
			headings: scanHeadings(text).map(({ text: heading, ...position }) => ({ heading, ...position, endLine: position.line })),
			blocks: scanBlockIds(text).map(({ id, from, line: endLine, blockStartLine }) => ({
				id, from, to: text.indexOf('^' + id, from) + id.length + 1, line: blockStartLine,
				endLine,
			})),
			sections: [],
			listItems: [],
		};
		for (const ref of scanLinks(text)) {
			const { from, to, line, linkpath, subpath, display, kind } = ref;
			const reference = { link: linkpath + subpath, original: text.slice(from, to), displayText: display };
			if (kind === 'frontmatter') {
				cache.frontmatterReferences.push({ ...reference, key: ref.frontmatterKey ?? '' });
			} else {
				cache.references.push({ ...reference, kind: kind.startsWith('embed-') ? 'embed' : 'link', from, to, line });
			}
		}
		return cache;
	}

	/** Splits synthetic link destinations at the first hash. */
	linkpathOf(linktext: string): string {
		return splitLinktext(linktext).linkpath;
	}

	/** Recalculates which notes have a resolved reference to the target. */
	backlinkSourcePaths(targetPath: string): string[] {
		return [...this.notes.keys()].sort().filter(path => {
			if (path === targetPath) return false;
			const cache = this.cache(path)!;
			return [...cache.references, ...cache.frontmatterReferences].some(ref =>
				this.resolve(this.linkpathOf(ref.link))?.path === targetPath);
		});
	}

	/** Reads a synthetic note or rejects when it is missing. */
	async read(path: string): Promise<string> {
		const note = this.notes.get(path);
		if (!note) throw new Error(`Missing synthetic file: ${path}`);
		return note.text;
	}

	/** Normalizes headings consistently for test matching. */
	stripHeading(heading: string): string {
		return heading.trim().toLowerCase();
	}
}
