import { describe, expect, it, vi } from 'vitest';
import { FrameScheduler, type FrameClient } from '../../src/view/frameScheduler';

function fakeWindow() {
	let id = 0;
	const work = new Map<number, FrameRequestCallback>();
	const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
		work.set(++id, callback);
		return id;
	});
	const cancelAnimationFrame = vi.fn((id: number) => work.delete(id));
	return {
		win: { requestAnimationFrame, cancelAnimationFrame } as unknown as Window,
		requestAnimationFrame,
		cancelAnimationFrame,
		step() {
			const batch = [...work.values()];
			work.clear();
			for (const fn of batch) fn(0);
		},
	};
}

function client(win: Window, name: string, calls: string[]) {
	return {
		win,
		read: vi.fn<FrameClient['read']>(() => { calls.push(`read ${name}`); }),
		compute: vi.fn(() => { calls.push(`compute ${name}`); }),
		write: vi.fn(() => { calls.push(`write ${name}`); }),
	};
}

describe('FrameScheduler', () => {
	it('shares a frame and batches flags and phases across clients', () => {
		let clock = 0;
		const scheduler = new FrameScheduler(() => clock++);
		const win = fakeWindow();
		const calls: string[] = [];
		const a = client(win.win, 'a', calls);
		const b = client(win.win, 'b', calls);
		scheduler.add(a);
		scheduler.add(b);
		scheduler.invalidate(a, 'geometry');
		scheduler.invalidate(a, 'model');
		scheduler.invalidate(b, 'scroll');
		expect(win.requestAnimationFrame).toHaveBeenCalledTimes(1);
		win.step();
		expect(calls).toEqual(['read a', 'read b', 'compute a', 'compute b', 'write a', 'write b']);
		expect(a.read).toHaveBeenCalledWith(new Set(['geometry', 'model']));
		expect(b.read).toHaveBeenCalledWith(new Set(['scroll']));
		expect(scheduler.stats()).toEqual({ frames: 1, last: { readMs: 1, computeMs: 1, writeMs: 1 } });
	});

	it('defers invalidation during write to a new frame', () => {
		const scheduler = new FrameScheduler();
		const win = fakeWindow();
		const a = client(win.win, 'a', []);
		scheduler.add(a);
		a.write.mockImplementationOnce(() => scheduler.invalidate(a, 'layout'));
		scheduler.invalidate(a, 'model');
		win.step();
		expect(a.read).toHaveBeenCalledTimes(1);
		expect(win.requestAnimationFrame).toHaveBeenCalledTimes(2);
		win.step();
		expect(a.read).toHaveBeenLastCalledWith(new Set(['layout']));
	});

	it.each(['read', 'compute', 'write'] as const)('isolates a client throwing in %s', method => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const scheduler = new FrameScheduler();
			const win = fakeWindow();
			const a = client(win.win, 'a', []);
			const b = client(win.win, 'b', []);
			a[method].mockImplementation(() => { throw new Error('synthetic'); });
			scheduler.add(a);
			scheduler.add(b);
			scheduler.invalidate(a, 'layout');
			scheduler.invalidate(b, 'layout');
			win.step();
			expect(b.write).toHaveBeenCalledTimes(1);
			if (method === 'read') expect(a.compute).not.toHaveBeenCalled();
			if (method !== 'write') expect(a.write).not.toHaveBeenCalled();
			expect(error).toHaveBeenCalledTimes(1);
		} finally {
			error.mockRestore();
		}
	});

	it('cancels pending work on remove and dispose, independently by window', () => {
		const scheduler = new FrameScheduler();
		const main = fakeWindow();
		const floating = fakeWindow();
		const a = client(main.win, 'a', []);
		const b = client(floating.win, 'b', []);
		scheduler.add(a);
		scheduler.add(b);
		scheduler.invalidate(a, 'layout');
		scheduler.invalidate(b, 'layout');
		expect(main.requestAnimationFrame).toHaveBeenCalledTimes(1);
		expect(floating.requestAnimationFrame).toHaveBeenCalledTimes(1);
		scheduler.remove(a);
		main.step();
		floating.step();
		expect(a.read).not.toHaveBeenCalled();
		expect(b.write).toHaveBeenCalledTimes(1);
		scheduler.invalidate(b, 'layout');
		scheduler.dispose();
		floating.step();
		expect(b.write).toHaveBeenCalledTimes(1);
		expect(floating.cancelAnimationFrame).toHaveBeenCalledTimes(1);
	});

	it('migrates pending flags and cancels the old window on the next invalidate', () => {
		const scheduler = new FrameScheduler();
		const main = fakeWindow();
		const floating = fakeWindow();
		const a = client(main.win, 'a', []);
		scheduler.add(a);
		scheduler.invalidate(a, 'model');
		a.win = floating.win;
		scheduler.invalidate(a, 'geometry');
		main.step();
		expect(a.read).not.toHaveBeenCalled();
		expect(main.cancelAnimationFrame).toHaveBeenCalledTimes(1);
		floating.step();
		expect(a.read).toHaveBeenCalledWith(new Set(['model', 'geometry']));
	});
});
