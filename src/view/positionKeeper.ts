import { EditorSelection } from '@codemirror/state';
import { BlockType, EditorView } from '@codemirror/view';

type ScrollEffect = ReturnType<typeof EditorView.scrollIntoView>;
type MarginSource = (view: EditorView) => Partial<Record<'top' | 'right' | 'bottom' | 'left', number>> | null;

/** The subset of the CodeMirror view used to keep the scroll position. */
export interface AnchorView {
	readonly dom: HTMLElement;
	readonly scrollDOM: HTMLElement;
	readonly state: { readonly doc: unknown; facet?(facet: typeof EditorView.scrollMargins): readonly MarginSource[] };
	readonly documentTop: number;
	readonly viewportLineBlocks: readonly { readonly from: number; readonly top: number; readonly bottom: number; readonly type: unknown }[];
	lineBlockAtHeight(height: number): unknown;
	coordsAtPos(pos: number, side?: -1 | 1): { readonly top: number; readonly left: number; readonly right: number } | null;
	scrollSnapshot?: EditorView['scrollSnapshot'];
	dispatch: EditorView['dispatch'];
}

/**
 * Where the center was, for one document: a text line and its offset from the scroller's top edge,
 * or, when no line can be used, a scroll effect to dispatch as it is (the editor's own snapshot, or a
 * move the plugin dispatched that the editor has not applied yet).
 */
export type CenterPosition =
	| { readonly doc: unknown; readonly from: number; readonly yMargin: number }
	| { readonly doc: unknown; readonly snapshot: ScrollEffect };

function topMargin(view: AnchorView): number {
	let top = 0;
	for (const source of view.state.facet?.(EditorView.scrollMargins) ?? []) {
		const margin = source(view as unknown as EditorView)?.top;
		if (typeof margin === 'number') top = Math.max(top, margin);
	}
	return top;
}

/**
 * Takes the first text line seen under the top edge of the scroller and where its start is drawn.
 * CodeMirror's own scroll snapshot reads scrollTop as a document height, but Obsidian puts the inline
 * title and properties above the document inside the scroller, so the snapshot anchors the line
 * that far below the top edge (256px in the isolated GUI). When the lines in between reflow, the
 * restored first line moves by several lines; this anchors the line the user sees first instead.
 *
 * The restore goes through scrollIntoView, which puts the caret rectangle at the line start (not the
 * line box, whose top can be several pixels above it) at the given margin, so the margin is the
 * caret's own offset from the top edge. A pending measurement runs first, so the lines, the document
 * origin and the caret come from one layout; the frame's read phase has already run it.
 *
 * With `measure` false (a resize), the pending measurement may be of the unfitted width, and running
 * it re-anchors the editor there and moves the first line (5 lines deep in the isolated GUI). The line
 * box from the last measurement is used then; reading the caret would run that measurement.
 *
 * The restore looks the caret up with the same side as the take (a numeric position would use side 0,
 * which picks another child next to a hidden widget on another visual line).
 *
 * scrollIntoView also reveals its target horizontally ('nearest', with its own margins around the
 * unflattened rectangle), so a scroller that is or can be scrolled sideways falls back to the
 * snapshot, in both paths; so do a caret outside the scroller's width (a long right-to-left line), a
 * widget with no text line in view (no caret rectangle), and a margin the editor clamps (over its own
 * height).
 * Obsidian's scroll handler takes over only inside an edited table cell.
 */
export function takeAnchor(view: AnchorView, measure = true): CenterPosition | null {
	const { scrollDOM } = view;
	// The snapshot reads the editor's heights too, so a pending measurement runs first in both paths
	// (and the document is read after it, in case its listeners changed it).
	if (measure) view.lineBlockAtHeight(0);
	const doc = view.state.doc;
	if (scrollDOM.scrollLeft === 0 && scrollDOM.scrollWidth <= scrollDOM.clientWidth + 1) {
		const bounds = scrollDOM.getBoundingClientRect();
		const edge = bounds.top;
		const height = edge - view.documentTop;
		// Above the first line, in the title and properties, the snapshot keeps scrollTop itself.
		const line = height >= 0 ? view.viewportLineBlocks.find(block => block.bottom > height && block.type === BlockType.Text) : undefined;
		if (line) {
			// Where the restore puts the margin; without a measurement, the line box stands in for the caret.
			const found = measure ? view.coordsAtPos(line.from, 1) : null;
			const caret = found && found.left >= bounds.left && found.right <= bounds.right ? found : null;
			const top = !measure ? line.top - height : caret ? caret.top - edge : null;
			const yMargin = top === null ? null : top - topMargin(view);
			if (yMargin !== null && Math.abs(yMargin) < scrollDOM.clientHeight) return { doc, from: line.from, yMargin };
		}
	}
	return typeof view.scrollSnapshot === 'function' ? { doc, snapshot: view.scrollSnapshot() } : null;
}

function effectOf(position: CenterPosition): ScrollEffect {
	return 'snapshot' in position ? position.snapshot
		: EditorView.scrollIntoView(EditorSelection.cursor(position.from, 1), { y: 'start', yMargin: position.yMargin });
}

/**
 * Keeps the first visible line stable through a change that reflows the editor.
 * CodeMirror's measure loop re-anchors scrollTop after it remeasures line heights, which overrides
 * a scrollTop written from a measure request (isolated GUI, Obsidian 1.14.4), so this dispatches a
 * scroll effect, applied after the next measurement.
 *
 * That measurement runs here, at the changed width. Obsidian 1.16 keeps the scroll position itself when
 * the scroller's width changes (a ResizeObserver, so possibly before the editor's own measure frame).
 * With the effect still pending it reads the old scrollTop against the new line heights and scrolls to
 * that line over ours, 3 to 7 lines off (isolated GUI, 1.16.2). With the effect applied it finds nothing to do.
 *
 * A change that returns false left the layout as it was, and nothing is dispatched.
 *
 * `settled` replaces the position taken now when it still refers to the same document. A window
 * resize can reach the editor's measure frame before the fit, and that measurement at the unfitted
 * width moves the first line, so a position taken now is already drifted.
 */
export function keepPosition(view: AnchorView, change: () => unknown, settled: CenterPosition | null = null, measure = true): void {
	let position: CenterPosition | null = null;
	try {
		position = settled && settled.doc === view.state.doc ? settled : takeAnchor(view, measure);
	} catch {
		// The change (mounting, fitting, tearing down) must still run when the editor cannot be read;
		// it then runs without a kept position.
	}
	const changed = change();
	if (changed === false || !position || !view.dom.isConnected) return;
	try {
		view.dispatch({ effects: effectOf(position) });
		view.lineBlockAtHeight(0);
	} catch {
		// Dispatching or measuring during an editor update throws; the measure loop's own anchoring still applies.
	}
}
