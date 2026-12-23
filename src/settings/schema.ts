import type { Panes } from '../core/types';

export const SETTINGS_SCHEMA_VERSION = 1;

export interface LinkTriptychSettings {
	schemaVersion: typeof SETTINGS_SCHEMA_VERSION;
	autoEnable: 'off' | 'markdown';
	defaultPanes: Panes;
	showHeaderButton: boolean;
	showSimilarNotes: boolean;
	leftWidth: number;
	rightWidth: number;
	showUnresolved: boolean;
	includeEmbeds: boolean;
	includeFrontmatterLinks: boolean;
	previewRendering: 'text' | 'markdown';
	previewMaxChars: number;
	snippetMaxChars: number;
	backlinkSort: 'modified' | 'name';
	titleGroupLimit: number;
	repeatDistanceLines: number;
	syncScroll: boolean;
	resyncOnCenterScroll: boolean;
	resyncMs: number;
	animationMs: number;
	edgeOpacity: number;
	maxCardsPerSide: number;
	maxEdges: number;
}

export const DEFAULT_SETTINGS: Readonly<LinkTriptychSettings> = Object.freeze({
	schemaVersion: SETTINGS_SCHEMA_VERSION,
	autoEnable: 'off',
	defaultPanes: 'both',
	showHeaderButton: true,
	showSimilarNotes: true,
	leftWidth: 300,
	rightWidth: 300,
	showUnresolved: true,
	includeEmbeds: true,
	includeFrontmatterLinks: true,
	previewRendering: 'text',
	previewMaxChars: 500,
	snippetMaxChars: 280,
	backlinkSort: 'modified',
	titleGroupLimit: 8,
	repeatDistanceLines: 30,
	syncScroll: true,
	resyncOnCenterScroll: true,
	resyncMs: 250,
	animationMs: 420,
	edgeOpacity: 0.35,
	maxCardsPerSide: 200,
	maxEdges: 300,
});

function booleanSetting(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function enumSetting<T extends string>(value: unknown, fallback: T, ...alternatives: T[]): T {
	return alternatives.find(alternative => value === alternative) ?? fallback;
}

function numberSetting(value: unknown, fallback: number, min: number, max: number, integer = true): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	const candidate = integer ? Math.round(value) : value;
	return candidate >= min && candidate <= max ? candidate + 0 : fallback;
}

export function migrateSettings(raw: unknown): LinkTriptychSettings {
	const defaults = DEFAULT_SETTINGS;
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...defaults };

	// Apply future version-specific migrations here before validating the known settings.
	const data = { ...raw } as Record<string, unknown>;
	return {
		schemaVersion: SETTINGS_SCHEMA_VERSION,
		autoEnable: enumSetting(data.autoEnable, defaults.autoEnable, 'markdown'),
		defaultPanes: enumSetting(data.defaultPanes, defaults.defaultPanes, 'left', 'right'),
		showHeaderButton: booleanSetting(data.showHeaderButton, defaults.showHeaderButton),
		showSimilarNotes: booleanSetting(data.showSimilarNotes, defaults.showSimilarNotes),
		leftWidth: numberSetting(data.leftWidth, defaults.leftWidth, 200, 560),
		rightWidth: numberSetting(data.rightWidth, defaults.rightWidth, 200, 560),
		showUnresolved: booleanSetting(data.showUnresolved, defaults.showUnresolved),
		includeEmbeds: booleanSetting(data.includeEmbeds, defaults.includeEmbeds),
		includeFrontmatterLinks: booleanSetting(data.includeFrontmatterLinks, defaults.includeFrontmatterLinks),
		previewRendering: enumSetting(data.previewRendering, defaults.previewRendering, 'markdown'),
		previewMaxChars: numberSetting(data.previewMaxChars, defaults.previewMaxChars, 100, 3000),
		snippetMaxChars: numberSetting(data.snippetMaxChars, defaults.snippetMaxChars, 80, 1000),
		backlinkSort: enumSetting(data.backlinkSort, defaults.backlinkSort, 'name'),
		titleGroupLimit: numberSetting(data.titleGroupLimit, defaults.titleGroupLimit, 1, 100),
		repeatDistanceLines: numberSetting(data.repeatDistanceLines, defaults.repeatDistanceLines, 5, 500),
		syncScroll: booleanSetting(data.syncScroll, defaults.syncScroll),
		resyncOnCenterScroll: booleanSetting(data.resyncOnCenterScroll, defaults.resyncOnCenterScroll),
		resyncMs: numberSetting(data.resyncMs, defaults.resyncMs, 0, 1000),
		animationMs: numberSetting(data.animationMs, defaults.animationMs, 0, 1500),
		edgeOpacity: numberSetting(data.edgeOpacity, defaults.edgeOpacity, 0.1, 1, false),
		maxCardsPerSide: numberSetting(data.maxCardsPerSide, defaults.maxCardsPerSide, 20, 1000),
		maxEdges: numberSetting(data.maxEdges, defaults.maxEdges, 50, 2000),
	};
}
