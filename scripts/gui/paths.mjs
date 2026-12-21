import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');
export const GUI_ROOT = path.join(REPO_ROOT, 'artifacts', 'gui');
export const VAULT_DIR = path.join(GUI_ROOT, 'vault');
export const VAULT_SCALE_DIR = path.join(GUI_ROOT, 'vault-scale');
export const PROFILE_DIR = path.join(GUI_ROOT, 'profile');
export const SHOTS_DIR = path.join(GUI_ROOT, 'shots');
export const RUNS_DIR = path.join(GUI_ROOT, 'runs');
export const STATE_FILE = path.join(GUI_ROOT, 'state.json');
export const EXPECTED_FILE = path.join(GUI_ROOT, 'expected.json');
export const EXPECTED_SCALE_FILE = path.join(GUI_ROOT, 'expected-scale.json');

export const PLUGIN_ID = 'link-triptych';
export const VAULT_ID = 'lt-gui-vault';
export const PLUGIN_ARTIFACTS = ['main.js', 'manifest.json', 'styles.css'];

export const DEFAULT_CDP_PORT = 9334;
export const DEFAULT_OBSIDIAN_EXE = 'C:/Program Files/Obsidian/Obsidian.exe';

function parsePort(raw) {
	if (raw === undefined || raw === '') return DEFAULT_CDP_PORT;
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`Invalid LT_CDP_PORT value: ${raw}`);
	}
	return port;
}

export const CDP_PORT = parsePort(process.env.LT_CDP_PORT);
export const OBSIDIAN_EXE = process.env.LT_OBSIDIAN_EXE || DEFAULT_OBSIDIAN_EXE;

// A second guard behind the containment check below: the default Obsidian profile lives under AppData.
const FORBIDDEN_SEGMENTS = [
	/appdata/i,
];

function normalizeForCompare(targetPath) {
	const resolved = path.resolve(targetPath);
	const trimmed = resolved.replace(/[\\/]+$/, '');
	return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

function findForbiddenSegment(rawPath) {
	const segments = String(rawPath).split(/[\\/]+/).filter(Boolean);
	for (const segment of segments) {
		for (const pattern of FORBIDDEN_SEGMENTS) {
			if (pattern.test(segment)) {
				return segment;
			}
		}
	}
	return null;
}

/**
 * Ensures targetPath is strictly inside <repo>/artifacts/gui/ and contains no
 * AppData segment (where the default Obsidian profile lives).
 */
export function assertIsolated(targetPath) {
	if (typeof targetPath !== 'string' || targetPath.trim() === '') {
		throw new Error('assertIsolated requires a non-empty path string');
	}
	const badRaw = findForbiddenSegment(targetPath);
	if (badRaw) {
		throw new Error(`Refusing non-isolated path containing forbidden segment "${badRaw}": ${targetPath}`);
	}
	const resolved = path.resolve(targetPath);
	const badResolved = findForbiddenSegment(resolved);
	if (badResolved) {
		throw new Error(`Refusing non-isolated resolved path containing forbidden segment "${badResolved}": ${resolved}`);
	}
	const rootCmp = normalizeForCompare(GUI_ROOT);
	const targetCmp = normalizeForCompare(resolved);
	const rel = path.relative(rootCmp, targetCmp);
	if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
		throw new Error(`Path is outside isolated GUI root (${GUI_ROOT}): ${resolved}`);
	}
	return resolved;
}

export function isSamePath(a, b) {
	if (!a || !b) return false;
	return normalizeForCompare(a) === normalizeForCompare(b);
}

export function getPluginDir(vaultDir = VAULT_DIR) {
	return assertIsolated(path.join(vaultDir, '.obsidian', 'plugins', PLUGIN_ID));
}
