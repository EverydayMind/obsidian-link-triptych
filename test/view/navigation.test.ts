import { describe, expect, it } from 'vitest';
import { decideOpen } from '../../src/view/navigation';

const base = {
	resolved: true,
	path: 'Target.md',
	extension: 'md',
	subpath: '#Section',
	mod: false,
	leafPinned: false,
};

describe('decideOpen', () => {
	it('opens unpinned Markdown in the same leaf with its subpath', () => {
		expect(decideOpen(base)).toEqual({ kind: 'same-leaf', path: 'Target.md', subpath: '#Section' });
		expect(decideOpen({ ...base, extension: 'MD', path: 'Upper.MD' })).toEqual({ kind: 'same-leaf', path: 'Upper.MD', subpath: '#Section' });
		expect(decideOpen({ ...base, subpath: null })).toEqual({ kind: 'same-leaf', path: 'Target.md', subpath: null });
	});

	it('rejects unresolved targets and missing paths before considering modifiers', () => {
		expect(decideOpen({ ...base, resolved: false, mod: 'tab' })).toEqual({ kind: 'none' });
		expect(decideOpen({ ...base, path: null, mod: true })).toEqual({ kind: 'none' });
	});

	it.each(['tab', 'split', 'window', true] as const)('uses the modifier destination %s as given', mod => {
		expect(decideOpen({ ...base, mod, extension: 'pdf', leafPinned: true }))
			.toEqual({ kind: 'mod', path: 'Target.md', paneType: mod });
	});

	it('opens non-Markdown files and targets from pinned leaves in a new tab', () => {
		expect(decideOpen({ ...base, extension: 'png', path: 'Figure.png' })).toEqual({ kind: 'new-tab', path: 'Figure.png' });
		expect(decideOpen({ ...base, leafPinned: true })).toEqual({ kind: 'new-tab', path: 'Target.md' });
	});
});
