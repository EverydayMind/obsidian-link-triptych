// WP5c GUI gate: curves in reading mode. Opens its own tab and temporary notes under __wp5c/ (only what it
// created is deleted at the end) and checks, per occurrence, that one SVG path joins the rendered element
// of the occurrence's unique alias (found by its text, not through the plugin's pairing) and the head of
// the card named in the fixture, both ends within 2 px (plus the 4 px spread of a card's anchors). Links
// in a closed %% comment and in a footnote definition get no curve while the control links of the same
// note do, and a link after an inline unclosed %% does. Curves follow a reading scroll within two animation
// frames with both panes locked off, each section is recorded once after the plugin is re-enabled,
// curves return without input after vault.modify with the cards unchanged, and switching between two
// notes with the same name and text draws no curve to a section of the other note. Wraps private plugin
// members for counting only (test code). At the end restores the sidebars, the active tab and the
// triptych state of the tabs it found, removes its page listeners and wrappers, and fails the run when
// any of that fails. Saves artifacts/gui/runs/wp5c-check-*.json.
// Usage: node scripts/gui/wp5c-check.mjs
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

const DIR = '__wp5c';
const HUB = `${DIR}/Reading Hub.md`;
const filler = Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1} keeps the reading view scrollable.`).join('\n\n');
const HUB_TEXT = [
	'First lines push the links below the inline title.',
	'',
	'A second plain paragraph.',
	'',
	`Opening links [[${DIR}/Alpha|alpha-one]] and [[${DIR}/Alpha|alpha-two]] in one paragraph.`,
	'',
	`%% hidden [[${DIR}/Bravo|bravo-hidden]] %%`,
	'',
	`Control paragraph with [[${DIR}/Bravo|bravo-shown]] outside the comment.`,
	'',
	'A sentence with a footnote.[^n1]',
	'',
	// Inline, so it renders as text. A line that starts with an unclosed %% comments out the rest of the note.
	'Text with an unclosed %% marker in the middle.',
	'',
	`After the marker comes [[${DIR}/Charlie|charlie-after]] in its own paragraph.`,
	'',
	'## Target Heading',
	'',
	'Body text under the heading.',
	'',
	filler,
	'',
	`[^n1]: The footnote points to [[${DIR}/Delta|delta-foot]].`,
	'',
].join('\n');
// Filler before the link lets the first twin scroll while its link stays in view, so the two notes' links
// sit at different coordinates and an old path cannot pass for a new one.
const twinFiller = (count, from) => Array.from({ length: count }, (_, i) => `Twin filler paragraph ${from + i}.`);
const TWIN_TEXT = [...twinFiller(10, 1), `Twin text with [[${DIR}/Alpha|twin-alpha]].`, ...twinFiller(40, 11)].join('\n\n') + '\n';
const FILES = [
	[`${DIR}/Alpha.md`, '# Alpha\n'],
	[`${DIR}/Bravo.md`, '# Bravo\n'],
	[`${DIR}/Charlie.md`, '# Charlie\n'],
	[`${DIR}/Delta.md`, '# Delta\n'],
	[HUB, HUB_TEXT],
	[`${DIR}/Echo.md`, `See [[${DIR}/Reading Hub#Target Heading|echo-heading]] and [[${DIR}/Reading Hub|echo-title]].\n`],
	[`${DIR}/one/Twin.md`, TWIN_TEXT],
	[`${DIR}/two/Twin.md`, TWIN_TEXT],
];
// Visible outgoing occurrences: alias, card title, curves on that card.
const SHOWN = [['alpha-one', 'Alpha', 2], ['alpha-two', 'Alpha', 2], ['bravo-shown', 'Bravo', 1], ['charlie-after', 'Charlie', 1]];

const client = await connect({ port: await resolvePort() });
const checks = [];
const record = (name, pass, detail) => {
	checks.push({ name, pass: Boolean(pass), detail });
	console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
};
const info = (name, detail) => {
	checks.push({ name, pass: null, detail });
	console.log(`INFO ${name} ${JSON.stringify(detail)}`);
};
// Everything after connecting is inside this try: the connection closes and the run file is written on every path.
try {
const base = await client.evaluate('app.vault.adapter.basePath');
if (!isSamePath(base, VAULT_DIR)) throw new Error('not the isolated vault: ' + base);
await client.focusEmulation();
const visibility = await client.evaluate('document.visibilityState');
if (visibility !== 'visible') throw new Error('isolated window is ' + visibility + ': requestAnimationFrame does not run');

const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate5c; ${body} })()`, { callTimeoutMs: 90000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
await client.evaluate(String.raw`(() => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const near = (a, b, tol) => Math.abs(a - b) <= tol;
	const g = {
		frames, wait, near,
		async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
		plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
		manager() { return g.plugin()?.manager ?? null; },
		controller() { return g.manager()?.controllers?.get(g.leaf) ?? null; },
		async open(filePath) {
			await g.leaf.setViewState({ type: 'markdown', state: { file: filePath, mode: 'preview' }, active: true });
			app.workspace.setActiveLeaf(g.leaf, { focus: true });
			await g.settle(800);
		},
		view() { return g.leaf.view; },
		content() { return g.view().contentEl; },
		root() { return g.content().querySelector(':scope > .lt-root'); },
		scroller() { return g.view().previewMode?.containerEl?.querySelector(':scope > .markdown-preview-view') ?? null; },
		async on() { if (!g.manager()?.isEnabled?.(g.leaf)) { g.manager().toggle(g.leaf); await g.settle(900); } },
		sync() { return g.controller()?.frameStats?.().sync ?? null; },
		// Both ends of every drawn path, in client coordinates.
		paths() {
			const root = g.root();
			if (!root) return [];
			const rr = root.getBoundingClientRect();
			return [...root.querySelectorAll('svg.lt-edges path.lt-edge')].map((p) => {
				const nums = (p.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
				return [{ x: nums[0] + rr.left, y: nums[1] + rr.top }, { x: nums[nums.length - 2] + rr.left, y: nums[nums.length - 1] + rr.top }];
			});
		},
		// Anchor ids of the frame's last edge specs (private, test code).
		specIds() { return (g.controller()?.tab?.frame?.edges ?? []).map((spec) => JSON.parse(spec.key)[2]); },
		occurrenceId(text, original) { const from = text.indexOf(original); return from < 0 ? null : from + ':' + (from + original.length); },
		alias(text) { return [...(g.scroller()?.querySelectorAll('a.internal-link') ?? [])].filter((el) => el.textContent === text); },
		linkEnd(el) {
			const rects = el.getClientRects();
			const box = rects[rects.length - 1];
			return box ? { x: box.right, y: (box.top + box.bottom) / 2 } : null;
		},
		headingEnd(el) {
			const box = el.getBoundingClientRect();
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if (!node.textContent.trim() || node.parentElement.closest('.collapse-indicator')) continue;
				const range = document.createRange();
				range.selectNodeContents(node);
				const first = range.getClientRects()[0];
				return first ? { x: box.left, y: (first.top + first.bottom) / 2 } : null;
			}
			return null;
		},
		titleEnd() {
			const el = g.scroller()?.querySelector('.mod-header .inline-title');
			const box = el?.getBoundingClientRect();
			return box && box.height > 0 ? { x: box.left, y: (box.top + box.bottom) / 2 } : null;
		},
		cards(side, title) {
			return [...g.content().querySelectorAll('.lt-pane-' + side + ' .lt-card')]
				.filter((el) => el.querySelector('.lt-card-title')?.textContent === title);
		},
		// The card end of a curve: the card edge toward the center, at the head centre plus the spread.
		cardEnd(el, side) {
			const box = el.getBoundingClientRect();
			const head = el.querySelector('.lt-card-head').getBoundingClientRect();
			return { x: side === 'right' ? box.left : box.right, y: (head.top + head.bottom) / 2 };
		},
		joined(anchor, cardEls, side, n) {
			if (!anchor) return false;
			const ends = cardEls.map((el) => g.cardEnd(el, side));
			const tolY = 2 + 2 * (n - 1);
			return g.paths().some(([a, b]) => [[a, b], [b, a]].some(([p, q]) => near(p.x, anchor.x, 2) && near(p.y, anchor.y, 2)
				&& ends.some((end) => near(q.x, end.x, 2) && near(q.y, end.y, tolY))));
		},
		endsAt(point) { return Boolean(point) && g.paths().some((ends) => ends.some((p) => near(p.x, point.x, 2) && near(p.y, point.y, 2))); },
		// The section that holds an element, and the file the plugin recorded for it (private, test code).
		owner(el) {
			const sizer = g.scroller()?.querySelector(':scope > .markdown-preview-sizer');
			let section = el;
			while (section && section.parentElement !== sizer) section = section.parentElement;
			return section ? g.manager()?.readingSections?.info(section)?.file ?? null : null;
		},
		// Counters around private members of the current manager; undone in the cleanup.
		wrap(target, key, around) {
			const original = target[key];
			target[key] = around(original.bind(target));
			g.unwrap.push(() => { delete target[key]; if (target[key] !== original) target[key] = original; });
		},
		unwrap: [],
		async recordFrames(ms) {
			const gaps = []; const work = [];
			let last = performance.now();
			let running = true;
			const read = [];
			let count = g.plugin()?.debugStats?.()?.frames ?? 0;
			const tick = (t) => {
				gaps.push(t - last); last = t;
				const stats = g.plugin()?.debugStats?.();
				if (stats?.lastFrame && stats.frames !== count) {
					count = stats.frames;
					work.push(stats.lastFrame.readMs + stats.lastFrame.computeMs + stats.lastFrame.writeMs);
					read.push(stats.lastFrame.readMs);
				}
				if (running) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
			await wait(ms);
			running = false;
			const p = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
			return { frames: gaps.length, workFrames: work.length, gapP95: p(gaps.slice(1), 0.95), workP95: p(work, 0.95), workMax: Math.max(0, ...work), readP95: p(read, 0.95) };
		},
	};
	// A run before this one that did not get to its cleanup leaves its listeners: remove them first.
	const previous = window.__ltGate5c;
	if (previous) {
		window.removeEventListener('error', previous.onError);
		window.removeEventListener('unhandledrejection', previous.onRejection);
		for (const undo of previous.unwrap ?? []) { try { undo(); } catch {} }
	}
	window.__ltGate5c = g;
	window.__ltErrors5c = [];
	g.onError = (e) => window.__ltErrors5c.push(String(e.message));
	g.onRejection = (e) => window.__ltErrors5c.push(String(e.reason));
	window.addEventListener('error', g.onError);
	window.addEventListener('unhandledrejection', g.onRejection);
	g.created = [];
	g.hubModified = null;
	g.disabledByRun = false;
})()`);

const start = await run(String.raw`
	const leaves = [];
	app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
	g.startLeaves = leaves;
	g.startEnabled = leaves.filter((leaf) => g.manager()?.isEnabled?.(leaf));
	g.startActive = app.workspace.getMostRecentLeaf();
	g.startSidebars = { left: app.workspace.leftSplit.collapsed, right: app.workspace.rightSplit.collapsed };
	g.startPlugin = Boolean(g.plugin());
	return { leaves: leaves.length, enabled: g.startEnabled.length, sidebars: g.startSidebars, plugin: g.startPlugin };`);
info('start', start);
if (!start.plugin) throw new Error(`${PLUGIN_ID} is not enabled in the isolated vault: enable it before this check`);

	// 0. Fixture notes: created here, or reused only when an earlier run left exactly the same text.
	const fixture = await run(String.raw`
		const files = ${JSON.stringify(FILES)};
		const reused = [];
		for (const folder of ['${DIR}', '${DIR}/one', '${DIR}/two']) {
			if (!app.vault.getAbstractFileByPath(folder)) g.created.push(await app.vault.createFolder(folder));
		}
		for (const [filePath, text] of files) {
			const existing = app.vault.getAbstractFileByPath(filePath);
			if (!existing) { g.created.push(await app.vault.create(filePath, text)); continue; }
			if ((await app.vault.read(existing)) !== text) throw new Error(filePath + ' exists with other text: remove it first');
			reused.push(filePath);
		}
		const hub = app.vault.getFileByPath('${HUB}');
		for (let i = 0; i < 50; i++) {
			const links = app.metadataCache.getFileCache(hub)?.links?.length ?? 0;
			const back = app.metadataCache.resolvedLinks['${DIR}/Echo.md']?.['${HUB}'] ?? 0;
			const out = Object.keys(app.metadataCache.resolvedLinks['${HUB}'] ?? {}).length;
			if (links >= 6 && back >= 2 && out >= 4) break;
			await g.wait(100);
		}
		const cache = app.metadataCache.getFileCache(hub);
		return { reused, links: (cache?.links ?? []).map((link) => link.displayText), sections: cache?.sections?.length ?? 0 };`);
	info('fixture', fixture);
	record('fixture-cached', ['alpha-one', 'alpha-two', 'bravo-hidden', 'bravo-shown', 'charlie-after', 'delta-foot']
		.every((alias) => fixture.links.includes(alias)), fixture.links);

	await run(String.raw`
		if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
		if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse();
		g.leaf = app.workspace.getLeaf('tab');
		await g.open('${HUB}');
		await g.on();
		await g.settle(600);
		return true;`);

	// 1. Each visible occurrence joins its alias element and its card head; hidden ones have no curve.
	const geometry = async () => run(String.raw`
		const text = await app.vault.read(app.vault.getFileByPath('${HUB}'));
		const shown = ${JSON.stringify(SHOWN)}.map(([alias, title, n]) => {
			const els = g.alias(alias);
			const anchor = els.length === 1 ? g.linkEnd(els[0]) : null;
			const cards = g.cards('right', title);
			return { alias, found: els.length, cards: cards.length, anchor, joined: g.joined(anchor, cards, 'right', n) };
		});
		const ids = g.specIds();
		const hidden = [['bravo-hidden', 'Bravo'], ['delta-foot', 'Delta']].map(([alias, title]) => {
			const id = g.occurrenceId(text, '[[${DIR}/' + title + '|' + alias + ']]');
			const rendered = g.alias(alias).map((el) => g.linkEnd(el));
			return { alias, id, cards: g.cards('right', title).length, spec: ids.includes(id), endsAtRendered: rendered.some((p) => g.endsAt(p)) };
		});
		const heading = g.scroller().querySelector('h2[data-heading="Target Heading"]');
		const echo = g.cards('left', 'Echo');
		const left = {
			cards: echo.length,
			heading: g.joined(heading ? g.headingEnd(heading) : null, echo, 'left', 1),
			title: g.joined(g.titleEnd(), echo, 'left', 1),
		};
		return { shown, hidden, left, sync: g.sync(), syncDisabled: g.root()?.querySelector('.lt-sync-toggle')?.disabled ?? null, paths: g.paths().length };`);
	const top = await geometry();
	record('reading-occurrence-curves', top.shown.every((s) => s.found === 1 && s.cards === 1 && s.joined), top.shown);
	record('reading-hidden-no-curve', top.hidden.every((h) => h.id !== null && h.cards === 1 && !h.spec && !h.endsAtRendered), top.hidden);
	record('reading-left-anchors', top.left.cards === 2 && top.left.heading && top.left.title, top.left);
	record('reading-locked-off', top.sync?.left === 'locked-off' && top.sync?.right === 'locked-off' && top.syncDisabled === true,
		{ sync: top.sync, syncDisabled: top.syncDisabled });

	// 2. A reading scroll: the curve follows within two animation frames (the scroll event and the plugin frame).
	const follow = await run(String.raw`
		const scroller = g.scroller();
		const el = () => g.alias('charlie-after')[0];
		const card = () => g.cards('right', 'Charlie');
		const end = () => { const link = el(); return link ? g.linkEnd(link) : null; };
		const before = end();
		scroller.scrollTop += 60;
		const after = [];
		for (let i = 1; i <= 6; i++) {
			await g.frames(1);
			const anchor = end();
			after.push({ frame: i, joined: g.joined(anchor, card(), 'right', 1), y: anchor?.y });
		}
		const firstJoined = after.find((a) => a.joined)?.frame ?? null;
		return { moved: before && typeof after[0].y === 'number' ? before.y - after[0].y : null, firstJoined, after, sync: g.sync() };`);
	record('reading-scroll-follow', follow.moved > 50 && follow.firstJoined !== null && follow.firstJoined <= 2
		&& follow.sync?.left === 'locked-off' && follow.sync?.right === 'locked-off', follow);

	// 3. Counters over a wheel scroll (INFO): section lookups per frame, invalidations by flag, tabs per
	// frame, post-processor records, and the frame work.
	await run(String.raw`
		const m = g.manager();
		g.counts = { info: 0, records: 0, runs: 0, tabs: [], flags: {} };
		g.wrap(m.readingSections, 'info', (info) => (el) => { g.counts.info++; return info(el); });
		g.wrap(m.readingSections, 'resolve', (resolve) => (p) => { g.counts.records++; return resolve(p); });
		g.wrap(m.scheduler, 'invalidate', (invalidate) => (client, flag) => { g.counts.flags[flag] = (g.counts.flags[flag] ?? 0) + 1; return invalidate(client, flag); });
		g.wrap(m.scheduler, 'run', (runFrame) => (win, dirty) => { g.counts.runs++; g.counts.tabs.push(dirty.size); return runFrame(win, dirty); });
		g.scroller().scrollTop = 0;
		await g.settle(300);
		g.counts = { info: 0, records: 0, runs: 0, tabs: [], flags: {} };
		return true;`);
	const box = await run(`const r = g.scroller().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
	const recording = run('return g.recordFrames(2200)');
	for (let i = 0; i < 12; i++) { await client.wheel(Math.round(box.x), Math.round(box.y), 120); await sleep(70); }
	for (let i = 0; i < 12; i++) { await client.wheel(Math.round(box.x), Math.round(box.y), -120); await sleep(70); }
	const perf = await recording;
	const counts = await run(`return { ...g.counts, tabsMax: Math.max(0, ...g.counts.tabs), tabs: g.counts.tabs.length };`);
	info('reading-scroll-counters', {
		lookupsPerFrame: counts.runs ? +(counts.info / counts.runs).toFixed(1) : null, runs: counts.runs, flags: counts.flags,
		tabsPerFrameMax: counts.tabsMax, records: counts.records, readP95: perf.readP95, workP95: perf.workP95, workMax: perf.workMax, gapP95: perf.gapP95,
	});

	// 4. The bottom of the note: the footnote link is rendered but has no curve.
	const bottom = await run(String.raw`
		g.scroller().scrollTop = g.scroller().scrollHeight;
		await g.settle(500);
		const text = await app.vault.read(app.vault.getFileByPath('${HUB}'));
		const id = g.occurrenceId(text, '[[${DIR}/Delta|delta-foot]]');
		const rendered = g.alias('delta-foot').filter((el) => el.closest('.footnotes'));
		return { rendered: rendered.length, spec: g.specIds().includes(id), endsAt: rendered.some((el) => g.endsAt(g.linkEnd(el))) };`);
	record('reading-footnote-no-curve', bottom.rendered > 0 && !bottom.spec && !bottom.endsAt, bottom);

	// 5. An edit from elsewhere with the cards unchanged: the curves come back without input.
	const modified = await run(String.raw`
		g.scroller().scrollTop = 0;
		await g.settle(300);
		const file = app.vault.getFileByPath('${HUB}');
		g.hubModified = file;
		await app.vault.modify(file, ${JSON.stringify(HUB_TEXT)}.replace('Body text under the heading.', 'Body text edited elsewhere.'));
		const t0 = performance.now();
		let back = null;
		for (let i = 0; i < 60 && back === null; i++) {
			await g.wait(50);
			const joined = ['alpha-one', 'charlie-after'].every((alias) => {
				const els = g.alias(alias);
				const title = alias.startsWith('alpha') ? 'Alpha' : 'Charlie';
				return els.length === 1 && g.joined(g.linkEnd(els[0]), g.cards('right', title), 'right', alias.startsWith('alpha') ? 2 : 1);
			});
			const edited = g.scroller().textContent.includes('Body text edited elsewhere.');
			if (joined && edited) back = Math.round(performance.now() - t0);
		}
		return { back };`);
	record('reading-modify-recovers', modified.back !== null, modified);

	// 6. Plugin re-enabled: one record per section on a full re-render, none into the old registry.
	const reload = await run(String.raw`
		const oldSections = g.manager().readingSections;
		const oldCounts = { total: 0 };
		g.wrap(oldSections.records, 'set', (set) => (el, value) => { oldCounts.total++; return set(el, value); });
		// Recorded so the cleanup enables again only a plugin this run turned off.
		g.disabledByRun = true;
		await app.plugins.disablePlugin('${PLUGIN_ID}');
		await g.wait(200);
		await app.plugins.enablePlugin('${PLUGIN_ID}');
		await g.settle(900);
		g.disabledByRun = !g.manager();
		await g.on();
		const counts = new Map();
		g.wrap(g.manager().readingSections.records, 'set', (set) => (el, value) => { counts.set(el, (counts.get(el) ?? 0) + 1); return set(el, value); });
		g.view().previewMode.rerender(true);
		await g.settle(900);
		const values = [...counts.values()];
		const alpha = g.alias('alpha-one');
		return {
			sections: values.length, maxPerSection: Math.max(0, ...values), old: oldCounts.total,
			joined: alpha.length === 1 && g.joined(g.linkEnd(alpha[0]), g.cards('right', 'Alpha'), 'right', 2),
		};`);
	record('reading-reload-single-record', reload.sections > 0 && reload.maxPerSection === 1 && reload.old === 0 && reload.joined, reload);

	// 7. Two notes with the same name and text: no curve ends at a section recorded for the other note.
	// Each frame is judged on what it paints: a ResizeObserver on a sentinel resized in every frame, made
	// again in each frame so it reports after the frame's rAF callbacks and layout, before the paint (as
	// in wp5-check). An observer made later in the same frame, or a deeper second pass, can still run after
	// it; the plugin's own observers do not write the edge layer. The note switched from is scrolled so its
	// link ends elsewhere than the other note's (120px, then 240px: the note switched back to may restore its
	// 120px). The first switch starts from a task, as an input event starts it; the switch back starts inside
	// a rAF callback, which leaves a painted frame that still shows the note switched from (measured), so that
	// frame's judgment is exercised too.
	const twins = await run(String.raw`
		const one = '${DIR}/one/Twin.md';
		const two = '${DIR}/two/Twin.md';
		const pass = async (from, to, inRaf, scroll) => {
			g.scroller().scrollTop = scroll;
			await g.settle(400);
			const firstEl = g.alias('twin-alpha');
			const scrollFrom = g.scroller().scrollTop;
			const oldEnd = firstEl.length === 1 && firstEl[0].isConnected ? g.linkEnd(firstEl[0]) : null;
			const first = oldEnd !== null && g.joined(oldEnd, g.cards('right', 'Alpha'), 'right', 1);
			// The text-side ends of the paths painted in every frame of the note switched from, and its link
			// elements, sampled from before the switch. The twin notes have outgoing links only, so every path
			// runs from the text to a card on the right: its text end is the left one (checked: no left cards).
			const fromEnds = [];
			const fromEls = new Set();
			let rendered = false;
			const sample = () => {
				const file = g.view().file?.path ?? null;
				const els = [...(g.scroller()?.querySelectorAll('a.internal-link') ?? [])];
				// The view's file changes before the other note is rendered: a painted frame that still holds
				// only the old note's link elements while the plugin still presents the old note shows the old
				// note, and is judged against its links. Element identity, not the plugin's record of sections,
				// tells the content; from the first frame with other content, another note presented or another
				// file, all count as the view's file.
				const stale = !rendered && file === to && g.controller()?.tab?.file?.path === from
					&& els.length > 0 && els.every((el) => fromEls.has(el));
				const shown = stale ? from : file;
				if (shown !== from) rendered = true;
				const links = els.map((el) => ({ end: g.linkEnd(el), owner: g.owner(el)?.path ?? null }));
				let foreign = 0; let owned = 0; let unmatched = 0; let both = 0;
				const paths = g.paths();
				const textEnds = paths.map(([a, b]) => (a.x <= b.x ? a : b));
				const leftCards = g.content().querySelectorAll('.lt-pane-left .lt-card').length;
				// Path ends are read against the root's box: a root that moves would shift an old path's ends.
				const rr = g.root()?.getBoundingClientRect();
				const rootAt = rr ? rr.left.toFixed(2) + ',' + rr.top.toFixed(2) : null;
				for (const end of textEnds) {
					const hits = links.filter((l) => l.end && g.near(end.x, l.end.x, 2) && g.near(end.y, l.end.y, 2));
					const mine = hits.some((l) => l.owner === shown);
					if (hits.length === 0) unmatched++;
					else if (mine && hits.some((l) => l.owner !== shown)) both++;
					else if (mine) owned++;
					else foreign++;
				}
				if (shown === from) { fromEnds.push(...textEnds); for (const el of els) fromEls.add(el); }
				// Where a link of the other note ends within 50px of a text end painted for the old note, an old
				// path there would count as owned: such a frame cannot be judged, nor can a path at links of both
				// notes. A leftover link of the old note counts its paths as foreign instead.
				const near = shown === to && links.some((l) => l.owner === shown && l.end
					&& fromEnds.some((e) => g.near(e.x, l.end.x, 2) && Math.abs(e.y - l.end.y) < 50));
				return { path: shown, stale, scroll: g.scroller()?.scrollTop ?? null, paths: paths.length, foreign, owned, unmatched, both, near, leftCards, rootAt };
			};
			const sentinel = document.body.createDiv();
			Object.assign(sentinel.style, { position: 'fixed', left: '-8px', top: '0', width: '1px', height: '1px', visibility: 'hidden', pointerEvents: 'none' });
			const painted = new Map();
			let observer = null;
			const watch = () => {
				observer?.disconnect();
				observer = new ResizeObserver(() => painted.set(document.timeline.currentTime, sample()));
				observer.observe(sentinel);
			};
			const times = [];
			let sampling = true;
			let flip = false;
			const tick = () => {
				if (!sampling) return;
				times.push(document.timeline.currentTime);
				watch();
				flip = !flip;
				sentinel.style.width = flip ? '2px' : '1px';
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
			try {
				// Painted frames of the old note, then the switch.
				await g.frames(3);
				if (!inRaf) await g.wait(0);
				await g.leaf.setViewState({ type: 'markdown', state: { file: to, mode: 'preview' }, active: true });
				await g.settle(1200);
			} finally {
				sampling = false;
				await g.frames(2);
				observer?.disconnect();
				sentinel.remove();
			}
			// Every frame the loop saw has its painted sample (the last one's ran before the observer was dropped).
			const frames = times.map((time) => painted.get(time) ?? null);
			const olds = frames.filter((s) => s?.path === from);
			const others = frames.filter((s) => s !== null && s.path !== from && s.path !== to);
			const news = frames.filter((s) => s?.path === to);
			const judged = news.filter((s) => !s.near);
			return {
				first, scrollFrom, oldEndY: oldEnd?.y ?? null, scrollTo: news.at(-1)?.scroll ?? null,
				frames: frames.length, missed: frames.filter((s) => s === null).length,
				onFrom: olds.filter((s) => !s.stale).length, stale: olds.filter((s) => s.stale).length,
				stalePaths: olds.filter((s) => s.stale).reduce((n, s) => n + s.paths, 0),
				leftCards: Math.max(0, ...frames.filter(Boolean).map((s) => s.leftCards)),
				rootMoves: new Set(frames.filter(Boolean).map((s) => s.rootAt)).size - 1,
				fromFaults: olds.reduce((n, s) => n + s.foreign + s.unmatched + s.both, 0),
				otherFrames: others.length, otherWithPaths: others.filter((s) => s.paths > 0).length,
				onTo: news.length, judged: judged.length,
				unjudgedWithPaths: news.filter((s) => (s.near && s.paths > 0) || s.both > 0).length,
				foreign: judged.reduce((n, s) => n + s.foreign, 0),
				ownedFrames: judged.filter((s) => s.owned > 0).length,
				unmatched: judged.reduce((n, s) => n + s.unmatched, 0),
				lastOwned: news.at(-1)?.near === false ? news.at(-1).owned : 0,
			};
		};
		await g.open(one);
		await g.on();
		await g.settle(500);
		const fromTask = await pass(one, two, false, 120);
		const fromFrame = await pass(two, one, true, 240);
		return { fromTask, fromFrame };`);
	// The checks assume what the fixture gives: only right cards, and a curve root that stays put (else an old
	// path's ends would be read in the moved box); either fails them.
	// A path whose text end is at no link of the shown note (an old note's leftover) fails, in a frame of
	// either note, as does a path while the view shows a third file or none; and the new note gets its curve.
	// A frame whose link ends near a text end painted for the old note, with paths on it, cannot tell an old
	// path from a new one, nor can a path at links of both notes: inconclusive, so it fails; as does a frame
	// without its painted sample, or a switch with no painted frame of the old note before it.
	const twinOk = (t) => t.first && t.missed === 0 && t.leftCards === 0 && t.rootMoves === 0 && t.onFrom > 0 && t.fromFaults === 0 && t.otherWithPaths === 0
		&& t.onTo > 0 && t.judged > 0 && t.unjudgedWithPaths === 0 && t.foreign === 0 && t.unmatched === 0 && t.lastOwned > 0;
	record('reading-twin-no-foreign-curve', twinOk(twins.fromTask), twins.fromTask);
	// The switch back must leave the painted frame of the old note it is meant to judge, with a path to judge.
	record('reading-twin-stale-frame-judged', twinOk(twins.fromFrame) && twins.fromFrame.stalePaths > 0, twins.fromFrame);

	const errors = await client.evaluate('window.__ltErrors5c ?? []').catch(() => ['unreadable']);
	record('no-page-errors', errors.length === 0, errors.slice(0, 5));
} finally {
	const restore = await run(String.raw`
		const failed = [];
		window.removeEventListener('error', g.onError);
		window.removeEventListener('unhandledrejection', g.onRejection);
		for (const undo of g.unwrap.splice(0).reverse()) { try { undo(); } catch (error) { failed.push('unwrap: ' + String(error)); } }
		if (!g.startLeaves || !g.startSidebars) {
			delete window.__ltGate5c;
			return ['the start state was not collected: nothing to restore against'];
		}
		const step = async (name, fn) => { try { await fn(); } catch (error) { failed.push(name + ': ' + String(error)); } };
		await step('close tab', async () => {
			if (g.leaf && !g.startLeaves.includes(g.leaf)) {
				if (g.manager()?.isEnabled?.(g.leaf)) g.manager().toggle(g.leaf);
				g.leaf.detach();
				await g.settle(300);
			}
		});
		// Only the objects this run created, wherever they are now; folders last, deepest first, while empty.
		const exists = (item) => item && app.vault.getAbstractFileByPath(item.path) === item;
		await step('delete notes', async () => {
			for (const item of g.created.filter((c) => !c.children)) if (exists(item)) await app.vault.delete(item);
			for (const item of g.created.filter((c) => c.children).reverse()) if (exists(item) && item.children.length === 0) await app.vault.delete(item, true);
		});
		// The file object this run modified, wherever it is now; never whatever is at its path now.
		await step('hub text', async () => {
			const hub = g.hubModified;
			if (hub && !g.created.includes(hub) && exists(hub)) await app.vault.modify(hub, ${JSON.stringify(HUB_TEXT)});
		});
		// Only a plugin this run turned off (step 6) and did not get back is enabled again; one turned off
		// by hand during the run stays off, and verify reports it.
		await step('plugin', async () => {
			if (!g.startPlugin || !g.disabledByRun) return;
			if (!g.plugin()) await app.plugins.enablePlugin('${PLUGIN_ID}');
			await g.settle(600);
			if (!g.manager()) throw new Error('the plugin did not load again');
		});
		await step('triptych', async () => {
			if (!g.manager()) return;
			for (const leaf of g.startLeaves) {
				const enabled = g.manager()?.isEnabled?.(leaf);
				if (enabled !== g.startEnabled.includes(leaf)) g.manager().toggle(leaf);
			}
			await g.settle(300);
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
			if (Boolean(g.plugin()) !== g.startPlugin) diffs.push('plugin');
			if (g.manager() && g.startLeaves.some((leaf) => g.manager().isEnabled(leaf) !== g.startEnabled.includes(leaf))) diffs.push('triptych');
			if (g.created.some((item) => exists(item) && (!item.children || item.children.length === 0))) diffs.push('created notes');
			if (g.startActive && g.startLeaves.includes(g.startActive) && app.workspace.getMostRecentLeaf() !== g.startActive) diffs.push('active tab');
			if (app.workspace.leftSplit.collapsed !== g.startSidebars.left || app.workspace.rightSplit.collapsed !== g.startSidebars.right) diffs.push('sidebars');
			if (diffs.length > 0) throw new Error('differs from the start: ' + diffs.join(', '));
		});
		delete window.__ltGate5c;
		return failed;`).catch((error) => [String(error)]);
	record('restore', restore.length === 0, restore);
}
} catch (error) {
	record('run', false, String(error?.stack ?? error));
} finally {
	const failed = checks.filter((c) => c.pass === false);
	console.log(`\n${checks.filter((c) => c.pass).length}/${checks.filter((c) => c.pass !== null).length} passed`);
	let written = false;
	try {
		await mkdir(RUNS_DIR, { recursive: true });
		const out = path.join(RUNS_DIR, `wp5c-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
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
