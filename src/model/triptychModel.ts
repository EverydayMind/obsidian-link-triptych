import { cacheConsistent } from '../core/readingAnchors';
import type { LinkTriptychSettings } from '../settings/schema';
import { buildLeftSide, centerStructureFromCache, centerStructureFromText, type CenterStructure } from './backlinks';
import type { GraphSource, SourceCache } from './graphSource';
import { buildRightSide, outgoingFromCache, outgoingFromScan, type OutgoingRef } from './outgoing';
import type { CenterAnchor, SideModel, TriptychSnapshot } from './types';

export interface ModelTimers {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

export interface ModelChange {
	snapshot: TriptychSnapshot;
	leftChanged: boolean;
	rightChanged: boolean;
	previewPaths: string[];
}

interface ParsedCenter {
	structure: CenterStructure;
	refs: OutgoingRef[];
	source: TriptychSnapshot['source'];
	reading: {
		cache: SourceCache;
		text: string | null;
		links: readonly ReadingLink[];
	} | null;
}

interface ReadingLink {
	id: string;
	link: string;
	display: string | null;
	line: number;
}

const noReadingLinks: readonly ReadingLink[] = [];

function sameSide(a: SideModel | undefined, b: SideModel): boolean {
	return a === b || (a !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

function replaceAnchors(side: SideModel, replace: (anchor: CenterAnchor) => CenterAnchor): SideModel {
	let changed = false;
	const cards = side.cards.map(card => {
		const anchors = card.anchors.map(replace);
		if (anchors.every((anchor, index) => anchor === card.anchors[index])) return card;
		changed = true;
		return { ...card, anchors };
	});
	return changed ? { ...side, cards } : side;
}

/** Owns one tab's card snapshot and coordinates edits and graph invalidation. */
export class TriptychModel {
	private readonly listeners = new Set<(change: ModelChange) => void>();
	private readonly scanDebounceMs: number;
	private readonly backlinkSource: GraphSource;
	private readonly sourceCaches = new Map<string, SourceCache>();
	private readonly mappedLeft = new Map<string, CenterAnchor>();
	private readonly mappedRight = new Map<string, CenterAnchor>();
	private centerPath: string | null = null;
	private indexedText: string | null = null;
	private indexedTextMatchesCache = false;
	private editorText: string | null = null;
	private centerCache: SourceCache | null = null;
	private knownSources = new Set<string>();
	private knownSourceChanged = false;
	private parsed: ParsedCenter | null = null;
	private current: TriptychSnapshot | null = null;
	private revision = 0;
	private centerVersion = 0;
	private editVersion = 0;
	private timer: { handle: unknown } | null = null;
	private titleGroupExpanded = false;
	private disposed = false;

	constructor(
		private readonly source: GraphSource,
		private settings: LinkTriptychSettings,
		private readonly timers: ModelTimers,
		options?: { scanDebounceMs?: number },
	) {
		this.scanDebounceMs = options?.scanDebounceMs ?? 300;
		this.backlinkSource = {
			file: path => source.file(path),
			resolve: (linkpath, path) => source.resolve(linkpath, path),
			cache: path => this.sourceCaches.get(path) ?? source.cache(path),
			linkpathOf: linktext => source.linkpathOf(linktext),
			backlinkSourcePaths: () => [...this.knownSources],
			read: path => source.read(path),
			stripHeading: heading => source.stripHeading(heading),
		};
	}

	/** Reads the last indexed text and initializes both columns for the requested center. */
	async setCenter(path: string, editorText: string | null): Promise<void> {
		if (this.disposed) return;
		const version = ++this.centerVersion;
		this.cancelScan();
		// An expanded title group belongs to the note it was expanded on.
		if (path !== this.centerPath) this.titleGroupExpanded = false;
		this.centerPath = path;
		this.indexedText = null;
		this.indexedTextMatchesCache = false;
		this.editorText = editorText;
		// The previous note's parse goes first: a failed cache lookup must not leave it to be rebuilt for this path.
		this.current = null;
		this.parsed = null;
		this.centerCache = null;
		this.knownSources.clear();
		this.knownSourceChanged = false;
		this.sourceCaches.clear();
		this.centerCache = this.source.cache(path);
		let text: string | null = null;
		try {
			text = await this.source.read(path);
		} catch {
			// A live editor or an available cache can still provide model data.
		}
		if (this.disposed || version !== this.centerVersion) return;
		if (this.indexedText === null) {
			this.indexedText = text;
			this.indexedTextMatchesCache = text !== null && this.centerCache !== null && cacheConsistent(text, this.centerCache);
		}
		this.refreshSources();
		this.reparse();
	}

	/** Takes the text of an editor whose whole state was replaced, which reports no document change. */
	editorReplaced(text: string): void {
		if (this.disposed || this.centerPath === null || text === this.editorText) return;
		this.editorText = text;
		this.cancelScan();
		if (this.parsed) this.reparse();
	}

	/** Schedules a rescan of the latest editor text after typing pauses. */
	editorChanged(text: string): void {
		if (this.disposed || this.centerPath === null) return;
		this.editorText = text;
		this.cancelScan();
		if (!this.parsed) return;
		const version = this.editVersion;
		this.timer = { handle: this.timers.setTimeout(() => {
			if (version !== this.editVersion || this.disposed) return;
			this.timer = null;
			this.reparse();
		}, this.scanDebounceMs) };
	}

	/** Incorporates indexed center text, a known backlink source, or a target preview update. */
	metadataChanged(path: string, data: string, cache: SourceCache): void {
		if (this.disposed || this.centerPath === null) return;
		if (path === this.centerPath) {
			this.indexedText = data;
			this.indexedTextMatchesCache = true;
			this.centerCache = cache;
			if (this.parsed && (this.editorText === null || this.editorText === data)) {
				this.cancelScan();
				this.reparse();
			}
			return;
		}

		const known = this.knownSources.has(path);
		if (known) {
			this.sourceCaches.set(path, cache);
			this.knownSourceChanged = true;
		}
		const isPreview = this.current?.right.cards.some(card => card.target.path === path);
		if (known || isPreview) this.rebuild(known, false, isPreview ? [path] : []);
	}

	/** Refreshes backlinks after Obsidian finishes graph resolution. */
	resolved(): void {
		if (!this.parsed || this.disposed) return;
		const changed = this.refreshSources() || this.knownSourceChanged;
		this.knownSourceChanged = false;
		if (changed) this.rebuild(true, false);
	}

	/** Re-resolves graph links after file creation, deletion or renaming. */
	vaultChanged(kind: 'create' | 'delete' | 'rename', path: string, oldPath?: string): void {
		if (this.disposed || this.centerPath === null) return;
		if (kind === 'delete' && path === this.centerPath) return;
		if (kind === 'rename' && (oldPath === this.centerPath || path === this.centerPath)) return;
		if (kind === 'delete') this.sourceCaches.delete(path);
		if (kind === 'rename' && oldPath !== undefined) this.sourceCaches.delete(oldPath);
		if (!this.parsed) return;
		this.refreshSources();
		this.rebuild(true, true);
	}

	/** Applies card filtering, sorting and limits from the current settings. */
	updateSettings(settings: LinkTriptychSettings): void {
		if (this.disposed) return;
		this.settings = settings;
		this.rebuild(true, true);
	}

	/** Toggles the visibility of title cards hidden by the title group limit. */
	setTitleGroupExpanded(expanded: boolean): void {
		if (this.disposed || this.titleGroupExpanded === expanded) return;
		this.titleGroupExpanded = expanded;
		this.rebuild(true, false);
	}

	/** Maps live positional anchors and hides touched or deleted spans until a fresh scan. */
	mapAnchors(mapPos: (pos: number, assoc: -1 | 1) => number | null, touches: (from: number, to: number) => boolean): void {
		if (this.disposed || !this.current) return;
		const mapSide = (side: SideModel, mapped: Map<string, CenterAnchor>): SideModel => {
			const updates = new Map<string, CenterAnchor>();
			return replaceAnchors(side, anchor => {
				if (anchor.kind === 'title' || anchor.kind === 'frontmatter') return anchor;
				const update = updates.get(anchor.id);
				if (update) return update;
				const from = mapPos(anchor.from, 1);
				const to = mapPos(anchor.to, -1);
				const hidden = anchor.hidden || from === null || to === null || touches(anchor.from, anchor.to);
				const next = {
					...anchor,
					from: from ?? anchor.from,
					to: to ?? anchor.to,
					hidden: hidden || (from !== null && to !== null && from > to),
				};
				if (next.from === anchor.from && next.to === anchor.to && next.hidden === anchor.hidden) return anchor;
				updates.set(anchor.id, next);
				mapped.set(anchor.id, next);
				return next;
			});
		};
		this.publish(mapSide(this.current.left, this.mappedLeft), mapSide(this.current.right, this.mappedRight), []);
	}

	/** Returns the latest published snapshot, if the center is ready. */
	snapshot(): TriptychSnapshot | null {
		return this.current;
	}

	/** Returns the source text paired with the current cache parse. */
	readingText(): string | null {
		return this.parsed?.reading?.text ?? null;
	}

	/** Returns all indexed body link occurrences in source order. */
	readingLinks(): readonly ReadingLink[] {
		return this.parsed?.reading?.links ?? noReadingLinks;
	}

	/** Finds the indexed heading at a source offset, including its full line span. */
	readingHeading(from: number): { heading: string; line: number; endLine: number } | null {
		const match = this.parsed?.reading?.cache.headings.find(heading => heading.from === from);
		if (!match) return null;
		const { heading, line, endLine } = match;
		return { heading, line, endLine };
	}

	/** Finds the indexed block's line span by its ID. */
	readingBlock(id: string): { line: number; endLine: number } | null {
		const match = this.parsed?.reading?.cache.blocks.find(block => block.id === id);
		if (!match) return null;
		const { line, endLine } = match;
		return { line, endLine };
	}

	/** Subscribes to model changes and returns an unsubscribe function. */
	subscribe(listener: (change: ModelChange) => void): () => void {
		if (this.disposed) return () => {};
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Cancels future updates and releases the current model state. */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.cancelScan();
		this.current = null;
		this.parsed = null;
		this.centerCache = null;
		this.indexedText = null;
		this.editorText = null;
		this.listeners.clear();
		this.sourceCaches.clear();
		this.knownSources.clear();
		this.mappedLeft.clear();
		this.mappedRight.clear();
	}

	private cancelScan(): void {
		this.editVersion++;
		if (this.timer) this.timers.clearTimeout(this.timer.handle);
		this.timer = null;
	}

	private refreshSources(): boolean {
		if (this.centerPath === null) return false;
		const next = new Set(this.source.backlinkSourcePaths(this.centerPath));
		next.delete(this.centerPath);
		if (next.size === this.knownSources.size && [...next].every(path => this.knownSources.has(path))) return false;
		for (const path of this.sourceCaches.keys()) {
			if (!next.has(path)) this.sourceCaches.delete(path);
		}
		this.knownSources = next;
		return true;
	}

	private reparse(): void {
		const cache = this.centerCache;
		if (cache && (this.editorText === null || this.editorText === this.indexedText)) {
			const text = this.indexedTextMatchesCache ? this.indexedText : null;
			const links = text === null ? noReadingLinks : cache.references
				.filter(ref => ref.kind === 'link')
				.sort((a, b) => a.from - b.from)
				.map(({ from, to, link, displayText, line }) => ({ id: from + ':' + to, link, display: displayText ?? null, line }));
			this.parsed = {
				structure: centerStructureFromCache(cache), refs: outgoingFromCache(cache, this.source), source: 'cache',
				reading: { cache, text, links },
			};
		} else {
			const text = this.editorText ?? this.indexedText ?? '';
			this.parsed = { structure: centerStructureFromText(text), refs: outgoingFromScan(text), source: 'scan', reading: null };
		}
		this.mappedLeft.clear();
		this.mappedRight.clear();
		this.rebuild(true, true);
	}

	private rebuild(left: boolean, right: boolean, previewPaths: string[] = []): void {
		if (!this.parsed || this.centerPath === null) return;
		const prev = this.current;
		const nextLeft = left || !prev
			? replaceAnchors(buildLeftSide(this.centerPath, this.parsed.structure, this.backlinkSource, this.settings, this.titleGroupExpanded),
				anchor => this.mappedLeft.get(anchor.id) ?? anchor)
			: prev.left;
		const nextRight = right || !prev
			? replaceAnchors(buildRightSide(this.parsed.refs, this.centerPath, this.source, this.settings),
				anchor => this.mappedRight.get(anchor.id) ?? anchor)
			: prev.right;
		this.publish(nextLeft, nextRight, previewPaths);
	}

	private publish(left: SideModel, right: SideModel, previewPaths: string[]): void {
		const prev = this.current;
		const leftChanged = !sameSide(prev?.left, left);
		const rightChanged = !sameSide(prev?.right, right);
		const source = this.parsed!.source;
		if (!leftChanged && !rightChanged && prev?.source === source && previewPaths.length === 0) return;
		const snapshot: TriptychSnapshot = {
			centerPath: this.centerPath!,
			revision: ++this.revision,
			left: !leftChanged && prev ? prev.left : left,
			right: !rightChanged && prev ? prev.right : right,
			source,
		};
		this.current = snapshot;
		const change = { snapshot, leftChanged, rightChanged, previewPaths };
		for (const listener of this.listeners) listener(change);
	}
}
