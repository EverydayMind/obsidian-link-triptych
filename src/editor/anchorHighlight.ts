import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension, Range, StateEffectType } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';

/** Character range in the center document associated with a specific card key. */
export interface HighlightRange {
	from: number;
	to: number;
	cardKey: string;
}

/** State effect that replaces all active anchor highlight decorations. */
export const setAnchorHighlights: StateEffectType<HighlightRange[]> = StateEffect.define<HighlightRange[]>();

function buildDecorations(ranges: HighlightRange[], docLength: number): DecorationSet {
	const valid: HighlightRange[] = [];
	for (const range of ranges) {
		if (
			!Number.isInteger(range.from)
			|| !Number.isInteger(range.to)
			|| range.from < 0
			|| range.to > docLength
			|| range.from >= range.to
		) {
			continue;
		}
		valid.push(range);
	}
	if (valid.length === 0) {
		return Decoration.none;
	}
	valid.sort((a, b) => {
		if (a.from !== b.from) {
			return a.from - b.from;
		}
		return a.to - b.to;
	});
	const decorations: Range<Decoration>[] = [];
	for (const range of valid) {
		const mark = Decoration.mark({
			class: 'lt-anchor-hl',
			attributes: { 'data-lt-card': range.cardKey },
		});
		decorations.push(mark.range(range.from, range.to));
	}
	return Decoration.set(decorations, true);
}

function extractCardKey(spec: unknown): string {
	if (typeof spec !== 'object' || spec === null || !('attributes' in spec)) {
		return '';
	}
	const attributes = (spec as { attributes?: unknown }).attributes;
	if (typeof attributes !== 'object' || attributes === null || !('data-lt-card' in attributes)) {
		return '';
	}
	const cardKey = (attributes as { 'data-lt-card'?: unknown })['data-lt-card'];
	if (typeof cardKey !== 'string') {
		return '';
	}
	return cardKey;
}

/** State field holding the active anchor highlight DecorationSet. */
export const anchorHighlightField: StateField<DecorationSet> = StateField.define<DecorationSet>({
	create() {
		return Decoration.none;
	},
	update(decorations, tr) {
		let next = decorations;
		if (tr.docChanged) {
			next = next.map(tr.changes);
		}
		for (const effect of tr.effects) {
			if (effect.is(setAnchorHighlights)) {
				next = buildDecorations(effect.value, tr.state.doc.length);
			}
		}
		return next;
	},
	provide(field) {
		return EditorView.decorations.from(field);
	},
});

/** Returns the CodeMirror extension providing anchor highlight decorations. */
export function anchorHighlightExtension(): Extension {
	return [anchorHighlightField, anchorFlashField];
}

/** Returns all currently highlighted ranges and card keys from an editor state. */
export function highlightedRanges(state: EditorState): HighlightRange[] {
	const decorations = state.field(anchorHighlightField, false);
	if (decorations === undefined) {
		return [];
	}
	const result: HighlightRange[] = [];
	const cursor = decorations.iter();
	while (cursor.value !== null) {
		const spec: unknown = cursor.value.spec;
		result.push({
			from: cursor.from,
			to: cursor.to,
			cardKey: extractCardKey(spec),
		});
		cursor.next();
	}
	return result;
}

/** Replaces the temporary destination highlight independently of hover highlights. */
export const setAnchorFlash = StateEffect.define<{ from: number; to: number } | null>();

/** Holds the temporary destination mark and maps it through document changes. */
export const anchorFlashField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(decorations, tr) {
		let next = tr.docChanged ? decorations.map(tr.changes) : decorations;
		for (const effect of tr.effects) {
			if (!effect.is(setAnchorFlash)) continue;
			const range = effect.value;
			next = range && Number.isInteger(range.from) && Number.isInteger(range.to)
				&& range.from >= 0 && range.from < range.to && range.to <= tr.newDoc.length
				? Decoration.set(Decoration.mark({ class: 'lt-anchor-flash' }).range(range.from, range.to))
				: Decoration.none;
		}
		return next;
	},
	provide: field => EditorView.decorations.from(field),
});
