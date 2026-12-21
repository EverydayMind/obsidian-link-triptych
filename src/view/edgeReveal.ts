import { fadeIn, hiddenFrames, MotionEffects, motionLoadCapMs, type Motion } from './motionEffects';
import type { TransitionReadiness } from './transitionReadiness';

/** Reveals the curves after a fresh geometry write following card or pane motion. */
export class EdgeReveal implements Motion {
	private readonly effects = new MotionEffects();
	private readonly win: Window;
	private ended = false;
	private cap: number | undefined;

	constructor(
		private readonly edges: SVGSVGElement,
		private readonly readiness: TransitionReadiness,
		private readonly onEnd: () => void,
	) {
		this.win = edges.win;
	}

	async start(duration: number): Promise<void> {
		try {
			void this.effects.animate(this.edges, hiddenFrames, 0);
			this.cap = this.win.setTimeout(() => this.cancel(), motionLoadCapMs);
			const drawn = await this.readiness.whenDrawn(this);
			if (this.ended) return;
			if (!drawn) {
				this.cancel();
				return;
			}
			this.win.clearTimeout(this.cap);
			this.cap = undefined;
			this.effects.cancel();
			await this.effects.animate(this.edges, fadeIn, duration);
			if (this.ended) return;
			this.cancel();
		} catch (error) {
			this.cancel();
			console.error(error);
		}
	}

	cancel(): void {
		if (this.ended) return;
		this.ended = true;
		this.win.clearTimeout(this.cap);
		this.readiness.cancelWaits(this);
		this.effects.cancel();
		this.onEnd();
	}
}
