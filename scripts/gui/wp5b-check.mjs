// WP5b GUI gate: one tab stop per pane, the pane focus commands from the editor (hotkey path), from
// the command palette and on a rail, arrow, Home and End movement between cards, Escape back to the
// center, and the empty-pane message with the command falling back to the pane scroller. Opens its
// own tab and a temporary note without links (only what it created is deleted at the end), resizes the
// isolated window through @electron/remote (test code only), and at the end restores the window size,
// the sidebars, the active tab and the triptych state of the tabs it found, removes its page listeners,
// and fails the run when any of that fails. Saves
// artifacts/gui/runs/wp5b-check-*.json.
// Usage: node scripts/gui/wp5b-check.mjs
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect } from './cdp.mjs';
import { CDP_PORT, PLUGIN_ID, RUNS_DIR, STATE_FILE, VAULT_DIR, assertIsolated, isSamePath } from './paths.mjs';

async function resolvePort() {
	try {
		await access(STATE_FILE);
	} catch {
		throw new Error('Isolated Obsidian is not running (missing state.json): run launch.mjs first');
	}
	const state = JSON.parse(await readFile(STATE_FILE, 'utf8'));
	return Number.isInteger(state?.port) ? state.port : CDP_PORT;
}

const client = await connect({ port: await resolvePort() });
const checks = [];
const record = (name, pass, detail) => {
	checks.push({ name, pass: Boolean(pass), detail });
	console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
};
// Everything after connecting is inside this try: the connection closes and the run file is written on every path.
try {
const base = await client.evaluate('app.vault.adapter.basePath');
if (!isSamePath(base, VAULT_DIR)) throw new Error('not the isolated vault: ' + base);
await client.focusEmulation();
const visibility = await client.evaluate('document.visibilityState');
if (visibility !== 'visible') throw new Error('isolated window is ' + visibility + ': requestAnimationFrame does not run');

const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate5b; ${body} })()`, { callTimeoutMs: 90000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const EMPTY_NOTE = '__wp5b/Empty Probe.md';
// Window width for settings 300/300: below 820 px of content one pane folds to a rail.
const SINGLE_WIDTH = 800;

let start = null;
try {
await client.evaluate(String.raw`(() => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const remote = require('@electron/remote');
	const g = {
		frames, wait,
		async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
		plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
		win() { return remote.getCurrentWindow(); },
		async setWidth(width, ms = 700) {
			const [, height] = g.win().getSize();
			g.win().setSize(width, height);
			await g.settle(ms);
		},
		async open(filePath) {
			await g.leaf.setViewState({ type: 'markdown', state: { file: filePath, mode: 'source' }, active: true });
			app.workspace.setActiveLeaf(g.leaf, { focus: true });
			await g.settle(700);
		},
		view() { return g.leaf.view; },
		content() { return g.view().contentEl; },
		root() { return g.content().querySelector(':scope > .lt-root'); },
		pane(side) { return g.content().querySelector('.lt-pane-' + side); },
		scroller(side) { return g.content().querySelector('.lt-pane-' + side + ' .lt-pane-scroller'); },
		track(side) { return g.content().querySelector('.lt-pane-' + side + ' .lt-track'); },
		async toggle() { app.commands.executeCommandById('${PLUGIN_ID}:toggle'); await g.settle(900); },
		items(side) { return [...(g.track(side)?.children ?? [])].filter((el) => el.matches('.lt-card, button.lt-more')); },
		// Where the focus is: a row of a pane (side and index), the editor, the scroller of a pane, or elsewhere.
		focus() {
			const active = document.activeElement;
			for (const side of ['left', 'right']) {
				if (active === g.scroller(side)) return { side, scroller: true };
				const row = active?.closest?.('.lt-card, button.lt-more');
				const index = row ? g.items(side).indexOf(row) : -1;
				if (index >= 0) {
					const view = g.scroller(side).getBoundingClientRect();
					const head = (row.querySelector('.lt-card-head') ?? row).getBoundingClientRect();
					return { side, index, count: g.items(side).length, headVisible: head.top >= view.top && head.top < view.bottom };
				}
			}
			const content = g.view().contentEl;
			if (content.querySelector('.cm-content')?.contains(active)) return { editor: true, inRoot: Boolean(g.root()?.contains(active)) };
			return { other: active ? active.tagName + '.' + [...active.classList].join('.') : null };
		},
		tabStops(side) {
			const track = g.track(side);
			const stops = [...track.querySelectorAll('[tabindex="0"]')];
			const rows = stops.filter((el) => !el.matches('.lt-chip'));
			const chips = stops.filter((el) => el.matches('.lt-chip'));
			return {
				rows: rows.length, items: g.items(side).length,
				chipsOnRow: chips.every((chip) => chip.closest('.lt-card') === rows[0]),
				scroller: g.scroller(side).getAttribute('tabindex'),
			};
		},
	};
	// A run before this one that did not get to its cleanup leaves its listeners: remove them first.
	const previous = window.__ltGate5b;
	if (previous) {
		window.removeEventListener('error', previous.onError);
		window.removeEventListener('unhandledrejection', previous.onRejection);
	}
	window.__ltGate5b = g;
	window.__ltErrors5b = [];
	g.onError = (e) => window.__ltErrors5b.push(String(e.message));
	g.onRejection = (e) => window.__ltErrors5b.push(String(e.reason));
	window.addEventListener('error', g.onError);
	window.addEventListener('unhandledrejection', g.onRejection);
	g.created = { folder: null, note: null };
})()`);

start = await run(String.raw`
	const leaves = [];
	app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
	g.startLeaves = leaves;
	g.startEnabled = leaves.filter((leaf) => g.plugin().manager?.isEnabled?.(leaf));
	g.startActive = app.workspace.getMostRecentLeaf();
	g.startSize = g.win().getSize();
	g.startSidebars = { left: app.workspace.leftSplit.collapsed, right: app.workspace.rightSplit.collapsed };
	return { size: g.startSize, leaves: leaves.length, sidebars: g.startSidebars };`);

	await run(String.raw`
		if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
		if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse();
		g.leaf = app.workspace.getLeaf('tab');
		await g.open('notes/Long Note.md');
		if (!g.root()) await g.toggle();
		return true;`);

	// 1. One tab stop per pane; chips only on the current card; the scrollers leave the tab order.
	const stops = await run(`return { left: g.tabStops('left'), right: g.tabStops('right') };`);
	record('single-tab-stop', ['left', 'right'].every((side) => stops[side].items > 0 && stops[side].rows === 1
		&& stops[side].chipsOnRow && stops[side].scroller === '-1'), stops);

	// 2. The command from the editor (the hotkey path) focuses a visible card head in the pane.
	const fromEditor = await run(String.raw`
		g.view().editor.focus();
		await g.frames(2);
		const before = g.focus();
		app.commands.executeCommandById('${PLUGIN_ID}:focus-outlinks');
		await g.settle(300);
		return { before, after: g.focus() };`);
	record('command-from-editor', fromEditor.before.editor && fromEditor.after.side === 'right'
		&& fromEditor.after.index >= 0 && fromEditor.after.headVisible, fromEditor);

	// 3. Arrows, End and Home move between the rows of the pane.
	// The focused row stays in view after the rows it scrolled past load and grow (the reflow keeps it).
	const moves = [];
	for (const key of ['ArrowDown', 'ArrowUp', 'End', 'Home']) {
		await client.key(key);
		await sleep(250);
		moves.push({ key, ...(await run(`await g.settle(300); return g.focus();`)) });
	}
	const first = fromEditor.after.index;
	const count = fromEditor.after.count;
	record('arrow-home-end', moves[0].index === Math.min(first + 1, count - 1) && moves[1].index === first
		&& moves[2].index === count - 1 && moves[3].index === 0 && count > 2
		&& moves.every((move) => move.side === 'right' && move.headVisible), moves);

	// 4. Escape gives the focus back to the center editor.
	await client.key('Escape');
	await sleep(250);
	const escaped = await run(`await g.frames(2); return { focus: g.focus(), active: app.workspace.getMostRecentLeaf() === g.leaf };`);
	record('escape-to-center', escaped.focus.editor && !escaped.focus.inRoot && escaped.active, escaped);

	// 5. The command from the command palette (the palette closes and restores focus around the command).
	const name = await run(String.raw`
		app.commands.executeCommandById('command-palette:open');
		await g.wait(400);
		return app.commands.commands['${PLUGIN_ID}:focus-backlinks']?.name ?? null;`);
	await client.send('Input.insertText', { text: name ?? 'Focus backlinks pane' });
	await sleep(400);
	const selected = await run(`return document.querySelector('.prompt .suggestion-item.is-selected')?.textContent ?? null;`);
	await client.key('Enter');
	await sleep(300);
	const fromPalette = await run(`await g.settle(300); return g.focus();`);
	record('command-from-palette', selected !== null && fromPalette.side === 'left' && fromPalette.index >= 0
		&& fromPalette.headVisible, { name, selected, focus: fromPalette });

	// 6. On a rail, the command opens the pane and focuses a visible card in it.
	const railed = await run(String.raw`
		g.view().editor.focus();
		await g.setWidth(${SINGLE_WIDTH});
		const rail = ['left', 'right'].find((side) => g.pane(side)?.classList.contains('is-rail')) ?? null;
		if (!rail) return { rail };
		app.commands.executeCommandById('${PLUGIN_ID}:' + (rail === 'left' ? 'focus-backlinks' : 'focus-outlinks'));
		await g.settle(500);
		return { rail, open: !g.pane(rail).classList.contains('is-rail'), focus: g.focus() };`);
	record('command-opens-rail', railed.rail && railed.open && railed.focus.side === railed.rail && railed.focus.index >= 0
		&& railed.focus.headVisible, railed);
	await run(`await g.setWidth(${start.size[0]}); return true;`);

	// 7. A note without links: both panes show their message; the command focuses the pane scroller.
	const empty = await run(String.raw`
		if (!app.vault.getAbstractFileByPath('__wp5b')) g.created.folder = await app.vault.createFolder('__wp5b');
		if (!app.vault.getAbstractFileByPath('${EMPTY_NOTE}')) g.created.note = await app.vault.create('${EMPTY_NOTE}', 'Plain text without links.\n');
		await g.wait(300);
		await g.open('${EMPTY_NOTE}');
		const state = (side) => {
			const el = g.pane(side).querySelector('.lt-pane-empty');
			return { empty: g.pane(side).classList.contains('is-empty'), loading: g.pane(side).classList.contains('is-loading'),
				text: el?.textContent ?? null, shown: Boolean(el && el.offsetHeight > 0) };
		};
		const panes = { left: state('left'), right: state('right') };
		g.view().editor.focus();
		await g.frames(2);
		app.commands.executeCommandById('${PLUGIN_ID}:focus-backlinks');
		await g.settle(300);
		return { panes, focus: g.focus() };`);
	record('empty-pane-message', ['left', 'right'].every((side) => empty.panes[side].empty && !empty.panes[side].loading
		&& empty.panes[side].shown && empty.panes[side].text), empty.panes);
	record('command-empty-scroller', empty.focus.side === 'left' && empty.focus.scroller === true, empty.focus);

	const errors = await client.evaluate('window.__ltErrors5b ?? []').catch(() => ['unreadable']);
	record('no-page-errors', errors.length === 0, errors.slice(0, 5));
} finally {
	const restore = await run(String.raw`
		const failed = [];
		window.removeEventListener('error', g.onError);
		window.removeEventListener('unhandledrejection', g.onRejection);
		if (!g.startSize || !g.startLeaves || !g.startSidebars) {
			delete window.__ltGate5b;
			return ['the start state was not collected: nothing to restore against'];
		}
		const step = async (name, fn) => { try { await fn(); } catch (error) { failed.push(name + ': ' + String(error)); } };
		await step('window size', async () => {
			const [width, height] = g.win().getSize();
			if (width !== g.startSize[0] || height !== g.startSize[1]) { g.win().setSize(g.startSize[0], g.startSize[1]); await g.settle(700); }
		});
		await step('close tab', async () => {
			if (g.leaf && !g.startLeaves.includes(g.leaf)) {
				// By the leaf, not the command: another tab may be active after a failed step.
				if (g.plugin().manager?.isEnabled?.(g.leaf)) g.plugin().manager.toggle(g.leaf);
				g.leaf.detach();
				await g.settle(300);
			}
		});
		// Only the objects this run created, wherever they are now; a folder only while nothing else is in it.
		const exists = (item) => item !== null && app.vault.getAbstractFileByPath(item.path) === item;
		await step('delete note', async () => {
			if (exists(g.created.note)) await app.vault.delete(g.created.note);
			if (exists(g.created.folder) && g.created.folder.children.length === 0) await app.vault.delete(g.created.folder, true);
		});
		await step('sidebars', async () => {
			for (const [split, collapsed] of [[app.workspace.leftSplit, g.startSidebars.left], [app.workspace.rightSplit, g.startSidebars.right]]) {
				if (split.collapsed !== collapsed) collapsed ? split.collapse() : split.expand();
			}
			await g.settle(300);
		});
		await step('active tab', async () => {
			if (g.startActive && g.startLeaves.includes(g.startActive)) app.workspace.setActiveLeaf(g.startActive, { focus: true });
			await g.settle(300);
		});
		await step('verify', async () => {
			const leaves = [];
			app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
			const diffs = [];
			if (leaves.length !== g.startLeaves.length || leaves.some((leaf) => !g.startLeaves.includes(leaf))) diffs.push('tabs');
			if (g.startLeaves.some((leaf) => g.plugin().manager.isEnabled(leaf) !== g.startEnabled.includes(leaf))) diffs.push('triptych');
			const [width, height] = g.win().getSize();
			if (Math.abs(width - g.startSize[0]) > 2 || Math.abs(height - g.startSize[1]) > 2) diffs.push('window size');
			if (exists(g.created.note)) diffs.push('probe note');
			if (exists(g.created.folder) && g.created.folder.children.length === 0) diffs.push('probe folder');
			if (g.startActive && g.startLeaves.includes(g.startActive) && app.workspace.getMostRecentLeaf() !== g.startActive) diffs.push('active tab');
			if (app.workspace.leftSplit.collapsed !== g.startSidebars.left || app.workspace.rightSplit.collapsed !== g.startSidebars.right) diffs.push('sidebars');
			if (diffs.length > 0) throw new Error('differs from the start: ' + diffs.join(', '));
		});
		delete window.__ltGate5b;
		return failed;`).catch((error) => [String(error)]);
	record('restore', restore.length === 0, restore);
}
} catch (error) {
	record('run', false, String(error?.stack ?? error));
} finally {
	const failed = checks.filter((c) => c.pass === false);
	console.log(`\n${checks.filter((c) => c.pass).length}/${checks.length} passed`);
	let written = false;
	try {
		await mkdir(RUNS_DIR, { recursive: true });
		const out = path.join(RUNS_DIR, `wp5b-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
		assertIsolated(out);
		await writeFile(out, JSON.stringify({ checks }, null, 2));
		written = true;
	} catch (error) {
		console.error('The run record was not written: ' + String(error?.stack ?? error));
	} finally {
		await client.close().catch(() => {});
	}
	process.exitCode = failed.length || !written ? 1 : 0;
}
