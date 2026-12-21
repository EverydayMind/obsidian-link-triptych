import { describe, expect, it, vi } from 'vitest';
import { SnippetLoader, type SnippetJob, type SnippetResult } from '../../src/model/snippetLoader';

const text = 'outside\nprefix [[Note|label]] suffix\noutside';
const original = '[[Note|label]]';
const from = text.indexOf(original);
const to = from + original.length;

function job(key: string, priority = 0, sourcePath = 'Source.md', mtime = 1): SnippetJob {
	return { key, sourcePath, priority, mtime, refs: [{ from, to, original, block: { from, to } }] };
}

function flush(): Promise<void> {
	return new Promise(resolve => setImmediate(resolve));
}

function arrange(options?: { concurrency?: number; maxChars?: number }) {
	const finish = new Map<string, (text: string) => void>();
	let active = 0;
	let peak = 0;
		const read = vi.fn((path: string) => new Promise<string>(resolve => {
		active++;
		peak = Math.max(active, peak);
		finish.set(path, value => {
			active--;
			resolve(value);
		});
	}));
	const loader = new SnippetLoader(read, options);
	const results: SnippetResult[] = [];
	loader.onResult(result => results.push(result));
	return { loader, results, read, finish, peak: () => peak };
}

describe('SnippetLoader', () => {
	it('starts higher-priority queued jobs first and replaces a pending job by key', async () => {
		const { loader, read, finish, results } = arrange({ concurrency: 1 });
		loader.request(job('first', 1, 'discarded'));
		loader.request(job('second', 3, 'second'));
		loader.request(job('first', 8, 'replacement'));
		await flush();
		expect(read.mock.calls).toEqual([['replacement']]);
		finish.get('replacement')!(text);
		await flush();
		expect(read.mock.calls).toEqual([['replacement'], ['second']]);
		finish.get('second')!(text);
		await flush();
		expect(results.map(result => result.key)).toEqual(['first', 'second']);
	});

	it('uses a default concurrency of four and fills an available slot', async () => {
		const { loader, read, finish, peak, results } = arrange();
		for (let index = 0; index < 6; index++) loader.request(job(String(index), 0, String(index)));
		await flush();
		expect(read.mock.calls).toEqual([['0'], ['1'], ['2'], ['3']]);
		finish.get('3')!(text);
		await flush();
		expect(read.mock.calls).toEqual([['0'], ['1'], ['2'], ['3'], ['4']]);
		finish.get('4')!(text);
		await flush();
		for (const path of ['0', '1', '2', '5']) finish.get(path)!(text);
		await flush();
		expect(peak()).toBe(4);
		expect(results).toHaveLength(6);
	});

	it('shares both in-flight and completed reads, widens to the line and rereads a new mtime', async () => {
		const { loader, read, finish, results } = arrange();
		loader.request(job('first'));
		loader.request(job('second'));
		await flush();
		expect(read.mock.calls).toEqual([['Source.md']]);
		finish.get('Source.md')!(text);
		await flush();
		loader.request(job('third'));
		await flush();
		expect(read.mock.calls).toEqual([['Source.md']]);
		expect(results.map(result => result.key)).toEqual(['first', 'second', 'third']);
		expect(results[2]).toEqual({
			key: 'third', sourcePath: 'Source.md', stale: false,
			snippets: [{ text: 'prefix label suffix', highlight: { from: 7, to: 12 }, truncatedStart: false, truncatedEnd: false }],
		});
		loader.request(job('new-version', 0, 'Source.md', 2));
		await flush();
		expect(read.mock.calls).toEqual([['Source.md'], ['Source.md']]);
		finish.get('Source.md')!(text);
		await flush();
		expect(results[3]!.key).toBe('new-version');
	});

	it('marks mismatches stale and preserves matching snippets in the same job', async () => {
		const loader = new SnippetLoader(async () => text, { maxChars: 5 });
		const result = vi.fn<(result: SnippetResult) => void>();
		loader.onResult(result);
		const mixed = job('mixed');
		mixed.refs.push({ ...mixed.refs[0]!, original: '[[Note|other]]' });
		loader.request(mixed);
		await flush();
		expect(result.mock.calls[0]![0]).toMatchObject({
			stale: true, snippets: [{ text: 'label', highlight: { from: 0, to: 5 } }, null],
		});
	});

	it('suppresses cancelled and cleared jobs while allowing a new request for the same key', async () => {
		const { loader, read, finish, results } = arrange({ concurrency: 2 });
		loader.request(job('cancelled', 0, 'cancelled'));
		loader.request(job('cleared', 0, 'cleared'));
		loader.request(job('queued', 0, 'queued'));
		await flush();
		loader.cancel('cancelled');
		loader.clear();
		loader.request(job('cleared', 0, 'new'));
		finish.get('cancelled')!(text);
		finish.get('cleared')!(text);
		await flush();
		expect(results).toEqual([]);
		expect(read.mock.calls).toEqual([['cancelled'], ['cleared'], ['new']]);
		finish.get('new')!(text);
		await flush();
		expect(results.map(result => [result.key, result.sourcePath])).toEqual([['cleared', 'new']]);
	});

	it('delivers nulls on read failure and allows the same version to retry', async () => {
		const read = vi.fn<(path: string) => Promise<string>>().mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce(text);
		const loader = new SnippetLoader(read);
		const listen = vi.fn();
		const unsubscribe = loader.onResult(listen);
		const request = job('failure');
		request.refs.push(request.refs[0]!);
		loader.request(request);
		await flush();
		expect(listen.mock.calls).toEqual([[{ key: 'failure', sourcePath: 'Source.md', stale: true, snippets: [null, null] }]]);
		loader.request(request);
		await flush();
		expect(read).toHaveBeenCalledTimes(2);
		expect(listen.mock.calls[1]![0].stale).toBe(false);
		unsubscribe();
		loader.request(request);
		await flush();
		expect(listen).toHaveBeenCalledTimes(2);
	});

	it('evicts the least recently used completed text after 64 files', async () => {
		const read = vi.fn<(path: string) => Promise<string>>().mockResolvedValue(text);
		const loader = new SnippetLoader(read);
		for (let index = 0; index < 64; index++) loader.request(job(String(index), 0, String(index)));
		await flush();
		loader.request(job('reuse-0', 0, '0'));
		await flush();
		loader.request(job('new-64', 0, '64'));
		await flush();
		loader.request(job('still-cached-0', 0, '0'));
		loader.request(job('evicted-1', 0, '1'));
		await flush();
		const calls = read.mock.calls.map(([path]) => path);
		expect(calls.slice(64)).toEqual(['64', '1']);
	});
});
