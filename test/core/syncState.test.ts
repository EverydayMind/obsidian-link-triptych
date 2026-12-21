import { describe, expect, it } from 'vitest';
import {
	clampScrollTarget, classifyScroll, easeOutCubic, initialSyncState, reduceSync,
	type SyncEvent, type SyncMode, type SyncOptions, type SyncState,
} from '../../src/core/syncState';

const options: SyncOptions = { resyncOnCenterScroll: true, resyncMs: 250, reducedMotion: false };
const events: SyncEvent[] = [
	{ type: 'center-scroll', source: 'user', target: 80, sideTop: 12 },
	{ type: 'center-scroll', source: 'plugin', target: 80, sideTop: 12 },
	{ type: 'side-scroll-user' },
	{ type: 'frame' },
	{ type: 'toggle', target: 80 },
	{ type: 'resync', target: 80 },
	{ type: 'layout-change', target: 80 },
];

type Cell = [mode: SyncMode, write: number | null, preserveAnchor?: boolean, update?: Partial<SyncState>];

const table: Record<SyncMode, Cell[]> = {
	attached: [
		['attached', 80, false, { target: 80 }],
		['attached', 80, false, { target: 80 }],
		['detached', null],
		['attached', null],
		['locked-off', null],
		['attached', 80, false, { target: 80 }],
		['attached', 80, false, { target: 80 }],
	],
	detached: [
		['catching-up', null, false, { target: 80, catchFrom: 12, catchStart: 225 }],
		['detached', null],
		['detached', null],
		['detached', null],
		['locked-off', null],
		['attached', 80, false, { target: 80 }],
		['detached', null, true],
	],
	'catching-up': [
		['catching-up', null, false, { target: 80 }],
		['catching-up', null, false, { target: 80 }],
		['detached', null],
		['catching-up', 55],
		['locked-off', null],
		['attached', 80, false, { target: 80 }],
		['catching-up', null, false, { target: 80 }],
	],
	'locked-off': [
		['locked-off', null],
		['locked-off', null],
		['locked-off', null],
		['locked-off', null],
		['attached', 80, false, { target: 80 }],
		['attached', 80, false, { target: 80 }],
		['locked-off', null, true],
	],
};

describe('sync reducer state table', () => {
	for (const mode of ['attached', 'detached', 'catching-up', 'locked-off'] as const) {
		for (const [index, event] of events.entries()) {
			const name = event.type === 'center-scroll' ? event.type + ' ' + event.source : event.type;
			it(mode + ' handles ' + name, () => {
				const initial = { mode, target: 60, catchFrom: 20, catchStart: 100 };
				const input = Object.freeze({ ...initial });
				const [nextMode, write, preserveAnchor = false, update] = table[mode][index]!;
				const actual = reduceSync(input, event, 225, options);
				expect(actual).toEqual({ state: { ...initial, ...update, mode: nextMode }, write, preserveAnchor });
				expect(actual.state).not.toBe(input);
				expect(input).toEqual(initial);
			});
		}
	}
});

it('initializes attached when enabled and locked off when disabled', () => {
	expect(initialSyncState(true)).toEqual({ mode: 'attached', target: 0, catchFrom: 0, catchStart: 0 });
	expect(initialSyncState(false)).toEqual({ mode: 'locked-off', target: 0, catchFrom: 0, catchStart: 0 });
});

it('eases from the starting position to the latest target and attaches at completion', () => {
	const detached = { ...initialSyncState(true), mode: 'detached' } as const;
	const started = reduceSync(detached, { type: 'center-scroll', source: 'user', target: 60, sideTop: 20 }, 100, options);
	const frame = { type: 'frame' } as const;
	expect(reduceSync(started.state, frame, 100, options).write).toBe(20);
	const retargeted = reduceSync(started.state, { type: 'layout-change', target: 100 }, 150, options);
	expect(reduceSync(retargeted.state, frame, 225, options).write).toBe(90);
	for (const now of [350, 500]) {
		expect(reduceSync(retargeted.state, frame, now, options)).toEqual({
			state: { mode: 'attached', target: 100, catchFrom: 20, catchStart: 100 },
			write: 100, preserveAnchor: false,
		});
	}
	expect(easeOutCubic(0)).toBe(0);
	expect(easeOutCubic(0.5)).toBe(0.875);
	expect(easeOutCubic(1)).toBe(1);
});

it('does not re-sync on user center scroll when that option is disabled', () => {
	const state: SyncState = { ...initialSyncState(true), mode: 'detached' };
	expect(reduceSync(state, events[0]!, 225, { ...options, resyncOnCenterScroll: false })).toEqual({
		state, write: null, preserveAnchor: false,
	});
});

it.each([{ resyncMs: 0 }, { reducedMotion: true }])('attaches immediately with %j', (override) => {
	const state: SyncState = { ...initialSyncState(true), mode: 'detached' };
	expect(reduceSync(state, events[0]!, 225, { ...options, ...override })).toEqual({
		state: { ...state, mode: 'attached', target: 80 }, write: 80, preserveAnchor: false,
	});
});

it.each([-50, Number.NaN, Number.POSITIVE_INFINITY])('treats a resync duration of %s as immediate', (resyncMs) => {
	const detached: SyncState = { ...initialSyncState(true), mode: 'detached' };
	expect(reduceSync(detached, events[0]!, 225, { ...options, resyncMs })).toEqual({
		state: { ...detached, mode: 'attached', target: 80 }, write: 80, preserveAnchor: false,
	});
	const catching: SyncState = { mode: 'catching-up', target: 80, catchFrom: 10, catchStart: 100 };
	expect(reduceSync(catching, { type: 'frame' }, 25, { ...options, resyncMs })).toEqual({
		state: { ...catching, mode: 'attached' }, write: 80, preserveAnchor: false,
	});
});

it.each([{ resyncMs: 0 }, { reducedMotion: true }])('finishes an ongoing catch-up on the next frame with %j', (override) => {
	const catching: SyncState = { mode: 'catching-up', target: 80, catchFrom: 10, catchStart: 100 };
	expect(reduceSync(catching, { type: 'frame' }, 110, { ...options, ...override })).toEqual({
		state: { ...catching, mode: 'attached' }, write: 80, preserveAnchor: false,
	});
});

it.each([50, 95, 100])('holds the starting position when the frame time %s precedes the catch-up start', (now) => {
	const catching: SyncState = { mode: 'catching-up', target: 100, catchFrom: 20, catchStart: 100 };
	expect(reduceSync(catching, { type: 'frame' }, now, options)).toEqual({
		state: catching, write: 20, preserveAnchor: false,
	});
});

it('clamps fractional scroll values without rounding', () => {
	expect(clampScrollTarget(-1, 130.5, 100)).toBe(0);
	expect(clampScrollTarget(12.25, 130.5, 100)).toBe(12.25);
	expect(clampScrollTarget(500, 130.5, 100)).toBe(30.5);
	expect(clampScrollTarget(20, 99, 100)).toBe(0);
});

describe('scroll source boundaries', () => {
	const base = { observed: 12, expected: { value: 10, at: 500 }, dragging: false, lastInputAt: null, now: 1000 };

	it.each([
		['dragging takes priority', { dragging: true }, 'user'],
		['exactly 300 ms since input', { lastInputAt: 700 }, 'user'],
		['older input permits an own write', { lastInputAt: 699.99 }, 'own'],
		['exactly +2 px and 500 ms', {}, 'own'],
		['exactly -2 px', { observed: 8 }, 'own'],
		['over 2 px', { observed: 12.01 }, 'other'],
		['over 500 ms', { now: 1000.01 }, 'other'],
		['no expected write', { expected: null }, 'other'],
	])('%s', (_name, changes, expected) => {
		expect(classifyScroll({ ...base, ...changes })).toBe(expected);
	});
});
