import { Modal, Notice, type App, type MarkdownView, type TFile } from 'obsidian';
import { frontmatterRange } from '../core/excludedRanges';
import { mergeAvailable, mergeNotes, type MergeProgress } from '../model/noteMerge';
import type { Translator } from './cardList';

class MergeDialog extends Modal {
	private submitted = false;

	constructor(app: App, private readonly t: Translator, private readonly center: TFile, private readonly picked: TFile,
		private readonly confirm: (keepPicked: boolean) => void, private readonly closed: () => void) {
		super(app);
	}

	override onOpen(): void {
		this.modalEl.addClass('lt-merge-modal');
		this.setTitle(this.t('mergeTitle'));
		const label = this.contentEl.createEl('label', { text: this.t('mergeKeepLabel') });
		const choice = label.createEl('select', { cls: 'dropdown' });
		choice.createEl('option', { text: this.t('mergeKeepCurrent', { path: this.center.path }), attr: { value: '0' } });
		choice.createEl('option', { text: this.t('mergeKeepPicked', { path: this.picked.path }), attr: { value: '1' } });
		const description = this.contentEl.createEl('p', { attr: { 'aria-live': 'polite' } });
		const describe = () => {
			const [into, from] = choice.value === '1' ? [this.picked, this.center] : [this.center, this.picked];
			description.setText(this.t('mergeDescription', { into: into.path, from: from.path }));
		};
		describe();
		choice.addEventListener('change', describe);
		const buttons = this.contentEl.createDiv('modal-button-container');
		const cancel = buttons.createEl('button', { cls: 'mod-cancel', text: this.t('mergeCancel'), attr: { type: 'button' } });
		const merge = buttons.createEl('button', { cls: 'mod-warning', text: this.t('mergeConfirm'), attr: { type: 'button' } });
		cancel.addEventListener('click', () => this.close());
		merge.addEventListener('click', () => {
			if (this.submitted) return;
			this.submitted = true;
			const keepPicked = choice.value === '1';
			this.close();
			this.confirm(keepPicked);
		});
	}

	override onClose(): void {
		this.submitted = true;
		this.contentEl.empty();
		this.closed();
	}
}

interface Position {
	line: number;
	ch: number;
}

interface EphemeralState {
	cursor?: { from: Position; to: Position };
	scroll?: number;
}

function frontmatterLines(text: string): number {
	const range = frontmatterRange(text);
	return range ? text.slice(0, range.bodyTo).split('\n').length : 0;
}

function restorePosition(view: MarkdownView, before: EphemeralState, oldLines: number): void {
	const after: EphemeralState = view.getEphemeralState();
	const { cursor, scroll } = before;
	if (scroll === after.scroll && cursor?.from.line === after.cursor?.from.line && cursor?.from.ch === after.cursor?.from.ch
		&& cursor?.to.line === after.cursor?.to.line && cursor?.to.ch === after.cursor?.to.ch) return;
	const delta = frontmatterLines(view.getViewData()) - oldLines;
	const shift = (line: number) => line < oldLines ? line : line + delta;
	const point = ({ line, ch }: Position) => ({ line: shift(line), ch });
	view.setEphemeralState({
		...(cursor && { cursor: { from: point(cursor.from), to: point(cursor.to) } }),
		...(scroll !== undefined && { scroll: shift(scroll) }),
	});
}

interface MergeActions {
	viewing(file: TFile): boolean;
	open(file: TFile): Promise<boolean>;
	reload(): void;
	closed(): void;
}

/** Creates a confirmation for this center and connects it to the merge workflow. */
export function createMergeDialog(
	app: App, t: Translator, view: MarkdownView, center: TFile, picked: TFile, progress: MergeProgress, actions: MergeActions,
): Modal | null {
	if (progress.busy || !mergeAvailable(app)) {
		new Notice(t(progress.busy ? 'mergeBusy' : 'mergeUnavailable'));
		return null;
	}
	return new MergeDialog(app, t, center, picked, keepPicked => {
		void runMerge(app, t, view, center, picked, progress, actions, keepPicked);
	}, () => actions.closed());
}

async function runMerge(
	app: App, t: Translator, view: MarkdownView, center: TFile, picked: TFile, progress: MergeProgress, actions: MergeActions,
	keepPicked: boolean,
): Promise<void> {
	if (!actions.viewing(center)) {
		new Notice(t('mergeStopped', { reason: t('mergeOpenFailed') }));
		return;
	}
	const [into, from] = keepPicked ? [picked, center] : [center, picked];
	let position: { state: EphemeralState; properties: number } | undefined;
	const result = await mergeNotes(app, into, from, progress, async () => {
		return actions.viewing(center) && (!keepPicked || await actions.open(picked)) && actions.viewing(into);
	}, () => {
		if (!actions.viewing(into)) return false;
		if (!keepPicked) position = { state: view.getEphemeralState(), properties: frontmatterLines(view.getViewData()) };
		return true;
	});
	if (result.kind === 'stopped') {
		new Notice(result.reason === 'mergeBusy' ? t('mergeBusy') : t('mergeStopped', { reason: t(result.reason) }));
		return;
	}
	const messages = { unknown: 'mergeUnknown', remaining: 'mergeRemaining', merged: 'mergeDone' } as const;
	new Notice(t(messages[result.kind]));
	if (position && actions.viewing(center)) {
		restorePosition(view, position.state, position.properties);
		actions.reload();
	}
}
