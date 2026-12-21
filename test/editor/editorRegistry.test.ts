// @vitest-environment jsdom

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChangeSet, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
	EditorRegistry,
	notifyEditorDocChanged,
	notifyEditorGeometryChanged,
} from '../../src/editor/editorRegistry';

interface OwnerToken {
	id: string;
}

let origGetClientRects: PropertyDescriptor | undefined;
let origGetBoundingClientRect: PropertyDescriptor | undefined;

const mountedViews: Array<{ view: EditorView; host: HTMLElement }> = [];

function createMountedView(doc = 'hello world'): { view: EditorView; host: HTMLElement } {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const view = new EditorView({
		state: EditorState.create({ doc }),
		parent: host,
	});
	const entry = { view, host };
	mountedViews.push(entry);
	return entry;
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
	vi.restoreAllMocks();
});

describe('EditorRegistry', () => {
	it('registers, retrieves, and lists connected owners', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const ownerA: OwnerToken = { id: 'a' };
		const ownerB: OwnerToken = { id: 'b' };
		const { view: viewA } = createMountedView('alpha');
		const { view: viewB } = createMountedView('beta');

		expect(registry.get(ownerA)).toBeNull();
		expect(registry.owners()).toEqual([]);

		registry.register(ownerA, viewA);
		registry.register(ownerB, viewB);

		expect(registry.get(ownerA)).toBe(viewA);
		expect(registry.get(ownerB)).toBe(viewB);
		expect(registry.owners()).toEqual([ownerA, ownerB]);
	});

	it('emits detached then attached when re-registering the same owner with a new view', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view: view1 } = createMountedView('first');
		const { view: view2 } = createMountedView('second');
		const events: Array<{ type: string; view: EditorView }> = [];

		registry.subscribe({
			attached(_owner, view) {
				events.push({ type: 'attached', view });
			},
			detached(_owner, view) {
				events.push({ type: 'detached', view });
			},
		});

		registry.register(owner, view1);
		registry.register(owner, view2);

		expect(registry.get(owner)).toBe(view2);
		expect(events).toEqual([
			{ type: 'attached', view: view1 },
			{ type: 'detached', view: view1 },
			{ type: 'attached', view: view2 },
		]);
	});

	it('treats re-registering the exact same view as a no-op', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view } = createMountedView('same');
		const events: string[] = [];

		registry.subscribe({
			attached() {
				events.push('attached');
			},
			detached() {
				events.push('detached');
			},
		});

		registry.register(owner, view);
		registry.register(owner, view);

		expect(events).toEqual(['attached']);
	});

	it('ignores unregister when the stored view does not match', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view: view1 } = createMountedView('one');
		const { view: view2 } = createMountedView('two');
		const detached: EditorView[] = [];

		registry.subscribe({
			detached(_owner, view) {
				detached.push(view);
			},
		});

		registry.register(owner, view1);
		registry.unregister(owner, view2);

		expect(registry.get(owner)).toBe(view1);
		expect(detached).toEqual([]);

		registry.unregister(owner, view1);

		expect(registry.get(owner)).toBeNull();
		expect(detached).toEqual([view1]);
	});

	it('returns null from get and omits owner when the stored view dom is disconnected', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view, host } = createMountedView('disconnect');

		registry.register(owner, view);
		expect(registry.get(owner)).toBe(view);

		host.remove();
		expect(view.dom.isConnected).toBe(false);
		expect(registry.get(owner)).toBeNull();
		expect(registry.owners()).toEqual([]);
	});

	it('stops notifying after unsubscribe', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view } = createMountedView('sub');
		const events: string[] = [];

		const unsubscribe = registry.subscribe({
			attached() {
				events.push('attached');
			},
			detached() {
				events.push('detached');
			},
		});

		registry.register(owner, view);
		unsubscribe();
		registry.unregister(owner, view);

		expect(events).toEqual(['attached']);
	});

	it('continues notifying remaining listeners when one throws', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view } = createMountedView('throw');
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {
			// Suppress expected error output during test.
		});
		const calls: string[] = [];

		registry.subscribe({
			attached() {
				calls.push('first');
				throw new Error('listener boom');
			},
		});
		registry.subscribe({
			attached() {
				calls.push('second');
			},
		});

		registry.register(owner, view);

		expect(calls).toEqual(['first', 'second']);
		expect(errorSpy).toHaveBeenCalledTimes(1);
	});

	it('increments version on each docChanged and resets to 0 on view replacement', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view: view1 } = createMountedView('abc');
		const { view: view2 } = createMountedView('xyz');
		const versions: number[] = [];

		registry.subscribe({
			docChanged(_owner, update) {
				versions.push(update.version);
			},
		});

		registry.register(owner, view1);
		const change1 = ChangeSet.of({ from: 3, insert: '!' }, 3);
		notifyEditorDocChanged(registry, owner, view1, change1, 4);
		const change2 = ChangeSet.of({ from: 4, insert: '?' }, 4);
		notifyEditorDocChanged(registry, owner, view1, change2, 5);

		registry.register(owner, view2);
		const change3 = ChangeSet.of({ from: 3, insert: '.' }, 3);
		notifyEditorDocChanged(registry, owner, view2, change3, 4);

		expect(versions).toEqual([1, 2, 1]);
	});

	it('ignores docChanged and geometryChanged from non-current views and clears without emitting', () => {
		const registry = new EditorRegistry<OwnerToken>();
		const owner: OwnerToken = { id: 'a' };
		const { view: view1 } = createMountedView('one');
		const { view: view2 } = createMountedView('two');
		const events: string[] = [];

		registry.subscribe({
			docChanged() {
				events.push('doc');
			},
			geometryChanged() {
				events.push('geom');
			},
			detached() {
				events.push('detached');
			},
		});

		registry.register(owner, view1);
		registry.register(owner, view2);
		events.length = 0;

		const staleChange = ChangeSet.of({ from: 0, insert: 'x' }, 3);
		notifyEditorDocChanged(registry, owner, view1, staleChange, 4);
		notifyEditorGeometryChanged(registry, owner, view1);
		expect(events).toEqual([]);

		notifyEditorGeometryChanged(registry, owner, view2);
		expect(events).toEqual(['geom']);

		registry.clear();
		expect(registry.get(owner)).toBeNull();
		expect(registry.owners()).toEqual([]);
		expect(events).toEqual(['geom']);
	});
});
