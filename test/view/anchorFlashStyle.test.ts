import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('gives the destination flash the same color fallbacks as anchor hover', () => {
	const css = readFileSync('styles.css', 'utf8');
	const background = (selector: string) => css.match(new RegExp(`^\\.${selector} \\{[^}]*background-color: ([^;]+);`, 'm'))?.[1];
	expect(background('lt-anchor-flash')).toBe(background('lt-anchor-hl'));
	expect(background('lt-anchor-flash')).toBe('var(--text-highlight-bg, var(--highlight-background, hsla(var(--interactive-accent-hsl), 0.25)))');
});
