import { MarkdownView, TFile, type App } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { mergeAvailable, mergeNotes } from '../../src/model/noteMerge';

function fixture() {
	const into = Reflect.construct(TFile, ['Into.md']) as TFile;
	const from = Reflect.construct(TFile, ['From.md']) as TFile;
	const files = new Map([[into.path, into], [from.path, from]]);
	const order: string[] = [];
	const views = [into, from, into].map((file, index) => {
		const view = Reflect.construct(MarkdownView, []) as MarkdownView;
		return Object.assign(view, {
			file, data: file.basename,
			save: vi.fn(async () => { order.push('save ' + index); }),
			getViewData: vi.fn(() => file.basename),
		});
	});
	const read = vi.fn(async (file: TFile) => {
		order.push('read ' + file.basename);
		return file.basename;
	});
	const mergeFile = vi.fn(async () => {
		order.push('merge');
		files.delete(from.path);
	});
	const composer = vi.fn<() => unknown>(() => ({ mergeFile }));
	const app = {
		internalPlugins: { getEnabledPluginById: composer },
		vault: { getFileByPath: (path: string) => files.get(path), read },
		workspace: { iterateAllLeaves: (callback: (leaf: { view: MarkdownView }) => void) => views.forEach(view => callback({ view })) },
	} as unknown as App;
	const prepare = vi.fn(async () => {
		order.push('open');
		return true;
	});
	const progress = { busy: false };
	const merge = () => mergeNotes(app, into, from, progress, prepare);
	return { app, into, from, files, order, views, read, mergeFile, composer, prepare, progress, merge };
}

it('saves all matching views and verifies both disk contents before opening and again before appending', async () => {
	const f = fixture();
	expect(mergeAvailable(f.app)).toBe(true);
	await expect(f.merge()).resolves.toEqual({ kind: 'merged' });
	const verified = ['save 0', 'save 2', 'save 1', 'read Into', 'read From'];
	expect(f.order).toEqual([...verified, 'open', ...verified, 'merge']);
	expect(f.mergeFile).toHaveBeenCalledExactlyOnceWith(f.into, f.from, 'append');
	expect(f.progress.busy).toBe(false);
});

it.each([
	['mergeUnavailable', (f: ReturnType<typeof fixture>) => f.composer.mockReturnValue(null)],
	['mergeSaveFailed', (f: ReturnType<typeof fixture>) => f.views[0]!.save.mockRejectedValue(new Error('Save failed'))],
	['mergeDifferentText', (f: ReturnType<typeof fixture>) => f.read.mockResolvedValue('Different text')],
	['mergeUnsavedViews', (f: ReturnType<typeof fixture>) => { f.views[0]!.data = f.views[2]!.data = 'Old saved text'; }],
	['mergeInvalidFiles', (f: ReturnType<typeof fixture>) => { f.files.set(f.from.path, { ...f.from }); }],
	['mergeOpenFailed', (f: ReturnType<typeof fixture>) => f.prepare.mockResolvedValue(false)],
] as const)('stops without invoking Note composer for %s', async (reason, configure) => {
	const f = fixture();
	configure(f);
	await expect(f.merge()).resolves.toEqual({ kind: 'stopped', reason });
	expect(f.mergeFile).not.toHaveBeenCalled();
	if (reason === 'mergeUnsavedViews') {
		for (const view of f.views) expect(view.save).not.toHaveBeenCalled();
	}
	if (reason !== 'mergeOpenFailed') expect(f.prepare).not.toHaveBeenCalled();
	expect(f.progress.busy).toBe(false);
});

it('rejects identical files and files that are not Markdown', async () => {
	const f = fixture();
	await expect(mergeNotes(f.app, f.into, f.into, f.progress, f.prepare))
		.resolves.toEqual({ kind: 'stopped', reason: 'mergeInvalidFiles' });
	f.from.extension = 'txt';
	await expect(f.merge()).resolves.toEqual({ kind: 'stopped', reason: 'mergeInvalidFiles' });
	expect(f.mergeFile).not.toHaveBeenCalled();
});

it('checks files and composer again after opening the destination', async () => {
	const f = fixture();
	f.prepare.mockImplementationOnce(async () => {
		f.files.set(f.from.path, { ...f.from });
		return true;
	});
	await expect(f.merge()).resolves.toEqual({ kind: 'stopped', reason: 'mergeInvalidFiles' });
	f.files.set(f.from.path, f.from);
	f.prepare.mockImplementationOnce(async () => {
		f.composer.mockReturnValue(null);
		return true;
	});
	await expect(f.merge()).resolves.toEqual({ kind: 'stopped', reason: 'mergeUnavailable' });
	expect(f.mergeFile).not.toHaveBeenCalled();
});

it('stops when a note changes on disk while the destination opens', async () => {
	const f = fixture();
	f.prepare.mockImplementation(async () => {
		f.read.mockResolvedValue('Different text');
		return true;
	});
	await expect(f.merge()).resolves.toEqual({ kind: 'stopped', reason: 'mergeDifferentText' });
	expect(f.mergeFile).not.toHaveBeenCalled();
});

it('allows CRLF disk content matching a view with LF', async () => {
	const f = fixture();
	f.read.mockImplementation(async file => file.basename + '\r\n');
	for (const view of f.views) {
		view.data = view.file.basename + '\r\n';
		view.getViewData.mockReturnValue(view.file.basename + '\n');
	}
	await expect(f.merge()).resolves.toEqual({ kind: 'merged' });
});

it('rejects an overlapping merge and reports that the source remained', async () => {
	const f = fixture();
	let complete!: () => void;
	f.mergeFile.mockReturnValue(new Promise<void>(resolve => { complete = resolve; }));
	const result = f.merge();
	expect(f.progress.busy).toBe(true);
	await expect(f.merge()).resolves.toEqual({ kind: 'stopped', reason: 'mergeBusy' });
	complete();
	await expect(result).resolves.toEqual({ kind: 'remaining' });
	expect(f.mergeFile).toHaveBeenCalledTimes(1);
	expect(f.progress.busy).toBe(false);
});

it('reports an unknown result when Note composer throws and releases the merge slot', async () => {
	const f = fixture();
	f.mergeFile.mockRejectedValue(new Error('Partial merge'));
	await expect(f.merge()).resolves.toEqual({ kind: 'unknown' });
	expect(f.progress.busy).toBe(false);
});
