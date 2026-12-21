import obsidianmd from 'eslint-plugin-obsidianmd';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';

export default defineConfig([
	{ ignores: ['node_modules/**', 'main.js', 'coverage/**', 'artifacts/**', '.npm-cache/**'] },
	{ files: ['test/**/*.ts', '*.ts', '*.mjs', 'scripts/**/*.mjs'], extends: [tseslint.configs.recommended] },
	{ files: ['src/**/*.ts'], extends: [obsidianmd.configs.recommended] },
	{ files: ['src/**/*.ts'], languageOptions: { parserOptions: { project: './tsconfig.json' } } },
]);
