import type { MarkdownPostProcessor, MarkdownPostProcessorContext, MarkdownSectionInformation, TFile } from 'obsidian';

interface SectionRecord {
	ctx: MarkdownPostProcessorContext;
	file: TFile | null;
}

/** Retains renderer contexts without owning the lifetime of their elements. */
export class ReadingSections {
	private readonly records = new WeakMap<HTMLElement, SectionRecord>();

	constructor(
		private readonly resolve: (path: string) => TFile | null,
		private readonly onRecord: (file: TFile) => void,
	) {}

	readonly record: MarkdownPostProcessor = (el, ctx) => {
		let file: TFile | null = null;
		try {
			file = this.resolve(ctx.sourcePath);
		} catch {
			// A renderer without a resolved file cannot supply owned sections.
		}
		const previous = this.records.get(el)?.file ?? null;
		this.records.set(el, { ctx, file });
		// A changed owner also invalidates the tab that drew from this element.
		for (const owner of previous && previous !== file ? [file, previous] : [file]) {
			try {
				if (owner) this.onRecord(owner);
			} catch {
				// Keep the record without interrupting the renderer if invalidation fails.
			}
		}
	};

	/** Looks up the renderer's current position for a recorded element. */
	info(el: HTMLElement): (MarkdownSectionInformation & { file: TFile | null }) | null {
		const record = this.records.get(el);
		if (!record) return null;
		try {
			const info = record.ctx.getSectionInfo(el);
			if (!info) return null;
			const { lineStart, lineEnd, text } = info;
			return { lineStart, lineEnd, text, file: record.file };
		} catch {
			return null;
		}
	}
}
