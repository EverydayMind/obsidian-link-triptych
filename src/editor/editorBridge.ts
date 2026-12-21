import type { Extension } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import type { EditorView, PluginValue, ViewUpdate } from '@codemirror/view';
import {
	EditorRegistry,
	notifyEditorDocChanged,
	notifyEditorGeometryChanged,
} from './editorRegistry';

/** Configuration for connecting CodeMirror editors to an EditorRegistry. */
export interface EditorBridgeOptions<Owner> {
	registry: EditorRegistry<Owner>;
	ownerOf(view: EditorView): Owner | null;
}

function resolveOwner<Owner>(options: EditorBridgeOptions<Owner>, view: EditorView): Owner | null {
	try {
		return options.ownerOf(view);
	} catch {
		return null;
	}
}

/**
 * Creates a CodeMirror extension that registers owned editors and forwards
 * document changes and post-measure geometry changes to the registry.
 */
export function editorBridge<Owner>(options: EditorBridgeOptions<Owner>): Extension {
	class EditorBridgePlugin implements PluginValue {
		private readonly view: EditorView;
		private owner: Owner | null;
		private readonly measureKey: object;
		private destroyed: boolean;
		private ownerRetried: boolean;

		constructor(view: EditorView) {
			this.view = view;
			this.measureKey = {};
			this.destroyed = false;
			this.ownerRetried = false;
			this.owner = resolveOwner(options, view);
			if (this.owner !== null) {
				options.registry.register(this.owner, view);
			}
		}

		update(u: ViewUpdate): void {
			if (this.destroyed) {
				return;
			}
			if (this.owner === null && !this.ownerRetried) {
				// The host may build the editor before attaching it to its view;
				// ask once more on the first update, then never again.
				this.ownerRetried = true;
				this.owner = resolveOwner(options, this.view);
				if (this.owner !== null) {
					options.registry.register(this.owner, this.view);
				}
			}
			if (this.owner === null) {
				return;
			}
			const owner = this.owner;
			if (u.docChanged) {
				notifyEditorDocChanged(
					options.registry,
					owner,
					u.view,
					u.changes,
					u.state.doc.length,
				);
			}
			if (
				u.docChanged
				|| u.geometryChanged
				|| u.viewportChanged
				|| u.heightChanged
			) {
				u.view.requestMeasure({
					key: this.measureKey,
					read: () => {
						if (this.destroyed) {
							return;
						}
						notifyEditorGeometryChanged(options.registry, owner, this.view);
					},
				});
			}
		}

		destroy(): void {
			this.destroyed = true;
			if (this.owner !== null) {
				options.registry.unregister(this.owner, this.view);
			}
		}

		scrolled(): void {
			if (!this.destroyed && this.owner !== null) options.registry.scrolled(this.owner, this.view);
		}
	}

	return ViewPlugin.fromClass(EditorBridgePlugin, {
		eventObservers: {
			scroll(event, view) {
				if (event.target === view.scrollDOM) this.scrolled();
			},
		},
	});
}
