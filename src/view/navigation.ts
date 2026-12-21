/** Destination selected for a card activation. */
export type OpenDecision =
	| { kind: 'none' }
	| { kind: 'same-leaf'; path: string; subpath: string | null }
	| { kind: 'new-tab'; path: string }
	| { kind: 'mod'; path: string; paneType: 'tab' | 'split' | 'window' | true };

/** Chooses a destination without resolving or opening a file. */
export function decideOpen(input: {
	resolved: boolean;
	path: string | null;
	extension: string;
	subpath: string | null;
	mod: 'tab' | 'split' | 'window' | boolean;
	leafPinned: boolean;
}): OpenDecision {
	const { resolved, path, extension, subpath, mod, leafPinned } = input;
	if (!resolved || !path) return { kind: 'none' };
	if (mod !== false) return { kind: 'mod', path, paneType: mod };
	if (extension.toLowerCase() !== 'md' || leafPinned) return { kind: 'new-tab', path };
	return { kind: 'same-leaf', path, subpath };
}
