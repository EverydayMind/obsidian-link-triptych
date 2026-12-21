import type { EditorView } from '@codemirror/view';
import { columnContentHeight, layoutColumn } from '../core/columnLayout';
import type { Span } from '../core/types';
import type { CardModel } from '../model/types';
import type { CardList } from './cardList';

/** Position of a card in the pane track and its first usable editor anchor. */
export interface PlacedCard {
	key: string;
	top: number;
	height: number;
	headOffset: number;
	anchorY: number | null;
	positional: boolean;
}

interface LayoutRow {
	card?: Omit<PlacedCard, 'top' | 'height'>;
	el?: HTMLElement;
	desired: number;
	height: number;
}

/** Reads the editor origin and title and property offsets once per frame. */
export function editorAnchorOffsets(view: EditorView, rects: { title: DOMRect | null; frontmatter: DOMRect | null }, origin: number): {
	document: number; title: number; frontmatter: number;
} {
	const offset = (rect: DOMRect | null) => rect ? rect.top - origin : 0;
	return {
		document: view.documentTop - origin,
		title: offset(rects.title),
		frontmatter: offset(rects.frontmatter),
	};
}

/** Places one pane's cards and auxiliary rows through the shared column solver. */
export class PaneLayout {
	private readonly lastAnchorY = new Map<string, number>();
	private readonly summaryTops = new WeakMap<HTMLElement, number>();
	private rows: LayoutRow[] = [];
	private viewport = 0;
	private tops: number[] = [];
	private height = 0;
	private placed: PlacedCard[] = [];
	private focusedKey: string | null = null;

	constructor(private readonly list: CardList, private readonly scroller: HTMLElement) {}

	/** Reads card sizes and estimated anchor positions. */
	read(cards: readonly CardModel[], view: EditorView | null, offsets: ReturnType<typeof editorAnchorOffsets> | null): void {
		this.viewport = this.scroller.clientHeight;
		const models = new Map(cards.map(card => [card.key, card]));
		for (const key of this.lastAnchorY.keys()) {
			if (!models.has(key)) this.lastAnchorY.delete(key);
		}
		const focus = this.scroller.doc.activeElement;
		const focusedCard = focus?.closest('.lt-card') ?? null;
		this.focusedKey = null;
		const rows: LayoutRow[] = this.list.positions().map(({ key, height, el }) => {
			const card = models.get(key);
			const headOffset = this.list.headOffset(key);
			const positional = card?.group === 'positional';
			const anchorY = positional && view && offsets ? this.estimate(card, view, offsets) : null;
			const y = anchorY ?? (positional && view ? this.lastAnchorY.get(key) ?? 0 : 0);
			if (focusedCard === el) this.focusedKey = key;
			return { card: { key, headOffset, anchorY, positional }, height, desired: Math.max(0, y - headOffset) };
		});
		for (const { el, height, titleGroup } of this.list.summaries()) {
			const titles = titleGroup ? cards.filter(card => card.group === 'title').length : rows.length;
			const last = rows[rows.length - 1];
			const desired = !titleGroup && last ? last.desired + last.height + 8 : 0;
			rows.splice(titles, 0, { el, height, desired });
		}
		this.rows = rows;
	}

	/** Computes a non-overlapping layout in card order. */
	compute(): void {
		this.tops = layoutColumn(this.rows, 8);
		this.height = columnContentHeight(this.tops, this.rows.map(row => row.height), this.viewport, 24);
		this.placed = this.rows.flatMap(({ card, height }, index) => card ? [{ ...card, height, top: this.tops[index]! }] : []);
	}

	/** Returns card rows from the last computation. */
	get cards(): readonly PlacedCard[] {
		return this.placed;
	}

	/** Returns the computed track height. */
	get contentHeight(): number {
		return this.height;
	}

	/** Returns the card holding keyboard focus in this read. */
	get focused(): string | null {
		return this.focusedKey;
	}

	/** Yields candidates using previous placement, or the desired top of a new card. */
	*candidates(): Iterable<Pick<PlacedCard, 'key' | 'height' | 'top'>> {
		const previous = new Map(this.placed.map(card => [card.key, card]));
		for (const { card, height, desired } of this.rows) {
			if (card) yield { key: card.key, height, top: previous.get(card.key)?.top ?? desired };
		}
	}

	/** Writes the track height; call before the pane's scrollTop so a growing track cannot clamp it. */
	writeTrack(): void {
		this.list.placeTrack(this.height);
	}

	/** Writes card and summary positions; cards far outside the window may keep their old position. */
	writeCards(window: Span | null = null): void {
		const cardTops = new Map<string, { top: number; height: number }>();
		for (const [index, { card, el, height }] of this.rows.entries()) {
			const top = this.tops[index]!;
			if (card) cardTops.set(card.key, { top, height });
			if (el) {
				const old = this.summaryTops.get(el);
				if (old !== undefined && Math.abs(old - top) < 0.5) continue;
				el.setCssProps({ translate: `0 ${top}px` });
				this.summaryTops.set(el, top);
			}
		}
		this.list.placeCards(cardTops, window);
	}

	/** Writes the track height and every position. */
	write(window: Span | null = null): void {
		this.writeTrack();
		this.writeCards(window);
	}

	private estimate(card: CardModel, view: EditorView, offsets: ReturnType<typeof editorAnchorOffsets>): number | null {
		// Title and property anchors have no text position (properties use -1).
		const anchor = card.anchors.find(item => !item.hidden && (item.kind === 'title' || item.kind === 'frontmatter'
			|| (item.from >= 0 && item.from <= view.state.doc.length)));
		if (!anchor) return null;
		const y = anchor.kind === 'title' || anchor.kind === 'frontmatter' ? offsets[anchor.kind]
			: view.lineBlockAt(anchor.from).top + offsets.document;
		this.lastAnchorY.set(card.key, y);
		return y;
	}
}
