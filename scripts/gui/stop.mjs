import { access, readFile, rm } from 'node:fs/promises';
import { STATE_FILE, assertIsolated } from './paths.mjs';
import { isIsolatedObsidian } from './proc.mjs';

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
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err?.code === 'EPERM';
	}
}

async function main() {
	assertIsolated(STATE_FILE);

	if (!(await fileExists(STATE_FILE))) {
		console.log(JSON.stringify({ stopped: false, reason: 'No state.json found' }));
		return;
	}

	let state;
	try {
		state = JSON.parse(await readFile(STATE_FILE, 'utf8'));
	} catch (err) {
		await rm(STATE_FILE, { force: true });
		throw new Error(`Invalid state.json (removed): ${err instanceof Error ? err.message : String(err)}`);
	}

	const pid = state?.pid;
	if (!Number.isInteger(pid) || pid <= 0) {
		await rm(STATE_FILE, { force: true });
		throw new Error(`Invalid pid in state.json: ${String(pid)}`);
	}

	if (isProcessAlive(pid) && !isIsolatedObsidian(pid)) {
		// The pid was reused by another program or belongs to a non-isolated
		// Obsidian. Never kill it; drop the stale record instead.
		await rm(STATE_FILE, { force: true });
		throw new Error(`Refusing to stop pid ${pid}: it is not the isolated Obsidian started by launch.mjs (stale state.json removed)`);
	}

	let alreadyExited = false;
	try {
		process.kill(pid);
	} catch (err) {
		if (err?.code === 'ESRCH') {
			alreadyExited = true;
		} else {
			throw err;
		}
	}

	if (!alreadyExited) {
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline && isProcessAlive(pid)) {
			await sleep(200);
		}
	}

	await rm(STATE_FILE, { force: true });
	console.log(
		JSON.stringify({
			stopped: true,
			pid,
			alreadyExited,
			stillAlive: !alreadyExited && isProcessAlive(pid),
		}),
	);
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
});
