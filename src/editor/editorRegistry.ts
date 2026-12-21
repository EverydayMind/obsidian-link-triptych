import type { ChangeSet } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** Payload delivered to docChanged subscribers when a registered editor mutates. */
export interface EditorDocChange {
	changes: ChangeSet;
	docLength: number;
	version: number;
}

/** Event callbacks supported by EditorRegistry subscriptions. */
export interface EditorEvents<Owner> {
	docChanged(owner: Owner, update: EditorDocChange): void;
	geometryChanged(owner: Owner): void;
	attached(owner: Owner, view: EditorView): void;
	detached(owner: Owner, view: EditorView): void;
	scrolled?(owner: Owner, view: EditorView): void;
}

interface RegistryEntry {
	view: EditorView;
	version: number;
}

interface BridgeHooks {
	docChanged(owner: unknown, view: EditorView, changes: ChangeSet, docLength: number): void;
	geometryChanged(owner: unknown, view: EditorView): void;
}

const bridgeHooksMap = new WeakMap<object, BridgeHooks>();

/**
 * Tracks live CodeMirror EditorView instances keyed by an abstract owner and
 * dispatches lifecycle, document, and geometry events to subscribers.
 */
export class EditorRegistry<Owner> {
	private readonly entries = new Map<Owner, RegistryEntry>();
	private readonly listeners = new Set<Partial<EditorEvents<Owner>>>();

	constructor() {
		bridgeHooksMap.set(this, {
			docChanged: (owner, view, changes, docLength) => {
				this.handleDocChanged(owner as Owner, view, changes, docLength);
			},
			geometryChanged: (owner, view) => {
				this.handleGeometryChanged(owner as Owner, view);
			},
		});
	}

	/** Registers an editor view for an owner, replacing any previous view. */
	register(owner: Owner, view: EditorView): void {
		const existing = this.entries.get(owner);
		if (existing !== undefined) {
			if (existing.view === view) {
				return;
			}
			this.entries.delete(owner);
			this.notifyListeners((listener) => {
				if (listener.detached !== undefined) {
					listener.detached(owner, existing.view);
				}
			});
		}
		this.entries.set(owner, { view, version: 0 });
		this.notifyListeners((listener) => {
			if (listener.attached !== undefined) {
				listener.attached(owner, view);
			}
		});
	}

	/** Unregisters an editor view only if it is the currently stored view for owner. */
	unregister(owner: Owner, view: EditorView): void {
		const existing = this.entries.get(owner);
		if (existing === undefined || existing.view !== view) {
			return;
		}
		this.entries.delete(owner);
		this.notifyListeners((listener) => {
			if (listener.detached !== undefined) {
				listener.detached(owner, view);
			}
		});
	}

	/** Returns the registered view for owner, or null if missing or disconnected from DOM. */
	get(owner: Owner): EditorView | null {
		const existing = this.entries.get(owner);
		if (existing === undefined) {
			return null;
		}
		if (!existing.view.dom.isConnected) {
			return null;
		}
		return existing.view;
	}

	/** Returns all owners that currently have a connected editor view. */
	owners(): Owner[] {
		const active: Owner[] = [];
		for (const [owner, entry] of this.entries) {
			if (entry.view.dom.isConnected) {
				active.push(owner);
			}
		}
		return active;
	}

	/** Subscribes to registry events and returns an unsubscribe callback. */
	subscribe(listener: Partial<EditorEvents<Owner>>): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** Removes all registered entries without emitting detached events. */
	clear(): void {
		this.entries.clear();
	}

	/** Forwards a scroll from the current editor for an owner. */
	scrolled(owner: Owner, view: EditorView): void {
		if (this.get(owner) === view) this.notifyListeners(listener => listener.scrolled?.(owner, view));
	}

	private handleDocChanged(
		owner: Owner,
		view: EditorView,
		changes: ChangeSet,
		docLength: number,
	): void {
		const existing = this.entries.get(owner);
		if (existing === undefined || existing.view !== view) {
			return;
		}
		existing.version += 1;
		const update: EditorDocChange = {
			changes,
			docLength,
			version: existing.version,
		};
		this.notifyListeners((listener) => {
			if (listener.docChanged !== undefined) {
				listener.docChanged(owner, update);
			}
		});
	}

	private handleGeometryChanged(owner: Owner, view: EditorView): void {
		const existing = this.entries.get(owner);
		if (existing === undefined || existing.view !== view) {
			return;
		}
		if (!existing.view.dom.isConnected) {
			return;
		}
		this.notifyListeners((listener) => {
			if (listener.geometryChanged !== undefined) {
				listener.geometryChanged(owner);
			}
		});
	}

	private notifyListeners(invoke: (listener: Partial<EditorEvents<Owner>>) => void): void {
		const snapshot = Array.from(this.listeners);
		for (const listener of snapshot) {
			if (!this.listeners.has(listener)) {
				continue;
			}
			try {
				invoke(listener);
			} catch (err) {
				console.error(err);
			}
		}
	}
}

/**
 * Internal helper used by editorBridge to report a document change for a registered view.
 */
export function notifyEditorDocChanged<Owner>(
	registry: EditorRegistry<Owner>,
	owner: Owner,
	view: EditorView,
	changes: ChangeSet,
	docLength: number,
): void {
	const hooks = bridgeHooksMap.get(registry);
	if (hooks !== undefined) {
		hooks.docChanged(owner, view, changes, docLength);
	}
}

/**
 * Internal helper used by editorBridge to report a post-measure geometry change.
 */
export function notifyEditorGeometryChanged<Owner>(
	registry: EditorRegistry<Owner>,
	owner: Owner,
	view: EditorView,
): void {
	const hooks = bridgeHooksMap.get(registry);
	if (hooks !== undefined) {
		hooks.geometryChanged(owner, view);
	}
}
