import { spawnSync } from 'node:child_process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const steps = [
	['text', npm, ['run', 'text:check']],
	['typecheck', npm, ['run', 'typecheck']],
	['lint', npm, ['run', 'lint']],
	['test', npm, ['test']],
	['build', npm, ['run', 'build']],
	['diff-check', 'git', ['diff', '--check']],
];
const index = process.argv.indexOf('--steps');
const selected = index < 0 ? steps : steps.filter(([name]) => (process.argv[index + 1] ?? '').split(',').includes(name));
if (index >= 0 && (!process.argv[index + 1] || selected.length !== new Set(process.argv[index + 1].split(',')).size)) {
	console.error('Invalid --steps selection');
	process.exit(1);
}
let passed = 0;
for (const [name, command, args] of selected) {
	const start = performance.now();
	const windowsNpm = process.platform === 'win32' && command === npm;
	const result = windowsNpm
		? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', [command, ...args].join(' ')], { stdio: 'inherit' })
		: spawnSync(command, args, { stdio: 'inherit' });
	const ok = result.status === 0 && !result.error;
	if (result.error) console.error(result.error.message);
	if (ok) passed++;
	console.log(`${name}: ${ok ? 'PASS' : 'FAIL'} (${((performance.now() - start) / 1000).toFixed(2)}s)`);
}
console.log(`verify: ${passed}/${selected.length} passed`);
if (passed !== selected.length) process.exitCode = 1;
