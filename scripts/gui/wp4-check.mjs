// WP4a GUI gate: card-click focus transitions in the isolated Obsidian. Clicks real cards
// over CDP and samples every frame: the center switches, new cards are never shown
// un-animated, hotkeys are blocked, Escape finishes, 0 ms and reduced motion skip the
// animation, a backlink snippet scrolls to its reference and flashes it, Mod+click opens
// elsewhere, and nothing is left behind. Saves artifacts/gui/runs/wp4-check-*.json.
// Usage: node scripts/gui/wp4-check.mjs
// Selectors and plugin calls it relies on: .is-transitioning on .lt-root,
// .lt-ghost and .lt-curtain in .lt-ghost-layer, .lt-anchor-flash in the editor, snippet rows open
// their own entry index, saveSettings({ animationMs }) and debugStats() on the plugin.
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
const base = await client.evaluate('app.vault.adapter.basePath');
if (!isSamePath(base, VAULT_DIR)) throw new Error('not the isolated vault: ' + base);
await client.focusEmulation();
const visibility = await client.evaluate('document.visibilityState');
if (visibility !== 'visible') throw new Error('isolated window is ' + visibility + ': requestAnimationFrame does not run');

const checks = [];
const record = (name, pass, detail) => {
	checks.push({ name, pass: Boolean(pass), detail });
	console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
};
const info = (name, detail) => {
	checks.push({ name, pass: null, detail });
	console.log(`INFO ${name} ${JSON.stringify(detail)}`);
};
const shot = async (name) => {
	const file = path.join(SHOTS_DIR, `wp4-${name}.png`);
	assertIsolated(file);
	await client.screenshot(file);
};
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate4; ${body} })()`, { callTimeoutMs: 90000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CTRL = 2;

// Page-side helpers. Reads DOM and the plugin's public debugStats(); view.editor.cm is
// private and used for measurement only (test code, as in host-probe.mjs).
await client.evaluate(String.raw`(() => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const g = {
		frames, wait,
		async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
		plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
		stats() { return g.plugin()?.debugStats?.() ?? null; },
		async open(filePath) {
			if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
			if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse();
			const leaf = g.leaf ?? app.workspace.getLeaf(false);
			await leaf.openFile(app.vault.getAbstractFileByPath(filePath), { active: true });
			app.workspace.setActiveLeaf(leaf, { focus: true });
			g.leaf = leaf;
			await g.settle(600);
			return leaf.view.file?.path ?? null;
		},
		view() { return g.leaf.view; },
		path() { return g.leaf.view.file?.path ?? null; },
		cm() { return g.view().editor.cm; },
		content() { return g.view().contentEl; },
		root() { return g.content().querySelector('.lt-root'); },
		async toggle() { app.commands.executeCommandById('${PLUGIN_ID}:toggle'); await g.settle(900); },
		async on() { if (!g.root()) await g.toggle(); },
		async off() { if (g.plugin().manager?.isEnabled?.(g.leaf)) await g.toggle(); },
		rect(el) { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; },
		paneRect(side) { return g.rect(g.content().querySelector('.lt-pane-' + side + ' .lt-pane-scroller')); },
		// A card's head centre, if the head lies inside its pane.
		cardPoint(side, match) {
			const pane = g.paneRect(side);
			for (const el of g.content().querySelectorAll('.lt-pane-' + side + ' .lt-card:not(.is-unresolved)')) {
				const title = el.querySelector('.lt-card-title')?.textContent ?? '';
				if (match && !title.includes(match)) continue;
				const h = el.querySelector('.lt-card-head').getBoundingClientRect();
				if (h.top >= pane.top && h.bottom <= pane.bottom) return { x: h.left + h.width / 2, y: h.top + h.height / 2, title, key: el.dataset.key };
			}
			return null;
		},
		snippetPoint(side, match, index) {
			const pane = g.paneRect(side);
			for (const el of g.content().querySelectorAll('.lt-pane-' + side + ' .lt-card')) {
				if (!(el.querySelector('.lt-card-title')?.textContent ?? '').includes(match)) continue;
				const rows = el.querySelectorAll('.lt-snippet:not(.is-property)');
				const row = rows[Math.min(index, rows.length - 1)];
				if (!row) return null;
				const r = row.getBoundingClientRect();
				if (r.top >= pane.top && r.bottom <= pane.bottom) return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2, rows: rows.length, text: row.textContent };
				return { offscreen: true, rows: rows.length };
			}
			return null;
		},
		leftovers() {
			const root = g.root();
			return {
				transitioning: root?.classList.contains('is-transitioning') ?? false,
				ghosts: g.content().querySelectorAll('.lt-ghost').length,
				curtains: g.content().querySelectorAll('.lt-curtain').length,
				animations: root ? root.getAnimations({ subtree: true }).length : 0,
				tracks: [...g.content().querySelectorAll('.lt-track')].map((t) => getComputedStyle(t).opacity),
				edges: root ? getComputedStyle(root.querySelector('svg.lt-edges')).opacity : null,
				prompt: document.querySelectorAll('.prompt').length,
				editorFocus: g.cm().contentDOM.contains(document.activeElement),
			};
		},
		// Samples every frame until the transition ends (or ms passes): when the faded tracks first come
		// back, every visible card must already be animated, so none is shown un-animated.
		watch(ms = 3000) {
			const start = performance.now();
			const out = { frames: 0, sawTransition: false, sawGhost: false, sawCurtain: false, editorFocusDuring: false, firstArrival: null, bareCards: [], endedAt: null, gaps: [] };
			let last = start;
			let faded = false;
			return new Promise((resolve) => {
				const tick = (t) => {
					out.frames++; out.gaps.push(t - last); last = t;
					const root = g.root();
					const active = root?.classList.contains('is-transitioning') ?? false;
					if (active) out.sawTransition = true;
					if (active && g.cm().contentDOM.contains(document.activeElement)) out.editorFocusDuring = true;
					if (g.content().querySelector('.lt-ghost')) out.sawGhost = true;
					if (g.content().querySelector('.lt-curtain')) out.sawCurtain = true;
					if (active) {
						for (const side of ['left', 'right']) {
							const track = g.content().querySelector('.lt-pane-' + side + ' .lt-track');
							const opacity = track ? parseFloat(getComputedStyle(track).opacity) : 1;
							if (opacity < 0.2) faded = true;
							if (faded && opacity > 0.5 && out.firstArrival === null) out.firstArrival = Math.round(t - start);
						}
						if (faded && out.firstArrival !== null && Math.round(t - start) === out.firstArrival) {
							for (const side of ['left', 'right']) {
								const pane = g.paneRect(side);
								for (const el of g.content().querySelectorAll('.lt-pane-' + side + ' .lt-card')) {
									const r = el.getBoundingClientRect();
									if (r.bottom <= pane.top || r.top >= pane.bottom) continue;
									if (el.getAnimations().length === 0 && parseFloat(getComputedStyle(el).opacity) > 0.5) out.bareCards.push(el.dataset.key);
								}
							}
						}
					} else if (out.sawTransition && out.endedAt === null) out.endedAt = Math.round(t - start);
					if ((out.sawTransition && !active) || t - start > ms) {
						const s = out.gaps.slice(1).sort((a, b) => a - b);
						out.gapP95 = s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(0.95 * s.length))]) : null;
						out.over33 = s.filter((x) => x > 33).length;
						delete out.gaps;
						resolve(out);
						return;
					}
					requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			});
		},
	};
	window.__ltGate4 = g;
	// One pair of error collectors: a run first removes the pair a previous run left.
	for (const [type, fn] of window.__ltErrorHandlers4 ?? []) window.removeEventListener(type, fn);
	window.__ltErrors4 = [];
	window.__ltErrorHandlers4 = [['error', (e) => window.__ltErrors4.push(String(e.message))],
		['unhandledrejection', (e) => window.__ltErrors4.push(String(e.reason))]];
	for (const [type, fn] of window.__ltErrorHandlers4) window.addEventListener(type, fn);
	return true;
})()`);

const originalMs = await run('return g.plugin().currentSettings?.animationMs ?? null');
info('animation-ms', originalMs);
await run('await g.plugin().saveSettings({ animationMs: 420 }); return true');

// 1. Forward: Chain A -> right card Chain B.
info('open-chain-a', await run(`return await g.open('notes/Chain A.md')`));
await run('await g.off(); g.cm().scrollDOM.scrollTop = 0; await g.settle(200); await g.on(); return true');
const forwardPoint = await run(`return g.cardPoint('right', 'Chain B')`);
info('forward-card', forwardPoint);
const forwardWatch = run('return await g.watch(3000)');
await client.click(Math.round(forwardPoint.x), Math.round(forwardPoint.y));
await sleep(120);
// Hotkeys are blocked during the transition (Ctrl+P is the command palette).
await client.key('p', { modifiers: CTRL });
const during = await run('return g.leftovers()');
const forward = await forwardWatch;
await run('await g.settle(300); return true');
const afterForward = await run(`return { path: g.path(), left: g.leftovers(), errors: window.__ltErrors4.slice() }`);
info('forward-watch', forward);
record('forward-animates', forward.sawTransition && forward.sawGhost && forward.sawCurtain, forward);
record('forward-hotkeys-blocked', during.prompt === 0, { during });
record('forward-no-bare-cards', forward.firstArrival !== null && forward.bareCards.length === 0, { firstArrival: forward.firstArrival, bare: forward.bareCards.slice(0, 5) });
record('forward-lands', afterForward.path === 'notes/Chain B.md', afterForward.path);
record('forward-clean', !afterForward.left.transitioning && afterForward.left.ghosts === 0 && afterForward.left.curtains === 0
	&& afterForward.left.animations === 0 && afterForward.left.tracks.every((o) => o === '1') && afterForward.left.edges === '1', afterForward.left);
record('forward-focus', afterForward.left.editorFocus, afterForward.left);
if (afterForward.left.prompt > 0) await client.key('Escape');
await shot('forward');

// 2. Back with a destination: Hub -> left card Long Note, its snippet row (lines 14-15 of Long Note,
// which is left scrolled far below them first). The card sits beside Hub's Section B, below the
// visible pane, so the center is scrolled until the attached pane brings it in (scrolling the pane
// alone would be undone by the sync).
info('open-long-deep', await run(`return await g.open('notes/Long Note.md')`));
await run('g.cm().scrollDOM.scrollTop = 2500; await g.settle(300); return true');
info('open-hub', await run(`return await g.open('notes/Hub.md')`));
await run(String.raw`
	for (let i = 0; i < 4; i++) {
		const card = [...g.content().querySelectorAll('.lt-pane-left .lt-card')].find((el) => el.querySelector('.lt-card-title')?.textContent.includes('Long Note'));
		const row = card?.querySelector('.lt-snippet:not(.is-property)');
		if (!row) break;
		const pane = g.paneRect('left');
		const r = row.getBoundingClientRect();
		const delta = r.top - (pane.top + pane.height / 3);
		if (Math.abs(delta) < 20 && r.bottom <= pane.bottom) break;
		g.cm().scrollDOM.scrollTop += delta;
		await g.settle(400);
	}
	return true;`);
const snippet = await run(`return g.snippetPoint('left', 'Long Note', 0)`);
info('snippet', snippet);
let backDone = null;
if (snippet && !snippet.offscreen) {
	const backWatch = run('return await g.watch(3000)');
	await client.click(Math.round(snippet.x), Math.round(snippet.y));
	const back = await backWatch;
	const landed = await run(String.raw`
		await g.frames(2);
		const flashEls = [...g.content().querySelectorAll('.lt-anchor-flash')];
		const flash = flashEls.map((el) => g.rect(el));
		const colors = flashEls.map((el) => getComputedStyle(el).backgroundColor);
		const scroller = g.rect(g.cm().scrollDOM);
		const visible = flash.filter((r) => r.top >= scroller.top && r.bottom <= scroller.bottom);
		const out = { path: g.path(), scrollTop: g.cm().scrollDOM.scrollTop, flash: flash.length, visible: visible.length, left: g.leftovers(), edges: g.stats()?.edges ?? null, sync: g.stats()?.sync ?? null, colors };
		await g.wait(1600);
		out.flashLater = g.content().querySelectorAll('.lt-anchor-flash').length;
		// Since WP4b the curves fade in after the arrival, so leftovers are read once the flash is over.
		out.leftLater = g.leftovers();
		return out;`);
	backDone = { back, landed };
	record('back-lands', landed.path === 'notes/Long Note.md', landed.path);
	record('back-destination-flash', landed.flash > 0 && landed.visible > 0 && landed.flashLater === 0
		&& landed.colors.some((c) => c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'), landed);
	record('back-clean', !landed.leftLater.transitioning && landed.leftLater.ghosts === 0 && landed.leftLater.animations === 0
		&& landed.leftLater.edges === '1', landed.leftLater);
	record('back-curves-follow', landed.edges > 0, { edges: landed.edges, sync: landed.sync });
	await shot('back');
} else record('back-destination-flash', false, { snippet });

// 3. Escape mid-transition finishes at once and still lands.
info('open-chain-a-2', await run(`return await g.open('notes/Chain A.md')`));
const escPoint = await run(`return g.cardPoint('right', 'Chain B')`);
await client.click(Math.round(escPoint.x), Math.round(escPoint.y));
await sleep(80);
await client.key('Escape');
const esc = await run(String.raw`
	await g.frames(2);
	const now = g.leftovers();
	await g.settle(600);
	return { now, path: g.path(), later: g.leftovers() };`);
record('escape-finishes', esc.now.ghosts === 0 && esc.now.curtains === 0 && esc.path === 'notes/Chain B.md' && !esc.later.transitioning && esc.later.animations === 0, esc);

// 4. animationMs = 0 and reduced motion: same flow, no animation.
const instant = async (label, setup, teardown) => {
	info(`open-${label}`, await run(`return await g.open('notes/Chain A.md')`));
	await setup();
	const point = await run(`return g.cardPoint('right', 'Chain B')`);
	const watch = run('return await g.watch(1500)');
	await client.click(Math.round(point.x), Math.round(point.y));
	const seen = await watch;
	const after = await run(`await g.settle(300); return { path: g.path(), left: g.leftovers() }`);
	await teardown();
	record(`${label}-no-animation`, !seen.sawGhost && !seen.sawCurtain && after.path === 'notes/Chain B.md' && after.left.animations === 0 && !after.left.transitioning, { seen, after });
};
await instant('zero-ms', () => run('await g.plugin().saveSettings({ animationMs: 0 }); return true'), () => run('await g.plugin().saveSettings({ animationMs: 420 }); return true'));
await instant('reduced-motion',
	() => client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }),
	() => client.send('Emulation.setEmulatedMedia', { features: [] }));

// 5. Real Enter twice on a focused card, then typing through the rest of the transition: one
// landing, and no key reaches the destination editor (blurred focus, inert panes, the Scope).
info('open-chain-a-3', await run(`return await g.open('notes/Chain A.md')`));
const before = await run(`return await app.vault.cachedRead(app.vault.getAbstractFileByPath('notes/Chain B.md'))`);
const focused = await run(String.raw`
	const card = [...g.content().querySelectorAll('.lt-pane-right .lt-card')].find((el) => el.querySelector('.lt-card-title')?.textContent.includes('Chain B'));
	card.focus();
	return document.activeElement === card;`);
const twiceWatch = run('return await g.watch(3000)');
await client.key('Enter');
await sleep(60);
await client.key('Enter');
// Keys go only while the transition is on; a key whose handling may have crossed the end (the
// state read after it is already off) is counted apart, since focus returns to the editor then.
const typed = { during: 0, crossing: 0 };
for (const delay of [80, 70, 70, 70]) {
	await sleep(delay);
	if (!await run(`return g.root()?.classList.contains('is-transitioning') ?? false`)) break;
	await client.key('q');
	if (await run(`return g.root()?.classList.contains('is-transitioning') ?? false`)) typed.during++;
	else typed.crossing++;
}
const twiceSeen = await twiceWatch;
const twice = await run(String.raw`
	await g.settle(600);
	const value = g.path() === 'notes/Chain B.md' ? g.view().editor.getValue() : null;
	return { path: g.path(), left: g.leftovers(), value };`);
const added = twice.value === null ? 0 : twice.value.split('q').length - before.split('q').length;
const typedInto = typed.during === 0 || added > typed.crossing;
if (twice.value !== null && twice.value !== before) await run(`g.view().editor.setValue(${JSON.stringify(before)}); await g.settle(200); return true`);
record('enter-twice-consistent', focused && twice.path === 'notes/Chain B.md' && !twice.left.transitioning && twice.left.ghosts === 0 && twice.left.animations === 0, { focused, path: twice.path, left: twice.left });
record('keys-blocked-during-transition', twiceSeen.sawTransition && !typedInto, { typed, added, editorFocusDuring: twiceSeen.editorFocusDuring, endedAt: twiceSeen.endedAt });

// 6. Mod+click opens a new tab without a transition.
info('open-chain-a-4', await run(`return await g.open('notes/Chain A.md')`));
const modPoint = await run(`return g.cardPoint('right', 'Chain B')`);
const leavesBefore = await run(`return app.workspace.getLeavesOfType('markdown').length`);
const modWatch = run('return await g.watch(800)');
for (const type of ['mousePressed', 'mouseReleased']) {
	await client.send('Input.dispatchMouseEvent', { type, x: Math.round(modPoint.x), y: Math.round(modPoint.y), button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, modifiers: CTRL });
}
const modSeen = await modWatch;
const mod = await run(String.raw`
	await g.settle(400);
	const leaves = app.workspace.getLeavesOfType('markdown');
	const opened = leaves.filter((leaf) => leaf !== g.leaf && leaf.view.file?.path === 'notes/Chain B.md');
	const out = { path: g.path(), leaves: leaves.length, opened: opened.length };
	for (const leaf of opened) leaf.detach();
	app.workspace.setActiveLeaf(g.leaf, { focus: true });
	await g.settle(300);
	return out;`);
record('mod-click-no-transition', !modSeen.sawTransition && mod.path === 'notes/Chain A.md' && mod.leaves === leavesBefore + 1, { modSeen, mod, leavesBefore });

// 7. Disable and cleanup.
await run(`await g.plugin().saveSettings({ animationMs: ${originalMs ?? 420} }); await g.off(); return true`);
const final = await run(String.raw`
	const tokens = [];
	for (const el of document.querySelectorAll('*')) for (const cls of el.classList) if (cls.startsWith('lt-')) tokens.push(cls);
	return { tokens: tokens.length, stats: g.stats(), errors: window.__ltErrors4 };`);
record('final-clean', final.tokens === 0 && final.stats?.mounted === 0, final.stats);
record('no-page-errors', final.errors.length === 0, final.errors.slice(0, 5));

await mkdir(RUNS_DIR, { recursive: true });
const out = path.join(RUNS_DIR, `wp4-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
assertIsolated(out);
await writeFile(out, JSON.stringify({ checks, forward, back: backDone }, null, '\t') + '\n', 'utf8');
const failed = checks.filter((c) => c.pass === false).length;
const passed = checks.filter((c) => c.pass === true).length;
console.log(`wp4-check: ${passed}/${passed + failed} passed, run saved to ${out}`);
await client.close();
process.exitCode = failed === 0 ? 0 : 1;
