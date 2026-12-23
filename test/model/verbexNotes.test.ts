import { TFile, type App } from 'obsidian';
import { afterEach, expect, it, vi } from 'vitest';
import { findSimilarNotes, verbexAvailable } from '../../src/model/verbexNotes';

const item = (path: string) => ({ path, title: 'Title', snippet: 'Excerpt', category: 'similar' });

function fixture() {
	const baseNote = Reflect.construct(TFile, ['Base.md']) as TFile;
	const engineNote = Reflect.construct(TFile, ['Engine.md']) as TFile;
	const notes: unknown[] = [item(baseNote.path)];
	const baseResult = () => ({
		notes, activeContent: 'Source', bm25Candidates: ['words'], graphCandidates: ['links'],
	});
	const base = vi.fn<(request: { signal: AbortSignal }) => Promise<ReturnType<typeof baseResult>>>(async () => baseResult());
	const plugins: Record<string, unknown> = { verbex: { getRelatedNotesBase: base } };
	const app = {
		plugins: { plugins },
		vault: { getFileByPath: (path: string) => [baseNote, engineNote].find(file => file.path === path) },
	} as unknown as App;
	const controller = new AbortController();
	const find = () => findSimilarNotes(app, 'Center.md', controller.signal, globalThis as unknown as Window);
	const engine = (findRelatedNotes: (request: { signal: AbortSignal }) => unknown) => {
		plugins.verbex = { getRelatedNotesBase: base, getRAGEngineIfReady: () => ({ findRelatedNotes }) };
	};
	return { app, plugins, base, notes, baseNote, engineNote, controller, find, engine };
}

afterEach(() => vi.useRealTimers());

it('requires only the Verbex base method and filters malformed, missing, current and duplicate notes', async () => {
	const f = fixture();
	f.plugins.verbex = {};
	expect(verbexAvailable(f.app)).toBe(false);
	delete f.plugins.verbex;
	expect(verbexAvailable(f.app)).toBe(false);
	f.plugins.verbex = { getRelatedNotesBase: f.base };
	expect(verbexAvailable(f.app)).toBe(true);
	f.notes.push(null, { ...item(f.engineNote.path), category: 'related' }, item('Center.md'), item('Missing.md'),
		{ ...item(f.engineNote.path), snippet: 1 }, { ...item(f.engineNote.path), title: undefined }, item(f.baseNote.path));
	await expect(f.find()).resolves.toEqual([{ file: f.baseNote, snippet: 'Excerpt' }]);
	expect(f.base).toHaveBeenCalledExactlyOnceWith({ activePath: 'Center.md', signal: f.controller.signal });
});

it('rejects a base result with a non-array notes field', async () => {
	const f = fixture();
	f.plugins.verbex = { getRelatedNotesBase: () => ({ notes: null }) };
	await expect(f.find()).rejects.toThrow(TypeError);
});

it('uses an early engine result, clears its timer and only requests saved embeddings', async () => {
	vi.useFakeTimers();
	const f = fixture();
	const findRelatedNotes = vi.fn(async () => [item(f.engineNote.path)]);
	f.engine(findRelatedNotes);
	await expect(f.find()).resolves.toEqual([{ file: f.engineNote, snippet: 'Excerpt' }]);
	expect(findRelatedNotes).toHaveBeenCalledExactlyOnceWith({
		activePath: 'Center.md', activeContent: 'Source', signal: expect.any(AbortSignal),
		baseCandidates: { bm25Candidates: ['words'], graphCandidates: ['links'] },
	});
	expect(vi.getTimerCount()).toBe(0);
});

it.each([
	['rejects', (): Promise<never> => Promise.reject(new Error('Engine failed'))],
	['returns no matches', () => []],
	['returns an invalid result', (): null => null],
] as const)('falls back to the base result when the engine %s', async (_case, engine) => {
	vi.useFakeTimers();
	const f = fixture();
	f.engine(engine);
	await expect(f.find()).resolves.toEqual([{ file: f.baseNote, snippet: 'Excerpt' }]);
	expect(vi.getTimerCount()).toBe(0);
});

it('aborts the engine at 1.5 seconds, falls back and handles a late rejection', async () => {
	vi.useFakeTimers();
	const f = fixture();
	let rejectLate!: (error: Error) => void;
	const late = new Promise<unknown>((_, reject) => { rejectLate = reject; });
	const engine = vi.fn<(request: { signal: AbortSignal }) => Promise<unknown>>(() => late);
	f.engine(engine);
	const result = f.find();
	await vi.advanceTimersByTimeAsync(1499);
	const [{ signal }] = engine.mock.calls[0]!;
	expect(signal.aborted).toBe(false);
	await vi.advanceTimersByTimeAsync(1);
	expect(signal.aborted).toBe(true);
	await expect(result).resolves.toEqual([{ file: f.baseNote, snippet: 'Excerpt' }]);
	rejectLate(new Error('Late engine failure'));
	await vi.advanceTimersByTimeAsync(0);
	expect(vi.getTimerCount()).toBe(0);
});

it('forwards outer cancellation to an ongoing engine request and removes its timer', async () => {
	vi.useFakeTimers();
	const f = fixture();
	const engine = vi.fn<(request: { signal: AbortSignal }) => Promise<unknown>>(() => new Promise(() => {}));
	f.engine(engine);
	const result = f.find();
	const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
	await vi.advanceTimersByTimeAsync(0);
	f.controller.abort();
	await rejected;
	expect(engine.mock.calls[0]![0].signal.aborted).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it('passes the outer signal to the base request and discards a result after it is aborted', async () => {
	const f = fixture();
	const engine = vi.fn();
	f.engine(engine);
	const result = f.find();
	f.controller.abort();
	await expect(result).rejects.toMatchObject({ name: 'AbortError' });
	expect(f.base.mock.calls[0]![0].signal).toBe(f.controller.signal);
	expect(engine).not.toHaveBeenCalled();
});
