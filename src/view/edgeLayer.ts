import type { EdgeClass } from '../core/edgeGeometry';

/** Presentation of one card-to-anchor path. */
export interface EdgeSpec {
	key: string;
	d: string;
	cls: EdgeClass;
	hue: number;
	hover: boolean;
}

/** Reconciles the paths owned by a tab's SVG overlay. */
export class EdgeLayer {
	private readonly paths = new Map<string, { path: SVGPathElement; spec: EdgeSpec }>();

	constructor(private readonly svg: SVGSVGElement) {}

	/** Reuses paths by key and writes changed attributes only. */
	update(edges: readonly EdgeSpec[]): void {
		const remaining = new Set(this.paths.keys());
		for (const spec of edges) {
			const previous = this.paths.get(spec.key);
			const path = previous?.path ?? this.svg.createSvg('path', { cls: 'lt-edge' });
			const old = previous?.spec;
			if (old?.d !== spec.d) path.setAttribute('d', spec.d);
			const clipped = spec.cls === 'clipped-center' || spec.cls === 'clipped-side';
			const wasClipped = old?.cls === 'clipped-center' || old?.cls === 'clipped-side';
			if (clipped !== wasClipped) path.toggleClass('lt-edge-clipped', clipped);
			if ((old?.cls === 'approx') !== (spec.cls === 'approx')) path.toggleClass('lt-edge-approx', spec.cls === 'approx');
			if ((old?.hover ?? false) !== spec.hover) path.toggleClass('is-hover', spec.hover);
			if (old?.hue !== spec.hue) path.setCssProps({ '--lt-hue': String(spec.hue) });
			this.paths.set(spec.key, { path, spec });
			remaining.delete(spec.key);
		}
		for (const key of remaining) {
			this.paths.get(key)?.path.remove();
			this.paths.delete(key);
		}
	}

	/** Removes all owned paths. */
	clear(): void {
		this.update([]);
	}

	/** Returns the number of rendered paths. */
	count(): number {
		return this.paths.size;
	}
}
