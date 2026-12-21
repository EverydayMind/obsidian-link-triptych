export type { Side } from '../core/types';
import type { Side } from '../core/types';

export type AnchorKind = 'outgoing' | 'title' | 'heading' | 'block' | 'frontmatter';

export interface CenterAnchor {
	id: string;
	kind: AnchorKind;
	from: number;
	to: number;
	line: number;
	hidden: boolean;
}

export interface CardTarget {
	path: string | null;
	linkpath: string;
	title: string;
	extension: string;
	resolved: boolean;
}

export interface OutgoingEntry {
	anchorId: string;
	display: string;
	line: number;
	subpath: string;
	kind: 'link' | 'embed' | 'frontmatter';
	key?: string;
}

export interface BacklinkEntry {
	sourcePath: string;
	from: number;
	to: number;
	line: number;
	original: string;
	kind: 'link' | 'embed' | 'frontmatter';
	key?: string;
	displayText?: string;
}

export interface CardModel {
	key: string;
	matchKey: string;
	side: Side;
	target: CardTarget;
	anchors: CenterAnchor[];
	entries: Array<OutgoingEntry | BacklinkEntry>;
	repeat: boolean;
	group: 'title' | 'positional';
	openSubpath: string | null;
	previewSubpath: string | null;
	hue: number;
	locationNotFound: boolean;
	inProperties: boolean;
	mtime: number;
}

export interface SideModel {
	cards: CardModel[];
	hiddenTitleCount: number;
	overflow: number;
}

export interface TriptychSnapshot {
	centerPath: string;
	revision: number;
	left: SideModel;
	right: SideModel;
	source: 'cache' | 'scan';
}
