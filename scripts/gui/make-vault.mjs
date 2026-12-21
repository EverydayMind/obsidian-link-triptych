import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
	EXPECTED_FILE,
	EXPECTED_SCALE_FILE,
	PLUGIN_ID,
	VAULT_DIR,
	VAULT_SCALE_DIR,
	assertIsolated,
} from './paths.mjs';

const SEED = 20261220;
const BASE_MTIME_SEC = Date.UTC(2026, 11, 1, 0, 0, 0) / 1000;

function mulberry32(seed) {
	let state = seed >>> 0;
	return function next() {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randInt(rng, min, max) {
	return min + Math.floor(rng() * (max - min + 1));
}

function pad(num, width) {
	return String(num).padStart(width, '0');
}

function crc32(buf) {
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		crc ^= buf[i];
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function adler32(buf) {
	let s1 = 1;
	let s2 = 0;
	for (let i = 0; i < buf.length; i++) {
		s1 = (s1 + buf[i]) % 65521;
		s2 = (s2 + s1) % 65521;
	}
	return ((s2 << 16) | s1) >>> 0;
}

function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcInput = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(crcInput), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Deterministically builds a valid 64x40 solid-color 1-bit indexed PNG using
 * an uncompressed stored DEFLATE block so output bytes are platform-invariant.
 */
function buildSolidPng(width, height, rgb) {
	const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 1; // bit depth
	ihdr[9] = 3; // indexed color
	ihdr[10] = 0; // compression
	ihdr[11] = 0; // filter
	ihdr[12] = 0; // interlace

	const plte = Buffer.from(rgb);
	const rowBytes = 1 + Math.ceil(width / 8);
	const raw = Buffer.alloc(rowBytes * height, 0);
	if (raw.length > 65535) {
		throw new Error('Solid PNG helper supports raw scanline data up to 65535 bytes');
	}

	const zlibStream = Buffer.alloc(2 + 5 + raw.length + 4);
	zlibStream[0] = 0x78;
	zlibStream[1] = 0x01;
	zlibStream[2] = 0x01; // BFINAL=1, BTYPE=00 (stored)
	zlibStream.writeUInt16LE(raw.length, 3);
	zlibStream.writeUInt16LE((~raw.length) & 0xffff, 5);
	raw.copy(zlibStream, 7);
	zlibStream.writeUInt32BE(adler32(raw), 7 + raw.length);

	return Buffer.concat([
		signature,
		pngChunk('IHDR', ihdr),
		pngChunk('PLTE', plte),
		pngChunk('IDAT', zlibStream),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function buildMinimalPdf() {
	const stream = 'BT\n/F1 18 Tf\n72 720 Td\n(Link Triptych Synthetic Spec Sheet) Tj\nET\n';
	const streamLength = Buffer.byteLength(stream, 'utf8');
	const objects = [
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
		'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
		'4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
		`5 0 obj\n<< /Length ${streamLength} >>\nstream\n${stream}endstream\nendobj\n`,
	];
	let body = '%PDF-1.4\n';
	const offsets = [];
	for (const obj of objects) {
		offsets.push(Buffer.byteLength(body, 'utf8'));
		body += obj;
	}
	const xrefOffset = Buffer.byteLength(body, 'utf8');
	let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) {
		xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
	}
	const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	return Buffer.from(body + xref + trailer, 'utf8');
}

function buildHubNote() {
	const lines = [
		'---',
		'aliases: [Hub Note]',
		'---',
		'# Hub',
		'',
		'This synthetic hub note aggregates incoming references from across the test vault.',
		'It contains multiple sections, nested headings, an inline block identifier, and a table with a standalone block identifier.',
		'',
		'## Section A',
		'',
		'Section A introduces the primary conceptual frame used by the synthetic reference notes.',
		'Paragraph spacing and consistent lengths keep scroll geometry predictable during GUI verification.',
		'',
	];

	for (let i = 1; i <= 12; i++) {
		lines.push(`Section A overview paragraph ${pad(i, 2)}: synthetic baseline copy for scroll depth and anchor alignment verification.`);
		lines.push('');
	}

	lines.push(
		'### Detail',
		'',
		'Nested heading Detail under Section A provides a multi-level heading subpath target.',
		'Backlinks pointing to Section A#Detail should anchor near this subsection rather than the note title.',
		'',
	);

	for (let i = 1; i <= 10; i++) {
		lines.push(`Detail note line ${pad(i, 2)}: additional structured context for nested heading measurement.`);
		lines.push('');
	}

	lines.push(
		'## Section B',
		'',
		'Section B is a frequent heading target for incoming backlinks and long-note cross references.',
		'',
		'This key paragraph anchors direct block references from incoming notes and tests inline block resolution. ^key-block',
		'',
	);

	for (let i = 1; i <= 10; i++) {
		lines.push(`Section B discussion paragraph ${pad(i, 2)}: synthetic text supporting vertical scroll testing.`);
		lines.push('');
	}

	lines.push(
		'## Section C',
		'',
		'Section C contains a reference table tagged by a standalone block identifier on its own line.',
		'',
		'| Metric | Target | Notes |',
		'| --- | --- | --- |',
		'| Cold sync | 50 ms | Model assembly without snippets |',
		'| First paint | 150 ms | Initial layout and curve render |',
		'| Frame budget | 4 ms | Read, calculate, write split |',
		'',
		'^table-block',
		'',
	);

	for (let i = 1; i <= 12; i++) {
		lines.push(`Section C closing paragraph ${pad(i, 2)}: trailing prose to ensure comfortable scroll headroom below the table.`);
		lines.push('');
	}

	return lines.join('\n') + '\n';
}

function buildRefNote(index) {
	const num = pad(index, 3);
	const notePath = `refs/Ref ${num}.md`;
	const links = [];
	const lines = [];
	const isFrontmatterOnly = index >= 146 && index <= 150;
	const isDoubleNoteLevel = index >= 1 && index <= 15;

	if (isFrontmatterOnly) {
		lines.push('---', 'up: "[[Hub]]"', '---');
		links.push({ kind: 'frontmatter', target: 'notes/Hub.md', linkpath: 'Hub', subpath: null, resolved: true, line: 2 });
	}

	lines.push(`# Ref ${num}`, '');

	let targetSyntax = '[[Hub]]';
	let subpath = null;
	if (index >= 121 && index <= 132) {
		targetSyntax = '[[Hub#Section B]]';
		subpath = 'Section B';
	} else if (index >= 133 && index <= 138) {
		targetSyntax = '[[Hub#^key-block]]';
		subpath = '^key-block';
	} else if (index >= 139 && index <= 142) {
		targetSyntax = '[[Hub#Section A#Detail]]';
		subpath = 'Section A#Detail';
	} else if (index >= 143 && index <= 145) {
		targetSyntax = '[[Hub#^table-block]]';
		subpath = '^table-block';
	}

	const useList = index % 2 === 1;
	if (!isFrontmatterOnly) {
		if (useList) {
			lines.push('Key observations:');
			const lineNo = lines.length + 1;
			lines.push(`- Reference ${num} connects its primary checklist item back to ${targetSyntax} for context.`);
			links.push({ kind: 'body', target: 'notes/Hub.md', linkpath: 'Hub', subpath, resolved: true, line: lineNo });
			lines.push(`- Secondary checklist item in Ref ${num} provides surrounding snippet text.`);
		} else {
			const lineNo = lines.length + 1;
			lines.push(`In synthetic reference ${num}, the main narrative explicitly cites ${targetSyntax} inside a prose paragraph.`);
			links.push({ kind: 'body', target: 'notes/Hub.md', linkpath: 'Hub', subpath, resolved: true, line: lineNo });
		}
		lines.push('');
	} else {
		lines.push(`Synthetic reference ${num} connects to the hub exclusively via its frontmatter property.`);
		lines.push('');
	}

	// Slightly vary length per note for modification-time and snippet length variety.
	const fillerCount = isDoubleNoteLevel ? 18 : 4 + (index % 7);
	for (let i = 1; i <= fillerCount; i++) {
		lines.push(`Ref ${num} body paragraph ${pad(i, 2)}: deterministic synthetic content with length variant ${(index * 7 + i * 3) % 19} words padding.`);
		lines.push('');
	}

	if (isDoubleNoteLevel) {
		const lineNo = lines.length + 1;
		if (useList) {
			lines.push(`A distant follow-up paragraph in Ref ${num} cites [[Hub]] a second time far from the first mention.`);
		} else {
			lines.push(`- Distant list item in Ref ${num} cites [[Hub]] a second time far from the first mention.`);
		}
		links.push({ kind: 'body', target: 'notes/Hub.md', linkpath: 'Hub', subpath: null, resolved: true, line: lineNo });
		lines.push('', `Closing summary for double-reference note Ref ${num}.`);
	} else {
		lines.push(`Closing summary for reference note Ref ${num}.`);
	}

	return {
		relPath: notePath,
		content: lines.join('\n') + '\n',
		links,
		fakeLinksExcluded: 0,
		mtimeOffsetSec: ((index * 37) % 150) * 60,
	};
}

function buildLongNote() {
	const lines = [
		'---',
		'title: Long Note',
		'related: "[[Front Target]]"',
		'---',
		'# Long Note',
		'',
	];
	const links = [
		{ kind: 'frontmatter', target: 'notes/Front Target.md', linkpath: 'Front Target', subpath: null, resolved: true, line: 3 },
	];
	const repeatedLines = {
		'refs/Ref 010.md': [],
		'refs/Ref 020.md': [],
	};
	let fakeLinksExcluded = 0;

	const pushLine = (text) => {
		lines.push(text);
		return lines.length;
	};

	const record = (entry) => {
		links.push(entry);
		if (entry.target in repeatedLines) {
			repeatedLines[entry.target].push(entry.line);
		}
	};

	pushLine('## Overview');
	pushLine('');
	pushLine('This long synthetic note exercises outgoing link extraction, scrolling synchronization, curve routing, and parser edge cases.');
	pushLine('');

	// Special syntax cases
	pushLine('## Special Syntax Cases');
	pushLine('');
	{
		const line = pushLine('Alias link example: [[Ref 004|별칭]] demonstrates display text overriding the note title.');
		record({ kind: 'body', target: 'refs/Ref 004.md', linkpath: 'Ref 004', subpath: null, resolved: true, line });
	}
	{
		const line = pushLine('Heading subpath link: [[Hub#Section B]] points directly to a section heading.');
		record({ kind: 'body', target: 'notes/Hub.md', linkpath: 'Hub', subpath: 'Section B', resolved: true, line });
	}
	{
		const line = pushLine('Block subpath link: [[Hub#^key-block]] points directly to an inline block anchor.');
		record({ kind: 'body', target: 'notes/Hub.md', linkpath: 'Hub', subpath: '^key-block', resolved: true, line });
	}
	{
		const line = pushLine('Unresolved links with differing case: [[Missing Note]] and later [[missing note]] share one normalized target.');
		record({ kind: 'body', target: null, linkpath: 'Missing Note', subpath: null, resolved: false, line });
		record({ kind: 'body', target: null, linkpath: 'missing note', subpath: null, resolved: false, line });
	}
	{
		const line = pushLine('Markdown link variations: [md](../refs/Ref%20001.md), [angle](<../refs/Ref 002.md>), and [paren](../refs/Ref%20005.md "title").');
		record({ kind: 'body', target: 'refs/Ref 001.md', linkpath: '../refs/Ref 001.md', subpath: null, resolved: true, line });
		record({ kind: 'body', target: 'refs/Ref 002.md', linkpath: '../refs/Ref 002.md', subpath: null, resolved: true, line });
		record({ kind: 'body', target: 'refs/Ref 005.md', linkpath: '../refs/Ref 005.md', subpath: null, resolved: true, line });
	}
	{
		pushLine('External link must be excluded from internal outgoing cards: [web](https://example.com).');
		fakeLinksExcluded++;
	}
	{
		const line = pushLine('Non-markdown attachment link: [[Spec Sheet.pdf]] should open in a new tab.');
		record({ kind: 'body', target: 'assets/Spec Sheet.pdf', linkpath: 'Spec Sheet.pdf', subpath: null, resolved: true, line });
	}
	pushLine('');

	pushLine('### Embeds and Tables');
	pushLine('');
	{
		const line = pushLine('Image embed: ![[Diagram.png]]');
		record({ kind: 'embed', target: 'assets/Diagram.png', linkpath: 'Diagram.png', subpath: null, resolved: true, line });
	}
	pushLine('');
	{
		const line = pushLine('Note embed: ![[Chain A]]');
		record({ kind: 'embed', target: 'notes/Chain A.md', linkpath: 'Chain A', subpath: null, resolved: true, line });
	}
	pushLine('');
	pushLine('| Column | Reference | Status |');
	pushLine('| --- | --- | --- |');
	{
		const line = pushLine('| Escaped pipe | [[Ref 003\\|별칭]] | Verified |');
		record({ kind: 'body', target: 'refs/Ref 003.md', linkpath: 'Ref 003', subpath: null, resolved: true, line });
	}
	pushLine('');

	// Repeated targets: occurrence 1 (early in note)
	pushLine('## Repeated Targets Checkpoint 1');
	pushLine('');
	{
		const line = pushLine('First occurrence of repeated target one: [[Ref 010]] in the opening third of the note.');
		record({ kind: 'body', target: 'refs/Ref 010.md', linkpath: 'Ref 010', subpath: null, resolved: true, line });
	}
	pushLine('');
	{
		const line = pushLine('First occurrence of repeated target two: [[Ref 020]] in the opening third of the note.');
		record({ kind: 'body', target: 'refs/Ref 020.md', linkpath: 'Ref 020', subpath: null, resolved: true, line });
	}
	pushLine('');

	// Code, comment, math, and escape exclusions
	pushLine('## Code and Comment Exclusions');
	pushLine('');
	pushLine('```markdown');
	pushLine('[[Not A Link]]');
	pushLine('```');
	fakeLinksExcluded++;
	pushLine('');
	pushLine('> ```markdown');
	pushLine('> [[Quoted Fake]]');
	pushLine('> ```');
	fakeLinksExcluded++;
	pushLine('');
	pushLine('Inline code example: `[[Also Not]]` stays inert text.');
	fakeLinksExcluded++;
	pushLine('');
	pushLine('Obsidian comment example: %% [[Commented]] %% is ignored.');
	fakeLinksExcluded++;
	pushLine('');
	pushLine('HTML comment example: <!-- [[Html Fake]] --> is ignored by the scanner.');
	fakeLinksExcluded++;
	pushLine('');
	pushLine('$$');
	pushLine('[[Math Fake]]');
	pushLine('$$');
	fakeLinksExcluded++;
	pushLine('');
	pushLine('Escaped brackets example: \\[[Escaped Fake]] is literal text.');
	fakeLinksExcluded++;
	pushLine('');

	// Bulk references spread across collapsible sections, with repeated targets spaced > 30 lines apart.
	const bulkIds = [];
	for (let i = 6; i <= 130; i++) {
		if (i === 10 || i === 20 || i === 99) continue;
		bulkIds.push(i);
	}

	const chunk1 = bulkIds.slice(0, 40);
	const chunk2 = bulkIds.slice(40, 82);
	const chunk3 = bulkIds.slice(82);

	pushLine('## Reference Index Part 1');
	pushLine('');
	for (let i = 0; i < chunk1.length; i++) {
		if (i === 20) {
			pushLine('### Subsection 1A');
			pushLine('');
		}
		const num = pad(chunk1[i], 3);
		const line = pushLine(`Entry 1-${pad(i + 1, 2)}: cross-checking synthetic record [[Ref ${num}]] during scroll traversal.`);
		record({ kind: 'body', target: `refs/Ref ${num}.md`, linkpath: `Ref ${num}`, subpath: null, resolved: true, line });
		pushLine(`Context line for Entry 1-${pad(i + 1, 2)} providing vertical spacing between anchors.`);
		pushLine('');
	}

	// Repeated targets: occurrence 2 (middle of note, well over 30 lines after occurrence 1)
	pushLine('## Repeated Targets Checkpoint 2');
	pushLine('');
	{
		const line = pushLine('Second occurrence of repeated target one: [[Ref 010]] in the middle third of the note.');
		record({ kind: 'body', target: 'refs/Ref 010.md', linkpath: 'Ref 010', subpath: null, resolved: true, line });
	}
	pushLine('');
	{
		const line = pushLine('Second occurrence of repeated target two: [[Ref 020]] in the middle third of the note.');
		record({ kind: 'body', target: 'refs/Ref 020.md', linkpath: 'Ref 020', subpath: null, resolved: true, line });
	}
	pushLine('');

	pushLine('## Reference Index Part 2');
	pushLine('');
	for (let i = 0; i < chunk2.length; i++) {
		if (i === 21) {
			pushLine('### Subsection 2A');
			pushLine('');
		}
		const num = pad(chunk2[i], 3);
		const line = pushLine(`Entry 2-${pad(i + 1, 2)}: tracing synthetic record [[Ref ${num}]] across the mid-document region.`);
		record({ kind: 'body', target: `refs/Ref ${num}.md`, linkpath: `Ref ${num}`, subpath: null, resolved: true, line });
		pushLine(`Context line for Entry 2-${pad(i + 1, 2)} keeping line height and anchor spacing realistic.`);
		pushLine('');
	}

	// Repeated targets: occurrence 3 (final third of note, well over 30 lines after occurrence 2)
	pushLine('## Repeated Targets Checkpoint 3');
	pushLine('');
	{
		const line = pushLine('Third occurrence of repeated target one: [[Ref 010]] in the final third of the note.');
		record({ kind: 'body', target: 'refs/Ref 010.md', linkpath: 'Ref 010', subpath: null, resolved: true, line });
	}
	pushLine('');
	{
		const line = pushLine('Third occurrence of repeated target two: [[Ref 020]] in the final third of the note.');
		record({ kind: 'body', target: 'refs/Ref 020.md', linkpath: 'Ref 020', subpath: null, resolved: true, line });
	}
	pushLine('');

	pushLine('## Reference Index Part 3');
	pushLine('');
	for (let i = 0; i < chunk3.length; i++) {
		const num = pad(chunk3[i], 3);
		const line = pushLine(`Entry 3-${pad(i + 1, 2)}: verifying synthetic record [[Ref ${num}]] near the end of the document.`);
		record({ kind: 'body', target: `refs/Ref ${num}.md`, linkpath: `Ref ${num}`, subpath: null, resolved: true, line });
		pushLine('');
	}

	// Long wrapped line (>400 chars) ending with a link
	pushLine('## Long Line and Wrapping');
	pushLine('');
	{
		const longPrefix = 'This intentionally long single line exceeds four hundred characters without any line breaks so that CodeMirror soft wrapping pushes the trailing wikilink onto a lower visual line inside the same logical block, verifying that anchor coordinate measurement inspects rendered coordinates rather than filtering solely by logical block top positions while scrolling down the center pane; final reference at end of wrapped line is ';
		const longText = `${longPrefix}[[Ref 099]].`;
		if (longText.length < 400) {
			throw new Error(`Expected long wrapped line >= 400 chars, got ${longText.length}`);
		}
		const line = pushLine(longText);
		record({ kind: 'body', target: 'refs/Ref 099.md', linkpath: 'Ref 099', subpath: null, resolved: true, line });
	}
	pushLine('');

	pushLine('## Closing Notes');
	pushLine('');
	pushLine('End of Long Note synthetic fixture.');

	const repeatedTargets = Object.entries(repeatedLines).map(([target, occLines]) => {
		const linkpath = path.basename(target, '.md');
		return { target, linkpath, lines: occLines };
	});

	for (const entry of repeatedTargets) {
		if (entry.lines.length !== 3) {
			throw new Error(`Expected 3 occurrences for ${entry.target}, got ${entry.lines.length}`);
		}
		if (entry.lines[1] - entry.lines[0] <= 30 || entry.lines[2] - entry.lines[1] <= 30) {
			throw new Error(`Repeated target ${entry.target} occurrences are not >30 lines apart: ${entry.lines.join(', ')}`);
		}
	}

	if (lines.length < 400) {
		throw new Error(`Expected Long Note >= 400 lines, got ${lines.length}`);
	}
	if (links.length < 120) {
		throw new Error(`Expected Long Note >= 120 links, got ${links.length}`);
	}

	return {
		relPath: 'notes/Long Note.md',
		content: lines.join('\n') + '\n',
		links,
		fakeLinksExcluded,
		repeatedTargets,
	};
}

function buildDenseNote() {
	const lines = [];
	const links = [];
	for (let row = 0; row < 100; row++) {
		const idx1 = ((row * 3) % 150) + 1;
		const idx2 = ((row * 3 + 1) % 150) + 1;
		const idx3 = ((row * 3 + 2) % 150) + 1;
		const n1 = pad(idx1, 3);
		const n2 = pad(idx2, 3);
		const n3 = pad(idx3, 3);
		const lineNo = row + 1;
		lines.push(`Row ${pad(lineNo, 3)}: [[Ref ${n1}]] | [[Ref ${n2}]] | [[Ref ${n3}]]`);
		links.push(
			{ kind: 'body', target: `refs/Ref ${n1}.md`, linkpath: `Ref ${n1}`, subpath: null, resolved: true, line: lineNo },
			{ kind: 'body', target: `refs/Ref ${n2}.md`, linkpath: `Ref ${n2}`, subpath: null, resolved: true, line: lineNo },
			{ kind: 'body', target: `refs/Ref ${n3}.md`, linkpath: `Ref ${n3}`, subpath: null, resolved: true, line: lineNo },
		);
	}
	return {
		relPath: 'notes/Dense Note.md',
		content: lines.join('\n') + '\n',
		links,
		fakeLinksExcluded: 0,
	};
}

function buildStructuresNote() {
	const lines = [
		'---',
		'links:',
		'  - "[[Ref 010]]"',
		'  - "[[Ref 011]]"',
		'---',
		'# Structures',
		'',
		'This note combines Markdown tables, callouts, frontmatter lists, nested lists, and inline math adjacent to links.',
		'',
		'## Table Links',
		'',
		'| Slot | Link | Note |',
		'| --- | --- | --- |',
		'| Alpha | [[Ref 012]] | Table row one |',
		'| Beta | [[Ref 013]] | Table row two |',
		'',
		'## Callout Links',
		'',
		'> [!note] Synthetic Callout',
		'> Inside a callout block we link to [[Ref 014]] and [[Ref 015]] to test live-preview widget geometry.',
		'> Additional callout line for realistic block height.',
		'',
		'## Nested List Links',
		'',
		'- Level 1 item referencing [[Ref 016]]',
		'  - Level 2 nested item referencing [[Ref 017]]',
		'    - Level 3 deeply nested item referencing [[Ref 018]]',
		'  - Level 2 sibling without link',
		'- Level 1 closing item',
		'',
		'## Inline Math Adjacent to Links',
		'',
		'Given $x$ we compare with [[Ref 019]] and evaluate $x + 1$ directly beside [[Ref 020]].',
		'',
		'Trailing summary paragraph ensuring Structures.md exceeds thirty lines.',
	];
	const links = [
		{ kind: 'frontmatter', target: 'refs/Ref 010.md', linkpath: 'Ref 010', subpath: null, resolved: true, line: 3 },
		{ kind: 'frontmatter', target: 'refs/Ref 011.md', linkpath: 'Ref 011', subpath: null, resolved: true, line: 4 },
		{ kind: 'body', target: 'refs/Ref 012.md', linkpath: 'Ref 012', subpath: null, resolved: true, line: 14 },
		{ kind: 'body', target: 'refs/Ref 013.md', linkpath: 'Ref 013', subpath: null, resolved: true, line: 15 },
		{ kind: 'body', target: 'refs/Ref 014.md', linkpath: 'Ref 014', subpath: null, resolved: true, line: 20 },
		{ kind: 'body', target: 'refs/Ref 015.md', linkpath: 'Ref 015', subpath: null, resolved: true, line: 20 },
		{ kind: 'body', target: 'refs/Ref 016.md', linkpath: 'Ref 016', subpath: null, resolved: true, line: 25 },
		{ kind: 'body', target: 'refs/Ref 017.md', linkpath: 'Ref 017', subpath: null, resolved: true, line: 26 },
		{ kind: 'body', target: 'refs/Ref 018.md', linkpath: 'Ref 018', subpath: null, resolved: true, line: 27 },
		{ kind: 'body', target: 'refs/Ref 019.md', linkpath: 'Ref 019', subpath: null, resolved: true, line: 33 },
		{ kind: 'body', target: 'refs/Ref 020.md', linkpath: 'Ref 020', subpath: null, resolved: true, line: 33 },
	];
	return {
		relPath: 'notes/Structures.md',
		content: lines.join('\n') + '\n',
		links,
		fakeLinksExcluded: 0,
	};
}

function buildChainNote(label, nextLinks, extraHeading = null) {
	const lines = [
		`# Chain ${label}`,
		'',
		`Focus transition test note Chain ${label} participates in the A -> B -> C -> D navigation chain.`,
		'',
	];
	const links = [];

	for (const spec of nextLinks) {
		const line = lines.length + 1;
		lines.push(`Transition link: ${spec.syntax} (${spec.desc}).`);
		links.push({
			kind: 'body',
			target: spec.target,
			linkpath: spec.linkpath,
			subpath: spec.subpath,
			resolved: true,
			line,
		});
		lines.push('');
	}

	for (let i = 1; i <= 10; i++) {
		lines.push(`Chain ${label} section one paragraph ${pad(i, 2)}: synthetic text for scroll and transition verification.`);
		lines.push('');
	}

	if (extraHeading) {
		lines.push(`## ${extraHeading}`, '');
		lines.push(`Target heading ${extraHeading} in Chain ${label} for subpath navigation from Chain B.`, '');
	}

	for (let i = 1; i <= 8; i++) {
		lines.push(`Chain ${label} section two paragraph ${pad(i, 2)}: additional synthetic content beyond thirty lines.`);
		lines.push('');
	}

	return {
		relPath: `notes/Chain ${label}.md`,
		content: lines.join('\n') + '\n',
		links,
		fakeLinksExcluded: 0,
	};
}

function buildAuxNotes() {
	const frontTargetLines = [
		'# Front Target',
		'',
		'Target note referenced from the frontmatter property of Long Note.',
		'',
	];
	for (let i = 1; i <= 6; i++) {
		frontTargetLines.push(`Front Target paragraph ${i}: synthetic body text for preview rendering.`);
		frontTargetLines.push('');
	}

	const hangulLines = [
		'# 한글 노트',
		'',
		'이 노트는 한글 파일명과 한글 문맥 스니펫을 시험하기 위한 합성 노트입니다.',
		'가운데 기준점인 [[Hub]] 문서를 참조하고, 긴 테스트 문서인 [[Long Note]] 문서도 함께 연결합니다.',
		'',
		'줄바꿈과 인코딩이 UTF-8 LF로 유지되는지 확인합니다.',
		'각 문단은 카드 미리보기와 스니펫 자르기 동작을 점검하기 위한 합성 문장입니다.',
		'',
		'마지막 문단에서 한글 노트를 마무리합니다.',
	];

	const lonelyLines = [
		'# Lonely',
		'',
		'This note intentionally has zero outgoing links and zero incoming backlinks.',
		'',
	];
	for (let i = 1; i <= 6; i++) {
		lonelyLines.push(`Lonely paragraph ${i}: isolated text verifying empty side panes.`);
		lonelyLines.push('');
	}

	const shortLines = [
		'# Short',
		'',
		'Short five-line note for zero center scroll range.',
		'Single outgoing link: [[Ref 001]].',
		'End.',
	];

	return [
		{
			relPath: 'notes/Front Target.md',
			content: frontTargetLines.join('\n') + '\n',
			links: [],
			fakeLinksExcluded: 0,
		},
		{
			relPath: 'notes/한글 노트.md',
			content: hangulLines.join('\n') + '\n',
			links: [
				{ kind: 'body', target: 'notes/Hub.md', linkpath: 'Hub', subpath: null, resolved: true, line: 4 },
				{ kind: 'body', target: 'notes/Long Note.md', linkpath: 'Long Note', subpath: null, resolved: true, line: 4 },
			],
			fakeLinksExcluded: 0,
		},
		{
			relPath: 'notes/Lonely.md',
			content: lonelyLines.join('\n') + '\n',
			links: [],
			fakeLinksExcluded: 0,
		},
		{
			relPath: 'notes/Short.md',
			content: shortLines.join('\n') + '\n',
			links: [
				{ kind: 'body', target: 'refs/Ref 001.md', linkpath: 'Ref 001', subpath: null, resolved: true, line: 4 },
			],
			fakeLinksExcluded: 0,
		},
	];
}

function summarizeOutgoing(links, fakeLinksExcluded) {
	const resolved = { bodyLinks: 0, embeds: 0, frontmatterLinks: 0, total: 0 };
	const unresolved = { bodyLinks: 0, embeds: 0, frontmatterLinks: 0, total: 0 };

	for (const link of links) {
		const bucket = link.resolved ? resolved : unresolved;
		if (link.kind === 'body') bucket.bodyLinks++;
		else if (link.kind === 'embed') bucket.embeds++;
		else if (link.kind === 'frontmatter') bucket.frontmatterLinks++;
		bucket.total++;
	}

	return {
		bodyLinks: resolved.bodyLinks + unresolved.bodyLinks,
		embeds: resolved.embeds + unresolved.embeds,
		frontmatterLinks: resolved.frontmatterLinks + unresolved.frontmatterLinks,
		resolved,
		unresolved,
		total: resolved.total + unresolved.total,
		fakeLinksExcluded,
	};
}

function computeHubBacklinks(noteRecords) {
	const allSources = new Set();
	const refOnlySources = new Set();
	const noteLevelSources = new Set();
	const frontmatterSources = new Set();
	const subpathSources = new Map();
	let totalOccurrences = 0;
	let doubleNoteLevelRefSources = 0;

	for (const note of noteRecords) {
		const hubLinks = note.links.filter((link) => link.resolved && link.target === 'notes/Hub.md');
		if (hubLinks.length === 0) continue;

		allSources.add(note.relPath);
		if (note.relPath.startsWith('refs/')) {
			refOnlySources.add(note.relPath);
		}

		let noteLevelCountInFile = 0;
		for (const link of hubLinks) {
			totalOccurrences++;
			if (link.kind === 'frontmatter') {
				frontmatterSources.add(note.relPath);
			} else if (link.subpath) {
				if (!subpathSources.has(link.subpath)) {
					subpathSources.set(link.subpath, new Set());
				}
				subpathSources.get(link.subpath).add(note.relPath);
			} else {
				noteLevelSources.add(note.relPath);
				noteLevelCountInFile++;
			}
		}

		if (note.relPath.startsWith('refs/') && noteLevelCountInFile >= 2) {
			doubleNoteLevelRefSources++;
		}
	}

	const bySubpath = {};
	for (const key of [...subpathSources.keys()].sort()) {
		bySubpath[key] = subpathSources.get(key).size;
	}

	return {
		target: 'notes/Hub.md',
		totalSources: allSources.size,
		refOnlySources: refOnlySources.size,
		noteLevelSources: noteLevelSources.size,
		frontmatterSources: frontmatterSources.size,
		bySubpath,
		doubleNoteLevelRefSources,
		totalOccurrences,
	};
}

async function writeObsidianConfig(vaultDir) {
	const obsidianDir = path.join(vaultDir, '.obsidian');
	await mkdir(obsidianDir, { recursive: true });
	const appJson = {
		newLinkFormat: 'shortest',
		useMarkdownLinks: false,
		alwaysUpdateLinks: false,
	};
	const communityPlugins = [PLUGIN_ID];
	await writeFile(path.join(obsidianDir, 'app.json'), JSON.stringify(appJson, null, '\t') + '\n', 'utf8');
	await writeFile(path.join(obsidianDir, 'community-plugins.json'), JSON.stringify(communityPlugins, null, '\t') + '\n', 'utf8');
}

async function runPool(items, concurrency, worker) {
	let cursor = 0;
	const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			await worker(items[idx], idx);
		}
	});
	await Promise.all(runners);
}

async function generateDefaultVault(outDir) {
	const start = performance.now();
	assertIsolated(outDir);
	assertIsolated(EXPECTED_FILE);

	await rm(outDir, { recursive: true, force: true });
	await mkdir(path.join(outDir, 'notes'), { recursive: true });
	await mkdir(path.join(outDir, 'refs'), { recursive: true });
	await mkdir(path.join(outDir, 'assets'), { recursive: true });

	const noteRecords = [];

	const hubContent = buildHubNote();
	noteRecords.push({
		relPath: 'notes/Hub.md',
		content: hubContent,
		links: [],
		fakeLinksExcluded: 0,
	});

	for (let i = 1; i <= 150; i++) {
		noteRecords.push(buildRefNote(i));
	}

	const longNote = buildLongNote();
	noteRecords.push(longNote);

	const denseNote = buildDenseNote();
	noteRecords.push(denseNote);

	noteRecords.push(buildStructuresNote());

	noteRecords.push(
		buildChainNote('A', [{ syntax: '[[Chain B]]', target: 'notes/Chain B.md', linkpath: 'Chain B', subpath: null, desc: 'forward to Chain B' }], 'Part 2'),
		buildChainNote('B', [
			{ syntax: '[[Chain C]]', target: 'notes/Chain C.md', linkpath: 'Chain C', subpath: null, desc: 'forward to Chain C' },
			{ syntax: '[[Chain A#Part 2]]', target: 'notes/Chain A.md', linkpath: 'Chain A', subpath: 'Part 2', desc: 'subpath back to Chain A' },
		]),
		buildChainNote('C', [
			{ syntax: '[[Chain D]]', target: 'notes/Chain D.md', linkpath: 'Chain D', subpath: null, desc: 'forward to Chain D' },
			{ syntax: '[[Chain A]]', target: 'notes/Chain A.md', linkpath: 'Chain A', subpath: null, desc: 'return loop to Chain A' },
		]),
		buildChainNote('D', []),
	);

	noteRecords.push(...buildAuxNotes());

	await runPool(noteRecords, 32, async (note) => {
		const fullPath = path.join(outDir, note.relPath);
		await writeFile(fullPath, note.content, 'utf8');
		if (typeof note.mtimeOffsetSec === 'number') {
			const ts = BASE_MTIME_SEC + note.mtimeOffsetSec;
			await utimes(fullPath, ts, ts);
		}
	});

	const pngBytes = buildSolidPng(64, 40, [0x4a, 0x78, 0xa8]);
	const pdfBytes = buildMinimalPdf();
	await writeFile(path.join(outDir, 'assets', 'Diagram.png'), pngBytes);
	await writeFile(path.join(outDir, 'assets', 'Spec Sheet.pdf'), pdfBytes);

	await writeObsidianConfig(outDir);

	const notesSummary = {};
	for (const note of noteRecords) {
		const lineCount = note.content.endsWith('\n')
			? note.content.slice(0, -1).split('\n').length
			: note.content.split('\n').length;
		notesSummary[note.relPath] = {
			lines: lineCount,
			outgoing: summarizeOutgoing(note.links, note.fakeLinksExcluded),
		};
	}

	const expected = {
		seed: SEED,
		vaultPath: outDir,
		noteCount: noteRecords.length,
		assetCount: 2,
		configCount: 2,
		totalFiles: noteRecords.length + 4,
		hubBacklinks: computeHubBacklinks(noteRecords),
		longNoteRepeatedTargets: longNote.repeatedTargets,
		denseNote: {
			path: denseNote.relPath,
			lines: notesSummary[denseNote.relPath].lines,
			linkCount: notesSummary[denseNote.relPath].outgoing.total,
		},
		notes: notesSummary,
	};

	await mkdir(path.dirname(EXPECTED_FILE), { recursive: true });
	await writeFile(EXPECTED_FILE, JSON.stringify(expected, null, '\t') + '\n', 'utf8');

	const elapsedMs = Math.round(performance.now() - start);
	console.log(`Generated default synthetic vault at ${outDir}`);
	console.log(`Files: ${expected.totalFiles} (${expected.noteCount} notes, ${expected.assetCount} assets, ${expected.configCount} config) in ${elapsedMs} ms`);
	console.log(`Expected manifest written to ${EXPECTED_FILE}`);
	console.log(JSON.stringify({
		mode: 'default',
		vault: outDir,
		expected: EXPECTED_FILE,
		noteCount: expected.noteCount,
		totalFiles: expected.totalFiles,
		hubBacklinkSources: expected.hubBacklinks.totalSources,
		longNoteOutgoing: expected.notes['notes/Long Note.md'].outgoing.total,
		denseNoteLinks: expected.denseNote.linkCount,
		elapsedMs,
	}));
}

async function generateScaleVault(outDir, scaleCount) {
	const start = performance.now();
	assertIsolated(outDir);
	assertIsolated(EXPECTED_SCALE_FILE);

	if (!Number.isInteger(scaleCount) || scaleCount < 2) {
		throw new Error(`--scale must be an integer >= 2, received: ${scaleCount}`);
	}

	await rm(outDir, { recursive: true, force: true });
	await mkdir(path.join(outDir, 'notes'), { recursive: true });
	await mkdir(path.join(outDir, 'scale'), { recursive: true });

	await writeFile(path.join(outDir, 'notes', 'Hub.md'), buildHubNote(), 'utf8');

	const rng = mulberry32(SEED);
	const width = Math.max(5, String(scaleCount).length);
	let totalLinks = 0;
	let hubBacklinkSources = 0;
	let hubBacklinkOccurrences = 0;

	const jobs = new Array(scaleCount);
	for (let i = 1; i <= scaleCount; i++) {
		const targetLines = randInt(rng, 20, 60);
		const peerLinkCount = randInt(rng, 3, 12);
		const linksToHub = i % 10 === 0;
		const peers = [];
		for (let k = 0; k < peerLinkCount; k++) {
			let peer = randInt(rng, 1, scaleCount - 1);
			if (peer >= i) peer++;
			peers.push(peer);
		}
		totalLinks += peerLinkCount + (linksToHub ? 1 : 0);
		if (linksToHub) {
			hubBacklinkSources++;
			hubBacklinkOccurrences++;
		}
		jobs[i - 1] = { i, targetLines, peers, linksToHub };
	}

	await runPool(jobs, 64, async ({ i, targetLines, peers, linksToHub }) => {
		const id = pad(i, width);
		const lines = [`# Note ${id}`, ''];
		if (linksToHub) {
			lines.push(`Hub anchor link: [[Hub]] from scale note ${id}.`);
		}
		for (let p = 0; p < peers.length; p++) {
			const peerId = pad(peers[p], width);
			lines.push(`Peer reference ${pad(p + 1, 2)}: [[Note ${peerId}]] in synthetic scale graph.`);
		}
		let filler = 1;
		while (lines.length < targetLines) {
			lines.push(`Scale note ${id} filler line ${pad(filler++, 2)}: deterministic synthetic prose.`);
		}
		await writeFile(path.join(outDir, 'scale', `Note ${id}.md`), lines.join('\n') + '\n', 'utf8');
	});

	await writeObsidianConfig(outDir);

	const expectedScale = {
		seed: SEED,
		scale: scaleCount,
		vaultPath: outDir,
		noteCount: scaleCount + 1,
		scaleNotes: scaleCount,
		configCount: 2,
		totalFiles: scaleCount + 3,
		totalLinks,
		hubBacklinkSources,
		hubBacklinkOccurrences,
	};

	await mkdir(path.dirname(EXPECTED_SCALE_FILE), { recursive: true });
	await writeFile(EXPECTED_SCALE_FILE, JSON.stringify(expectedScale, null, '\t') + '\n', 'utf8');

	const elapsedMs = Math.round(performance.now() - start);
	console.log(`Generated scale synthetic vault at ${outDir}`);
	console.log(`Files: ${expectedScale.totalFiles} (${expectedScale.noteCount} notes, ${expectedScale.configCount} config) in ${elapsedMs} ms`);
	console.log(`Expected scale manifest written to ${EXPECTED_SCALE_FILE}`);
	console.log(JSON.stringify({
		mode: 'scale',
		scale: scaleCount,
		vault: outDir,
		expected: EXPECTED_SCALE_FILE,
		noteCount: expectedScale.noteCount,
		totalFiles: expectedScale.totalFiles,
		totalLinks,
		hubBacklinkSources,
		elapsedMs,
	}));
}

function parseArgs(argv) {
	let out = null;
	let scale = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--out') {
			out = argv[++i];
			if (!out) throw new Error('Missing value for --out');
		} else if (arg === '--scale') {
			const raw = argv[++i];
			if (!raw) throw new Error('Missing value for --scale');
			scale = Number(raw);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return { out, scale };
}

async function main() {
	const { out, scale } = parseArgs(process.argv.slice(2));
	if (scale !== null) {
		const outDir = out ? path.resolve(out) : VAULT_SCALE_DIR;
		await generateScaleVault(outDir, scale);
	} else {
		const outDir = out ? path.resolve(out) : VAULT_DIR;
		await generateDefaultVault(outDir);
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
});
