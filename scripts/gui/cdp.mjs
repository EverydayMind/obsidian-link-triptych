import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CDP_PORT, SHOTS_DIR, assertIsolated } from './paths.mjs';

const OBSIDIAN_PAGE_PREFIX = 'app://obsidian.md/index.html';
const DEFAULT_TIMEOUT_MS = 30000;

const MOUSE_BUTTONS = {
	none: 0,
	left: 1,
	right: 2,
	middle: 4,
};

const SPECIAL_KEYS = {
	Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
	Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
	Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
	Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
	Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
	ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
	ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
	ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
	ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
	PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
	PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
	Home: { key: 'Home', code: 'Home', keyCode: 36 },
	End: { key: 'End', code: 'End', keyCode: 35 },
	Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
	' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
};

export async function listTargets({ port = CDP_PORT, timeoutMs = 5000 } = {}) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
			signal: controller.signal,
		});
		if (!res.ok) {
			throw new Error(`CDP /json/list returned HTTP ${res.status}`);
		}
		const list = await res.json();
		if (!Array.isArray(list)) {
			throw new Error('CDP /json/list returned non-array payload');
		}
		return list;
	} finally {
		clearTimeout(timer);
	}
}

export async function connect({ port = CDP_PORT, match, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
	const targets = await listTargets({ port });
	const obsidianPages = targets.filter(
		(t) => t && t.type === 'page' && typeof t.url === 'string' && t.url.startsWith(OBSIDIAN_PAGE_PREFIX),
	);
	const target = typeof match === 'function' ? obsidianPages.find(match) : obsidianPages[0];
	if (!target) {
		throw new Error(`No Obsidian CDP page target found on port ${port}`);
	}
	if (!target.webSocketDebuggerUrl) {
		throw new Error(`Matched CDP target has no webSocketDebuggerUrl (id=${target.id})`);
	}

	const ws = new WebSocket(target.webSocketDebuggerUrl);
	let nextId = 1;
	const pending = new Map();

	const rejectAll = (reason) => {
		const err = reason instanceof Error ? reason : new Error(String(reason));
		for (const entry of pending.values()) {
			clearTimeout(entry.timer);
			entry.reject(err);
		}
		pending.clear();
	};

	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new Error(`Timed out connecting to CDP WebSocket (${target.webSocketDebuggerUrl})`));
			try {
				ws.close();
			} catch {
				// Ignore close errors after timeout.
			}
		}, Math.min(timeoutMs, 15000));

		const onOpen = () => {
			clearTimeout(timer);
			ws.removeEventListener('error', onError);
			resolve();
		};
		const onError = (evt) => {
			clearTimeout(timer);
			ws.removeEventListener('open', onOpen);
			const msg = evt?.message || evt?.error?.message || 'WebSocket connection error';
			reject(new Error(`Failed to open CDP WebSocket: ${msg}`));
		};

		ws.addEventListener('open', onOpen, { once: true });
		ws.addEventListener('error', onError, { once: true });
	});

	ws.addEventListener('message', (event) => {
		const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
		let msg;
		try {
			msg = JSON.parse(raw);
		} catch {
			return;
		}
		if (typeof msg.id !== 'number') return;
		const entry = pending.get(msg.id);
		if (!entry) return;
		pending.delete(msg.id);
		clearTimeout(entry.timer);
		if (msg.error) {
			entry.reject(new Error(`CDP ${entry.method} failed (${msg.error.code}): ${msg.error.message}`));
		} else {
			entry.resolve(msg.result);
		}
	});

	ws.addEventListener('close', () => {
		rejectAll(new Error('CDP WebSocket closed'));
	});

	ws.addEventListener('error', (evt) => {
		const msg = evt?.message || evt?.error?.message || 'CDP WebSocket error';
		rejectAll(new Error(msg));
	});

	function send(method, params = {}, callTimeoutMs = DEFAULT_TIMEOUT_MS) {
		if (ws.readyState !== WebSocket.OPEN) {
			return Promise.reject(new Error(`Cannot send CDP ${method}: WebSocket is not open`));
		}
		const id = nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`CDP ${method} timed out after ${callTimeoutMs} ms`));
			}, callTimeoutMs);
			pending.set(id, { method, resolve, reject, timer });
			ws.send(JSON.stringify({ id, method, params }));
		});
	}

	async function evaluate(expression, { callTimeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
		const result = await send(
			'Runtime.evaluate',
			{
				expression,
				awaitPromise: true,
				returnByValue: true,
			},
			callTimeoutMs,
		);
		if (result?.exceptionDetails) {
			const details = result.exceptionDetails;
			const desc = details.exception?.description
				|| details.exception?.value
				|| details.text
				|| 'Uncaught exception during Runtime.evaluate';
			throw new Error(String(desc));
		}
		return result?.result?.value;
	}

	async function screenshot(filePath) {
		const resolved = path.resolve(filePath);
		await mkdir(path.dirname(resolved), { recursive: true });
		const res = await send('Page.captureScreenshot', { format: 'png' });
		if (!res?.data) {
			throw new Error('Page.captureScreenshot returned no image data');
		}
		await writeFile(resolved, Buffer.from(res.data, 'base64'));
		return resolved;
	}

	async function click(x, y, { button = 'left', clickCount = 1 } = {}) {
		const buttons = MOUSE_BUTTONS[button] ?? MOUSE_BUTTONS.left;
		await send('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			x,
			y,
			button: 'none',
			buttons: 0,
		});
		await send('Input.dispatchMouseEvent', {
			type: 'mousePressed',
			x,
			y,
			button,
			buttons,
			clickCount,
		});
		await send('Input.dispatchMouseEvent', {
			type: 'mouseReleased',
			x,
			y,
			button,
			buttons: 0,
			clickCount,
		});
	}

	async function wheel(x, y, deltaY, { deltaX = 0 } = {}) {
		await send('Input.dispatchMouseEvent', {
			type: 'mouseWheel',
			x,
			y,
			deltaX,
			deltaY,
		});
	}

	async function key(keyName, { modifiers = 0 } = {}) {
		const spec = SPECIAL_KEYS[keyName];
		if (spec) {
			await send('Input.dispatchKeyEvent', {
				type: spec.text ? 'keyDown' : 'rawKeyDown',
				key: spec.key,
				code: spec.code,
				windowsVirtualKeyCode: spec.keyCode,
				nativeVirtualKeyCode: spec.keyCode,
				text: spec.text,
				unmodifiedText: spec.text,
				modifiers,
			});
			await send('Input.dispatchKeyEvent', {
				type: 'keyUp',
				key: spec.key,
				code: spec.code,
				windowsVirtualKeyCode: spec.keyCode,
				nativeVirtualKeyCode: spec.keyCode,
				modifiers,
			});
			return;
		}
		const ch = String(keyName);
		const codePoint = ch.length === 1 ? ch.toUpperCase().charCodeAt(0) : 0;
		await send('Input.dispatchKeyEvent', {
			type: 'keyDown',
			key: ch,
			text: ch,
			unmodifiedText: ch,
			windowsVirtualKeyCode: codePoint,
			nativeVirtualKeyCode: codePoint,
			modifiers,
		});
		await send('Input.dispatchKeyEvent', {
			type: 'keyUp',
			key: ch,
			windowsVirtualKeyCode: codePoint,
			nativeVirtualKeyCode: codePoint,
			modifiers,
		});
	}

	async function focusEmulation(enabled = true) {
		await send('Emulation.setFocusEmulationEnabled', { enabled });
	}

	async function close() {
		rejectAll(new Error('CDP client closed'));
		if (ws.readyState === WebSocket.CLOSED) return;
		await new Promise((resolve) => {
			const timer = setTimeout(resolve, 1000);
			ws.addEventListener(
				'close',
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
			try {
				ws.close();
			} catch {
				clearTimeout(timer);
				resolve();
			}
		});
	}

	return {
		target,
		send,
		evaluate,
		screenshot,
		click,
		wheel,
		key,
		focusEmulation,
		close,
	};
}

async function runCli() {
	const [command, ...rest] = process.argv.slice(2);
	if (command !== 'eval' && command !== 'shot') {
		console.log(JSON.stringify({ ok: false, error: 'Usage: node scripts/gui/cdp.mjs <eval "<expr>" | shot <filename>>' }));
		process.exitCode = 1;
		return;
	}

	const arg = rest.join(' ').trim();
	if (!arg) {
		console.log(JSON.stringify({ ok: false, error: `Missing argument for "${command}"` }));
		process.exitCode = 1;
		return;
	}

	let client;
	try {
		client = await connect({ port: CDP_PORT });
		if (command === 'eval') {
			const value = await client.evaluate(arg);
			console.log(JSON.stringify({ ok: true, value }));
		} else {
			const targetPath = assertIsolated(path.isAbsolute(arg) ? arg : path.join(SHOTS_DIR, arg));
			const savedPath = await client.screenshot(targetPath);
			console.log(JSON.stringify({ ok: true, path: savedPath }));
		}
	} catch (err) {
		console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
		process.exitCode = 1;
	} finally {
		if (client) await client.close();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	await runCli();
}
