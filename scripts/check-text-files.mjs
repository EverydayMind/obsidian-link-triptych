import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname, basename } from 'node:path';

const gitFiles = (args) => execFileSync('git', ['ls-files', '-z', ...args]).toString('utf8').split('\0').filter(Boolean);
const files = [...new Set([...gitFiles([]), ...gitFiles(['--others', '--exclude-standard'])])].filter((file) => {
	if (file === 'main.js' || file.split('/').includes('node_modules')) return false;
	return ['.ts', '.mjs', '.js', '.json', '.md', '.css', '.yml', '.yaml', '.txt'].includes(extname(file)) || ['.gitignore', '.gitattributes', '.editorconfig', '.npmrc', '.nvmrc'].includes(basename(file));
});
let failed = false;
const report = (file, line, reason) => { console.error(`${file}:${line}: ${reason}`); failed = true; };
for (const file of files) {
	const bytes = readFileSync(file);
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) report(file, 1, 'UTF-8 BOM');
	let line = 1;
	for (const byte of bytes) {
		if (byte === 13) report(file, line, 'CR byte');
		if (byte === 10) line++;
	}
	let content;
	try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
	catch { report(file, 1, 'invalid UTF-8'); continue; }
	const lines = content.split('\n');
	if (file === 'AGENTS.md' && lines.length - (content.endsWith('\n') ? 1 : 0) > 150) report(file, 151, 'exceeds 150 lines');
	if (/^(src|test)\/.*\.ts$/.test(file)) {
		for (const [index, text] of lines.entries()) {
			for (const match of text.matchAll(/\\u([0-9a-fA-F]{4})/g)) {
				const code = parseInt(match[1], 16);
				if ((code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f) || (code >= 0xac00 && code <= 0xd7af)) report(file, index + 1, 'escaped Hangul');
			}
			if (/\?{3,}/.test(text)) report(file, index + 1, 'three or more question marks');
		}
	}
}
if (failed) process.exitCode = 1;
else console.log(`text-check: OK (${files.length} files)`);
