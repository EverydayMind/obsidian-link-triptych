// Similar notes GUI gate: the folded strip that lists the notes Verbex finds similar to the center note.
// Runs against a stand-in for the Verbex plugin object, so the lists and their timing are fixed. Checks that
// nothing differs without Verbex, the strip stays folded and asks nothing until it is opened by a real click,
// the center keeps its width, first line and cursor, cards and curves begin where the strip ends, late and
// failed answers, the pane the strip sits in for every view and rail, opening a note, and merging in both
// directions with unsaved edits, properties and links from a third note through the Note composer core plugin.
// Works on temporary notes under __similar/ and removes what it created, also from the vault's .trash.
// Restores the plugin object, vault options, window, sidebars and tabs it found. Saves
// artifacts/gui/runs/similar-check-*.json and artifacts/gui/shots/similar-*.png.
// Usage: node scripts/gui/similar-check.mjs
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
const run = (body) => client.evaluate(`(async () => { const g = window.__ltGateSimilar; ${body} })()`, { callTimeoutMs: 90000 });
const shot = (name) => client.screenshot(path.join(SHOTS_DIR, `similar-${name}.png`));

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
		const DIR = '__similar';
		const g = {
			frames, wait, DIR,
			async settle(ms = 400) { await frames(3); await wait(ms); await frames(3); },
			async until(test, ms = 8000) { const end = performance.now() + ms; while (performance.now() < end) { if (await test()) return true; await wait(50); } return false; },
			plugin() { return app.plugins.plugins['${PLUGIN_ID}'] ?? null; },
			manager() { return g.plugin().manager; },
			win() { return remote.getCurrentWindow(); },
			async setWidth(width) { g.win().setSize(width, g.win().getSize()[1]); await g.settle(700); },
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
			strip() { return g.content().querySelector('.lt-similar'); },
			middle(el) { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; },
			firstLine() {
				const cm = g.cm();
				const r = cm.scrollDOM.getBoundingClientRect();
				return cm.state.doc.lineAt(cm.posAtCoords({ x: r.left + r.width / 2, y: r.top + 4 }, false)).text;
			},
			/** Where the strip sits, what it shows, and what it leaves to the cards. */
			state() {
				const strip = g.strip();
				const pane = strip?.closest('.lt-pane') ?? null;
				const box = strip?.getBoundingClientRect();
				const scroller = pane?.querySelector('.lt-pane-scroller').getBoundingClientRect();
				const cards = pane ? [...pane.querySelectorAll('.lt-card')] : [];
				return {
					strips: g.content().querySelectorAll('.lt-similar').length,
					side: pane ? (pane.matches('.lt-pane-left') ? 'left' : 'right') : null,
					placed: strip ? strip.nextElementSibling === pane.querySelector('.lt-pane-scroller') : null,
					open: strip?.querySelector('.lt-similar-toggle')?.getAttribute('aria-expanded') ?? null,
					height: box ? Math.round(box.height) : 0, paneHeight: pane ? pane.clientHeight : 0,
					gap: box ? Math.round(scroller.top - box.bottom) : null, above: box ? Math.round(box.top - pane.querySelector('.lt-pane-header').getBoundingClientRect().bottom) : null,
					scroller: scroller ? Math.round(scroller.height) : 0,
					titles: strip ? [...strip.querySelectorAll('.lt-similar-item')].filter((el) => el.getClientRects().length).map((el) => el.querySelector('.lt-similar-title').textContent) : [],
					merges: strip ? strip.querySelectorAll('.lt-similar-merge').length : 0,
					message: strip?.querySelector('.lt-similar-message')?.getClientRects().length ? strip.querySelector('.lt-similar-message').textContent : '',
					cards: cards.length, center: Math.round(g.cm()?.scrollDOM.getBoundingClientRect().width ?? 0),
					line: g.view().getMode() === 'source' ? g.firstLine() : null, calls: g.calls.length,
					focus: strip?.contains(document.activeElement) ? document.activeElement.className : null,
				};
			},
			/** Card ends of the painted curves that lie outside their pane's card area (a hovered or focused card may). */
			straycurves() {
				const root = g.root().getBoundingClientRect();
				const out = [];
				for (const el of g.root().querySelectorAll('.lt-edges path.lt-edge:not(.is-hover)')) {
					const at = [el.getPointAtLength(0), el.getPointAtLength(el.getTotalLength())];
					for (const side of ['left', 'right']) {
						const area = g.pane(side).querySelector('.lt-pane-scroller').getBoundingClientRect();
						if (!area.width) continue;
						for (const p of at) {
							const x = p.x + root.left, y = p.y + root.top;
							if (x >= area.left && x <= area.right && (y < area.top - 1 || y > area.bottom + 1)) out.push({ side, y: Math.round(y), top: Math.round(area.top), bottom: Math.round(area.bottom) });
						}
					}
				}
				return { curves: g.root().querySelectorAll('.lt-edges path.lt-edge').length, out };
			},
			leftovers() {
				const host = g.view().containerEl;
				return [...document.querySelectorAll('.lt-merge-modal'), ...host.querySelectorAll('*')].filter((el) => [...el.classList].some((c) => c.startsWith('lt-'))).length;
			},
			clean() {
				const root = g.root();
				return { moving: root?.matches('.is-transitioning, .is-arriving') ?? false, inert: g.content().querySelectorAll('.lt-root [inert]:not(.lt-preview-md)').length,
					ghosts: g.content().querySelectorAll('.lt-ghost, .lt-curtain').length };
			},
			dialog() {
				const modal = document.querySelector('.lt-merge-modal');
				if (!modal) return null;
				const select = modal.querySelector('select');
				const button = (cls) => { const el = modal.querySelector('button.' + cls); return el ? { text: el.textContent, ...g.middle(el) } : null; };
				return { text: modal.textContent, options: [...select.options].map((o) => o.textContent), index: select.selectedIndex,
					merge: button('mod-warning'), cancel: button('mod-cancel'), focus: modal.contains(document.activeElement) ? document.activeElement.localName : null };
			},
			/** Sync mode of the right pane of the only tab that shows panes. */
			sync() { return g.plugin().debugStats().sync[0]?.right ?? null; },
			notices() { return [...document.querySelectorAll('.notice')].map((el) => el.textContent); },
			clearNotices() { for (const el of document.querySelectorAll('.notice')) el.click(); },
			note(p, extra = {}) { return { path: p, title: p, snippet: 'Snippet of ' + p + ' with <b>markup</b> and [[a link]].', category: 'similar', signals: ['bm25'], score: 1, ...extra }; },
			/** Puts the stand-in where Obsidian keeps the enabled plugin, and lets the tab notice it. */
			async verbex(present) {
				if (present) app.plugins.plugins.verbex = g.fake; else delete app.plugins.plugins.verbex;
				app.workspace.trigger('layout-change');
				await g.settle(200);
			},
			calls: [], opened: [], created: [], notes: [], delay: 0, fail: false, engine: null,
			async make(name, text) {
				if (!app.vault.getFolderByPath(DIR)) await app.vault.createFolder(DIR);
				const p = DIR + '/' + name;
				const old = app.vault.getFileByPath(p);
				if (old) await app.vault.delete(old);
				const file = await app.vault.create(p, text);
				await g.until(() => app.metadataCache.getFileCache(file));
				return p;
			},
			async read(p) { return app.vault.getFileByPath(p) ? app.vault.adapter.read(p) : null; },
			async trashed() { return await app.vault.adapter.exists('.trash') ? (await app.vault.adapter.list('.trash')).files : []; },
		};
		g.fake = {
			manifest: { id: 'verbex' },
			async getRelatedNotesBase(input) {
				g.calls.push(input);
				if (g.delay) await wait(g.delay);
				if (g.fail) throw new Error('stand-in failure');
				return { activeContent: 'content', notes: g.notes, bm25Candidates: ['b'], graphCandidates: ['g'] };
			},
			getRAGEngineIfReady() { return g.engine; },
		};
		const previous = window.__ltGateSimilar;
		if (previous) {
			window.removeEventListener('error', previous.onError);
			window.removeEventListener('unhandledrejection', previous.onRejection);
		}
		g.errors = [];
		g.onError = (e) => g.errors.push(String(e.message));
		g.onRejection = (e) => g.errors.push(String(e.reason));
		window.addEventListener('error', g.onError);
		window.addEventListener('unhandledrejection', g.onRejection);
		window.__ltGateSimilar = g;
		g.start = { size: g.win().getSize(), left: app.workspace.leftSplit.collapsed, right: app.workspace.rightSplit.collapsed,
			active: app.workspace.getMostRecentLeaf(), verbex: app.plugins.plugins.verbex ?? null,
			trash: app.vault.getConfig('trashOption'), links: app.vault.getConfig('alwaysUpdateLinks'), setting: g.plugin().currentSettings.showSimilarNotes };
	})()`);

	const click = async (at) => client.click(at.x, at.y);
	/** Clicks the strip's button and waits for what it brings. */
	const toggleStrip = async (ms = 500) => {
		await click(await run("return g.middle(g.strip().querySelector('.lt-similar-toggle'))"));
		await run(`await g.settle(${ms})`);
		return run('return g.state()');
	};
	const row = (title, part) => run(`
		const item = [...g.strip().querySelectorAll('.lt-similar-item')].find((el) => el.querySelector('.lt-similar-title').textContent === ${JSON.stringify(title)});
		item.scrollIntoView({ block: 'nearest' });
		await g.frames(2);
		return g.middle(item.querySelector('.lt-similar-${part}'));`);

	try {
		await run(String.raw`
			if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
			if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse();
			app.vault.setConfig('trashOption', 'local');
			app.vault.setConfig('alwaysUpdateLinks', true);
			g.trashBefore = await g.trashed();
			g.win().setContentSize(1246, 843);
			g.notes = [g.note('notes/Chain A.md'), g.note('notes/Chain B.md'), g.note('notes/Structures.md'), g.note('notes/Hub.md'),
				g.note('notes/Long Note.md'), g.note('notes/Missing.md'), g.note('refs/Ref 001.md', { category: 'related' }), null, { path: 7, category: 'similar' }];
			await g.verbex(false);
			await g.tab();
			await g.open('notes/Long Note.md');
			g.cm().scrollDOM.scrollTop = 2500;
			await g.settle(400);
			g.manager().toggle(g.leaf);
			await g.settle(900);`);

		// 1. Without Verbex: no strip, no setting. With it: a folded strip above the right cards that asks nothing.
		const settingShown = String.raw`
			const tab = app.setting.pluginTabs.find((item) => item.id === '${PLUGIN_ID}');
			const items = (list) => list.flatMap((item) => item.items ? items(item.items) : [item]);
			const keys = items(tab.getSettingDefinitions()).filter((item) => typeof item.visible === 'function' ? item.visible() : item.visible !== false).map((item) => item.control?.key);
			return { listed: keys.includes('showSimilarNotes'), count: keys.length };`;
		const without = await run('return { ...g.state(), html: g.root().innerHTML.includes("similar") }');
		const settingWithout = await run(settingShown);
		record('absent-without-verbex', without.strips === 0 && !without.html && !settingWithout.listed, { strips: without.strips, setting: settingWithout });
		await run('await g.verbex(true)');
		const folded = await run('return g.state()');
		const settingWith = await run(settingShown);
		record('folded-strip', folded.strips === 1 && folded.side === 'right' && folded.placed && folded.open === 'false' && folded.calls === 0
			&& folded.height > 0 && folded.height <= 44 && Math.abs(folded.gap) <= 1 && Math.abs(folded.above) <= 1 && folded.titles.length === 0
			&& folded.center === without.center && folded.line === without.line, folded);
		record('setting-with-verbex', settingWith.listed && settingWith.count === settingWithout.count + 1, settingWith);
		await shot('folded');

		// 2. Opening asks once and lists only similar notes that exist, without the center note.
		const opened = await toggleStrip();
		record('opens-list', opened.open === 'true' && opened.calls === 1 && opened.titles.join() === 'Chain A,Chain B,Structures,Hub' && opened.merges === 4
			&& opened.message === '' && opened.height > folded.height && opened.height <= opened.paneHeight / 2 + 1 && Math.abs(opened.gap) <= 1
			&& opened.scroller < folded.scroller && opened.center === without.center && opened.line === without.line, opened);
		record('asked-for-center', await run("const c = g.calls[0]; return c.activePath === 'notes/Long Note.md' && !('allowOneShotEmbedding' in c)"));
		const markup = await run("const el = g.strip().querySelector('.lt-similar-snippet'); return { text: el.textContent, children: el.children.length }");
		record('snippet-is-text', markup.children === 0 && markup.text.includes('<b>markup</b>'), markup);
		await shot('open');
		const curves = await run(String.raw`
			const seen = [];
			for (const top of [0, 900, 1800, 2500, 4000]) { g.cm().scrollDOM.scrollTop = top; await g.settle(500); seen.push({ top, ...g.straycurves() }); }
			g.cm().scrollDOM.scrollTop = 2500; await g.settle(500);
			return seen;`);
		record('curves-stay-below-strip', curves.every((item) => item.out.length === 0) && curves.some((item) => item.curves > 0), curves);

		// 3. Editing neither closes the list nor asks again; folding gives the room back.
		const typed = await run(String.raw`
			const cm = g.cm(); const before = cm.state.doc.toString();
			const at = cm.state.doc.lineAt(cm.lineBlockAtHeight(cm.scrollDOM.scrollTop + 200).from).to;
			cm.focus(); cm.dispatch({ changes: { from: at, insert: ' typed' }, selection: { anchor: at + 6 } });
			await g.settle(2600);
			const state = g.state();
			cm.dispatch({ changes: { from: at, to: at + 6, insert: '' } });
			await g.view().save();
			return { ...state, restored: cm.state.doc.toString() === before };`);
		record('editing-leaves-list', typed.open === 'true' && typed.calls === 1 && typed.titles.length === 4 && typed.focus === null && typed.restored, typed);
		const closed = await toggleStrip();
		record('folds-back', closed.open === 'false' && closed.height === folded.height && closed.scroller === folded.scroller && closed.titles.length === 0
			&& closed.line === typed.line, closed);

		// The strip goes while a card at the end of the note has the focus: the cards' scroller grows and the
		// browser cuts its scroll position, which is not the user's scrolling.
		await toggleStrip();
		const cut = await run(String.raw`
			const scroller = g.pane('right').querySelector('.lt-pane-scroller');
			g.cm().scrollDOM.scrollTop = g.cm().scrollDOM.scrollHeight; await g.settle(700);
			const cards = [...scroller.querySelectorAll('.lt-card')];
			const view = scroller.getBoundingClientRect();
			const card = cards.filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > view.top + 20 && r.top < view.bottom - 20; }).at(-1);
			const focusable = card.querySelector('[tabindex="0"], [tabindex="-1"], button, a') ?? card;
			focusable.focus({ preventScroll: true }); await g.settle(500);
			const before = { top: scroller.scrollTop, room: scroller.scrollHeight - scroller.clientHeight, focused: scroller.contains(document.activeElement), sync: g.sync() };
			await g.verbex(false);
			const after = { top: scroller.scrollTop, room: scroller.scrollHeight - scroller.clientHeight, focused: scroller.contains(document.activeElement), sync: g.sync() };
			await g.verbex(true);
			g.cm().scrollDOM.scrollTop = 2500; await g.settle(600);
			return { before, after, open: g.state().open };`);
		record('cut-scroll-keeps-sync', cut.before.focused && cut.after.focused && cut.after.top < cut.before.top - 2
			&& cut.before.sync === 'attached' && cut.after.sync === 'attached' && cut.open === 'false', cut);

		// 4. A fast engine answer wins, a slow, failed or empty one leaves the keyword list, and errors are told.
		const engines = {};
		for (const [name, body] of Object.entries({
			fast: "g.engine = { findRelatedNotes: async (i) => { g.engineInput = i; return [g.note('notes/Hub.md')]; } }",
			slow: "g.engine = { findRelatedNotes: async (i) => { g.engineInput = i; await g.wait(4000); return [g.note('notes/Hub.md')]; } }",
			failed: "g.engine = { findRelatedNotes: async () => { throw new Error('stand-in engine failure'); } }",
			empty: 'g.engine = { findRelatedNotes: async () => [] }',
		})) {
			await run(body);
			engines[name] = await toggleStrip(name === 'slow' ? 900 : 500);
			if (name === 'slow') {
				engines.waiting = engines.slow;
				await run('await g.settle(1200)');
				engines.slow = await run('return { ...g.state(), aborted: g.engineInput.signal?.aborted ?? null }');
				await run('await g.settle(2400)');
				engines.later = await run('return g.state()');
			}
			await toggleStrip(200);
		}
		await run('g.engine = null');
		record('engine-answer', engines.fast.titles.join() === 'Hub', engines.fast.titles);
		record('slow-engine', engines.waiting.titles.length === 0 && engines.waiting.message !== '' && engines.slow.titles.length === 4 && engines.slow.aborted === true
			&& engines.later.titles.length === 4, { waiting: engines.waiting.message, slow: engines.slow.titles, later: engines.later.titles });
		record('failed-or-empty-engine', engines.failed.titles.length === 4 && engines.empty.titles.length === 4);
		await run('g.kept = g.notes; g.notes = []');
		const none = await toggleStrip();
		await toggleStrip(200);
		await run('g.notes = g.kept; g.fail = true');
		const failed = await toggleStrip();
		await toggleStrip(200);
		await run('g.fail = false');
		record('empty-and-error-messages', none.message !== '' && failed.message !== '' && none.message !== failed.message && none.titles.length === 0 && failed.titles.length === 0,
			{ none: none.message, failed: failed.message });

		// 5. An answer that comes after folding is dropped, and its request was aborted.
		await run('g.delay = 700');
		await toggleStrip(100);
		await toggleStrip(100);
		const late = await run('await g.settle(900); g.delay = 0; return { ...g.state(), aborted: g.calls.at(-1).signal?.aborted ?? null }');
		record('late-answer-dropped', late.open === 'false' && late.titles.length === 0 && late.aborted === true, late);

		// 6. The strip follows the open pane: one pane, both, and a rail.
		const sides = {};
		for (const [name, panes] of [['left', 'left'], ['right', 'right'], ['both', 'both']]) {
			sides[name] = await run(`g.manager().show(g.leaf, '${panes}'); await g.settle(600); return g.state()`);
		}
		await run('g.start.content = g.win().getContentSize(); await g.setContent(720 + Math.ceil(parseFloat(getComputedStyle(g.content()).getPropertyValue("--lt-orig-pl")) * 2 || 0));');
		sides.rail = await run('return { ...g.state(), rails: [...g.content().querySelectorAll(".lt-pane.is-rail")].map((el) => el.className) }');
		const railAt = await run("return g.middle(g.content().querySelector('.lt-pane.is-rail .lt-pane-rail'))");
		await click(railAt);
		sides.other = await run('await g.settle(600); return g.state()');
		await run('g.win().setContentSize(1246, 843); await g.settle(800);');
		record('follows-open-pane', sides.left.side === 'left' && sides.right.side === 'right' && sides.both.side === 'right'
			&& sides.rail.rails.length === 1 && sides.rail.strips === 1 && !sides.rail.rails[0].includes('lt-pane-' + sides.rail.side)
			&& sides.other.side !== sides.rail.side && Object.values(sides).every((s) => s.strips === 1 && s.placed && Math.abs(s.gap) <= 1),
		Object.fromEntries(Object.entries(sides).map(([name, s]) => [name, { side: s.side, rails: s.rails }])));

		// 7. Escape folds an open strip, then goes to the note.
		await toggleStrip();
		await client.key('Escape');
		const esc1 = await run('await g.settle(200); return g.state()');
		await client.key('Escape');
		const esc2 = await run('await g.settle(200); return { editor: g.cm().contentDOM.contains(document.activeElement), open: g.state().open }');
		record('escape', esc1.open === 'false' && esc1.focus?.includes('lt-similar-toggle') && esc2.editor && esc2.open === 'false', { esc1: esc1.focus, esc2 });

		// 8. Opening a listed note moves this tab and folds the strip for the new note.
		await toggleStrip();
		await click(await row('Chain A', 'open'));
		const moved = await run('await g.settle(1800); return { path: g.path(), ...g.state(), clean: g.clean() }');
		record('open-note', moved.path === 'notes/Chain A.md' && moved.open === 'false' && moved.strips === 1 && !moved.clean.moving && moved.clean.inert === 0 && moved.clean.ghosts === 0, moved);
		const tabs = await run("return app.workspace.getLeavesOfType('markdown').length");
		await toggleStrip();
		const point = await row('Chain B', 'open');
		await run(String.raw`
			const el = document.elementFromPoint(${point.x}, ${point.y});
			el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, clientX: ${point.x}, clientY: ${point.y} }));
			await g.settle(900);`);
		const mod = await run(String.raw`
			const leaves = app.workspace.getLeavesOfType('markdown');
			const extra = leaves.filter((leaf) => leaf.view.file?.path === 'notes/Chain B.md' && leaf !== g.leaf);
			const out = { here: g.path(), tabs: leaves.length, extra: extra.length };
			for (const leaf of extra) leaf.detach();
			app.workspace.setActiveLeaf(g.leaf, { focus: true });
			await g.settle(400);
			return out;`);
		record('mod-click-new-tab', mod.here === 'notes/Chain A.md' && mod.tabs === tabs + 1 && mod.extra === 1, { ...mod, before: tabs });

		// A press while another note's cards arrive ends that motion and opens the strip.
		const arriving = await run(String.raw`
			let pressed = false, clean = null;
			const watch = (async () => { for (let i = 0; i < 240 && !pressed; i++) {
				await g.frames(1);
				if (g.root()?.matches('.is-arriving') && g.path() === 'notes/Hub.md') { g.strip().querySelector('.lt-similar-toggle').click(); pressed = true; clean = g.clean(); }
			} })();
			await g.leaf.openFile(app.vault.getFileByPath('notes/Hub.md'));
			await watch; await g.settle(900);
			return { pressed, atPress: clean, ...g.state(), end: g.clean() };`);
		record('press-ends-arrival', arriving.pressed && !arriving.atPress.moving && arriving.atPress.ghosts === 0 && arriving.open === 'true' && arriving.titles.length > 0
			&& Math.abs(arriving.gap) <= 1 && !arriving.end.moving && arriving.end.inert === 0 && arriving.end.ghosts === 0, arriving);

		// 9. Merging. The kept note has unsaved edits, properties and a place deep in the text.
		const body = (word) => Array.from({ length: 90 }, (_, i) => `${word} line ${i}.`).join('\n\n');
		const prepare = async () => {
			await run(String.raw`
				// Deleting the note a tab shows would close the tab.
				await g.open('notes/Chain A.md');
				g.keep = await g.make('Keep.md', ${JSON.stringify('---\ntags:\n  - one\n---\n' + body('Keep') + '\n')});
				g.gone = await g.make('Gone.md', ${JSON.stringify('---\ntags:\n  - two\nextra: 1\n---\n# Gone head\n\nGone body.\n')});
				g.linker = await g.make('Linker.md', 'See [[Gone]] and [[Gone#Gone head|head]] and [[Keep]].\n');
				g.notes = [g.note(g.gone), g.note(g.keep), g.note(g.linker)];
				await g.settle(1500);`);
		};
		await prepare();
		await run(String.raw`
			await g.open(g.keep);
			g.view().editor.setCursor({ line: 100, ch: 4 });
			g.cm().scrollDOM.scrollTop = 1500;
			await g.settle(500);`);
		await toggleStrip();
		const renamed = await run(String.raw`
			await app.vault.rename(app.vault.getFileByPath(g.keep), g.DIR + '/Kept.md'); await g.settle(500);
			const out = { path: g.path(), open: g.state().open };
			await app.vault.rename(app.vault.getFileByPath(g.DIR + '/Kept.md'), g.keep); await g.settle(500);
			return { ...out, after: g.state().open };`);
		record('rename-keeps-list', renamed.path === '__similar/Kept.md' && renamed.open === 'true' && renamed.after === 'true', renamed);
		const place = await run('return { scroll: g.view().getEphemeralState().scroll, cursor: g.view().editor.getLine(g.view().editor.getCursor().line) }');
		await click(await row('Gone', 'merge'));
		const dialog = await run('await g.settle(300); return g.dialog()');
		record('merge-dialog', dialog !== null && dialog.options.length === 2 && dialog.index === 0 && dialog.options[0].includes('Keep') && dialog.options[1].includes('Gone')
			&& dialog.merge && dialog.cancel && dialog.focus === 'select', dialog);
		await shot('merge-dialog');
		await click(dialog.cancel);
		const cancelled = await run('await g.settle(400); return { dialog: g.dialog(), gone: await g.read(g.gone), open: g.state().open, focus: document.activeElement.className }');
		record('merge-cancelled', cancelled.dialog === null && cancelled.gone?.includes('Gone body.') && cancelled.open === 'true'
			&& cancelled.focus === 'lt-similar-merge', { open: cancelled.open, focus: cancelled.focus });

		await run(String.raw`
			const ed = g.view().editor;
			ed.replaceRange(' UNSAVED', { line: 100, ch: ed.getLine(100).length });
			g.unsavedOnDisk = (await g.read(g.keep)).includes('UNSAVED');`);
		await click(await row('Gone', 'merge'));
		const again = await run('await g.settle(300); return g.dialog()');
		await click(again.merge);
		const merged = await run(String.raw`
			await g.until(() => !app.vault.getFileByPath(g.gone));
			await g.settle(1500);
			const ed = g.view().editor;
			const text = await g.read(g.keep);
			return { path: g.path(), focus: document.activeElement.className, unsavedBefore: g.unsavedOnDisk, text: text.slice(0, 60), tail: text.slice(-40), unsaved: text.includes('Keep line 47. UNSAVED') || /Keep line \d+\. UNSAVED/.test(text),
				bodies: text.split('Gone body.').length - 1, same: ed.getValue() === text, linker: await g.read(g.linker), gone: await g.read(g.gone), notices: g.notices(),
				scroll: g.view().getEphemeralState().scroll, cursor: ed.getLine(ed.getCursor().line), ...((s) => ({ open: s.open, titles: s.titles, strips: s.strips }))(g.state()), clean: g.clean() };`);
		record('merge-into-current', merged.path === '__similar/Keep.md' && merged.unsavedBefore === false && merged.unsaved && merged.bodies === 1 && merged.same && merged.gone === null
			&& merged.text.includes('one') && merged.text.includes('two') && merged.linker.startsWith('See [[Keep]] and [[Keep#Gone head|head]]') && merged.notices.length > 0, merged);
		// The merged properties are two lines longer.
		record('merge-keeps-place', place.scroll > 10 && Math.abs(merged.scroll - place.scroll - 2) < 0.5 && merged.cursor.startsWith(place.cursor), { before: place, scroll: merged.scroll, cursor: merged.cursor });
		record('merge-asks-again', merged.open === 'true' && merged.titles.join() === 'Linker', { open: merged.open, titles: merged.titles });

		await prepare();
		await run(String.raw`
			g.clearNotices();
			await g.open(g.gone);
			const ed = g.view().editor;
			ed.replaceRange(' UNSAVED', { line: ed.lastLine() - 1, ch: ed.getLine(ed.lastLine() - 1).length });`);
		await toggleStrip();
		await click(await row('Keep', 'merge'));
		const other = await run(String.raw`
			await g.settle(300);
			const select = document.querySelector('.lt-merge-modal select');
			const before = document.querySelector('.lt-merge-modal').textContent;
			select.selectedIndex = 1; select.dispatchEvent(new Event('change', { bubbles: true }));
			await g.frames(2);
			return { ...g.dialog(), changed: document.querySelector('.lt-merge-modal').textContent !== before };`);
		await click(other.merge);
		const into = await run(String.raw`
			await g.until(() => !app.vault.getFileByPath(g.gone));
			await g.settle(1500);
			const text = await g.read(g.keep);
			return { attached: Boolean(g.leaf.parent), path: g.path(), tail: text.slice(-40), bodies: text.split('Gone body.').length - 1, gone: await g.read(g.gone), linker: await g.read(g.linker),
				same: g.view().editor.getValue() === text, ...((s) => ({ open: s.open, strips: s.strips }))(g.state()), clean: g.clean(), notices: g.notices() };`);
		record('merge-into-other', other.changed && other.index === 1 && into.attached && into.path === '__similar/Keep.md' && into.bodies === 1 && into.tail.includes('Gone body. UNSAVED')
			&& into.gone === null && into.linker.startsWith('See [[Keep]]') && into.same && into.open === 'false' && into.strips === 1 && !into.clean.moving && into.clean.inert === 0, { ...into, dialogChanged: other.changed });

		// 10. With the Note composer off, merging explains itself and changes nothing.
		await prepare();
		await run(String.raw`
			g.clearNotices();
			g.composer = app.internalPlugins.getPluginById('note-composer');
			await g.composer.disable();
			await g.open(g.keep);`);
		await toggleStrip();
		await click(await row('Gone', 'merge'));
		const off = await run('await g.settle(400); const out = { dialog: g.dialog(), notices: g.notices(), gone: await g.read(g.gone) }; await g.composer.enable(); return out;');
		record('composer-off', off.dialog === null && off.notices.length === 1 && off.gone !== null, off);

		// 11. The setting and turning the view off take the strip away and end a pending request.
		const setting = await run(String.raw`
			g.clearNotices();
			await g.plugin().saveSettings({ showSimilarNotes: false }); await g.settle(300);
			const off = g.state().strips;
			await g.plugin().saveSettings({ showSimilarNotes: true }); await g.settle(300);
			return { off, on: g.state().strips };`);
		record('setting-toggles-strip', setting.off === 0 && setting.on === 1, setting);
		await run('g.delay = 1500');
		await toggleStrip(100);
		const down = await run(String.raw`
			g.manager().toggle(g.leaf); await g.settle(1000);
			const out = { aborted: g.calls.at(-1).signal?.aborted ?? null, left: g.leftovers(), style: g.content().getAttribute('style') };
			await g.wait(1200); g.delay = 0;
			return { ...out, later: g.leftovers() };`);
		record('off-leaves-nothing', down.aborted === true && down.left === 0 && down.later === 0 && !down.style, down);

		// 12. Verbex turned off while the strip is open.
		const gone = await run(String.raw`
			g.manager().toggle(g.leaf); await g.settle(900);
			const before = g.state().strips;
			await g.verbex(false);
			return { before, after: g.state().strips, scroller: g.pane('right').querySelector('.lt-pane-scroller').getBoundingClientRect().bottom, pane: g.pane('right').getBoundingClientRect().bottom };`);
		record('verbex-turned-off', gone.before === 1 && gone.after === 0 && Math.abs(gone.scroller - gone.pane) <= 1, gone);
	} finally {
		const errors = await run('return g.errors').catch((error) => [String(error)]);
		record('no-errors', errors.length === 0, errors);
		const restore = await run(String.raw`
			window.removeEventListener('error', g.onError);
			window.removeEventListener('unhandledrejection', g.onRejection);
			document.querySelector('.lt-merge-modal button.mod-cancel')?.click();
			g.clearNotices();
			await g.plugin().saveSettings({ showSimilarNotes: g.start.setting });
			for (const leaf of g.opened) { if (g.manager().isEnabled(leaf)) g.manager().toggle(leaf); leaf.detach(); }
			if (g.start.verbex) app.plugins.plugins.verbex = g.start.verbex; else delete app.plugins.plugins.verbex;
			if (g.composer && !g.composer.enabled) await g.composer.enable();
			const folder = app.vault.getFolderByPath(g.DIR);
			if (folder) await app.vault.delete(folder, true);
			for (const file of await g.trashed()) if (!g.trashBefore.includes(file) && /\/Gone( \d+)?\.md$/.test(file)) await app.vault.adapter.remove(file);
			app.vault.setConfig('trashOption', g.start.trash);
			app.vault.setConfig('alwaysUpdateLinks', g.start.links);
			g.win().setSize(...g.start.size);
			for (const [split, collapsed] of [[app.workspace.leftSplit, g.start.left], [app.workspace.rightSplit, g.start.right]]) {
				if (split.collapsed !== collapsed) collapsed ? split.collapse() : split.expand();
			}
			if (g.start.active?.parent) app.workspace.setActiveLeaf(g.start.active, { focus: true });
			await g.settle(500);
			const problems = [];
			if (document.querySelector('.lt-merge-modal')) problems.push('the merge dialog stayed open');
			if (app.vault.getFolderByPath(g.DIR)) problems.push('temporary notes stayed');
			delete window.__ltGateSimilar;
			return problems;`).catch((error) => [String(error)]);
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
		const out = path.join(RUNS_DIR, `similar-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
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
