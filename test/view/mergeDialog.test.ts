// @vitest-environment jsdom
import { MarkdownView, TFile, type App } from 'obsidian';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTranslator } from '../../src/i18n';
import { createMergeDialog } from '../../src/view/mergeDialog';
import { Notice } from '../mocks/obsidian';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));
afterEach(() => {
	document.body.empty();
	Notice.messages.length = 0;
});

function fixture() {
	const center = Reflect.construct(TFile, ['Center.md']) as TFile;
	const picked = Reflect.construct(TFile, ['Picked.md']) as TFile;
	const files = new Map([[center.path, center], [picked.path, picked]]);
	const body = '---\ntitle: Center\n---\nBody';
	const view = Object.assign(Reflect.construct(MarkdownView, []) as MarkdownView, {
		file: center, data: body, getViewData: vi.fn(() => body), save: vi.fn(async () => {}),
		getEphemeralState: vi.fn(() => ({ cursor: { from: { line: 4, ch: 2 }, to: { line: 4, ch: 3 } }, scroll: 4.5 })),
		setEphemeralState: vi.fn(),
	});
	const mergeFile = vi.fn(async (_into: TFile, from: TFile) => { files.delete(from.path); });
	const composer = vi.fn<() => unknown>(() => ({ mergeFile }));
	const app = {
		internalPlugins: { getEnabledPluginById: composer },
		vault: { read: vi.fn(async () => body), getFileByPath: (path: string) => files.get(path) },
		workspace: { iterateAllLeaves: (callback: (leaf: { view: MarkdownView }) => void) => callback({ view }) },
	} as unknown as App;
	const progress = { busy: false };
	const actions = {
		viewing: (file: TFile) => view.file === file,
		open: vi.fn(async (file: TFile) => { view.file = file; return true; }),
		reload: vi.fn(),
		closed: vi.fn(),
	};
	const dialog = () => createMergeDialog(app, createTranslator('en'), view, center, picked, progress, actions);
	const show = () => {
		const modal = dialog()!;
		modal.open();
		return {
			modal, select: modal.modalEl.querySelector('select')!,
			cancel: modal.modalEl.querySelector<HTMLButtonElement>('.mod-cancel')!,
			merge: modal.modalEl.querySelector<HTMLButtonElement>('.mod-warning')!,
		};
	};
	return { center, picked, view, mergeFile, composer, progress, actions, show, dialog };
}

it('defaults to keeping the center and describes each direction', () => {
	const f = fixture();
	const ui = f.show();
	expect(ui.modal.modalEl.matches('.lt-merge-modal')).toBe(true);
	expect(ui.select.value).toBe('0');
	expect(ui.modal.contentEl.querySelector('p')?.textContent).toContain('Append the contents of “Picked.md” to “Center.md”.');
	ui.select.value = '1';
	ui.select.dispatchEvent(new Event('change'));
	expect(ui.modal.contentEl.querySelector('p')?.textContent).toContain('Append the contents of “Center.md” to “Picked.md”.');
	ui.cancel.click();
	ui.merge.click();
	expect(f.actions.closed).toHaveBeenCalledTimes(1);
	expect(f.mergeFile).not.toHaveBeenCalled();
});

it('saves before opening the selected destination and lets the confirmation run once', async () => {
	const f = fixture();
	const ui = f.show();
	ui.select.value = '1';
	ui.merge.click();
	ui.merge.click();
	await vi.waitFor(() => expect(Notice.messages).toEqual(['Notes merged.']));
	expect(f.view.save).toHaveBeenCalledBefore(f.actions.open);
	expect(f.actions.open).toHaveBeenCalledBefore(f.mergeFile);
	expect(f.actions.open).toHaveBeenCalledExactlyOnceWith(f.picked);
	expect(f.mergeFile).toHaveBeenCalledExactlyOnceWith(f.picked, f.center, 'append');
	expect(f.actions.reload).not.toHaveBeenCalled();
});

it.each([
	['stopped', 'The notes were not merged. Could not save or verify the notes.'],
	['unknown', 'Could not finish merging. Check both notes.'],
	['remaining', 'The contents were appended, but the original note could not be removed.'],
] as const)('notifies when the merge result is %s', async (kind, message) => {
	const f = fixture();
	if (kind === 'stopped') f.view.save.mockRejectedValue(new Error('Save failed'));
	if (kind === 'unknown') f.mergeFile.mockRejectedValue(new Error('Partial merge'));
	if (kind === 'remaining') f.mergeFile.mockResolvedValue(undefined);
	f.show().merge.click();
	await vi.waitFor(() => expect(Notice.messages).toEqual([message]));
});

it('requires Note composer and refuses confirmation while another merge is running', () => {
	const f = fixture();
	f.composer.mockReturnValue(null);
	expect(f.dialog()).toBeNull();
	expect(Notice.messages).toEqual(['Enable Note composer in Settings → Core plugins to merge notes.']);
	f.progress.busy = true;
	expect(f.dialog()).toBeNull();
	expect(Notice.messages.at(-1)).toBe('Another merge is still in progress.');
});

it.each([
	['grows', 5, true],
	['stays the same', 4, true],
	['changes after navigation', 5, false],
] as const)('restores cursor and fractional scroll when frontmatter %s and the view allows it', async (kind, line, restores) => {
	const f = fixture();
	f.mergeFile.mockImplementation(async (_into, from) => {
		f.view.getViewData.mockReturnValue(kind === 'stays the same' ? '---\ntitle: Center\n---\nBody' : '---\ntitle: Center\ntag: test\n---\nBody');
		f.view.getEphemeralState.mockReturnValue({ cursor: { from: { line: 0, ch: 0 }, to: { line: 0, ch: 0 } }, scroll: 0 });
		if (!restores) f.view.file = from;
	});
	f.show().merge.click();
	await vi.waitFor(() => expect(Notice.messages).toHaveLength(1));
	if (restores) {
		expect(f.view.setEphemeralState).toHaveBeenCalledExactlyOnceWith({
			cursor: { from: { line, ch: 2 }, to: { line, ch: 3 } }, scroll: line + 0.5,
		});
		expect(f.actions.reload).toHaveBeenCalledTimes(1);
	} else {
		expect(f.view.setEphemeralState).not.toHaveBeenCalled();
		expect(f.actions.reload).not.toHaveBeenCalled();
	}
});
