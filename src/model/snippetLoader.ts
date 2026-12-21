import { lineBounds } from '../core/excludedRanges';
import { buildSnippet, type Snippet } from '../core/snippet';
import { DEFAULT_SETTINGS } from '../settings/schema';

export interface SnippetJob {
	key: string;
	sourcePath: string;
	mtime: number;
	refs: Array<{ from: number; to: number; original: string; block: { from: number; to: number } }>;
	priority: number;
}

export interface SnippetResult {
	key: string;
	sourcePath: string;
	snippets: Array<Snippet | null>;
	stale: boolean;
}

const textCacheLimit = 64;

function snippetFor(text: string, ref: SnippetJob['refs'][number], maxChars: number): Snippet | null {
	const { from, to, original, block } = ref;
	if (from < 0 || to <= from || to > text.length || text.slice(from, to) !== original) return null;
	let blockFrom = block.from;
	let blockTo = block.to;
	if (blockFrom === from && blockTo === to) {
		blockFrom = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
		blockTo = lineBounds(text, to - 1).end;
	}
	return buildSnippet({ text, blockFrom, blockTo, linkFrom: from, linkTo: to, maxChars });
}

/** Loads snippets by priority and shares reads of the same file revision. */
export class SnippetLoader {
	private readonly pending = new Map<string, SnippetJob>();
	private readonly running = new Map<string, SnippetJob>();
	private readonly reads = new Map<string, Promise<string>>();
	private readonly texts = new Map<string, string>();
	private readonly listeners = new Set<(result: SnippetResult) => void>();
	private readonly concurrency: number;
	private readonly maxChars: number;
	private active = 0;
	private scheduled = false;

	constructor(
		private readonly read: (path: string) => Promise<string>,
		options?: { concurrency?: number; maxChars?: number },
	) {
		this.concurrency = Math.max(1, Math.floor(options?.concurrency ?? 4));
		this.maxChars = options?.maxChars ?? DEFAULT_SETTINGS.snippetMaxChars;
	}

	/** Requests a snippet job, superseding any earlier request with the same key. */
	request(job: SnippetJob): void {
		this.running.delete(job.key);
		this.pending.set(job.key, { ...job });
		this.schedule();
	}

	/** Cancels queued work and suppresses in-flight results for one key. */
	cancel(key: string): void {
		this.pending.delete(key);
		this.running.delete(key);
	}

	/** Drops queued jobs and suppresses results from jobs already running. */
	clear(): void {
		this.pending.clear();
		this.running.clear();
	}

	/** Subscribes to results and returns an unsubscribe function. */
	onResult(listener: (result: SnippetResult) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private schedule(): void {
		if (this.scheduled) return;
		this.scheduled = true;
		queueMicrotask(() => {
			this.scheduled = false;
			this.drain();
		});
	}

	private drain(): void {
		while (this.active < this.concurrency && this.pending.size > 0) {
			let next: SnippetJob | undefined;
			for (const job of this.pending.values()) {
				if (!next || job.priority > next.priority) next = job;
			}
			this.pending.delete(next!.key);
			this.running.set(next!.key, next!);
			this.active++;
			void this.load(next!);
		}
	}

	private readText(path: string, mtime: number): Promise<string> {
		const key = JSON.stringify([path, mtime]);
		const cached = this.texts.get(key);
		if (cached !== undefined) {
			this.texts.delete(key);
			this.texts.set(key, cached);
			return Promise.resolve(cached);
		}
		const existing = this.reads.get(key);
		if (existing) return existing;
		const pending = this.read(path).then(text => {
			this.texts.set(key, text);
			if (this.texts.size > textCacheLimit) this.texts.delete(this.texts.keys().next().value!);
			return text;
		}).finally(() => this.reads.delete(key));
		this.reads.set(key, pending);
		return pending;
	}

	private async load(job: SnippetJob): Promise<void> {
		let snippets: Array<Snippet | null>;
		let stale: boolean;
		try {
			const text = await this.readText(job.sourcePath, job.mtime);
			snippets = job.refs.map(ref => snippetFor(text, ref, this.maxChars));
			stale = snippets.includes(null);
		} catch {
			snippets = job.refs.map(() => null);
			stale = true;
		}
		this.active--;
		this.schedule();
		if (this.running.get(job.key) !== job) return;
		this.running.delete(job.key);
		const result = { key: job.key, sourcePath: job.sourcePath, snippets, stale };
		for (const listener of this.listeners) listener(result);
	}
}
