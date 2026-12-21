// @vitest-environment jsdom

import { beforeAll, expect, it, vi } from 'vitest';
import { EdgeLayer, type EdgeSpec } from '../../src/view/edgeLayer';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));

it('reuses paths, writes only changed attributes, and removes retired edges', () => {
	const svg = document.createElement('div').createSvg('svg');
	const layer = new EdgeLayer(svg);
	const a: EdgeSpec = { key: 'a', d: 'M 0 0 C 1 0 2 0 3 0', cls: 'clipped-center', hue: 27, hover: false };
	layer.update([a, { ...a, key: 'b', cls: 'full' }]);
	const first = svg.querySelector('path')!;
	const retired = svg.querySelectorAll('path')[1]!;
	expect(first.classList.contains('lt-edge')).toBe(true);
	expect(first.classList.contains('lt-edge-clipped')).toBe(true);
	expect(first.style.getPropertyValue('--lt-hue')).toBe('27');
	const attr = vi.spyOn(first, 'setAttribute');
	layer.update([{ ...a, cls: 'approx', hue: 60, hover: true }]);
	expect(svg.firstElementChild).toBe(first);
	expect(svg.contains(retired)).toBe(false);
	expect(attr).not.toHaveBeenCalled();
	expect(first.getAttribute('d')).toBe(a.d);
	expect(first.classList.contains('lt-edge-clipped')).toBe(false);
	expect(first.classList.contains('lt-edge-approx')).toBe(true);
	expect(first.classList.contains('is-hover')).toBe(true);
	expect(first.style.getPropertyValue('--lt-hue')).toBe('60');
	layer.update([{ ...a, d: 'M 3 4', cls: 'clipped-side' }]);
	expect(attr).toHaveBeenCalledExactlyOnceWith('d', 'M 3 4');
	expect(first.classList.contains('lt-edge-clipped')).toBe(true);
	expect(layer.count()).toBe(1);
	layer.clear();
	expect(svg.childElementCount).toBe(0);
	expect(layer.count()).toBe(0);
});
