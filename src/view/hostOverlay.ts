import { setIcon } from 'obsidian';
import { paneWidth, type PaneFit } from '../core/paneFit';
import type { SyncMode } from '../core/syncState';
import type { Side } from '../core/types';

/** DOM owned by one side pane. */
export interface PaneElements {
	pane: HTMLElement;
	header: HTMLElement;
	title: HTMLElement;
	count: HTMLElement;
	rail: HTMLButtonElement;
	railCount: HTMLElement;
	sync: HTMLButtonElement;
	scroller: HTMLElement;
	track: HTMLElement;
	empty: HTMLElement;
}

export type PaneStatus = 'loading' | 'ready' | 'empty';

/** All DOM owned by the overlay. */
export interface OverlayElements {
	root: HTMLElement;
	left: PaneElements;
	right: PaneElements;
	edges: SVGSVGElement;
	veil: HTMLElement;
	ghosts: HTMLElement;
}

const variables = ['--lt-orig-pl', '--lt-orig-pr', '--lt-left-w', '--lt-right-w'];
const sides = ['left', 'right'] as const;
const syncIcons = { attached: 'link', 'catching-up': 'link', detached: 'unlink', 'locked-off': 'lock' } as const;

/** Reports whether a pane shows no cards: a rail, or left out of the view. */
export function isFolded(pane: HTMLElement): boolean {
	return pane.classList.contains('is-rail') || pane.classList.contains('is-hidden');
}

/** Updates a pane's sync icon and accessible state. */
export function updateSyncButton(button: HTMLButtonElement, mode: SyncMode, label: string, disabled: boolean): void {
	if (button.dataset.syncMode !== mode) {
		setIcon(button, syncIcons[mode]);
		button.dataset.syncMode = mode;
		button.setAttribute('aria-pressed', String(mode !== 'locked-off'));
		button.setAttribute('aria-label', label);
		button.title = label;
	}
	if (button.disabled !== disabled) button.disabled = disabled;
}

/** Adds side panes around an existing view and restores the host on removal. */
export class HostOverlay {
	private mounted: OverlayElements | null = null;
	private strip: HTMLElement | null = null;
	private originalStyle: string | null = null;
	private originalCss: Array<{ key: string; value: string; priority: string }> = [];
	private originalValues: Array<{ key: string; value: string; priority: string }> = [];
	private hadHostClass = false;
	private hadContentClass = false;
	private padding = 0;

	constructor(
		private readonly host: { containerEl: HTMLElement; contentEl: HTMLElement },
		private readonly labels: { left: string; right: string },
		private readonly railLabels: Record<Side, string>,
	) {}

	/** Mounts one overlay without moving any native children. */
	mount(): OverlayElements {
		if (this.mounted) return this.mounted;
		const { containerEl, contentEl } = this.host;
		this.originalStyle = contentEl.getAttribute('style');
		this.originalCss = Array.from(contentEl.style, key => ({
			key,
			value: contentEl.style.getPropertyValue(key),
			priority: contentEl.style.getPropertyPriority(key),
		}));
		this.originalValues = this.originalCss.filter(({ key }) => variables.includes(key));
		this.hadHostClass = containerEl.classList.contains('lt-host');
		this.hadContentClass = contentEl.classList.contains('lt-host-content');
		this.measurePadding();
		const root = contentEl.createDiv({ cls: 'lt-root' });
		const left = this.createPane(root, 'left');
		const right = this.createPane(root, 'right');
		const edges = root.createSvg('svg', { cls: 'lt-edges', attr: { 'aria-hidden': 'true' } });
		const veil = root.createDiv({ cls: 'lt-veil', attr: { 'aria-hidden': 'true' } });
		const ghosts = root.createDiv({ cls: 'lt-ghost-layer', attr: { 'aria-hidden': 'true' } });
		this.mounted = { root, left, right, edges, veil, ghosts };
		return this.mounted;
	}

	/** Applies the fitted widths and visibility of each pane. */
	setFit(fit: Exclude<PaneFit, { kind: 'none' }>): void {
		if (!this.mounted) return;
		const { containerEl, contentEl } = this.host;
		contentEl.setCssProps({
			'--lt-left-w': `${paneWidth(fit.left)}px`,
			'--lt-right-w': `${paneWidth(fit.right)}px`,
		});
		containerEl.addClass('lt-host');
		contentEl.addClass('lt-host-content');
		for (const side of sides) {
			const { pane } = this.mounted[side];
			pane.toggleClass('is-rail', fit[side].mode === 'rail');
			pane.toggleClass('is-hidden', fit[side].mode === 'hidden');
		}
		this.placeStrip();
	}

	setStrip(strip: HTMLElement | null): void {
		if (strip === this.strip) return;
		this.strip?.remove();
		this.strip = strip;
		this.placeStrip();
	}

	private placeStrip(): void {
		if (!this.mounted || !this.strip) return;
		const { left, right } = this.mounted;
		const open = !isFolded(right.pane) ? right : !isFolded(left.pane) ? left : null;
		// Above the cards: the status bar floats over the lower end of the last pane.
		if (open && this.strip.parentElement !== open.pane) open.scroller.before(this.strip);
	}

	get originalPadding(): number {
		return this.padding;
	}

	/** Checks host width stability and the editor's actual content box. */
	matchesFit(before: number, fit: Exclude<PaneFit, { kind: 'none' }>, scroller: Element | null, editable: boolean): boolean {
		const { contentEl } = this.host;
		if (contentEl.clientWidth !== before) return false;
		if (!editable) return true;
		const expected = before - this.padding - paneWidth(fit.left) - paneWidth(fit.right);
		return scroller !== null && contentEl.contains(scroller) && Math.abs(scroller.getBoundingClientRect().width - expected) <= 2;
	}

	setCount(side: Side, text: string): void {
		this.mounted?.[side].count.setText(text);
		this.mounted?.[side].railCount.setText(text);
	}

	setPaneStatus(side: Side, status: PaneStatus, emptyMessage?: string): void {
		const elements = this.mounted?.[side];
		if (!elements) return;
		if (emptyMessage !== undefined && elements.empty.textContent !== emptyMessage) elements.empty.setText(emptyMessage);
		elements.pane.toggleClass('is-loading', status === 'loading');
		elements.pane.toggleClass('is-empty', status === 'empty');
	}

	bindRails(open: (side: Side) => void): () => void {
		const { left, right } = this.mounted!;
		const openLeft = () => open('left');
		const openRight = () => open('right');
		left.rail.addEventListener('click', openLeft);
		right.rail.addEventListener('click', openRight);
		return () => {
			left.rail.removeEventListener('click', openLeft);
			right.rail.removeEventListener('click', openRight);
		};
	}

	focusWillBeHidden(fit: PaneFit): boolean {
		if (!this.mounted) return false;
		const elements = this.mounted;
		const { root } = elements;
		const active = root.doc.activeElement;
		if (fit.kind === 'none') return root.contains(active);
		const stripPane = fit.right.mode === 'open' ? elements.right.pane : elements.left.pane;
		if (this.strip?.contains(active) && this.strip.parentElement !== stripPane) return true;
		return sides.some(side => {
			const { pane, scroller, header } = elements[side];
			if (fit[side].mode === 'hidden') return pane.contains(active);
			return fit[side].mode === 'rail' && (scroller.contains(active) || header.contains(active));
		});
	}

	/** Remeasures native padding after a theme or CSS change. */
	remeasureOriginalPadding(): void {
		if (!this.mounted) return;
		const { containerEl, contentEl } = this.host;
		contentEl.removeClass('lt-host-content');
		containerEl.removeClass('lt-host');
		this.measurePadding();
		containerEl.addClass('lt-host');
		contentEl.addClass('lt-host-content');
	}

	/** Removes owned DOM and restores the host's original styling. */
	unmount(): void {
		if (!this.mounted) return;
		const { containerEl, contentEl } = this.host;
		this.mounted.root.remove();
		this.mounted = null;
		this.strip = null;
		if (!this.hadHostClass) containerEl.removeClass('lt-host');
		if (!this.hadContentClass) contentEl.removeClass('lt-host-content');
		const { style } = contentEl;
		for (const key of variables) style.removeProperty(key);
		for (const { key, value, priority } of this.originalValues) style.setProperty(key, value, priority);
		const unchanged = style.length === this.originalCss.length && this.originalCss.every(({ key, value, priority }) =>
			style.getPropertyValue(key) === value && style.getPropertyPriority(key) === priority);
		if (!unchanged) return;
		if (this.originalStyle === null) contentEl.removeAttribute('style');
		else if (contentEl.getAttribute('style') !== this.originalStyle) contentEl.setAttribute('style', this.originalStyle);
	}

	/** Returns the overlay while mounted. */
	get elements(): OverlayElements | null {
		return this.mounted;
	}

	private measurePadding(): void {
		const { contentEl } = this.host;
		const { paddingLeft, paddingRight } = contentEl.win.getComputedStyle(contentEl);
		this.padding = (parseFloat(paddingLeft) || 0) + (parseFloat(paddingRight) || 0);
		contentEl.setCssProps({ '--lt-orig-pl': paddingLeft || '0px', '--lt-orig-pr': paddingRight || '0px' });
	}

	private createPane(root: HTMLElement, side: Side): PaneElements {
		const pane = root.createDiv({ cls: `lt-pane lt-pane-${side} is-loading` });
		const header = pane.createDiv({ cls: 'lt-pane-header' });
		const title = header.createSpan({ cls: 'lt-pane-title', text: this.labels[side] });
		const count = header.createSpan({ cls: 'lt-pane-count' });
		const sync = header.createEl('button', { cls: 'lt-sync-toggle clickable-icon', attr: { type: 'button' } });
		const scroller = pane.createDiv({ cls: 'lt-pane-scroller', attr: { tabindex: '-1' } });
		const track = scroller.createDiv({ cls: 'lt-track' });
		const empty = scroller.createDiv({ cls: 'lt-pane-empty' });
		const label = this.railLabels[side];
		const rail = pane.createEl('button', {
			cls: 'lt-pane-rail',
			attr: { type: 'button', 'aria-label': label, title: label, 'aria-expanded': 'false' },
		});
		setIcon(rail.createSpan({ cls: 'lt-pane-rail-icon', attr: { 'aria-hidden': 'true' } }), `panel-${side}-open`);
		rail.createSpan({ cls: 'lt-pane-rail-title', text: this.labels[side] });
		const railCount = rail.createSpan({ cls: 'lt-pane-rail-count' });
		return { pane, header, title, count, sync, scroller, track, empty, rail, railCount };
	}
}
