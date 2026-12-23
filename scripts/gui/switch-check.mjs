// Note switch GUI gate: the outgoing cards belong to the note in the center, however the switch and the
// workspace events interleave. Obsidian sets view.file first, reads the note from disk, and only then
// replaces the editor state, without a document change. Checks (1) each note opened on its own as the
// reference, (2) an event that arrives while the note is still being read: until the text arrives the
// cards stay with the text shown, that of the note being left, and then they change with it, (3) an edited
// note keeps its cards while Obsidian saves it before leaving (1.14 empties its editor meanwhile, 1.16 does
// not), (4) a note opened in an inactive tab, and (5) pairs of quick file explorer clicks, with and without a slow disk
// read, using no synthetic workspace event. Slows the disk by wrapping app.vault.read and modify in the
// page (test code only). Opens its own tab and a temporary note under __switch/ (only what it created is
// deleted), and at the end restores the vault functions, the sidebar, the folders it unfolded and the
// active tab, and fails the run when any of that fails. Takes about a minute. Saves
// artifacts/gui/runs/switch-check-*.json.
// Usage: node scripts/gui/switch-check.mjs
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect } from './cdp.mjs';
import { CDP_PORT, PLUGIN_ID, RUNS_DIR, STATE_FILE, VAULT_DIR, assertIsolated, isSamePath } from './paths.mjs';

const NOTES = ['notes/Hub.md', 'notes/Long Note.md', 'notes/Structures.md', 'notes/Chain A.md',
	'notes/한글 노트.md', 'notes/Chain B.md', 'notes/Short.md', 'notes/Chain C.md'];
// Read delay and click gap in ms, and the pairs clicked for each. Before the fix 19, 7, 11 and 5 of 24 failed.
const QUICK = [[0, 15], [0, 30], [40, 60], [40, 250]];
const PAIRS = 12;
const EDITED = '__switch/Edited Probe.md';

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
try {
	const base = await client.evaluate('app.vault.adapter.basePath');
	if (!isSamePath(base, VAULT_DIR)) throw new Error('not the isolated vault: ' + base);
	await client.focusEmulation();
	const visibility = await client.evaluate('document.visibilityState');
	if (visibility !== 'visible') throw new Error('isolated window is ' + visibility + ': requestAnimationFrame does not run');
	const run = (body) => client.evaluate(`(async () => { const g = window.__ltGateSwitch; ${body} })()`, { callTimeoutMs: 120000 });

	try {
		await client.evaluate(String.raw`(() => {
			const wait = (ms) => new Promise((r) => setTimeout(r, ms));
			const isOwn = (name) => Object.prototype.hasOwnProperty.call(app.vault, name);
			const natives = ['read', 'modify'].map((name) => ({ name, fn: app.vault[name], own: isOwn(name) }));
			const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
			const g = {
				wait, same,
				manager: () => app.plugins.plugins['${PLUGIN_ID}'].manager,
				slow(name, ms) {
					const { fn } = natives.find((item) => item.name === name);
					app.vault[name] = async function (...args) { await wait(ms); return fn.apply(this, args); };
				},
				restoreVault() {
					for (const { name, fn, own } of natives) {
						if (own) app.vault[name] = fn;
						else delete app.vault[name];
					}
				},
				vaultRestored: () => natives.every(({ name, fn, own }) => app.vault[name] === fn && isOwn(name) === own),
				// The note shown has its own text and cards. A wrong side stays wrong, so waiting up to the limit hides nothing.
				right() {
					const want = g.reference[g.file()];
					return Boolean(want) && g.text() === want.text && same(g.cards(), want.cards);
				},
				async until(test, limit) {
					for (const end = performance.now() + limit; !test() && performance.now() < end;) await wait(25);
					return test();
				},
				file: () => g.leaf.view.file?.path ?? null,
				text: () => g.leaf.view.editor.getValue(),
				// The outgoing cards as shown: ghosts of a transition live outside the track.
				cards: () => [...g.leaf.view.contentEl.querySelectorAll('.lt-pane-right .lt-track > .lt-card .lt-card-title')].map((el) => el.textContent),
				click(filePath) {
					const el = g.explorer.view.fileItems[filePath].selfEl;
					if (!el.isConnected) throw new Error('not shown in the file explorer: ' + filePath);
					for (const type of ['mousedown', 'mouseup', 'click']) {
						el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, view: window }));
					}
				},
			};
			window.__ltGateSwitch = g;
		})()`);

		await run(String.raw`
			g.startActive = app.workspace.getMostRecentLeaf();
			g.startCollapsed = app.workspace.leftSplit.collapsed;
			g.explorer = app.workspace.getLeavesOfType('file-explorer')[0];
			if (!g.explorer) throw new Error('no file explorer');
			await g.explorer.loadIfDeferred?.();
			g.startTab = g.explorer.parent.children[g.explorer.parent.currentTab] ?? null;
			if (g.startCollapsed) app.workspace.leftSplit.expand();
			await app.workspace.revealLeaf(g.explorer);
			g.unfolded = [];
			const folder = g.explorer.view.fileItems['notes'];
			if (folder.collapsed) { await folder.setCollapsed(false); g.unfolded.push(folder); }
			g.leaf = app.workspace.getLeaf('tab');
			await g.leaf.setViewState({ type: 'markdown', state: { file: 'notes/Short.md', mode: 'source' }, active: true });
			app.workspace.setActiveLeaf(g.leaf, { focus: true });
			await g.wait(500);
			if (!g.manager().isEnabled(g.leaf)) g.manager().toggle(g.leaf);
			await g.wait(900);`);

		// 1. The reference: each note opened alone. Resolved body links must all have their card.
		const reference = await run(String.raw`
			g.reference = {};
			const missing = [];
			for (const note of ${JSON.stringify(NOTES)}) {
				g.click(note);
				const file = app.vault.getFileByPath(note);
				const text = await app.vault.read(file);
				await g.until(() => g.file() === note && g.text() === text, 1500);
				await g.wait(500);
				if (g.file() !== note) missing.push(note + ': not opened');
				if (g.text() !== text) missing.push(note + ': editor differs from the file');
				g.reference[note] = { cards: g.cards(), text };
				// Every target the index knows has a card, and no card is left from the note before. (A target
				// mentioned at distant places has several cards, and unresolved links differing in case share one.)
				const cache = app.metadataCache.getFileCache(file);
				const titles = new Set();
				const shown = g.reference[note].cards.map((card) => card.toLowerCase());
				for (const { link } of [...cache.links ?? [], ...cache.embeds ?? [], ...cache.frontmatterLinks ?? []]) {
					const linkpath = link.split('#')[0].trim();
					const target = linkpath ? app.metadataCache.getFirstLinkpathDest(linkpath, note) : file;
					if (target === file) continue;
					const names = (target ? [target.basename, target.name] : [linkpath]).map((name) => name.toLowerCase());
					names.forEach((name) => titles.add(name));
					if (!shown.some((card) => names.includes(card))) missing.push(note + ' -> ' + names[0]);
				}
				for (const card of shown) if (!titles.has(card)) missing.push(note + ': not a target: ' + card);
			}
			return { missing, counts: Object.fromEntries(Object.entries(g.reference).map(([note, { cards }]) => [note, cards.length])) };`);
		record('reference-cards', reference.missing.length === 0, reference);

		// 2. One workspace event while the disk is still being read.
		const during = await run(String.raw`
			const notes = ${JSON.stringify(NOTES)};
			const before = [], after = [];
			let hits = 0;
			g.slow('read', 700);
			try {
				for (const to of notes) {
					const from = g.file();
					if (from === to) continue;
					g.click(to);
					await g.until(() => g.file() === to, 500);
					app.workspace.trigger('layout-change');
					await g.wait(350);
					// The case under test: the file has changed and the editor still has the old text.
					if (g.file() === to && g.text() === g.reference[from].text) hits++;
					if (!g.same(g.cards(), g.reference[from].cards)) before.push({ from, to, cards: g.cards().slice(0, 4) });
					await g.until(() => g.text() === g.reference[to].text, 1500);
					await g.wait(150);
					if (!await g.until(() => g.file() === to && g.right(), 800)) after.push({ from, to, loaded: g.text() === g.reference[to].text, cards: g.cards().slice(0, 4) });
				}
			} finally { g.restoreVault(); }
			return { hits, before, after };`);
		record('event-during-read-reached', during.hits >= NOTES.length - 1, { hits: during.hits });
		record('event-during-read-before-text', during.before.length === 0, during.before);
		record('event-during-read-after-text', during.after.length === 0, during.after);

		// 3. An edited note: Obsidian saves it before it changes the file. Meanwhile 1.14 shows an empty editor and 1.16 the old text.
		const edited = await run(String.raw`
			if (app.vault.getAbstractFileByPath('__switch')) throw new Error('__switch already exists');
			g.folder = await app.vault.createFolder('__switch');
			g.note = await app.vault.create('${EDITED}', '[[Hub]] and [[Chain A]]\n');
			await g.leaf.openFile(g.note);
			await g.until(() => g.cards().length === 2, 1500);
			await g.wait(400);
			g.leaf.view.editor.replaceRange('Edited. ', { line: 0, ch: 0 });
			await g.wait(500);
			const shown = g.cards();
			g.slow('modify', 500);
			try {
				g.click('notes/Chain B.md');
				let samples = 0, emptied = false;
				const wrong = [];
				await g.until(() => {
					if (g.file() !== '${EDITED}') return true;
					samples++;
					emptied ||= g.text() === '';
					if (JSON.stringify(g.cards()) !== JSON.stringify(shown)) wrong.push(g.cards());
					return false;
				}, 1500);
				const arrived = await g.until(() => g.file() === 'notes/Chain B.md' && g.right(), 2500);
				return { shown, samples, emptied, wrong: wrong.slice(0, 2), arrived };
			} finally { g.restoreVault(); }`);
		record('edited-note-saving-reached', edited.samples >= 5
			&& JSON.stringify([...edited.shown].sort()) === JSON.stringify(['Chain A', 'Hub']), edited);
		record('edited-note-keeps-cards', edited.wrong.length === 0, edited.wrong);
		record('edited-note-next-cards', edited.arrived);

		// 4. A note opened in a tab that is not active, which gets no file-open or active-leaf-change of its own.
		const inactive = await run(String.raw`
			g.other = app.workspace.getLeaf('tab');
			await g.other.setViewState({ type: 'empty', active: true });
			app.workspace.setActiveLeaf(g.other, { focus: true });
			await g.wait(400);
			const wrong = [];
			for (const note of ['notes/Structures.md', 'notes/Chain A.md']) {
				await g.leaf.openFile(app.vault.getFileByPath(note), { active: false });
				if (!await g.until(() => g.file() === note && g.right(), 1500)) wrong.push({ note, file: g.file(), cards: g.cards().slice(0, 4) });
			}
			const active = app.workspace.getMostRecentLeaf() === g.leaf;
			g.other.detach();
			app.workspace.setActiveLeaf(g.leaf, { focus: true });
			await g.wait(300);
			return { active, wrong };`);
		record('inactive-tab-cards', !inactive.active && inactive.wrong.length === 0, inactive);

		// 5. Quick pairs of clicks. Obsidian can drop one of the two; the note shown must be the other.
		for (const [delay, gap] of QUICK) {
			const quick = await run(String.raw`
				const notes = ${JSON.stringify(NOTES)};
				const wrong = [];
				if (${delay}) g.slow('read', ${delay});
				try {
					for (let i = 0; i < ${PAIRS}; i++) {
						const others = notes.filter((note) => note !== g.file());
						const first = others[(i * 3) % others.length], second = others[(i * 3 + 1 + (i % 5)) % others.length];
						g.click(first);
						await g.wait(${gap});
						g.click(second);
						await g.wait(250 + ${delay} * 3);
						if (!await g.until(() => [first, second].includes(g.file()) && g.right(), 1000)) {
							const note = g.file();
							wrong.push({ first, second, note, cards: g.cards().length, expected: g.reference[note]?.cards.length, head: g.cards().slice(0, 3) });
						}
					}
				} finally { g.restoreVault(); }
				return wrong;`);
			record(`quick-clicks-read${delay}-gap${gap}`, quick.length === 0, { pairs: PAIRS, wrong: quick.length, first: quick[0] });
		}
	} finally {
		const restore = await run(String.raw`
			const failed = [];
			const step = async (name, body) => { try { await body(); } catch (error) { failed.push(name + ': ' + error); } };
			await step('vault functions', () => { g.restoreVault(); if (!g.vaultRestored()) throw new Error('still wrapped'); });
			await step('tabs', async () => {
				if (g.other?.parent) g.other.detach();
				if (g.leaf) { g.leaf.detach(); await g.wait(300); }
			});
			await step('probe note', async () => {
				if (g.note && app.vault.getFileByPath(g.note.path) === g.note) await app.vault.delete(g.note);
				if (g.folder && g.folder.children.length === 0) await app.vault.delete(g.folder, true);
				if (g.folder && app.vault.getAbstractFileByPath(g.folder.path)) throw new Error('left behind: ' + g.folder.path);
			});
			await step('folders', async () => { for (const folder of g.unfolded ?? []) await folder.setCollapsed(true); });
			await step('sidebar', async () => {
				if (g.startTab && g.startTab !== g.explorer) await app.workspace.revealLeaf(g.startTab);
				if (g.startCollapsed) { app.workspace.leftSplit.collapse(); await g.wait(300); }
				const { parent } = g.explorer ?? {};
				if (g.startTab && parent.children[parent.currentTab] !== g.startTab) throw new Error('another tab is selected');
			});
			await step('active tab', () => { if (g.startActive?.parent) app.workspace.setActiveLeaf(g.startActive, { focus: true }); });
			delete window.__ltGateSwitch;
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
		const out = path.join(RUNS_DIR, `switch-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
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
