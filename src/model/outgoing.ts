import { clusterOccurrences, normalizeUnresolvedKey, type OccurrenceInput } from '../core/clusters';
import { hueFor } from '../core/hue';
import { scanLinks } from '../core/linkScanner';
import type { LinkTriptychSettings } from '../settings/schema';
import { cachedLinkParts, propertyKey, type GraphSource, type SourceCache } from './graphSource';
import type { CardTarget, SideModel } from './types';

export interface OutgoingRef {
	id: string;
	kind: 'link' | 'embed' | 'frontmatter';
	from: number;
	to: number;
	line: number;
	linkpath: string;
	subpath: string;
	display: string;
	key?: string;
}

function propertyRef(
	ref: Pick<OutgoingRef, 'linkpath' | 'subpath' | 'display'>,
	key: string,
	counts: Map<string, number>,
): OutgoingRef {
	const index = counts.get(key) ?? 0;
	counts.set(key, index + 1);
	return { ...ref, kind: 'frontmatter', id: 'fm:' + key + ':' + index, key, from: -1, to: -1, line: -1 };
}

function hasExternalTarget(ref: Pick<OutgoingRef, 'linkpath'>): boolean {
	return ref.linkpath !== '' && !ref.linkpath.startsWith('|');
}

/** Converts indexed references into the same shape used for live scans. */
export function outgoingFromCache(cache: SourceCache, source: GraphSource): OutgoingRef[] {
	const counts = new Map<string, number>();
	const properties: OutgoingRef[] = [];
	for (const { link, displayText, key } of cache.frontmatterReferences) {
		const parts = cachedLinkParts(link, source);
		if (hasExternalTarget(parts)) properties.push(propertyRef({ ...parts, display: displayText ?? link }, propertyKey(key), counts));
	}
	const body = cache.references.map(({ kind, from, to, line, link, displayText }) => ({
		kind, from, to, line, id: from + ':' + to, ...cachedLinkParts(link, source), display: displayText ?? link,
	}));
	return [...properties, ...body].filter(hasExternalTarget);
}

/** Scans live editor text and assigns stable IDs to body and property references. */
export function outgoingFromScan(text: string): OutgoingRef[] {
	const counts = new Map<string, number>();
	return scanLinks(text).filter(hasExternalTarget).map(link => {
		const { kind, from, to, line, linkpath, subpath, display } = link;
		if (kind === 'frontmatter') {
			return propertyRef({ linkpath, subpath, display }, propertyKey(link.frontmatterKey ?? ''), counts);
		}
		return {
			kind: kind === 'embed-markdown' || kind === 'embed-wikilink' ? 'embed' : 'link',
			id: from + ':' + to, from, to, line, linkpath, subpath, display,
		} satisfies OutgoingRef;
	});
}

/** Resolves and clusters outgoing references into the ordered right column. */
export function buildRightSide(
	refs: OutgoingRef[],
	centerPath: string,
	source: GraphSource,
	settings: LinkTriptychSettings,
): SideModel {
	const occurrences: OccurrenceInput[] = [];
	const byId = new Map<string, OutgoingRef>();
	const targets = new Map<string, { target: CardTarget; mtime: number }>();
	for (const ref of refs) {
		if (!hasExternalTarget(ref)) continue;
		if (ref.kind === 'embed' && !settings.includeEmbeds) continue;
		if (ref.kind === 'frontmatter' && !settings.includeFrontmatterLinks) continue;
		const file = source.resolve(ref.linkpath, centerPath);
		if (file?.path === centerPath || (!file && !settings.showUnresolved)) continue;
		const targetKey = file ? 'r:' + file.path : 'u:' + normalizeUnresolvedKey(ref.linkpath);
		occurrences.push({ id: ref.id, targetKey, from: ref.from, to: ref.to, line: ref.line, subpath: ref.subpath });
		byId.set(ref.id, ref);
		if (!targets.has(targetKey)) {
			const target: CardTarget = {
				path: file?.path ?? null,
				linkpath: ref.linkpath,
				title: file?.basename ?? ref.linkpath.split(/[\\/]/).pop()!.replace(/\.md$/i, ''),
				extension: file?.extension ?? '',
				resolved: file !== null,
			};
			targets.set(targetKey, { target, mtime: file?.mtime ?? 0 });
		}
	}

	const clusters = clusterOccurrences(occurrences, settings.repeatDistanceLines);
	return {
		cards: clusters.slice(0, settings.maxCardsPerSide).map(cluster => {
			const refs = cluster.occurrences.map(({ id }) => byId.get(id)!);
			return {
				...targets.get(cluster.targetKey)!,
				key: 'right:' + cluster.key,
				matchKey: 'right:' + cluster.targetKey,
				side: 'right',
				anchors: refs.map(({ id, kind, from, to, line }) => ({
					id, kind: kind === 'frontmatter' ? 'frontmatter' : 'outgoing', from, to, line, hidden: false,
				})),
				entries: refs.map(({ id, display, line, subpath, kind, key }) => ({
					anchorId: id, display, line, subpath, kind, ...(key === undefined ? {} : { key }),
				})),
				repeat: cluster.repeat,
				group: 'positional',
				openSubpath: cluster.openSubpath,
				previewSubpath: cluster.openSubpath,
				hue: hueFor(cluster.targetKey),
				locationNotFound: false,
				inProperties: refs.every(ref => ref.kind === 'frontmatter'),
			};
		}),
		hiddenTitleCount: 0,
		overflow: Math.max(0, clusters.length - settings.maxCardsPerSide),
	};
}
