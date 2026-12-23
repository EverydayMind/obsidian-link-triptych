// @vitest-environment jsdom
import { TFile } from 'obsidian';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTranslator } from '../../src/i18n';
import type { SimilarNote } from '../../src/model/verbexNotes';
import { SimilarNotes } from '../../src/view/similarNotes';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));
afterEach(() => document.body.empty());

function fixture() {
	const actions = {
		toggle: vi.fn(() => true),
		find: vi.fn<(signal: AbortSignal, win: Window) => Promise<SimilarNote[]>>(async () => []),
		open: vi.fn(), merge: vi.fn(), resized: vi.fn(), focusCenter: vi.fn(),
	};
	const strip = new SimilarNotes(document.body, createTranslator('en'), actions);
	const toggle = strip.el.querySelector<HTMLButtonElement>('.lt-similar-toggle')!;
	const message = strip.el.querySelector<HTMLElement>('.lt-similar-message')!;
	return { actions, strip, toggle, message };
}

it('starts collapsed and renders plain-text results with the matching buttons', async () => {
	const f = fixture();
	const md = Reflect.construct(TFile, ['Folder/One.md']) as TFile;
	const pdf = Reflect.construct(TFile, ['Two.pdf']) as TFile;
	f.actions.find.mockResolvedValue([{ file: md, snippet: '<b>plain</b>' }, { file: pdf, snippet: 'Document' }]);
	expect(f.actions.find).not.toHaveBeenCalled();
	expect(f.toggle.getAttribute('aria-expanded')).toBe('false');
	expect(f.message.hidden).toBe(true);
	f.toggle.click();
	expect(f.toggle.getAttribute('aria-expanded')).toBe('true');
	expect(f.message.textContent).toBe('Searching…');
	expect(f.message.hidden).toBe(false);
	await vi.waitFor(() => expect(f.message.hidden).toBe(true));
	const titles = [...f.strip.el.querySelectorAll('.lt-similar-title')].map(el => el.textContent);
	expect(titles).toEqual(['One', 'Two.pdf']);
	const opens = f.strip.el.querySelectorAll<HTMLButtonElement>('.lt-similar-open');
	expect(opens[0]!.title).toBe(md.path);
	expect(opens[0]!.querySelector('.lt-similar-snippet')?.textContent).toBe('<b>plain</b>');
	expect(opens[0]!.querySelector('b')).toBeNull();
	const merges = f.strip.el.querySelectorAll<HTMLButtonElement>('.lt-similar-merge');
	expect(merges).toHaveLength(1);
	expect(merges[0]!.getAttribute('aria-label')).toBe('Merge with “One”…');
	expect(merges[0]!.parentElement).toBe(opens[0]!.parentElement);
	const click = new MouseEvent('click', { bubbles: true, ctrlKey: true });
	opens[0]!.dispatchEvent(click);
	merges[0]!.click();
	expect(f.actions.open).toHaveBeenCalledExactlyOnceWith(md, click);
	expect(f.actions.merge).toHaveBeenCalledExactlyOnceWith(md);
	expect(f.actions.resized).toHaveBeenCalledTimes(2);
});

it.each([['empty', 'No similar notes found.'], ['error', 'Could not get similar notes from Verbex.']])('shows the %s status', async (kind, message) => {
	const f = fixture();
	if (kind === 'error') f.actions.find.mockRejectedValue(new Error('Unavailable'));
	f.toggle.click();
	await vi.waitFor(() => expect(f.message.textContent).toBe(message));
	expect(f.message.hidden).toBe(false);
});

it('aborts on Escape, discards a late response and sends focus to the center on the second Escape', async () => {
	const f = fixture();
	let complete!: (notes: SimilarNote[]) => void;
	const late = new Promise<SimilarNote[]>(resolve => { complete = resolve; });
	f.actions.find.mockReturnValue(late);
	f.toggle.click();
	const [signal, win] = f.actions.find.mock.calls[0]!;
	expect(win).toBe(window);
	const escape = () => f.toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	escape();
	expect(signal.aborted).toBe(true);
	expect(f.toggle.getAttribute('aria-expanded')).toBe('false');
	expect(document.activeElement).toBe(f.toggle);
	expect(f.message.textContent).toBe('');
	complete([{ file: Reflect.construct(TFile, ['Late.md']), snippet: 'Late' }]);
	await late;
	expect(f.strip.el.querySelector('.lt-similar-item')).toBeNull();
	escape();
	expect(f.actions.focusCenter).toHaveBeenCalledTimes(1);
});

it('aborts work and removes the event listeners while keeping the departing strip in place', () => {
	const f = fixture();
	f.toggle.click();
	f.strip.detach();
	expect(f.actions.find.mock.calls[0]![0].aborted).toBe(true);
	f.toggle.click();
	f.toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	expect(f.actions.toggle).toHaveBeenCalledTimes(1);
	expect(f.actions.focusCenter).not.toHaveBeenCalled();
	expect(f.strip.el.isConnected).toBe(true);
	expect(f.toggle.getAttribute('aria-expanded')).toBe('true');
});
