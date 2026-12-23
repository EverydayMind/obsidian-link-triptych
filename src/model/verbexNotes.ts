import type { App, TFile } from 'obsidian';

export interface SimilarNote {
	file: TFile;
	snippet: string;
}

interface RelatedRequest {
	activePath: string;
	signal: AbortSignal;
}

interface Verbex {
	getRelatedNotesBase(request: RelatedRequest): unknown;
	getRAGEngineIfReady?: () => unknown;
}

interface RagEngine {
	findRelatedNotes(request: RelatedRequest & {
		activeContent: unknown;
		baseCandidates: { bm25Candidates: unknown; graphCandidates: unknown };
	}): unknown;
}

function verbex(app: App): Verbex | null {
	const plugin = (app as App & { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins?.verbex;
	if (!plugin || typeof plugin !== 'object' || !('getRelatedNotesBase' in plugin)
		|| typeof plugin.getRelatedNotesBase !== 'function') return null;
	return plugin as Verbex;
}

export function verbexAvailable(app: App): boolean {
	return verbex(app) !== null;
}

function notesArray(notes: unknown): unknown[] {
	if (!Array.isArray(notes)) throw new TypeError('Expected an array of related notes');
	return notes;
}

async function embeddedNotes(plugin: Verbex, base: Record<string, unknown>, activePath: string, signal: AbortSignal, win: Window): Promise<unknown[]> {
	let engine: unknown;
	try {
		if (typeof plugin.getRAGEngineIfReady === 'function') engine = plugin.getRAGEngineIfReady();
	} catch {
		return [];
	}
	if (!engine || typeof engine !== 'object' || !('findRelatedNotes' in engine)
		|| typeof engine.findRelatedNotes !== 'function' || signal.aborted) return [];
	const rag = engine as RagEngine;
	return new Promise(resolve => {
		const controller = new AbortController();
		const finish = (notes: unknown[]) => {
			win.clearTimeout(timer);
			signal.removeEventListener('abort', abort);
			resolve(notes);
		};
		const abort = () => {
			controller.abort();
			finish([]);
		};
		const timer = win.setTimeout(abort, 1500);
		signal.addEventListener('abort', abort, { once: true });
		void Promise.resolve().then(async () => {
			if (controller.signal.aborted) return [];
			return notesArray(await rag.findRelatedNotes({
				activePath, signal: controller.signal, activeContent: base.activeContent,
				baseCandidates: { bm25Candidates: base.bm25Candidates, graphCandidates: base.graphCandidates },
			}));
		}).then(notes => {
			if (!controller.signal.aborted) finish(notes);
		}, () => {
			if (!controller.signal.aborted) finish([]);
		});
	});
}

export async function findSimilarNotes(app: App, path: string, signal: AbortSignal, win: Window): Promise<SimilarNote[]> {
	signal.throwIfAborted();
	const plugin = verbex(app);
	if (!plugin) throw new Error('Verbex is unavailable');
	const center = app.vault.getFileByPath(path);
	const result = await plugin.getRelatedNotesBase({ activePath: path, signal });
	signal.throwIfAborted();
	if (!result || typeof result !== 'object' || !('notes' in result)) throw new TypeError('Expected a related notes result');
	const base = notesArray(result.notes);
	const embedded = await embeddedNotes(plugin, result, path, signal, win);
	signal.throwIfAborted();
	const seen = new Set([path]);
	const notes: SimilarNote[] = [];
	for (const item of embedded.length ? embedded : base) {
		if (!item || typeof item !== 'object' || !('category' in item) || item.category !== 'similar'
			|| !('path' in item) || typeof item.path !== 'string' || seen.has(item.path)
			|| !('title' in item) || typeof item.title !== 'string'
			|| !('snippet' in item) || typeof item.snippet !== 'string') continue;
		const file = app.vault.getFileByPath(item.path);
		if (!file || file === center) continue;
		seen.add(item.path);
		notes.push({ file, snippet: item.snippet });
	}
	return notes;
}
