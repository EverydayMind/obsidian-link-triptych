interface Placement {
	path: string;
	gen: number;
}

interface FramePosition {
	V: number;
	pending: boolean;
}

interface Waits {
	placement?: Placement & { resolve: (value: boolean) => void };
	settling?: {
		resolve: () => void;
		frames: number;
		previousV: number | undefined;
		win: Window;
		timer: number;
	};
	draw?: { resolve: (value: boolean) => void; afterWrite: number; frames: number };
}

/** Tracks placement, settling and geometry committed by the tab's frames. */
export class TransitionReadiness {
	private loaded: Placement | null = null;
	private placed: Placement | null = null;
	private failedGen: number | null = null;
	private latestGen = -1;
	private editorFrames = 0;
	private writeCount = 0;
	private readonly waits = new Map<object, Waits>();

	constructor(private readonly requestFrame: () => void) {}

	modelLoaded(path: string, gen: number): void {
		this.advance(gen);
		if (gen < this.latestGen || this.loaded?.gen === gen) return;
		this.loaded = { path, gen };
		this.editorFrames = 0;
	}

	modelFailed(gen: number): void {
		if (gen < this.latestGen) return;
		this.advance(gen);
		this.failedGen = gen;
		for (const [owner, waits] of this.waits) {
			if (waits.placement?.gen === gen) this.finishPlacement(owner, waits, false);
		}
	}

	whenPlaced(path: string, gen: number, owner: object = this): Promise<boolean> {
		if (gen < this.latestGen || this.failedGen === gen) return Promise.resolve(false);
		if (this.placed?.path === path && this.placed.gen === gen) return Promise.resolve(true);
		return new Promise(resolve => {
			const waits = this.forOwner(owner);
			waits.placement?.resolve(false);
			waits.placement = { path, gen, resolve };
			if (this.loaded?.path === path && this.loaded.gen === gen) this.requestFrame();
		});
	}

	whenSettled(win: Window, owner: object = this): Promise<void> {
		return new Promise(resolve => {
			this.finishSettling(owner);
			this.forOwner(owner).settling = {
				resolve, frames: 0, previousV: undefined, win,
				timer: win.setTimeout(() => this.finishSettling(owner), 250),
			};
			this.requestFrame();
		});
	}

	whenDrawn(owner: object): Promise<boolean> {
		return new Promise(resolve => {
			const waits = this.forOwner(owner);
			waits.draw?.resolve(false);
			waits.draw = { resolve, afterWrite: this.writeCount, frames: 0 };
			this.requestFrame();
		});
	}

	/** Marks the start of a write so requests made during it wait for a later write. */
	startWrite(): number {
		return ++this.writeCount;
	}

	written(path: string | null, gen: number, awaitingEditor: boolean, position: FramePosition, write = this.startWrite()): void {
		this.advance(gen);
		if (gen < this.latestGen) return;
		const loaded = this.loaded?.gen === gen && this.loaded.path === path ? this.loaded : null;
		if (loaded && this.placed?.gen !== gen && (!awaitingEditor || ++this.editorFrames >= 2)) {
			this.placed = loaded;
		}
		let needsFrame = !!loaded && this.placed?.gen !== gen && this.editorFrames === 1;
		for (const [owner, waits] of this.waits) {
			const { placement, settling, draw } = waits;
			if (loaded && placement?.gen === gen && placement.path === path) {
				if (this.placed === loaded) this.finishPlacement(owner, waits, true);
				else needsFrame = true;
			}
			if (settling) {
				if (++settling.frames >= 5 || (position.V === settling.previousV && !position.pending)) {
					this.finishSettling(owner);
				} else {
					settling.previousV = position.V;
					needsFrame = true;
				}
			}
			if (draw) {
				if (write > draw.afterWrite && (++draw.frames >= 5 || !position.pending)) {
					delete waits.draw;
					draw.resolve(true);
					this.prune(owner, waits);
				} else needsFrame = true;
			}
		}
		if (needsFrame) this.requestFrame();
	}

	cancelWaits(owner?: object): void {
		for (const [key, waits] of this.waits) {
			if (owner !== undefined && key !== owner) continue;
			waits.placement?.resolve(false);
			waits.draw?.resolve(false);
			this.finishSettling(key);
			this.waits.delete(key);
		}
	}

	private advance(gen: number): void {
		if (gen <= this.latestGen) return;
		this.latestGen = gen;
		for (const [owner, waits] of this.waits) {
			if (waits.placement && waits.placement.gen < gen) this.finishPlacement(owner, waits, false);
		}
	}

	private forOwner(owner: object): Waits {
		const existing = this.waits.get(owner);
		if (existing) return existing;
		const waits: Waits = {};
		this.waits.set(owner, waits);
		return waits;
	}

	private finishPlacement(owner: object, waits: Waits, value: boolean): void {
		waits.placement?.resolve(value);
		delete waits.placement;
		this.prune(owner, waits);
	}

	private finishSettling(owner: object): void {
		const waits = this.waits.get(owner);
		const settling = waits?.settling;
		if (!waits || !settling) return;
		delete waits.settling;
		settling.win.clearTimeout(settling.timer);
		settling.resolve();
		this.prune(owner, waits);
	}

	private prune(owner: object, waits: Waits): void {
		if (!waits.placement && !waits.settling && !waits.draw) this.waits.delete(owner);
	}
}
