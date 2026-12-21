import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: { alias: { obsidian: fileURLToPath(new URL('./test/mocks/obsidian.ts', import.meta.url)) } },
	// DOM tests use // @vitest-environment jsdom on their first line.
	test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
