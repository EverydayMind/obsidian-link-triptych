// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { CenterInput } from '../../src/view/centerInput';

afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

function fixture() {
	const scrollDOM = document.body.appendChild(document.createElement('div'));
	const content = scrollDOM.appendChild(document.createElement('div'));
	const current = { scrollDOM };
	const input = new CenterInput(() => current);
	const add = vi.spyOn(window, 'addEventListener');
	const now = vi.spyOn(window.performance, 'now').mockReturnValue(100);
	input.bind(window);
	return { input, scrollDOM, content, current, add, now };
}

it('attributes only current editor input for 300 ms using passive capture listeners', () => {
	const { input, content, current, add, now } = fixture();
	try {
		for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
			expect(add).toHaveBeenCalledWith(type, expect.any(Function), { capture: true, passive: true });
		}
		expect(input.isUser(100)).toBe(false);
		const side = document.body.appendChild(document.createElement('div'));
		side.dispatchEvent(new Event('wheel', { bubbles: true }));
		expect(input.isUser(100)).toBe(false);
		content.dispatchEvent(new Event('wheel', { bubbles: true }));
		expect(input.isUser(400)).toBe(true);
		expect(input.isUser(401)).toBe(false);

		now.mockReturnValue(500);
		current.scrollDOM = document.body.appendChild(document.createElement('div'));
		content.dispatchEvent(new Event('wheel', { bubbles: true }));
		expect(input.isUser(500)).toBe(false);
		const nextContent = current.scrollDOM.appendChild(document.createElement('div'));
		nextContent.tabIndex = 0;
		nextContent.focus();
		nextContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
		expect(input.isUser(500)).toBe(true);
		now.mockReturnValue(900);
		nextContent.dispatchEvent(new Event('touchmove', { bubbles: true }));
		expect(input.isUser(900)).toBe(true);
	} finally {
		input.unbind();
	}
});

it.each(['pointerup', 'pointercancel', 'blur'])('tracks middle-button drag until %s in the same window', end => {
	const { input, content, now } = fixture();
	const pointer = (type: string, pointerId: number) =>
		Object.assign(new MouseEvent(type, { bubbles: true, button: 1 }), { pointerId });
	try {
		content.dispatchEvent(pointer('pointerdown', 1));
		expect(input.isUser(1000)).toBe(true);
		now.mockReturnValue(1000);
		window.dispatchEvent(pointer('pointerup', 2));
		expect(input.isUser(1301)).toBe(true);
		window.dispatchEvent(end === 'blur' ? new Event(end) : pointer(end, 1));
		expect(input.isUser(1301)).toBe(false);
	} finally {
		input.unbind();
	}
});

it('removes old window listeners and resets input on migration and unbind', () => {
	const { input, content, scrollDOM, add } = fixture();
	const remove = vi.spyOn(window, 'removeEventListener');
	const newDoc = document.body.appendChild(document.createElement('iframe')).contentDocument!;
	const newWin = newDoc.defaultView!;
	const removeNew = vi.spyOn(newWin, 'removeEventListener');
	vi.spyOn(newWin.performance, 'now').mockReturnValue(10);
	content.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 1 }));
	expect(input.isUser(1000)).toBe(true);
	// Keep the previous editor in place until the registry receives the replacement.
	input.bind(newWin);
	expect(input.isUser(10)).toBe(false);
	for (const [type, listener] of add.mock.calls) {
		if (type === 'blur') expect(remove).toHaveBeenCalledWith(type, listener);
		else expect(remove).toHaveBeenCalledWith(type, listener, true);
	}
	content.dispatchEvent(new Event('wheel', { bubbles: true }));
	expect(input.isUser(10)).toBe(false);
	newDoc.body.appendChild(newDoc.adoptNode(scrollDOM));
	content.dispatchEvent(new Event('wheel', { bubbles: true }));
	expect(input.isUser(10)).toBe(true);
	input.unbind();
	expect(removeNew.mock.calls.map(([type]) => type)).toEqual(['wheel', 'touchmove', 'keydown', 'pointerdown']);
	content.dispatchEvent(new Event('wheel', { bubbles: true }));
	expect(input.isUser(10)).toBe(false);
});
