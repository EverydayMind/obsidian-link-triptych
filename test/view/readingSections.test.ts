// @vitest-environment jsdom
import { TFile, type MarkdownPostProcessorContext } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { ReadingSections } from '../../src/view/readingSections';

describe('ReadingSections', () => {
	it('records and invalidates at callback time without reading section info until requested', () => {
		const original = Reflect.construct(TFile, ['Note.md']) as TFile;
		const replacement = Reflect.construct(TFile, ['Note.md']) as TFile;
		const resolve = vi.fn<(path: string) => TFile | null>(() => original);
		const invalidated = vi.fn();
		const sections = new ReadingSections(resolve, invalidated);
		const el = document.createElement('p');
		const getSectionInfo = vi.fn(() => ({ lineStart: 0, lineEnd: 2, text: 'text' }));
		const ctx = { sourcePath: 'Note.md', getSectionInfo } as unknown as MarkdownPostProcessorContext;
		expect(sections.info(el)).toBeNull();
		expect(() => sections.record(el, ctx)).not.toThrow();
		expect(resolve).toHaveBeenCalledExactlyOnceWith('Note.md');
		expect(invalidated).toHaveBeenCalledExactlyOnceWith(original);
		expect(getSectionInfo).not.toHaveBeenCalled();
		resolve.mockReturnValue(replacement);
		expect(sections.info(el)?.file).toBe(original);
		expect(getSectionInfo).toHaveBeenCalledExactlyOnceWith(el);
		expect(sections.info(el)).toEqual({ lineStart: 0, lineEnd: 2, text: 'text', file: original });
		sections.record(el, { ...ctx, getSectionInfo: () => ({ lineStart: 3, lineEnd: 3, text: 'new' }) });
		expect(sections.info(el)).toEqual({ lineStart: 3, lineEnd: 3, text: 'new', file: replacement });
	});

	it('invalidates the previous owner when an element is recorded for another file or for none', () => {
		const a = Reflect.construct(TFile, ['A.md']) as TFile;
		const b = Reflect.construct(TFile, ['B.md']) as TFile;
		const files = new Map([[a.path, a], [b.path, b]]);
		const invalidated = vi.fn();
		const sections = new ReadingSections(path => files.get(path) ?? null, invalidated);
		const el = document.createElement('p');
		const ctx = (sourcePath: string) => ({
			sourcePath, getSectionInfo: () => ({ lineStart: 0, lineEnd: 0, text: 'text' }),
		}) as unknown as MarkdownPostProcessorContext;
		sections.record(el, ctx(a.path));
		sections.record(el, ctx(a.path));
		expect(invalidated.mock.calls).toEqual([[a], [a]]);
		invalidated.mockClear();
		sections.record(el, ctx(b.path));
		expect(invalidated.mock.calls).toEqual([[b], [a]]);
		invalidated.mockClear();
		sections.record(el, ctx('Missing.md'));
		expect(invalidated.mock.calls).toEqual([[b]]);
		expect(sections.info(el)?.file).toBeNull();
	});

	it('keeps unresolved records unowned and treats missing renderer information as null', () => {
		const resolve = vi.fn(() => null);
		const invalidated = vi.fn();
		const sections = new ReadingSections(resolve, invalidated);
		const el = document.createElement('p');
		const ctx = {
			sourcePath: 'Missing.md', getSectionInfo: () => ({ lineStart: 1, lineEnd: 1, text: 'text' }),
		} as unknown as MarkdownPostProcessorContext;
		sections.record(el, ctx);
		expect(sections.info(el)).toEqual({ lineStart: 1, lineEnd: 1, text: 'text', file: null });
		expect(invalidated).not.toHaveBeenCalled();
		sections.record(el, { ...ctx, getSectionInfo: () => null });
		expect(sections.info(el)).toBeNull();
	});

	it('does not interrupt rendering if resolution or invalidation throws', () => {
		const el = document.createElement('p');
		const file = Reflect.construct(TFile, ['Note.md']) as TFile;
		const ctx = {
			sourcePath: 'Note.md', getSectionInfo: () => ({ lineStart: 0, lineEnd: 0, text: 'text' }),
		} as unknown as MarkdownPostProcessorContext;
		const failedResolve = new ReadingSections(() => { throw new Error('lookup'); }, vi.fn());
		expect(() => failedResolve.record(el, ctx)).not.toThrow();
		expect(failedResolve.info(el)?.file).toBeNull();
		const failedInvalidation = new ReadingSections(() => file, () => { throw new Error('invalidation'); });
		expect(() => failedInvalidation.record(el, ctx)).not.toThrow();
		expect(failedInvalidation.info(el)?.file).toBe(file);
	});
});
