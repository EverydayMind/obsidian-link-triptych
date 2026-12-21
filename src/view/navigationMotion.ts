import type { Side } from '../core/types';
import { arriveCards, capture, createGhost, ghostBody, placedCards, type TransitionRows } from './cardMotion';
import type { OverlayElements } from './hostOverlay';
import { fadeOut, hiddenFrames, MotionEffects, motionLoadCapMs, type Motion } from './motionEffects';
import type { TransitionReadiness } from './transitionReadiness';

/** Keeps the old cards visible while the destination's cards are placed. */
export class NavigationMotion implements Motion {
	private readonly win: Window;
	private readonly effects = new MotionEffects();
	private readonly ghosts = new Map<string, HTMLElement>();
	private ended = false;
	private cap: number | undefined;
	hidingCards = true;

	constructor(
		private readonly overlay: OverlayElements,
		private readonly sides: readonly Side[],
		private readonly rows: TransitionRows,
		private readonly readiness: TransitionReadiness,
		private readonly onEnd: (arrived: boolean) => void,
	) {
		this.win = overlay.root.win;
	}

	async start(path: string, gen: number, duration: number, captureOld: boolean): Promise<void> {
		const { overlay, effects, sides } = this;
		const tracks = sides.map(side => overlay[side].track);
		try {
			this.cap = this.win.setTimeout(() => this.cancel(), motionLoadCapMs);
			const rows = captureOld ? capture(overlay, overlay.root.getBoundingClientRect(), sides, this.rows, false) : [];
			const previous = placedCards(rows);
			const snapshots = rows.flatMap(row => row.card ? [{
				key: row.card.key, rect: row.rect, title: row.card.target.title, body: ghostBody(row, row.side),
				clipPath: row.clipTop || row.clipBottom ? `inset(${row.clipTop}px 0 ${row.clipBottom}px 0)` : undefined,
			}] : []);
			for (const { key, rect, title, body, clipPath } of snapshots) {
				this.ghosts.set(key, createGhost(overlay.ghosts, rect, title, body, clipPath));
			}
			overlay.root.addClass('is-arriving');
			for (const track of tracks) track.setAttribute('inert', '');
			for (const el of [...tracks, overlay.edges]) void effects.animate(el, hiddenFrames, 0);

			const placed = await this.readiness.whenPlaced(path, gen, this);
			if (this.ended) return;
			if (!placed) {
				this.cancel();
				return;
			}
			await this.readiness.whenSettled(this.win, this);
			if (this.ended) return;
			this.win.clearTimeout(this.cap);
			this.cap = undefined;

			effects.cancel();
			const next = capture(overlay, overlay.root.getBoundingClientRect(), sides, this.rows, true);
			const arrival = arriveCards(next, previous, sides, effects, duration, {
				offset: 0, matchedOpacity: 1, onMatch: key => {
					this.ghosts.get(key)?.remove();
					this.ghosts.delete(key);
				},
			});
			for (const ghost of this.ghosts.values()) arrival.push(effects.animate(ghost, fadeOut, duration));
			void effects.animate(overlay.edges, hiddenFrames, 0);
			this.hidingCards = false;
			for (const track of tracks) track.removeAttribute('inert');
			await Promise.all(arrival);
			if (this.ended) return;
			this.cleanup(true);
		} catch (error) {
			this.cancel();
			console.error(error);
		}
	}

	cancel(): void {
		this.cleanup(false);
	}

	private cleanup(arrived: boolean): void {
		if (this.ended) return;
		this.ended = true;
		this.win.clearTimeout(this.cap);
		this.readiness.cancelWaits(this);
		this.effects.cancel();
		for (const ghost of this.ghosts.values()) ghost.remove();
		this.ghosts.clear();
		const { root } = this.overlay;
		root.removeClass('is-arriving');
		for (const side of this.sides) this.overlay[side].track.removeAttribute('inert');
		this.onEnd(arrived);
	}
}
