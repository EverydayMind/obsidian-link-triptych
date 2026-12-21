const easing = 'cubic-bezier(.2,.7,.2,1)';

export const motionLoadCapMs = 1500;
export const hiddenFrames = [{ opacity: 0 }, { opacity: 0 }];
export const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
export const fadeOut = [{ opacity: 1 }, { opacity: 0 }];

export interface Motion {
	readonly hidingCards?: boolean;
	cancel(): void;
}

export function canAnimate(root: HTMLElement, animationMs: number, composing: boolean): boolean {
	return animationMs > 0 && !composing && typeof root.animate === 'function'
		&& !root.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Owns the filled Web Animations until their phase or run ends. */
export class MotionEffects {
	private readonly animations: Animation[] = [];

	animate(el: Element, frames: Keyframe[], duration: number): Promise<unknown> {
		if (typeof el.animate !== 'function') return Promise.resolve();
		const animation = el.animate(frames, { duration, easing, fill: 'forwards' });
		this.animations.push(animation);
		return animation.finished.catch(() => undefined);
	}

	cancel(): void {
		for (const animation of this.animations.splice(0)) animation.cancel();
	}
}
