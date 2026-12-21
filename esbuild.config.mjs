import { builtinModules } from 'node:module';
import * as esbuild from 'esbuild';

const production = process.argv.includes('production');
const options = {
	entryPoints: ['src/main.ts'],
	bundle: true,
	format: 'cjs',
	target: 'es2021',
	outfile: 'main.js',
	external: ['obsidian', 'electron', '@codemirror/*', '@lezer/common', '@lezer/highlight', '@lezer/lr', ...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
	minifyWhitespace: production,
	minifySyntax: production,
	// Shortened identifiers have been measured to slow the first Windows Defender scan severalfold.
	minifyIdentifiers: false,
	legalComments: 'none',
	sourcemap: production ? false : 'inline',
};
if (production) {
	await esbuild.build(options);
} else {
	const context = await esbuild.context(options);
	await context.watch();
}
