import type { EditorView } from '@codemirror/view';

const inputEvents = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
const capturePassive = { capture: true, passive: true };

/** Tracks recent input within the current center editor. */
export class CenterInput {
	private win: Window | null = null;
	private lastInputAt: number | null = null;
	private pointer: number | null = null;

	constructor(private readonly editor: () => Pick<EditorView, 'scrollDOM'> | null) {}

	/** Binds input to the host window and resets timing across windows. */
	bind(win: Window): void {
		this.unbind();
		this.win = win;
		for (const type of inputEvents) win.addEventListener(type, this.onInput, capturePassive);
	}

	/** Removes the window listeners and forgets previous input. */
	unbind(): void {
		const win = this.win;
		if (!win) return;
		for (const type of inputEvents) win.removeEventListener(type, this.onInput, true);
		this.endDrag();
		this.lastInputAt = null;
		this.win = null;
	}

	/** Reports a drag in progress or input after the given time. */
	inputSince(at: number): boolean {
		return this.pointer !== null || (this.lastInputAt !== null && this.lastInputAt > at);
	}

	/** Reports a drag in progress or input within the scroll attribution window. */
	isUser(now: number): boolean {
		return this.pointer !== null || (this.lastInputAt !== null && now - this.lastInputAt <= 300);
	}

	private readonly onInput = (event: Event): void => {
		const win = this.win;
		const target = event.target;
		if (!win || !target || !('nodeType' in target) || !this.editor()?.scrollDOM.contains(target as Node)) return;
		this.lastInputAt = win.performance.now();
		if (event.type !== 'pointerdown' || this.pointer !== null) return;
		this.pointer = (event as PointerEvent).pointerId;
		win.addEventListener('pointerup', this.onPointerEnd, capturePassive);
		win.addEventListener('pointercancel', this.onPointerEnd, capturePassive);
		win.addEventListener('blur', this.endDrag);
	};

	private readonly onPointerEnd = (event: PointerEvent): void => {
		if (!this.win || event.pointerId !== this.pointer) return;
		this.lastInputAt = this.win.performance.now();
		this.endDrag();
	};

	private readonly endDrag = (): void => {
		if (this.pointer === null || !this.win) return;
		this.win.removeEventListener('pointerup', this.onPointerEnd, true);
		this.win.removeEventListener('pointercancel', this.onPointerEnd, true);
		this.win.removeEventListener('blur', this.endDrag);
		this.pointer = null;
	};
}
