import type { App } from 'obsidian';
import { buildPreviewText, prepareMarkdownPreview } from '../core/previewText';
import { resolveSubpathInText, scanBlockIds, scanHeadings, sectionRange } from '../core/subpath';
import { snippetBlockFor } from '../model/backlinks';
import type { GraphSource } from '../model/graphSource';
import { SnippetLoader } from '../model/snippetLoader';
import type { BacklinkEntry, CardModel, TriptychSnapshot } from '../model/types';
import type { LinkTriptychSettings } from '../settings/schema';
import type { CardList, Translator } from './cardList';

const imageExtensions = new Set(['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp']);

interface Request {
	signature: string;
	generation: number;
}

/** Populates visible cards and discards content requests from previous tab states. */
export class CardContent {
	private readonly visible = new Set<string>();
	private readonly pending = new Map<string, Request>();
	private readonly completed = new Map<string, string>();
	private snapshot: TriptychSnapshot | null = null;
	private loader: SnippetLoader;
	private unsubscribe: () => void = () => {};

	constructor(
		private readonly app: App,
		private readonly source: GraphSource,
		private readonly lists: { left: CardList; right: CardList },
		private settings: LinkTriptychSettings,
		private readonly generation: () => number,
		private readonly t: Translator,
	) {
		this.loader = this.createLoader();
	}

	/** Tracks visibility and starts work as cards enter the viewport. */
	setVisible(card: CardModel, visible: boolean): void {
		if (visible) {
			this.visible.add(card.key);
			const cards = this.snapshot?.[card.side].cards ?? [];
			const index = cards.findIndex(item => item.key === card.key);
			if (index >= 0) this.request(cards[index]!, index);
		} else {
			this.visible.delete(card.key);
			this.cancel(card.key);
		}
	}

	/** Reconciles requests with the latest model and target revisions. */
	update(snapshot: TriptychSnapshot | null, previewPaths: string[] = []): void {
		this.snapshot = snapshot;
		const cards = [...(snapshot?.left.cards ?? []), ...(snapshot?.right.cards ?? [])];
		const keys = new Set(cards.map(card => card.key));
		for (const key of this.completed.keys()) {
			if (!keys.has(key)) this.completed.delete(key);
		}
		for (const key of this.pending.keys()) {
			if (!keys.has(key)) this.cancel(key);
		}
		const changed = new Set(previewPaths);
		for (const card of snapshot?.right.cards ?? []) {
			if (card.target.path && changed.has(card.target.path)) this.reset(card);
		}
		this.refresh();
	}

	/** Reissues visible requests invalidated by a new tab generation. */
	refresh(): void {
		for (const side of ['left', 'right'] as const) {
			this.snapshot?.[side].cards.forEach((card, index) => this.request(card, index));
		}
	}

	/** Applies content options and recreates the loader when its limit changes. */
	updateSettings(settings: LinkTriptychSettings): void {
		const previous = this.settings;
		this.settings = settings;
		if (previous.snippetMaxChars !== settings.snippetMaxChars) {
			this.unsubscribe();
			this.loader.clear();
			this.loader = this.createLoader();
			for (const card of this.snapshot?.left.cards ?? []) this.reset(card);
		}
		if (previous.previewRendering !== settings.previewRendering || previous.previewMaxChars !== settings.previewMaxChars) {
			for (const card of this.snapshot?.right.cards ?? []) this.reset(card);
		}
		this.refresh();
	}

	/** Cancels reads and releases the loader subscription. */
	dispose(): void {
		this.unsubscribe();
		this.loader.clear();
		this.pending.clear();
		this.completed.clear();
		this.visible.clear();
		this.snapshot = null;
	}

	private createLoader(): SnippetLoader {
		const loader = new SnippetLoader(path => this.source.read(path), { maxChars: this.settings.snippetMaxChars });
		this.unsubscribe = loader.onResult(result => {
			const request = this.pending.get(result.key);
			// A stale or failed load stays retryable on the next refresh.
			if (!request || !this.finish(result.key, request, !result.stale)) return;
			this.lists.left.setSnippets(result.key, result.snippets, result.stale);
		});
		return loader;
	}

	private cancel(key: string): void {
		this.pending.delete(key);
		this.loader.cancel(key);
	}

	private reset(card: CardModel): void {
		this.cancel(card.key);
		this.completed.delete(card.key);
		if (card.side === 'left') this.lists.left.setSnippets(card.key, [], false);
		else this.lists.right.clearPreview(card.key);
	}

	private request(card: CardModel, index: number): void {
		const { key, side, target, mtime, previewSubpath } = card;
		const path = target.path;
		if (!this.visible.has(key) || !path || !target.resolved) return;
		const signature = JSON.stringify(side === 'left' ? [path, mtime, card.entries] : [path, mtime, previewSubpath]);
		const generation = this.generation();
		const current = this.pending.get(key);
		if (this.completed.get(key) === signature || (current?.generation === generation && current.signature === signature)) return;
		const request = { signature, generation };
		this.pending.set(key, request);
		if (side === 'left') {
			const entries = (card.entries as BacklinkEntry[]).filter(entry => entry.kind !== 'frontmatter');
			if (entries.length === 0) {
				this.finish(key, request);
				return;
			}
			const cache = this.source.cache(path);
			const refs = entries.map(({ from, to, original, line }) => ({
				from, to, original,
				block: cache ? snippetBlockFor(cache, { from, to, line }) : { from, to },
			}));
			this.loader.request({ key, sourcePath: path, mtime, refs, priority: 1_000_000 - index });
		} else {
			void this.preview(card, path, request);
		}
	}

	private finish(key: string, request: Request, complete = true): boolean {
		if (this.pending.get(key) !== request) return false;
		this.pending.delete(key);
		if (request.generation !== this.generation()) return false;
		if (complete) this.completed.set(key, request.signature);
		return true;
	}

	private async preview(card: CardModel, path: string, request: Request): Promise<void> {
		const { key, target, previewSubpath } = card;
		const extension = target.extension.toLowerCase();
		const list = this.lists.right;
		if (extension !== 'md') {
			const file = this.app.vault.getFileByPath(path);
			if (!this.finish(key, request)) return;
			if (file && imageExtensions.has(extension)) list.setImagePreview(key, this.app.vault.getResourcePath(file));
			else list.setTextPreview(key, { lines: [{ kind: 'text', text: extension }], truncated: false });
			return;
		}
		try {
			const text = await this.source.read(path);
			if (!this.finish(key, request)) return;
			let range = null;
			if (previewSubpath) {
				const headings = scanHeadings(text);
				const target = resolveSubpathInText(previewSubpath, headings, scanBlockIds(text), heading => this.source.stripHeading(heading));
				if (target) range = sectionRange(text, target, headings);
			}
			const labels = { codeBlock: this.t('previewCodeBlock'), query: this.t('previewQuery') };
			const options = { range, maxChars: this.settings.previewMaxChars, labels };
			if (this.settings.previewRendering === 'markdown') {
				const { markdown } = prepareMarkdownPreview(text, options);
				list.setMarkdownPreview(key, markdown, path, this.app);
			} else list.setTextPreview(key, buildPreviewText(text, options));
		} catch {
			if (this.finish(key, request, false)) list.clearPreview(key);
		}
	}
}
