import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, migrateSettings, SETTINGS_SCHEMA_VERSION } from '../../src/settings/schema';

const expectedDefaults = {
	schemaVersion: 1,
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
};

it('publishes frozen defaults and schema version 1', () => {
	expect(SETTINGS_SCHEMA_VERSION).toBe(1);
	expect(DEFAULT_SETTINGS).toEqual(expectedDefaults);
	expect(Object.isFrozen(DEFAULT_SETTINGS)).toBe(true);
});

it.each([undefined, null, [], 'markdown', {}, 42])('returns a fresh default copy for %j', (raw) => {
	const result = migrateSettings(raw);
	expect(result).toEqual(expectedDefaults);
	expect(result).not.toBe(DEFAULT_SETTINGS);
	result.leftWidth = 200;
	expect(DEFAULT_SETTINGS.leftWidth).toBe(300);
});

it.each([
	'showHeaderButton', 'showSimilarNotes', 'showUnresolved', 'includeEmbeds', 'includeFrontmatterLinks', 'syncScroll', 'resyncOnCenterScroll',
] as const)('accepts only booleans for %s', (key) => {
	expect(migrateSettings({ [key]: false })[key]).toBe(false);
	expect(migrateSettings({ [key]: true })[key]).toBe(true);
	for (const invalid of ['false', 0, null, {}]) {
		expect(migrateSettings({ [key]: invalid })[key]).toBe(true);
	}
});

it.each([
	['autoEnable', 'off', 'markdown'],
	['previewRendering', 'text', 'markdown'],
	['backlinkSort', 'modified', 'name'],
] as const)('validates the allowed values for %s', (key, fallback, alternative) => {
	expect(migrateSettings({ [key]: fallback })[key]).toBe(fallback);
	expect(migrateSettings({ [key]: alternative })[key]).toBe(alternative);
	for (const invalid of [alternative.toUpperCase(), 'unknown', 1, true, null]) {
		expect(migrateSettings({ [key]: invalid })[key]).toBe(fallback);
	}
});

it.each([
	['leftWidth', 200, 560],
	['rightWidth', 200, 560],
	['previewMaxChars', 100, 3000],
	['snippetMaxChars', 80, 1000],
	['titleGroupLimit', 1, 100],
	['repeatDistanceLines', 5, 500],
	['resyncMs', 0, 1000],
	['animationMs', 0, 1500],
	['maxCardsPerSide', 20, 1000],
	['maxEdges', 50, 2000],
] as const)('rounds then validates integer setting %s', (key, min, max) => {
	for (const value of [min, max]) expect(migrateSettings({ [key]: value })[key]).toBe(value);
	expect(migrateSettings({ [key]: min - 0.4 })[key]).toBe(min);
	expect(migrateSettings({ [key]: max + 0.4 })[key]).toBe(max);
	expect(migrateSettings({ [key]: min + 0.5 })[key]).toBe(min + 1);
	for (const invalid of [min - 0.51, max + 0.5, String(min), true, null, NaN, Infinity, -Infinity]) {
		expect(migrateSettings({ [key]: invalid })[key]).toBe(expectedDefaults[key]);
	}
});

it('validates edge opacity without rounding', () => {
	for (const value of [0.1, 0.357, 1]) expect(migrateSettings({ edgeOpacity: value }).edgeOpacity).toBe(value);
	for (const invalid of [0.0999, 1.0001, '0.5', false, null, NaN, Infinity]) {
		expect(migrateSettings({ edgeOpacity: invalid }).edgeOpacity).toBe(0.35);
	}
});

it('validates the default panes and falls back to both', () => {
	for (const value of ['both', 'left', 'right']) expect(migrateSettings({ defaultPanes: value }).defaultPanes).toBe(value);
	for (const value of ['note', 'LEFT', false, null]) expect(migrateSettings({ defaultPanes: value }).defaultPanes).toBe('both');
});

it('drops unknown keys, keeps valid fields from a future version and preserves the input', () => {
	const raw = Object.freeze({ schemaVersion: 99, leftWidth: 212.8, rightWidth: 900, syncScroll: false, extra: 'ignore' });
	expect(migrateSettings(raw)).toEqual({ ...expectedDefaults, leftWidth: 213, syncScroll: false });
	expect(raw).toEqual({ schemaVersion: 99, leftWidth: 212.8, rightWidth: 900, syncScroll: false, extra: 'ignore' });
	expect(migrateSettings({ schemaVersion: '1' })).toEqual(expectedDefaults);
});
