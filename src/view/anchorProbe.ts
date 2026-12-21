import type { EditorView } from '@codemirror/view';
import { anchorPoint, type AnchorRectInput } from '../core/anchorPoint';
import type { Side, Span } from '../core/types';
import type { CenterAnchor } from '../model/types';

export interface CenterProbe {
	read(anchor: CenterAnchor, side: Side): ReturnType<typeof anchorPoint>;
}

/** Reads the native title and metadata rectangles once for this frame. */
export function readAnchorRects(content: HTMLElement): { title: DOMRect | null; frontmatter: DOMRect | null } {
	const read = (selector: string) => {
		const rect = content.querySelector(selector)?.getBoundingClientRect();
		return rect && rect.height > 0 ? rect : null;
	};
	return { title: read('.inline-title'), frontmatter: read('.metadata-container') };
}

/** Samples candidate anchors in the frame's read phase, using client coordinates. */
export class AnchorProbe implements CenterProbe {
	private readonly contentRect: DOMRect;
	private readonly viewport;
	private readonly documentTop: number;
	private readonly lineHeight: number;

	constructor(
		private readonly view: EditorView,
		private readonly special: ReturnType<typeof readAnchorRects>,
		private readonly center: Span,
	) {
		this.contentRect = view.contentDOM.getBoundingClientRect();
		this.viewport = view.viewport;
		this.documentTop = view.documentTop;
		this.lineHeight = view.defaultLineHeight;
	}

	/** Reads one endpoint, with a block estimate for anchors outside the rendered viewport. */
	read(anchor: CenterAnchor, side: Side): ReturnType<typeof anchorPoint> {
		if (anchor.hidden) return null;
		if (anchor.kind === 'title' || anchor.kind === 'frontmatter') {
			const box = this.special[anchor.kind];
			return box && {
				x: anchor.kind === 'title' || side === 'left' ? box.left : box.right,
				y: (box.top + box.bottom) / 2,
				approx: false,
			};
		}
		const { from, to } = anchor;
		if (from < 0 || to < from || to > this.view.state.doc.length) return null;
		const empty = from === to;
		const pos = side === 'right' ? to : from;
		const { left, right } = this.contentRect;
		if (!this.inViewport(pos)) {
			const y = this.view.lineBlockAt(pos).top + this.documentTop;
			// Wrapped lines at a viewport boundary can have a block top on screen.
			return { x: side === 'right' ? right : left, y: pos < this.viewport.from
				? Math.min(y, this.center.top - 1) : Math.max(y, this.center.bottom + 1), approx: false };
		}
		const rect = this.view.coordsAtPos(pos, side === 'right' ? -1 : 1);
		let startRect: AnchorRectInput['startRect'] = null;
		if (!empty && rect) {
			if (side === 'right' && this.inViewport(from)) startRect = this.view.coordsAtPos(from, 1);
			// Keep the left endpoint at the start, but compare the range's distinct endpoints.
			else if (side === 'left' && this.inViewport(to)) startRect = this.view.coordsAtPos(to, -1);
		}
		const block = rect && rect.bottom > rect.top ? null : this.view.lineBlockAt(pos);
		const point = anchorPoint({
			side, rect, startRect, empty,
			blockRect: block && { top: block.top + this.documentTop, bottom: block.bottom + this.documentTop },
			defaultLineHeight: this.lineHeight, contentLeft: left, contentRight: right,
		});
		if (point && (point.y < this.center.top || point.y > this.center.bottom)) {
			point.x = side === 'right' ? right : left;
		}
		return point;
	}

	private inViewport(pos: number): boolean {
		return pos >= this.viewport.from && pos <= this.viewport.to;
	}
}
