// @vitest-environment jsdom
import { BlockType, EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { keepPosition, takeAnchor, type AnchorView, type CenterPosition } from '../../src/view/positionKeeper';

type Effect = ReturnType<typeof EditorView.scrollIntoView>;
type Line = AnchorView['viewportLineBlocks'][number];

const text = (from: number, top: number, bottom: number): Line => ({ from, top, bottom, type: BlockType.Text });

/**
 * A view whose scroller top edge is at 100px and 400px high, and whose first line starts `header` px
 * below that edge at scrollTop 0. Line heights are document heights.
 */
function fakeView(options: { scrollTop?: number; header?: number; lines?: Line[]; caretGap?: number; caretX?: number; overrides?: Partial<AnchorView> } = {}) {
	const { scrollTop = 0, header = 0, lines = [text(40, 0, 480), text(42, 480, 520), text(44, 520, 560)], caretGap = 0, caretX = 10 } = options;
	const sides: Array<number | undefined> = [];
	const calls: string[] = [];
	const dom = document.createElement('div');
	const scrollDOM = document.createElement('div');
	document.body.appendChild(dom);
	Object.defineProperty(scrollDOM, 'clientHeight', { value: 400 });
	vi.spyOn(scrollDOM, 'getBoundingClientRect').mockImplementation(() => {
		calls.push('measure');
		return new DOMRect(0, 100, 600, 400);
	});
	const snapshot = EditorView.scrollIntoView(0) as ReturnType<EditorView['scrollSnapshot']>;
	const scrollSnapshot = vi.fn(() => {
		calls.push('snapshot');
		return snapshot;
	});
	const dispatch = vi.fn((spec: { effects: Effect }) => {
		calls.push(spec.effects === snapshot ? 'dispatch:snapshot' : 'dispatch:line');
	});
	const documentTop = 100 + header - scrollTop;
	const view: AnchorView = {
		dom,
		scrollDOM,
		state: { doc: 'doc-1' },
		documentTop,
		viewportLineBlocks: lines,
		lineBlockAtHeight: () => { calls.push('flush'); return {}; },
		// The caret at a line start is drawn caretGap px below the line box, caretX px from the left.
		coordsAtPos: (pos: number, side?: -1 | 1) => {
			sides.push(side);
			const line = lines.find(item => item.from === pos);
			return line ? { top: documentTop + line.top + caretGap, left: caretX, right: caretX } : null;
		},
		scrollSnapshot,
		dispatch: dispatch as unknown as AnchorView['dispatch'],
		...options.overrides,
	};
	return { view, calls, snapshot, scrollSnapshot, dispatch, sides };
}

function line(position: CenterPosition | null) {
	return position && 'from' in position ? { from: position.from, yMargin: position.yMargin } : null;
}

function target(effect: Effect | undefined) {
	return effect?.value as { range: { head: number; assoc: number }; y: string; yMargin: number } | undefined;
}

describe('takeAnchor', () => {
	it('anchors the text line under the top edge with its offset, below the title and properties', () => {
		const { view, scrollSnapshot } = fakeView({ scrollTop: 2000, header: 256,
			lines: [text(40, 1700, 1720), text(42, 1720, 1760), text(44, 1760, 1780)] });
		const position = takeAnchor(view);
		expect(scrollSnapshot).not.toHaveBeenCalled();
		expect(position?.doc).toBe('doc-1');
		expect(line(position)).toEqual({ from: 42, yMargin: -24 });
	});

	it('anchors the first text line in view below a widget at the top edge', () => {
		const widget = { from: 30, top: 1600, bottom: 1800, type: BlockType.WidgetRange };
		const { view } = fakeView({ scrollTop: 2000, header: 256, lines: [widget, text(50, 1800, 1820)] });
		expect(line(takeAnchor(view))).toEqual({ from: 50, yMargin: 56 });
	});

	it('uses the caret offset, which the restore puts back, rather than the line box', () => {
		const { view } = fakeView({ scrollTop: 2000, header: 256, caretGap: 6, lines: [text(42, 1720, 1760)] });
		expect(line(takeAnchor(view))).toEqual({ from: 42, yMargin: -18 });
		const hidden = fakeView({ scrollTop: 2000, header: 256, lines: [text(42, 1720, 1760)], overrides: { coordsAtPos: () => null } });
		const position = takeAnchor(hidden.view);
		expect(position && 'snapshot' in position ? position.snapshot : null).toBe(hidden.snapshot);
	});

	it('looks the caret up after the line start, the side the restore uses too', () => {
		const { view, sides, dispatch } = fakeView({ scrollTop: 500 });
		keepPosition(view, () => true);
		expect(sides).toEqual([1]);
		expect(target(dispatch.mock.calls[0]?.[0].effects)?.range.assoc).toBe(1);
	});

	it('falls back to the snapshot when the line start is drawn outside the scroller width', () => {
		// A long right-to-left line starts at its right end: scrollIntoView would scroll sideways to it.
		for (const caretX of [-4, 640]) {
			const { view, snapshot } = fakeView({ scrollTop: 500, caretX });
			const position = takeAnchor(view);
			expect(position && 'snapshot' in position ? position.snapshot : null).toBe(snapshot);
		}
	});

	it('uses the line box from the last measurement without running a pending one in a resize', () => {
		const { view, calls } = fakeView({ scrollTop: 2000, header: 256, caretGap: 6, lines: [text(42, 1720, 1760)] });
		const caret = vi.spyOn(view, 'coordsAtPos');
		expect(line(takeAnchor(view, false))).toEqual({ from: 42, yMargin: -24 });
		expect(calls).toEqual(['measure']);
		expect(caret).not.toHaveBeenCalled();
	});

	it('takes off the editor top scroll margin, which the restore adds back', () => {
		const sources = [() => null, () => ({ top: 24 }), () => ({ bottom: 40 })];
		const facet = vi.fn(() => sources);
		const { view } = fakeView({ scrollTop: 2000, header: 256,
			lines: [text(42, 1720, 1760)], overrides: { state: { doc: 'doc-1', facet } } });
		expect(line(takeAnchor(view))).toEqual({ from: 42, yMargin: -48 });
		expect(facet).toHaveBeenCalledExactlyOnceWith(EditorView.scrollMargins);
	});

	it('reads the document after the pending measurement ran', () => {
		const { view } = fakeView({ scrollTop: 500 });
		const state = view.state as { doc: unknown };
		// A listener that runs with the measurement can change the document.
		view.lineBlockAtHeight = () => { state.doc = 'doc-2'; return {} as ReturnType<AnchorView['lineBlockAtHeight']>; };
		expect(takeAnchor(view)?.doc).toBe('doc-2');
	});

	it('uses the editor snapshot where a line restore would move the editor otherwise', () => {
		const cases = {
			// The title and properties: the snapshot keeps scrollTop itself.
			aboveFirstLine: fakeView({ scrollTop: 100, header: 256 }),
			// scrollIntoView would reveal the line start horizontally.
			scrolledSideways: fakeView({ scrollTop: 500 }),
			// It could, with its margins around the character, wherever the caret is now.
			scrollsSideways: fakeView({ scrollTop: 500 }),
			// No caret rectangle in view.
			onlyWidgets: fakeView({ scrollTop: 500, lines: [{ from: 0, top: 0, bottom: 2000, type: BlockType.WidgetRange }] }),
			// The editor clamps the margin to its own height.
			tallLine: fakeView({ scrollTop: 3000, lines: [text(0, 2500, 4000)] }),
			belowView: fakeView({ scrollTop: 500, lines: [{ from: 0, top: 0, bottom: 950, type: BlockType.WidgetRange }, text(60, 950, 970)] }),
		};
		cases.scrolledSideways.view.scrollDOM.scrollLeft = 30;
		Object.defineProperty(cases.scrollsSideways.view.scrollDOM, 'scrollWidth', { value: 900 });
		Object.defineProperty(cases.scrollsSideways.view.scrollDOM, 'clientWidth', { value: 600 });
		for (const [name, { view, snapshot }] of Object.entries(cases)) {
			const position = takeAnchor(view);
			expect(position && 'snapshot' in position ? position.snapshot : null, name).toBe(snapshot);
		}
		// The snapshot reads the editor's heights, so a pending measurement runs before it.
		cases.scrollsSideways.calls.length = 0;
		takeAnchor(cases.scrollsSideways.view);
		expect(cases.scrollsSideways.calls).toEqual(['flush', 'snapshot']);
		// Also in a resize, which reads no caret and runs no measurement.
		cases.scrollsSideways.calls.length = 0;
		const resize = takeAnchor(cases.scrollsSideways.view, false);
		expect(resize && 'snapshot' in resize ? resize.snapshot : null).toBe(cases.scrollsSideways.snapshot);
		expect(cases.scrollsSideways.calls).toEqual(['snapshot']);
		expect(takeAnchor(fakeView({ scrollTop: 100, header: 256, overrides: { scrollSnapshot: undefined } }).view)).toBeNull();
	});
});

describe('keepPosition', () => {
	it('takes the position before the change and dispatches a start scroll to the line after it', () => {
		const { view, calls, dispatch } = fakeView({ scrollTop: 500 });
		keepPosition(view, () => calls.push('change'));
		expect(calls).toEqual(['flush', 'measure', 'change', 'dispatch:line', 'flush']);
		expect(target(dispatch.mock.calls[0]?.[0].effects)).toMatchObject({ range: { head: 42 }, y: 'start', yMargin: -20 });
	});

	it('dispatches a settled position of the same document instead of taking one now', () => {
		const { view, calls, dispatch } = fakeView({ scrollTop: 500 });
		const settled = { doc: 'doc-1', from: 7, yMargin: -3 } satisfies CenterPosition;
		keepPosition(view, () => calls.push('change'), settled);
		expect(calls).toEqual(['change', 'dispatch:line', 'flush']);
		expect(target(dispatch.mock.calls[0]?.[0].effects)).toMatchObject({ range: { head: 7 }, y: 'start', yMargin: -3 });
	});

	it.each([true, false])('leaves no scroll pending for Obsidian, which reads the position in the same frame (measure %s)', measure => {
		let pending = false;
		const { view } = fakeView({ scrollTop: 500, overrides: {
			dispatch: (() => { pending = true; }) as unknown as AnchorView['dispatch'],
			lineBlockAtHeight: () => { pending = false; return {}; },
		} });
		keepPosition(view, () => {}, null, measure);
		expect(pending).toBe(false);
	});

	it('dispatches a settled snapshot as it is', () => {
		const { view, dispatch } = fakeView({ scrollTop: 500 });
		const snapshot = EditorView.scrollIntoView(9);
		keepPosition(view, () => {}, { doc: 'doc-1', snapshot });
		expect(dispatch).toHaveBeenCalledExactlyOnceWith({ effects: snapshot });
	});

	it('takes a position now when the settled one refers to another document', () => {
		const { view, calls, dispatch } = fakeView({ scrollTop: 500 });
		keepPosition(view, () => calls.push('change'), { doc: 'doc-0', from: 7, yMargin: 0 });
		expect(calls).toEqual(['flush', 'measure', 'change', 'dispatch:line', 'flush']);
		expect(target(dispatch.mock.calls[0]?.[0].effects)?.range.head).toBe(42);
	});

	it('dispatches nothing when the change reports that it left the layout as it was', () => {
		const { view, calls, dispatch } = fakeView({ scrollTop: 500 });
		keepPosition(view, () => { calls.push('change'); return false; });
		expect(calls).toEqual(['flush', 'measure', 'change']);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('only runs the change when there is nothing to anchor', () => {
		const { view, calls, dispatch } = fakeView({ scrollTop: 100, header: 256, overrides: { scrollSnapshot: undefined } });
		keepPosition(view, () => calls.push('change'));
		expect(calls).toEqual(['flush', 'measure', 'change']);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('skips the dispatch when the change detached the editor', () => {
		const { view, dispatch } = fakeView({ scrollTop: 500 });
		keepPosition(view, () => view.dom.remove());
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('runs the change without dispatching or logging when the editor cannot be read', () => {
		const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
		const error = new Error('measure failed');
		const { view, dispatch } = fakeView({ scrollTop: 500 });
		Object.defineProperty(view, 'documentTop', { get: () => { throw error; } });
		const change = vi.fn();
		keepPosition(view, change);
		expect(change).toHaveBeenCalledOnce();
		expect(dispatch).not.toHaveBeenCalled();
		expect(debug).not.toHaveBeenCalled();
		debug.mockRestore();
	});

	it('keeps the change without logging when dispatching is refused during an update', () => {
		const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
		const { view } = fakeView({ scrollTop: 500, overrides: { dispatch: vi.fn(() => { throw new Error('update in progress'); }) as unknown as AnchorView['dispatch'] } });
		const change = vi.fn();
		expect(() => keepPosition(view, change)).not.toThrow();
		expect(change).toHaveBeenCalledOnce();
		expect(debug).not.toHaveBeenCalled();
		debug.mockRestore();
	});
});
