import { execFileSync } from 'node:child_process';
import { PROFILE_DIR } from './paths.mjs';

/**
 * Reads the command line of a process on Windows. Returns null when the
 * process does not exist or the query fails.
 */
export function readCommandLine(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return null;
	if (process.platform !== 'win32') return null;
	try {
		const out = execFileSync(
			'powershell.exe',
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
			],
			{ encoding: 'utf8', windowsHide: true, timeout: 15000 },
		);
		const line = out.trim();
		return line.length > 0 ? line : null;
	} catch {
		return null;
	}
}

/**
 * True only when pid is a live process that was started with our isolated
 * profile (--user-data-dir=<artifacts/gui/profile>). A reused pid that now
 * belongs to another program, or the user's own Obsidian, is rejected.
 */
export function isIsolatedObsidian(pid) {
	const line = readCommandLine(pid);
	if (!line) return false;
	const haystack = line.replace(/\//g, '\\').toLowerCase();
	const needle = `--user-data-dir=${PROFILE_DIR}`.replace(/\//g, '\\').toLowerCase();
	return haystack.includes(needle);
}
