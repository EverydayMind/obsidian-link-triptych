import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect } from './cdp.mjs';
import {
	CDP_PORT,
	EXPECTED_FILE,
	PLUGIN_ID,
	RUNS_DIR,
	SHOTS_DIR,
	STATE_FILE,
	VAULT_DIR,
	assertIsolated,
	isSamePath,
} from './paths.mjs';

const LONG_NOTE_PATH = 'notes/Long Note.md';
const HUB_NOTE_PATH = 'notes/Hub.md';

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(targetPath) {
	try {
		await access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function resolvePort() {
	if (!(await fileExists(STATE_FILE))) {
		throw new Error('Isolated Obsidian is not running (missing state.json): run launch.mjs first');
	}
	const state = JSON.parse(await readFile(STATE_FILE, 'utf8'));
	return Number.isInteger(state?.port) ? state.port : CDP_PORT;
}

async function waitForMetadataReady(client, timeoutMs = 15000) {
	const deadline = Date.now() + timeoutMs;
	let lastCount = -1;
	let stableTicks = 0;

	while (Date.now() < deadline) {
		const status = await client.evaluate(`(() => {
			const mc = window.app?.metadataCache;
			if (!mc) return { ready: false, files: 0 };
			const hasLong = Boolean(mc.getCache(${JSON.stringify(LONG_NOTE_PATH)}));
			const hasHub = Boolean(mc.getCache(${JSON.stringify(HUB_NOTE_PATH)}));
			const files = Object.keys(mc.resolvedLinks || {}).length;
			return { ready: hasLong && hasHub && files > 0, files };
		})()`);

		if (status?.ready) {
			if (status.files === lastCount) {
				stableTicks++;
				if (stableTicks >= 2) return;
			} else {
				lastCount = status.files;
				stableTicks = 0;
			}
		}
		await sleep(300);
	}
}

async function main() {
	assertIsolated(VAULT_DIR);
	assertIsolated(RUNS_DIR);
	assertIsolated(SHOTS_DIR);
	assertIsolated(EXPECTED_FILE);

	if (!(await fileExists(EXPECTED_FILE))) {
		throw new Error(`Expected manifest not found at ${EXPECTED_FILE}: run node scripts/gui/make-vault.mjs first`);
	}
	const expected = JSON.parse(await readFile(EXPECTED_FILE, 'utf8'));

	const port = await resolvePort();
	let client;
	try {
		client = await connect({ port });
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		throw new Error(`Could not connect to isolated Obsidian on port ${port} (${detail}): run launch.mjs first`);
	}

	const checks = [];
	const recordCheck = (name, status, detail) => {
		checks.push({ name, status, detail });
		console.log(`[${status}] ${name}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
	};

	let nativeDomBaseline = null;
	let screenshotPath = null;
	let pluginVersion = null;
	let longNoteCacheDetails = null;

	try {
		await client.focusEmulation(true);

		// 1. Verify isolated vault path
		const basePath = await client.evaluate(`window.app?.vault?.adapter?.basePath ?? null`);
		const vaultOk = isSamePath(basePath, VAULT_DIR);
		recordCheck('isolated-vault', vaultOk ? 'PASS' : 'FAIL', {
			actual: basePath,
			expected: VAULT_DIR,
		});
		if (!vaultOk) {
			throw new Error(`SAFETY ABORT: Connected vault "${basePath}" does not match isolated vault "${VAULT_DIR}"`);
		}

		// 2. Verify plugin loaded and read manifest version
		const pluginInfo = await client.evaluate(`(() => {
			const id = ${JSON.stringify(PLUGIN_ID)};
			const instance = window.app?.plugins?.plugins?.[id];
			const manifest = window.app?.plugins?.manifests?.[id];
			return {
				loaded: Boolean(instance),
				version: manifest?.version ?? instance?.manifest?.version ?? null,
			};
		})()`);
		pluginVersion = pluginInfo?.version ?? null;
		recordCheck('plugin-loaded', pluginInfo?.loaded ? 'PASS' : 'FAIL', {
			pluginId: PLUGIN_ID,
			loaded: Boolean(pluginInfo?.loaded),
			version: pluginVersion,
		});

		await waitForMetadataReady(client);

		// 3. Open notes/Long Note.md, verify markdown view, wait 2 rAFs, capture screenshot
		const openInfo = await client.evaluate(`(async () => {
			const file = window.app.vault.getAbstractFileByPath(${JSON.stringify(LONG_NOTE_PATH)});
			if (!file) {
				return { ok: false, error: 'File not found in vault: ' + ${JSON.stringify(LONG_NOTE_PATH)} };
			}
			const leaf = window.app.workspace.getLeaf(false);
			await leaf.openFile(file, { active: true });
			const win = leaf.view?.containerEl?.win || window;
			await new Promise((r) => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
			return {
				ok: true,
				viewType: leaf.view?.getViewType?.() ?? null,
				filePath: leaf.view?.file?.path ?? null,
			};
		})()`);

		const viewOk = Boolean(openInfo?.ok && openInfo?.viewType === 'markdown' && openInfo?.filePath === LONG_NOTE_PATH);
		screenshotPath = assertIsolated(path.join(SHOTS_DIR, 'smoke-long-note.png'));
		await client.screenshot(screenshotPath);
		recordCheck('open-long-note', viewOk ? 'PASS' : 'FAIL', {
			...openInfo,
			screenshot: screenshotPath,
		});

		// 4. Compare resolvedLinks backlink source count for notes/Hub.md
		const hubActual = await client.evaluate(`(() => {
			const resolved = window.app?.metadataCache?.resolvedLinks || {};
			const target = ${JSON.stringify(HUB_NOTE_PATH)};
			const sources = [];
			for (const [source, targets] of Object.entries(resolved)) {
				if (source === target) continue;
				if (targets && targets[target] > 0) {
					sources.push(source);
				}
			}
			return { count: sources.length };
		})()`);
		const hubExpected = expected.hubBacklinks.totalSources;
		const hubMatch = hubActual?.count === hubExpected;
		recordCheck('hub-backlink-sources', hubMatch ? 'PASS' : 'FAIL', {
			actual: hubActual?.count ?? null,
			expected: hubExpected,
		});

		// 5. Compare notes/Long Note.md getFileCache().links and embeds with expected.json
		// Differences are recorded as INFO (not FAIL) to surface Obsidian parser differences.
		longNoteCacheDetails = await client.evaluate(`(() => {
			const file = window.app.vault.getAbstractFileByPath(${JSON.stringify(LONG_NOTE_PATH)});
			const cache = file ? window.app.metadataCache.getFileCache(file) : null;
			const links = cache?.links ?? [];
			const embeds = cache?.embeds ?? [];
			const frontmatterLinks = cache?.frontmatterLinks ?? [];
			return {
				linksCount: links.length,
				embedsCount: embeds.length,
				frontmatterLinksCount: frontmatterLinks.length,
				sampleLinks: links.slice(0, 20).map((l) => ({
					link: l.link,
					original: l.original,
					line: (l.position?.start?.line ?? -1) + 1,
				})),
				embeds: embeds.map((e) => ({
					link: e.link,
					original: e.original,
					line: (e.position?.start?.line ?? -1) + 1,
				})),
				frontmatterLinks: frontmatterLinks.map((f) => ({
					key: f.key,
					link: f.link,
					original: f.original,
				})),
			};
		})()`);

		const expectedLong = expected.notes[LONG_NOTE_PATH]?.outgoing;
		const linksExact = longNoteCacheDetails.linksCount === expectedLong.bodyLinks
			&& longNoteCacheDetails.embedsCount === expectedLong.embeds;
		recordCheck('long-note-cache-counts', linksExact ? 'PASS' : 'INFO', {
			actual: {
				links: longNoteCacheDetails.linksCount,
				embeds: longNoteCacheDetails.embedsCount,
				frontmatterLinks: longNoteCacheDetails.frontmatterLinksCount,
			},
			expected: {
				bodyLinks: expectedLong.bodyLinks,
				embeds: expectedLong.embeds,
				frontmatterLinks: expectedLong.frontmatterLinks,
			},
			diff: {
				linksDelta: longNoteCacheDetails.linksCount - expectedLong.bodyLinks,
				embedsDelta: longNoteCacheDetails.embedsCount - expectedLong.embeds,
				frontmatterLinksDelta: longNoteCacheDetails.frontmatterLinksCount - expectedLong.frontmatterLinks,
			},
		});

		// 6. Capture native DOM baseline from active MarkdownView
		nativeDomBaseline = await client.evaluate(`(() => {
			const leaf = window.app.workspace.getLeaf(false);
			const view = leaf?.view;
			const contentEl = view?.contentEl;
			if (!contentEl) {
				return { ok: false, error: 'Active view has no contentEl' };
			}
			const win = contentEl.win || window;
			const style = win.getComputedStyle(contentEl);
			const rect = contentEl.getBoundingClientRect();
			const children = Array.from(contentEl.children).map((el) => ({
				tag: el.tagName.toLowerCase(),
				classes: Array.from(el.classList),
			}));
			return {
				ok: true,
				viewType: view.getViewType?.() ?? null,
				hasCmEditor: Boolean(contentEl.querySelector('.cm-editor')),
				hasInlineTitle: Boolean(contentEl.querySelector('.inline-title')),
				computedPaddingLeft: style.paddingLeft,
				computedPaddingRight: style.paddingRight,
				contentRect: {
					width: Math.round(rect.width * 100) / 100,
					height: Math.round(rect.height * 100) / 100,
				},
				children,
			};
		})()`);

		const domOk = Boolean(nativeDomBaseline?.ok && nativeDomBaseline?.hasCmEditor);
		recordCheck('native-dom-baseline', domOk ? 'PASS' : 'FAIL', {
			hasCmEditor: Boolean(nativeDomBaseline?.hasCmEditor),
			hasInlineTitle: Boolean(nativeDomBaseline?.hasInlineTitle),
			computedPaddingLeft: nativeDomBaseline?.computedPaddingLeft ?? null,
			computedPaddingRight: nativeDomBaseline?.computedPaddingRight ?? null,
			childCount: nativeDomBaseline?.children?.length ?? 0,
		});
	} finally {
		await client.close();
	}

	const passed = checks.filter((c) => c.status === 'PASS').length;
	const failed = checks.filter((c) => c.status === 'FAIL').length;
	const info = checks.filter((c) => c.status === 'INFO').length;
	const checked = passed + failed;

	const timestamp = new Date().toISOString();
	const safeStamp = timestamp.replace(/[:.]/g, '-');
	const reportPath = assertIsolated(path.join(RUNS_DIR, `smoke-${safeStamp}.json`));
	await mkdir(RUNS_DIR, { recursive: true });

	const report = {
		timestamp,
		vault: VAULT_DIR,
		pluginId: PLUGIN_ID,
		pluginVersion,
		screenshot: screenshotPath,
		summary: { passed, failed, info, checked },
		checks,
		longNoteCacheDetails,
		nativeDomBaseline,
	};
	await writeFile(reportPath, JSON.stringify(report, null, '\t') + '\n', 'utf8');

	console.log(`Report saved to ${reportPath}`);
	console.log(`smoke: ${passed}/${checked} passed`);
	if (failed > 0) {
		process.exitCode = 1;
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
});
