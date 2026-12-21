import { Component, MarkdownRenderer, type App } from 'obsidian';
import type { PreviewPlaceholder, PreviewText } from '../core/previewText';
import type { Snippet } from '../core/snippet';
import type { Span } from '../core/types';
import type { TransitionRow } from './cardMotion';
import type { createTranslator, MessageKey } from '../i18n';
import type { BacklinkEntry, CardModel, OutgoingEntry, Side, SideModel } from '../model/types';

/** Translates existing plugin messages. */
export type Translator = ReturnType<typeof createTranslator>;

const placeholderLabels: Record<PreviewPlaceholder, MessageKey> = {
	code: 'previewCode', embed: 'previewEmbed', image: 'previewImage', math: 'previewMath', table: 'previewTable',
};

/** User and observer events delegated to the tab controller. */
export interface CardActions {
	open(card: CardModel, entryIndex: number | null, evt: MouseEvent | KeyboardEvent): void;
	revealAnchor(card: CardModel, anchorId: string): void;
	expandTitleGroup(): void;
	cardVisible(card: CardModel, visible: boolean): void;
	hover?(card: CardModel, entered: boolean): void;
	focus?(card: CardModel, entered: boolean): void;
	handoffFocus?(side: Side, index: number, origin: Element): void;
	focusCenter?(): void;
	hoverTitle?(card: CardModel, targetEl: HTMLElement, event: MouseEvent): void;
	resized?(): void;
}

interface CardElements {
	card: CardModel;
	el: HTMLElement;
	head: HTMLElement;
	title: HTMLElement;
	badges: HTMLElement;
	entries: HTMLElement;
	preview: HTMLElement | null;
	component: PreviewComponent | null;
	pendingPreview: HTMLElement | null;
	events: AbortController;
	entryEvents: AbortController;
	headerKey: string;
	bodyKey: string;
	top?: number;
	pendingTop?: number;
	headOffset?: number;
}

class PreviewComponent extends Component {
	private retired = false;

	dispose(): void {
		this.retired = true;
		this.unload();
	}

	override addChild<T extends Component>(child: T): T {
		if (!this.retired) return super.addChild(child);
		child.unload();
		return child;
	}

	override register(cleanup: () => void): void {
		if (this.retired) cleanup();
		else super.register(cleanup);
	}
}

/** Constructs and reconciles the cards and their lazy content for one pane. */
export class CardList {
	private readonly cards = new Map<string, CardElements>();
	private readonly byElement = new Map<Element, CardElements>();
	private readonly heights = new Map<Element, number>();
	private readonly visible = new Set<CardElements>();
	private order: CardElements[] = [];
	private more: HTMLElement | null = null;
	private overflow: HTMLElement | null = null;
	private childOrder: readonly HTMLElement[] = [];
	private items: HTMLElement[] = [];
	private current: HTMLElement | null = null;
	private lastFocused: HTMLElement | null = null;
	private trackHeight: number | undefined;
	private intersection: IntersectionObserver | null = null;
	private resize: ResizeObserver | null = null;
	private detached = false;
	private folded: boolean;
	private readonly expand = () => this.actions.expandTitleGroup();

	constructor(
		private readonly track: HTMLElement,
		private readonly scroller: HTMLElement,
		private readonly side: Side,
		private readonly t: Translator,
		private readonly actions: CardActions,
		folded = false,
	) {
		this.folded = folded;
		this.bindObservers();
		track.addEventListener('focusin', this.onFocus);
		track.addEventListener('focusout', this.onFocusOut);
		track.addEventListener('keydown', this.onKey);
	}

	/** Rebinds observers to the current document after a window migration. */
	bindObservers(): void {
		if (this.folded || this.detached) return;
		this.disconnectObservers();
		for (const item of this.visible) this.setVisible(item, false);
		this.heights.clear();
		this.clearHeadOffsets();
		const win = this.track.win as Window & {
			IntersectionObserver?: typeof IntersectionObserver;
			ResizeObserver?: typeof ResizeObserver;
		};
		if (win.IntersectionObserver) {
			const observer = new win.IntersectionObserver(entries => {
				if (this.intersection !== observer) return;
				for (const entry of entries) {
					const item = this.byElement.get(entry.target);
					if (item) this.setVisible(item, entry.isIntersecting);
				}
			}, { root: this.scroller });
			this.intersection = observer;
		}
		if (win.ResizeObserver) {
			const observer = new win.ResizeObserver(entries => {
				if (this.resize !== observer) return;
				for (const entry of entries) {
					if (!this.track.contains(entry.target)) continue;
					const height = entry.borderBoxSize?.[0]?.blockSize;
					if (height !== undefined) this.heights.set(entry.target, height);
					else this.heights.delete(entry.target);
					const item = this.byElement.get(entry.target)
						?? (entry.target.parentElement ? this.byElement.get(entry.target.parentElement) : undefined);
					if (item) item.headOffset = undefined;
				}
				this.actions.resized?.();
			});
			this.resize = observer;
		}
		for (const item of this.order) this.observe(item);
		if (this.more) this.observeSize(this.more);
		if (this.overflow) this.observeSize(this.overflow);
	}

	/** Parks observation without losing the last measured heights while folded. */
	setFolded(folded: boolean): void {
		if (folded === this.folded || this.detached) return;
		this.folded = folded;
		if (folded) {
			this.disconnectObservers();
			this.visible.clear();
			for (const { card } of this.order) this.actions.cardVisible(card, false);
		} else this.bindObservers();
	}

	/** Applies a pane focus target after the frame has placed the rows. */
	focusPlaced(cardKey: string | undefined, fallback: number | 'current' | 'scroller'): void {
		const card = cardKey === undefined ? undefined : this.cards.get(cardKey);
		if (card) this.focusItem(card.el, { preventScroll: true });
		else {
			const item = typeof fallback === 'number' ? this.itemAt(fallback)
				: fallback === 'current' ? this.current : null;
			if (item) this.focusItem(item);
			else this.scroller.focus({ preventScroll: true });
		}
	}

	/** Reuses cards by key and preserves focus when the card order changes. */
	update(model: SideModel, keepFocus = true): void {
		const focus = this.track.doc.activeElement;
		const keys = new Set(model.cards.map(card => card.key));
		const focused = this.cardFromTarget(focus);
		if (keepFocus && focus) {
			if (focused && !keys.has(focused.card.key)) this.rememberFocus(focused.el, focus);
			else if (focus === this.more && model.hiddenTitleCount <= 0) this.rememberFocus(this.more, focus);
		}
		for (const item of this.order) {
			if (!keys.has(item.card.key)) this.remove(item);
		}
		this.order = model.cards.map(card => {
			const item = this.cards.get(card.key) ?? this.create(card);
			this.updateCard(item, card);
			return item;
		});
		this.more = this.summary(this.more, model.hiddenTitleCount, true);
		this.overflow = this.summary(this.overflow, model.overflow, false);
		const children: HTMLElement[] = [];
		let titleGroupEnded = false;
		for (const { el, card } of this.order) {
			if (!titleGroupEnded && card.group !== 'title') {
				if (this.more) children.push(this.more);
				titleGroupEnded = true;
			}
			children.push(el);
		}
		if (!titleGroupEnded && this.more) children.push(this.more);
		if (this.overflow) children.push(this.overflow);
		// Positional selectors (:nth-child) can move a head without resizing its card, so any change to the
		// track's child order, including an inserted or removed summary row, drops every cached head offset.
		if (children.length !== this.childOrder.length || children.some((el, index) => el !== this.childOrder[index])) {
			this.clearHeadOffsets();
		}
		this.childOrder = children;
		this.items = children.filter(el => el !== this.overflow);
		if (this.lastFocused && !this.items.includes(this.lastFocused)) this.lastFocused = null;
		this.setCurrent(this.lastFocused ?? this.items[0] ?? null);
		let next = this.track.firstElementChild;
		// Chips drawn again above may have moved the focus back onto their card.
		const active = this.track.doc.activeElement;
		for (const el of children) {
			if (el === next) next = next.nextElementSibling;
			else if (el !== active && (!active || !el.contains(active))) this.track.insertBefore(el, next);
			else {
				while (next && next !== el) {
					const after = next.nextElementSibling;
					this.track.appendChild(next);
					next = after;
				}
				next = el.nextElementSibling;
			}
		}
	}

	/** Fills backlink text and highlights in non-property entry order. */
	setSnippets(cardKey: string, snippets: Array<Snippet | null>, stale: boolean): void {
		const item = this.cards.get(cardKey);
		if (!item || this.side !== 'left') return;
		this.renderSnippets(item, snippets, stale);
		this.contentResized(item);
	}

	/** Shows a plain-text preview with lightweight formatting. */
	setTextPreview(cardKey: string, preview: PreviewText): void {
		const el = this.clearPreview(cardKey);
		if (!el) return;
		el.toggleClass('is-truncated', preview.truncated);
		for (const line of preview.lines) {
			const row = el.createDiv({ cls: `lt-preview-line lt-preview-${line.kind}`, text: line.text });
			if (line.placeholder) row.createSpan({ cls: 'lt-preview-ph', text: this.t(placeholderLabels[line.placeholder]) });
		}
		this.contentResized(this.cards.get(cardKey));
	}

	/** Renders Markdown into an inert container with a card-owned lifetime. */
	setMarkdownPreview(cardKey: string, markdown: string, sourcePath: string, app: App): void {
		const item = this.cards.get(cardKey);
		const el = this.clearPreview(cardKey);
		if (!item || !el) return;
		const content = el.createDiv({ cls: 'lt-preview-md', attr: { inert: '', 'aria-hidden': 'true' } });
		const component = new PreviewComponent();
		item.component = component;
		item.pendingPreview = content;
		component.load();
		void MarkdownRenderer.render(app, markdown, content, sourcePath, component).then(() => {
			if (item.component !== component) {
				content.remove();
				return;
			}
			item.pendingPreview = null;
			for (const input of content.querySelectorAll('input')) input.disabled = true;
			this.contentResized(item);
		}).catch(() => {
			if (!this.detached && item.component === component) this.clearPreview(cardKey);
		});
	}

	/** Shows an inert lazy-loaded image from a vault resource URL. */
	setImagePreview(cardKey: string, src: string): void {
		const el = this.clearPreview(cardKey);
		el?.createEl('img', { cls: 'lt-preview-image', attr: { src, alt: '', loading: 'lazy' } });
		this.contentResized(this.cards.get(cardKey));
	}

	/** Releases a previous preview and clears its rendered content. */
	clearPreview(cardKey: string): HTMLElement | null {
		const item = this.cards.get(cardKey);
		if (!item?.preview) return null;
		item.component?.dispose();
		item.component = null;
		item.pendingPreview = null;
		item.preview.removeClass('is-truncated');
		item.preview.empty();
		this.contentResized(item);
		return item.preview;
	}

	/** Returns current card heights and nodes in model order. */
	positions(): Array<{ key: string; el: HTMLElement; height: number }> {
		return this.order.map(({ card, el }) => ({ key: card.key, el, height: this.height(el) }));
	}

	/** Selects rows that may intersect the viewport before reading their client rectangles. */
	transitionRows(includeSummaries: boolean, clickedKey?: string): TransitionRow[] {
		if (this.folded) return [];
		const top = this.scroller.scrollTop;
		const bottom = top + this.scroller.clientHeight;
		const rows: TransitionRow[] = [];
		for (const item of this.order) {
			const y = item.top;
			if (y === undefined) continue;
			if (item.card.key === clickedKey || (y < bottom && y + (this.heights.get(item.el) ?? item.el.offsetHeight) > top)) {
				rows.push({ el: item.el, card: item.card });
			}
		}
		if (includeSummaries) {
			for (const el of [this.more, this.overflow]) if (el) rows.push({ el, card: null });
		}
		return rows;
	}

	/** Reads the distance from a card's top edge to its header's middle, for alignment. */
	headOffset(key: string): number {
		const item = this.cards.get(key);
		if (!item) return 0;
		if (this.resize && item.headOffset !== undefined) return item.headOffset;
		// offsetTop starts at the card's padding edge and ignores transforms; clientTop adds the border.
		const offset = item.head.offsetTop + item.el.clientTop + this.height(item.head) / 2;
		if (this.resize) item.headOffset = offset;
		return offset;
	}

	/** Invalidates cached header offsets while keeping ResizeObserver height entries. */
	remeasure(): void {
		this.clearHeadOffsets();
	}

	/** Reads auxiliary rows that also need positions in the track. */
	summaries(): Array<{ el: HTMLElement; height: number; titleGroup: boolean }> {
		const rows = [];
		if (this.more) rows.push({ el: this.more, height: this.height(this.more), titleGroup: true });
		if (this.overflow) rows.push({ el: this.overflow, height: this.height(this.overflow), titleGroup: false });
		return rows;
	}

	/** Writes changed card positions, then the track height (see placeCards and placeTrack). */
	place(tops: Map<string, { top: number; height: number }>, trackHeight: number, window: Span | null = null): void {
		this.placeTrack(trackHeight);
		this.placeCards(tops, window);
	}

	/**
	 * Writes the track height. Done before the pane's scrollTop so a growing track never clamps
	 * the scroll write; `height` is a plain non-inherited property, so only the track restyles.
	 */
	placeTrack(trackHeight: number): void {
		if (this.trackHeight !== undefined && Math.abs(this.trackHeight - trackHeight) < 0.5) return;
		this.track.setCssProps({ height: `${trackHeight}px` });
		this.trackHeight = trackHeight;
	}

	/**
	 * Writes changed card positions through the non-inherited `translate` property: a custom
	 * property would restyle each card's whole subtree (isolated GUI trace: ~600 elements, 12 ms
	 * per frame). With a window, a card whose old and new spans both lie outside it keeps its
	 * old position until it comes near, since moving it would show nothing.
	 */
	placeCards(tops: Map<string, { top: number; height: number }>, window: Span | null = null): void {
		const near = (top: number, height: number) => window === null || (top + height > window.top && top < window.bottom);
		for (const item of this.order) {
			const next = tops.get(item.card.key);
			if (next === undefined || (item.top !== undefined && Math.abs(item.top - next.top) < 0.5)) {
				item.pendingTop = undefined;
				continue;
			}
			if (item.top !== undefined && !near(item.top, next.height) && !near(next.top, next.height)) {
				item.pendingTop = next.top;
				continue;
			}
			this.writeTop(item, next.top);
		}
	}

	/** Reports active observers owned by this list. */
	observerCount(): number {
		return Number(this.intersection !== null) + Number(this.resize !== null);
	}

	/** Stops card interaction and observation while preserving the visible rows. */
	detach(): void {
		if (this.detached) return;
		this.detached = true;
		this.track.removeEventListener('focusin', this.onFocus);
		this.track.removeEventListener('focusout', this.onFocusOut);
		this.track.removeEventListener('keydown', this.onKey);
		this.disconnectObservers();
		for (const item of this.visible) this.setVisible(item, false);
		this.heights.clear();
		this.clearHeadOffsets();
		this.more?.removeEventListener('click', this.expand);
		for (const item of this.order) {
			item.events.abort();
			item.entryEvents.abort();
			item.pendingPreview?.remove();
			item.pendingPreview = null;
			item.component?.dispose();
			item.component = null;
		}
	}

	/** Removes the visual rows and releases their preview components. */
	dispose(): void {
		this.detach();
		for (const item of this.order) this.remove(item);
		this.more?.remove();
		this.overflow?.remove();
		this.more = this.overflow = null;
		this.order = [];
		this.items = [];
		this.current = null;
		this.lastFocused = null;
	}

	private readonly onFocus = (event: FocusEvent): void => {
		const item = this.cardFromTarget(event.target);
		const row = item?.el ?? (event.target === this.more ? this.more : null);
		if (row) {
			this.lastFocused = row;
			this.setCurrent(row);
		}
		if (!item) return;
		item.headOffset = undefined;
		if (item.pendingTop !== undefined) this.writeTop(item, item.pendingTop);
		if (item !== this.cardFromTarget(event.relatedTarget)) this.actions.focus?.(item.card, true);
	};

	private readonly onFocusOut = (event: FocusEvent): void => {
		const item = this.cardFromTarget(event.target);
		if (!item) return;
		item.headOffset = undefined;
		if (item !== this.cardFromTarget(event.relatedTarget)) this.actions.focus?.(item.card, false);
	};

	private readonly onKey = (event: KeyboardEvent): void => {
		const item = this.cardFromTarget(event.target);
		const row = item?.el ?? this.more;
		if (!row || event.target !== row) return;
		const { key } = event;
		if (item && (key === 'Enter' || key === ' ')) {
			event.preventDefault();
			if (key === ' ') event.stopPropagation();
			this.actions.open(item.card, null, event);
		} else if (key === 'Escape') {
			this.actions.focusCenter?.();
		} else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
			let index: number;
			switch (key) {
				case 'Home': index = 0; break;
				case 'End': index = this.items.length - 1; break;
				case 'ArrowUp': index = this.items.indexOf(row) - 1; break;
				case 'ArrowDown': index = this.items.indexOf(row) + 1; break;
				default: return;
			}
			event.preventDefault();
			const next = this.itemAt(index);
			if (next && next !== row) this.focusItem(next);
		}
	};

	private cardFromTarget(target: EventTarget | null): CardElements | undefined {
		if (!target || !('nodeType' in target) || target.nodeType !== 1) return undefined;
		const el = (target as Element).closest('.lt-card');
		return el ? this.byElement.get(el) : undefined;
	}

	private itemAt(index: number): HTMLElement | null {
		return this.items[Math.max(0, Math.min(index, this.items.length - 1))] ?? null;
	}

	private rememberFocus(row: HTMLElement, origin: Element): void {
		this.actions.handoffFocus?.(this.side, this.items.indexOf(row), origin);
	}

	private setCurrent(row: HTMLElement | null): void {
		if (row === this.current) return;
		const setTabIndex = (el: HTMLElement | null, index: number) => {
			if (!el) return;
			el.tabIndex = index;
			const item = this.byElement.get(el);
			if (this.side !== 'right' || !item) return;
			for (const chip of item.entries.querySelectorAll<HTMLButtonElement>('.lt-chip')) chip.tabIndex = index;
		};
		setTabIndex(this.current, -1);
		this.current = row;
		setTabIndex(row, 0);
	}

	private focusItem(row: HTMLElement, options?: FocusOptions): void {
		const item = this.byElement.get(row);
		if (item?.pendingTop !== undefined) this.writeTop(item, item.pendingTop);
		row.focus(options);
	}

	private writeTop(item: CardElements, top: number): void {
		item.el.setCssProps({ translate: `0 ${top}px` });
		item.top = top;
		item.pendingTop = undefined;
	}

	private clearHeadOffsets(): void {
		for (const item of this.cards.values()) item.headOffset = undefined;
	}

	private disconnectObservers(): void {
		this.intersection?.disconnect();
		this.resize?.disconnect();
		this.intersection = this.resize = null;
	}

	private observeSize(el: HTMLElement): void {
		this.resize?.observe(el, { box: 'border-box' });
	}

	private observe(item: CardElements): void {
		if (this.folded) return;
		this.intersection?.observe(item.el);
		this.observeSize(item.el);
		this.observeSize(item.head);
		if (!this.intersection) this.setVisible(item, true);
	}

	private setVisible(item: CardElements, visible: boolean): void {
		if (this.visible.has(item) === visible) return;
		if (visible) this.visible.add(item);
		else this.visible.delete(item);
		this.actions.cardVisible(item.card, visible);
	}

	private height(el: HTMLElement): number {
		return this.heights.get(el) ?? el.getBoundingClientRect().height;
	}

	private contentResized(item: CardElements | undefined): void {
		if (!item || this.detached) return;
		this.heights.delete(item.el);
		item.headOffset = undefined;
		this.actions.resized?.();
	}

	private create(card: CardModel): CardElements {
		const el = this.track.createDiv({
			cls: `lt-card lt-card-${this.side}`,
			attr: { 'data-key': card.key, tabindex: -1, role: 'button' },
		});
		const head = el.createDiv({ cls: 'lt-card-head' });
		head.createSpan({ cls: 'lt-card-hue', attr: { 'aria-hidden': 'true' } });
		const title = head.createSpan({ cls: 'lt-card-title' });
		const badges = head.createSpan({ cls: 'lt-card-badges' });
		const entries = el.createDiv({ cls: this.side === 'left' ? 'lt-snippets' : 'lt-chips' });
		const preview = this.side === 'right' ? el.createDiv({ cls: 'lt-preview' }) : null;
		const events = new AbortController();
		const item: CardElements = {
			card, el, head, title, badges, entries, preview, events, entryEvents: new AbortController(),
			component: null, pendingPreview: null, headerKey: '', bodyKey: '',
		};
		const { signal } = events;
		el.addEventListener('click', evt => this.actions.open(item.card, null, evt), { signal });
		// A middle-click fires auxclick, not click; Keymap.isModEvent reads it as 'tab'.
		el.addEventListener('auxclick', evt => {
			if (evt.button === 1) this.actions.open(item.card, null, evt);
		}, { signal });
		// Keep Chromium's middle-button autoscroll from starting over a card.
		el.addEventListener('mousedown', evt => {
			if (evt.button === 1) evt.preventDefault();
		}, { signal });
		el.addEventListener('pointerenter', () => {
			item.headOffset = undefined;
			this.actions.hover?.(item.card, true);
		}, { signal });
		el.addEventListener('pointerleave', () => {
			item.headOffset = undefined;
			this.actions.hover?.(item.card, false);
		}, { signal });
		title.addEventListener('mouseover', evt => this.actions.hoverTitle?.(item.card, title, evt), { signal });
		this.cards.set(card.key, item);
		this.byElement.set(el, item);
		this.observe(item);
		return item;
	}

	private updateCard(item: CardElements, card: CardModel): void {
		item.card = card;
		const { title, resolved } = card.target;
		const inProperties = card.inProperties || (this.side === 'left' && card.entries.some(entry => entry.kind === 'frontmatter'));
		const headerKey = JSON.stringify([title, resolved, card.repeat, card.group, card.locationNotFound, inProperties, card.hue]);
		if (headerKey !== item.headerKey) {
			item.headerKey = headerKey;
			const { el, head, badges } = item;
			el.setCssProps({ '--lt-hue': String(card.hue) });
			el.toggleClass('is-unresolved', !resolved);
			el.toggleClass('is-repeat', card.repeat);
			el.toggleClass('is-title-group', card.group === 'title');
			el.toggleClass('is-location-missing', card.locationNotFound);
			el.toggleClass('in-properties', inProperties);
			el.setAttribute('aria-disabled', String(!resolved));
			item.title.setText(title);
			badges.empty();
			if (!resolved) badges.createSpan({ cls: 'lt-card-badge', text: this.t('unresolvedLink') });
			if (card.locationNotFound) badges.createSpan({ cls: 'lt-card-badge', text: this.t('locationNotFound') });
			if (inProperties) badges.createSpan({ cls: 'lt-card-badge', text: this.t('inProperties') });
			this.heights.delete(head);
			this.heights.delete(el);
			item.headOffset = undefined;
		}
		const bodyKey = JSON.stringify(this.side === 'left' ? [card.mtime, card.entries] : card.entries);
		if (bodyKey === item.bodyKey) return;
		item.bodyKey = bodyKey;
		this.heights.delete(item.el);
		item.headOffset = undefined;
		if (this.side === 'left') this.renderSnippets(item, [], false);
		else this.renderChips(item);
	}

	private renderSnippets(item: CardElements, snippets: Array<Snippet | null>, stale: boolean): void {
		item.entryEvents.abort();
		item.entryEvents = new AbortController();
		const { signal } = item.entryEvents;
		item.entries.empty();
		item.el.toggleClass('is-stale', stale);
		let index = 0;
		for (const [entryIndex, entry] of (item.card.entries as BacklinkEntry[]).entries()) {
			const property = entry.kind === 'frontmatter';
			const snippet = property ? null : snippets[index++];
			const text = property ? entry.key ?? '' : snippet?.text ?? entry.original;
			const row = item.entries.createDiv({ cls: property ? 'lt-snippet is-property' : 'lt-snippet' });
			const highlight = snippet?.highlight;
			if (highlight) {
				row.createSpan({ text: text.slice(0, highlight.from) });
				row.createEl('mark', { cls: 'lt-snippet-hl', text: text.slice(highlight.from, highlight.to) });
				row.createSpan({ text: text.slice(highlight.to) });
			} else row.setText(text);
			row.addEventListener('click', evt => {
				evt.stopPropagation();
				this.actions.open(item.card, entryIndex, evt);
			}, { signal });
			row.addEventListener('auxclick', evt => {
				if (evt.button !== 1) return;
				evt.stopPropagation();
				this.actions.open(item.card, entryIndex, evt);
			}, { signal });
		}
	}

	private renderChips(item: CardElements): void {
		const focus = this.track.doc.activeElement;
		// The card stays: a focused chip hands the focus to the chip in its place, or to the card.
		const focusedChip = focus && item.entries.contains(focus) ? [...item.entries.children].indexOf(focus) : -1;
		item.entryEvents.abort();
		item.entryEvents = new AbortController();
		const { signal } = item.entryEvents;
		item.entries.empty();
		for (const entry of item.card.entries as OutgoingEntry[]) {
			const line = entry.line + 1;
			const property = entry.kind === 'frontmatter';
			const text = property ? entry.key ?? '' : `L${line}`;
			const label = property ? text : this.t('occurrenceTooltip', { line });
			const button = item.entries.createEl('button', {
				cls: 'lt-chip',
				text,
				attr: { type: 'button', 'aria-label': label, title: label, tabindex: this.current === item.el ? 0 : -1 },
			});
			button.addEventListener('click', evt => {
				evt.stopPropagation();
				this.actions.revealAnchor(item.card, entry.anchorId);
			}, { signal });
		}
		if (focusedChip >= 0) {
			const chip = item.entries.children[focusedChip];
			(chip?.instanceOf(HTMLElement) ? chip : item.el).focus({ preventScroll: true });
		}
	}

	private summary(existing: HTMLElement | null, count: number, interactive: boolean): HTMLElement | null {
		if (count <= 0) {
			if (existing) {
				this.resize?.unobserve(existing);
				this.heights.delete(existing);
				existing.removeEventListener('click', this.expand);
				existing.remove();
			}
			return null;
		}
		const el = existing ?? this.track.createEl(interactive ? 'button' : 'div', { cls: 'lt-more' });
		const text = this.t('moreCards', { count });
		if (el.textContent !== text) {
			el.setText(text);
			this.heights.delete(el);
		}
		if (!existing) {
			this.observeSize(el);
			if (interactive) {
				el.setAttribute('type', 'button');
				el.tabIndex = -1;
				el.addEventListener('click', this.expand);
			}
		}
		return el;
	}

	private remove(item: CardElements): void {
		item.events.abort();
		item.entryEvents.abort();
		this.setVisible(item, false);
		if (!this.detached) {
			this.actions.hover?.(item.card, false);
			this.actions.focus?.(item.card, false);
		}
		this.clearPreview(item.card.key);
		this.intersection?.unobserve(item.el);
		this.resize?.unobserve(item.el);
		this.resize?.unobserve(item.head);
		this.heights.delete(item.el);
		this.heights.delete(item.head);
		item.headOffset = undefined;
		this.cards.delete(item.card.key);
		this.byElement.delete(item.el);
		item.el.remove();
	}
}
