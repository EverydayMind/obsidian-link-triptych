export interface SourceFile {
	path: string;
	basename: string;
	extension: string;
	mtime: number;
}

export interface SourceReference {
	kind: 'link' | 'embed';
	link: string;
	original: string;
	displayText?: string;
	from: number;
	to: number;
	line: number;
}

export interface SourceFrontmatterReference {
	link: string;
	original: string;
	displayText?: string;
	key: string;
}

export interface SourceHeading {
	heading: string;
	level: number;
	from: number;
	to: number;
	line: number;
	endLine: number;
}

export interface SourceBlock {
	id: string;
	from: number;
	to: number;
	line: number;
	endLine: number;
}

export interface SourceSection {
	type: string;
	from: number;
	to: number;
	line: number;
	endLine: number;
}

export interface SourceListItem {
	from: number;
	to: number;
	line: number;
	endLine: number;
	parent: number;
}

export interface SourceCache {
	references: SourceReference[];
	frontmatterReferences: SourceFrontmatterReference[];
	headings: SourceHeading[];
	blocks: SourceBlock[];
	sections: SourceSection[];
	listItems: SourceListItem[];
}

/** Provides vault graph metadata and read-only access to note text. */
export interface GraphSource {
	file(path: string): SourceFile | null;
	resolve(linkpath: string, sourcePath: string): SourceFile | null;
	cache(path: string): SourceCache | null;
	linkpathOf(linktext: string): string;
	backlinkSourcePaths(targetPath: string): string[];
	read(path: string): Promise<string>;
	stripHeading(heading: string): string;
}

/** Extracts link parts using the graph source's interpretation of the path. */
export function cachedLinkParts(link: string, source: GraphSource): { linkpath: string; subpath: string } {
	const linkpath = source.linkpathOf(link);
	return { linkpath, subpath: link.slice(linkpath.length) };
}

/** Maps an indexed property value to its top-level property key. */
export function propertyKey(key: string): string {
	return key.split('.', 1)[0] ?? '';
}
