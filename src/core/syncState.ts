export type SyncMode = 'attached' | 'detached' | 'catching-up' | 'locked-off';

export interface SyncState {
	mode: SyncMode;
	target: number;
	catchFrom: number;
	catchStart: number;
}

export interface SyncOptions {
	resyncOnCenterScroll: boolean;
	resyncMs: number;
	reducedMotion: boolean;
}

export type SyncEvent =
	| { type: 'center-scroll'; source: 'user' | 'plugin'; target: number; sideTop: number }
	| { type: 'side-scroll-user' }
	| { type: 'frame' }
	| { type: 'toggle'; target: number }
	| { type: 'resync'; target: number }
	| { type: 'layout-change'; target: number };

export interface SyncResult {
	state: SyncState;
	write: number | null;
	preserveAnchor: boolean;
}

export function initialSyncState(enabled: boolean): SyncState {
	return { mode: enabled ? 'attached' : 'locked-off', target: 0, catchFrom: 0, catchStart: 0 };
}

export function easeOutCubic(p: number): number {
	return 1 - (1 - p) ** 3;
}

export function reduceSync(state: SyncState, event: SyncEvent, now: number, options: SyncOptions): SyncResult {
	const result: SyncResult = { state: { ...state }, write: null, preserveAnchor: false };
	const next = result.state;
	const attach = (target: number) => {
		next.mode = 'attached';
		next.target = target;
		result.write = target;
	};
	// A non-positive or non-finite duration cannot be interpolated, so treat it as immediate.
	const immediate = options.reducedMotion || !(Number.isFinite(options.resyncMs) && options.resyncMs > 0);

	switch (event.type) {
		case 'toggle':
			if (state.mode === 'locked-off') attach(event.target);
			else next.mode = 'locked-off';
			break;
		case 'resync':
			attach(event.target);
			break;
		case 'center-scroll':
			if (state.mode === 'attached') attach(event.target);
			else if (state.mode === 'catching-up') next.target = event.target;
			else if (state.mode === 'detached' && event.source === 'user' && options.resyncOnCenterScroll) {
				if (immediate) attach(event.target);
				else {
					next.mode = 'catching-up';
					next.target = event.target;
					next.catchFrom = event.sideTop;
					next.catchStart = now;
				}
			}
			break;
		case 'side-scroll-user':
			if (state.mode === 'attached' || state.mode === 'catching-up') next.mode = 'detached';
			break;
		case 'layout-change':
			if (state.mode === 'attached') attach(event.target);
			else if (state.mode === 'catching-up') next.target = event.target;
			else result.preserveAnchor = true;
			break;
		case 'frame':
			if (state.mode === 'catching-up') {
				const elapsed = now - state.catchStart;
				if (immediate || elapsed >= options.resyncMs) attach(state.target);
				else {
					// rAF timestamps can precede the input event time, so a negative elapsed time stays at the start.
					const progress = Math.max(0, elapsed / options.resyncMs);
					result.write = state.catchFrom + (state.target - state.catchFrom) * easeOutCubic(progress);
				}
			}
			break;
	}
	return result;
}

export interface ExpectedWrite {
	value: number;
	at: number;
}

export function clampScrollTarget(target: number, scrollHeight: number, clientHeight: number): number {
	return Math.min(Math.max(0, scrollHeight - clientHeight), Math.max(0, target));
}

export function classifyScroll(input: {
	observed: number;
	expected: ExpectedWrite | null;
	dragging: boolean;
	lastInputAt: number | null;
	now: number;
}): 'user' | 'own' | 'other' {
	const { observed, expected, dragging, lastInputAt, now } = input;
	if (dragging || (lastInputAt !== null && now - lastInputAt <= 300)) return 'user';
	if (expected && Math.abs(observed - expected.value) <= 2 && now - expected.at <= 500) return 'own';
	return 'other';
}
