import type { MarkdownPostProcessor } from 'obsidian';

// A small test double for lifecycle cleanup and recording registrations, not a full Obsidian runtime.
export class Component {
	private loaded = false;
	private children: Component[] = [];
	private cleanups: Array<() => void> = [];
	load(): void {
		if (this.loaded) return;
		this.loaded = true;
		this.onload();
		for (const child of this.children) child.load();
	}
	unload(): void {
		if (!this.loaded) return;
		this.loaded = false;
		this.onunload();
		for (const child of this.children) child.unload();
		for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
	}
	onload(): void {}
	onunload(): void {}
	addChild<T extends Component>(child: T): T {
		this.children.push(child);
		if (this.loaded) child.load();
		return child;
	}
	removeChild<T extends Component>(child: T): T {
		this.children = this.children.filter((item) => item !== child);
		child.unload();
		return child;
	}
	register(cleanup: () => void): void { this.cleanups.push(cleanup); }
	registerEvent(event: { off(): void }): void { this.register(() => event.off()); }
	registerDomEvent(element: EventTarget, type: string, callback: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void {
		element.addEventListener(type, callback, options);
		this.register(() => element.removeEventListener(type, callback, options));
	}
	registerInterval(id: number): number { this.register(() => clearInterval(id)); return id; }
}

export class Plugin extends Component {
	readonly registrations: unknown[] = [];
	readonly postProcessors = new Set<MarkdownPostProcessor>();
	private data: unknown = null;
	constructor(public app: unknown, public manifest: unknown) { super(); }
	async loadData(): Promise<unknown> { return this.data; }
	async saveData(data: unknown): Promise<void> { this.data = data; }
	addCommand(command: unknown): void { this.registrations.push(command); }
	addRibbonIcon(...args: unknown[]): void { this.registrations.push(args); }
	addSettingTab(tab: unknown): void { this.registrations.push(tab); }
	// Tests invoke these explicitly instead of running Obsidian's Markdown renderer.
	registerMarkdownPostProcessor(processor: MarkdownPostProcessor): MarkdownPostProcessor {
		this.postProcessors.add(processor);
		this.register(() => this.postProcessors.delete(processor));
		return processor;
	}
}
export class Notice {
	static messages: string[] = [];
	constructor(public message: string) { Notice.messages.push(message); }
}

// Mounts the modal and runs its hooks synchronously, without Obsidian's focus trap or animation.
export class Modal {
	readonly containerEl = document.createElement('div');
	readonly modalEl = this.containerEl.createDiv();
	readonly titleEl = this.modalEl.createDiv();
	readonly contentEl = this.modalEl.createDiv();
	constructor(public app: unknown) {}
	open(): void {
		document.body.appendChild(this.containerEl);
		this.onOpen();
	}
	close(): void {
		this.containerEl.remove();
		this.onClose();
	}
	setTitle(title: string): this {
		this.titleEl.setText(title);
		return this;
	}
	onOpen(): void {}
	onClose(): void {}
}

export class MarkdownView {}

// Records setting names in the DOM without rendering Obsidian's controls.
export class PluginSettingTab {
	readonly containerEl = document.createElement('div');
	constructor(public app: unknown) {}
}

export class Setting {
	private readonly nameEl: HTMLElement;
	constructor(parent: HTMLElement) { this.nameEl = parent.createDiv(); }
	setName(name: string): this { this.nameEl.setText(name); return this; }
	setDesc(): this { return this; }
	setHeading(): this { return this; }
	addToggle(): this { return this; }
	addDropdown(): this { return this; }
	addSlider(): this { return this; }
}

export function setTooltip(): void {}

// Records the menu without rendering UI or dispatching native menu events.
class MenuItem {
	title = '';
	icon = '';
	checked = false;
	click: () => void = () => {};

	setTitle(title: string): this { this.title = title; return this; }
	setIcon(icon: string): this { this.icon = icon; return this; }
	setChecked(checked: boolean): this { this.checked = checked; return this; }
	onClick(click: () => void): this { this.click = click; return this; }
}

export class Menu {
	static last: Menu | undefined;
	readonly items: MenuItem[] = [];
	position: { x: number; y: number } | undefined;
	doc: Document | undefined;
	hideCalls = 0;

	addItem(configure: (item: MenuItem) => void): this {
		const item = new MenuItem();
		configure(item);
		this.items.push(item);
		return this;
	}
	showAtPosition(position: { x: number; y: number }, doc?: Document): this {
		Menu.last = this;
		this.position = position;
		this.doc = doc;
		return this;
	}
	hide(): this { this.hideCalls++; return this; }
}

/** Records key bindings and lets jsdom tests exercise the active scope. */
export class Scope {
	private readonly handlers = new Map<string | null, () => boolean>();

	register(_modifiers: string[] | null, key: string | null, handler: () => boolean): void {
		this.handlers.set(key, handler);
	}

	handle(key: string): boolean | undefined {
		return (this.handlers.get(key) ?? this.handlers.get(null))?.();
	}
}

export class TFile {
	name: string;
	basename: string;
	extension: string;
	constructor(public path: string) {
		this.name = path.split('/').pop() ?? '';
		const dot = this.name.lastIndexOf('.');
		this.basename = dot < 0 ? this.name : this.name.slice(0, dot);
		this.extension = dot < 0 ? '' : this.name.slice(dot + 1);
	}
}
export function parseLinktext(linktext: string): { path: string; subpath: string } {
	const hash = linktext.indexOf('#');
	return hash < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, hash), subpath: linktext.slice(hash) };
}
export function requireApiVersion(): boolean { return true; }

/** Records the icon name in jsdom without mounting Obsidian's icon SVG. */
export function setIcon(parent: HTMLElement, icon: string): void {
	parent.dataset.icon = icon;
}

/** Mimics file path extraction for synthetic links. */
export function getLinkpath(linktext: string): string {
	return parseLinktext(linktext).path;
}

/** Approximates Obsidian heading matching for the synthetic fixtures. */
export function stripHeading(heading: string): string {
	return heading.trim().toLowerCase();
}

/** Renders inert text by default so tests can control async rendering. */
export class MarkdownRenderer {
	static render(_app: unknown, markdown: string, el: HTMLElement): Promise<void> {
		el.setText(markdown);
		return Promise.resolve();
	}
}
