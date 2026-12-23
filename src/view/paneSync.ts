import { buildScrollMap, type ScrollControl, type ScrollMap, type ScrollMapInput } from '../core/scrollMap';
import { clampScrollTarget, classifyScroll, initialSyncState, reduceSync } from '../core/syncState';
import type { ExpectedWrite, SyncEvent, SyncMode, SyncOptions } from '../core/syncState';
import type { Side } from '../core/types';

interface ScrollNotice {
	at: number;
	dragging: boolean;
	lastInputAt: number | null;
}

const scrollKeys = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Space', 'Spacebar']);

/** Handles user scroll input and frame-based synchronization for one pane. */
export class PaneSync {
	private state;
	private readonly actions: Array<'toggle' | 'resync'> = [];
	private readonly scrolls: ScrollNotice[] = [];
	private drag: { win: Window; pointer: number } | null = null;
	private lastInputAt: number | null = null;
	private expected: ExpectedWrite | null = null;
	private userScrolled = false;
	/** Where the last new center falls among the queued actions (they may be older or newer than it). */
	private recenterAt: number | null = null;
	private top = 0;
	private scrollHeight = 0;
	private viewport = 0;
	private planned = 0;
	private writeTarget = false;
	private now = 0;
	private win: Window;
	private folded = false;
	private foldedTop: number | null = null;
	private mapping: { input: ScrollMapInput; map: ScrollMap } | null = null;

	constructor(
		readonly side: Side,
		private readonly scroller: HTMLElement,
		enabled: boolean,
		private readonly onChange: () => void,
	) {
		this.state = initialSyncState(enabled);
		this.win = scroller.win;
		scroller.addEventListener('scroll', this.onScroll, { passive: true });
		scroller.addEventListener('wheel', this.onInput, { passive: true });
		scroller.addEventListener('touchmove', this.onInput, { passive: true });
		scroller.addEventListener('keydown', this.onKey);
		scroller.addEventListener('pointerdown', this.onPointerDown);
	}

	/** Returns the current synchronization mode. */
	get mode(): SyncMode {
		return this.state.mode;
	}

	/** Saves the position before the scroller is hidden. */
	fold(): void {
		if (this.folded) return;
		this.foldedTop ??= this.scroller.scrollTop;
		this.folded = true;
		this.clearInput();
		this.userScrolled = false;
	}

	/** Replaces the saved position with one derived from the folded pane's first visible card. */
	restoreTo(top: number): void {
		if (this.foldedTop !== null && !this.folded) this.foldedTop = top;
	}

	/** Resumes after the scroller is displayed and restores position in the next frame. */
	unfold(): void {
		if (!this.folded) return;
		this.folded = false;
		this.scrolls.length = 0;
	}

	/** Reads the scroll position and consumes input notices. */
	read(now: number): void {
		const win = this.scroller.win;
		if (win !== this.win) {
			this.clearInput();
			this.win = win;
			if (this.needsFrame()) this.state.catchStart = now;
		}
		this.now = now;
		this.top = this.scroller.scrollTop;
		this.scrollHeight = this.scroller.scrollHeight;
		const previousViewport = this.viewport;
		this.viewport = this.scroller.clientHeight;
		// A taller viewport makes the browser cut a position near the end.
		const clampedByGrowth = previousViewport > 0 && this.viewport > previousViewport && this.top < this.planned
			&& this.top >= Math.max(0, this.scrollHeight - this.viewport) - 0.5;
		this.planned = this.top;
		this.writeTarget = false;
		const focused = this.scroller.contains(this.scroller.doc.activeElement);
		// Scroll events have no position payload. Sample the final position in the read phase.
		const scrolls = this.scrolls.splice(0);
		this.userScrolled = this.foldedTop === null && scrolls.some(({ at, dragging, lastInputAt }) => {
			const expected = this.expected;
			const own = classifyScroll({ observed: this.top, expected, dragging: false, lastInputAt: null, now: at }) === 'own';
			if (own && expected && !dragging && (lastInputAt === null || lastInputAt <= expected.at)) return false;
			const origin = classifyScroll({ observed: this.top, expected, dragging, lastInputAt, now: at });
			return origin === 'user' || (origin === 'other' && focused && !clampedByGrowth);
		});
	}

	/** Returns the scroll position sampled by read. */
	get scrollTop(): number {
		return this.top;
	}

	/** Returns the viewport height sampled by read. */
	get clientHeight(): number {
		return this.viewport;
	}

	/** Plans scroll using the track height that will be committed in this frame. */
	compute(input: {
		now: number; V: number; Rc: number; Hc: number;
		controls: ScrollControl[];
		S: number; options: SyncOptions;
		centerScroll: 'user' | 'plugin' | null;
		layoutChanged: boolean;
		firstVisible: { key: string; oldTop: number; newTop: number } | null;
	}): void {
		const { now, V, Rc, Hc, controls, S, options, centerScroll, layoutChanged, firstVisible } = input;
		const clamp = (value: number) => clampScrollTarget(value, layoutChanged ? S : this.scrollHeight, this.viewport);
		this.planned = clamp(this.top);
		if (!this.actions.length && !this.userScrolled && this.recenterAt === null && this.foldedTop === null
			&& !centerScroll && !layoutChanged && !this.needsFrame()) return;
		const map = this.scrollMap({
			controls, centerRange: Rc, centerViewport: Hc, sideRange: Math.max(0, S - this.viewport),
			sideViewport: this.viewport, focusRatio: 0.35,
		});
		const restoredTop = this.foldedTop;
		this.foldedTop = null;
		const mapped = map.enabled ? map.map(V) : null;
		// Without a scroll map a pane keeps its place: the restored one, or a new center's start.
		let held = restoredTop ?? this.planned;
		const target = () => mapped ?? held;
		let nextTop: number | null = null;
		if (restoredTop !== null) {
			const attached = this.mode === 'attached' || this.mode === 'catching-up';
			if (attached) this.state = initialSyncState(true);
			nextTop = attached ? target() : restoredTop;
		}
		// A new center's start position wins over the frame's other events, but not over a toggle or
		// resync queued after it (a folded pane holds both until it opens).
		let recenterTop: number | null = null;
		const recenter = () => {
			const attached = this.mode !== 'locked-off';
			recenterTop = attached && mapped !== null ? mapped : 0;
			held = recenterTop;
			this.state = initialSyncState(attached);
		};
		const apply = (event: SyncEvent) => {
			const result = reduceSync(this.state, event, now, options);
			this.state = result.state;
			if (result.write !== null) {
				nextTop = result.write;
				if (event.type === 'toggle' || event.type === 'resync') recenterTop = null;
			} else if (result.preserveAnchor && firstVisible) nextTop = this.top + firstVisible.newTop - firstVisible.oldTop;
			if (restoredTop === null && (event.type === 'side-scroll-user' || (this.mode === 'locked-off' && event.type === 'toggle'))) nextTop = null;
		};
		const queued = this.actions.splice(0);
		const recenterAt = this.recenterAt;
		this.recenterAt = null;
		queued.forEach((type, index) => {
			if (index === recenterAt) recenter();
			apply({ type, target: target() });
		});
		if (recenterAt !== null && recenterAt >= queued.length) recenter();
		if (this.userScrolled) apply({ type: 'side-scroll-user' });
		if (restoredTop === null) {
			if (centerScroll && map.enabled) apply({ type: 'center-scroll', source: centerScroll, target: target(), sideTop: this.planned });
			if (layoutChanged) apply({ type: 'layout-change', target: target() });
		}
		if (!map.enabled && this.needsFrame()) this.state = initialSyncState(true);
		apply({ type: 'frame' });
		// A new center's position takes priority over preserving the old layout.
		nextTop = recenterTop ?? nextTop;
		if (nextTop !== null) {
			const clamped = clamp(nextTop);
			if (restoredTop !== null) this.expected = { value: clamped, at: this.now };
			if (Math.abs(clamped - (restoredTop !== null ? this.top : this.planned)) >= 0.5) {
				this.planned = clamped;
				this.writeTarget = true;
			}
		}
	}

	/**
	 * Predicts where an attached pane will scroll for the center position V, from the last scroll map,
	 * so the read phase can measure the cards that a large jump will bring into view.
	 */
	predictTop(V: number): number | null {
		const map = this.mapping?.map;
		if (this.mode !== 'attached' || !map?.enabled) return null;
		return clampScrollTarget(map.map(V), this.scrollHeight, this.viewport);
	}

	/** Returns the planned scroll position for edge geometry. */
	plannedScrollTop(): number {
		return this.planned;
	}

	/** Commits the planned scroll and records its expected notification. */
	write(): void {
		if (this.writeTarget || Math.abs(this.planned - this.top) >= 0.5) {
			// A shrinking track can clamp scrollTop without an explicit assignment.
			this.expected = { value: this.planned, at: this.now };
		}
		if (!this.writeTarget) return;
		this.writeTarget = false;
		this.scroller.scrollTop = this.planned;
	}

	/** Queues a change to the user-controlled sync switch. */
	toggle(): void {
		this.actions.push('toggle');
		this.onChange();
	}

	/** Queues an immediate reattachment. */
	resync(): void {
		this.actions.push('resync');
		this.onChange();
	}

	/** Applies a sync default or a mode change and clears stale input state. */
	reset(enabled: boolean): void {
		this.state = initialSyncState(enabled);
		this.actions.length = 0;
		if (this.recenterAt !== null) this.recenterAt = 0;
		this.clearInput();
		this.onChange();
	}

	/** Starts a new center: a detached or catching-up pane reattaches, a locked one returns to the top. */
	recenter(): void {
		this.recenterAt = this.actions.length;
		this.clearUserInput();
		this.onChange();
	}

	/** Returns whether catch-up needs another frame. */
	needsFrame(): boolean {
		return !this.folded && this.mode === 'catching-up';
	}

	/** Unbinds input handlers and any active pointer tracking. */
	dispose(): void {
		this.scroller.removeEventListener('scroll', this.onScroll);
		this.scroller.removeEventListener('wheel', this.onInput);
		this.scroller.removeEventListener('touchmove', this.onInput);
		this.scroller.removeEventListener('keydown', this.onKey);
		this.scroller.removeEventListener('pointerdown', this.onPointerDown);
		this.endDrag();
	}

	private readonly onScroll = () => {
		if (this.folded) return;
		this.scrolls.push({ at: this.clock(), dragging: this.drag !== null, lastInputAt: this.lastInputAt });
		this.onChange();
	};

	private readonly onInput = () => {
		if (this.folded) return;
		this.lastInputAt = this.clock();
	};

	private readonly onKey = (event: KeyboardEvent) => {
		// Space on a button in the pane (a summary row, a chip) activates it and does not scroll.
		const target = event.target;
		if (target && 'tagName' in target && target.tagName === 'BUTTON' && (event.key === ' ' || event.key === 'Spacebar')) return;
		if (scrollKeys.has(event.key)) this.onInput();
	};

	private readonly onPointerDown = (event: PointerEvent) => {
		if (this.folded || event.button !== 0 || this.drag) return;
		const win = this.scroller.win;
		this.drag = { win, pointer: event.pointerId };
		win.addEventListener('pointerup', this.onPointerEnd, true);
		win.addEventListener('pointercancel', this.onPointerEnd, true);
		win.addEventListener('blur', this.endDrag);
	};

	private readonly onPointerEnd = (event: PointerEvent) => {
		if (event.pointerId !== this.drag?.pointer) return;
		this.onInput();
		this.endDrag();
	};

	private readonly endDrag = () => {
		if (!this.drag) return;
		const { win } = this.drag;
		win.removeEventListener('pointerup', this.onPointerEnd, true);
		win.removeEventListener('pointercancel', this.onPointerEnd, true);
		win.removeEventListener('blur', this.endDrag);
		this.drag = null;
	};

	private clock(): number {
		return this.scroller.win.performance.now();
	}

	private clearInput(): void {
		this.expected = null;
		this.clearUserInput();
	}

	private clearUserInput(): void {
		this.scrolls.length = 0;
		this.lastInputAt = null;
		this.endDrag();
	}

	private scrollMap(input: ScrollMapInput): ScrollMap {
		const old = this.mapping?.input;
		if (old?.controls !== input.controls || old.centerRange !== input.centerRange
			|| old.centerViewport !== input.centerViewport || old.sideRange !== input.sideRange
			|| old.sideViewport !== input.sideViewport || old.focusRatio !== input.focusRatio) {
			this.mapping = { input, map: buildScrollMap(input) };
		}
		return this.mapping!.map;
	}
}
