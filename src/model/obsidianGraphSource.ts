import { getLinkpath, stripHeading, TFile, type App, type CachedMetadata, type Pos } from 'obsidian';
import type { GraphSource, SourceCache, SourceFile, SourceReference } from './graphSource';

function bounds(position: Pos): { from: number; to: number; line: number } {
	return { from: position.start.offset, to: position.end.offset, line: position.start.line };
}

/** Copies Obsidian metadata into the graph source's offset-based representation. */
export function toSourceCache(cache: CachedMetadata): SourceCache {
	const references: SourceReference[] = [
		...(cache.links ?? []).map(({ position, link, original, displayText }) => ({
			kind: 'link' as const, link, original, displayText, ...bounds(position),
		})),
		...(cache.embeds ?? []).map(({ position, link, original, displayText }) => ({
			kind: 'embed' as const, link, original, displayText, ...bounds(position),
		})),
	];
	references.sort((a, b) => a.from - b.from);
	return {
		references,
		frontmatterReferences: (cache.frontmatterLinks ?? []).map(({ link, original, displayText, key }) => ({
			link, original, displayText, key,
		})),
		headings: (cache.headings ?? []).map(({ heading, level, position }) => ({
			heading, level, ...bounds(position), endLine: position.end.line,
		})),
		blocks: Object.values(cache.blocks ?? {}).map(({ id, position }) => ({
			id, ...bounds(position), endLine: position.end.line,
		})),
		sections: (cache.sections ?? []).map(({ type, position }) => ({
			type, ...bounds(position), endLine: position.end.line,
		})),
		listItems: (cache.listItems ?? []).map(({ parent, position }) => ({
			parent, ...bounds(position), endLine: position.end.line,
		})),
	};
}

function toSourceFile(file: TFile): SourceFile {
	return { path: file.path, basename: file.basename, extension: file.extension, mtime: file.stat.mtime };
}

/** Adapts the public Obsidian vault and metadata APIs to the model. */
export class ObsidianGraphSource implements GraphSource {
	constructor(private readonly app: App) {}

	private vaultFile(path: string): TFile | null {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? file : null;
	}

	/** Looks up an existing vault file by its full path. */
	file(path: string): SourceFile | null {
		const file = this.vaultFile(path);
		return file ? toSourceFile(file) : null;
	}

	/** Resolves a link path relative to its source note. */
	resolve(linkpath: string, sourcePath: string): SourceFile | null {
		const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		return file instanceof TFile ? toSourceFile(file) : null;
	}

	/** Returns normalized metadata for an indexed file. */
	cache(path: string): SourceCache | null {
		const file = this.vaultFile(path);
		const cache = file && this.app.metadataCache.getFileCache(file);
		return cache ? toSourceCache(cache) : null;
	}

	/** Extracts the file path from indexed link text. */
	linkpathOf(linktext: string): string {
		return getLinkpath(linktext);
	}

	/** Returns the sorted paths of files with indexed links to the target. */
	backlinkSourcePaths(targetPath: string): string[] {
		const paths: string[] = [];
		const links = this.app.metadataCache.resolvedLinks;
		for (const path in links) {
			if (path === targetPath || !Object.hasOwn(links, path)) continue;
			if ((links[path]?.[targetPath] ?? 0) > 0) paths.push(path);
		}
		return paths.sort();
	}

	/** Reads file text through Obsidian's cached read API. */
	async read(path: string): Promise<string> {
		const file = this.vaultFile(path);
		if (!file) throw new Error(`File not found: ${path}`);
		return this.app.vault.cachedRead(file);
	}

	/** Normalizes a heading as Obsidian does for link matching. */
	stripHeading(heading: string): string {
		return stripHeading(heading);
	}
}
