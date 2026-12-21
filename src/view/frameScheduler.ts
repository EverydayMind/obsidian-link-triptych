/** Reasons a client needs a new frame. */
export type DirtyFlag = 'model' | 'layout' | 'geometry' | 'scroll';

/** A participant in the window's shared read, compute and write phases. */
export interface FrameClient {
	readonly win: Window;
	read(dirty: ReadonlySet<DirtyFlag>): void;
	compute(): void;
	write(): void;
}

interface WindowFrame {
	id: number;
	dirty: Map<FrameClient, Set<DirtyFlag>>;
}

/** Batches invalidated clients by window and isolates failed clients. */
export class FrameScheduler {
	private readonly clients = new Map<FrameClient, { win: Window }>();
	private readonly pending = new Map<Window, WindowFrame>();
	private frames = 0;
	private last = { readMs: 0, computeMs: 0, writeMs: 0 };
	private disposed = false;

	constructor(private readonly now: () => number = () => performance.now()) {}

	/** Registers a client without scheduling work. */
	add(client: FrameClient): void {
		if (!this.disposed && !this.clients.has(client)) this.clients.set(client, { win: client.win });
	}

	/** Unregisters a client and drops its pending work. */
	remove(client: FrameClient): void {
		const registration = this.clients.get(client);
		if (!registration) return;
		this.clients.delete(client);
		this.takePending(registration.win, client);
	}

	/** Queues a flag, moving any pending work to the current window. */
	invalidate(client: FrameClient, flag: DirtyFlag): void {
		const registration = this.clients.get(client);
		if (!registration) return;
		const win = client.win;
		const moved = registration.win === win ? undefined : this.takePending(registration.win, client);
		registration.win = win;
		let frame = this.pending.get(win);
		if (!frame) {
			const dirty = new Map<FrameClient, Set<DirtyFlag>>();
			const id = win.requestAnimationFrame(() => this.run(win, dirty));
			frame = { id, dirty };
			this.pending.set(win, frame);
		}
		const flags = frame.dirty.get(client) ?? moved ?? new Set<DirtyFlag>();
		flags.add(flag);
		frame.dirty.set(client, flags);
	}

	/** Reports completed frames and the last phase timings. */
	stats(): { frames: number; last: { readMs: number; computeMs: number; writeMs: number } } {
		return { frames: this.frames, last: { ...this.last } };
	}

	/** Cancels outstanding frames and releases all clients. */
	dispose(): void {
		this.disposed = true;
		for (const [win, frame] of this.pending) win.cancelAnimationFrame(frame.id);
		this.pending.clear();
		this.clients.clear();
	}

	private takePending(win: Window, client: FrameClient): Set<DirtyFlag> | undefined {
		const frame = this.pending.get(win);
		if (!frame) return;
		const flags = frame.dirty.get(client);
		frame.dirty.delete(client);
		if (frame.dirty.size === 0) {
			win.cancelAnimationFrame(frame.id);
			this.pending.delete(win);
		}
		return flags;
	}

	private run(win: Window, dirty: WindowFrame['dirty']): void {
		if (this.pending.get(win)?.dirty !== dirty) return;
		this.pending.delete(win);
		const registrations = new Map([...dirty.keys()].map(client => [client, this.clients.get(client)]));
		const phase = (invoke: (client: FrameClient, flags: ReadonlySet<DirtyFlag>) => void) => {
			const start = this.now();
			for (const [client, flags] of dirty) {
				const registration = this.clients.get(client);
				if (registration?.win !== win || registration !== registrations.get(client)) continue;
				try {
					invoke(client, flags);
				} catch (error) {
					dirty.delete(client);
					console.error(error);
				}
			}
			return this.now() - start;
		};
		const readMs = phase((client, flags) => client.read(flags));
		const computeMs = phase(client => client.compute());
		const writeMs = phase(client => client.write());
		this.last = { readMs, computeMs, writeMs };
		this.frames++;
	}
}
