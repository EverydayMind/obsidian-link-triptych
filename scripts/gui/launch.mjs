import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect, listTargets } from './cdp.mjs';
import {
	CDP_PORT,
	OBSIDIAN_EXE,
	PLUGIN_ARTIFACTS,
	PLUGIN_ID,
	PROFILE_DIR,
	REPO_ROOT,
	STATE_FILE,
	VAULT_DIR,
	VAULT_ID,
	assertIsolated,
	getPluginDir,
	isSamePath,
} from './paths.mjs';
import { isIsolatedObsidian } from './proc.mjs';

const OBSIDIAN_PAGE_PREFIX = 'app://obsidian.md/index.html';
const CDP_WAIT_TIMEOUT_MS = 60000;
const PLUGIN_WAIT_TIMEOUT_MS = 30000;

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

function isProcessAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err?.code === 'EPERM';
	}
}

async function sha256File(filePath) {
	const bytes = await readFile(filePath);
	return createHash('sha256').update(bytes).digest('hex');
}

async function copyPluginArtifacts(noBuildCheck) {
	const missing = [];
	for (const name of PLUGIN_ARTIFACTS) {
		const src = path.join(REPO_ROOT, name);
		if (!(await fileExists(src))) {
			missing.push(name);
		}
	}

	if (missing.length > 0) {
		if (noBuildCheck) {
			console.error(`Warning: skipping plugin copy due to --no-build-check (missing: ${missing.join(', ')})`);
			return { copied: false, hashes: {} };
		}
		throw new Error(`Missing build artifact(s) (${missing.join(', ')}): run npm.cmd run build first`);
	}

	const pluginDir = getPluginDir(VAULT_DIR);
	await mkdir(pluginDir, { recursive: true });
	const hashes = {};
	for (const name of PLUGIN_ARTIFACTS) {
		const src = path.join(REPO_ROOT, name);
		const dest = assertIsolated(path.join(pluginDir, name));
		await copyFile(src, dest);
		const hash = await sha256File(dest);
		hashes[name] = hash;
		console.error(`Copied ${name} -> ${dest} (sha256: ${hash})`);
	}
	return { copied: true, hashes };
}

async function readExistingState() {
	if (!(await fileExists(STATE_FILE))) return null;
	try {
		const raw = await readFile(STATE_FILE, 'utf8');
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

async function hasObsidianTarget(port) {
	try {
		const targets = await listTargets({ port, timeoutMs: 2000 });
		return targets.some(
			(t) => t && t.type === 'page' && typeof t.url === 'string' && t.url.startsWith(OBSIDIAN_PAGE_PREFIX),
		);
	} catch {
		return false;
	}
}

async function waitForObsidianTarget(port, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await hasObsidianTarget(port)) return;
		await sleep(500);
	}
	throw new Error(`Timed out after ${timeoutMs} ms waiting for Obsidian CDP target on port ${port}`);
}

async function writeProfileConfig() {
	assertIsolated(PROFILE_DIR);
	await mkdir(PROFILE_DIR, { recursive: true });
	const configPath = assertIsolated(path.join(PROFILE_DIR, 'obsidian.json'));
	const payload = {
		cli: false,
		updateDisabled: true,
		vaults: {
			[VAULT_ID]: {
				path: VAULT_DIR,
				ts: Date.now(),
				open: true,
			},
		},
	};
	await writeFile(configPath, JSON.stringify(payload, null, '\t') + '\n', 'utf8');
}

async function waitForVaultBasePath(client, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const basePath = await client.evaluate(`(() => {
			try {
				return window.app?.vault?.adapter?.basePath ?? null;
			} catch {
				return null;
			}
		})()`);
		if (typeof basePath === 'string' && basePath.length > 0) {
			return basePath;
		}
		await sleep(300);
	}
	throw new Error('Timed out waiting for app.vault.adapter.basePath in Obsidian renderer');
}

// One attempt to leave restricted mode and enable our plugin. The first open of
// a vault shows a trust dialog that can reset restricted mode after an early
// setEnable(true), so the caller repeats this until the plugin is loaded.
// Obsidian 1.14.4 exposes isEnabled() (there is no `enabled` property).
const ENABLE_ATTEMPT = `(async () => {
	const app = window.app;
	if (!app?.plugins) return { ready: false };
	const plugins = app.plugins;
	const restricted = typeof plugins.isEnabled === 'function' ? !plugins.isEnabled() : false;
	if (restricted && typeof plugins.setEnable === 'function') {
		await plugins.setEnable(true);
	}
	// Close the trust dialog with its trust button (the one that is not mod-cancel).
	let trustClicked = false;
	for (const modal of document.querySelectorAll('.modal-container')) {
		const buttons = [...modal.querySelectorAll('.modal-button-container button, button')];
		const cancel = buttons.find((b) => b.classList.contains('mod-cancel'));
		const trust = buttons.find((b) => !b.classList.contains('mod-cancel'));
		if (buttons.length === 2 && cancel && trust) {
			trust.click();
			trustClicked = true;
		}
	}
	const id = PLUGIN_ID_PLACEHOLDER;
	if (EXPECT_PLUGIN_PLACEHOLDER && !plugins.plugins?.[id]) {
		if (typeof plugins.loadManifests === 'function') {
			await plugins.loadManifests();
		}
		if (!plugins.enabledPlugins?.has?.(id) && typeof plugins.enablePluginAndSave === 'function') {
			await plugins.enablePluginAndSave(id);
		} else if (typeof plugins.enablePlugin === 'function') {
			await plugins.enablePlugin(id);
		}
	}
	return {
		ready: true,
		communityEnabled: typeof plugins.isEnabled === 'function' ? plugins.isEnabled() : null,
		loaded: Boolean(plugins.plugins?.[id]),
		trustClicked,
	};
})()`;

async function ensurePluginEnabled(client, expectPlugin) {
	const attempt = ENABLE_ATTEMPT.replace('PLUGIN_ID_PLACEHOLDER', JSON.stringify(PLUGIN_ID)).replace(
		'EXPECT_PLUGIN_PLACEHOLDER',
		JSON.stringify(expectPlugin),
	);
	const deadline = Date.now() + PLUGIN_WAIT_TIMEOUT_MS;
	let last = null;
	while (Date.now() < deadline) {
		last = await client.evaluate(attempt);
		if (last?.ready && last.communityEnabled !== false && (!expectPlugin || last.loaded)) {
			return Boolean(last.loaded);
		}
		await sleep(1000);
	}
	throw new Error(
		`Timed out after ${PLUGIN_WAIT_TIMEOUT_MS} ms waiting for plugin "${PLUGIN_ID}" to load (last: ${JSON.stringify(last)})`,
	);
}

function parseArgs(argv) {
	let noBuildCheck = false;
	for (const arg of argv) {
		if (arg === '--no-build-check') {
			noBuildCheck = true;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return { noBuildCheck };
}

async function main() {
	const { noBuildCheck } = parseArgs(process.argv.slice(2));
	assertIsolated(VAULT_DIR);
	assertIsolated(PROFILE_DIR);
	assertIsolated(STATE_FILE);

	if (!(await fileExists(VAULT_DIR))) {
		throw new Error(`Isolated vault not found at ${VAULT_DIR}: run node scripts/gui/make-vault.mjs first`);
	}

	const { copied } = await copyPluginArtifacts(noBuildCheck);

	const existing = await readExistingState();
	let pid;
	let port = CDP_PORT;

	if (
		existing &&
		isProcessAlive(existing.pid) &&
		isIsolatedObsidian(existing.pid) &&
		(await hasObsidianTarget(existing.port ?? CDP_PORT))
	) {
		pid = existing.pid;
		port = existing.port ?? CDP_PORT;
		console.error(`Reusing running isolated Obsidian instance (pid=${pid}, port=${port})`);
	} else {
		if (!(await fileExists(OBSIDIAN_EXE))) {
			throw new Error(`Obsidian executable not found at ${OBSIDIAN_EXE} (override with LT_OBSIDIAN_EXE)`);
		}
		await writeProfileConfig();

		const args = [
			`--user-data-dir=${PROFILE_DIR}`,
			`--remote-debugging-port=${port}`,
			// Keep requestAnimationFrame running when the window is covered or the screen is locked:
			// Chromium otherwise reports document.visibilityState 'hidden' and the frame gates cannot run.
			'--disable-features=CalculateNativeWinOcclusion',
			'--disable-renderer-backgrounding',
			'--disable-background-timer-throttling',
			'--disable-backgrounding-occluded-windows',
			`obsidian://open?vault=${VAULT_ID}`,
		];
		const child = spawn(OBSIDIAN_EXE, args, {
			detached: true,
			stdio: 'ignore',
		});
		if (!child.pid) {
			throw new Error('Failed to spawn Obsidian process (no PID returned)');
		}
		child.unref();
		pid = child.pid;

		await mkdir(path.dirname(STATE_FILE), { recursive: true });
		await writeFile(
			STATE_FILE,
			JSON.stringify(
				{
					pid,
					port,
					startedAt: new Date().toISOString(),
					vault: VAULT_DIR,
					profile: PROFILE_DIR,
					exe: OBSIDIAN_EXE,
				},
				null,
				'\t',
			) + '\n',
			'utf8',
		);
	}

	await waitForObsidianTarget(port, CDP_WAIT_TIMEOUT_MS);

	let client;
	try {
		client = await connect({ port });
		const basePath = await waitForVaultBasePath(client, 30000);
		if (!isSamePath(basePath, VAULT_DIR)) {
			throw new Error(
				`SAFETY ABORT: Connected Obsidian vault "${basePath}" does not match isolated vault "${VAULT_DIR}"`,
			);
		}

		const pluginLoaded = await ensurePluginEnabled(client, copied);
		const obsidianVersion = await client.evaluate(`(() => {
			try {
				return window.electron?.ipcRenderer?.sendSync('version') ?? null;
			} catch {
				return null;
			}
		})()`);

		console.log(
			JSON.stringify({
				pid,
				port,
				vault: VAULT_DIR,
				profile: PROFILE_DIR,
				obsidianVersion,
				pluginLoaded,
			}),
		);
	} finally {
		if (client) await client.close();
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
});
