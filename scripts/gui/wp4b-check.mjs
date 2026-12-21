// WP4b GUI gate: external navigation arrivals and the toggle animations in the isolated Obsidian.
// Samples every frame from before each action: old-card ghosts cover the wait (no blank panes),
// matching cards FLIP, curves stay hidden while cards or panes move, the toggle slides the panes in
// and out with the center position kept, exits stay inert and finish at once when interrupted, and
// 0 ms / reduced motion skip the effects. Saves artifacts/gui/runs/wp4b-check-*.json.
// Usage: node scripts/gui/wp4b-check.mjs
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
	const file = path.join(SHOTS_DIR, `wp4b-${name}.png`);
	assertIsolated(file);
	await client.screenshot(file);
};
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate4b; ${body} })()`, { callTimeoutMs: 90000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MS = 420;
// Brief v0.2 lengths for MS.
const EXIT_TOTAL = Math.round(MS * 0.2) + Math.round(MS * 0.45);

// Page-side helpers. Reads DOM and the plugin's public debugStats(); view.editor.cm is private and
// used for measurement only (test code, as in host-probe.mjs).
await client.evaluate(String.raw`(() => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const opacity = (el) => (el ? parseFloat(getComputedStyle(el).opacity) : null);
	const g = {
		frames, wait, opacity,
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
		// Navigation that does not go through the plugin: the same call a file explorer click makes.
		external(filePath) {
			app.workspace.setActiveLeaf(g.leaf, { focus: true });
			return g.leaf.openFile(app.vault.getAbstractFileByPath(filePath));
		},
		view() { return g.leaf.view; },
		path() { return g.leaf.view.file?.path ?? null; },
		cm() { return g.view().editor.cm; },
		content() { return g.view().contentEl; },
		root() { return g.content().querySelector('.lt-root'); },
		roots() { return g.content().querySelectorAll('.lt-root').length; },
		toggleNow() { app.commands.executeCommandById('${PLUGIN_ID}:toggle'); },
		async toggle() { g.toggleNow(); await g.settle(900); },
		enabled() { return g.plugin()?.manager?.isEnabled?.(g.leaf) ?? false; },
		async on() { if (!g.enabled()) await g.toggle(); },
		async off() { if (g.enabled()) await g.toggle(); },
		rect(el) { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; },
		pane(side) { return g.content().querySelector('.lt-pane-' + side); },
		paneScroller(side) { return g.content().querySelector('.lt-pane-' + side + ' .lt-pane-scroller'); },
		topLine() {
			const cm = g.view().editor?.cm;
			if (!cm || g.view().getMode() !== 'source') return null;
			const h = cm.scrollDOM.getBoundingClientRect().top - cm.documentTop;
			if (h <= 0) return { line: 0, ratio: 0, scrollTop: cm.scrollDOM.scrollTop };
			const block = cm.lineBlockAtHeight(h);
			return { line: cm.state.doc.lineAt(block.from).number, ratio: (h - block.top) / block.height, scrollTop: cm.scrollDOM.scrollTop };
		},
		// Visible top line from the DOM, without the measure flush lineBlockAtHeight can run.
		topLineDom() {
			const cm = g.view().editor?.cm;
			if (!cm || g.view().getMode() !== 'source') return null;
			const sr = cm.scrollDOM.getBoundingClientRect();
			const cr = cm.contentDOM.getBoundingClientRect();
			const line = document.elementFromPoint(cr.left + 8, sr.top + 1)?.closest?.('.cm-line');
			if (!line) return g.topLine();
			const r = line.getBoundingClientRect();
			return { line: cm.state.doc.lineAt(cm.posAtDOM(line)).number, ratio: (sr.top - r.top) / r.height, scrollTop: cm.scrollDOM.scrollTop };
		},
		// Visible top line from the DOM only: the first content child under the scroller top. It reads layout
		// but runs no CodeMirror measurement, so a painted-state sample cannot change what it samples.
		paintedTop() {
			const cm = g.view().editor?.cm;
			if (!cm || g.view().getMode() !== 'source') return null;
			const sr = cm.scrollDOM.getBoundingClientRect();
			for (const child of cm.contentDOM.children) {
				const r = child.getBoundingClientRect();
				if (r.height <= 0 || r.bottom <= sr.top) continue;
				return { line: cm.state.doc.lineAt(cm.posAtDOM(child)).number, ratio: (sr.top - r.top) / r.height, scrollTop: cm.scrollDOM.scrollTop };
			}
			return null;
		},
		// Runs fn in this frame after every rAF callback and its layout, before the paint, when called from a rAF
		// callback: a ResizeObserver made now on a new sentinel reports in this frame, after the observers made
		// before it (CodeMirror's and the plugin's). Resolves with fn's result and whether it ran in the same frame.
		paintedNow(fn) {
			const time = document.timeline.currentTime;
			return new Promise((resolve) => {
				const sentinel = document.body.createDiv();
				Object.assign(sentinel.style, { position: 'fixed', left: '-8px', top: '0', width: '1px', height: '1px', visibility: 'hidden', pointerEvents: 'none' });
				const observer = new ResizeObserver(() => {
					observer.disconnect();
					const value = fn();
					sentinel.remove();
					resolve({ value, sameFrame: document.timeline.currentTime === time });
				});
				observer.observe(sentinel);
			});
		},
		// lt- classes, --lt- variables and effects in a subtree, including nodes no longer in the document.
		tokensIn(el) {
			let n = 0;
			for (const node of [el, ...el.querySelectorAll('*')]) {
				for (const cls of node.classList) if (cls.startsWith('lt-')) n++;
				if (node.getAttribute('style')?.includes('--lt-')) n++;
			}
			return n + g.ownAnimations(el).length;
		},
		// Effects whose target is a plugin element (an lt- class on it or an ancestor).
		ownAnimations(el) {
			return el.getAnimations({ subtree: true }).filter((a) => {
				for (let n = a.effect?.target; n; n = n.parentElement) if ([...n.classList].some((c) => c.startsWith('lt-'))) return true;
				return false;
			});
		},
		tokens() { return g.tokensIn(document.body); },
		leftovers() {
			const root = g.root();
			return {
				roots: g.roots(),
				arriving: root?.classList.contains('is-arriving') ?? false,
				exiting: root?.classList.contains('is-exiting') ?? false,
				ghosts: g.content().querySelectorAll('.lt-ghost').length,
				animations: root ? root.getAnimations({ subtree: true }).length : 0,
				tracks: [...g.content().querySelectorAll('.lt-track')].map((t) => opacity(t)),
				panes: [...g.content().querySelectorAll('.lt-pane')].map((p) => opacity(p)),
				edges: root ? opacity(root.querySelector('svg.lt-edges')) : null,
				inert: g.content().querySelectorAll('.lt-root [inert]').length,
			};
		},
		// Product of the computed opacity (effects included) of el and its ancestors up to the overlay root.
		effOpacity(el) {
			let o = 1;
			for (let n = el; n && n !== document.body; n = n.parentElement) {
				o *= parseFloat(getComputedStyle(n).opacity);
				if (n.classList.contains('lt-root')) break;
			}
			return o;
		},
		// Cards of a side inside the pane box, with their effective opacity.
		paneCards(side) {
			const scroller = g.paneScroller(side);
			if (!scroller) return [];
			const pane = scroller.getBoundingClientRect();
			return [...scroller.querySelectorAll('.lt-card')].filter((el) => {
				const r = el.getBoundingClientRect();
				return r.bottom > pane.top && r.top < pane.bottom && r.height > 0;
			}).map((el) => ({ el, o: g.effOpacity(el) }));
		},
		visibleCards(side) { return g.paneCards(side).filter((c) => c.o >= 0.2).map((c) => c.el); },
		visibleGhosts() {
			return [...g.content().querySelectorAll('.lt-ghost')].filter((el) => el.getClientRects().length > 0 && g.effOpacity(el) >= 0.2).length;
		},
		edgePaths() { return g.root()?.querySelectorAll('svg.lt-edges path.lt-edge').length ?? 0; },
		edges() {
			const root = g.root();
			if (!root) return [];
			const rr = root.getBoundingClientRect();
			return [...root.querySelectorAll('svg.lt-edges path.lt-edge')].map((p) => {
				const nums = (p.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
				return { cls: p.getAttribute('class'), start: { x: nums[0] + rr.left, y: nums[1] + rr.top }, end: { x: nums[nums.length - 2] + rr.left, y: nums[nums.length - 1] + rr.top } };
			});
		},
		linkRects() {
			const out = [];
			for (const el of g.content().querySelectorAll('.cm-content .cm-hmd-internal-link, .cm-content .cm-link, .cm-content .cm-url, .cm-content a.internal-link')) {
				for (const r of el.getClientRects()) out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
			}
			return out;
		},
		cardHeads(side) {
			return [...g.content().querySelectorAll('.lt-pane-' + side + ' .lt-card')].map((el) => {
				const r = el.getBoundingClientRect();
				const h = el.querySelector('.lt-card-head').getBoundingClientRect();
				return { left: r.left, right: r.right, headTop: h.top, headBottom: h.bottom };
			});
		},
		// Samples every frame until the motion is over (no lt- animation for 3 frames after one was seen) or ms.
		watch(ms = 3000) {
			const start = performance.now();
			const out = {
				frames: 0, sawAnimation: false, sawGhost: false, sawArriving: false, sawExiting: false, sawPaneMotion: false, sawCardMotion: false,
				blankFrames: 0, bareCards: [], flips: [], edgeMaxWhileMoving: 0, edgeMaxWhileArriving: 0,
				exitSamples: [], released: null, endedAt: null,
			};
			const before = g.visibleCards('left').length + g.visibleCards('right').length;
			out.before = before;
			const beforeEls = new Set(g.content().querySelectorAll('.lt-card'));
			const bare = new Set();
			let quiet = 0;
			let seen = false;
			let shown = false;
			let paintedAtShown = null;
			return new Promise((resolve) => {
				const tick = (t) => {
					out.frames++;
					const root = g.root();
					// Filled effects stay listed after they finish (a hidden track waiting for placement); the
					// motions cancel all of theirs at the end, so any listed effect means a motion is still on.
					const all = root ? root.getAnimations({ subtree: true }) : [];
					const anims = all.filter((a) => a.playState === 'running' || a.playState === 'pending');
					const edgesOpacity = root ? opacity(root.querySelector('svg.lt-edges')) : null;
					const ghosts = g.content().querySelectorAll('.lt-ghost').length;
					if (ghosts) out.sawGhost = true;
					if (all.length) out.sawAnimation = true;
					const arriving = root?.classList.contains('is-arriving') ?? false;
					const exiting = root?.classList.contains('is-exiting') ?? false;
					if (arriving) out.sawArriving = true;
					if (exiting) out.sawExiting = true;
					const paneMoving = anims.some((a) => a.effect?.target?.classList?.contains('lt-pane'));
					const cardMoving = anims.some((a) => a.effect?.target?.classList?.contains('lt-card'));
					if (paneMoving) out.sawPaneMotion = true;
					if (cardMoving) out.sawCardMotion = true;
					if ((paneMoving || cardMoving) && edgesOpacity !== null) out.edgeMaxWhileMoving = Math.max(out.edgeMaxWhileMoving, edgesOpacity);
					if (arriving && edgesOpacity !== null) out.edgeMaxWhileArriving = Math.max(out.edgeMaxWhileArriving, edgesOpacity);
					const visible = [...g.visibleCards('left'), ...g.visibleCards('right')];
					if (before > 0 && root && !exiting && visible.length + g.visibleGhosts() === 0) out.blankFrames++;
					if (seen && !shown && visible.length > 0) {
						shown = true;
						out.firstShown = Math.round(t - start);
						out.scrollAtShown = g.view().editor?.cm?.scrollDOM.scrollTop ?? null;
						paintedAtShown = g.paintedNow(() => g.paintedTop());
					}
					// A card that shows while cards or panes move, or a new card before any motion started, must
					// be animated itself or sit in an animated pane.
					const cardPhase = arriving || all.some((a) => /\blt-(pane|track|card)\b/.test(a.effect?.target?.className ?? ''));
					if (!exiting) {
						for (const side of ['left', 'right']) {
							for (const { el, o } of g.paneCards(side)) {
								if (o < 0.05 || !(cardPhase || (!seen && !beforeEls.has(el)))) continue;
								if (el.getAnimations().length === 0 && !el.closest('.lt-pane')?.getAnimations().length) bare.add(el.dataset.key);
							}
						}
					}
					for (const a of anims) {
						const target = a.effect?.target;
						if (!target?.classList?.contains('lt-card')) continue;
						const first = a.effect.getKeyframes?.()[0];
						if (first?.transform && first.transform !== 'none' && !/^translateX\(/.test(first.transform)) out.flips.push(target.dataset.key);
					}
					if (exiting) {
						const pane = g.pane('left');
						const r = pane ? pane.getBoundingClientRect() : null;
						const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
						const transform = pane ? getComputedStyle(pane).transform : 'none';
						out.exitSamples.push({
							t: Math.round(t - start), cards: g.content().querySelectorAll('.lt-card').length, paths: g.edgePaths(),
							edges: edgesOpacity, paneOpacity: opacity(pane), moving: transform !== 'none', hitPane: Boolean(hit?.closest?.('.lt-pane')),
						});
					}
					if (all.length || ghosts || arriving || exiting) { seen = true; quiet = 0; } else if (seen) quiet++;
					if (!root && seen && out.endedAt === null) out.endedAt = Math.round(t - start);
					if ((seen && quiet >= 3) || t - start > ms) {
						out.flips = [...new Set(out.flips)];
						out.bareCards = [...bare];
						out.leftovers = g.leftovers();
						Promise.resolve(paintedAtShown).then((painted) => {
							out.topAtShown = painted?.value ?? null;
							out.topAtShownSameFrame = painted?.sameFrame ?? null;
							resolve(out);
						});
						return;
					}
					requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			});
		},
		// Records the visible top line of the center for n painted frames, starting with the first frame that
		// paints the content without the host class. A rAF of this loop can run before the plugin's frame that
		// restores the position, so each frame is read after every rAF callback (paintedNow).
		async watchRelease(ms = 2000, n = 4) {
			const start = performance.now();
			const samples = [];
			let otherFrame = 0;
			while (samples.length < n && performance.now() - start <= ms) {
				await frames(1);
				const { value, sameFrame } = await g.paintedNow(() => ({ hosted: g.content().classList.contains('lt-host-content'), top: g.paintedTop() }));
				if (!sameFrame) otherFrame++;
				if (!value.hosted) samples.push(value.top);
			}
			return { samples, at: Math.round(performance.now() - start), otherFrame };
		},
	};
	window.__ltGate4b = g;
	// One pair of error collectors: a run first removes the pair a previous run left.
	for (const [type, fn] of window.__ltErrorHandlers4b ?? []) window.removeEventListener(type, fn);
	window.__ltErrors4b = [];
	window.__ltErrorHandlers4b = [['error', (e) => window.__ltErrors4b.push(String(e.message))],
		['unhandledrejection', (e) => window.__ltErrors4b.push(String(e.reason))]];
	for (const [type, fn] of window.__ltErrorHandlers4b) window.addEventListener(type, fn);
	return true;
})()`);

const originalMs = await run('return g.plugin().currentSettings?.animationMs ?? null');
info('animation-ms', originalMs);
await run(`await g.plugin().saveSettings({ animationMs: ${MS} }); return true`);
const results = {};
const motionClean = (l) => l.animations === 0 && l.ghosts === 0 && !l.arriving && !l.exiting && l.inert === 0
	&& l.tracks.every((o) => o === 1) && l.edges === 1;

// 1. External navigation Chain A -> Chain C: the left Chain B card is in both and FLIPs.
info('open-chain-a', await run(`return await g.open('notes/Chain A.md')`));
await run('await g.on(); await g.settle(300); return true');
const extWatch = run('return await g.watch(3000)');
await run(`g.external('notes/Chain C.md'); return true`);
const ext = await extWatch;
const extAfter = await run('await g.settle(300); return { path: g.path(), left: g.leftovers(), edges: g.edgePaths() }');
results.external = { ext, extAfter };
info('external-watch', ext);
record('external-lands', extAfter.path === 'notes/Chain C.md', extAfter.path);
record('external-ghosts-cover-wait', ext.sawGhost && ext.blankFrames === 0, { sawGhost: ext.sawGhost, blankFrames: ext.blankFrames, before: ext.before });
record('external-no-bare-cards', ext.firstShown !== undefined && ext.bareCards.length === 0, { firstShown: ext.firstShown, bare: ext.bareCards.slice(0, 5) });
// Chain A's Chain B card sits beside Part 2, below the pane, so this pair has no visible match.
info('external-flips', ext.flips);
record('external-curves-hidden-while-moving', ext.edgeMaxWhileMoving <= 0.05 && ext.edgeMaxWhileArriving <= 0.05, { moving: ext.edgeMaxWhileMoving, arriving: ext.edgeMaxWhileArriving });
record('external-clean', motionClean(extAfter.left) && extAfter.edges > 0, extAfter);
await shot('external');

// 1b. A link clicked in the center text: Chain C -> Chain A through the editor's own link handling.
const linkPoint = await run(String.raw`
	const el = [...g.content().querySelectorAll('.cm-content .cm-hmd-internal-link')].find((n) => n.textContent.includes('Chain A'));
	if (!el) return null;
	const r = el.getClientRects()[0];
	return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 };`);
if (linkPoint) {
	const linkWatch = run('return await g.watch(3000)');
	await client.click(Math.round(linkPoint.x), Math.round(linkPoint.y));
	const link = await linkWatch;
	const linkAfter = await run('await g.settle(300); return { path: g.path(), left: g.leftovers() }');
	results.link = { link, linkAfter };
	record('link-click-crossfades', linkAfter.path === 'notes/Chain A.md' && link.sawGhost && link.blankFrames === 0
		&& link.firstShown !== undefined && link.bareCards.length === 0 && motionClean(linkAfter.left),
		{ path: linkAfter.path, sawGhost: link.sawGhost, blankFrames: link.blankFrames, firstShown: link.firstShown, bare: link.bareCards.slice(0, 5) });
} else record('link-click-crossfades', false, { linkPoint });

// 1c. A visible same-side pair: Hub and Long Note both have the Korean note's card at the top left.
info('open-hub', await run(`return await g.open('notes/Hub.md')`));
const flipWatch = run('return await g.watch(3000)');
await run(`g.external('notes/Long Note.md'); return true`);
const flip = await flipWatch;
results.flip = flip;
record('external-flip', flip.flips.some((k) => k.startsWith('left:notes/한글 노트.md')) && flip.bareCards.length === 0,
	{ flips: flip.flips, bare: flip.bareCards.slice(0, 5) });

// 2. Back from a deep position: Long Note scrolled down -> Short -> go back.
info('open-long', await run(`return await g.open('notes/Long Note.md')`));
await run('g.cm().scrollDOM.scrollTop = 2500; await g.settle(400); return true');
const deepBefore = await run('return g.cm().scrollDOM.scrollTop');
await run(`await g.external('notes/Short.md'); await g.settle(500); return true`);
const backWatch = run('return await g.watch(3000)');
await run(`app.commands.executeCommandById('app:go-back'); return true`);
const back = await backWatch;
const backAfter = await run('await g.settle(400); return { path: g.path(), scrollTop: g.cm().scrollDOM.scrollTop, top: g.paintedTop(), left: g.leftovers() }');
results.back = { back, backAfter, deepBefore };
record('back-lands-deep', backAfter.path === 'notes/Long Note.md' && backAfter.scrollTop > 0, { path: backAfter.path, scrollTop: backAfter.scrollTop, deepBefore });
record('back-no-blank-or-bare', back.blankFrames === 0 && back.firstShown !== undefined && back.bareCards.length === 0,
	{ blankFrames: back.blankFrames, firstShown: back.firstShown, bare: back.bareCards.slice(0, 5) });
// The arrival starts from the restored history position, not before it: the first painted frame with cards
// shows the line the view settles on. scrollTop is not compared: a few frames after the restore CodeMirror
// re-measures lines above and moves scrollTop (by 23px here) while the same line stays at the top, also with
// the triptych off (Obsidian 1.14.4, window 1246x822).
const sameTop = (a, b) => Boolean(a && b) && a.line === b.line && Math.abs(a.ratio - b.ratio) <= 0.05;
record('back-arrives-after-restore', back.topAtShownSameFrame === true && sameTop(back.topAtShown, backAfter.top),
	{ topAtShown: back.topAtShown, final: backAfter.top, sameFrame: back.topAtShownSameFrame, scrollAtShown: back.scrollAtShown, finalScroll: backAfter.scrollTop });
record('back-clean', motionClean(backAfter.left), backAfter.left);

// 3. Rapid back/forward.
const rapid = await run(String.raw`
	const start = g.path();
	for (let i = 0; i < 6; i++) { app.commands.executeCommandById(i % 2 ? 'app:go-forward' : 'app:go-back'); await g.wait(40); }
	await g.settle(1500);
	const controller = g.plugin().manager?.controllers?.get?.(g.leaf);
	return { start, path: g.path(), center: controller?.centerPath ?? null, left: g.leftovers(), errors: window.__ltErrors4b.slice() };`);
results.rapid = rapid;
// Net zero (three back, three forward) when Obsidian runs every command; reported, not judged.
info('rapid-net-zero', { start: rapid.start, end: rapid.path });
record('rapid-navigation-clean', rapid.path !== null && rapid.center === rapid.path && motionClean(rapid.left) && rapid.errors.length === 0, rapid);

// 4. Toggle on, scrolled mid Long Note: panes slide in, curves after, position kept.
info('open-long-2', await run(`return await g.open('notes/Long Note.md')`));
await run('await g.off(); g.cm().scrollDOM.scrollTop = 2500; await g.settle(400); g.before = g.topLine(); g.beforeDom = g.topLineDom(); return true');
const enterWatch = run('return await g.watch(3000)');
await run('g.toggleNow(); return true');
const enter = await enterWatch;
const enterAfter = await run(String.raw`
	await g.settle(400);
	const now = g.topLine();
	const pr = (side) => g.rect(g.paneScroller(side));
	const meta = g.content().querySelector('.metadata-container');
	return {
		left: g.leftovers(), before: g.before, now,
		geometry: { edges: g.edges(), links: g.linkRects(), right: g.cardHeads('right'), left: g.cardHeads('left'), rightPane: pr('right'), leftPane: pr('left'), meta: meta ? g.rect(meta) : null },
	};`);
results.enter = { enter, enterAfter: { ...enterAfter, geometry: undefined } };
record('enter-slides', enter.sawPaneMotion && enter.edgeMaxWhileMoving <= 0.05, { sawPaneMotion: enter.sawPaneMotion, edgeMaxWhileMoving: enter.edgeMaxWhileMoving });
record('enter-no-bare-cards', enter.firstShown !== undefined && enter.bareCards.length === 0, { firstShown: enter.firstShown, bare: enter.bareCards.slice(0, 5) });
record('enter-clean', motionClean(enterAfter.left), enterAfter.left);
// Same tolerance as wp2b-check: CodeMirror anchors the block 8px below the scroll top.
const enterDelta = enterAfter.before && enterAfter.now ? enterAfter.now.line - enterAfter.before.line : null;
record('enter-position-kept', enterDelta !== null && Math.abs(enterDelta) <= 6, { before: enterAfter.before, now: enterAfter.now });
{
	const geo = enterAfter.geometry;
	const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;
	const full = geo.edges.filter((e) => /\blt-edge\b/.test(e.cls) && !/clipped|approx/.test(e.cls));
	const hits = full.map((e) => {
		const sideOf = (p) => (p.x >= geo.rightPane.left - 12 ? 'right' : p.x <= geo.leftPane.right + 12 ? 'left' : null);
		const card = sideOf(e.start) ? e.start : e.end;
		const anchor = card === e.start ? e.end : e.start;
		const side = sideOf(card);
		const inMeta = Boolean(geo.meta) && anchor.y >= geo.meta.top && anchor.y <= geo.meta.bottom;
		const heads = side === 'right' ? geo.right : side === 'left' ? geo.left : [];
		return {
			side, inMeta,
			linkHit: geo.links.some((r) => near(r.right, anchor.x) && anchor.y >= r.top - 2 && anchor.y <= r.bottom + 2),
			cardHit: heads.some((h) => card.x >= h.left - 10 && card.x <= h.right + 10 && card.y >= h.headTop - 12 && card.y <= h.headBottom + 12),
		};
	});
	const rightBody = hits.filter((h) => h.side === 'right' && !h.inMeta);
	record('enter-curves-aligned', hits.length > 0 && hits.every((h) => h.cardHit) && rightBody.length > 0 && rightBody.filter((h) => h.linkHit).length / rightBody.length >= 0.9,
		{ checked: hits.length, cardMisses: hits.filter((h) => !h.cardHit).length, rightBody: rightBody.length, linkHits: rightBody.filter((h) => h.linkHit).length });
}
await shot('enter');

// 5. Toggle off from the same place: curves fade first, cards and paths stay, pointer passes, then removal.
const exitWatch = run(`return await g.watch(${EXIT_TOTAL + 1500})`);
const releaseWatch = run(`return await g.watchRelease(${EXIT_TOTAL + 1500}, 4)`);
await run('g.toggleNow(); return true');
const exit = await exitWatch;
const release = await releaseWatch;
const exitAfter = await run(`await g.wait(${EXIT_TOTAL + 200}); return { tokens: g.tokens(), now: g.topLineDom(), before: g.beforeDom, enabled: g.enabled() }`);
results.exit = { exit, release, exitAfter };
const mid = exit.exitSamples.filter((s) => s.paneOpacity !== null && s.paneOpacity > 0.3);
const moving = exit.exitSamples.filter((s) => s.moving);
record('exit-keeps-visuals', exit.sawExiting && mid.length > 0 && mid.every((s) => s.cards > 0 && s.paths > 0), { samples: exit.exitSamples.length, mid: mid.slice(0, 3) });
record('exit-curves-first', moving.length > 0 && moving.every((s) => s.edges !== null && s.edges <= 0.05), { moving: moving.slice(0, 3) });
record('exit-pointer-passes', exit.exitSamples.length > 0 && exit.exitSamples.every((s) => !s.hitPane), exit.exitSamples.filter((s) => s.hitPane).slice(0, 3));
// The watch starts just before the toggle; the brief's limit is exitEdgeMs + exitMs + 150.
record('exit-removes', exit.endedAt !== null && exit.endedAt <= EXIT_TOTAL + 200 && exitAfter.tokens === 0 && !exitAfter.enabled,
	{ endedAt: exit.endedAt, limit: EXIT_TOTAL + 150, ...exitAfter });
const releaseLines = release.samples.filter(Boolean);
const steady = release.otherFrame === 0 && releaseLines.length >= 2 && releaseLines.every((s) => s.line === releaseLines[0].line && Math.abs(s.ratio - releaseLines[0].ratio) <= 0.05);
// Wrapping differs between the narrowed and the full width, so the exit is judged as a round trip:
// back on the line and ratio from before toggling on (wp2b-check does the same).
const restored = exitAfter.before && exitAfter.now && exitAfter.now.line === exitAfter.before.line && Math.abs(exitAfter.now.ratio - exitAfter.before.ratio) <= 0.05;
record('exit-position-steady', steady && restored, { release: release.samples, otherFrame: release.otherFrame, before: exitAfter.before, now: exitAfter.now });

// 6. Interrupting an exit.
const reenable = await run(String.raw`
	await g.on(); await g.settle(400);
	g.toggleNow(); await g.wait(40);
	g.toggleNow(); await g.frames(1);
	const now = { roots: g.roots(), exiting: g.root()?.classList.contains('is-exiting') ?? false };
	await g.settle(1200);
	return { now, later: g.leftovers(), enabled: g.enabled() };`);
results.reenable = reenable;
record('exit-reenable', reenable.now.roots === 1 && !reenable.now.exiting && reenable.enabled && motionClean(reenable.later), reenable);

const otherView = await run(String.raw`
	const host = g.view().containerEl;
	g.toggleNow(); await g.wait(40);
	await g.leaf.setViewState({ type: 'empty', state: {} });
	await g.frames(1);
	const tokens = g.tokens();
	const oldHost = g.tokensIn(host);
	await g.wait(${EXIT_TOTAL + 200});
	const later = g.tokens() + g.tokensIn(host);
	await g.open('notes/Long Note.md');
	return { tokens, oldHost, later, hostConnected: host.isConnected };`);
results.otherView = otherView;
// Obsidian sends layout-change later, so a detached host keeps its host classes (never visible, no
// listeners) until the exit deadline at most; nothing may stay in the document meanwhile.
record('exit-view-replaced', otherView.tokens === 0 && otherView.later === 0, otherView);

const closed = await run(String.raw`
	const keep = g.leaf;
	const leaf = app.workspace.getLeaf('tab');
	g.leaf = leaf;
	await g.open('notes/Chain A.md');
	await g.on(); await g.settle(400);
	const host = g.view().containerEl;
	g.toggleNow(); await g.wait(40);
	leaf.detach();
	await g.frames(1);
	const tokens = g.tokens();
	const oldHost = g.tokensIn(host);
	g.leaf = keep;
	app.workspace.setActiveLeaf(keep, { focus: true });
	await g.wait(${EXIT_TOTAL + 200});
	return { tokens, oldHost, later: g.tokens() + g.tokensIn(host), hostConnected: host.isConnected };`);
results.closed = closed;
record('exit-tab-closed', closed.tokens === 0 && closed.later === 0, closed);

const unload = await run(String.raw`
	await g.open('notes/Chain A.md');
	await g.on(); await g.settle(400);
	g.toggleNow(); await g.wait(40);
	await app.plugins.disablePlugin('${PLUGIN_ID}');
	const tokens = g.tokens();
	await g.wait(${EXIT_TOTAL + 200});
	const later = g.tokens();
	await app.plugins.enablePlugin('${PLUGIN_ID}');
	await g.settle(900);
	return { tokens, later, back: Boolean(g.plugin()) };`);
results.unload = unload;
record('exit-plugin-unload', unload.tokens === 0 && unload.later === 0 && unload.back, unload);

// 7. 0 ms and reduced motion: no effects for navigation or either toggle direction.
const still = async (label, setup, teardown) => {
	info(`open-${label}`, await run(`return await g.open('notes/Chain A.md')`));
	await setup();
	await run('await g.on(); await g.settle(300); return true');
	const nav = run('return await g.watch(800)');
	await run(`g.external('notes/Chain C.md'); return true`);
	const seenNav = await nav;
	const offWatch = run('return await g.watch(800)');
	await run('g.toggleNow(); return true');
	const seenOff = await offWatch;
	const offTokens = await run('await g.frames(2); return g.tokens()');
	const onWatch = run('return await g.watch(800)');
	await run('g.toggleNow(); return true');
	const seenOn = await onWatch;
	await teardown();
	const sawAny = (w) => w.sawAnimation || w.sawGhost || w.sawArriving || w.sawExiting || w.sawPaneMotion || w.sawCardMotion;
	record(`${label}-no-effects`, !sawAny(seenNav) && !sawAny(seenOff) && !sawAny(seenOn) && offTokens === 0,
		{ nav: sawAny(seenNav), off: sawAny(seenOff), on: sawAny(seenOn), offTokens });
};
await still('zero-ms', () => run('await g.plugin().saveSettings({ animationMs: 0 }); return true'), () => run(`await g.plugin().saveSettings({ animationMs: ${MS} }); return true`));
await still('reduced-motion',
	() => client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }),
	() => client.send('Emulation.setEmulatedMedia', { features: [] }));

// 8. Frame budget on Dense Note (same budget as wp3-check).
info('open-dense', await run(`return await g.open('notes/Dense Note.md')`));
await run('await g.on(); await g.settle(600); return true');
const denseRect = await run('return g.rect(g.cm().scrollDOM)');
const perfWatch = run(String.raw`
	const work = []; const gaps = []; let running = true;
	let count = g.stats()?.frames ?? 0; let last = performance.now();
	const tick = (t) => {
		gaps.push(t - last); last = t;
		const stats = g.stats();
		if (stats?.lastFrame && stats.frames !== count) {
			count = stats.frames;
			work.push(stats.lastFrame.readMs + stats.lastFrame.computeMs + stats.lastFrame.writeMs);
		}
		if (running) requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
	await g.wait(2500); running = false;
	const p = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
	const g2 = gaps.slice(1);
	return { frames: gaps.length, workFrames: work.length, workP95: p(work, 0.95), workMax: Math.max(0, ...work),
		gapP95: p(g2, 0.95), over33: g2.filter((x) => x > 33).length / Math.max(1, g2.length) };`);
for (let i = 0; i < 30; i++) {
	await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(denseRect.left + denseRect.width / 2), y: Math.round(denseRect.top + denseRect.height / 2), deltaX: 0, deltaY: 120 });
	await sleep(50);
}
const perf = await perfWatch;
results.perf = perf;
// The frame budget is judged by wp3-check; here it shows what motion adds (compare with wp3-check's
// dense-frames on the same build).
info('frame-work', perf);
record('frame-gap-p95', perf.gapP95 !== null && perf.gapP95 < 20 && perf.over33 < 0.02, { gapP95: perf.gapP95, over33: perf.over33 });

// 9. Restore and finish.
await run(`await g.plugin().saveSettings({ animationMs: ${originalMs ?? MS} }); await g.off(); return true`);
const final = await run('return { tokens: g.tokens(), stats: g.stats(), errors: window.__ltErrors4b }');
record('final-clean', final.tokens === 0 && final.stats?.mounted === 0, final.stats);
record('no-page-errors', final.errors.length === 0, final.errors.slice(0, 5));

await mkdir(RUNS_DIR, { recursive: true });
const out = path.join(RUNS_DIR, `wp4b-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
assertIsolated(out);
await writeFile(out, JSON.stringify({ checks, results }, null, '\t') + '\n', 'utf8');
const failed = checks.filter((c) => c.pass === false).length;
const passed = checks.filter((c) => c.pass === true).length;
console.log(`wp4b-check: ${passed}/${passed + failed} passed, run saved to ${out}`);
await client.close();
process.exitCode = failed === 0 ? 0 : 1;
