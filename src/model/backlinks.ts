import { hueFor } from '../core/hue';
import { resolveSubpathInText, scanBlockIds, scanHeadings, type BlockIdInfo, type HeadingInfo } from '../core/subpath';
import type { LinkTriptychSettings } from '../settings/schema';
import { cachedLinkParts, propertyKey, type GraphSource, type SourceCache, type SourceFile } from './graphSource';
import type { BacklinkEntry, CardModel, CenterAnchor, SideModel } from './types';

export interface CenterStructure {
	headings: HeadingInfo[];
	blocks: BlockIdInfo[];
}

/** Translates indexed headings and blocks into the core subpath resolver's inputs. */
export function centerStructureFromCache(cache: SourceCache, lineStarts?: number[]): CenterStructure;
export function centerStructureFromCache(cache: SourceCache): CenterStructure {
	return {
		headings: cache.headings.map(({ heading, level, line, from, to }) => ({ text: heading, level, line, from, to })),
		blocks: cache.blocks.map(({ id, line, from }) => ({ id, line, blockStartLine: line, from })),
	};
}

/** Scans live editor text for heading and block anchor locations. */
export function centerStructureFromText(text: string): CenterStructure {
	return { headings: scanHeadings(text), blocks: scanBlockIds(text) };
}

const titleAnchor: CenterAnchor = { id: 'title', kind: 'title', from: 0, to: 0, line: 0, hidden: false };

function locateAnchor(subpath: string, structure: CenterStructure, source: GraphSource): CenterAnchor | null {
	if (!subpath) return titleAnchor;
	const target = resolveSubpathInText(subpath, structure.headings, structure.blocks, heading => source.stripHeading(heading));
	if (target?.kind === 'heading') {
		const { from, to, line } = target.heading;
		return { id: 'h:' + from, kind: 'heading', from, to, line, hidden: false };
	}
	if (target?.kind === 'block') {
		const { id, from, blockStartLine } = target.block;
		return { id: 'b:' + id, kind: 'block', from, to: from, line: blockStartLine, hidden: false };
	}
	return null;
}

function cardsFromSource(
	file: SourceFile,
	cache: SourceCache,
	centerPath: string,
	structure: CenterStructure,
	source: GraphSource,
): CardModel[] {
	const cards = new Map<string, CardModel>();
	const path = file.path;
	const target = { path, linkpath: path, title: file.basename, extension: file.extension, resolved: true };
	const refs = [
		...cache.frontmatterReferences.map(ref => ({
			...ref, kind: 'frontmatter' as const, key: propertyKey(ref.key), from: -1, to: -1, line: -1,
		})),
		...cache.references,
	];
	for (const { link, ...ref } of refs) {
		const { linkpath, subpath } = cachedLinkParts(link, source);
		if (!linkpath || linkpath.startsWith('|') || source.resolve(linkpath, path)?.path !== centerPath) continue;
		const located = locateAnchor(ref.kind === 'frontmatter' ? '' : subpath, structure, source);
		const anchor = located ?? titleAnchor;
		const { from, to, line, original, kind, displayText } = ref;
		const entry: BacklinkEntry = { sourcePath: path, from, to, line, original, kind };
		if (displayText !== undefined) entry.displayText = displayText;
		if (ref.kind === 'frontmatter') entry.key = ref.key;
		const card = cards.get(anchor.id);
		if (card) {
			card.entries.push(entry);
			card.locationNotFound ||= located === null;
			card.inProperties &&= ref.kind === 'frontmatter';
			continue;
		}
		cards.set(anchor.id, {
			key: 'left:' + path + '@' + anchor.id,
			matchKey: 'left:' + path,
			side: 'left',
			target,
			anchors: [{ ...anchor }],
			entries: [entry],
			repeat: false,
			group: anchor.kind === 'title' ? 'title' : 'positional',
			openSubpath: null,
			previewSubpath: null,
			hue: hueFor('r:' + path),
			locationNotFound: located === null,
			inProperties: ref.kind === 'frontmatter',
			mtime: file.mtime,
		});
	}
	return [...cards.values()];
}

/** Groups incoming references by source and central anchor, then applies the column limits. */
export function buildLeftSide(
	centerPath: string,
	structure: CenterStructure,
	source: GraphSource,
	settings: LinkTriptychSettings,
	titleGroupExpanded: boolean,
): SideModel {
	const titles: CardModel[] = [];
	const positioned: CardModel[] = [];
	for (const path of source.backlinkSourcePaths(centerPath)) {
		if (path === centerPath) continue;
		const file = source.file(path);
		const cache = file && source.cache(path);
		if (!file || !cache) continue;
		for (const card of cardsFromSource(file, cache, centerPath, structure, source)) {
			(card.group === 'title' ? titles : positioned).push(card);
		}
	}

	function compareSources(a: CardModel, b: CardModel): number {
		const order = settings.backlinkSort === 'modified' ? b.mtime - a.mtime : a.target.title.localeCompare(b.target.title);
		return order || Number(a.target.path! > b.target.path!) - Number(a.target.path! < b.target.path!);
	}
	titles.sort(compareSources);
	positioned.sort((a, b) => a.anchors[0]!.from - b.anchors[0]!.from || compareSources(a, b));
	const titleCount = titleGroupExpanded ? titles.length : Math.min(titles.length, settings.titleGroupLimit);
	const cards = [...titles.slice(0, titleCount), ...positioned];
	return {
		cards: cards.slice(0, settings.maxCardsPerSide),
		hiddenTitleCount: titles.length - titleCount,
		overflow: Math.max(0, cards.length - settings.maxCardsPerSide),
	};
}

function tightestSpan(
	spans: ReadonlyArray<{ from: number; to: number }>,
	ref: { from: number; to: number },
): { from: number; to: number } | undefined {
	let best: { from: number; to: number } | undefined;
	for (const span of spans) {
		if (span.from > ref.from || span.to < ref.to) continue;
		if (!best || span.to - span.from < best.to - best.from) best = span;
	}
	return best;
}

/** Chooses an enclosing list item or section, falling back to the reference span. */
export function snippetBlockFor(
	cache: SourceCache,
	ref: { from: number; to: number; line: number },
): { from: number; to: number } {
	const { from, to } = tightestSpan(cache.listItems, ref) ?? tightestSpan(cache.sections, ref) ?? ref;
	return { from, to };
}
