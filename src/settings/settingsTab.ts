import {
	PluginSettingTab, Setting, setTooltip, type Plugin, type SettingDefinitionItem,
	type SettingDropdownControl, type SettingSliderControl, type SettingToggleControl,
} from 'obsidian';
import type { MessageKey } from '../i18n';
import { verbexAvailable } from '../model/verbexNotes';
import type { Translator } from '../view/cardList';
import { DEFAULT_SETTINGS, type LinkTriptychSettings } from './schema';

type KeysOf<T> = { [K in keyof LinkTriptychSettings]: LinkTriptychSettings[K] extends T ? K : never }[keyof LinkTriptychSettings];
type SettingKey = Exclude<keyof LinkTriptychSettings, 'schemaVersion'>;
type Control = SettingToggleControl<KeysOf<boolean>>
	| SettingSliderControl<Exclude<KeysOf<number>, 'schemaVersion'>>
	| SettingDropdownControl<KeysOf<string>>;

interface Section {
	heading?: MessageKey;
	controls: Control[];
}

/** Displays and persists the plugin's settings with Obsidian controls. */
export class TriptychSettingsTab extends PluginSettingTab {
	constructor(
		plugin: Plugin,
		private readonly t: Translator,
		private readonly current: () => LinkTriptychSettings,
		private readonly save: (partial: Partial<LinkTriptychSettings>) => Promise<void>,
	) {
		super(plugin.app, plugin);
	}

	/** Provides searchable settings on Obsidian versions with the declarative API. */
	override getSettingDefinitions(): SettingDefinitionItem[] {
		return this.sections().map(({ heading, controls }) => ({
			type: 'group',
			heading: heading && this.t(heading),
			items: controls.map(control => ({
				...this.labels(control.key), control,
				...(control.key === 'showSimilarNotes' && { visible: () => verbexAvailable(this.app) }),
			})),
		}));
	}

	/** Reads a saved value for a declarative control. */
	override getControlValue(key: string): unknown {
		return this.hasSetting(key) ? this.current()[key] : undefined;
	}

	/** Persists a value through the same migration path as legacy controls. */
	override async setControlValue(key: string, value: unknown): Promise<void> {
		if (this.hasSetting(key)) await this.save({ [key]: value });
	}

	/** Renders equivalent controls on Obsidian versions before 1.13. */
	override display(): void {
		this.containerEl.empty();
		for (const { heading, controls } of this.sections()) {
			if (heading) new Setting(this.containerEl).setName(this.t(heading)).setHeading();
			for (const control of controls) {
				if (control.key !== 'showSimilarNotes' || verbexAvailable(this.app)) this.legacyControl(control);
			}
		}
	}

	private hasSetting(key: string): key is SettingKey {
		return key !== 'schemaVersion' && Object.hasOwn(DEFAULT_SETTINGS, key);
	}

	private labels(key: SettingKey): { name: string; desc: string } {
		return { name: this.t(`${key}Name`), desc: this.t(`${key}Description`) };
	}

	private sections(): Section[] {
		const toggle = (key: KeysOf<boolean>): Control => ({ type: 'toggle', key });
		const slider = (key: Exclude<KeysOf<number>, 'schemaVersion'>, min: number, max: number, step = 1): Control => (
			{ type: 'slider', key, min, max, step }
		);
		const dropdown = <K extends KeysOf<string>>(key: K, labels: Record<LinkTriptychSettings[K], MessageKey>): Control => {
			const options = Object.fromEntries(Object.entries(labels).map(([value, label]) => [value, this.t(label as MessageKey)]));
			return { type: 'dropdown', key, options };
		};
		return [
			{ controls: [
				dropdown('autoEnable', { off: 'autoEnableOff', markdown: 'autoEnableMarkdown' }),
				dropdown('defaultPanes', { both: 'viewBoth', left: 'viewBacklinks', right: 'viewOutlinks' }),
				toggle('showHeaderButton'),
				toggle('showSimilarNotes'),
				toggle('includeEmbeds'),
				toggle('includeFrontmatterLinks'),
				slider('maxCardsPerSide', 20, 1000),
			] },
			{ heading: 'backlinksTitle', controls: [
				slider('leftWidth', 200, 560),
				slider('snippetMaxChars', 80, 1000),
				dropdown('backlinkSort', { modified: 'backlinkSortModified', name: 'backlinkSortNameOption' }),
				slider('titleGroupLimit', 1, 100),
			] },
			{ heading: 'outlinksTitle', controls: [
				slider('rightWidth', 200, 560),
				toggle('showUnresolved'),
				dropdown('previewRendering', { text: 'previewRenderingText', markdown: 'previewRenderingMarkdown' }),
				slider('previewMaxChars', 100, 3000),
				slider('repeatDistanceLines', 5, 500),
			] },
			{ heading: 'syncScrollName', controls: [
				toggle('syncScroll'),
				toggle('resyncOnCenterScroll'),
				slider('resyncMs', 0, 1000),
				slider('animationMs', 0, 1500),
				slider('edgeOpacity', 0.1, 1, 0.05),
				slider('maxEdges', 50, 2000),
			] },
		];
	}

	private legacyControl(control: Control): void {
		const { key } = control;
		const { name, desc } = this.labels(key);
		const value = this.current()[key];
		// Legacy controls drop the returned promise, so a failed save is reported here.
		const save = (next: boolean | number | string): void => {
			this.save({ [key]: next }).catch(error => console.error(error));
		};
		const row = new Setting(this.containerEl).setName(name).setDesc(desc);
		switch (control.type) {
			case 'toggle':
				row.addToggle(toggle => toggle.setValue(Boolean(value)).onChange(save));
				break;
			case 'dropdown':
				row.addDropdown(dropdown => dropdown.addOptions(control.options).setValue(String(value)).onChange(save));
				break;
			case 'slider':
				row.addSlider(slider => {
					slider.setLimits(control.min, control.max, control.step).setValue(Number(value));
					const updateTooltip = () => setTooltip(slider.sliderEl, slider.getValuePretty());
					updateTooltip();
					slider.sliderEl.addEventListener('input', updateTooltip);
					slider.onChange(save);
				});
		}
	}
}
