import { Menu } from 'obsidian';
import type { Panes } from '../core/types';
import type { Translator } from './cardList';

export type MenuPlacement = 'below' | 'beside';

/** The views in menu order; no panes means the triptych is off. */
const choices = [
	[null, 'viewNote', 'file-text'],
	['left', 'viewBacklinks', 'panel-left'],
	['right', 'viewOutlinks', 'panel-right'],
	['both', 'viewBoth', 'columns-3'],
] as const;

/** Shows the views as a menu attached to a button, with the current one checked. */
export function showViewMenu(anchor: HTMLElement, placement: MenuPlacement, current: Panes | null,
	t: Translator, show: (panes: Panes | null) => void): Menu {
	const menu = new Menu();
	for (const [panes, label, icon] of choices) {
		menu.addItem(item => {
			item.setTitle(t(label)).setIcon(icon).onClick(() => show(panes));
			if (panes === current) item.setChecked(true);
		});
	}
	const { left, right, top, bottom } = anchor.getBoundingClientRect();
	const position = placement === 'below' ? { x: left, y: bottom } : { x: right, y: top };
	return menu.showAtPosition(position, anchor.doc);
}
