// WP2b GUI gate: toggles Link Triptych in the isolated Obsidian and checks
// native view preservation, card placement, the editor bridge, navigation,
// hover highlights and cleanup. Saves artifacts/gui/runs/wp2b-check-*.json and
// screenshots. Usage: node scripts/gui/wp2b-check.mjs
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
	const file = path.join(SHOTS_DIR, `wp2b-${name}.png`);
	assertIsolated(file);
	await client.screenshot(file);
	return file;
};
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGate; ${body} })()`, { callTimeoutMs: 60000 });

// Page-side helpers. Measurement only: reads DOM and the plugin's public debugStats(). The top
// visible line is read through the private view.editor.cm (test code only, as in host-probe.mjs).
await client.evaluate(String.raw`(() => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const g = {
		frames, wait,
		async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
		plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
		stats() { const p = g.plugin(); return p && typeof p.debugStats === 'function' ? p.debugStats() : null; },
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
		scroller() { return g.view().contentEl.querySelector('.cm-scroller'); },
		topLine() {
			const cm = g.view().editor?.cm;
			if (!cm || g.view().getMode() !== 'source') return null;
			const h = cm.scrollDOM.getBoundingClientRect().top - cm.documentTop;
			if (h <= 0) return { line: 0, ratio: 0 };
			const block = cm.lineBlockAtHeight(h);
			return { line: cm.state.doc.lineAt(block.from).number, ratio: (h - block.top) / block.height };
		},
		traceStyle() {
			const c = g.view().contentEl;
			g.styleTrace?.disconnect();
			g.styleLog = [];
			g.styleTrace = new MutationObserver((records) => {
				for (const r of records) g.styleLog.push([r.oldValue, c.getAttribute('style')]);
			});
			g.styleTrace.observe(c, { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
		},
		native() {
			const view = g.view();
			const c = view.contentEl;
			return {
				contentClass: c.className,
				containerClass: view.containerEl.className,
				contentStyle: c.getAttribute('style'),
				children: [...c.children],
				cm: c.querySelector('.cm-editor'),
				scrollTop: g.scroller()?.scrollTop ?? null,
				topLine: g.topLine(),
				cursor: view.editor ? JSON.stringify(view.editor.getCursor()) : null,
			};
		},
		compareNative(before) {
			const now = g.native();
			const stillThere = before.children.filter((el) => el.parentElement === g.view().contentEl);
			const order = stillThere.every((el, i) => i === 0 || (stillThere[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
			return {
				cmSame: now.cm === before.cm && now.cm !== null,
				childrenKept: stillThere.length === before.children.length,
				childrenOrder: order,
				contentClass: now.contentClass === before.contentClass ? 'same' : [before.contentClass, now.contentClass],
				containerClass: now.containerClass === before.containerClass ? 'same' : [before.containerClass, now.containerClass],
				contentStyle: now.contentStyle === before.contentStyle ? 'same' : [before.contentStyle, now.contentStyle],
				scrollDelta: before.scrollTop === null || now.scrollTop === null ? null : now.scrollTop - before.scrollTop,
				topLineDelta: before.topLine && now.topLine ? now.topLine.line - before.topLine.line : null,
				topRatioDelta: before.topLine && now.topLine ? Math.abs(now.topLine.ratio - before.topLine.ratio) : null,
				topLine: [before.topLine, now.topLine],
				cursorSame: now.cursor === before.cursor,
			};
		},
		leftovers() {
			const tokens = [];
			for (const el of document.querySelectorAll('*')) {
				for (const cls of el.classList) if (cls.startsWith('lt-')) tokens.push(cls);
			}
			const vars = [];
			for (const el of document.querySelectorAll('[style*="--lt-"]')) vars.push(el.className);
			return { classes: [...new Set(tokens)], count: tokens.length, cssVarHosts: vars };
		},
		column(side) {
			const c = g.view().contentEl;
			const pane = c.querySelector('.lt-pane-' + side);
			if (!pane) return null;
			const track = pane.querySelector('.lt-track');
			const scroller = pane.querySelector('.lt-pane-scroller');
			const pr = pane.getBoundingClientRect();
			const tr = track.getBoundingClientRect();
			const cards = [...pane.querySelectorAll('.lt-card')].map((el) => {
				const r = el.getBoundingClientRect();
				return {
					key: el.dataset.key ?? null,
					title: el.querySelector('.lt-card-title')?.textContent ?? '',
					top: r.top - tr.top, height: r.height, left: r.left - pr.left, right: pr.right - r.right,
					titleGroup: el.classList.contains('is-title-group'),
					unresolved: el.classList.contains('is-unresolved'),
					repeat: el.classList.contains('is-repeat'),
					missing: el.classList.contains('is-location-missing'),
					props: el.classList.contains('in-properties'),
					snippets: el.querySelectorAll('.lt-snippet').length,
					highlighted: el.querySelectorAll('mark.lt-snippet-hl').length,
					stale: el.querySelectorAll('.lt-snippet.is-stale, .lt-snippet.stale').length,
					chips: el.querySelectorAll('.lt-chip').length,
					previewLines: el.querySelectorAll('.lt-preview-line, .lt-preview-md > *').length,
					images: el.querySelectorAll('.lt-card-title img').length,
				};
			});
			const sorted = [...cards].sort((a, b) => a.top - b.top);
			const overlaps = [];
			for (let i = 1; i < sorted.length; i++) {
				if (sorted[i].top < sorted[i - 1].top + sorted[i - 1].height - 0.5) overlaps.push([sorted[i - 1].key, sorted[i].key, sorted[i - 1].top, sorted[i - 1].height, sorted[i].top]);
			}
			return {
				width: pr.width,
				header: pane.querySelector('.lt-pane-count')?.textContent ?? null,
				scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
				more: [...pane.querySelectorAll('.lt-more')].map((el) => el.textContent),
				count: cards.length, overlaps, outside: cards.filter((c) => c.left < -0.5 || c.right < -0.5).map((c) => c.key),
				minTop: sorted.length ? sorted[0].top : null,
				cards,
			};
		},
		layout() {
			const c = g.view().contentEl;
			const cs = getComputedStyle(c);
			const pl = parseFloat(cs.paddingLeft), pr = parseFloat(cs.paddingRight);
			const sc = g.scroller();
			return {
				roots: c.querySelectorAll('.lt-root').length,
				paddingLeft: pl, paddingRight: pr, contentWidth: c.clientWidth,
				scrollerWidth: sc ? sc.getBoundingClientRect().width : null,
				expectedScroller: c.clientWidth - pl - pr,
				hostClass: g.view().containerEl.classList.contains('lt-host'),
				contentHostClass: c.classList.contains('lt-host-content'),
			};
		},
		async toggle() {
			const ok = app.commands.executeCommandById('${PLUGIN_ID}:toggle');
			await g.settle(900);
			return ok;
		},
		headerButtons() {
			const actions = [...g.view().containerEl.querySelectorAll('.view-actions .view-action')];
			const ours = actions.filter((el) => el.querySelector('svg.lucide-columns-3'));
			return { count: ours.length, active: ours.map((el) => el.classList.contains('is-active')) };
		},
		highlights() { return g.view().contentEl.querySelectorAll('.cm-content .lt-anchor-hl').length; },
	};
	window.__ltGate = g;
	return true;
})()`);

const errors = [];
// One pair of error collectors: a run first removes the pair a previous run left.
await client.evaluate(`(() => {
	for (const [type, fn] of window.__ltErrorHandlers ?? []) window.removeEventListener(type, fn);
	window.__ltErrors = [];
	window.__ltErrorHandlers = [['error', (e) => window.__ltErrors.push(String(e.message))],
		['unhandledrejection', (e) => window.__ltErrors.push(String(e.reason))]];
	for (const [type, fn] of window.__ltErrorHandlers) window.addEventListener(type, fn);
	return true;
})()`);

// 0. Plugin loaded with the WP2b surface.
const loaded = await run(`return { loaded: !!g.plugin(), stats: g.stats(), commands: Object.keys(app.commands.commands).filter((id) => id.startsWith('${PLUGIN_ID}:')) }`);
record('plugin-loaded', loaded.loaded && loaded.stats !== null, loaded);
record('commands', ['toggle', 'resync'].every((id) => loaded.commands.includes(`${PLUGIN_ID}:${id}`)), loaded.commands);

// 1. Hub: enable, check preservation and placement.
info('open-hub', await run(`return await g.open('notes/Hub.md')`));
await run(`g.scroller().scrollTop = 0; await g.settle(200); g.before = g.native(); return true`);
info('hub-before-leftovers', await run('return g.leftovers()'));
record('toggle-on-hub', await run('return await g.toggle()'));
const hubLayout = await run('return g.layout()');
record('hub-one-root', hubLayout.roots === 1 && hubLayout.hostClass && hubLayout.contentHostClass, hubLayout);
record('hub-scroller-width', hubLayout.scrollerWidth !== null && Math.abs(hubLayout.scrollerWidth - hubLayout.expectedScroller) <= 2, { got: hubLayout.scrollerWidth, expected: hubLayout.expectedScroller });
const hubNativeOn = await run('return g.compareNative(g.before)');
record('hub-native-kept', hubNativeOn.cmSame && hubNativeOn.childrenKept && hubNativeOn.childrenOrder && hubNativeOn.cursorSame, hubNativeOn);
const hubLeft = await run(`return g.column('left')`);
const hubRight = await run(`return g.column('right')`);
const summary = (col) => col && { count: col.count, header: col.header, more: col.more, overlaps: col.overlaps.length, outside: col.outside.length, minTop: col.minTop, scrollHeight: col.scrollHeight, clientHeight: col.clientHeight, titleGroup: col.cards.filter((c) => c.titleGroup).length, unresolved: col.cards.filter((c) => c.unresolved).length, missing: col.cards.filter((c) => c.missing).length, props: col.cards.filter((c) => c.props).length, withSnippets: col.cards.filter((c) => c.highlighted > 0).length, stale: col.cards.filter((c) => c.stale > 0).length, withPreview: col.cards.filter((c) => c.previewLines > 0).length, titles: col.cards.slice(0, 6).map((c) => c.title) };
info('hub-left', summary(hubLeft));
info('hub-right', summary(hubRight));
record('hub-left-cards', hubLeft && hubLeft.count > 0 && hubLeft.cards.some((c) => c.titleGroup) && hubLeft.cards.some((c) => !c.titleGroup), summary(hubLeft));
record('hub-title-group-collapsed', hubLeft && hubLeft.cards.filter((c) => c.titleGroup).length === 8 && hubLeft.more.length === 1, { titleCards: hubLeft?.cards.filter((c) => c.titleGroup).length, more: hubLeft?.more });
record('hub-no-overlap', hubLeft && hubRight && hubLeft.overlaps.length === 0 && hubRight.overlaps.length === 0, { left: hubLeft?.overlaps.slice(0, 3), right: hubRight?.overlaps.slice(0, 3) });
record('hub-inside-panes', hubLeft && hubRight && hubLeft.outside.length === 0 && hubRight.outside.length === 0);
record('hub-left-starts-at-top', hubLeft && hubLeft.minTop !== null && hubLeft.minTop >= -0.5 && hubLeft.minTop <= 40, { minTop: hubLeft?.minTop });
const statsOn = await run('return g.stats()');
record('bridge-registered', statsOn && statsOn.registeredEditors >= 1 && statsOn.mounted >= 1, statsOn);
const button = await run('return g.headerButtons()');
record('hub-header-button', button.count === 1 && button.active[0] === true, button);
await shot('hub-on');

// 2. Snippets and previews arrive after scrolling the panes.
await run(`const s = g.view().contentEl.querySelector('.lt-pane-left .lt-pane-scroller'); s.scrollTop = 400; await g.settle(1200); return true`);
const hubLeftLater = await run(`return g.column('left')`);
record('hub-snippets-loaded', hubLeftLater && hubLeftLater.cards.some((c) => c.highlighted > 0), summary(hubLeftLater));
info('hub-props-not-stale', hubLeftLater && hubLeftLater.cards.filter((c) => c.props).map((c) => ({ title: c.title, stale: c.stale })));
await shot('hub-left-scrolled');

// 3. Disable: everything restored.
record('toggle-off-hub', await run('return await g.toggle()'));
const hubNativeOff = await run('return g.compareNative(g.before)');
record('hub-off-native-restored', hubNativeOff.cmSame && hubNativeOff.childrenKept && hubNativeOff.contentClass === 'same' && hubNativeOff.containerClass === 'same' && hubNativeOff.contentStyle === 'same' && hubNativeOff.cursorSame, hubNativeOff);
const offLeft = await run('return g.leftovers()');
record('hub-off-no-leftovers', offLeft.count === 0 && offLeft.cssVarHosts.length === 0, offLeft);

// 4. Toggle repeatedly.
await run('g.traceStyle(); return true');
await run(`for (let i = 0; i < 10; i++) { app.commands.executeCommandById('${PLUGIN_ID}:toggle'); await g.frames(2); await g.wait(60); } await g.settle(600); return true`);
const repeated = await run('const out = { leftovers: g.leftovers(), stats: g.stats(), native: g.compareNative(g.before), styleLog: g.styleLog.slice(-8) }; g.styleTrace.disconnect(); return out');
record('repeat-toggle-clean', repeated.leftovers.count === 0 && repeated.native.cmSame && repeated.native.contentStyle === 'same' && repeated.stats?.mounted === 0, repeated);

// 5. Long Note: position preservation mid-document, both directions.
info('open-long', await run(`return await g.open('notes/Long Note.md')`));
await run('g.scroller().scrollTop = 2500; await g.settle(300); g.before = g.native(); return true');
record('toggle-on-long-mid', await run('return await g.toggle()'));
const longOn = await run('return g.compareNative(g.before)');
// CodeMirror anchors the block 8px below the scroll top, so wrapping above it may move the top line a little.
record('long-on-top-line-kept', longOn.cmSame && longOn.topLineDelta !== null && Math.abs(longOn.topLineDelta) <= 6, { topLineDelta: longOn.topLineDelta, topLine: longOn.topLine, scrollDelta: longOn.scrollDelta });
await shot('long-mid-on');
record('toggle-off-long-mid', await run('return await g.toggle()'));
const longOff = await run('return g.compareNative(g.before)');
record('long-off-position-restored', longOff.topLineDelta === 0 && longOff.topRatioDelta <= 0.05 && Math.abs(longOff.scrollDelta) <= 2 && longOff.contentStyle === 'same', { topLine: longOff.topLine, scrollDelta: longOff.scrollDelta, contentStyle: longOff.contentStyle });

// 6. Long Note from the top: placement, hover highlight, chip reveal, card navigation.
await run('g.scroller().scrollTop = 0; await g.settle(200); return true');
record('toggle-on-long', await run('return await g.toggle()'));
const longRight = await run(`return g.column('right')`);
const longLeft = await run(`return g.column('left')`);
info('long-right', summary(longRight));
info('long-left', summary(longLeft));
record('long-right-cards', longRight && longRight.count > 20 && longRight.overlaps.length === 0, summary(longRight));
record('long-right-unresolved', longRight && longRight.cards.some((c) => c.unresolved), { unresolved: longRight?.cards.filter((c) => c.unresolved).map((c) => c.title) });
record('long-right-repeat', longRight && longRight.cards.some((c) => c.repeat), { repeat: longRight?.cards.filter((c) => c.repeat).length });
record('long-previews', longRight && longRight.cards.some((c) => c.previewLines > 0), { withPreview: longRight?.cards.filter((c) => c.previewLines > 0).length });
await shot('long-on');

const hover = await run(String.raw`
	const card = [...g.view().contentEl.querySelectorAll('.lt-pane-right .lt-card:not(.is-unresolved):not(.in-properties)')]
		.find((el) => /^L\d+$/.test(el.querySelector('.lt-chip')?.textContent ?? '') && Number(el.querySelector('.lt-chip').textContent.slice(1)) < 15);
	if (!card) return null;
	// The real pointer may rest over a card in the isolated window: leave every card first.
	for (const el of g.view().contentEl.querySelectorAll('.lt-card')) el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
	await g.settle(150);
	const before = g.highlights();
	card.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }));
	card.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
	await g.settle(150);
	const during = g.highlights();
	card.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
	card.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
	await g.settle(150);
	return { title: card.querySelector('.lt-card-title')?.textContent, before, during, after: g.highlights() };`);
record('hover-highlight', hover && hover.before === 0 && hover.during > 0 && hover.after === 0, hover);

const reveal = await run(String.raw`
	const chips = [...g.view().contentEl.querySelectorAll('.lt-pane-right .lt-chip')];
	if (chips.length === 0) return null;
	const chip = chips[chips.length - 1];
	const before = g.scroller().scrollTop;
	chip.click();
	await g.settle(500);
	return { chip: chip.textContent, before, after: g.scroller().scrollTop };`);
record('chip-reveals-anchor', reveal && reveal.after > reveal.before + 200, reveal);

const nav = await run(String.raw`
	const cards = [...g.view().contentEl.querySelectorAll('.lt-pane-right .lt-card:not(.is-unresolved)')];
	const card = cards.find((el) => (el.dataset.key ?? '').includes('.md@'));
	if (!card) return null;
	const title = card.querySelector('.lt-card-title').textContent;
	const leafBefore = g.leaf;
	card.click();
	await g.settle(1200);
	return {
		title, sameLeaf: app.workspace.activeLeaf === leafBefore, path: g.leaf.view.file?.path ?? null,
		roots: g.view().contentEl.querySelectorAll('.lt-root').length,
		leftTitles: [...g.view().contentEl.querySelectorAll('.lt-pane-left .lt-card-title')].map((el) => el.textContent).slice(0, 10),
	};`);
record('card-click-opens-same-leaf', nav && nav.sameLeaf && nav.path !== 'notes/Long Note.md' && nav.roots === 1, nav);
record('rebuilt-around-new-center', nav && nav.leftTitles.some((t) => t.includes('Long Note')), nav?.leftTitles);
await shot('after-click');

// 7. Reading mode on the new center.
const reading = await run(String.raw`
	const state = g.leaf.getViewState();
	await g.leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
	await g.settle(900);
	const out = { mode: g.view().getMode(), layout: g.layout(), left: g.column('left'), right: g.column('right') };
	await g.leaf.setViewState({ ...state, state: { ...state.state, mode: 'source' } });
	await g.settle(600);
	out.backMode = g.view().getMode();
	out.rootsAfter = g.view().contentEl.querySelectorAll('.lt-root').length;
	return { mode: out.mode, roots: out.layout.roots, left: out.left && out.left.count, right: out.right && out.right.count, overlaps: (out.left?.overlaps.length ?? 0) + (out.right?.overlaps.length ?? 0), backMode: out.backMode, rootsAfter: out.rootsAfter };`);
record('reading-mode-cards', reading.mode === 'preview' && reading.roots === 1 && reading.overlaps === 0 && reading.rootsAfter === 1, reading);

// 8. Disable and final cleanup.
record('toggle-off-final', await run('return await g.toggle()'));
const finalState = await run('return { leftovers: g.leftovers(), stats: g.stats() }');
record('final-no-leftovers', finalState.leftovers.count === 0 && finalState.stats?.mounted === 0, finalState);
errors.push(...(await client.evaluate('window.__ltErrors')));
record('no-page-errors', errors.length === 0, errors.slice(0, 5));

await mkdir(RUNS_DIR, { recursive: true });
const out = path.join(RUNS_DIR, `wp2b-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
assertIsolated(out);
await writeFile(out, JSON.stringify({ checks, hubLeft, hubRight, longRight }, null, '\t') + '\n', 'utf8');
const failed = checks.filter((c) => c.pass === false).length;
const passed = checks.filter((c) => c.pass === true).length;
console.log(`wp2b-check: ${passed}/${passed + failed} passed, run saved to ${out}`);
await client.close();
process.exitCode = failed === 0 ? 0 : 1;
