// @vitest-environment jsdom

import type { EditorView } from '@codemirror/view';
import { expect, it, vi } from 'vitest';
import type { CenterAnchor } from '../../src/model/types';
import { AnchorProbe, readAnchorRects } from '../../src/view/anchorProbe';

const range: CenterAnchor = { id: 'example', kind: 'outgoing', from: 10, to: 16, hidden: false, line: 0 };

function setup() {
	const content = document.createElement('div');
	const title = content.appendChild(document.createElement('div'));
	title.className = 'inline-title';
	vi.spyOn(title, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 10, 200, 40));
	vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 0, 400, 600));
	const coordsAtPos = vi.fn<(pos: number, side: number) => DOMRect | null>(() => null);
	const lineBlockAt = vi.fn(() => ({ top: 5, bottom: 100 }));
	const view = {
		contentDOM: content, documentTop: 10, state: { doc: { length: 300 } },
		defaultLineHeight: 20, viewport: { from: 10, to: 100 }, coordsAtPos, lineBlockAt,
	} as unknown as EditorView;
	const probe = new AnchorProbe(view, readAnchorRects(content), { top: 0, bottom: 200 });
	return { probe, coordsAtPos, lineBlockAt };
}

it('uses actual wrapped-line coordinates and keeps a left range endpoint exact', () => {
	const { probe, coordsAtPos, lineBlockAt } = setup();
	coordsAtPos.mockImplementation((pos) => new DOMRect(60 + pos, pos === 16 ? 150 : 110, 1, 20));
	expect(probe.read(range, 'right')).toEqual({ x: 77, y: 160, approx: false });
	expect(coordsAtPos.mock.calls).toEqual([[16, -1], [10, 1]]);
	expect(probe.read({ ...range, kind: 'heading' }, 'left')).toEqual({ x: 70, y: 120, approx: false });
	expect(lineBlockAt).not.toHaveBeenCalled();
});

it('uses a block fallback for a rendered widget and avoids probing out-of-viewport text', () => {
	const { probe, coordsAtPos, lineBlockAt } = setup();
	expect(probe.read(range, 'right')).toEqual({ x: 440, y: 25, approx: true });
	expect(lineBlockAt).toHaveBeenLastCalledWith(16);
	coordsAtPos.mockClear();
	expect(probe.read({ ...range, from: 110, to: 130 }, 'right')).toEqual({ x: 440, y: 201, approx: false });
	expect(coordsAtPos).not.toHaveBeenCalled();
});

it('uses the title rectangle and omits hidden or missing special anchors', () => {
	const { probe, coordsAtPos } = setup();
	expect(probe.read({ ...range, kind: 'title' }, 'left')).toEqual({ x: 40, y: 30, approx: false });
	expect(probe.read({ ...range, kind: 'frontmatter' }, 'right')).toBeNull();
	expect(probe.read({ ...range, hidden: true }, 'right')).toBeNull();
	expect(coordsAtPos).not.toHaveBeenCalled();
});

it('requests a block estimate for zero-height coordinates returned by the editor', () => {
	const { probe, coordsAtPos, lineBlockAt } = setup();
	coordsAtPos.mockReturnValue(new DOMRect(100, 0, 1, 0));
	expect(probe.read(range, 'right')).toEqual({ x: 440, y: 25, approx: true });
	expect(lineBlockAt).toHaveBeenCalledWith(16);
});

it.each([['left', -30, 40], ['right', 210, 440]] as const)(
	'keeps the %s clipped endpoint at the content edge when rendered at y=%s', (side, top, x) => {
		const { probe, coordsAtPos } = setup();
		coordsAtPos.mockImplementation(pos => new DOMRect(100 + pos, top, 1, 20));
		expect(probe.read(range, side)).toEqual({ x, y: top + 10, approx: false });
		expect(coordsAtPos).toHaveBeenCalled();
	},
);
