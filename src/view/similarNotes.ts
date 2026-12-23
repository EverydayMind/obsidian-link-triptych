import { setIcon, type TFile } from 'obsidian';
import { isMarkdownNote } from '../model/noteMerge';
import type { SimilarNote } from '../model/verbexNotes';
import type { Translator } from './cardList';

interface SimilarActions {
	toggle(): boolean;
	find(signal: AbortSignal, win: Window): Promise<SimilarNote[]> | null;
	open(file: TFile, event: MouseEvent): void;
	merge(file: TFile): void;
	resized(): void;
	focusCenter(): void;
}

/** Owns the similar notes strip and the request for its open list. */
export class SimilarNotes {
	readonly el: HTMLElement;
	private readonly toggle: HTMLButtonElement;
	private readonly body: HTMLElement;
	private readonly message: HTMLElement;
	private readonly items: HTMLElement;
	private readonly listeners: AbortController;
	private readonly buttons = new WeakMap<HTMLButtonElement, (event: MouseEvent) => void>();
	private request: AbortController | null = null;

	constructor(parent: HTMLElement, private readonly t: Translator, private readonly actions: SimilarActions) {
		this.el = parent.createDiv('lt-similar');
		this.toggle = this.el.createEl('button', {
			cls: 'lt-similar-toggle clickable-icon', attr: { type: 'button', 'aria-expanded': 'false' },
		});
		setIcon(this.toggle.createSpan({ cls: 'lt-similar-icon', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
		this.toggle.createSpan({ text: t('similarNotesTitle') });
		this.body = this.el.createDiv('lt-similar-body');
		this.body.hidden = true;
		this.message = this.body.createDiv({ cls: 'lt-similar-message', attr: { role: 'status' } });
		this.message.hidden = true;
		this.items = this.body.createDiv();
		this.listeners = new AbortController();
		const { signal } = this.listeners;
		this.el.addEventListener('click', event => {
			const target = event.target as Node | null;
			if (!target?.instanceOf(Element)) return;
			const button = target.closest('button');
			if (button === this.toggle) {
				if (!this.actions.toggle()) return;
				if (this.expanded) {
					this.collapse();
					this.toggle.focus();
				} else {
					this.reload();
				}
			} else if (button) this.buttons.get(button)?.(event);
		}, { signal });
		this.el.addEventListener('keydown', event => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopPropagation();
			if (this.expanded) {
				this.collapse();
				this.toggle.focus();
			} else this.actions.focusCenter();
		}, { signal });
	}

	get expanded(): boolean {
		return !this.body.hidden;
	}

	get focused(): boolean {
		return this.el.contains(this.el.doc.activeElement);
	}

	collapse(returnFocus = false): void {
		if (!this.expanded) return;
		const focused = this.body.contains(this.el.doc.activeElement);
		this.cancelRequest();
		this.body.hidden = true;
		this.toggle.setAttribute('aria-expanded', 'false');
		this.items.empty();
		this.setMessage('');
		this.actions.resized();
		if (returnFocus && focused) this.actions.focusCenter();
	}

	reload(): void {
		this.cancelRequest();
		const request = new AbortController();
		this.request = request;
		const notes = this.actions.find(request.signal, this.el.win);
		if (!notes) {
			this.request = null;
			return;
		}
		if (this.items.contains(this.el.doc.activeElement)) this.toggle.focus();
		this.body.hidden = false;
		this.toggle.setAttribute('aria-expanded', 'true');
		this.items.empty();
		this.setMessage(this.t('similarLoading'));
		this.actions.resized();
		void notes.then(list => {
			if (this.request !== request) return;
			for (const note of list) this.addNote(note);
			this.setMessage(list.length ? '' : this.t('similarEmpty'));
		}, () => {
			if (this.request === request) this.setMessage(this.t('similarError'));
		}).finally(() => {
			if (this.request !== request) return;
			this.request = null;
			this.actions.resized();
		});
	}

	detach(): void {
		this.cancelRequest();
		this.listeners.abort();
	}

	private cancelRequest(): void {
		this.request?.abort();
		this.request = null;
	}

	private setMessage(text: string): void {
		this.message.setText(text);
		this.message.hidden = text === '';
	}

	private addNote({ file, snippet }: SimilarNote): void {
		const markdown = isMarkdownNote(file);
		const item = this.items.createDiv('lt-similar-item');
		const open = item.createEl('button', { cls: 'lt-similar-open', attr: { type: 'button', title: file.path } });
		const name = markdown ? file.basename : file.name;
		open.createSpan('lt-similar-title').setText(name);
		open.createSpan('lt-similar-snippet').setText(snippet);
		this.buttons.set(open, event => this.actions.open(file, event));
		if (markdown) {
			const merge = item.createEl('button', { cls: 'lt-similar-merge', text: this.t('similarMerge'), attr: { type: 'button', 'aria-label': this.t('similarMergeLabel', { name }) } });
			this.buttons.set(merge, () => this.actions.merge(file));
		}
	}
}
