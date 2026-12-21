// @vitest-environment jsdom

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
	anchorFlashField,
	anchorHighlightExtension,
	highlightedRanges,
	setAnchorFlash,
	setAnchorHighlights,
} from '../../src/editor/anchorHighlight';

describe('anchorFlashField', () => {
	it('renders the flash independently of hover, maps edits and clears with null', () => {
		const { view } = createHighlightView('hover flash');
		const hover = { from: 0, to: 5, cardKey: 'hover' };
		const flash = { from: 6, to: 11 };
		view.dispatch({ effects: [setAnchorHighlights.of([hover]), setAnchorFlash.of(flash)] });
		expect(view.contentDOM.querySelector('.lt-anchor-flash')?.textContent).toBe('flash');
		view.dispatch({ effects: setAnchorHighlights.of([]) });
		expect(view.state.field(anchorFlashField).size).toBe(1);
		view.dispatch({ changes: { from: 0, insert: 'New ' } });
		const mark = view.state.field(anchorFlashField).iter();
		expect({ from: mark.from, to: mark.to }).toEqual({ from: 10, to: 15 });
		view.dispatch({ effects: [setAnchorHighlights.of([{ ...hover, from: 4, to: 9 }]), setAnchorFlash.of(null)] });
		expect(view.contentDOM.querySelector('.lt-anchor-flash')).toBeNull();
		expect(view.contentDOM.querySelector('.lt-anchor-hl')?.textContent).toBe('hover');
		view.dispatch({ effects: setAnchorFlash.of({ from: 10, to: 15 }) });
		view.dispatch({ changes: { from: 10, to: 15 } });
		expect(view.state.field(anchorFlashField).size).toBe(0);
	});

	it.each([{ from: -1, to: 2 }, { from: 0, to: 5 }, { from: 0.5, to: 2 }, { from: 0, to: 2.5 }, { from: 2, to: 2 }])
	('does not add a mark for invalid bounds $from..$to', range => {
		const state = EditorState.create({ doc: 'text', extensions: anchorHighlightExtension() });
		const next = state.update({ effects: setAnchorFlash.of(range) }).state;
		expect(next.field(anchorFlashField).size).toBe(0);
	});
});

let origGetClientRects: PropertyDescriptor | undefined;
let origGetBoundingClientRect: PropertyDescriptor | undefined;

const mountedViews: Array<{ view: EditorView; host: HTMLElement }> = [];

function createHighlightView(doc: string): { view: EditorView; host: HTMLElement } {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const view = new EditorView({
		state: EditorState.create({
			doc,
			extensions: [anchorHighlightExtension()],
		}),
		parent: host,
	});
	const entry = { view, host };
	mountedViews.push(entry);
	return entry;
}

beforeAll(() => {
	origGetClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
	origGetBoundingClientRect = Object.getOwnPropertyDescriptor(
		Range.prototype,
		'getBoundingClientRect',
	);
	const emptyRect = (): DOMRect => {
		const rect = {
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 0,
			bottom: 0,
			width: 0,
			height: 0,
			toJSON() {
				return this;
			},
		};
		return rect as DOMRect;
	};
	const emptyRectList = (): DOMRectList => {
		const list = {
			length: 0,
			item(): DOMRect | null {
				return null;
			},
			[Symbol.iterator]: function* () {
				// Empty iterator.
			},
		};
		return list as unknown as DOMRectList;
	};
	Range.prototype.getClientRects = emptyRectList;
	Range.prototype.getBoundingClientRect = emptyRect;
});

afterAll(() => {
	if (origGetClientRects !== undefined) {
		Object.defineProperty(Range.prototype, 'getClientRects', origGetClientRects);
	} else {
		Reflect.deleteProperty(Range.prototype, 'getClientRects');
	}
	if (origGetBoundingClientRect !== undefined) {
		Object.defineProperty(
			Range.prototype,
			'getBoundingClientRect',
			origGetBoundingClientRect,
		);
	} else {
		Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
	}
});

afterEach(() => {
	while (mountedViews.length > 0) {
		const item = mountedViews.pop();
		if (item !== undefined) {
			item.view.destroy();
			item.host.remove();
		}
	}
});

describe('anchorHighlight', () => {
	it('sets and reads highlight ranges and returns empty array when extension is absent', () => {
		const plainState = EditorState.create({ doc: 'plain text' });
		expect(highlightedRanges(plainState)).toEqual([]);

		const { view } = createHighlightView('Alpha [[Beta]] and [[Gamma]]');
		expect(highlightedRanges(view.state)).toEqual([]);

		view.dispatch({
			effects: setAnchorHighlights.of([
				{ from: 6, to: 14, cardKey: 'right:beta' },
				{ from: 19, to: 28, cardKey: 'right:gamma' },
			]),
		});

		expect(highlightedRanges(view.state)).toEqual([
			{ from: 6, to: 14, cardKey: 'right:beta' },
			{ from: 19, to: 28, cardKey: 'right:gamma' },
		]);
	});

	it('filters out empty, inverted, and out-of-bounds ranges', () => {
		const doc = '0123456789';
		const { view } = createHighlightView(doc);

		view.dispatch({
			effects: setAnchorHighlights.of([
				{ from: 2, to: 2, cardKey: 'empty' },
				{ from: 5, to: 3, cardKey: 'inverted' },
				{ from: -1, to: 4, cardKey: 'negative' },
				{ from: 5, to: 11, cardKey: 'past-end' },
				{ from: 10, to: 10, cardKey: 'empty-end' },
				{ from: 1.5, to: 4, cardKey: 'non-integer' },
				{ from: 2, to: 6, cardKey: 'valid' },
			]),
		});

		expect(highlightedRanges(view.state)).toEqual([
			{ from: 2, to: 6, cardKey: 'valid' },
		]);
	});

	it('accepts unsorted input ranges and sorts them', () => {
		const { view } = createHighlightView('one two three four');

		view.dispatch({
			effects: setAnchorHighlights.of([
				{ from: 14, to: 18, cardKey: 'c4' },
				{ from: 0, to: 3, cardKey: 'c1' },
				{ from: 8, to: 13, cardKey: 'c3' },
			]),
		});

		expect(highlightedRanges(view.state)).toEqual([
			{ from: 0, to: 3, cardKey: 'c1' },
			{ from: 8, to: 13, cardKey: 'c3' },
			{ from: 14, to: 18, cardKey: 'c4' },
		]);
	});

	it('maps highlights across document edits', () => {
		const { view } = createHighlightView('aa [[Link]] bb');

		view.dispatch({
			effects: setAnchorHighlights.of([{ from: 3, to: 11, cardKey: 'right:link' }]),
		});

		view.dispatch({
			changes: { from: 0, insert: 'PREFIX ' },
		});

		expect(highlightedRanges(view.state)).toEqual([
			{ from: 10, to: 18, cardKey: 'right:link' },
		]);

		view.dispatch({
			changes: { from: 12, to: 16, insert: 'Target' },
		});

		expect(highlightedRanges(view.state)).toEqual([
			{ from: 10, to: 20, cardKey: 'right:link' },
		]);
	});

	it('removes a highlight when an edit deletes its entire range', () => {
		const { view } = createHighlightView('before [[Gone]] after');

		view.dispatch({
			effects: setAnchorHighlights.of([{ from: 7, to: 15, cardKey: 'right:gone' }]),
		});
		expect(highlightedRanges(view.state)).toHaveLength(1);

		view.dispatch({
			changes: { from: 7, to: 15, insert: '' },
		});

		expect(highlightedRanges(view.state)).toEqual([]);
	});

	it('clears all highlights when given an empty array', () => {
		const { view } = createHighlightView('first second');

		view.dispatch({
			effects: setAnchorHighlights.of([
				{ from: 0, to: 5, cardKey: 'c1' },
				{ from: 6, to: 12, cardKey: 'c2' },
			]),
		});
		expect(highlightedRanges(view.state)).toHaveLength(2);

		view.dispatch({
			effects: setAnchorHighlights.of([]),
		});

		expect(highlightedRanges(view.state)).toEqual([]);
	});

	it('renders lt-anchor-hl spans with data-lt-card attributes in view.contentDOM', () => {
		const { view } = createHighlightView('See [[NoteA]] and [[NoteB]]');

		view.dispatch({
			effects: setAnchorHighlights.of([
				{ from: 4, to: 13, cardKey: 'right:note-a' },
				{ from: 18, to: 27, cardKey: 'right:note-b' },
			]),
		});

		const elements = Array.from(view.contentDOM.querySelectorAll('.lt-anchor-hl'));
		expect(elements).toHaveLength(2);
		expect(elements[0]?.getAttribute('data-lt-card')).toBe('right:note-a');
		expect(elements[0]?.textContent).toBe('[[NoteA]]');
		expect(elements[1]?.getAttribute('data-lt-card')).toBe('right:note-b');
		expect(elements[1]?.textContent).toBe('[[NoteB]]');

		view.dispatch({
			effects: setAnchorHighlights.of([]),
		});

		expect(view.contentDOM.querySelectorAll('.lt-anchor-hl')).toHaveLength(0);
	});
});
