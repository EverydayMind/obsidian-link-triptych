// WP5 GUI gate: narrow-width fit (full, shrunk, single rail, none and recovery), rail
// switching and keyboard activation, the first published frame of an unfolded pane,
// sync state across folding, outlinks added while folded, width changes during a card
// transition, a single-pane transition, position preservation on toggle and while a sidebar
// opens and closes in live preview and source mode, dark theme and in-document backlinks at a
// narrow width, a tab closed with a pending pane focus, and a popout window. Resizes the isolated window through @electron/remote
// (test code only). At the end it restores the window size, the plugin settings, the theme,
// in-document backlinks, the sidebars and the triptych state of the tabs it found, closes the
// tabs and popouts it opened, and fails the run when any of that fails. Saves
// artifacts/gui/runs/wp5-check-*.json and screenshots.
// Usage: node scripts/gui/wp5-check.mjs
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
	const file = path.join(SHOTS_DIR, `wp5-${name}.png`);
	assertIsolated(file);
	await client.screenshot(file);
};
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate5; ${body} })()`, { callTimeoutMs: 90000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Window widths for settings 300/300 and no original padding: the content box is the window
// minus the ribbon, and the fit needs 1020 (full), 820 (shrunk) and 652 (single) px.
const WIDTH = { full: 1240, shrunk: 1030, single: 800, none: 600 };
const RAIL = 32;
const MIN_CENTER = 420;

await client.evaluate(String.raw`(() => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const remote = require('@electron/remote');
	const g = {
		frames, wait, raf,
		async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
		plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
		stats() { return g.plugin()?.debugStats?.() ?? null; },
		win() { return remote.getCurrentWindow(); },
		async setWidth(width, ms = 700) {
			const [, height] = g.win().getSize();
			g.win().setSize(width, height);
			await g.settle(ms);
			return innerWidth;
		},
		async open(filePath, leaf = null) {
			if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
			if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse();
			const target = leaf ?? (g.leaf && g.leaf.view?.contentEl?.isConnected ? g.leaf : app.workspace.getLeaf(false));
			await target.openFile(app.vault.getAbstractFileByPath(filePath), { active: true });
			app.workspace.setActiveLeaf(target, { focus: true });
			g.leaf = target;
			await g.settle(600);
			return target.view.file?.path ?? null;
		},
		view() { return g.leaf.view; },
		cm() { return g.view().editor.cm; },
		content() { return g.view().contentEl; },
		root() { return g.content().querySelector(':scope > .lt-root'); },
		pane(side) { return g.content().querySelector('.lt-pane-' + side); },
		scroller(side) { return g.content().querySelector('.lt-pane-' + side + ' .lt-pane-scroller'); },
		rail(side) { return g.content().querySelector('.lt-pane-' + side + ' .lt-pane-rail'); },
		async toggle() { app.commands.executeCommandById('${PLUGIN_ID}:toggle'); await g.settle(900); },
		async on() { if (!g.root()) await g.toggle(); },
		async off() { if (g.plugin().manager?.isEnabled?.(g.leaf)) await g.toggle(); },
		controller() { return g.plugin().manager?.controllers?.get(g.leaf) ?? null; },
		rect(el) { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; },
		// The sync modes of this run's tab, not the first enabled tab's.
		sync() { return g.controller()?.frameStats?.()?.sync ?? null; },
		// The first card shown under the pane's top edge and its offset from it, from the painted card
		// positions. Card heights are measured again after a pane unfolds, so the same view can have
		// another scrollTop.
		firstCard(side) {
			const scroller = g.scroller(side);
			if (!scroller) return null;
			const view = scroller.getBoundingClientRect();
			const first = [...scroller.querySelectorAll('.lt-card')].map((el) => ({ el, r: el.getBoundingClientRect() }))
				.filter(({ r }) => r.height > 0 && r.bottom > view.top && r.top < view.bottom)
				.sort((a, b) => a.r.top - b.r.top)[0];
			return first ? { key: first.el.dataset.key, offset: Math.round(first.r.top - view.top) } : null;
		},
		railCount(side) { return Number.parseInt(g.rail(side)?.querySelector('.lt-pane-rail-count')?.textContent ?? '', 10); },
		// The count a side's rail should show for the current model (cards, title group and overflow).
		modelCount(side) {
			const model = g.controller()?.tab?.model?.snapshot?.()?.[side];
			return model ? model.cards.length + (side === 'left' ? model.hiddenTitleCount : 0) + model.overflow : null;
		},
		backlinksInDocument() { return Boolean(app.internalPlugins.getPluginById('backlink')?.instance?.options?.backlinkInDocument); },
		// The line under the top edge of the center scroller (what the user sees first).
		firstLine() {
			const view = g.view();
			if (view.getMode() === 'preview') return Math.round(view.previewMode.getScroll());
			const cm = g.cm();
			const r = cm.scrollDOM.getBoundingClientRect();
			const pos = cm.posAtCoords({ x: r.left + r.width / 2, y: r.top + 4 }, false);
			return cm.state.doc.lineAt(pos).number;
		},
		fit() {
			const c = g.content();
			const style = getComputedStyle(c);
			const px = (name) => parseFloat(style.getPropertyValue(name)) || 0;
			const root = g.root();
			const scroller = g.view().getMode() === 'preview' ? null : g.cm().scrollDOM;
			return {
				inner: innerWidth,
				content: c.clientWidth,
				mounted: Boolean(root),
				left: px('--lt-left-w'), right: px('--lt-right-w'),
				orig: px('--lt-orig-pl') + px('--lt-orig-pr'),
				rail: { left: Boolean(g.pane('left')?.classList.contains('is-rail')), right: Boolean(g.pane('right')?.classList.contains('is-rail')) },
				center: scroller ? scroller.getBoundingClientRect().width : null,
				edges: g.edgeSides(),
				observers: g.stats()?.observers ?? null,
			};
		},
		// Edge count per side from the frame's last edge specs (private, test code).
		edgeSides() {
			const specs = g.controller()?.tab?.frame?.edges ?? [];
			const out = { left: 0, right: 0 };
			for (const spec of specs) out[JSON.parse(spec.key)[0]]++;
			return out;
		},
		// Card-end points of the edges, read from the painted SVG paths (the frame's specs only name
		// them). The SVG covers the root one to one (styles.css .lt-edges, frame viewBox).
		headCenters(side) {
			const frame = g.controller()?.tab?.frame;
			const specs = frame?.edges;
			const root = g.root();
			const svg = root?.querySelector(':scope > .lt-edges');
			if (!specs || !root || !svg) return [];
			const rr = root.getBoundingClientRect();
			const painted = frame.layer?.paths;
			const parsed = specs.map((spec) => { const [s, key, id] = JSON.parse(spec.key); return { side: s, key, id, spec, cls: spec.cls }; })
				.filter((p) => !side || p.side === side);
			return parsed.map((p) => {
				const path = painted?.get(p.spec.key)?.path ?? null;
				const d = path && path.parentNode === svg ? path.getAttribute('d') : null;
				// The plugin hides curves on the layer (opacity is not inherited), so the SVG is checked too.
				const visible = (el) => { const style = getComputedStyle(el); return style.visibility === 'visible' && style.display !== 'none' && parseFloat(style.opacity) > 0; };
				const shown = path !== null && visible(path) && visible(svg);
				const row = { side: p.side, key: p.key, cls: p.cls, painted: shown && d !== null && d === p.spec.d, endY: null, headCenter: null, offset: null };
				if (d === null) return row;
				const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
				const a = { x: nums[0] + rr.left, y: nums[1] + rr.top };
				const b = { x: nums[nums.length - 2] + rr.left, y: nums[nums.length - 1] + rr.top };
				const end = p.side === 'right' ? (a.x > b.x ? a : b) : (a.x < b.x ? a : b);
				const el = [...g.content().querySelectorAll('.lt-pane-' + p.side + ' .lt-card')].find((e) => e.dataset.key === p.key);
				const h = el?.querySelector('.lt-card-head')?.getBoundingClientRect();
				// Endpoints are spread 4px apart over all probed anchors of a card, in probe order
				// (edgeGeometry spreadOffsets); the edge cap can draw fewer of them.
				const probes = frame.panes?.[p.side]?.probes?.get(p.key) ?? [];
				const index = probes.findIndex((probe) => probe.id === p.id);
				row.offset = index < 0 ? null : (index - (probes.length - 1) / 2) * 4;
				row.endY = end.y;
				row.headCenter = h ? (h.top + h.bottom) / 2 : null;
				return row;
			});
		},
		headMisses(rows) {
			return g.fullRows(rows).filter((r) => !r.painted || r.headCenter === null || r.offset === null || Math.abs(r.endY - r.headCenter - r.offset) > 1.5);
		},
		// Edge specs carry their drawing mode as cls; only 'full' edges end on a visible card head.
		fullRows(rows) { return rows.filter((r) => r.cls === 'full'); },
		// Visible cards of a pane that overlap the next card by more than 1px.
		overlaps(side) {
			const scroller = g.scroller(side);
			if (!scroller) return null;
			const view = scroller.getBoundingClientRect();
			const rects = [...scroller.querySelectorAll('.lt-card')].map((el) => el.getBoundingClientRect())
				.filter((r) => r.bottom > view.top && r.top < view.bottom).sort((a, b) => a.top - b.top);
			let count = 0;
			for (let i = 1; i < rects.length; i++) if (rects[i].top < rects[i - 1].bottom - 1) count++;
			return { visible: rects.length, overlaps: count };
		},
		// Visible cards of a pane with their offset from the pane top, height and written position,
		// reported for a frame that fails.
		cardRows(side) {
			const scroller = g.scroller(side);
			if (!scroller) return null;
			const view = scroller.getBoundingClientRect();
			return [...scroller.querySelectorAll('.lt-card')].map((el) => ({ el, r: el.getBoundingClientRect() }))
				.filter(({ r }) => r.bottom > view.top && r.top < view.bottom).sort((a, b) => a.r.top - b.r.top)
				.map(({ el, r }) => [el.dataset.key.slice(-16), Math.round(r.top - view.top), Math.round(r.height), el.style.translate]);
		},
		notices(match) {
			return [...document.querySelectorAll('.notice')].filter((n) => match.some((m) => n.textContent.includes(m))).length;
		},
		ghosts() { return g.root()?.querySelectorAll('.lt-ghost-layer > *').length ?? 0; },
		// Card ghosts, without the curtain over the center.
		cardGhosts() { return [...(g.root()?.querySelectorAll('.lt-ghost-layer > .lt-ghost') ?? [])]; },
		// Watches frames after an unfold trigger and judges each frame on what it paints. The card
		// observers report after a paint; the content they start arrives in a task between frames and
		// asks for a plugin frame, which relays the cards out before the next paint. A rAF this loop
		// registered a frame earlier runs ahead of that plugin frame and would see the cards grown but
		// not moved yet. So each frame is sampled at the same frame time in this loop's rAF, right
		// after the scheduler's write phase, in a ResizeObserver callback on the cards (border box,
		// cards added since observed too), and last in a ResizeObserver callback on a sentinel this
		// loop resizes every frame: that one runs after every rAF callback of the frame and its
		// layout, before the paint, so a later callback that moves a card or inserts one is seen. Its
		// observer is made again in each loop frame, so its first pass runs after those of observers
		// made earlier (the panes' own, made when they unfold); one made later in the same frame, or
		// a deeper pass, can still run after it. A
		// frame is judged on the last of its samples. The first frame without is-rail/is-unfolding is
		// what the user first saw; the pane is published by its third write at the latest
		// (triptychFrame unfoldWrites), so by frame 2.
		async watchUnfold(side, trigger) {
			const pane = g.pane(side);
			const open = () => !pane.classList.contains('is-rail') && !pane.classList.contains('is-unfolding');
			const sample = () => {
				observeCards();
				const rows = g.headCenters(side);
				const frame = { open: open(), overlap: g.overlaps(side), full: g.fullRows(rows).length, misses: g.headMisses(rows).length };
				if (frame.overlap?.overlaps > 0) Object.assign(frame, { scrollTop: Math.round(g.scroller(side).scrollTop), cards: g.cardRows(side) });
				return frame;
			};
			const scheduler = g.plugin().manager.scheduler;
			const run = scheduler.run;
			let order = 0;
			// The last sample of each source in a frame, by frame time.
			const written = new Map();
			const resized = new Map();
			const ended = new Map();
			const observer = new ResizeObserver(() => resized.set(document.timeline.currentTime, { order: ++order, frame: sample() }));
			const observed = new WeakSet();
			function observeCards() {
				for (const card of g.scroller(side)?.querySelectorAll('.lt-card') ?? []) {
					if (!observed.has(card)) { observed.add(card); observer.observe(card, { box: 'border-box' }); }
				}
			}
			const sentinel = document.body.createDiv();
			Object.assign(sentinel.style, { position: 'fixed', left: '-8px', top: '0', width: '1px', height: '1px', visibility: 'hidden', pointerEvents: 'none' });
			let end = null;
			const watchEnd = () => {
				end?.disconnect();
				end = new ResizeObserver(() => ended.set(document.timeline.currentTime, { order: ++order, frame: sample() }));
				end.observe(sentinel);
			};
			let flip = false;
			const resizeSentinel = () => { flip = !flip; sentinel.style.width = flip ? '2px' : '1px'; };
			scheduler.run = function (...args) {
				run.apply(this, args);
				written.set(document.timeline.currentTime, { order: ++order, frame: sample() });
			};
			const sampled = [];
			try {
				observeCards();
				watchEnd();
				trigger();
				for (let i = 0; i < 32; i++) {
					await raf();
					watchEnd();
					resizeSentinel();
					sampled.push({ time: document.timeline.currentTime, order: ++order, frame: sample() });
				}
				await raf();
			} finally {
				delete scheduler.run;
				observer.disconnect();
				end?.disconnect();
				sentinel.remove();
			}
			const painted = sampled.map(({ time, order: loopOrder, frame }) => {
				const candidates = [{ source: 'loop', order: loopOrder, frame }];
				if (written.has(time)) candidates.push({ source: 'plugin', ...written.get(time) });
				if (resized.has(time)) candidates.push({ source: 'resize', ...resized.get(time) });
				if (ended.has(time)) candidates.push({ source: 'end', ...ended.get(time) });
				const last = candidates.reduce((a, b) => (b.order > a.order ? b : a));
				const superseded = last.source !== 'loop' && frame.overlap?.overlaps > 0 && !(last.frame.overlap?.overlaps > 0);
				return { ...last.frame, source: last.source, ended: ended.has(time), loopAhead: superseded };
			});
			const at = painted.findIndex((frame) => frame.open);
			// Loop frames without a sentinel sample, by index (the judged ones must have it).
			const unended = painted.map((frame, index) => (frame.ended ? -1 : index)).filter((index) => index >= 0);
			const out = { frames: painted.length, pluginFrames: written.size, resizeFrames: resized.size, endFrames: ended.size, unended, restored: scheduler.run === run && !sentinel.isConnected, published: null, following: [] };
			if (at >= 0 && at < 12) {
				out.published = { frame: at, ...painted[at] };
				out.following = painted.slice(at + 1, at + 21);
				// Loop samples that saw an overlap a later sample of their frame no longer had.
				out.aheadOverlaps = painted.slice(at, at + 21).filter((frame) => frame.loopAhead).length;
			}
			await g.settle(400);
			const rows = g.headCenters(side);
			out.settled = { overlap: g.overlaps(side), full: g.fullRows(rows).length, misses: g.headMisses(rows).length };
			return out;
		},
	};
	window.__ltGate5 = g;
	// One pair of error collectors: a run first removes the pair a previous run left.
	for (const [type, fn] of window.__ltErrorHandlers5 ?? []) window.removeEventListener(type, fn);
	window.__ltErrors5 = [];
	window.__ltErrorHandlers5 = [['error', (e) => window.__ltErrors5.push(String(e.message))],
		['unhandledrejection', (e) => window.__ltErrors5.push(String(e.reason))]];
	for (const [type, fn] of window.__ltErrorHandlers5) window.addEventListener(type, fn);
	return true;
})()`);

const NARROW = ['너무 좁', 'too narrow'];
const PROBE_LINK = ' [[Fold Probe Target]]';
// The tabs and sidebars as found: the end closes the tabs this run opened (popouts included) and
// puts back the sidebars and the triptych state of the tabs that were there.
const start = await run(String.raw`
	const leaves = [];
	app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
	g.startLeaves = leaves;
	g.startEnabled = leaves.filter((leaf) => g.plugin().manager?.isEnabled?.(leaf));
	g.startActive = app.workspace.getMostRecentLeaf();
	const probe = (await app.vault.read(app.vault.getAbstractFileByPath('notes/Long Note.md'))).includes(${JSON.stringify(PROBE_LINK)});
	return { size: g.win().getSize(), saved: await g.plugin().loadData(), theme: app.vault.getConfig('theme') ?? 'system', inDocument: g.backlinksInDocument(),
		sidebars: { left: app.workspace.leftSplit.collapsed, right: app.workspace.rightSplit.collapsed }, leaves: leaves.length, enabled: g.startEnabled.length, probe };`);
const originalSize = start.size;
const originalSettings = { leftWidth: start.saved?.leftWidth ?? 300, rightWidth: start.saved?.rightWidth ?? 300, animationMs: start.saved?.animationMs ?? 420 };
info('start', { size: originalSize, settings: originalSettings, theme: start.theme, inDocument: start.inDocument, sidebars: start.sidebars, leaves: start.leaves, enabled: start.enabled });
// The probe link is this run's own edit; one already in the note (an earlier run) would be removed
// with it, so the run stops before changing anything.
if (start.probe) throw new Error('notes/Long Note.md already holds the probe link: rebuild the vault with make-vault.mjs');

const fitOk = (f, kind) => {
	if (!f.mounted) return kind === 'none';
	const centerContent = f.content - f.orig - f.left - f.right;
	const base = centerContent >= MIN_CENTER - 0.5 && (f.center === null || Math.abs(f.center - centerContent) <= 2);
	if (kind === 'full') return base && f.left === 300 && f.right === 300 && !f.rail.left && !f.rail.right;
	if (kind === 'shrunk') return base && f.left >= 200 && f.left < 300 && f.right >= 200 && f.right < 300 && !f.rail.left && !f.rail.right;
	if (kind === 'single') return base && (f.rail.left !== f.rail.right) && (f.rail.left ? f.left === RAIL && f.right >= 200 : f.right === RAIL && f.left >= 200);
	return false;
};

try {
	// Tabs found with the triptych on are turned off for the run (their counts and sync state would
	// mix into the checks) and turned on again at the end.
	await run(`for (const leaf of g.startEnabled) g.plugin().manager.toggle(leaf); await g.settle(400); return true`);
	await run(`await g.plugin().saveSettings({ leftWidth: 300, rightWidth: 300 }); return true`);
	// A new tab gets a new controller, whose narrow-width notice has not been shown yet.
	info('open-long', await run(`return await g.open('notes/Long Note.md', app.workspace.getLeaf('tab'))`));
	await run('await g.off(); await g.setWidth(' + WIDTH.full + '); g.cm().scrollDOM.scrollTop = 1800; await g.settle(300); await g.on(); return true');

	// 1. Fit states while the window narrows and widens again; the first visible line stays where it
	// was before the first step (a fixed baseline, so small drifts cannot add up), also with no panes.
	const steps = [['full', WIDTH.full], ['shrunk', WIDTH.shrunk], ['single', WIDTH.single], ['none', WIDTH.none], ['single', WIDTH.single], ['shrunk', WIDTH.shrunk], ['full', WIDTH.full]];
	const line = await run('return g.firstLine()');
	let notices = await run(`return g.notices(${JSON.stringify(NARROW)})`);
	const observers = {};
	for (const [kind, width] of steps) {
		const f = await run(`await g.setWidth(${width}); return { ...g.fit(), line: g.firstLine() }`);
		record(`fit-${kind}-${width}`, fitOk(f, kind), f);
		record(`fit-line-kept-${kind}-${width}`, Math.abs(f.line - line) <= 1, { before: line, after: f.line });
		if (f.mounted) observers[kind] = f.observers;
		// A notice stays about five seconds, so count it at the step that should raise it.
		const shown = await run(`return g.notices(${JSON.stringify(NARROW)})`);
		if (kind === 'none') record('fit-none-notice', shown - notices === 1, { before: notices, after: shown });
		else if (shown > notices) record(`fit-no-notice-${kind}-${width}`, false, { before: notices, after: shown });
		notices = shown;
		if (kind === 'single') await shot('single');
		if (kind !== 'none' && kind !== 'single') record(`fit-edges-${kind}-${width}`, f.edges.left + f.edges.right > 0, f.edges);
		if (kind === 'single') record('fit-single-no-rail-edges', (f.rail.left ? f.edges.left : f.edges.right) === 0 && (f.rail.left ? f.edges.right : f.edges.left) > 0, f.edges);
	}
	record('fit-observers-fold', observers.single < observers.full && observers.full === observers.shrunk, observers);
	// 1b. The same deep in the note, where the editor estimates most line heights: a fit written after
	// the editor measured the unfitted width drifts the first line by several lines.
	const deep = await run(`await g.setWidth(${WIDTH.shrunk}); g.cm().scrollDOM.scrollTop = 7000; await g.settle(500); return g.firstLine()`);
	for (const [index, width] of [WIDTH.single, WIDTH.shrunk, WIDTH.full, WIDTH.none, WIDTH.shrunk].entries()) {
		const after = await run(`await g.setWidth(${width}); return g.firstLine()`);
		record(`fit-deep-line-kept-${index + 1}-${width}`, Math.abs(after - deep) <= 1, { before: deep, after });
	}

	// 1c. Turning on in a window that is already single: one rail with its count, and no notice.
	// The tab above has shown its notice already (one per controller), so this runs in a new tab.
	const fresh = await run(String.raw`
		await g.off();
		await g.setWidth(${WIDTH.single});
		const notices = g.notices(${JSON.stringify(NARROW)});
		await g.open('notes/Long Note.md', app.workspace.getLeaf('tab'));
		const unwarned = g.controller()?.warned !== true;
		await g.on();
		await g.settle(500);
		const f = g.fit();
		const railSide = f.rail.left ? 'left' : 'right';
		return { ...f, unwarned, railSide, railCount: g.railCount(railSide), modelCount: g.modelCount(railSide), notices: g.notices(${JSON.stringify(NARROW)}) - notices };`);
	record('fit-start-single', fresh.unwarned && fitOk(fresh, 'single') && fresh.railCount === fresh.modelCount && fresh.notices === 0, fresh);

	// 2. Asymmetric widths keep the center at 420px or more.
	await run(`await g.plugin().saveSettings({ leftWidth: 230, rightWidth: 410 }); await g.settle(400); return true`);
	for (const width of [1100, 900, 760]) {
		const f = await run(`await g.setWidth(${width}); return g.fit()`);
		const center = f.content - f.orig - f.left - f.right;
		record(`fit-asym-${width}`, f.mounted && center >= MIN_CENTER - 0.5 && (f.center === null || Math.abs(f.center - center) <= 2) && f.left <= 230 && f.right <= 410, f);
	}
	await run(`await g.plugin().saveSettings({ leftWidth: 300, rightWidth: 300 }); await g.settle(400); return true`);

	// 3. Rail switching by pointer, then by keyboard (focus goes into the unfolded pane).
	await run(`await g.setWidth(${WIDTH.single}); g.cm().scrollDOM.scrollTop = 0; await g.settle(400); return true`);
	const railSide = await run(`return g.fit().rail.left ? 'left' : 'right'`);
	const openSide = railSide === 'left' ? 'right' : 'left';
	record('rail-default-right', railSide === 'right', { railSide });
	const railRect = await run(`return g.rect(g.rail('${railSide}'))`);
	await client.click(Math.round(railRect.left + railRect.width / 2), Math.round(railRect.top + railRect.height / 2));
	const swapped = await run(`await g.settle(500); const rows = g.headCenters('${railSide}'); return { fit: g.fit(), full: g.fullRows(rows).length, misses: g.headMisses(rows).length }`);
	record('rail-click-swaps', swapped.fit.rail[openSide] && !swapped.fit.rail[railSide], swapped.fit.rail);
	record('rail-click-heads', swapped.full > 0 && swapped.misses === 0, { full: swapped.full, misses: swapped.misses });
	await run(`g.rail('${openSide}').focus(); return true`);
	await client.key('Enter');
	const keyed = await run(`await g.settle(500); const a = document.activeElement; return { rail: g.fit().rail, inPane: Boolean(a?.closest('.lt-pane-${openSide}')), card: Boolean(a?.closest('.lt-card')), tag: a?.className ?? null }`);
	record('rail-keyboard-focus', keyed.rail[railSide] && keyed.inPane && keyed.card, keyed);

	// 4. Unfolding after a long center scroll: the first painted frame has no overlapping cards and
	// at least one edge on its head; so does the frame after the observers report.
	const pre = await run(`g.cm().scrollDOM.scrollTop = 6000; await g.settle(500); return g.fit().rail`);
	const foldedSide = pre.left ? 'left' : 'right';
	const unfold = await run(`const rail = g.rail('${foldedSide}'); return await g.watchUnfold('${foldedSide}', () => rail.click())`);
	const clean = (frame) => frame !== null && frame.overlap?.visible > 0 && frame.overlap.overlaps === 0 && frame.full > 0 && frame.misses === 0;
	// Each judged frame must have its sentinel sample, taken after all of the frame's callbacks (a card
	// first observed in it may report after it, later still).
	const lastSample = (frame) => frame?.ended === true;
	record('unfold-published', clean(unfold.published) && lastSample(unfold.published) && unfold.published.frame <= 2, unfold.published);
	const bad = unfold.following.map((frame, index) => ({ index, ...frame })).filter((frame) => !clean(frame) || !lastSample(frame));
	record('unfold-following-frames', unfold.restored && unfold.following.length === 20 && bad.length === 0,
		{ frames: unfold.following.length, pluginFrames: unfold.pluginFrames, resizeFrames: unfold.resizeFrames, endFrames: unfold.endFrames, unended: unfold.unended, published: unfold.published?.frame, aheadOverlaps: unfold.aheadOverlaps, restored: unfold.restored, bad: bad.slice(0, 3) });
	record('unfold-settled-heads', clean(unfold.settled), unfold.settled);

	// 5. Sync state across folding: locked-off and detached keep their own position, attached follows.
	const sync = await run(String.raw`
		const right = () => g.scroller('right');
		const out = {};
		await g.setWidth(${WIDTH.shrunk});
		// Locked-off: lock the right pane, scroll it, fold it, scroll the center, unfold.
		g.pane('right').querySelector('.lt-sync-toggle').click();
		await g.settle(300);
		right().scrollTop = 900; await g.settle(300);
		out.lockedBefore = { mode: g.sync()?.right, top: right().scrollTop, card: g.firstCard('right') };
		await g.setWidth(${WIDTH.single});
		if (!g.fit().rail.right) { g.rail(g.fit().rail.left ? 'left' : 'right').click(); await g.settle(300); }
		out.lockedFolded = g.fit().rail.right;
		g.cm().scrollDOM.scrollTop += 1500; await g.settle(300);
		await g.setWidth(${WIDTH.shrunk});
		out.lockedAfter = { mode: g.sync()?.right, top: right().scrollTop, card: g.firstCard('right') };
		g.pane('right').querySelector('.lt-sync-toggle').click();
		await g.settle(400);
		out.attachedAgain = g.sync()?.right;
		return out;`);
	const sameCard = (a, b) => a !== null && b?.key === a.key && Math.abs(b.offset - a.offset) <= 2;
	record('sync-locked-kept', sync.lockedFolded && sync.lockedBefore.mode === 'locked-off' && sync.lockedAfter.mode === 'locked-off' && sameCard(sync.lockedBefore.card, sync.lockedAfter.card), sync);
	const wheelRect = await run(`return g.rect(g.scroller('right'))`);
	await client.wheel(Math.round(wheelRect.left + wheelRect.width / 2), Math.round(wheelRect.top + wheelRect.height / 2), 400);
	const detached = await run(String.raw`
		await g.settle(300);
		const right = g.scroller('right');
		const before = { mode: g.sync()?.right, top: right.scrollTop, card: g.firstCard('right') };
		await g.setWidth(${WIDTH.single});
		if (!g.fit().rail.right) { g.rail(g.fit().rail.left ? 'left' : 'right').click(); await g.settle(300); }
		const folded = g.fit().rail.right;
		// A plugin scroll of the center does not reattach a detached pane, folded or not.
		g.cm().scrollDOM.scrollTop += 900; await g.settle(300);
		await g.setWidth(${WIDTH.shrunk});
		return { before, folded, after: { mode: g.sync()?.right, top: g.scroller('right').scrollTop, card: g.firstCard('right') } };`);
	record('sync-detached-kept', detached.folded && detached.before.mode === 'detached' && detached.after.mode === 'detached' && sameCard(detached.before.card, detached.after.card), detached);
	const attached = await run(String.raw`
		app.commands.executeCommandById('${PLUGIN_ID}:resync');
		await g.settle(500);
		const before = g.scroller('right').scrollTop;
		await g.setWidth(${WIDTH.single});
		if (!g.fit().rail.right) { g.rail(g.fit().rail.left ? 'left' : 'right').click(); await g.settle(300); }
		const folded = g.fit().rail.right;
		g.cm().scrollDOM.scrollTop += 1200;
		await g.settle(300);
		await g.setWidth(${WIDTH.shrunk});
		const rows = g.headCenters('right');
		return { mode: g.sync()?.right, folded, before, after: g.scroller('right').scrollTop, full: g.fullRows(rows).length, misses: g.headMisses(rows).length };`);
	// The center went down, so an attached pane goes down too.
	record('sync-attached-follows', attached.folded && attached.mode === 'attached' && attached.after - attached.before > 20 && attached.full > 0 && attached.misses === 0, attached);

	// 6. An outlink added while the right pane is folded appears, placed, after unfolding.
	const added = await run(String.raw`
		await g.setWidth(${WIDTH.single});
		const fit = g.fit();
		if (!fit.rail.right) { g.rail('left').click(); await g.settle(400); }
		const cm = g.cm();
		const r = cm.scrollDOM.getBoundingClientRect();
		const pos = cm.posAtCoords({ x: r.left + 40, y: r.top + r.height / 2 }, false);
		const line = cm.state.doc.lineAt(pos);
		const insert = ${JSON.stringify(PROBE_LINK)};
		const railBefore = g.railCount('right');
		cm.dispatch({ changes: { from: line.to, insert } });
		const out = { railBefore };
		try {
			await g.settle(900);
			out.railAfter = g.railCount('right');
			await g.setWidth(${WIDTH.shrunk});
			await g.settle(400);
			const card = [...g.pane('right').querySelectorAll('.lt-card')].find((el) => el.querySelector('.lt-card-title')?.textContent === 'Fold Probe Target');
			const rows = g.headCenters('right').filter((row) => row.key === card?.dataset.key);
			Object.assign(out, { card: Boolean(card), full: g.fullRows(rows).length, misses: g.headMisses(rows).length });
		} finally {
			const at = cm.state.doc.toString().indexOf(insert);
			if (at >= 0) cm.dispatch({ changes: { from: at, to: at + insert.length } });
			await g.settle(600);
		}
		out.reverted = !cm.state.doc.toString().includes('Fold Probe Target');
		return out;`);
	record('folded-added-card', added.railAfter === added.railBefore + 1 && added.card && added.full > 0 && added.misses === 0 && added.reverted, added);

	// 7. A width change during a card transition still arrives at the destination.
	const clickTarget = await run(String.raw`
		await g.plugin().saveSettings({ animationMs: 420 });
		g.cm().scrollDOM.scrollTop = 0; await g.settle(400);
		const card = [...g.pane('right').querySelectorAll('.lt-card:not([aria-disabled="true"])')].find((el) => {
			const r = el.getBoundingClientRect(); const s = g.scroller('right').getBoundingClientRect();
			return r.top > s.top + 4 && r.bottom < s.bottom - 4;
		});
		if (!card) return null;
		const h = card.querySelector('.lt-card-head').getBoundingClientRect();
		const model = g.controller().tab.model.snapshot().right.cards.find((c) => c.key === card.dataset.key);
		return { x: h.left + 20, y: (h.top + h.bottom) / 2, title: card.querySelector('.lt-card-title').textContent, destination: model?.target?.path ?? null };`);
	if (clickTarget) {
		// A fit change finishes a running transition at once: the live run's first call
		// is finish (not its cleanup's), soon after the resize, and the ghosts go soon after that.
		// Ghosts on screen before show the motion was not skipped (reduced motion or a zero length).
		const clickedAt = await run(`return { at: performance.now(), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, ms: g.plugin().currentSettings?.animationMs ?? null }`);
		await client.click(Math.round(clickTarget.x), Math.round(clickTarget.y));
		await sleep(60);
		// The fit change should finish the run's motion (finish) and let it arrive, not cancel it: the
		// run instance records the calls. The visual end (no card ghost or curtain left) is timed; the
		// input lock may last longer while the destination loads and places its cards.
		const during = await run(String.raw`
			const motion = g.controller()?.motion ?? null;
			g.runCalls = [];
			g.runCallTimes = [];
			for (const name of ['finish', 'cancel']) {
				const own = motion?.[name]?.bind(motion);
				// The run's cleanup also calls finish(); 'ended' tells that call from the width change's.
				if (own) motion[name] = () => { g.runCalls.push(motion.ended ? name + ':ended' : name); g.runCallTimes.push(performance.now()); return own(); };
			}
			// A card transition run is the motion with the note it left (names may be minified).
			const out = { run: motion !== null && 'origin' in motion, running: g.root()?.classList.contains('is-transitioning') ?? false, ghosts: g.cardGhosts().length, resizedAt: performance.now() };
			const [, height] = g.win().getSize();
			g.win().setSize(${WIDTH.single}, height);
			for (let i = 0; i < 240 && g.ghosts() > 0; i++) await g.raf();
			out.visualEndedAt = performance.now();
			for (let i = 0; i < 240 && (g.root()?.classList.contains('is-transitioning') ?? false); i++) await g.raf();
			out.endedAt = performance.now();
			const f = g.fit();
			out.single = f.mounted && f.rail.left !== f.rail.right;
			return out;`);
		const arrived = await run(String.raw`
			await g.settle(500);
			const f = g.fit();
			return { calls: g.runCalls, callTimes: g.runCallTimes, path: g.view().file?.path, single: f.mounted && f.rail.left !== f.rail.right, transitioning: g.root()?.classList.contains('is-transitioning') ?? null, ghosts: g.ghosts(), inert: ['left', 'right'].some((s) => g.pane(s)?.hasAttribute('inert')) };`);
		const pre = !clickedAt.reduced && clickedAt.ms === 420 && during.run && during.running && during.ghosts > 0;
		const finished = arrived.calls[0] === 'finish' && !arrived.calls.some((call) => call.startsWith('cancel'));
		const finishAt = arrived.callTimes?.[0] ?? NaN;
		const finishFromResize = finishAt - during.resizedAt;
		const visualFromFinish = during.visualEndedAt - finishAt;
		const timely = finishFromResize >= 0 && finishFromResize <= 250 && visualFromFinish >= 0 && visualFromFinish <= 100;
		record('transition-width-change-arrives', pre && finished && timely && during.single && arrived.single && clickTarget.destination !== null && arrived.path === clickTarget.destination && !arrived.transitioning && arrived.ghosts === 0 && !arrived.inert,
			{ ...arrived, during, motion: clickedAt, finishFromResize: Math.round(finishFromResize), visualFromFinish: Math.round(visualFromFinish), visualFor: Math.round(during.visualEndedAt - clickedAt.at), lockFor: Math.round(during.endedAt - clickedAt.at), target: clickTarget.title, destination: clickTarget.destination });
	} else {
		record('transition-width-change-arrives', false, { reason: 'no visible resolved right card' });
	}

	// 8. A transition in the single state: the folded side gets no ghost and its count updates.
	await run(`await g.open('notes/Long Note.md'); await g.setWidth(${WIDTH.single}); await g.settle(400); return true`);
	const single = await run(String.raw`
		const fit = g.fit();
		const open = fit.rail.left ? 'right' : 'left';
		const card = g.pane(open).querySelector('.lt-card:not([aria-disabled="true"]) .lt-card-head');
		if (!card) return { error: 'no card' };
		const key = card.closest('.lt-card').dataset.key;
		const destination = g.controller().tab.model.snapshot()[open].cards.find((c) => c.key === key)?.target?.path ?? null;
		const folded = fit.rail.left ? 'left' : 'right';
		const railBefore = g.railCount(folded);
		card.click();
		// Every frame of the run: ghosts over the folded rail would be drawn for the folded side.
		let foldedGhost = false;
		let ghostFrames = 0;
		for (let i = 0; i < 240; i++) {
			await g.raf();
			const ghosts = g.cardGhosts();
			if (ghosts.length > 0) ghostFrames++;
			const railRect = g.pane(folded)?.getBoundingClientRect();
			if (railRect && ghosts.some((el) => { const r = el.getBoundingClientRect(); return r.right > railRect.left && r.left < railRect.right && r.width > 0; })) foldedGhost = true;
			if (!(g.root()?.classList.contains('is-transitioning') ?? false) && i > 4) break;
		}
		await g.settle(500);
		return { path: g.view().file?.path, destination, foldedGhost, ghostFrames, railBefore, railAfter: g.railCount(folded), railModel: g.modelCount(folded), ghosts: g.ghosts() };`);
	// The destination has another count, so the rail shows the count was written again.
	record('single-transition', single.ghostFrames > 0 && single.railModel !== single.railBefore && single.destination !== null && single.path === single.destination && !single.foldedGhost && single.ghosts === 0 && single.railAfter === single.railModel, single);

	// 9. Position preservation when toggling and when a sidebar opens and closes, in live preview and in source mode.
	for (const source of [false, true]) {
		const kept = await run(String.raw`
			await g.open('notes/Long Note.md');
			await g.setWidth(${WIDTH.full});
			const state = g.leaf.getViewState();
			await g.leaf.setViewState({ ...state, state: { ...state.state, mode: 'source', source: ${source} } });
			await g.settle(600);
			await g.on();
			g.cm().scrollDOM.scrollTop = 2500; await g.settle(500);
			const a = g.firstLine();
			await g.toggle();
			const b = g.firstLine();
			await g.toggle();
			const c = g.firstLine();
			return { a, b, c, source: g.view().getState().source };`);
		record(`toggle-position-${source ? 'source' : 'live'}`, kept.source === source && Math.abs(kept.b - kept.a) <= 1 && Math.abs(kept.c - kept.a) <= 1, kept);
		// A sidebar changes the width over several frames, and Obsidian 1.16 keeps the scroll position itself meanwhile.
		const sidebar = await run(String.raw`
			await g.on();
			const out = [];
			for (const top of [2500, 5200, 8100]) {
				g.cm().scrollDOM.scrollTop = top; await g.settle(400);
				const lines = [g.firstLine()];
				for (const act of ['expand', 'collapse']) { app.workspace.leftSplit[act](); await g.settle(600); lines.push(g.firstLine()); }
				out.push(lines);
			}
			return out;`);
		record(`sidebar-position-${source ? 'source' : 'live'}`, sidebar.every(([before, ...after]) => after.every((line) => Math.abs(line - before) <= 1)), sidebar);
	}
	await run(`const state = g.leaf.getViewState(); await g.leaf.setViewState({ ...state, state: { ...state.state, mode: 'source', source: false } }); await g.settle(500); return true`);

	// 10. Dark theme and in-document backlinks at a narrow width.
	const look = await run(String.raw`
		await g.on();
		await g.setWidth(${WIDTH.single});
		const railSide = g.fit().rail.left ? 'left' : 'right';
		const colors = () => ({ dark: document.body.classList.contains('theme-dark'), pane: getComputedStyle(g.pane(railSide === 'left' ? 'right' : 'left')).backgroundColor, rail: getComputedStyle(g.rail(railSide)).color });
		// The light sample is taken in the light theme whatever the run started in.
		app.changeTheme('moonstone');
		await g.settle(800);
		const light = colors();
		app.changeTheme('obsidian');
		await g.settle(800);
		const dark = colors();
		if (!g.backlinksInDocument()) app.commands.executeCommandById('backlink:toggle-backlinks-in-document');
		await g.settle(800);
		const sd = g.cm().scrollDOM; sd.scrollTop = sd.scrollHeight; await g.settle(800);
		const eb = g.content().querySelector('.embedded-backlinks');
		const ebRect = eb && eb.offsetParent !== null ? g.rect(eb) : null;
		const hits = ['left', 'right'].map((s) => g.rect(g.pane(s))).filter((r) => ebRect && r.left < ebRect.right && r.right > ebRect.left && r.top < ebRect.bottom && r.bottom > ebRect.top).length;
		return { light, dark, ebRect, hits, mounted: Boolean(g.root()) };`);
	await shot('dark-single-backlinks');
	record('dark-theme-narrow', look.dark.dark && !look.light.dark && look.dark.pane !== look.light.pane && look.dark.rail !== look.light.rail, { light: look.light, dark: look.dark });
	record('embedded-backlinks-narrow', look.mounted && look.ebRect !== null && look.hits === 0, { ebRect: look.ebRect, hits: look.hits });
	const restoreLook = `if (g.backlinksInDocument() !== ${start.inDocument}) app.commands.executeCommandById('backlink:toggle-backlinks-in-document'); app.changeTheme(${JSON.stringify(start.theme)}); await g.settle(600); return true`;
	await run(restoreLook);

	// 10b. Closing a tab while its pane focus is pending leaves nothing behind: the request is
	// there when the tab closes, and no later frame moves focus anywhere.
	const closed = await run(String.raw`
		const main = g.leaf;
		const count = () => { const s = g.stats(); return s ? { controllers: s.controllers, mounted: s.mounted, observers: s.observers } : null; };
		const before = count();
		await g.open('notes/Long Note.md', app.workspace.getLeaf('tab'));
		await g.on();
		await g.setWidth(${WIDTH.single});
		const railSide = g.fit().rail.left ? 'left' : 'right';
		g.rail(railSide).focus();
		g.rail(railSide).click();
		const pending = (g.controller()?.tab?.frame?.focusRequest ?? null) !== null;
		const leaf = g.leaf;
		const container = leaf.view.containerEl;
		// The overlay is taken out of the tab when the triptych turns off, so it is held here too.
		const overlay = g.root();
		// A late focus() on a node of the closed tab is ignored by the browser, so the calls are counted:
		// on any node the tab or its overlay held before the close, also one taken out before the overlay.
		const held = new Set([container, ...container.querySelectorAll('*'), ...(overlay ? [overlay, ...overlay.querySelectorAll('*')] : [])]);
		const lateFocus = [];
		const ownFocus = HTMLElement.prototype.focus;
		HTMLElement.prototype.focus = function (...args) {
			if (held.has(this) || container.contains(this) || overlay?.contains(this)) lateFocus.push(this.className);
			return ownFocus.apply(this, args);
		};
		try {
			leaf.detach();
			await g.settle(600);
		} finally {
			HTMLElement.prototype.focus = ownFocus;
		}
		// Obsidian activates another tab; the closed tab's request must not move focus into a pane.
		const active = document.activeElement;
		const out = { before, pending, overlay: overlay !== null, held: held.size, after: count(), lateFocus, focusInClosed: container.contains(active), focusInPane: Boolean(active?.closest('.lt-pane')) };
		g.leaf = main;
		app.workspace.setActiveLeaf(main, { focus: true });
		await g.settle(300);
		return out;`);
	const sameCounts = (a, b) => a !== null && b !== null && a.controllers === b.controllers && a.mounted === b.mounted && a.observers === b.observers;
	record('close-with-pending-focus', closed.pending && closed.overlay && sameCounts(closed.before, closed.after) && closed.lateFocus.length === 0 && !closed.focusInClosed && !closed.focusInPane, closed);

	// 11. A tab in the single state moved to a popout widens to full there; closing cleans up.
	const popout = await run(String.raw`
		await g.setWidth(${WIDTH.single});
		const leaf = g.leaf;
		const before = g.fit();
		app.workspace.moveLeafToPopout(leaf, { size: { width: 800, height: 700 } });
		await g.settle(1500);
		const narrow = g.fit();
		const win = leaf.view.contentEl.win;
		const popWin = require('@electron/remote').BrowserWindow.getAllWindows().find((w) => w.webContents.id !== g.win().webContents.id && w.isVisible());
		popWin?.setSize(1300, 700);
		await g.settle(1200);
		const wide = g.fit();
		const ownWin = win !== window;
		leaf.detach();
		await g.settle(800);
		g.leaf = null;
		return { before: before.rail, narrow: { rail: narrow.rail, content: narrow.content }, wide: { rail: wide.rail, left: wide.left, right: wide.right, content: wide.content }, ownWin, popWin: Boolean(popWin), after: g.stats() };`);
	record('popout-single-then-full', popout.ownWin && popout.popWin && (popout.narrow.rail.left || popout.narrow.rail.right) && !popout.wide.rail.left && !popout.wide.rail.right && popout.wide.left === 300, popout);
	record('popout-closed-clean', popout.after?.mounted === 0 && popout.after?.observers === 0, popout.after);
} finally {
	const errors = await client.evaluate('window.__ltErrors5 ?? []').catch(() => ['unreadable']);
	record('no-page-errors', errors.length === 0, errors.slice(0, 5));
	// Each step runs even when an earlier one fails; any failure fails the run.
	const restore = await run(String.raw`
		const failed = [];
		const step = async (name, body) => { try { await body(); } catch (error) { failed.push(name + ': ' + String(error)); } };
		await step('size', async () => { g.win().setSize(${originalSize[0]}, ${originalSize[1]}); await g.settle(300); });
		await step('tabs', async () => {
			const opened = [];
			app.workspace.iterateAllLeaves((leaf) => { if (!g.startLeaves.includes(leaf)) opened.push(leaf); });
			for (const leaf of opened) leaf.detach();
			await g.settle(600);
			g.leaf = null;
		});
		await step('probe-link', async () => {
			const file = app.vault.getAbstractFileByPath('notes/Long Note.md');
			const probe = ${JSON.stringify(PROBE_LINK)};
			if (!(await app.vault.read(file)).includes(probe)) return;
			await app.vault.process(file, (text) => text.split(probe).join(''));
			throw new Error('the probe link was left in the note and has been removed');
		});
		await step('settings', () => g.plugin().saveSettings(${JSON.stringify(originalSettings)}));
		await step('in-document', async () => { if (g.backlinksInDocument() !== ${start.inDocument}) app.commands.executeCommandById('backlink:toggle-backlinks-in-document'); });
		await step('theme', async () => app.changeTheme(${JSON.stringify(start.theme)}));
		await step('sidebars', async () => {
			for (const [split, collapsed] of [[app.workspace.leftSplit, ${start.sidebars.left}], [app.workspace.rightSplit, ${start.sidebars.right}]]) {
				if (split.collapsed !== collapsed) collapsed ? split.collapse() : split.expand();
			}
		});
		await step('triptych', async () => {
			const manager = g.plugin().manager;
			for (const leaf of g.startLeaves) {
				if (manager.isEnabled(leaf) !== g.startEnabled.includes(leaf)) manager.toggle(leaf);
			}
		});
		await step('active-tab', async () => {
			if (g.startActive && g.startLeaves.includes(g.startActive)) app.workspace.setActiveLeaf(g.startActive, { focus: true });
		});
		await g.settle(400);
		// Reads everything back: a step that ran without an error may still have left another state.
		await step('verify', async () => {
			const leaves = [];
			app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
			const saved = await g.plugin().loadData();
			const diffs = [];
			if (leaves.length !== g.startLeaves.length || leaves.some((leaf) => !g.startLeaves.includes(leaf))) diffs.push('tabs');
			if (g.startLeaves.some((leaf) => g.plugin().manager.isEnabled(leaf) !== g.startEnabled.includes(leaf))) diffs.push('triptych');
			for (const [key, value] of Object.entries(${JSON.stringify(originalSettings)})) if (saved?.[key] !== value) diffs.push('setting ' + key);
			if ((app.vault.getConfig('theme') ?? 'system') !== ${JSON.stringify(start.theme)}) diffs.push('theme');
			if (g.backlinksInDocument() !== ${start.inDocument}) diffs.push('in-document backlinks');
			if (app.workspace.leftSplit.collapsed !== ${start.sidebars.left} || app.workspace.rightSplit.collapsed !== ${start.sidebars.right}) diffs.push('sidebars');
			const [width, height] = g.win().getSize();
			if (Math.abs(width - ${originalSize[0]}) > 2 || Math.abs(height - ${originalSize[1]}) > 2) diffs.push('window size');
			if ((await app.vault.read(app.vault.getAbstractFileByPath('notes/Long Note.md'))).includes(${JSON.stringify(PROBE_LINK)})) diffs.push('probe link');
			if (g.startActive && g.startLeaves.includes(g.startActive) && app.workspace.getMostRecentLeaf() !== g.startActive) diffs.push('active tab');
			if (diffs.length > 0) throw new Error('differs from the start: ' + diffs.join(', '));
		});
		return failed;`).catch((error) => [String(error)]);
	record('restore', restore.length === 0, restore);
}

const failed = checks.filter((c) => c.pass === false);
console.log(`\n${checks.filter((c) => c.pass).length}/${checks.filter((c) => c.pass !== null).length} passed`);
await mkdir(RUNS_DIR, { recursive: true });
const out = path.join(RUNS_DIR, `wp5-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
assertIsolated(out);
await writeFile(out, JSON.stringify({ checks }, null, 2));
await client.close();
process.exitCode = failed.length ? 1 : 0;
