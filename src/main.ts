import { getLanguage, Plugin, View, type MarkdownView } from 'obsidian';
import { anchorHighlightExtension } from './editor/anchorHighlight';
import { EditorRegistry } from './editor/editorRegistry';
import { createTranslator } from './i18n';
import { migrateSettings, type LinkTriptychSettings } from './settings/schema';
import { TriptychSettingsTab } from './settings/settingsTab';
import { createEditorBridge, TriptychManager } from './view/triptychManager';

const showCommands = [
	['show-both', 'commandShowBoth', 'both'],
	['show-backlinks', 'commandShowBacklinks', 'left'],
	['show-outlinks', 'commandShowOutlinks', 'right'],
] as const;

/** Activates Link Triptych and owns the plugin's persisted settings. */
export default class LinkTriptychPlugin extends Plugin {
	private currentSettings = migrateSettings(null);
	private manager: TriptychManager | null = null;
	private saving: Promise<void> = Promise.resolve();
	private unloaded = false;

	/** Loads settings and registers editors, commands and UI. */
	override async onload(): Promise<void> {
		const raw: unknown = await this.loadData();
		if (this.unloaded) return;
		this.currentSettings = migrateSettings(raw);
		const t = createTranslator(getLanguage());
		const registry = new EditorRegistry<MarkdownView>();
		this.registerEditorExtension([createEditorBridge(registry), anchorHighlightExtension()]);
		this.registerHoverLinkSource(this.manifest.id, { display: this.manifest.name, defaultMod: true });
		const manager = new TriptychManager(this, this.currentSettings, t, registry);
		this.manager = manager;
		const workspace = this.app.workspace;
		this.addCommand({
			id: 'toggle',
			name: t('commandToggle'),
			checkCallback: checking => {
				const leaf = workspace.getActiveViewOfType(View)?.leaf ?? null;
				if (!manager.canToggle(leaf)) return false;
				if (!checking) manager.toggle(leaf);
				return true;
			},
		});
		for (const [id, label, panes] of showCommands) {
			this.addCommand({
				id,
				name: t(label),
				checkCallback: checking => {
					const leaf = workspace.getActiveViewOfType(View)?.leaf ?? null;
					if (!manager.canToggle(leaf)) return false;
					if (!checking) manager.show(leaf, panes);
					return true;
				},
			});
		}
		this.addCommand({
			id: 'resync',
			name: t('commandResync'),
			checkCallback: checking => {
				const leaf = workspace.getActiveViewOfType(View)?.leaf;
				if (!leaf || !manager.canResync(leaf)) return false;
				if (!checking) manager.resync(leaf);
				return true;
			},
		});
		this.addCommand({
			id: 'focus-backlinks',
			name: t('commandFocusBacklinks'),
			checkCallback: checking => manager.focusPane('left', checking),
		});
		this.addCommand({
			id: 'focus-outlinks',
			name: t('commandFocusOutlinks'),
			checkCallback: checking => manager.focusPane('right', checking),
		});
		const ribbon = this.addRibbonIcon('columns-3', t('ribbonTooltip'), () => {
			const leaf = workspace.getActiveViewOfType(View)?.leaf ?? null;
			manager.openMenu(leaf, ribbon, 'beside');
		});
		this.addSettingTab(new TriptychSettingsTab(this, t, () => this.currentSettings, partial => this.saveSettings(partial)));
	}

	/** Releases the manager before Obsidian removes the editor extensions. */
	override onunload(): void {
		this.unloaded = true;
		this.manager?.dispose();
		this.manager = null;
	}

	/** Merges and saves settings in the same order as the control changes. */
	saveSettings(partial: Partial<LinkTriptychSettings>): Promise<void> {
		const save = this.saving.then(async () => {
			if (this.unloaded) return;
			const settings = migrateSettings({ ...this.currentSettings, ...partial });
			await this.saveData(settings);
			if (this.unloaded) return;
			this.currentSettings = settings;
			this.manager?.updateSettings(settings);
		});
		this.saving = save.catch(() => {});
		return save;
	}

	/** Reports triptych runtime counts for the isolated GUI checks. */
	debugStats(): ReturnType<TriptychManager['debugStats']> {
		return this.manager?.debugStats() ?? {
			controllers: 0,
			mounted: 0,
			registeredEditors: 0,
			frames: 0,
			lastFrame: { readMs: 0, computeMs: 0, writeMs: 0 },
			observers: 0,
			edges: 0,
			sync: [],
		};
	}
}
