import { MarkdownView, type App, type TFile } from 'obsidian';

export interface MergeProgress {
	busy: boolean;
}

type StopReason = 'mergeUnavailable' | 'mergeInvalidFiles' | 'mergeUnsavedViews' | 'mergeSaveFailed'
	| 'mergeDifferentText' | 'mergeOpenFailed';

export type MergeResult =
	| { kind: 'stopped'; reason: StopReason | 'mergeBusy' }
	| { kind: 'unknown' | 'remaining' | 'merged' };

interface NoteComposer {
	mergeFile(into: TFile, from: TFile, position: 'append'): unknown;
}

function noteComposer(app: App): NoteComposer | null {
	const plugins = (app as App & {
		internalPlugins?: { getEnabledPluginById?: (id: string) => unknown };
	}).internalPlugins;
	const composer = plugins?.getEnabledPluginById?.('note-composer');
	if (!composer || typeof composer !== 'object' || !('mergeFile' in composer)
		|| typeof composer.mergeFile !== 'function') return null;
	return composer as NoteComposer;
}

export function mergeAvailable(app: App): boolean {
	return noteComposer(app) !== null;
}

export function isMarkdownNote(file: TFile): boolean {
	return file.extension.toLowerCase() === 'md';
}

function validFiles(app: App, into: TFile, from: TFile): boolean {
	return into !== from && [into, from].every(file => isMarkdownNote(file) && app.vault.getFileByPath(file.path) === file);
}

function normalizeNewlines(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

async function saveViews(app: App, into: TFile, from: TFile): Promise<StopReason | null> {
	const views = new Map<TFile, MarkdownView[]>([[into, []], [from, []]]);
	app.workspace.iterateAllLeaves(({ view }) => {
		if (view instanceof MarkdownView && view.file) views.get(view.file)?.push(view);
	});
	try {
		for (const group of views.values()) {
			if (group.filter(view => normalizeNewlines(view.getViewData()) !== normalizeNewlines(view.data)).length > 1) return 'mergeUnsavedViews';
		}
		for (const [file, group] of views) {
			for (const view of group) {
				if (view.file !== file) return 'mergeDifferentText';
				await view.save();
			}
		}
		const contents = new Map<TFile, string>();
		for (const [file, group] of views) {
			if (group.length) contents.set(file, normalizeNewlines(await app.vault.read(file)));
		}
		for (const [file, group] of views) {
			if (group.some(view => view.file !== file || normalizeNewlines(view.getViewData()) !== contents.get(file))) return 'mergeDifferentText';
		}
	} catch {
		return 'mergeSaveFailed';
	}
	return null;
}

/** Saves and verifies both notes before delegating the merge to Note composer. */
export async function mergeNotes(
	app: App, into: TFile, from: TFile, progress: MergeProgress,
	prepare: () => Promise<boolean>, beforeMerge: () => boolean = () => true,
): Promise<MergeResult> {
	if (progress.busy) return { kind: 'stopped', reason: 'mergeBusy' };
	progress.busy = true;
	try {
		if (!noteComposer(app)) return { kind: 'stopped', reason: 'mergeUnavailable' };
		if (!validFiles(app, into, from)) return { kind: 'stopped', reason: 'mergeInvalidFiles' };
		const failure = await saveViews(app, into, from);
		if (failure) return { kind: 'stopped', reason: failure };
		try {
			if (!await prepare()) return { kind: 'stopped', reason: 'mergeOpenFailed' };
		} catch {
			return { kind: 'stopped', reason: 'mergeOpenFailed' };
		}
		// Opening the note to keep takes time, and the other note can be edited in another tab meanwhile.
		const changed = await saveViews(app, into, from);
		if (changed) return { kind: 'stopped', reason: changed };
		const composer = noteComposer(app);
		if (!composer) return { kind: 'stopped', reason: 'mergeUnavailable' };
		if (!validFiles(app, into, from)) return { kind: 'stopped', reason: 'mergeInvalidFiles' };
		try {
			if (!beforeMerge()) return { kind: 'stopped', reason: 'mergeOpenFailed' };
			await composer.mergeFile(into, from, 'append');
		} catch {
			return { kind: 'unknown' };
		}
		return { kind: app.vault.getFileByPath(from.path) === from ? 'remaining' : 'merged' };
	} finally {
		progress.busy = false;
	}
}
