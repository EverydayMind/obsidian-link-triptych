// WP3 GUI gate: edges and scroll sync in the isolated Obsidian. Drives real
// wheel input over CDP, checks edge endpoints against rendered links, sync at
// both ends, detaching and re-attaching, the pane sync toggle, the resync
// command, hover emphasis, card-end alignment with each card's own head (also
// when hover CSS moves the head at a constant card size), frame budgets and cleanup. Saves
// artifacts/gui/runs/wp3-check-*.json and screenshots.
// Usage: node scripts/gui/wp3-check.mjs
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
	const file = path.join(SHOTS_DIR, `wp3-${name}.png`);
	assertIsolated(file);
	await client.screenshot(file);
};
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate3; ${body} })()`, { callTimeoutMs: 90000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Page-side helpers. Reads DOM, the plugin's public debugStats() and, for measurement only,
// the private view.editor.cm (test code, as in host-probe.mjs).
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
		cm() { return g.view().editor.cm; },
		content() { return g.view().contentEl; },
		async toggle() { app.commands.executeCommandById('${PLUGIN_ID}:toggle'); await g.settle(900); },
		// Explicit states, so the gate does not depend on what an earlier run left behind.
		async on() { if (!g.content().querySelector('.lt-root')) await g.toggle(); },
		async off() { if (g.plugin().manager?.isEnabled?.(g.leaf)) await g.toggle(); },
		rect(el) { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; },
		centerRect() { return g.rect(g.cm().scrollDOM); },
		paneScroller(side) { return g.content().querySelector('.lt-pane-' + side + ' .lt-pane-scroller'); },
		paneRect(side) { return g.rect(g.paneScroller(side)); },
		pane(side) { const s = g.paneScroller(side); return { scrollTop: s.scrollTop, max: s.scrollHeight - s.clientHeight }; },
		center() { const s = g.cm().scrollDOM; return { scrollTop: s.scrollTop, max: s.scrollHeight - s.clientHeight }; },
		sync() { const st = g.stats(); return st?.sync?.[0] ?? null; },
		edges() {
			const root = g.content().querySelector('.lt-root');
			if (!root) return [];
			const rr = root.getBoundingClientRect();
			return [...root.querySelectorAll('svg.lt-edges path.lt-edge')].map((p) => {
				const nums = (p.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
				return {
					cls: p.getAttribute('class'),
					start: { x: nums[0] + rr.left, y: nums[1] + rr.top },
					end: { x: nums[nums.length - 2] + rr.left, y: nums[nums.length - 1] + rr.top },
				};
			});
		},
		linkRects() {
			const out = [];
			for (const el of g.content().querySelectorAll('.cm-content .cm-hmd-internal-link, .cm-content .cm-link, .cm-content .cm-url, .cm-content a.internal-link')) {
				for (const r of el.getClientRects()) out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
			}
			return out;
		},
		// Card ends of the frame's last edge specs (private, test code) against the head centre of the
		// card named in each spec key [side, card key, anchor id]; n anchors spread 4px apart.
		headCenters() {
			const ctl = [...(g.plugin().manager?.controllers?.values() ?? [])].find((c) => c.tab);
			const specs = ctl?.tab?.frame?.edges;
			const root = g.content().querySelector('.lt-root');
			if (!specs || !root) return null;
			const rr = root.getBoundingClientRect();
			const parsed = specs.map((spec) => { const [side, key, id] = JSON.parse(spec.key); return { side, key, id, d: spec.d, cls: spec.cls }; });
			const count = (p) => parsed.filter((q) => q.side === p.side && q.key === p.key).length;
			return parsed.map((p) => {
				const nums = (p.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
				const a = { x: nums[0] + rr.left, y: nums[1] + rr.top };
				const b = { x: nums[nums.length - 2] + rr.left, y: nums[nums.length - 1] + rr.top };
				const end = p.side === 'right' ? (a.x > b.x ? a : b) : (a.x < b.x ? a : b);
				const el = [...g.content().querySelectorAll('.lt-pane-' + p.side + ' .lt-card')].find((e) => e.dataset.key === p.key);
				const h = el?.querySelector('.lt-card-head')?.getBoundingClientRect();
				const n = count(p);
				return { side: p.side, key: p.key, cls: p.cls, n, endY: end.y, headCenter: h ? (h.top + h.bottom) / 2 : null, tol: 2 * (n - 1) + 1 };
			});
		},
		cardHeads(side) {
			return [...g.content().querySelectorAll('.lt-pane-' + side + ' .lt-card')].map((el) => {
				const r = el.getBoundingClientRect();
				const h = el.querySelector('.lt-card-head').getBoundingClientRect();
				return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, headTop: h.top, headBottom: h.bottom };
			});
		},
		async recordFrames(ms) {
			const gaps = []; const work = [];
			let last = performance.now();
			let running = true;
			let count = g.stats()?.frames ?? 0;
			const tick = (t) => {
				gaps.push(t - last); last = t;
				// One sample per plugin frame: lastFrame stays the same on browser frames without work.
				const stats = g.stats();
				if (stats?.lastFrame && stats.frames !== count) {
					count = stats.frames;
					work.push(stats.lastFrame.readMs + stats.lastFrame.computeMs + stats.lastFrame.writeMs);
				}
				if (running) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
			await wait(ms);
			running = false;
			const p = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
			return { frames: gaps.length, workFrames: work.length, gapP95: p(gaps.slice(1), 0.95), over33: gaps.slice(1).filter((x) => x > 33).length / Math.max(1, gaps.length - 1), workP95: p(work, 0.95), workMax: Math.max(0, ...work) };
		},
	};
	window.__ltGate3 = g;
	// One pair of error collectors: a run first removes the pair a previous run left.
	for (const [type, fn] of window.__ltErrorHandlers3 ?? []) window.removeEventListener(type, fn);
	window.__ltErrors3 = [];
	window.__ltErrorHandlers3 = [['error', (e) => window.__ltErrors3.push(String(e.message))],
		['unhandledrejection', (e) => window.__ltErrors3.push(String(e.reason))]];
	for (const [type, fn] of window.__ltErrorHandlers3) window.addEventListener(type, fn);
	return true;
})()`);

const wheelOver = async (rect, deltaY, steps = 1, pause = 40) => {
	const x = Math.round(rect.left + rect.width / 2);
	const y = Math.round(rect.top + rect.height / 2);
	for (let i = 0; i < steps; i++) {
		await client.wheel(x, y, deltaY);
		await sleep(pause);
	}
};

// 1. Long Note from the top: edges and attached panes.
info('open-long', await run(`return await g.open('notes/Long Note.md')`));
await run('await g.off(); g.cm().scrollDOM.scrollTop = 0; await g.settle(200); await g.on(); return true');
const startStats = await run('return g.stats()');
record('edges-drawn', startStats?.edges > 0, { edges: startStats?.edges, sync: startStats?.sync });
record('sync-attached', startStats?.sync?.[0]?.left === 'attached' && startStats?.sync?.[0]?.right === 'attached', startStats?.sync);
const atTop = await run(`return { right: g.pane('right'), left: g.pane('left') }`);
record('sync-top-zero', atTop.right.scrollTop <= 1 && atTop.left.scrollTop <= 1, atTop);

// 2. Edge endpoints against rendered link rects and card heads.
const geometry = await run(String.raw`
	const meta = g.content().querySelector('.metadata-container');
	return {
		edges: g.edges(), links: g.linkRects(), right: g.cardHeads('right'), left: g.cardHeads('left'),
		center: g.centerRect(), rightPane: g.paneRect('right'), leftPane: g.paneRect('left'),
		meta: meta ? g.rect(meta) : null,
	};`);
const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;
const full = geometry.edges.filter((e) => /\blt-edge\b/.test(e.cls) && !/clipped|approx/.test(e.cls));
const endpointHits = full.map((e) => {
	// The card end is the one nearer a side pane; the other end is the anchor.
	const sideOf = (p) => (p.x >= geometry.rightPane.left - 12 ? 'right' : p.x <= geometry.leftPane.right + 12 ? 'left' : null);
	const startSide = sideOf(e.start);
	const card = startSide ? e.start : e.end;
	const anchor = card === e.start ? e.end : e.start;
	const side = sideOf(card);
	const inMeta = Boolean(geometry.meta) && anchor.y >= geometry.meta.top && anchor.y <= geometry.meta.bottom;
	const linkHit = geometry.links.some((r) => near(r.right, anchor.x) && anchor.y >= r.top - 2 && anchor.y <= r.bottom + 2);
	const heads = side === 'right' ? geometry.right : side === 'left' ? geometry.left : [];
	const cardHit = heads.some((h) => card.x >= h.left - 10 && card.x <= h.right + 10 && card.y >= h.headTop - 12 && card.y <= h.headBottom + 12);
	return { side, inMeta, linkHit, cardHit, anchor, card };
});
// Outgoing body links end at the link's right edge; left anchors are titles, headings and blocks.
const rightBody = endpointHits.filter((h) => h.side === 'right' && !h.inMeta);
info('edges-full', { total: geometry.edges.length, full: full.length, rightBody: rightBody.length, left: endpointHits.filter((h) => h.side === 'left').length, unsided: endpointHits.filter((h) => !h.side).length });
record('edge-anchor-endpoints', rightBody.length > 0 && rightBody.filter((h) => h.linkHit).length / rightBody.length >= 0.9, { checked: rightBody.length, hits: rightBody.filter((h) => h.linkHit).length, misses: rightBody.filter((h) => !h.linkHit).slice(0, 3) });
record('edge-card-endpoints', endpointHits.length > 0 && endpointHits.every((h) => h.cardHit), { checked: endpointHits.length, misses: endpointHits.filter((h) => !h.cardHit).slice(0, 3) });
const headRows = (rows) => (rows ?? []).filter((r) => r.cls === 'full');
const headMisses = (rows) => headRows(rows).filter((r) => r.headCenter === null || Math.abs(r.endY - r.headCenter) > r.tol);
const longHeads = await run('return g.headCenters()');
record('edge-card-head-center', headRows(longHeads).length > 0 && headMisses(longHeads).length === 0, { checked: headRows(longHeads).length, misses: headMisses(longHeads).slice(0, 3) });
await shot('long-top');

// 3. Center wheel scrolling: panes follow, ends map to ends.
const center = await run('return g.centerRect()');
await wheelOver(center, 400, 6);
await run('await g.settle(300); return true');
const mid = await run(`return { center: g.center(), right: g.pane('right'), sync: g.sync(), stats: g.stats() }`);
record('sync-follows-center', mid.center.scrollTop > 1000 && mid.right.scrollTop > 0 && mid.sync?.right === 'attached', mid);
await shot('long-mid');
await run('g.cm().scrollDOM.scrollTop = g.cm().scrollDOM.scrollHeight; await g.settle(500); return true');
await wheelOver(center, 200, 2);
await run('await g.settle(500); return true');
const bottom = await run(`return { center: g.center(), right: g.pane('right'), left: g.pane('left') }`);
record('sync-bottom-end', near(bottom.center.scrollTop, bottom.center.max, 2) && near(bottom.right.scrollTop, bottom.right.max, 2), bottom);
await run('g.cm().scrollDOM.scrollTop = 0; await g.settle(500); return true');
await wheelOver(center, -200, 2);
await run('await g.settle(500); return true');
const top = await run(`return { center: g.center(), right: g.pane('right') }`);
record('sync-top-end', top.center.scrollTop <= 1 && top.right.scrollTop <= 1, top);

// 4. Detach by wheeling the right pane, then re-attach by scrolling the center.
await wheelOver(center, 300, 4);
await run('await g.settle(300); return true');
const rightRect = await run(`return g.paneRect('right')`);
const beforeDetach = await run(`return { center: g.center(), right: g.pane('right') }`);
await wheelOver(rightRect, 300, 3);
await run('await g.settle(200); return true');
const detached = await run(`return { center: g.center(), right: g.pane('right'), sync: g.sync() }`);
record('side-wheel-detaches', detached.sync?.right === 'detached' && near(detached.center.scrollTop, beforeDetach.center.scrollTop, 1) && detached.right.scrollTop !== beforeDetach.right.scrollTop, { beforeDetach, detached });
await wheelOver(center, 120, 1);
await run('await g.frames(2); return true');
const catching = await run('return g.sync()');
await run('await g.settle(600); return true');
const reattached = await run(`return { sync: g.sync(), right: g.pane('right') }`);
record('center-scroll-reattaches', reattached.sync?.right === 'attached', { catching, reattached });
info('catching-up-seen', catching);

// 5. Pane sync toggle and the resync command.
const toggled = await run(String.raw`
	const button = g.content().querySelector('.lt-pane-right .lt-sync-toggle');
	if (!button) return null;
	button.click();
	await g.settle(200);
	const off = { sync: g.sync(), pressed: button.getAttribute('aria-pressed'), right: g.pane('right').scrollTop };
	g.cm().scrollDOM.scrollTop += 600;
	await g.settle(400);
	off.rightAfterCenter = g.pane('right').scrollTop;
	button.click();
	await g.settle(400);
	return { off, on: { sync: g.sync(), pressed: button.getAttribute('aria-pressed'), right: g.pane('right').scrollTop } };`);
record('sync-toggle-locks', toggled && toggled.off.sync?.right === 'locked-off' && toggled.off.right === toggled.off.rightAfterCenter && toggled.on.sync?.right === 'attached', toggled);
await wheelOver(rightRect, 300, 2);
await run('await g.settle(200); return true');
const resync = await run(String.raw`
	const before = g.sync();
	app.commands.executeCommandById('${PLUGIN_ID}:resync');
	await g.settle(400);
	return { before, after: g.sync() };`);
record('resync-command', resync.before?.right === 'detached' && resync.after?.right === 'attached' && resync.after?.left === 'attached', resync);

// 6. Hover emphasis.
const hover = await run(String.raw`
	// Long Note has link-free stretches where the right pane shows no card; start from the top, which has three.
	g.cm().scrollDOM.scrollTop = 0;
	await g.settle(300);
	app.commands.executeCommandById('${PLUGIN_ID}:resync');
	await g.settle(400);
	const card = [...g.content().querySelectorAll('.lt-pane-right .lt-card:not(.is-unresolved)')].find((el) => {
		// Tall preview cards rarely fit whole; any card whose head is in the pane can be hovered.
		const h = el.querySelector('.lt-card-head').getBoundingClientRect(); const s = g.paneRect('right'); return h.top >= s.top && h.bottom <= s.bottom;
	});
	if (!card) return { missing: true, center: g.center(), right: g.pane('right'), sync: g.sync() };
	card.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }));
	await g.settle(150);
	const root = g.content().querySelector('.lt-root');
	const during = { rootHover: root.classList.contains('has-hover'), hoverEdges: root.querySelectorAll('.lt-edge.is-hover').length };
	card.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
	await g.settle(150);
	return { during, after: { rootHover: root.classList.contains('has-hover'), hoverEdges: root.querySelectorAll('.lt-edge.is-hover').length } };`);
record('hover-emphasis', hover && !hover.missing && hover.during.rootHover && hover.during.hoverEdges > 0 && !hover.after.rootHover && hover.after.hoverEdges === 0, hover);

// 6b. Hover CSS that moves a card's head without changing its size: the card end follows with no further input.
// A pointer an earlier gate left on that card would send no pointerenter once the style is there: start on the center.
const offCards = await run('return g.centerRect()');
await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(offCards.left + 40), y: Math.round(offCards.top + 40), button: 'none', buttons: 0 });
await run('await g.settle(200); return true');
const shiftStart = await run(String.raw`
	const pick = (g.headCenters() ?? []).find((r) => r.side === 'right' && r.n === 1 && r.cls === 'full' && r.headCenter !== null);
	if (!pick) return { missing: true };
	const el = [...g.content().querySelectorAll('.lt-pane-right .lt-card')].find((e) => e.dataset.key === pick.key);
	const h = el.querySelector('.lt-card-head').getBoundingClientRect();
	document.getElementById('lt-gate-hover-shift')?.remove();
	document.head.createEl('style', { attr: { id: 'lt-gate-hover-shift' } }).textContent = '.lt-card:hover { padding-top: 14px; padding-bottom: 2px; }';
	return { key: pick.key, x: Math.round((h.left + h.right) / 2), y: Math.round((h.top + h.bottom) / 2), before: pick };`);
if (shiftStart.missing) {
	record('hover-head-shift', false, shiftStart);
} else {
	await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: shiftStart.x, y: shiftStart.y, button: 'none', buttons: 0 });
	const shifted = await run(`await g.settle(300); return (g.headCenters() ?? []).find((r) => r.side === 'right' && r.key === ${JSON.stringify(shiftStart.key)}) ?? null;`);
	const away = await run('return g.centerRect()');
	await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(away.left + 40), y: Math.round(away.top + 40), button: 'none', buttons: 0 });
	await run(`document.getElementById('lt-gate-hover-shift')?.remove(); await g.settle(300); return true`);
	const moved = shifted && shifted.headCenter !== null ? shifted.headCenter - shiftStart.before.headCenter : null;
	record('hover-head-shift', moved !== null && moved >= 4 && Math.abs(shifted.endY - shifted.headCenter) <= 1, { key: shiftStart.key, moved, before: shiftStart.before, after: shifted });
}

// 7. Frame budgets while wheeling the Dense Note (300 links).
await run('await g.off(); return true');
info('open-dense', await run(`return await g.open('notes/Dense Note.md')`));
await run('g.cm().scrollDOM.scrollTop = 0; await g.settle(200); await g.on(); return true');
const denseStats = await run('return g.stats()');
info('dense-stats', denseStats);
const denseCenter = await run('return g.centerRect()');
const recording = run('return await g.recordFrames(3000)');
await wheelOver(denseCenter, 120, 50, 50);
const perf = await recording;
info('dense-frames', perf);
// Half a 60 Hz frame (16.7 ms) for the plugin's read, calculate and write; the rest is Obsidian's, CodeMirror's
// and the browser's. The same build measures 2.6-5.1 ms here, by how long the instance has run,
// while frame gaps stay at p95 17 ms.
record('frame-work-p95', perf.workP95 !== null && perf.workP95 < 8, { workP95: perf.workP95, workMax: perf.workMax });
record('frame-gap-p95', perf.gapP95 !== null && perf.gapP95 < 20 && perf.over33 < 0.02, { gapP95: perf.gapP95, over33: perf.over33 });
await shot('dense-scrolled');
// Past row ~67 the visible links belong to cards folded into "+N more", so their edges are clipped by design;
// check head alignment where the 200 rendered cards have their anchors.
const denseHeads = await run('g.cm().scrollDOM.scrollTop = 900; await g.settle(600); return g.headCenters()');
record('dense-edge-card-head-center', headRows(denseHeads).length > 0 && headMisses(denseHeads).length === 0, { checked: headRows(denseHeads).length, misses: headMisses(denseHeads).slice(0, 3) });

// 8. Reading mode: curves from the rendered sections (WP5c; per-occurrence checks in wp5c-check.mjs), locked panes.
// From the top: the panes are locked off in reading mode and start at 0, so deep in the note no visible
// anchor has its card in view.
const reading = await run(String.raw`
	g.cm().scrollDOM.scrollTop = 0;
	await g.settle(300);
	const state = g.leaf.getViewState();
	await g.leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
	await g.settle(900);
	const out = { mode: g.view().getMode(), edges: g.content().querySelectorAll('.lt-edges path').length, sync: g.sync() };
	await g.leaf.setViewState({ ...state, state: { ...state.state, mode: 'source' } });
	await g.settle(700);
	out.backEdges = g.stats()?.edges;
	return out;`);
record('reading-mode-edges', reading.mode === 'preview' && reading.edges > 0 && reading.sync?.left === 'locked-off' && reading.sync?.right === 'locked-off', reading);
record('source-mode-edges-back', reading.backEdges > 0, { backEdges: reading.backEdges });

// 9. Disable and cleanup.
await run('await g.off(); return true');
const final = await run(String.raw`
	const tokens = [];
	for (const el of document.querySelectorAll('*')) for (const cls of el.classList) if (cls.startsWith('lt-')) tokens.push(cls);
	return { tokens: tokens.length, stats: g.stats(), errors: window.__ltErrors3 };`);
record('final-clean', final.tokens === 0 && final.stats?.mounted === 0 && final.stats?.edges === 0, final.stats);
record('no-page-errors', final.errors.length === 0, final.errors.slice(0, 5));

await mkdir(RUNS_DIR, { recursive: true });
const out = path.join(RUNS_DIR, `wp3-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
assertIsolated(out);
await writeFile(out, JSON.stringify({ checks, geometry: { edges: geometry.edges.length, hits: endpointHits.slice(0, 40) }, perf }, null, '\t') + '\n', 'utf8');
const failed = checks.filter((c) => c.pass === false).length;
const passed = checks.filter((c) => c.pass === true).length;
console.log(`wp3-check: ${passed}/${passed + failed} passed, run saved to ${out}`);
await client.close();
process.exitCode = failed === 0 ? 0 : 1;
