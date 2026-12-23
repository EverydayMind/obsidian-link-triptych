// @vitest-environment jsdom
import { type App, type Plugin } from 'obsidian';
import { beforeAll, expect, it, vi } from 'vitest';
import { createTranslator } from '../../src/i18n';
import { DEFAULT_SETTINGS } from '../../src/settings/schema';
import { TriptychSettingsTab } from '../../src/settings/settingsTab';
import { installObsidianDom } from '../mocks/obsidianDom';

beforeAll(() => installObsidianDom(window));

it('evaluates Verbex visibility on each display even when the declarative definition was indexed earlier', () => {
	const plugins: Record<string, unknown> = {};
	const app = { plugins: { plugins } } as unknown as App;
	const t = createTranslator('en');
	const tab = new TriptychSettingsTab({ app } as Plugin, t, () => DEFAULT_SETTINGS, vi.fn());
	const [group] = tab.getSettingDefinitions();
	if (!group || !('items' in group) || !group.items) throw new Error('Expected a settings group');
	const names = group.items.map(item => 'name' in item ? item.name : undefined);
	const index = names.indexOf(t('showSimilarNotesName'));
	expect(names[index - 1]).toBe(t('showHeaderButtonName'));
	const definition = group.items[index];
	if (!definition || !('visible' in definition) || typeof definition.visible !== 'function') throw new Error('Expected a dynamic visibility filter');
	expect(definition.visible()).toBe(false);
	tab.display();
	expect(tab.containerEl.textContent).not.toContain(t('showSimilarNotesName'));
	plugins.verbex = { getRelatedNotesBase() {} };
	expect(definition.visible()).toBe(true);
	tab.display();
	expect(tab.containerEl.textContent).toContain(t('showSimilarNotesName'));
	delete plugins.verbex;
	expect(definition.visible()).toBe(false);
	tab.display();
	expect(tab.containerEl.textContent).not.toContain(t('showSimilarNotesName'));
});
