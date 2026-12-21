// @vitest-environment jsdom
import { TFile, type MarkdownPostProcessorContext, type MarkdownSectionInformation } from 'obsidian';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as readingAnchors from '../../src/core/readingAnchors';
import type { CenterAnchor } from '../../src/model/types';
import { ReadingProbe, type ReadingEditionMemory } from '../../src/view/readingProbe';
import { ReadingSections } from '../../src/view/readingSections';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));
afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

type Occurrence = { id: string; line: number; link: string; display: string | null };
type Span = { line: number; endLine: number };
const occurrence = (id: string, display: string, line = 0): Occurrence => ({ id, display, line, link: 'Hub' });
const outgoing = (id: string): CenterAnchor => ({ id, kind: 'outgoing', from: 0, to: 0, line: 0, hidden: false });
const anchor = (kind: CenterAnchor['kind'], id: string = kind, from = 0): CenterAnchor =>
	({ id, kind, from, to: from, line: 0, hidden: false });
const point = (x: number, y: number) => ({ x, y, approx: false });
const noteFile = (path: string) => Reflect.construct(TFile, [path]) as TFile;
const rects = (...boxes: DOMRect[]) => boxes as unknown as DOMRectList;

function fixture(text: string, occurrences: Occurrence[] = []) {
	const scroller = document.body.createDiv('markdown-preview-view');
	const sizer = scroller.createDiv('markdown-preview-sizer');
	const file = noteFile('Note.md');
	const files = new Map([[file.path, file]]);
	const sections = new ReadingSections(path => files.get(path) ?? null, vi.fn());
	const model = {
		readingText: vi.fn<() => string | null>(() => text),
		readingLinks: vi.fn(() => occurrences),
		readingHeading: vi.fn<(from: number) => (Span & { heading: string }) | null>(() => null),
		readingBlock: vi.fn<(id: string) => Span | null>(() => null),
	};
	const edition: ReadingEditionMemory = {};
	const center = new DOMRect(0, 0, 400, 400);
	const makeProbe = (rect = center, memory = edition) => new ReadingProbe({ scroller, model, sections, file, edition: memory }, rect);
	const section = (lineStart = 0, lineEnd = lineStart, { path = file.path, rendered = text } = {}) => {
		const el = sizer.createDiv();
		const info = vi.fn<() => MarkdownSectionInformation | null>(() => ({ lineStart, lineEnd, text: rendered }));
		sections.record(el, { sourcePath: path, getSectionInfo: info } as unknown as MarkdownPostProcessorContext);
		return { el, info };
	};
	return { file, files, makeProbe, model, scroller, section, sections, sizer };
}

function renderLink(parent: HTMLElement, alias: string, x: number, y = 20) {
	const link = parent.createEl('a', { cls: 'internal-link', text: alias, attr: { 'data-href': 'Hub' } });
	vi.spyOn(link, 'getClientRects').mockReturnValue(rects(new DOMRect(1, 1, 2, 2), new DOMRect(x - 10, y - 5, 10, 10)));
	return link;
}

function box(element: HTMLElement, x: number, y: number, height = 20) {
	vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, 100, height));
}

function mockTextRects(tops: Record<string, number>) {
	const createRange = document.createRange.bind(document);
	return vi.spyOn(document, 'createRange').mockImplementation(() => {
		const range = createRange();
		return Object.assign(range, { getClientRects: () => {
			const top = tops[range.startContainer.textContent ?? ''];
			return top === undefined ? rects() : rects(new DOMRect(18, top, 60, 10));
		} });
	});
}

describe('ReadingProbe links', () => {
	it.each([['a', 'b'], ['a', 'a']])('pairs both occurrences by ID for aliases %s and %s', (first, second) => {
		const f = fixture(`[[Hub|${first}]] [[Hub|${second}]]`, [occurrence('0:9', first), occurrence('10:19', second)]);
		const { el, info } = f.section();
		renderLink(el, first, 110, 50);
		renderLink(el, second, 190, 80);
		const query = vi.spyOn(el, 'querySelectorAll');
		const probe = f.makeProbe();
		expect(probe.read(outgoing('10:19'), 'right')).toEqual(point(190, 80));
		expect(probe.read(outgoing('0:9'), 'right')).toEqual(point(110, 50));
		expect(probe.read(outgoing('0:8'), 'right')).toBeNull();
		expect(query).toHaveBeenCalledTimes(1);
		expect(info).toHaveBeenCalledTimes(1);
	});

	it.each([['missing', ['a']], ['generated', ['a', 'b', 'c']], ['substituted', ['a', 'c']], ['reversed', ['b', 'a']]] as const)(
		'rejects a section with %s links and keeps the other section', (_name, aliases) => {
			const f = fixture('[[Hub|a]] [[Hub|b]]\n[[Hub|c]]', [
				occurrence('0:9', 'a'), occurrence('10:19', 'b'), occurrence('20:29', 'c', 1),
			]);
			const first = f.section().el;
			for (const alias of aliases) renderLink(first, alias, 50);
			renderLink(f.section(1).el, 'c', 240, 120);
			const probe = f.makeProbe();
			expect(probe.read(outgoing('0:9'), 'right')).toBeNull();
			expect(probe.read(outgoing('10:19'), 'right')).toBeNull();
			expect(probe.read(outgoing('20:29'), 'right')).toEqual(point(240, 120));
		},
	);

	it.each([['%% [[Hub|a]] %%', 0, 0, 0], ['%%\n\n[[Hub|a]]\n%%', 0, 3, 2]] as const)(
		'rejects a generated lookalike in the closed comment %j', (text, start, end, line) => {
			const f = fixture(text, [occurrence('hidden', 'a', line)]);
			renderLink(f.section(start, end).el, 'a', 92);
			expect(f.makeProbe().read(outgoing('hidden'), 'right')).toBeNull();
		},
	);

	it.each([['`%%` [[Hub|a]]', 0], ['%% unclosed\n[[Hub|a]]', 1]] as const)(
		'accepts visible links near a non-comment delimiter in %j', (text, line) => {
			const f = fixture(text, [occurrence('visible', 'a', line)]);
			renderLink(f.section(line).el, 'a', 92);
			expect(f.makeProbe().read(outgoing('visible'), 'right')).toEqual(point(92, 20));
		},
	);

	it('indexes the link list once per list across frames and pairs sections from it', () => {
		const list = [occurrence('0:9', 'a'), occurrence('10:19', 'b', 1), occurrence('20:29', 'c', 1), occurrence('30:39', 'd', 3)];
		const f = fixture('[[Hub|a]]\n[[Hub|b]][[Hub|c]]\n\n[[Hub|d]]', list);
		renderLink(f.section(0).el, 'a', 90);
		const second = f.section(1, 2).el;
		renderLink(second, 'b', 100);
		renderLink(second, 'c', 110);
		renderLink(f.section(3).el, 'd', 120);
		const memory: ReadingEditionMemory = {};
		const indexes: Array<ReadingEditionMemory['links']> = [];
		for (let frame = 0; frame < 2; frame++) {
			const probe = f.makeProbe(undefined, memory);
			expect(probe.read(outgoing('20:29'), 'right')).toEqual(point(110, 20));
			expect(probe.read(outgoing('10:19'), 'right')).toEqual(point(100, 20));
			expect(probe.read(outgoing('30:39'), 'right')).toEqual(point(120, 20));
			expect(probe.read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
			indexes.push(memory.links);
		}
		expect(indexes[0]).toBeDefined();
		expect(indexes[1]).toBe(indexes[0]);
		expect(indexes[0]!.sorted).toBe(true);
		f.model.readingLinks.mockReturnValue([list[3]!, list[0]!]);
		const probe = f.makeProbe(undefined, memory);
		expect(probe.read(outgoing('30:39'), 'right')).toEqual(point(120, 20));
		expect(probe.read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
		expect(probe.read(outgoing('10:19'), 'right')).toBeNull();
		expect(memory.links?.sorted).toBe(false);
		// Another note without links: the old index and texts go once a probe is made, before any read.
		expect(memory.model).toBeDefined();
		f.model.readingLinks.mockReturnValue([]);
		f.model.readingText.mockReturnValue('Other note.');
		f.makeProbe(undefined, memory);
		expect(memory).toEqual({ file: f.file });
		// Another file with the same text: nothing kept for the first file stays.
		f.model.readingLinks.mockReturnValue(list);
		f.model.readingText.mockReturnValue('[[Hub|a]]\n[[Hub|b]][[Hub|c]]\n\n[[Hub|d]]');
		expect(f.makeProbe(undefined, memory).read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
		expect(Object.keys(memory).sort()).toEqual(['file', 'links', 'model', 'rendered']);
		const other = noteFile('Other.md');
		new ReadingProbe({ scroller: f.scroller, model: f.model, sections: f.sections, file: other, edition: memory }, new DOMRect(0, 0, 400, 400));
		expect(memory).toEqual({ file: other });
	});

	it('excludes links in all restricted subtrees, including rendered footnotes', () => {
		const f = fixture('[[Hub|a]]', [occurrence('0:9', 'a')]);
		const { el } = f.section();
		for (const cls of ['mod-header', 'mod-footer', 'mod-frontmatter', 'internal-embed', 'markdown-embed', 'metadata-container', 'footnotes']) {
			renderLink(el.createDiv(cls), 'a', 20);
		}
		renderLink(el, 'a', 156);
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toEqual(point(156, 20));
	});

	it('queries no section or computed style until an anchor needs one', () => {
		const f = fixture('[[Hub|a]]', [occurrence('0:9', 'a')]);
		const { info } = f.section();
		const query = vi.spyOn(f.scroller, 'querySelector');
		const style = vi.spyOn(window, 'getComputedStyle');
		const probe = f.makeProbe();
		expect(probe.read({ ...outgoing('0:9'), hidden: true }, 'right')).toBeNull();
		expect(query).not.toHaveBeenCalled();
		expect(info).not.toHaveBeenCalled();
		expect(style).not.toHaveBeenCalled();
	});
});

describe('ReadingProbe edition and ownership', () => {
	it('rejects overlap even when one of the owned sections has a stale edition', () => {
		const f = fixture('[[Hub|a]]', [occurrence('0:9', 'a')]);
		renderLink(f.section().el, 'a', 92);
		renderLink(f.section(0, 0, { rendered: 'stale' }).el, 'a', 180);
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toBeNull();
	});

	it('computes the model offsets once per model text across frames and compares each new rendered text', () => {
		const text = '[[Hub|a]]';
		const f = fixture(text, [occurrence('0:9', 'a')]);
		const { el, info } = f.section();
		renderLink(el, 'a', 90);
		const compare = vi.spyOn(readingAnchors, 'lineStarts');
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
		expect(compare).toHaveBeenCalledTimes(1);
		f.model.readingText.mockReturnValue(text + '\nnew');
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toBeNull();
		expect(compare).toHaveBeenCalledTimes(2);
		info.mockReturnValue({ text: text + '\nnew', lineStart: 0, lineEnd: 0 });
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
		expect(compare).toHaveBeenCalledTimes(2);
	});

	it('computes the model offsets once while sections of two renderer editions alternate on screen', () => {
		const f = fixture('[[Hub|a]]\n[[Hub|b]]\n[[Hub|c]]', [
			occurrence('0:9', 'a'), occurrence('10:19', 'b', 1), occurrence('20:29', 'c', 2),
		]);
		renderLink(f.section(0).el, 'a', 90);
		renderLink(f.section(1, 1, { rendered: 'old edition' }).el, 'b', 100);
		renderLink(f.section(2).el, 'c', 110);
		const starts = vi.spyOn(readingAnchors, 'lineStarts');
		const comments = vi.spyOn(readingAnchors, 'commentRanges');
		for (let frame = 0; frame < 2; frame++) {
			const probe = f.makeProbe();
			expect(probe.read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
			expect(probe.read(outgoing('10:19'), 'right')).toBeNull();
			expect(probe.read(outgoing('20:29'), 'right')).toEqual(point(110, 20));
		}
		expect(starts).toHaveBeenCalledTimes(1);
		expect(comments).toHaveBeenCalledTimes(1);
	});

	it('keeps owned sections before and after renaming through a remount and ignores replacement or unowned records', () => {
		const f = fixture('[[Hub|a]]\n[[Hub|b]]\n[[Hub|c]]\n[[Hub|d]]', [
			occurrence('0:9', 'a'), occurrence('10:19', 'b', 1), occurrence('20:29', 'c', 2), occurrence('30:39', 'd', 3),
		]);
		const oldPath = f.file.path;
		renderLink(f.section().el, 'a', 90);
		f.file.path = 'Renamed.md';
		f.files.set(f.file.path, f.file);
		f.files.set(oldPath, noteFile(oldPath));
		renderLink(f.section(1).el, 'b', 120);
		renderLink(f.section(2, 2, { path: oldPath }).el, 'c', 150);
		renderLink(f.section(3, 3, { path: 'Missing.md' }).el, 'd', 180);
		for (let mount = 0; mount < 2; mount++) {
			const probe = f.makeProbe(undefined, {});
			expect(probe.read(outgoing('0:9'), 'right')).toEqual(point(90, 20));
			expect(probe.read(outgoing('10:19'), 'right')).toEqual(point(120, 20));
			expect(probe.read(outgoing('20:29'), 'right')).toBeNull();
			expect(probe.read(outgoing('30:39'), 'right')).toBeNull();
		}
	});

	it('requires an owned current section for header endpoints and accepts a custom title', () => {
		const f = fixture('body');
		box(f.sizer.createDiv('inline-title'), 10, 10);
		box(f.sizer.createDiv('metadata-container'), 11, 11);
		const header = f.sizer.createDiv('mod-header');
		box(header.createDiv({ cls: 'inline-title', text: 'Custom display title' }), 40, 80);
		box(header.createDiv('metadata-container'), 60, 160);
		f.section(0, 0, { rendered: 'stale' });
		const foreign = noteFile('Other.md');
		f.files.set(foreign.path, foreign);
		f.section(0, 0, { path: foreign.path });
		const rejected = f.makeProbe();
		expect(rejected.read(anchor('title'), 'left')).toBeNull();
		expect(rejected.read(anchor('frontmatter'), 'right')).toBeNull();
		f.section();
		const accepted = f.makeProbe();
		expect(accepted.read(anchor('title'), 'right')).toEqual(point(40, 90));
		expect(accepted.read(anchor('frontmatter'), 'left')).toEqual(point(60, 170));
		expect(accepted.read(anchor('frontmatter'), 'right')).toEqual(point(160, 170));
		header.remove();
		expect(f.makeProbe().read(anchor('title'), 'left')).toBeNull();
		expect(f.makeProbe().read(anchor('frontmatter'), 'right')).toBeNull();
	});
});

describe('ReadingProbe positional anchors', () => {
	it.each([
		['## Alpha', 'Alpha', 0], ['Title\n-----', 'Title', 1], ['## **굵게**', '**굵게**', 0],
	] as const)('verifies heading attribute and span for %j', (text, name, endLine) => {
		const f = fixture(text);
		const { el, info } = f.section(0, endLine);
		f.model.readingHeading.mockImplementation(from => from === 0 ? { line: 0, endLine, heading: name } : null);
		const heading = el.createEl('h2', { attr: { 'data-heading': name } });
		heading.createSpan({ cls: 'collapse-indicator', text: 'collapse' });
		heading.createSpan({ cls: 'markdown-embed', text: 'embed' });
		heading.createEl('strong', { text: 'Visible heading' });
		el.createDiv('internal-embed').createEl('h2', { text: 'nested', attr: { 'data-heading': name } });
		mockTextRects({ collapse: 20, embed: 40, 'Visible heading': 60 });
		box(heading, 22, 15, 100);
		const target = anchor('heading', 'h:0');
		expect(f.makeProbe().read(target, 'left')).toEqual(point(22, 65));
		expect(f.makeProbe().read(anchor('heading', 'h:1', 1), 'left')).toBeNull();
		const extra = el.createEl('h2', { attr: { 'data-heading': name } });
		expect(f.makeProbe().read(target, 'left')).toBeNull();
		extra.remove();
		heading.setAttribute('data-heading', 'Visible heading');
		expect(f.makeProbe().read(target, 'left')).toBeNull();
		heading.setAttribute('data-heading', name);
		info.mockReturnValue({ text, lineStart: 0, lineEnd: endLine + 1 });
		expect(f.makeProbe().read(target, 'left')).toBeNull();
	});

	it.each([
		['callout', '> [!note]\n> Body ^whole', 1, 1, true],
		['single item', '- Body ^whole', 0, 0, true],
		['quote with a trailing ID', '> Body\n\n^whole', 0, 0, true],
		['leading embed', '![[Embedded]] Body ^whole', 0, 0, true],
		['list item in a list', '- Body ^whole\n- another', 1, 0, false],
		['item in a callout', '> [!note]\n> - Body ^whole', 1, 0, false],
	] as const)('requires an exact block section for %s', (name, text, sectionEnd, blockEnd, visible) => {
		const f = fixture(text);
		const { el, info } = f.section(0, sectionEnd);
		if (name === 'leading embed') el.createDiv({ cls: 'internal-embed', text: 'Embedded text' });
		el.append(document.createTextNode('  '));
		el.createSpan({ text: 'Body' });
		mockTextRects({ 'Embedded text': 15, Body: 70 });
		box(el, 17, 10, 100);
		f.model.readingBlock.mockImplementation(id => id === 'whole' ? { line: 0, endLine: blockEnd } : null);
		expect(f.makeProbe().read(anchor('block', 'b:whole'), 'left')).toEqual(visible ? point(17, 75) : null);
		expect(f.makeProbe().read(anchor('block', 'b:wrong'), 'left')).toBeNull();
		info.mockReturnValue({ text: 'old edition', lineStart: 0, lineEnd: sectionEnd });
		expect(f.makeProbe().read(anchor('block', 'b:whole'), 'left')).toBeNull();
	});

	it('requires a first nonempty text node outside collapse markers and embeds', () => {
		const f = fixture('![[Embedded]] ^id');
		const { el } = f.section();
		el.createDiv({ cls: 'markdown-embed', text: 'Embedded text' });
		el.createSpan({ cls: 'collapse-indicator', text: 'collapse' });
		el.append(document.createTextNode('  '));
		f.model.readingBlock.mockReturnValue({ line: 0, endLine: 0 });
		box(el, 17, 10);
		const range = mockTextRects({ 'Embedded text': 15, collapse: 25 });
		expect(f.makeProbe().read(anchor('block', 'b:id'), 'left')).toBeNull();
		expect(range).not.toHaveBeenCalled();
	});

	it('rejects a heading whose first text is hidden or clipped inside the heading element', () => {
		const f = fixture('## **Bold** rest');
		const { el } = f.section();
		const heading = el.createEl('h2', { attr: { 'data-heading': '**Bold** rest' } });
		const wrapper = heading.createSpan();
		const strong = wrapper.createEl('strong', { text: 'Bold' });
		heading.append(document.createTextNode(' rest'));
		box(heading, 20, 40);
		mockTextRects({ Bold: 40 });
		f.model.readingHeading.mockReturnValue({ heading: '**Bold** rest', line: 0, endLine: 0 });
		const target = anchor('heading', 'h:0');
		expect(f.makeProbe().read(target, 'left')).toEqual(point(20, 45));
		strong.style.visibility = 'hidden';
		expect(f.makeProbe().read(target, 'left')).toBeNull();
		strong.style.visibility = 'visible';
		// Overflow does not clip an inline box, even a 0x0 one (jsdom's default box).
		strong.style.display = 'inline';
		strong.style.overflow = 'hidden';
		expect(f.makeProbe().read(target, 'left')).toEqual(point(20, 45));
		box(wrapper, 10, 0, 30);
		Object.defineProperties(wrapper, {
			clientLeft: { value: 0 }, clientTop: { value: 0 }, clientWidth: { value: 100 }, clientHeight: { value: 30 },
		});
		wrapper.style.display = 'inline-block';
		wrapper.style.overflow = 'hidden';
		expect(f.makeProbe().read(target, 'left')).toBeNull();
		box(wrapper, 10, 30, 30);
		expect(f.makeProbe().read(target, 'left')).toEqual(point(20, 45));
	});

	it('rejects a multiline positional anchor when another section overlaps its final line', () => {
		const f = fixture('Title\n-----');
		const { el } = f.section(0, 1);
		box(el.createEl('h2', { text: 'Title', attr: { 'data-heading': 'Title' } }), 20, 40);
		mockTextRects({ Title: 40 });
		f.model.readingHeading.mockReturnValue({ heading: 'Title', line: 0, endLine: 1 });
		expect(f.makeProbe().read(anchor('heading', 'h:0'), 'left')).toEqual(point(20, 45));
		f.section(1);
		expect(f.makeProbe().read(anchor('heading', 'h:0'), 'left')).toBeNull();
	});
});

describe('ReadingProbe visibility', () => {
	it('clips each axis to the overflow ancestor client box and reads styles once per frame', () => {
		const f = fixture('[[Hub|a]] [[Hub|b]]', [occurrence('0:9', 'a'), occurrence('10:19', 'b')]);
		const wrapper = f.section().el.createDiv();
		box(wrapper, 20, 40, 90);
		Object.defineProperties(wrapper, {
			clientLeft: { value: 5 }, clientTop: { value: 10 }, clientWidth: { value: 75 }, clientHeight: { value: 65 },
		});
		wrapper.style.overflowY = 'hidden';
		const first = renderLink(wrapper, 'a', 145, 45);
		const second = renderLink(wrapper, 'b', 145, 75);
		const getStyle = vi.spyOn(window, 'getComputedStyle');
		const probe = f.makeProbe();
		expect(probe.read(outgoing('0:9'), 'right')).toBeNull();
		expect(probe.read(outgoing('10:19'), 'right')).toEqual(point(145, 75));
		expect(probe.read(outgoing('10:19'), 'right')).toEqual(point(145, 75));
		expect(getStyle.mock.calls.filter(([el]) => el === wrapper || el === first || el === second).map(([el]) => el))
			.toEqual([first, wrapper, second]);
		wrapper.style.overflowX = 'hidden';
		expect(f.makeProbe().read(outgoing('10:19'), 'right')).toBeNull();
		vi.mocked(first.getClientRects).mockReturnValue(rects(new DOMRect(14, 65, 10, 10)));
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toBeNull();
	});

	it('clips only boxes overflow applies to: not rows, row groups or inline boxes, but a fieldset computed inline', () => {
		const f = fixture('[[Hub|a]]', [occurrence('0:9', 'a')]);
		const wrapper = f.section().el.createDiv();
		box(wrapper, 20, 40, 20);
		Object.defineProperties(wrapper, {
			clientLeft: { value: 0 }, clientTop: { value: 0 }, clientWidth: { value: 100 }, clientHeight: { value: 20 },
		});
		wrapper.style.overflow = 'hidden';
		// An inline box clips nothing: it has no client area. (jsdom leaves the default display empty.)
		const strong = wrapper.createEl('strong');
		strong.style.overflow = 'hidden';
		const inlineBox = vi.spyOn(strong, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 90, 60, 20));
		renderLink(strong, 'a', 60, 100);
		const read = () => f.makeProbe().read(outgoing('0:9'), 'right');
		// Measured in Obsidian 1.14.4: rows and row groups have a client area and do not clip; blocks and cells clip.
		strong.style.display = 'inline';
		for (const display of ['table-row', 'table-row-group', 'contents']) {
			wrapper.style.display = display;
			expect(read()).toEqual(point(60, 100));
		}
		for (const display of ['block', 'table-cell']) {
			wrapper.style.display = display;
			expect(read()).toBeNull();
		}
		// The block scaled 2x by a CSS transform: its 100x20 client area covers 200x40 on screen, and the link end
		// (60, 100) lies outside the unscaled area on both axes.
		wrapper.style.display = 'block';
		Object.defineProperties(wrapper, { offsetWidth: { value: 100, configurable: true }, offsetHeight: { value: 20, configurable: true } });
		vi.mocked(wrapper.getBoundingClientRect).mockReturnValue(new DOMRect(-60, 70, 200, 40));
		expect(read()).toEqual(point(60, 100));
		vi.mocked(wrapper.getBoundingClientRect).mockReturnValue(new DOMRect(20, 40, 100, 20));
		wrapper.style.display = 'table-row';
		for (const display of ['inline list-item', 'ruby', 'ruby-text']) {
			strong.style.display = display;
			expect(read()).toEqual(point(60, 100));
		}
		// An inline box clips nothing even when it is 0x0 (font-size 0, an absolute child: measured).
		strong.style.display = 'inline';
		inlineBox.mockReturnValue(new DOMRect(10, 90, 0, 0));
		expect(read()).toEqual(point(60, 100));
		strong.style.display = 'inline-block';
		expect(read()).toBeNull();
		// A fieldset keeps a computed inline display though laid out as a block, and clips: with a border and an
		// empty client area (measured: border box 3x3, client 0x0), and at its client area.
		strong.style.display = 'inline';
		const fieldset = wrapper.createEl('fieldset');
		fieldset.style.display = 'inline';
		fieldset.style.overflow = 'hidden';
		fieldset.append(strong);
		// The link end (60, 100) lies in the border box, outside the empty client area.
		const fieldsetBox = vi.spyOn(fieldset, 'getBoundingClientRect').mockReturnValue(new DOMRect(58, 98, 3, 3));
		const client = { left: 1, top: 1, width: 0, height: 0 };
		Object.defineProperties(fieldset, {
			clientLeft: { get: () => client.left }, clientTop: { get: () => client.top },
			clientWidth: { get: () => client.width }, clientHeight: { get: () => client.height },
		});
		expect(read()).toBeNull();
		fieldsetBox.mockReturnValue(new DOMRect(10, 90, 80, 22));
		Object.assign(client, { width: 78, height: 20 });
		expect(read()).toEqual(point(60, 100));
		fieldsetBox.mockReturnValue(new DOMRect(10, 70, 80, 22));
		expect(read()).toBeNull();
	});

	it('clips a first text at an outermost svg client area, at any size, and not at the SVG elements inside it', () => {
		const f = fixture('## Bold rest');
		const { el } = f.section();
		const heading = el.createEl('h2', { attr: { 'data-heading': 'Bold rest' } });
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
		text.textContent = 'Bold';
		svg.append(text);
		heading.append(svg, document.createTextNode(' rest'));
		box(heading, 20, 40);
		const tops = { Bold: 40 };
		const createRange = document.createRange.bind(document);
		vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
			getClientRects: () => rects(new DOMRect(20, tops.Bold, 30, 10)),
		}));
		f.model.readingHeading.mockReturnValue({ heading: 'Bold rest', line: 0, endLine: 0 });
		const read = () => f.makeProbe().read(anchor('heading', 'h:0'), 'left');
		// Measured in Obsidian 1.14.4: an svg computes inline and hides overflow by default.
		svg.style.display = 'inline';
		svg.style.overflow = 'hidden';
		vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 300, 20));
		const client = { top: 0, width: 300, height: 20 };
		Object.defineProperties(svg, {
			clientLeft: { value: 0 }, clientTop: { get: () => client.top },
			clientWidth: { get: () => client.width }, clientHeight: { get: () => client.height },
		});
		expect(read()).toEqual(point(20, 45));
		tops.Bold = 70;
		expect(read()).toBeNull();
		tops.Bold = 40;
		Object.assign(client, { width: 0, height: 0 });
		expect(read()).toBeNull();
		// Scaled 2x by a CSS transform, the border box doubles but the client sizes do not (measured).
		Object.assign(client, { width: 300, height: 20 });
		vi.mocked(svg.getBoundingClientRect).mockReturnValue(new DOMRect(20, 40, 600, 40));
		tops.Bold = 70;
		expect(read()).toEqual(point(20, 75));
		tops.Bold = 90;
		expect(read()).toBeNull();
		vi.mocked(svg.getBoundingClientRect).mockReturnValue(new DOMRect(20, 40, 300, 20));
		tops.Bold = 40;
		// A nested svg has no client area (measured): not judged.
		const nested = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		nested.style.display = 'inline';
		nested.style.overflow = 'hidden';
		nested.append(text);
		svg.append(nested);
		expect(read()).toEqual(point(20, 45));
		// Borders of 10px above and 30px below a 20px client area, untransformed: the area is 50-70.
		svg.append(text);
		nested.remove();
		svg.style.borderTop = '10px solid black';
		svg.style.borderBottom = '30px solid black';
		client.top = 10;
		vi.mocked(svg.getBoundingClientRect).mockReturnValue(new DOMRect(20, 40, 300, 60));
		tops.Bold = 55;
		expect(read()).toEqual(point(20, 60));
		tops.Bold = 71;
		expect(read()).toBeNull();
	});

	it('scales a client area only beyond whole-pixel rounding, and an empty one hides its own edge', () => {
		const f = fixture('[[Hub|a]]', [occurrence('0:9', 'a')]);
		const block = f.section().el.createDiv();
		block.style.display = 'inline-block';
		block.style.overflow = 'hidden';
		const m = { clientLeft: 10, clientTop: 0, clientWidth: 5, clientHeight: 20, offsetWidth: 20, offsetHeight: 20 };
		for (const key of Object.keys(m) as Array<keyof typeof m>) Object.defineProperty(block, key, { get: () => m[key] });
		const rect = vi.spyOn(block, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 90, 20.25, 20));
		renderLink(block, 'a', 30.0625, 100);
		const read = () => f.makeProbe().read(outgoing('0:9'), 'right');
		// A border box of 20.25 against an offset width of 20 is rounding: the client area starts at 30.
		expect(read()).toEqual(point(30.0625, 100));
		// A client area empty along one axis and starting exactly at the link end hides it, along either axis.
		Object.assign(m, { clientLeft: 1, clientTop: 1, clientWidth: 0, clientHeight: 20, offsetWidth: 2, offsetHeight: 22 });
		rect.mockReturnValue(new DOMRect(29.0625, 99, 2, 22));
		expect(read()).toBeNull();
		Object.assign(m, { clientWidth: 20, clientHeight: 0, offsetWidth: 22, offsetHeight: 2 });
		rect.mockReturnValue(new DOMRect(29.0625, 99, 22, 2));
		expect(read()).toBeNull();
		Object.assign(m, { clientHeight: 20, offsetHeight: 22 });
		rect.mockReturnValue(new DOMRect(29.0625, 99, 22, 22));
		expect(read()).toEqual(point(30.0625, 100));
	});

	it('rejects invisible, zero-height or offscreen links and allows visible overflow', () => {
		const f = fixture('[[Hub|a]]', [occurrence('0:9', 'a')]);
		const wrapper = f.section().el.createDiv();
		box(wrapper, 20, 50);
		wrapper.style.overflow = 'visible';
		const el = renderLink(wrapper, 'a', 320, 200);
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toEqual(point(320, 200));
		el.style.visibility = 'hidden';
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toBeNull();
		el.style.visibility = 'visible';
		expect(f.makeProbe(new DOMRect(0, 0, 400, 100)).read(outgoing('0:9'), 'right')).toBeNull();
		expect(f.makeProbe(new DOMRect(0, 0, 400, 0)).read(outgoing('0:9'), 'right')).toBeNull();
		vi.mocked(el.getClientRects).mockReturnValue(rects(new DOMRect(200, 20, 100, 0)));
		expect(f.makeProbe().read(outgoing('0:9'), 'right')).toBeNull();
	});
});
