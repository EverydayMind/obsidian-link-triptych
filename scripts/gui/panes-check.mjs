// Pane choice GUI gate: the header button and ribbon menus with their four views (note only, note with
// either pane, both panes), chosen by real clicks. For every view: which panes are shown, the center
// taking the width of a hidden pane, curves only to shown panes, the first visible center line kept, and
// the same overlay across switches. Also: a hidden pane never flashes while the panes enter, the toggle
// command brings back the view of the tab, the commands, card transitions with one pane, a width that
// fits one pane but not two, reading mode, the default setting, and no leftovers when turned off.
// Opens its own tabs, resizes the isolated window through @electron/remote (test code only), and
// restores the window, sidebars, setting and tabs it found. Saves artifacts/gui/runs/panes-check-*.json
// and artifacts/gui/shots/panes-*.png.
// Usage: node scripts/gui/panes-check.mjs
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect } from './cdp.mjs';
import { CDP_PORT, PLUGIN_ID, RUNS_DIR, SHOTS_DIR, STATE_FILE, VAULT_DIR, assertIsolated, isSamePath } from './paths.mjs';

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
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGatePanes; ${body} })()`, { callTimeoutMs: 90000 });
const shot = (name) => client.screenshot(path.join(SHOTS_DIR, `panes-${name}.png`));
// Menu order, and the panes each view shows.
const VIEWS = { note: 0, left: 1, right: 2, both: 3 };
const shownIn = (view) => ({ left: view === 'left' || view === 'both', right: view === 'right' || view === 'both' });

try {
	const base = await client.evaluate('app.vault.adapter.basePath');
	if (!isSamePath(base, VAULT_DIR)) throw new Error('not the isolated vault: ' + base);
	await client.focusEmulation();
	const visibility = await client.evaluate('document.visibilityState');
	if (visibility !== 'visible') throw new Error('isolated window is ' + visibility + ': requestAnimationFrame does not run');

	await client.evaluate(String.raw`(() => {
		const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
		const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
		const wait = (ms) => new Promise((r) => setTimeout(r, ms));
		const remote = require('@electron/remote');
		const g = {
			frames, wait,
			async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
			plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
			manager() { return g.plugin().manager; },
			win() { return remote.getCurrentWindow(); },
			async setWidth(width) { g.win().setSize(width, g.win().getSize()[1]); await g.settle(700); },
			// Sizes the window until the tab's content has the wanted width (the window frame and ribbon differ by machine).
			async setContent(width) {
				for (let i = 0; i < 4 && Math.abs(g.content().clientWidth - width) > 2; i++) {
					await g.setWidth(g.win().getSize()[0] + width - g.content().clientWidth);
				}
				return g.content().clientWidth;
			},
			async tab() { g.leaf = app.workspace.getLeaf('tab'); g.opened.push(g.leaf); },
			async open(filePath, mode = 'source') {
				await g.leaf.setViewState({ type: 'markdown', state: { file: filePath, mode }, active: true });
				app.workspace.setActiveLeaf(g.leaf, { focus: true });
				await g.settle(700);
			},
			view() { return g.leaf.view; },
			path() { return g.view().file?.path ?? null; },
			cm() { return g.view().editor.cm; },
			content() { return g.view().contentEl; },
			root() { return g.content().querySelector(':scope > .lt-root'); },
			pane(side) { return g.content().querySelector('.lt-pane-' + side); },
			shown(side) { const pane = g.pane(side); return Boolean(pane) && getComputedStyle(pane).display !== 'none' && pane.getBoundingClientRect().width > 0; },
			controller() { return g.manager()?.controllers?.get(g.leaf) ?? null; },
			button() { return g.view().containerEl.querySelector('.view-actions .view-action:has(svg.lucide-columns-3)'); },
			ribbon() { return document.querySelector('.workspace-ribbon .side-dock-ribbon-action:has(svg.lucide-columns-3)'); },
			middle(el) { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.bottom, right: r.right }; },
			menu() {
				const menus = [...document.querySelectorAll('.menu')];
				const items = [...(menus[0]?.querySelectorAll('.menu-item:not(.is-label)') ?? [])];
				const box = menus[0]?.getBoundingClientRect();
				return {
					menus: menus.length, box: box ? { left: Math.round(box.left), top: Math.round(box.top) } : null,
					items: items.map((el) => ({ title: el.querySelector('.menu-item-title')?.textContent ?? '', checked: Boolean(el.querySelector('.mod-checked')) || el.classList.contains('mod-checked'), ...g.middle(el) })),
				};
			},
			firstLine() {
				if (g.view().getMode() === 'preview') return Math.round(g.view().previewMode.getScroll());
				const cm = g.cm();
				const r = cm.scrollDOM.getBoundingClientRect();
				return cm.state.doc.lineAt(cm.posAtCoords({ x: r.left + r.width / 2, y: r.top + 4 }, false)).number;
			},
			edgeSides() {
				const painted = [...(g.root()?.querySelectorAll('.lt-edges path.lt-edge') ?? [])].length;
				const out = { left: 0, right: 0, painted };
				for (const spec of g.controller()?.tab?.frame?.edges ?? []) out[JSON.parse(spec.key)[0]]++;
				return out;
			},
			state() {
				const c = g.content();
				const px = (name) => parseFloat(getComputedStyle(c).getPropertyValue(name)) || 0;
				const scroller = g.view().getMode() === 'preview' ? null : g.cm().scrollDOM.getBoundingClientRect().width;
				const cards = (side) => [...c.querySelectorAll('.lt-pane-' + side + ' .lt-card')].filter((el) => el.getBoundingClientRect().height > 0).length;
				return {
					enabled: g.manager().isEnabled(g.leaf), mounted: Boolean(g.root()), sameRoot: g.root()?.ltGateMark === true,
					shown: { left: g.shown('left'), right: g.shown('right') }, rails: c.querySelectorAll('.lt-pane.is-rail').length,
					left: px('--lt-left-w'), right: px('--lt-right-w'), orig: px('--lt-orig-pl') + px('--lt-orig-pr'),
					content: c.clientWidth, center: scroller, edges: g.edgeSides(), cards: { left: cards('left'), right: cards('right') },
					line: g.firstLine(), active: g.button()?.classList.contains('is-active') ?? null,
				};
			},
			leftovers() {
				const host = g.view().containerEl;
				return {
					nodes: host.querySelectorAll('[class*="lt-"]').length ? [...host.querySelectorAll('*')].filter((el) => [...el.classList].some((c) => c.startsWith('lt-'))).length : 0,
					hosts: [host, g.content()].filter((el) => [...el.classList].some((c) => c.startsWith('lt-'))).length,
					style: g.content().getAttribute('style'),
				};
			},
			// A card's head centre, if the head is inside its pane.
			card(side, title) {
				const pane = g.pane(side).querySelector('.lt-pane-scroller').getBoundingClientRect();
				for (const el of g.pane(side).querySelectorAll('.lt-card')) {
					if (!(el.querySelector('.lt-card-title')?.textContent ?? '').includes(title)) continue;
					const p = g.middle(el.querySelector('.lt-card-head'));
					if (p.y >= pane.top && p.y <= pane.bottom) return p;
				}
				return null;
			},
			clean() {
				const root = g.root();
				return { transitioning: root?.matches('.is-transitioning, .is-arriving') ?? false, inert: g.content().querySelectorAll('[inert]').length,
					ghosts: g.content().querySelectorAll('.lt-ghost, .lt-curtain').length, animations: root?.getAnimations({ subtree: true }).length ?? 0 };
			},
			command(id, checking = false) {
				const command = app.commands.commands['${PLUGIN_ID}:' + id];
				return checking ? command?.checkCallback(true) : app.commands.executeCommandById('${PLUGIN_ID}:' + id);
			},
			opened: [],
		};
		const previous = window.__ltGatePanes;
		if (previous) {
			window.removeEventListener('error', previous.onError);
			window.removeEventListener('unhandledrejection', previous.onRejection);
		}
		g.errors = [];
		g.onError = (e) => g.errors.push(String(e.message));
		g.onRejection = (e) => g.errors.push(String(e.reason));
		window.addEventListener('error', g.onError);
		window.addEventListener('unhandledrejection', g.onRejection);
		window.__ltGatePanes = g;
		g.start = { size: g.win().getSize(), left: app.workspace.leftSplit.collapsed, right: app.workspace.rightSplit.collapsed,
			active: app.workspace.getMostRecentLeaf(), defaultPanes: g.plugin().currentSettings.defaultPanes };
	})()`);

	/** Opens the menu with a real click and returns what it shows. */
	const openMenu = async (from = 'button') => {
		const at = await run(`return g.middle(g.${from}())`);
		await client.click(Math.round(at.x), Math.round(at.y));
		await run('await g.settle(150)');
		return { at, ...await run('return g.menu()') };
	};
	/** Chooses a view with real clicks. */
	const choose = async (view, from = 'button') => {
		const menu = await openMenu(from);
		const item = menu.items[VIEWS[view]];
		if (!item) throw new Error('no menu item for ' + view + ': ' + JSON.stringify(menu));
		await client.click(Math.round(item.x), Math.round(item.y));
		await run('await g.settle(900)');
		return menu;
	};
	/** Compares a tab's state with a view. */
	const matches = (state, view) => {
		const shown = shownIn(view);
		return state.mounted && state.enabled && state.active === true && state.shown.left === shown.left && state.shown.right === shown.right
			&& (state.left > 0) === shown.left && (state.right > 0) === shown.right && state.rails === 0
			&& (state.center === null || Math.abs(state.center - (state.content - state.orig - state.left - state.right)) <= 2)
			&& (shown.left || state.edges.left === 0) && (shown.right || state.edges.right === 0);
	};

	try {
		await run(String.raw`
			if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
			if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse();
			await g.plugin().saveSettings({ defaultPanes: 'both' });
			g.win().setContentSize(1246, 843);
			await g.tab();
			await g.open('notes/Long Note.md');`);

		// 1. The menu of a tab that is off: four views, the first checked, under the button.
		const offMenu = await openMenu();
		record('menu-four-views-off', offMenu.menus === 1 && offMenu.items.length === 4
			&& offMenu.items.map((item) => item.checked).join() === 'true,false,false,false', offMenu);
		record('menu-under-button', offMenu.box !== null && offMenu.box.top >= offMenu.at.bottom - 2 && offMenu.box.top <= offMenu.at.bottom + 12, { box: offMenu.box, at: offMenu.at });
		await shot('menu');
		await client.key('Escape');
		await run('await g.settle(150)');

		// 2. From off straight to one pane, deep in the note: the other pane is not painted in any frame.
		await run('g.cm().scrollDOM.scrollTop = 2500; await g.settle(400);');
		const deep = await run('return g.firstLine()');
		const menu = await openMenu();
		const flash = run(String.raw`
			const seen = { frames: 0, right: 0, left: 0 };
			const until = performance.now() + 1500;
			while (performance.now() < until) { await g.frames(1); if (g.root()) { seen.frames++; if (g.shown('right')) seen.right++; if (g.shown('left')) seen.left++; } }
			return seen;`);
		await client.click(Math.round(menu.items[VIEWS.left].x), Math.round(menu.items[VIEWS.left].y));
		const entered = await flash;
		record('enter-never-shows-hidden-pane', entered.left > 10 && entered.right === 0, entered);
		const first = await run('g.root().ltGateMark = true; return { ...g.state(), clean: g.clean() }');
		record('note-with-backlinks', matches(first, 'left') && first.line === deep && first.cards.right === 0, { deep, ...first });
		await shot('backlinks');

		// 3. Every switch between the views of a tab that is on.
		for (const [index, view] of ['right', 'both', 'left', 'both', 'right', 'left'].entries()) {
			const chosen = await choose(view);
			const state = await run('return { ...g.state(), clean: g.clean() }');
			record(`switch-${index + 1}-${view}`, matches(state, view) && state.sameRoot && state.line === deep && state.clean.inert === 0
				&& chosen.items.filter((item) => item.checked).length === 1 && !chosen.items[VIEWS[view]].checked, { deep, ...state });
			if (index < 2) await shot(view === 'right' ? 'outlinks' : 'both');
		}
		const edges = await run(String.raw`
			g.cm().scrollDOM.scrollTop = 0; await g.settle(500);
			const out = {};
			for (const id of ['show-backlinks', 'show-outlinks', 'show-both']) { g.command(id); await g.settle(700); out[id] = g.state(); }
			return out;`);
		record('commands-and-curves', matches(edges['show-backlinks'], 'left') && matches(edges['show-outlinks'], 'right') && matches(edges['show-both'], 'both')
			&& edges['show-outlinks'].edges.right > 0 && edges['show-both'].edges.right > 0,
		Object.fromEntries(Object.entries(edges).map(([id, state]) => [id, { shown: state.shown, edges: state.edges }])));

		// 4. The focus command follows the shown panes and changes nothing for a hidden one.
		const focus = await run(String.raw`
			g.command('show-backlinks'); await g.settle(600);
			const out = { left: g.command('focus-backlinks', true), right: g.command('focus-outlinks', true), ran: g.command('focus-outlinks') };
			await g.settle(300);
			out.state = g.state();
			return out;`);
		record('focus-command-of-hidden-pane', focus.left === true && focus.right === false && matches(focus.state, 'left'), focus);

		// 5. Focus in a pane that gets hidden goes to the note.
		const moved = await run(String.raw`
			g.command('focus-backlinks'); await g.settle(400);
			const before = g.pane('left').contains(document.activeElement);
			g.command('show-outlinks'); await g.settle(600);
			return { before, editor: g.cm().contentDOM.contains(document.activeElement), tag: document.activeElement?.tagName };`);
		record('focus-leaves-hidden-pane', moved.before && moved.editor, moved);

		// 6. Note only: nothing stays, and toggle brings the tab's own view back.
		// The center is wider with one pane, so the same scrollTop shows another line than at the start.
		const before = await run('g.cm().scrollDOM.scrollTop = 2500; await g.settle(400); return g.firstLine();');
		await choose('note');
		const off = await run('return { enabled: g.manager().isEnabled(g.leaf), active: g.button().classList.contains("is-active"), line: g.firstLine(), ...g.leftovers() }');
		record('note-only-leaves-nothing', !off.enabled && !off.active && off.line === before && off.nodes === 0 && off.hosts === 0 && !off.style, { before, ...off });
		const back = await run('g.command("toggle"); await g.settle(900); return g.state();');
		record('toggle-restores-view', matches(back, 'right') && back.line === before, { before, ...back });

		// 7. The ribbon menu acts on the same tab.
		const ribbon = await choose('both', 'ribbon');
		record('ribbon-menu', ribbon.items.length === 4 && ribbon.items[VIEWS.right].checked && ribbon.box.left >= ribbon.at.right - 2
			&& matches(await run('return g.state()'), 'both'), { box: ribbon.box, at: ribbon.at });

		// 8. Card transitions with a single pane, in both directions.
		for (const [view, from, to, side] of [['right', 'Chain A', 'Chain B', 'right'], ['left', 'Chain B', 'Chain A', 'left']]) {
			await run(`await g.open('notes/${from}.md'); g.cm().scrollDOM.scrollTop = 0; await g.settle(400);`);
			await choose(view);
			const point = await run(`return g.card('${side}', '${to}')`);
			if (point) await client.click(Math.round(point.x), Math.round(point.y));
			const landed = await run('await g.settle(1800); return { path: g.path(), state: g.state(), clean: g.clean() }');
			record(`card-transition-${view}`, point !== null && landed.path === `notes/${to}.md` && matches(landed.state, view)
				&& !landed.clean.transitioning && landed.clean.inert === 0 && landed.clean.ghosts === 0 && landed.clean.animations === 0, { point, ...landed });
		}

		// 9. A width for one pane but not two: both panes stay away, a single one fits without a rail.
		await run(`await g.open('notes/Long Note.md'); g.cm().scrollDOM.scrollTop = 0; await g.settle(300);`);
		await choose('both');
		const width = await run('return await g.setContent(640 + Math.ceil(g.state().orig))');
		// The notice about the narrow tab lies over the tab header: a click dismisses it, as a user would.
		const tight = await run(String.raw`
			const button = g.middle(g.button());
			const over = document.elementFromPoint(button.x, button.y);
			const covered = Boolean(over?.closest('.notice, .notice-container'));
			for (const notice of document.querySelectorAll('.notice')) notice.click();
			await g.settle(400);
			// Deep in the note: the panes mount here at a width that was turned down before.
			g.cm().scrollDOM.scrollTop = 2500;
			await g.settle(400);
			return { ...g.state(), covered };`);
		await choose('left');
		const single = await run('return g.state()');
		record('narrow-single-pane-fits', !tight.mounted && tight.enabled && matches(single, 'left') && single.left >= 200 && single.center >= 420
			&& tight.line > 1 && single.line === tight.line, { width, tight, single });
		await shot('narrow-backlinks');
		// Room for one pane and a rail: a chosen single pane shows no rail, both panes fold the other one.
		await run('return await g.setContent(720 + Math.ceil(g.state().orig))');
		const alone = await run('return g.state()');
		await choose('right');
		await choose('both');
		const folded = await run('return { ...g.state(), rail: { left: g.pane("left").matches(".is-rail"), right: g.pane("right").matches(".is-rail") } }');
		record('narrow-both-keeps-the-shown-pane-open', matches(alone, 'left') && folded.rail.left && !folded.rail.right && folded.right >= 200, { alone, folded });
		await choose('left');
		const unrailed = await run('return g.state()');
		record('rail-opens-and-other-hides', matches(unrailed, 'left'), unrailed);
		await run('g.win().setContentSize(1246, 843); await g.settle(800);');

		// 10. Reading mode, from the top: its panes start there and do not follow the note.
		await run(`await g.open('notes/Long Note.md', 'preview'); g.view().previewMode.applyScroll(0); await g.settle(300);`);
		await choose('right');
		const reading = await run('return g.state()');
		record('reading-mode', matches(reading, 'right') && reading.edges.right > 0 && reading.edges.left === 0, reading);

		// 11. The default setting: a tab that chose a view keeps it, a tab that did not follows the setting.
		const setting = await run(String.raw`
			const chosen = g.leaf;
			await g.tab(); await g.open('notes/Hub.md');
			g.command('toggle'); await g.settle(900);
			const before = g.state();
			await g.plugin().saveSettings({ defaultPanes: 'left' }); await g.settle(700);
			const after = g.state();
			const kept = g.manager().shown(chosen);
			await g.plugin().saveSettings({ defaultPanes: 'both' }); await g.settle(500);
			return { before, after, kept, again: g.state() };`);
		record('default-setting', matches(setting.before, 'both') && matches(setting.after, 'left') && setting.kept === 'right' && matches(setting.again, 'both'),
			{ before: setting.before.shown, after: setting.after.shown, kept: setting.kept, again: setting.again.shown });
	} finally {
		const errors = await run('return g.errors').catch((error) => [String(error)]);
		record('no-errors', errors.length === 0, errors);
		const restore = await run(String.raw`
			window.removeEventListener('error', g.onError);
			window.removeEventListener('unhandledrejection', g.onRejection);
			await g.plugin().saveSettings({ defaultPanes: g.start.defaultPanes });
			for (const leaf of g.opened) { if (g.manager().isEnabled(leaf)) g.manager().toggle(leaf); leaf.detach(); }
			g.win().setSize(...g.start.size);
			for (const [split, collapsed] of [[app.workspace.leftSplit, g.start.left], [app.workspace.rightSplit, g.start.right]]) {
				if (split.collapsed !== collapsed) collapsed ? split.collapse() : split.expand();
			}
			if (g.start.active?.parent) app.workspace.setActiveLeaf(g.start.active, { focus: true });
			await g.settle(500);
			const left = document.querySelectorAll('.menu').length;
			delete window.__ltGatePanes;
			return left ? ['a menu stayed open'] : [];`).catch((error) => [String(error)]);
		record('restore', restore.length === 0, restore);
	}
} catch (error) {
	record('run', false, String(error?.stack ?? error));
} finally {
	const failed = checks.filter((c) => c.pass === false);
	console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
	let written = false;
	try {
		await mkdir(RUNS_DIR, { recursive: true });
		const out = path.join(RUNS_DIR, `panes-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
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
