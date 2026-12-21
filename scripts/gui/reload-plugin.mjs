import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { connect } from './cdp.mjs';
import {
	CDP_PORT,
	PLUGIN_ARTIFACTS,
	PLUGIN_ID,
	REPO_ROOT,
	STATE_FILE,
	VAULT_DIR,
	assertIsolated,
	getPluginDir,
	isSamePath,
} from './paths.mjs';

// Note: Hot-reloading via disablePluginAndSave/enablePluginAndSave is fast for
// incremental edits, but structural changes that alter tab state, CM6 editor
// extensions, or module-level state may require a full Obsidian restart
// (node scripts/gui/stop.mjs && node scripts/gui/launch.mjs) to take effect.

async function fileExists(targetPath) {
	try {
		await access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function sha256File(filePath) {
	const bytes = await readFile(filePath);
	return createHash('sha256').update(bytes).digest('hex');
}

async function resolvePort() {
	if (await fileExists(STATE_FILE)) {
		try {
			const state = JSON.parse(await readFile(STATE_FILE, 'utf8'));
			if (Number.isInteger(state?.port)) return state.port;
		} catch {
			// Fall back to configured CDP_PORT.
		}
	}
	return CDP_PORT;
}

async function main() {
	assertIsolated(VAULT_DIR);

	const missing = [];
	for (const name of PLUGIN_ARTIFACTS) {
		if (!(await fileExists(path.join(REPO_ROOT, name)))) {
			missing.push(name);
		}
	}
	if (missing.length > 0) {
		throw new Error(`Missing build artifact(s) (${missing.join(', ')}): run npm.cmd run build first`);
	}

	const pluginDir = getPluginDir(VAULT_DIR);
	await mkdir(pluginDir, { recursive: true });
	const hashes = {};
	for (const name of PLUGIN_ARTIFACTS) {
		const src = path.join(REPO_ROOT, name);
		const dest = assertIsolated(path.join(pluginDir, name));
		await copyFile(src, dest);
		hashes[name] = await sha256File(dest);
		console.error(`Copied ${name} -> ${dest} (sha256: ${hashes[name]})`);
	}

	const port = await resolvePort();
	let client;
	try {
		client = await connect({ port });
		const basePath = await client.evaluate(`window.app?.vault?.adapter?.basePath ?? null`);
		if (!isSamePath(basePath, VAULT_DIR)) {
			throw new Error(
				`SAFETY ABORT: Connected Obsidian vault "${basePath}" does not match isolated vault "${VAULT_DIR}"`,
			);
		}

		const result = await client.evaluate(`(async () => {
			const id = ${JSON.stringify(PLUGIN_ID)};
			if (typeof window.app.plugins.loadManifests === 'function') {
				await window.app.plugins.loadManifests();
			}
			await window.app.plugins.disablePluginAndSave(id);
			await window.app.plugins.enablePluginAndSave(id);
			return {
				reloaded: true,
				pluginLoaded: Boolean(window.app?.plugins?.plugins?.[id]),
				version: window.app?.plugins?.manifests?.[id]?.version ?? null,
			};
		})()`);

		console.log(JSON.stringify({ ...result, hashes }));
		if (!result?.pluginLoaded) {
			process.exitCode = 1;
		}
	} finally {
		if (client) await client.close();
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
});
