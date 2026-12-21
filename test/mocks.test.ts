import { describe, expect, it, vi } from 'vitest';
import { Component, parseLinktext } from './mocks/obsidian';

describe('Obsidian mock', () => {
	it('cleans up registrations and children on unload', () => {
		const parent = new Component();
		const child = new Component();
		const cleanup = vi.fn();
		const unload = vi.spyOn(child, 'unload');
		parent.load();
		parent.addChild(child);
		parent.register(cleanup);
		parent.unload();
		expect(cleanup).toHaveBeenCalledOnce();
		expect(unload).toHaveBeenCalledOnce();
	});
	it('splits a link at its first hash', () => {
		expect(parseLinktext('Note#Heading')).toEqual({ path: 'Note', subpath: '#Heading' });
	});
});
