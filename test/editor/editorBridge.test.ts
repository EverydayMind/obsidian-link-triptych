// @vitest-environment jsdom

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorState, MapMode } from '@codemirror/state';
import type { ChangeSet } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorBridge } from '../../src/editor/editorBridge';
import { EditorRegistry } from '../../src/editor/editorRegistry';

interface OwnerToken {
	id: string;
}

let origGetClientRects: PropertyDescriptor | undefined;
let origGetBoundingClientRect: PropertyDescriptor | undefined;

const mountedViews: Array<{ view: EditorView; host: HTMLElement }> = [];

function createBridgedView(
	doc: string,
	registry: EditorRegistry<OwnerToken>,
	ownerOf: (view: EditorView) => OwnerToken | null,
): { view: EditorView; host: HTMLElement } {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const view = new EditorView({
		state: EditorState.create({
			doc,
			extensions: [editorBridge({ registry, ownerOf })],
		}),
		parent: host,
	});
	const entry = { view, host };
	mountedViews.push(entry);
	return entry;
}

function waitForAnimationFrame(view: EditorView): Promise<void> {
	return new Promise((resolve) => {
		const win = view.dom.ownerDocument.defaultView;
		if (win === null) {
			resolve();
			return;
		}
		win.requestAnimationFrame(() => {
			resolve();
		});
	});
}

beforeAll(() => {
	origGetClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
	origGetBoundingClientRect = Object.getOwnPropertyDescriptor(
		Range.prototype,
		'getBoundingClientRect',
	);
	const emptyRect = (): DOMRect => {
		const rect = {
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 0,
			bottom: 0,
			width: 0,
			height: 0,
			toJSON() {
				return this;
			},
		};
		return rect as DOMRect;
	};
	const emptyRectList = (): DOMRectList => {
		const list = {
			length: 0,
			item(): DOMRect | null {
				return null;
			},
			[Symbol.iterator]: function* () {
				// Empty iterator.
			},
		};
		return list as unknown as DOMRectList;
	};
	Range.prototype.getClientRects = emptyRectList;
	Range.prototype.getBoundingClientRect = emptyRect;
});

afterAll(() => {
	if (origGetClientRects !== undefined) {
		Object.defineProperty(Range.prototype, 'getClientRects', origGetClientRects);
	} else {
		Reflect.deleteProperty(Range.prototype, 'getClientRects');
	}
	if (origGetBoundingClientRect !== undefined) {
		Object.defineProperty(
			Range.prototype,
			'getBoundingClientRect',
			origGetBoundingClientRect,
		);
	} else {
		Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
	}
});

afterEach(() => {
	while (mountedViews.length > 0) {
		const item = mountedViews.pop();
		if (item !== undefined) {
			item.view.destroy();
			item.host.remove();
		}
	}
});

describe('editorBridge', () => {
	it('forwards only the live owned editor scroll once and stops after detach', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner = { id: 'scrolling' };
		const scrolled = vi.fn();
		registry.subscribe({ scrolled });
		const { view, host } = createBridgedView('Owned note', registry, () => owner);
		const { view: unowned } = createBridgedView('Unowned note', registry, () => null);
		host.dispatchEvent(new Event('scroll'));
		unowned.scrollDOM.dispatchEvent(new Event('scroll'));
		view.scrollDOM.dispatchEvent(new Event('scroll'));
		expect(scrolled).toHaveBeenCalledExactlyOnceWith(owner, view);
		view.destroy();
		view.scrollDOM.dispatchEvent(new Event('scroll'));
		expect(scrolled).toHaveBeenCalledTimes(1);
	});

	it('ignores editors when ownerOf returns null', async () => {
		const registry = new EditorRegistry<OwnerToken>();
		let ownerChecks = 0;
		const events: string[] = [];

		registry.subscribe({
			attached() {
				events.push('attached');
			},
			detached() {
				events.push('detached');
			},
			docChanged() {
				events.push('docChanged');
			},
			geometryChanged() {
				events.push('geometryChanged');
			},
		});

		const { view } = createBridgedView('hello', registry, () => {
			ownerChecks += 1;
			return null;
		});

		expect(registry.owners()).toEqual([]);
		expect(ownerChecks).toBe(1);

		view.dispatch({ changes: { from: 5, insert: ' world' } });
		await waitForAnimationFrame(view);
		await waitForAnimationFrame(view);

		// One retry on the first update, then never again.
		expect(ownerChecks).toBe(2);

		view.dispatch({ changes: { from: 0, insert: '>' } });
		await waitForAnimationFrame(view);

		expect(ownerChecks).toBe(2);
		expect(events).toEqual([]);
	});

	it('registers on the first update when the owner becomes known after construction', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'late' };
		let ready = false;
		const events: string[] = [];
		registry.subscribe({
			attached(attachedOwner) {
				events.push('attached:' + attachedOwner.id);
			},
			docChanged(changedOwner, update) {
				events.push('docChanged:' + changedOwner.id + ':' + String(update.version));
			},
		});

		const { view } = createBridgedView('abc', registry, () => (ready ? owner : null));
		expect(registry.get(owner)).toBeNull();

		ready = true;
		view.dispatch({ changes: { from: 3, insert: 'd' } });

		expect(registry.get(owner)).toBe(view);
		expect(events).toEqual(['attached:late', 'docChanged:late:1']);
	});

	it('emits docChanged with mappable ChangeSet and version on edit', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'note' };
		const changesList: Array<{ changes: ChangeSet; docLength: number; version: number }> = [];

		registry.subscribe({
			docChanged(changedOwner, update) {
				if (changedOwner === owner) {
					changesList.push(update);
				}
			},
		});

		const { view } = createBridgedView('prefix [[Target]] suffix', registry, () => owner);
		expect(registry.get(owner)).toBe(view);

		view.dispatch({ changes: { from: 0, insert: '1234' } });

		expect(changesList).toHaveLength(1);
		const first = changesList[0];
		expect(first).toBeDefined();
		if (first !== undefined) {
			expect(first.version).toBe(1);
			expect(first.docLength).toBe('1234prefix [[Target]] suffix'.length);
			expect(first.changes.mapPos(7, 1, MapMode.TrackDel)).toBe(11);
			expect(first.changes.mapPos(17, -1, MapMode.TrackDel)).toBe(21);
		}

		view.dispatch({ changes: { from: 11, to: 21, insert: '' } });

		expect(changesList).toHaveLength(2);
		const second = changesList[1];
		expect(second).toBeDefined();
		if (second !== undefined) {
			expect(second.version).toBe(2);
			expect(second.changes.mapPos(15, 1, MapMode.TrackDel)).toBeNull();
			expect(second.changes.touchesRange(11, 21)).toBe(true);
		}
	});

	it('coalesces multiple same-tick edits into a single post-measure geometryChanged', async () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'coalesce' };
		let geometryCount = 0;
		let docCount = 0;

		registry.subscribe({
			docChanged() {
				docCount += 1;
			},
			geometryChanged(changedOwner) {
				if (changedOwner === owner) {
					geometryCount += 1;
				}
			},
		});

		const { view } = createBridgedView('line 1', registry, () => owner);

		view.dispatch({ changes: { from: 6, insert: '\nline 2' } });
		view.dispatch({ changes: { from: 13, insert: '\nline 3' } });
		view.dispatch({ changes: { from: 20, insert: '\nline 4' } });

		expect(docCount).toBe(3);
		expect(geometryCount).toBe(0);

		await waitForAnimationFrame(view);
		await waitForAnimationFrame(view);

		expect(geometryCount).toBe(1);
	});

	it('emits detached and clears registry entry on destroy', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'destroy' };
		const detachedViews: EditorView[] = [];

		registry.subscribe({
			detached(_owner, view) {
				detachedViews.push(view);
			},
		});

		const { view } = createBridgedView('closing', registry, () => owner);
		expect(registry.get(owner)).toBe(view);

		view.destroy();

		expect(registry.get(owner)).toBeNull();
		expect(detachedViews).toEqual([view]);
	});

	it('preserves a newer view when an older view of the same owner is destroyed later', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'race' };
		const events: Array<{ type: string; view: EditorView }> = [];

		registry.subscribe({
			attached(_owner, view) {
				events.push({ type: 'attached', view });
			},
			detached(_owner, view) {
				events.push({ type: 'detached', view });
			},
		});

		const { view: oldView } = createBridgedView('old', registry, () => owner);
		const { view: newView } = createBridgedView('new', registry, () => owner);

		expect(registry.get(owner)).toBe(newView);

		oldView.destroy();

		expect(registry.get(owner)).toBe(newView);
		expect(events).toEqual([
			{ type: 'attached', view: oldView },
			{ type: 'detached', view: oldView },
			{ type: 'attached', view: newView },
		]);
	});

	it('does not emit geometryChanged after destroy when a measure was pending', async () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'pending-destroy' };
		const events: string[] = [];

		registry.subscribe({
			geometryChanged() {
				events.push('geometryChanged');
			},
			detached() {
				events.push('detached');
			},
		});

		const { view } = createBridgedView('hello', registry, () => owner);
		view.dispatch({ changes: { from: 5, insert: '!' } });
		view.destroy();

		await waitForAnimationFrame(view);
		await waitForAnimationFrame(view);

		expect(events).toEqual(['detached']);
	});

	it('ignores the editor when ownerOf throws', async () => {
		const registry = new EditorRegistry<OwnerToken>();
		const events: string[] = [];

		registry.subscribe({
			attached() {
				events.push('attached');
			},
			docChanged() {
				events.push('docChanged');
			},
			geometryChanged() {
				events.push('geometryChanged');
			},
			detached() {
				events.push('detached');
			},
		});

		const { view } = createBridgedView('boom', registry, () => {
			throw new Error('owner lookup failed');
		});

		expect(registry.owners()).toEqual([]);

		view.dispatch({ changes: { from: 4, insert: '!' } });
		await waitForAnimationFrame(view);
		view.destroy();

		expect(events).toEqual([]);
	});
});
