// WP-S host probe: measures, without the plugin, whether the overlay + padding
// approach and the CM6 coordinate formulas hold in the running isolated
// Obsidian. Uses the private view.editor.cm for measurement only (test code,
// never product code). Usage: node scripts/gui/host-probe.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect } from './cdp.mjs';
import { RUNS_DIR, VAULT_DIR, assertIsolated, isSamePath } from './paths.mjs';

const client = await connect({});
const base = await client.evaluate('app.vault.adapter.basePath');
if (!isSamePath(base, VAULT_DIR)) throw new Error('not the isolated vault: ' + base);
await client.focusEmulation();

const expr = String.raw`(async () => {
	const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
	const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };
	const out = {};
	if (!app.workspace.leftSplit.collapsed) app.workspace.leftSplit.collapse();
	const leaf = app.workspace.getLeaf(false);
	await leaf.openFile(app.vault.getAbstractFileByPath('notes/Long Note.md'));
	await frames(3);
	const view = leaf.view;
	const cm = view.editor.cm; // spike only: private member, never in product code
	const scroller = cm.scrollDOM;
	const contentEl = view.contentEl;
	out.mode = view.getMode();
	out.livePreview = view.currentMode?.sourceMode === false;
	out.readable = !!contentEl.querySelector('.markdown-source-view.is-readable-line-width');
	out.scale = { x: cm.scaleX ?? null, y: cm.scaleY ?? null };
	out.contentChildren = [...contentEl.children].map((e) => e.className);
	out.contentElStyle = { position: getComputedStyle(contentEl).position, pl: getComputedStyle(contentEl).paddingLeft, pr: getComputedStyle(contentEl).paddingRight, w: contentEl.clientWidth };

	const doc = cm.state.doc.toString();
	const measureTop = () => {
		const sr = scroller.getBoundingClientRect();
		const h = sr.top - cm.documentTop;
		const docOffset = cm.documentTop - sr.top + scroller.scrollTop;
		if (h <= 0) return { h, docOffset, aboveDoc: true, scrollTop: scroller.scrollTop };
		const block = cm.lineBlockAtHeight(h);
		return { h, docOffset, aboveDoc: false, from: block.from, line: cm.state.doc.lineAt(block.from).number, ratio: (h - block.top) / block.height, top: block.top, height: block.height, scrollTop: scroller.scrollTop };
	};
	const restore = async (saved) => {
		if (saved.aboveDoc) { scroller.scrollTop = saved.scrollTop; await frames(2); return; }
		await new Promise((resolve) => cm.requestMeasure({ read: () => null, write: () => {
			const sr = scroller.getBoundingClientRect();
			const docOffset = cm.documentTop - sr.top + scroller.scrollTop;
			const b = cm.lineBlockAt(saved.from);
			scroller.scrollTop = docOffset + b.top + saved.ratio * b.height;
			resolve();
		} }));
		await frames(2);
	};

	// 1. position preservation across padding change, at a mid-document position
	scroller.scrollTop = 2500;
	await frames(3);
	const before = measureTop();
	const widthsBefore = { cmContent: cm.contentDOM.getBoundingClientRect().width, sizer: contentEl.querySelector('.cm-sizer')?.getBoundingClientRect().width ?? null };
	const style = document.createElement('style');
	style.id = 'lt-spike-style';
	style.textContent = '.lt-spike-host{position:relative;padding-left:calc(300px + var(--lt-orig-pl,0px)) !important;padding-right:calc(300px + var(--lt-orig-pr,0px)) !important}.lt-spike-root{position:absolute;inset:0;pointer-events:none;outline:2px dashed red}';
	document.head.appendChild(style);
	contentEl.style.setProperty('--lt-orig-pl', getComputedStyle(contentEl).paddingLeft);
	contentEl.style.setProperty('--lt-orig-pr', getComputedStyle(contentEl).paddingRight);
	contentEl.classList.add('lt-spike-host');
	const root = contentEl.createDiv({ cls: 'lt-spike-root' });
	await frames(3);
	const afterNoRestore = measureTop();
	await restore(before);
	const afterRestore = measureTop();
	const widthsAfter = { cmContent: cm.contentDOM.getBoundingClientRect().width, sizer: contentEl.querySelector('.cm-sizer')?.getBoundingClientRect().width ?? null };
	const rr = root.getBoundingClientRect();
	const cr = contentEl.getBoundingClientRect();
	const sr = scroller.getBoundingClientRect();
	out.padding = { before, afterNoRestore, afterRestore, widthsBefore, widthsAfter,
		rootVsContent: { root: [rr.left, rr.top, rr.width, rr.height], content: [cr.left, cr.top, cr.width, cr.height] },
		scrollerRect: [sr.left, sr.top, sr.width, sr.height],
		inlineTitle: (() => { const t = contentEl.querySelector('.inline-title'); return t ? t.getBoundingClientRect().width : null; })(),
		metadata: (() => { const t = contentEl.querySelector('.metadata-container'); return t ? t.getBoundingClientRect().width : null; })(),
		sameEditorNode: contentEl.contains(cm.dom) };

	// 2. overlay stays put while the center scrolls
	const r0 = root.getBoundingClientRect().top;
	scroller.scrollTop += 400;
	await frames(2);
	out.overlayFixedOnScroll = Math.abs(root.getBoundingClientRect().top - r0) < 0.5;

	// 3. coordsAtPos on special anchors (scroll each into view first)
	const probe = async (needle, label) => {
		const at = doc.indexOf(needle);
		if (at < 0) return { label, found: false };
		const to = at + needle.length;
		cm.dispatch({ effects: cm.constructor.scrollIntoView(at, { y: 'center' }) });
		await frames(3);
		const inViewport = at >= cm.viewport.from && to <= cm.viewport.to;
		const c = cm.coordsAtPos(to, -1);
		const s = cm.coordsAtPos(at, 1);
		const blk = cm.lineBlockAt(at);
		const sr2 = scroller.getBoundingClientRect();
		const docOffset = cm.documentTop - sr2.top + scroller.scrollTop;
		const estimatedCy = blk.top + docOffset;
		const actualCy = c ? (c.top + c.bottom) / 2 - sr2.top + scroller.scrollTop : null;
		return { label, inViewport, end: c ? [Math.round(c.left), Math.round(c.top), Math.round(c.bottom)] : null, start: s ? [Math.round(s.left), Math.round(s.top)] : null, estimatedCy: Math.round(estimatedCy), actualCy: actualCy === null ? null : Math.round(actualCy), blockHeight: Math.round(blk.height) };
	};
	out.coords = [];
	out.coords.push(await probe('[[Hub#Section B]]', 'plain-link'));
	out.coords.push(await probe('[[Ref 003\\|별칭]]', 'table-cell-link'));
	out.coords.push(await probe('![[Diagram.png]]', 'image-embed'));
	out.coords.push(await probe('![[Chain A]]', 'note-embed'));
	out.coords.push(await probe('[[Front Target]]', 'frontmatter-link'));
	const longLine = doc.split('\n').find((l) => l.length > 400 && l.includes('[['));
	if (longLine) {
		const m = longLine.match(/\[\[[^\]]+\]\][^\[]*$/);
		out.coords.push(await probe(m ? m[0].slice(0, m[0].indexOf(']]') + 2) : longLine.slice(-20), 'wrapped-line-end-link'));
	}

	// 4. remove everything and confirm restoration
	scroller.scrollTop = 1800;
	await frames(3);
	const beforeOff = measureTop();
	contentEl.classList.remove('lt-spike-host');
	contentEl.style.removeProperty('--lt-orig-pl');
	contentEl.style.removeProperty('--lt-orig-pr');
	root.remove();
	style.remove();
	await frames(2);
	await restore(beforeOff);
	const afterOff = measureTop();
	out.disable = { beforeOff, afterOff, leftovers: document.querySelectorAll('.lt-spike-root, #lt-spike-style, .lt-spike-host').length, contentStyleAttr: contentEl.getAttribute('style') };

	// 5. near-top case (inline title visible)
	scroller.scrollTop = 0;
	await frames(2);
	out.topCase = measureTop();
	return out;
})()`;

const result = await client.evaluate(expr);
await client.close();
await mkdir(assertIsolated(RUNS_DIR), { recursive: true });
const outFile = assertIsolated(path.join(RUNS_DIR, `host-probe-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
await writeFile(outFile, JSON.stringify(result, null, '\t') + '\n', 'utf8');
console.log(JSON.stringify(result, null, 2));
console.error(`Report saved to ${outFile}`);
