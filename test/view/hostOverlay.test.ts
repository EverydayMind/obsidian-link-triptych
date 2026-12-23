// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { HostOverlay } from '../../src/view/hostOverlay';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));

describe('HostOverlay', () => {
	it('moves the strip above the cards of the preferred open pane and detects when it will move focus', () => {
		const containerEl = document.body.createDiv();
		const contentEl = containerEl.createDiv();
		const overlay = new HostOverlay({ containerEl, contentEl }, { left: '', right: '' }, { left: '', right: '' });
		const { left, right } = overlay.mount();
		const open = { mode: 'open', width: 300 } as const;
		const both = { kind: 'full', left: open, right: open } as const;
		const leftOnly = { kind: 'full', left: open, right: { mode: 'hidden' } } as const;
		const leftRail = { kind: 'single', left: { mode: 'rail' }, right: open } as const;
		const rightOnly = { kind: 'full', left: { mode: 'hidden' }, right: open } as const;
		const strip = contentEl.createDiv('lt-similar');
		const toggle = strip.createEl('button');
		overlay.setFit(both);
		overlay.setStrip(strip);
		expect(right.scroller.previousElementSibling).toBe(strip);
		toggle.focus();
		expect(overlay.focusWillBeHidden(rightOnly)).toBe(false);
		overlay.setFit(rightOnly);
		expect(document.activeElement).toBe(toggle);
		expect(overlay.focusWillBeHidden(leftOnly)).toBe(true);
		overlay.setFit(leftOnly);
		expect(left.scroller.previousElementSibling).toBe(strip);
		toggle.focus();
		expect(overlay.focusWillBeHidden(leftRail)).toBe(true);
		overlay.setFit(leftRail);
		expect(right.scroller.previousElementSibling).toBe(strip);
		overlay.unmount();
		expect(contentEl.querySelector('.lt-similar')).toBeNull();
		containerEl.remove();
	});
	it('mounts once, preserves native children, and restores the exact style and classes', () => {
		const containerEl = document.createElement('div');
		const contentEl = containerEl.createDiv('view-content sample');
		containerEl.className = 'workspace-leaf-content sample';
		const style = 'padding-left:11px; padding-right: 6px ;color: teal';
		contentEl.setAttribute('style', style);
		const first = contentEl.createDiv('test-editor');
		const second = contentEl.createDiv('test-backlinks');
		const overlay = new HostOverlay({ containerEl, contentEl }, { left: 'Backlinks', right: 'Outlinks' },
			{ left: 'Show backlinks', right: 'Show outlinks' });
		const elements = overlay.mount();
		expect(overlay.mount()).toBe(elements);
		expect(contentEl.style.getPropertyValue('--lt-left-w')).toBe('');
		expect(overlay.originalPadding).toBe(17);
		overlay.setFit({ kind: 'full', left: { mode: 'open', width: 300 }, right: { mode: 'open', width: 305 } });
		expect([...contentEl.children]).toEqual([first, second, elements.root]);
		expect(contentEl.querySelectorAll('.lt-root')).toHaveLength(1);
		expect(containerEl.className).toBe('workspace-leaf-content sample lt-host');
		expect(contentEl.className).toBe('view-content sample lt-host-content');
		expect([...elements.root.children]).toEqual([elements.left.pane, elements.right.pane, elements.edges, elements.veil, elements.ghosts]);
		expect(elements.root.querySelector('.lt-pane-left .lt-pane-scroller .lt-track')).toBe(elements.left.track);
		expect(elements.root.querySelector('.lt-pane-right .lt-pane-header .lt-pane-title')?.textContent).toBe('Outlinks');
		expect(elements.root.querySelector('.lt-pane-right .lt-pane-header .lt-pane-count')).toBe(elements.right.count);
		expect(elements.edges.namespaceURI).toBe('http://www.w3.org/2000/svg');
		expect(elements.ghosts.getAttribute('aria-hidden')).toBe('true');
		expect(contentEl.style.getPropertyValue('--lt-orig-pl')).toBe('11px');
		expect(contentEl.style.getPropertyValue('--lt-orig-pr')).toBe('6px');
		expect(contentEl.style.getPropertyValue('--lt-left-w')).toBe('300px');
		expect(contentEl.style.getPropertyValue('--lt-right-w')).toBe('305px');
		overlay.setFit({ kind: 'shrunk', left: { mode: 'open', width: 250 }, right: { mode: 'open', width: 290 } });
		expect(contentEl.style.getPropertyValue('--lt-left-w')).toBe('250px');
		expect(contentEl.style.getPropertyValue('--lt-right-w')).toBe('290px');
		overlay.unmount();
		overlay.unmount();
		expect(containerEl.className).toBe('workspace-leaf-content sample');
		expect(contentEl.className).toBe('view-content sample');
		expect(contentEl.getAttribute('style')).toBe(style);
		expect(overlay.elements).toBeNull();
		expect(containerEl.querySelectorAll('[class*="lt-"]')).toHaveLength(0);
		expect([...contentEl.children]).toEqual([first, second]);
	});

	it('leaves no style attribute if the host had none', () => {
		const containerEl = document.createElement('div');
		const contentEl = containerEl.createDiv();
		const overlay = new HostOverlay({ containerEl, contentEl }, { left: '', right: '' }, { left: '', right: '' });
		overlay.mount();
		overlay.setFit({ kind: 'full', left: { mode: 'open', width: 200 }, right: { mode: 'open', width: 200 } });
		overlay.unmount();
		expect(contentEl.hasAttribute('style')).toBe(false);
	});

	it('switches between rail, hidden and open and detects focus on a rail it will hide', () => {
		const containerEl = document.body.createDiv();
		const contentEl = containerEl.createDiv();
		const overlay = new HostOverlay({ containerEl, contentEl }, { left: '', right: '' }, { left: '', right: '' });
		const { right } = overlay.mount();
		const left = { mode: 'open', width: 300 } as const;
		const rail = { kind: 'single', left, right: { mode: 'rail' } } as const;
		const hidden = { kind: 'full', left, right: { mode: 'hidden' } } as const;
		overlay.setFit(rail);
		right.rail.focus();
		expect(document.activeElement).toBe(right.rail);
		expect(overlay.focusWillBeHidden(rail)).toBe(false);
		expect(overlay.focusWillBeHidden(hidden)).toBe(true);
		overlay.setFit(hidden);
		expect(right.pane.matches('.is-hidden')).toBe(true);
		expect(right.pane.matches('.is-rail')).toBe(false);
		expect(contentEl.style.getPropertyValue('--lt-right-w')).toBe('0px');
		overlay.setFit({ kind: 'full', left, right: left });
		expect(right.pane.matches('.is-hidden, .is-rail')).toBe(false);
		overlay.unmount();
		containerEl.remove();
	});

	it('remeasures padding with the overlay class removed and retains foreign changes', () => {
		const sheet = document.head.createEl('style', {
			text: '.fixture-padding { padding-left: 13px; } .fixture-padding.lt-host-content { padding-left: 320px; }',
		});
		const containerEl = document.body.createDiv();
		const contentEl = containerEl.createDiv();
		const overlay = new HostOverlay({ containerEl, contentEl }, { left: '', right: '' }, { left: '', right: '' });
		overlay.mount();
		overlay.setFit({ kind: 'full', left: { mode: 'open', width: 300 }, right: { mode: 'open', width: 300 } });
		contentEl.addClass('fixture-padding');
		contentEl.style.setProperty('color', 'blue');
		overlay.remeasureOriginalPadding();
		expect(contentEl.style.getPropertyValue('--lt-orig-pl')).toBe('13px');
		overlay.unmount();
		expect(contentEl.style.getPropertyValue('color')).toBe('blue');
		expect(contentEl.className).toBe('fixture-padding');
		containerEl.remove();
		sheet.remove();
	});
});
