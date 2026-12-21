export interface LayoutItem {
	desired: number;
	height: number;
}

interface Block {
	sum: number;
	count: number;
}

export function layoutColumn(items: readonly LayoutItem[], gap: number): number[] {
	const offsets: number[] = [];
	const blocks: Block[] = [];
	let offset = 0;
	for (const { desired, height } of items) {
		offsets.push(offset);
		let block: Block = { sum: desired - offset, count: 1 };
		offset += height + gap;

		// Pool adjacent blocks until their means are nondecreasing.
		while (blocks.length > 0) {
			const previous = blocks[blocks.length - 1]!;
			if (previous.sum / previous.count <= block.sum / block.count) break;
			blocks.pop();
			block = { sum: previous.sum + block.sum, count: previous.count + block.count };
		}
		blocks.push(block);
	}

	const tops: number[] = [];
	for (const { sum, count } of blocks) {
		const level = Math.max(0, sum / count);
		for (let i = 0; i < count; i++) tops.push(offsets[tops.length]! + level);
	}
	return tops;
}

export function columnContentHeight(
	tops: readonly number[],
	heights: readonly number[],
	viewportHeight: number,
	bottomPad: number,
): number {
	const last = tops.length - 1;
	return last < 0 ? viewportHeight : Math.max(tops[last]! + heights[last]! + bottomPad, viewportHeight);
}
