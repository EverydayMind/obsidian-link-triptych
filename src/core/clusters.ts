export interface OccurrenceInput {
	id: string;
	targetKey: string;
	from: number;
	to: number;
	line: number;
	subpath: string;
}

export interface Cluster {
	key: string;
	targetKey: string;
	occurrences: OccurrenceInput[];
	index: number;
	repeat: boolean;
	openSubpath: string | null;
}

function compareOccurrences(a: OccurrenceInput, b: OccurrenceInput): number {
	if (a.from !== b.from) return a.from - b.from;
	// Frontmatter occurrences share from = -1, so their line keeps distance checks forward-only.
	if (a.line !== b.line) return a.line - b.line;
	if (a.id !== b.id) return a.id < b.id ? -1 : 1;
	return a.targetKey < b.targetKey ? -1 : Number(a.targetKey > b.targetKey);
}

export function clusterOccurrences(occurrences: readonly OccurrenceInput[], repeatDistanceLines: number): Cluster[] {
	const clusters: Cluster[] = [];
	const latest = new Map<string, { cluster: Cluster; firstLine: number }>();
	for (const occurrence of [...occurrences].sort(compareOccurrences)) {
		const { targetKey, id, line, subpath } = occurrence;
		const current = latest.get(targetKey);
		if (current && line - current.firstLine <= repeatDistanceLines) {
			current.cluster.occurrences.push(occurrence);
			if (current.cluster.openSubpath !== subpath) current.cluster.openSubpath = null;
			continue;
		}

		const index = current ? current.cluster.index + 1 : 0;
		const cluster: Cluster = {
			key: targetKey + '@' + id,
			targetKey,
			occurrences: [occurrence],
			index,
			repeat: index > 0,
			openSubpath: subpath || null,
		};
		clusters.push(cluster);
		latest.set(targetKey, { cluster, firstLine: line });
	}
	return clusters;
}

export function normalizeUnresolvedKey(linkpath: string): string {
	return linkpath.trim().replaceAll('\\', '/').replace(/\.md$/i, '').toLowerCase();
}
