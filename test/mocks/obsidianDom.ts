type DomWindow = Window & {
	Node: typeof Node;
	Element: typeof Element;
	HTMLElement: typeof HTMLElement;
	SVGElement: typeof SVGElement;
};

interface CreateOptions {
	cls?: string | string[];
	text?: string;
	attr?: Record<string, string | number | boolean>;
}

const installed = new WeakSet<Window>();
const migrationListeners = new WeakMap<HTMLElement, Set<(win: Window) => void>>();

/** Implements the Obsidian DOM helpers used by view tests on a jsdom window. */
export function installObsidianDom(win: Window): void {
	if (installed.has(win)) return;
	installed.add(win);
	const { Node, Element, HTMLElement, SVGElement } = win as DomWindow;
	Object.defineProperties(Node.prototype, {
		win: { get(this: Node) { return this.ownerDocument?.defaultView ?? win; } },
		doc: { get(this: Node) { return this.ownerDocument ?? win.document; } },
	});
	Node.prototype.instanceOf = function <T>(this: Node, type: new () => T): this is Node & T {
		// Adoption changes ownerDocument, but jsdom retains the node's original prototype.
		const ctor = (win as unknown as Record<string, typeof type>)[type.name] ?? type;
		return this instanceof ctor;
	};
	Node.prototype.empty = function () { this.textContent = ''; };
	Element.prototype.setText = function (text) { this.replaceChildren(text); };
	Element.prototype.addClass = function (...classes) { this.classList.add(...classes); };
	Element.prototype.removeClass = function (...classes) { this.classList.remove(...classes); };
	Element.prototype.toggleClass = function (classes, value) {
		for (const cls of typeof classes === 'string' ? [classes] : classes) this.classList.toggle(cls, value);
	};
	const setCssProps = function (this: HTMLElement | SVGElement, props: Record<string, string>) {
		for (const [key, value] of Object.entries(props)) this.style.setProperty(key, value);
	};
	HTMLElement.prototype.setCssProps = setCssProps;
	SVGElement.prototype.setCssProps = setCssProps;

	const create = (parent: Element, el: Element, options?: CreateOptions | string) => {
		const { cls, text, attr } = typeof options === 'string' ? { cls: options } : options ?? {};
		if (cls) el.setAttribute('class', typeof cls === 'string' ? cls : cls.join(' '));
		if (text !== undefined) el.setText(text);
		for (const [key, value] of Object.entries(attr ?? {})) el.setAttribute(key, String(value));
		parent.appendChild(el);
		return el;
	};
	Element.prototype.createEl = function (tag, options) {
		return create(this, this.doc.createElement(tag), options as CreateOptions) as HTMLElementTagNameMap[typeof tag];
	};
	Element.prototype.createDiv = function (options) {
		return create(this, this.doc.createElement('div'), options as CreateOptions) as HTMLDivElement;
	};
	Element.prototype.createSpan = function (options) {
		return create(this, this.doc.createElement('span'), options as CreateOptions) as HTMLSpanElement;
	};
	Element.prototype.createSvg = function (tag, options) {
		const el = this.doc.createElementNS('http://www.w3.org/2000/svg', tag);
		return create(this, el, options as CreateOptions) as SVGElementTagNameMap[typeof tag];
	};
	HTMLElement.prototype.onWindowMigrated = function (listener) {
		const listeners = migrationListeners.get(this) ?? new Set();
		listeners.add(listener);
		migrationListeners.set(this, listeners);
		return () => { listeners.delete(listener); };
	};
}

/** Delivers a migration event after a test adopts a node into another document. */
export function notifyWindowMigrated(el: HTMLElement): void {
	for (const listener of migrationListeners.get(el) ?? []) listener(el.win);
}
