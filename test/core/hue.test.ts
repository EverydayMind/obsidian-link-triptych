import { expect, it } from 'vitest';
import { hueFor } from '../../src/core/hue';

it('maps FNV-1a vectors and a Korean UTF-8 key to stable hues', () => {
	expect(hueFor('')).toBe(61);
	expect(hueFor('a')).toBe(340);
	expect(hueFor('foobar')).toBe(160);
	const koreanHue = hueFor('한글');
	expect(koreanHue).toBe(193);
	expect(hueFor('한글')).toBe(koreanHue);
});

it('returns at least 30 distinct in-range integer hues for 50 distinct keys', () => {
	const hues = Array.from({ length: 50 }, (_, index) => hueFor('Folder/Note ' + index + '.md'));
	for (const hue of hues) {
		expect(Number.isInteger(hue)).toBe(true);
		expect(hue).toBeGreaterThanOrEqual(0);
		expect(hue).toBeLessThan(360);
	}
	expect(new Set(hues).size).toBeGreaterThanOrEqual(30);
});
