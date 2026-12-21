export type Side = 'left' | 'right';
export type Panes = Side | 'both';

export interface Point {
	x: number;
	y: number;
}

export interface Rect {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

export interface Span {
	top: number;
	bottom: number;
}
