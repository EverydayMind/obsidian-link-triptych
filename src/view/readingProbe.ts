import type { TFile } from 'obsidian';
import { commentRanges, lineStarts, rangeOverlaps, sameLinks, sectionAt, sectionRange } from '../core/readingAnchors';
import type { Side } from '../core/types';
import type { TriptychModel } from '../model/triptychModel';
import type { CenterAnchor } from '../model/types';
import type { CenterProbe } from './anchorProbe';
import type { ReadingSections } from './readingSections';

const excluded = '.mod-header, .mod-footer, .mod-frontmatter, .internal-embed, .markdown-embed, .metadata-container, .footnotes';
const excludedText = excluded + ', .collapse-indicator';

type ReadingModel = Pick<TriptychModel, 'readingText' | 'readingLinks' | 'readingHeading' | 'readingBlock'>;
type ReadingLinks = ReturnType<ReadingModel['readingLinks']>;

interface ReadingEdition {
	modelText: string;
	matches: boolean;
	starts: number[];
	comments: ReturnType<typeof commentRanges>;
}

/** Kept by the frame across probes for one file: the offsets of one model text, and the rendered texts last compared with it. */
export interface ReadingEditionMemory {
	file?: TFile;
	model?: { text: string; starts: number[]; comments: ReturnType<typeof commentRanges> };
	rendered?: Array<{ text: string; matches: boolean }>;
	/** Positions by occurrence ID of the model's current link list, and whether its lines ascend. */
	links?: { list: ReadingLinks; ids: Map<string, number>; sorted: boolean };
}

// Sections of a few renderer editions can be on screen together after an edit.
const RENDERED_MEMORY = 4;

// Overflow does not apply to table rows, row and column groups, or an element without a box: Chromium
// clips none of them (measured in Obsidian 1.14.4), though rows and row groups have a client area.
const UNCLIPPED_DISPLAY = new Set(['contents', 'table-row', 'table-row-group', 'table-header-group', 'table-footer-group',
	'table-column', 'table-column-group']);
// Nor to inline HTML boxes (computed inline, inline list-item, ruby, ruby-text), whatever their size, even 0x0;
// details, summary and marquee among them. Chromium computes block or inline-block for the elements it lays out
// as blocks (floats, absolute boxes, buttons, legends), except a fieldset: it keeps inline and clips, with or
// without a client area. An outermost svg (computed inline) clips to its client area at any size, like a block.
// The SVG elements inside it lay out in SVG user space with no client area to judge by: not judged (a nested
// svg clips there; the reading renderer drops foreignObject). All measured the same way.
const INLINE_DISPLAY = new Set(['inline', 'inline list-item']);
const SVG_NS = 'http://www.w3.org/2000/svg';

export interface ReadingInput {
	scroller: HTMLElement;
	model: ReadingModel;
	sections: ReadingSections;
	file: TFile;
	edition: ReadingEditionMemory;
}

interface Section {
	el: HTMLElement;
	lineStart: number;
	lineEnd: number;
	edition: ReadingEdition;
}

/** The first line box of the first text outside collapse markers and embeds, with the element holding it. */
function firstText(el: HTMLElement): { rect: DOMRect; parent: HTMLElement } | undefined {
	const win = el.win as Window & { NodeFilter: typeof NodeFilter };
	const walker = el.doc.createTreeWalker(el, win.NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent = node.parentElement;
		if (!node.textContent?.trim() || !parent || parent.closest(excludedText)) continue;
		const range = el.doc.createRange();
		range.selectNodeContents(node);
		const rect = range.getClientRects()[0];
		return rect ? { rect, parent } : undefined;
	}
}

/** Samples visible anchors confirmed by the source and the reading renderer in this frame. */
export class ReadingProbe implements CenterProbe {
	private sections: Section[] | null = null;
	private sizer: Element | null = null;
	private readonly links = new Map<Section, Map<string, HTMLElement>>();
	private readonly styles = new Map<HTMLElement, CSSStyleDeclaration>();

	constructor(private readonly input: ReadingInput, private readonly center: DOMRect) {
		// Another note or edition: drop what was kept for the previous one, even before anything is read again.
		const memory = input.edition;
		if (memory.file !== input.file) {
			for (const key of Object.keys(memory) as Array<keyof ReadingEditionMemory>) delete memory[key];
			memory.file = input.file;
		}
		if (memory.links && memory.links.list !== input.model.readingLinks()) delete memory.links;
		if (memory.model && memory.model.text !== input.model.readingText()) {
			delete memory.model;
			delete memory.rendered;
		}
	}

	/** Measures the endpoint of a verified and visible anchor. */
	read(anchor: CenterAnchor, side: Side): { x: number; y: number; approx: false } | null {
		if (anchor.hidden || this.center.height <= 0) return null;
		switch (anchor.kind) {
			case 'outgoing': {
				const el = this.outgoing(anchor.id);
				const rects = el?.getClientRects();
				const box = rects?.[rects.length - 1];
				return el && box ? this.visiblePoint(el, box.right, box) : null;
			}
			case 'heading':
			case 'block': {
				const el = this.positional(anchor);
				const first = el && firstText(el);
				const box = el && first ? el.getBoundingClientRect() : null;
				return el && first && box && box.height > 0 && this.textVisible(el, first)
					? this.visiblePoint(el, box.left, first.rect) : null;
			}
			case 'title':
			case 'frontmatter': {
				const el = this.header(anchor.kind);
				const box = el?.getBoundingClientRect();
				return el && box ? this.visiblePoint(el, anchor.kind === 'title' || side === 'left' ? box.left : box.right, box) : null;
			}
		}
	}

	private readSections(): Section[] {
		if (this.sections) return this.sections;
		const sections: Section[] = this.sections = [];
		const { model, scroller, file, sections: registry } = this.input;
		const modelText = model.readingText();
		if (modelText === null) return sections;
		this.sizer = scroller.querySelector(':scope > .markdown-preview-sizer');
		for (const el of Array.from(this.sizer?.children ?? [])) {
			if (!el.instanceOf(HTMLElement)) continue;
			const info = registry.info(el);
			if (info?.file !== file) continue;
			sections.push({ el, lineStart: info.lineStart, lineEnd: info.lineEnd, edition: this.compare(info.text, modelText) });
		}
		return sections;
	}

	private compare(renderedText: string, modelText: string): ReadingEdition {
		const memory = this.input.edition;
		if (memory.model?.text !== modelText) {
			memory.model = { text: modelText, starts: lineStarts(modelText), comments: commentRanges(modelText) };
			memory.rendered = [];
		}
		const rendered = memory.rendered ??= [];
		let entry = rendered.find(item => item.text === renderedText);
		if (!entry) {
			entry = { text: renderedText, matches: renderedText === modelText };
			rendered.unshift(entry);
			rendered.length = Math.min(rendered.length, RENDERED_MEMORY);
		}
		const { starts, comments } = memory.model;
		return { modelText, matches: entry.matches, starts, comments };
	}

	private section(line: number): Section | undefined {
		const sections = this.readSections();
		const section = sections[sectionAt(sections, line)];
		return section?.edition.matches ? section : undefined;
	}

	private outgoing(id: string): HTMLElement | undefined {
		const { list, ids } = this.linkIndex();
		const index = ids.get(id);
		const occurrence = index === undefined ? undefined : list[index];
		if (!occurrence) return undefined;
		const section = this.section(occurrence.line);
		if (!section) return undefined;
		let pairs = this.links.get(section);
		if (!pairs) {
			pairs = new Map();
			this.links.set(section, pairs);
			const { el, lineStart, lineEnd, edition: { modelText, starts, comments } } = section;
			if (starts[lineStart] === undefined || starts[lineEnd] === undefined) return undefined;
			const [from, to] = sectionRange(modelText, starts, lineStart, lineEnd);
			if (rangeOverlaps(comments, from, to)) return undefined;
			const model = this.linksOn(lineStart, lineEnd);
			const elements = this.candidates(el, 'a.internal-link[data-href]');
			const rendered = elements.map(link => ({ href: link.getAttribute('data-href') ?? '', text: link.textContent ?? '' }));
			if (sameLinks(model, rendered)) {
				for (const [index, link] of model.entries()) pairs.set(link.id, elements[index]!);
			}
		}
		return pairs.get(id);
	}

	private positional(anchor: CenterAnchor): HTMLElement | undefined {
		const { model } = this.input;
		const heading = anchor.kind === 'heading' ? model.readingHeading(anchor.from) : null;
		const span = anchor.kind === 'heading' ? heading : model.readingBlock(anchor.id.slice(2));
		if (!span) return undefined;
		const section = this.section(span.line);
		if (!section || section.lineStart !== span.line || section.lineEnd !== span.endLine) return undefined;
		if (this.readSections().some(other => other !== section
			&& other.lineStart <= span.endLine && other.lineEnd >= span.line)) return undefined;
		if (!heading) return section.el.closest(excluded) ? undefined : section.el;
		const candidates = this.candidates(section.el, '[data-heading]');
		return candidates.length === 1 && candidates[0]?.getAttribute('data-heading') === heading.heading
			? candidates[0] : undefined;
	}

	private header(kind: 'title' | 'frontmatter'): HTMLElement | null | undefined {
		if (!this.readSections().some(section => section.edition.matches)) return null;
		const selector = kind === 'title' ? '.inline-title' : '.metadata-container';
		return this.sizer?.querySelector<HTMLElement>(':scope > .mod-header ' + selector);
	}

	private candidates(el: HTMLElement, selector: string): HTMLElement[] {
		return Array.from(el.querySelectorAll(selector)).filter((candidate): candidate is HTMLElement =>
			candidate.instanceOf(HTMLElement) && !candidate.closest(excluded));
	}

	private style(el: HTMLElement): CSSStyleDeclaration {
		let style = this.styles.get(el);
		if (!style) {
			style = el.win.getComputedStyle(el);
			this.styles.set(el, style);
		}
		return style;
	}

	private visiblePoint(el: HTMLElement, x: number, box: DOMRect): { x: number; y: number; approx: false } | null {
		const { center } = this;
		const y = (box.top + box.bottom) / 2;
		if (box.height <= 0 || x < center.left || x > center.right || y < center.top || y > center.bottom
			|| this.style(el).visibility !== 'visible') return null;
		const { scroller } = this.input;
		for (let parent = el.parentElement; parent; parent = parent.parentElement) {
			if (this.clips(parent, x, y)) return null;
			if (parent === scroller) return { x, y, approx: false };
		}
		return null;
	}

	/** Whether the first text of a positional anchor is visible inside the anchor element, which is checked on its own. */
	private textVisible(el: HTMLElement, { rect, parent }: { rect: DOMRect; parent: HTMLElement }): boolean {
		if (this.style(parent).visibility !== 'visible') return false;
		const x = rect.left + Math.min(1, rect.width / 2);
		const y = (rect.top + rect.bottom) / 2;
		for (let node: HTMLElement | null = parent; node; node = node.parentElement) {
			if (this.clips(node, x, y)) return false;
			if (node === el) return true;
		}
		return false;
	}

	/** Whether an overflow-clipping element hides a point outside its inner (client) area. */
	private clips(el: HTMLElement, x: number, y: number): boolean {
		const style = this.style(el);
		const clipX = (style.overflowX || style.overflow || 'visible') !== 'visible';
		const clipY = (style.overflowY || style.overflow || 'visible') !== 'visible';
		if ((!clipX && !clipY) || UNCLIPPED_DISPLAY.has(style.display)) return false;
		const { display } = style;
		if (el.namespaceURI === SVG_NS) {
			if ((el as Element as SVGElement).ownerSVGElement) return false;
		} else if ((INLINE_DISPLAY.has(display) || display.startsWith('ruby')) && el.tagName !== 'FIELDSET') return false;
		const rect = el === this.input.scroller ? this.center : el.getBoundingClientRect();
		// A CSS transform scales the border box on screen but not the client or offset sizes (measured): scale the
		// client area alike. Those sizes are whole pixels, so a difference under 1px is rounding, not a scale. An
		// svg has no offset sizes: its border box is the client area and its borders.
		const border = (side: string) => parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
		const html = el.namespaceURI !== SVG_NS;
		const boxWidth = html ? el.offsetWidth : el.clientWidth + border('left') + border('right');
		const boxHeight = html ? el.offsetHeight : el.clientHeight + border('top') + border('bottom');
		const scale = (screen: number, box: number) => (box > 0 && Math.abs(screen - box) >= 1 ? screen / box : 1);
		const sx = scale(rect.width, boxWidth);
		const sy = scale(rect.height, boxHeight);
		const left = rect.left + el.clientLeft * sx;
		const top = rect.top + el.clientTop * sy;
		const width = el.clientWidth * sx;
		const height = el.clientHeight * sy;
		// An empty client area hides everything along that axis, a point on its edge too.
		return (clipX && (width <= 0 || x < left || x > left + width)) || (clipY && (height <= 0 || y < top || y > top + height));
	}

	/** Indexes the model's link list once per list, kept by the frame across probes. */
	private linkIndex(): NonNullable<ReadingEditionMemory['links']> {
		const list = this.input.model.readingLinks();
		const memory = this.input.edition;
		if (memory.links?.list !== list) {
			const ids = new Map<string, number>();
			let sorted = true;
			list.forEach((link, index) => {
				ids.set(link.id, index);
				if (index > 0 && link.line < list[index - 1]!.line) sorted = false;
			});
			memory.links = { list, ids, sorted };
		}
		return memory.links;
	}

	/** The model links whose occurrence starts on one of the lines, in offset order. */
	private linksOn(lineStart: number, lineEnd: number): ReadingLinks {
		const { list, sorted } = this.linkIndex();
		if (!sorted) return list.filter(({ line }) => line >= lineStart && line <= lineEnd);
		let low = 0;
		let high = list.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (list[mid]!.line < lineStart) low = mid + 1;
			else high = mid;
		}
		let end = low;
		while (end < list.length && list[end]!.line <= lineEnd) end++;
		return list.slice(low, end);
	}
}
