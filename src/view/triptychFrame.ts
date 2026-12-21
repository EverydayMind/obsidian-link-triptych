import type { EditorView } from '@codemirror/view';
import { edgeFor, shouldDrawEdge, spreadOffsets } from '../core/edgeGeometry';
import type { ScrollControl } from '../core/scrollMap';
import type { Side, Span } from '../core/types';
import type { CardModel, TriptychSnapshot } from '../model/types';
import type { LinkTriptychSettings } from '../settings/schema';
import { AnchorProbe, readAnchorRects, type CenterProbe } from './anchorProbe';
import type { CardList, Translator } from './cardList';
import { EdgeLayer, type EdgeSpec } from './edgeLayer';
import { updateSyncButton, type OverlayElements, type PaneElements } from './hostOverlay';
import { editorAnchorOffsets, PaneLayout, type PlacedCard } from './paneLayout';
import { PaneSync } from './paneSync';
import { ReadingProbe, type ReadingEditionMemory, type ReadingInput } from './readingProbe';

const sides = ['left', 'right'] as const;
// A pane focus request still waiting for its pane (loading, unfolding, a locked motion) after this long is dropped.
const focusRequestMs = 3000;
const overscan = 48;

type CenterScroll = 'user' | 'plugin' | null;
type Endpoint = NonNullable<ReturnType<AnchorProbe['read']>>;
type PaneEdge = EdgeSpec & { distance: number };

// The rail and command both prefer a visible head. Only the command falls back to the tab stop.
export type PaneFocusTarget = number | 'rail' | 'command';

interface PaneFrame {
	elements: PaneElements;
	list: CardList;
	layout: PaneLayout;
	sync: PaneSync;
	rect: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>;
	/** The track excludes the scrollbar gutter, so card edges are measured from it. */
	trackRect: Pick<DOMRect, 'left' | 'right'>;
	models: Map<string, CardModel>;
	probes: Map<string, Array<{ id: string; point: Endpoint }>>;
	missed: Set<string>;
	onToggle: () => void;
	controls: ScrollControl[];
	viewportChanged: boolean;
	unfoldWrites: number | null;
	/** The first visible card and its offset from the pane top when the pane was folded. */
	foldAnchor: { key: string; offset: number } | null;
}

function trackViewport(top: number, height: number): Span {
	return { top, bottom: top + height };
}

function cardSpan(card: Pick<PlacedCard, 'top' | 'height'>): Span {
	return trackViewport(card.top, card.height);
}

/**
 * The card whose place a reflow keeps: the focused card while the pane shows it (a keyboard move
 * scrolled it into view, and rows above it can still grow as they load), else the first visible one.
 */
export function heldCard(oldCards: readonly PlacedCard[], cards: readonly PlacedCard[], visible: Span, focused: string | null) {
	const held = (old: PlacedCard) => {
		const card = cards.find(next => next.key === old.key);
		return card ? { key: card.key, oldTop: old.top, newTop: card.top } : null;
	};
	const focusedOld = focused === null ? undefined : oldCards.find(card => card.key === focused);
	if (focusedOld && focusedOld.top < visible.bottom && focusedOld.top + focusedOld.height > visible.top) {
		const kept = held(focusedOld);
		if (kept) return kept;
	}
	for (const old of oldCards) {
		if (old.top >= visible.bottom) break;
		if (old.top + old.height <= visible.top) continue;
		const kept = held(old);
		if (kept) return kept;
	}
	return null;
}

function geometryChanged(previous: readonly PlacedCard[], next: readonly PlacedCard[]): boolean {
	return previous.length !== next.length || next.some((card, index) => {
		const old = previous[index];
		return !old || old.key !== card.key || old.top !== card.top || old.height !== card.height || old.anchorY !== card.anchorY;
	});
}

/** Owns measurements, pane synchronization and edge drawing for one mounted overlay. */
export class TriptychFrame {
	private readonly panes: Record<Side, PaneFrame>;
	private readonly layer: EdgeLayer;
	private readonly readingEdition: ReadingEditionMemory = {};
	private sample: {
		now: number;
		root: DOMRect;
		center: DOMRect | null;
		curveCenter: DOMRect | null;
		V: number; Rc: number; Hc: number;
		centerChanged: boolean;
		centerScroll: CenterScroll;
		hovered: string | null;
		reducedMotion: boolean;
	} | null = null;
	private edges: EdgeSpec[] = [];
	private viewBox = '';
	private opacity: number | undefined;
	private hover = false;
	private detached = false;
	private canSync: boolean;
	private syncDefault: boolean;
	private layoutDirty = true;
	private open: readonly Side[] = sides;
	private focusRequest: {
		side: Side; target: PaneFocusTarget; valid: () => boolean; hidden: boolean; dropped: () => void; at: number; doc: Document;
		folded: boolean;
	} | null = null;
	private readonly invalidate = () => this.requestFrame();

	constructor(
		private readonly elements: OverlayElements,
		lists: Record<Side, CardList>,
		editable: boolean,
		enabled: boolean,
		private readonly t: Translator,
		private readonly requestFrame: (flag?: 'layout') => void,
	) {
		this.canSync = editable;
		this.syncDefault = enabled;
		this.layer = new EdgeLayer(elements.edges);
		const makePane = (side: Side): PaneFrame => {
			const pane = elements[side];
			const sync = new PaneSync(side, pane.scroller, editable && enabled, this.invalidate);
			if (pane.pane.classList.contains('is-rail')) sync.fold();
			const onToggle = () => { if (this.canSync) sync.toggle(); };
			pane.sync.addEventListener('click', onToggle);
			pane.track.addEventListener('focusin', this.invalidate);
			pane.track.addEventListener('focusout', this.invalidate);
			return { elements: pane, list: lists[side], layout: new PaneLayout(lists[side], pane.scroller), sync,
				rect: { top: 0, bottom: 0, left: 0, right: 0 }, trackRect: { left: 0, right: 0 }, models: new Map(), probes: new Map(),
				missed: new Set(), onToggle, controls: [], viewportChanged: true, unfoldWrites: null, foldAnchor: null };
		};
		this.panes = { left: makePane('left'), right: makePane('right') };
		this.open = sides.filter(side => !elements[side].pane.classList.contains('is-rail'));
	}

	get openSides(): readonly Side[] {
		return this.open;
	}

	/** Saves closing scrollers before the fit write and rebinds opening ones after it. */
	setFolded(folded: Record<Side, boolean>, applyFit: () => void): void {
		const opening = sides.filter(side => !folded[side] && !this.open.includes(side));
		for (const side of this.open) {
			if (!folded[side]) continue;
			const pane = this.panes[side];
			// Card heights are remeasured at the new width when the pane opens again, so the position is
			// kept as the first visible card and its offset. The scroller's own position includes any
			// scroll since the last frame. A pane folded again before its first open frame still shows
			// the position the browser reset on hiding it, and keeps the card it was folded with.
			if (!pane.foldAnchor) {
				const top = pane.elements.scroller.scrollTop;
				const card = pane.layout.cards.find(item => item.top + item.height > top);
				pane.foldAnchor = card ? { key: card.key, offset: card.top - top } : null;
			}
			pane.sync.fold();
			pane.list.setFolded(true);
			pane.missed.clear();
			this.publish(pane);
			// A request for focus the plugin hid is dropped by the next frame, outside this fit, even if the side opens
			// again meanwhile; any other request just ends.
			const request = this.focusRequest;
			if (request?.side === side) {
				if (request.hidden) request.folded = true;
				else this.cancelFocus();
			}
		}
		for (const side of opening) {
			const pane = this.panes[side];
			pane.unfoldWrites = 0;
			pane.elements.pane.addClass('is-unfolding');
		}
		applyFit();
		this.open = sides.filter(side => !folded[side]);
		for (const side of opening) {
			const { sync, list } = this.panes[side];
			sync.unfold();
			list.setFolded(false);
		}
		this.layoutDirty = true;
		this.requestFrame('layout');
	}

	get focusLocked(): boolean {
		return sides.some(side => {
			const { pane, track } = this.panes[side].elements;
			return pane.hasAttribute('inert') || track.hasAttribute('inert');
		});
	}

	/**
	 * Queues focus for the side's next published layout. A request is `hidden` when the focus it waits
	 * to replace was on an element the plugin hid or removed; one that replaces a hidden request keeps
	 * that, since any focus the user moved meanwhile would have dropped the old one. `dropped` runs for a
	 * hidden request that will not be given: it expires, its side closes or its model fails.
	 */
	requestFocus(side: Side, target: PaneFocusTarget, valid: () => boolean, hidden = false, dropped: () => void = () => {}): void {
		const inherited = this.focusRequest?.hidden === true;
		this.cancelFocus();
		const doc = this.panes[side].elements.pane.doc;
		this.focusRequest = { side, target, valid, hidden: hidden || inherited, dropped, at: doc.win.performance.now(), doc, folded: false };
		// Focus that moves anywhere while the request waits, even if it is back on the body by the next frame, drops it.
		doc.addEventListener('focusin', this.dropFocusRequest, true);
		this.requestFrame('layout');
	}

	cancelFocus(): void {
		const request = this.focusRequest;
		if (!request) return;
		this.focusRequest = null;
		request.doc.removeEventListener('focusin', this.dropFocusRequest, true);
	}

	/** Ends a pending pane focus that will not be given, letting its requester put the focus elsewhere. */
	dropFocus(): void {
		const request = this.focusRequest;
		this.cancelFocus();
		if (request?.hidden) request.dropped();
	}

	/** Whether a pending pane focus stands for focus the plugin hid: it is the center's once the panes go. */
	get hiddenFocusPending(): boolean {
		const request = this.focusRequest;
		return request?.hidden === true && request.valid();
	}

	private readonly dropFocusRequest = (): void => this.cancelFocus();

	/** Drops any pending publication from the previous view, center or window. */
	cancelDisclosure(keepFocus = false): void {
		if (!keepFocus) this.cancelFocus();
		for (const side of this.open) {
			const pane = this.panes[side];
			pane.missed.clear();
			this.publish(pane);
		}
	}

	/** Restarts pending placement in the new window and drops focus from the former one. */
	windowMigrated(): void {
		this.cancelFocus();
		for (const side of this.open) {
			const pane = this.panes[side];
			pane.missed.clear();
			if (pane.unfoldWrites !== null) pane.unfoldWrites = 0;
		}
		this.layoutDirty = true;
	}

	/** Applies changes to editor availability or the default sync setting. */
	configure(editable: boolean, enabled: boolean): void {
		if (this.canSync === editable && this.syncDefault === enabled) return;
		this.canSync = editable;
		this.syncDefault = enabled;
		this.layoutDirty = true;
		for (const side of sides) this.panes[side].sync.reset(editable && enabled);
	}

	/** Restarts both panes' synchronization for a new center note. */
	recenter(): void {
		this.layoutDirty = true;
		for (const side of sides) this.panes[side].sync.recenter();
	}

	/** Queues immediate reattachment for both panes. */
	resync(): void {
		if (this.canSync) for (const side of sides) this.panes[side].sync.resync();
	}

	/** Reports whether the center has an editor that can drive synchronization. */
	get syncable(): boolean {
		return this.canSync;
	}

	/** Reports the current visible edge count and the two pane modes. */
	stats() {
		return { edges: this.layer.count(), sync: { left: this.panes.left.sync.mode, right: this.panes.right.sync.mode } };
	}

	/** Reads native editor and owned pane geometry before any writes. */
	read(editor: EditorView | null, content: HTMLElement, snapshot: TriptychSnapshot | null,
		centerScroll: CenterScroll, hovered: string | null, previewV = 0, reading: Omit<ReadingInput, 'edition'> | null = null): void {
		const win = content.win;
		const now = win.performance.now();
		// Run CodeMirror's pending measurement first (lineBlockAtHeight calls readMeasured; lineBlockAt does not),
		// so its scroll anchoring cannot move the editor between the samples below and coordsAtPos.
		editor?.lineBlockAtHeight(0);
		const center = editor?.scrollDOM.getBoundingClientRect() ?? null;
		const curveCenter = center ?? reading?.scroller.getBoundingClientRect() ?? null;
		const V = editor?.scrollDOM.scrollTop ?? previewV;
		const Hc = editor?.scrollDOM.clientHeight ?? 0;
		const Rc = Math.max(0, (editor?.scrollDOM.scrollHeight ?? 0) - Hc);
		const previous = this.sample;
		const centerChanged = !previous || previous.Hc !== Hc || previous.Rc !== Rc || Boolean(previous.center) !== Boolean(center);
		this.sample = {
			now, root: this.elements.root.getBoundingClientRect(), center, curveCenter, V, Rc, Hc, centerChanged,
			centerScroll: centerScroll ?? (previous && V !== previous.V ? 'plugin' : null),
			hovered, reducedMotion: win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
		};
		// Search only the source view: the hidden reading view has its own title and properties.
		const special = editor && readAnchorRects(editor.scrollDOM);
		const offsets = editor && center && special ? editorAnchorOffsets(editor, special, center.top - V) : null;
		let probe: CenterProbe | null = null;
		if (editor && center && special) probe = new AnchorProbe(editor, special, center);
		else if (reading && curveCenter) probe = new ReadingProbe({ ...reading, edition: this.readingEdition }, curveCenter);
		// Without reading input, drop the remembered texts so a closed reading view keeps no note text alive.
		if (!reading) for (const key of Object.keys(this.readingEdition) as Array<keyof ReadingEditionMemory>) delete this.readingEdition[key];
		for (const side of this.open) {
			const pane = this.panes[side];
			const { layout, sync, missed } = pane;
			const oldViewport = sync.clientHeight;
			sync.read(now);
			pane.viewportChanged = oldViewport !== sync.clientHeight;
			pane.rect = pane.elements.scroller.getBoundingClientRect();
			pane.trackRect = pane.elements.track.getBoundingClientRect();
			const cards = snapshot?.[side].cards ?? [];
			pane.models = new Map(cards.map(card => [card.key, card]));
			layout.read(cards, editor, offsets);
			pane.probes.clear();
			if (probe) {
				const visible = trackViewport(sync.scrollTop, sync.clientHeight);
				// An attached pane will jump to where the center went: also measure the cards it will show there.
				// (Measuring every card anchored near the center instead probes most of a dense note per frame.)
				const predicted = sync.predictTop(V);
				const ahead = predicted !== null && Math.abs(predicted - sync.scrollTop) > overscan
					? trackViewport(predicted, sync.clientHeight) : null;
				for (const card of layout.candidates()) {
					const emphasized = card.key === hovered || card.key === layout.focused;
					const span = cardSpan(card);
					if (!missed.has(card.key) && !shouldDrawEdge(span, visible, emphasized, overscan + sync.clientHeight)
						&& !(ahead && shouldDrawEdge(span, ahead, false, overscan))) continue;
					const points: Array<{ id: string; point: Endpoint }> = [];
					for (const anchor of pane.models.get(card.key)?.anchors ?? []) {
						const point = probe.read(anchor, side);
						if (point) points.push({ id: anchor.id, point });
					}
					pane.probes.set(card.key, points);
				}
			}
			missed.clear();
		}
	}

	/** Reports the written center position and any pending curve or pane work. */
	settlingPosition(): { V: number; pending: boolean } | null {
		if (!this.sample) return null;
		return {
			V: this.sample.V,
			pending: this.open.some(side => this.panes[side].missed.size > 0 || this.panes[side].sync.needsFrame()),
		};
	}

	/** Computes layout, planned scroll offsets and overlay-relative paths. */
	compute(settings: LinkTriptychSettings): void {
		const sample = this.sample;
		if (!sample) return;
		const { now, V, Rc, Hc, center, curveCenter, centerChanged, centerScroll, reducedMotion } = sample;
		const options = { resyncMs: settings.resyncMs, resyncOnCenterScroll: settings.resyncOnCenterScroll, reducedMotion };
		const edges: PaneEdge[] = [];
		for (const side of this.open) {
			const pane = this.panes[side];
			const { layout, sync } = pane;
			const oldCards = layout.cards;
			const oldHeight = layout.contentHeight;
			layout.compute();
			if (pane.foldAnchor) {
				const { key, offset } = pane.foldAnchor;
				const card = layout.cards.find(item => item.key === key);
				if (card) sync.restoreTo(card.top - offset);
				pane.foldAnchor = null;
			}
			const changed = geometryChanged(oldCards, layout.cards);
			const layoutChanged = this.layoutDirty || centerChanged || pane.viewportChanged || oldHeight !== layout.contentHeight || changed;
			const visible = trackViewport(sync.scrollTop, sync.clientHeight);
			const firstVisible = layoutChanged ? heldCard(oldCards, layout.cards, visible, layout.focused) : null;
			if (changed) pane.controls = layout.cards.flatMap(({ positional, anchorY, top }) =>
				positional && anchorY !== null ? [{ anchorY, cardTop: top }] : []);
			sync.compute({
				now, V, Rc, Hc, controls: pane.controls, S: layout.contentHeight, options,
				centerScroll: center ? centerScroll : null, layoutChanged,
				firstVisible,
			});
			if (curveCenter) {
				const first = edges.length;
				this.collectEdges(pane, side, curveCenter, edges);
				if (pane.unfoldWrites !== null && pane.unfoldWrites < 2 && pane.missed.size > 0) edges.length = first;
			}
		}
		this.layoutDirty = false;
		this.edges = edges.length <= settings.maxEdges ? edges
			: edges.sort((a, b) => Number(b.hover) - Number(a.hover) || a.distance - b.distance).slice(0, settings.maxEdges);
	}

	/** Commits the frame and schedules any remaining catch-up or anchor measurements. */
	write(settings: LinkTriptychSettings): void {
		const sample = this.sample;
		if (!sample) return;
		const disabled = !sample.center;
		// Order matters: scrollTop needs layout, so it is written after the track heights (which may
		// grow the range) and before card positions, which would otherwise be restyled synchronously.
		for (const side of this.open) this.panes[side].layout.writeTrack();
		for (const side of this.open) this.panes[side].sync.write();
		for (const side of this.open) {
			const pane = this.panes[side];
			const { elements, layout, sync, missed } = pane;
			// Cards within one pane height of this frame's scroll position are placed now.
			const top = sync.plannedScrollTop();
			const margin = Math.max(sync.clientHeight, 1);
			layout.writeCards({ top: top - margin, bottom: top + sync.clientHeight + margin });
			const mode = disabled ? 'locked-off' : sync.mode;
			updateSyncButton(elements.sync, mode, this.t(mode === 'locked-off' ? 'syncOff' : 'syncOn'), disabled);
			if (pane.unfoldWrites !== null && (++pane.unfoldWrites >= 3 || missed.size === 0)) this.publish(pane);
			if (sync.needsFrame() || missed.size > 0) this.invalidate();
		}
		const hover = sample.curveCenter !== null && sample.hovered !== null;
		if (hover !== this.hover) {
			this.elements.root.toggleClass('has-hover', hover);
			this.hover = hover;
		}
		if (settings.edgeOpacity !== this.opacity) {
			this.elements.root.setCssProps({ '--lt-edge-opacity': String(settings.edgeOpacity) });
			this.opacity = settings.edgeOpacity;
		}
		const viewBox = sample.root.width > 0 && sample.root.height > 0 ? `0 0 ${sample.root.width} ${sample.root.height}` : '';
		if (viewBox !== this.viewBox) {
			if (viewBox) this.elements.edges.setAttribute('viewBox', viewBox);
			else this.elements.edges.removeAttribute('viewBox');
			this.viewBox = viewBox;
		}
		if (!sample.curveCenter) this.layer.clear();
		else this.layer.update(this.edges);
		this.focusPublishedPane();
	}

	/** Releases pane listeners while keeping the last written paths. */
	detach(): void {
		if (this.detached) return;
		this.detached = true;
		this.cancelFocus();
		for (const side of sides) {
			const { elements, sync, onToggle } = this.panes[side];
			elements.sync.removeEventListener('click', onToggle);
			elements.track.removeEventListener('focusin', this.invalidate);
			elements.track.removeEventListener('focusout', this.invalidate);
			sync.dispose();
		}
		this.elements.root.removeClass('has-hover');
		for (const path of this.elements.edges.querySelectorAll('.is-hover')) path.removeClass('is-hover');
	}

	/** Releases all frame-related DOM listeners and paths. */
	dispose(): void {
		this.detach();
		this.cancelDisclosure();
		this.layer.clear();
	}

	private publish(pane: PaneFrame): void {
		if (pane.unfoldWrites === null) return;
		pane.unfoldWrites = null;
		pane.elements.pane.removeClass('is-unfolding');
	}

	private focusPublishedPane(): void {
		const request = this.focusRequest;
		if (!request) return;
		const { side, target, valid, at, doc } = request;
		if (!valid()) {
			this.cancelFocus();
			return;
		}
		if (request.folded || !this.open.includes(side) || doc.win.performance.now() - at > focusRequestMs) {
			this.dropFocus();
			return;
		}
		const pane = this.panes[side];
		if (pane.unfoldWrites !== null || this.focusLocked) return;
		// The rows of the current model are not placed yet: a new center or a mode change cleared them.
		if (pane.elements.pane.matches('.is-loading')) return;
		this.cancelFocus();
		if (typeof target === 'number') {
			pane.list.focusPlaced(undefined, target);
			return;
		}
		const top = pane.sync.plannedScrollTop();
		const bottom = top + pane.sync.clientHeight;
		const card = pane.layout.cards.find(({ top: cardTop, headOffset }) => cardTop + headOffset >= top && cardTop + headOffset < bottom);
		pane.list.focusPlaced(card?.key, target === 'command' ? 'current' : 'scroller');
	}

	private collectEdges(pane: PaneFrame, side: Side, center: DOMRect, edges: PaneEdge[]): void {
		const { root, hovered } = this.sample!;
		const { sync, rect, trackRect, layout, probes, missed, models } = pane;
		const top = sync.plannedScrollTop();
		const visible = trackViewport(top, sync.clientHeight);
		const centerVisible = { top: center.top - root.top, bottom: center.bottom - root.top };
		const sideVisible = { top: rect.top - root.top, bottom: rect.bottom - root.top };
		// Cards are inset 8px inside the track (styles.css .lt-card).
		const x = (side === 'left' ? trackRect.right - 8 : trackRect.left + 8) - root.left;
		for (const card of layout.cards) {
			const hover = card.key === hovered;
			if (!shouldDrawEdge(cardSpan(card), visible, hover || card.key === layout.focused, overscan)) continue;
			const model = models.get(card.key);
			if (!model?.anchors.length) continue;
			const points = probes.get(card.key);
			if (!points) {
				// A jump or reflow can expose cards beyond the read-phase overscan.
				missed.add(card.key);
				continue;
			}
			const offsets = spreadOffsets(points.length);
			const headY = sideVisible.top + card.top - top + card.headOffset;
			for (const [index, { id, point }] of points.entries()) {
				const cardPoint = { x, y: headY + offsets[index]! };
				const anchorPoint = { x: point.x - root.left, y: point.y - root.top };
				// Visibility was already checked against the entire card, including tall cards.
				const edge = edgeFor({ cardPoint, anchorPoint, centerVisible, sideVisible, anchorApprox: point.approx, emphasized: true });
				if (edge) edges.push({
					...edge, key: JSON.stringify([side, card.key, id]), hue: model.hue, hover,
					distance: Math.abs(cardPoint.y - anchorPoint.y),
				});
			}
		}
	}
}
