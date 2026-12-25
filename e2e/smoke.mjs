#!/usr/bin/env node
/**
 * Browser smoke tests for the flows that type checks can't catch (popups
 * that render but can't be clicked, state that doesn't persist, …).
 *
 *   npm run test:e2e
 *
 * Starts `vite dev` on a spare port, drives a fresh headless Chrome profile
 * through each scenario and exits non-zero on the first failure. Set
 * CHROME_PATH to use a specific Chrome; otherwise puppeteer's bundled one
 * is tried, then the system Chrome on macOS.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import JSZip from 'jszip';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const PORT = Number(process.env.E2E_PORT ?? 5299);
const BASE = `http://localhost:${PORT}`;
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The app's "mod" key: ⌘ on macOS, Ctrl elsewhere.
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

// ------------------------------------------------------------ harness

const serverLines = [];

// page.evaluate keeps what it awaits alive in the page. DevTools holds the
// promise an evaluate returns only weakly: if the page collects garbage while
// it is still pending (an import() of an app module, on a busy CI runner), the
// evaluate fails with "Promise was collected" although nothing went wrong.
// A promise referenced from the page can't be collected.
function holdEvaluatedPromises(page) {
	const evaluate = page.evaluate.bind(page);
	page.evaluate = (fn, ...args) => {
		if (typeof fn === 'function') {
			return evaluate(
				(source, ...values) => {
					const result = (0, eval)(`(${source})`)(...values);
					if (!(result instanceof Promise)) return result;
					const held = (globalThis.__smokeHeld ??= new Set());
					held.add(result);
					const release = () => held.delete(result);
					result.then(release, release);
					return result;
				},
				fn.toString(),
				...args
			);
		}
		if (typeof fn === 'string' && /^\s*\(async\b/.test(fn)) {
			return evaluate(
				`(() => { const result = ${fn}; const held = (globalThis.__smokeHeld ??= new Set()); held.add(result); const release = () => held.delete(result); result.then(release, release); return result; })()`
			);
		}
		return evaluate(fn, ...args);
	};
}

// What happened to the scenario's pages besides the test's own steps: reloads,
// a renderer crash, the dev server's messages. Printed when a scenario fails.
let pageEvents = [];

function startServer() {
	const server = spawn('npx', ['vite', 'dev', '--port', String(PORT), '--strictPort'], {
		stdio: ['ignore', 'pipe', 'pipe'],
		// Own process group: stopping it also stops vite, not just npx.
		detached: true
	});
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('vite dev did not start')), 60_000);
		// The server's last words, for the report of a failing scenario (a
		// dependency optimised late reloads every open page, for one).
		const remember = (chunk) => {
			for (const line of chunk.toString().replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
				if (line.trim()) serverLines.push(`${new Date().toISOString().slice(11, 23)} ${line.trim()}`);
			}
			serverLines.splice(0, Math.max(0, serverLines.length - 200));
		};
		server.stdout.on('data', remember);
		server.stderr.on('data', remember);
		server.stdout.on('data', (chunk) => {
			// Without colour codes: with CI set, vite colours the port separately.
			if (chunk.toString().replace(/\x1b\[[0-9;]*m/g, '').includes(`localhost:${PORT}`)) {
				clearTimeout(timer);
				resolve(server);
			}
		});
		server.on('exit', (code) => reject(new Error(`vite dev exited (${code})`)));
	});
}

function stopServer(server) {
	try {
		process.kill(-server.pid);
	} catch {
		server.kill();
	}
}

async function launchBrowser(profileDir) {
	// GitHub's Ubuntu runners block Chrome's sandbox (AppArmor). HEADFUL=1
	// (CI runs it under xvfb-run): headless Chrome on Linux has no mouse,
	// reports (hover: none), and the app then hides its hover UI.
	const options = {
		headless: !process.env.HEADFUL,
		userDataDir: profileDir,
		args: [
			...(process.env.CI ? ['--no-sandbox'] : []),
			// Room for the 1400x900 viewport the scenarios set.
			...(process.env.HEADFUL ? ['--window-size=1600,1000'] : [])
		]
	};
	const candidates = [process.env.CHROME_PATH, undefined, existsSync(MAC_CHROME) ? MAC_CHROME : null];
	let lastError;
	for (const executablePath of candidates.filter((c) => c !== null)) {
		try {
			return await puppeteer.launch({ ...options, ...(executablePath ? { executablePath } : {}) });
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError;
}

// Contexts opened by the running scenario; closed when it ends, so earlier
// scenarios' app instances (timers, workers) don't pile up and stall Chrome.
const openContexts = [];

/**
 * Fresh browser profile + page at the app root, with errors collected.
 * `setup(page)` runs before the app loads (scripts for the new document).
 */
async function freshPage(browser, setup) {
	const context = await browser.createBrowserContext();
	openContexts.push(context);
	const page = await context.newPage();
	await page.setViewport({ width: 1400, height: 900 });
	// CPU_THROTTLE=4 runs the page four times slower, like a busy CI runner:
	// for chasing failures that only show there.
	if (process.env.CPU_THROTTLE) await page.emulateCPUThrottling(Number(process.env.CPU_THROTTLE));
	holdEvaluatedPromises(page);
	const errors = [];
	page.on('pageerror', (err) => errors.push(err.message));
	const stamp = () => new Date().toISOString().slice(11, 23);
	page.on('error', (err) => pageEvents.push(`${stamp()} page crashed: ${err.message}`));
	page.on('framenavigated', (frame) => {
		if (frame === page.mainFrame()) pageEvents.push(`${stamp()} main frame now at ${frame.url()}`);
	});
	page.on('console', (msg) => {
		if (msg.text().includes('[vite]') || msg.type() === 'error' || msg.type() === 'warn') pageEvents.push(`${stamp()} console ${msg.type()}: ${msg.text().slice(0, 200)}`);
	});
	page.on('requestfailed', (req) => pageEvents.push(`${stamp()} request failed: ${req.url().slice(0, 160)} ${req.failure()?.errorText ?? ''}`));
	page.on('response', (res) => {
		if (res.status() >= 400) pageEvents.push(`${stamp()} ${res.status()} ${res.url().slice(0, 160)}`);
	});
	// The automatic daily digest would add a note 5 s after start, in the
	// middle of a scenario: mark today's as done.
	await page.evaluateOnNewDocument(() => {
		// Top window only: plugin sandboxes (no storage) run this too.
		if (window !== window.top) return;
		const d = new Date();
		const today = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
		localStorage.setItem('kurumi-last-auto-digest', today);
		// Same for last week's automatic review note (weekly-review.ts).
		const monday = new Date(d);
		monday.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7);
		const iso = (x) => [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'), String(x.getDate()).padStart(2, '0')].join('-');
		localStorage.setItem('kurumi-last-auto-review', iso(monday));
	});
	if (setup) await setup(page);
	await page.goto(BASE, { waitUntil: 'load' });
	await page.waitForSelector('aside');
	// Deliberate: lets the start-up work (digest and review checks, the
	// note-task sync starting) finish before a scenario begins. Nothing is
	// read here; scenarios wait for what they look at.
	await sleep(800);
	return { page, errors, context };
}

// ------------------------------------------------- linked folders (desktop)
//
// The desktop app can't be started here, so these scenarios give the page
// what the app would: `window.__TAURI_INTERNALS__.invoke`, answering
// folder_pick and the linked_* commands (desktop/src-tauri/src/linked.rs)
// from files kept in memory, with the same contract: hash-guarded writes
// (ConflictError), a long poll for changes, errors as "NameError: …". They
// show that the app's side works in a real browser. They don't cover the
// real file system, the real watcher or Tauri's bridge (Rust's own tests
// and the desktop selftest do).

const LINKED_ROOT = '/fake/knowledge';

/**
 * Before the app loads: the fake desktop app over `files` (path → text; for
 * a file that isn't Markdown, its bytes in base64), and optionally a linked
 * vault already set up.
 */
async function fakeDesktop(page, files, config) {
	await page.evaluateOnNewDocument(
		(files, root, config) => {
			if (window !== window.top) return;
			const store = new Map(Object.entries(files));
			const hash = (text) => {
				let h = 0x811c9dc5;
				for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
				return h.toString(16).padStart(8, '0') + text.length.toString(16);
			};
			const open = new Map();
			const calls = [];
			const revealed = [];
			const isNote = (rel) => /\.(md|markdown)$/i.test(rel);
			// Files that aren't notes and that the page asked for since the vault
			// was opened (also ones that weren't there), with their size and time
			// as last read or reported: their changes go to a poll that asks for files.
			const tracked = new Map();
			const stamp = (rel) => (store.has(rel) ? `${store.get(rel).length}:${++clock}` : 'none');
			let clock = Date.now();
			let cursors = 1000;
			let log = [];
			let waiting = null;
			const noteFile = (rel) => ({ rel, content: store.get(rel), hash: hash(store.get(rel)), mtime: ++clock, size: store.get(rel).length });
			const flush = () => {
				if (!waiting || !log.length) return;
				const { vault, files: wanted, resolve } = waiting;
				waiting = null;
				const changes = wanted ? log : log.filter((c) => c.type === 'upsert' || (c.type === 'remove' && isNote(c.rel)));
				log = [];
				open.get(vault).cursor = ++cursors;
				resolve({ cursor: cursors, changes, rescan: false });
			};
			const vaultOf = (vault) => {
				if (!open.has(vault)) throw `InvalidStateError: the linked folder ${vault} isn't open`;
				return open.get(vault);
			};
			const checkRel = (rel) => {
				if (!rel || rel.split('/').some((part) => !part || part === '..' || part.startsWith('.'))) throw `NotAllowedError: "${rel}" is not a path inside the linked folder`;
				if (!/\.(md|markdown)$/i.test(rel)) throw `NotAllowedError: "${rel}" is not a Markdown file`;
			};
			const commands = {
				folder_pick: () => ({ path: root, name: root.slice(root.lastIndexOf('/') + 1) }),
				fs_open: ({ path }) => {
					throw `NotFoundError: ${path} doesn't exist`;
				},
				linked_open: ({ vault, root: asked, readOnly }) => {
					if (asked !== root) throw `NotFoundError: ${asked} doesn't exist`;
					if (waiting && waiting.vault === vault) {
						waiting.resolve({ cursor: 0, changes: [], rescan: true });
						waiting = null;
					}
					log = [];
					tracked.clear();
					open.set(vault, { cursor: ++cursors, readOnly });
					const dirs = new Set();
					for (const rel of store.keys()) if (isNote(rel) && rel.includes('/')) dirs.add(rel.slice(0, rel.lastIndexOf('/')));
					return { cursor: cursors, notes: [...store.keys()].filter(isNote).map(noteFile), dirs: [...dirs], skipped: 0, watch: 'events' };
				},
				linked_changes: ({ vault, cursor, files: wanted }) => {
					if (cursor !== vaultOf(vault).cursor) return { cursor: 0, changes: [], rescan: true };
					return new Promise((resolve, reject) => {
						waiting = { vault, files: wanted === true, resolve, reject };
						flush();
					});
				},
				linked_read: ({ vault, rel }) => {
					vaultOf(vault);
					checkRel(rel);
					if (!store.has(rel)) throw `NotFoundError: ${rel} doesn't exist`;
					return noteFile(rel);
				},
				linked_write: ({ vault, rel, expectedHash, content }) => {
					if (vaultOf(vault).readOnly) throw 'NotAllowedError: this linked folder is read-only';
					checkRel(rel);
					if (!store.has(rel)) throw `NotFoundError: ${rel} doesn't exist`;
					const current = hash(store.get(rel));
					if (current !== expectedHash) throw `ConflictError: ${current}`;
					store.set(rel, content);
					return { hash: hash(content), mtime: ++clock };
				},
				linked_create: ({ vault, rel, content }) => {
					if (vaultOf(vault).readOnly) throw 'NotAllowedError: this linked folder is read-only';
					checkRel(rel);
					if (store.has(rel)) throw `InvalidModificationError: ${rel} already exists`;
					store.set(rel, content);
					return { hash: hash(content), mtime: ++clock };
				},
				linked_read_bytes: ({ vault, rel }) => {
					vaultOf(vault);
					if (!rel || rel.split('/').some((part) => !part || part === '..' || part === '.' || part.startsWith('.'))) throw `NotAllowedError: "${rel}" is not a path inside the linked folder`;
					// Asked for: its changes are reported from now on, as of what is there now.
					if (!isNote(rel)) tracked.set(rel, stamp(rel));
					if (!store.has(rel)) throw `NotFoundError: ${rel} doesn't exist`;
					const text = store.get(rel);
					return (isNote(rel) ? new TextEncoder().encode(text) : Uint8Array.from(atob(text), (c) => c.charCodeAt(0))).buffer;
				},
				linked_reveal: ({ vault, rel }) => {
					vaultOf(vault);
					if (rel && !store.has(rel)) throw `NotFoundError: ${rel} doesn't exist`;
					revealed.push(rel ?? '');
					return null;
				},
				linked_close: ({ vault }) => {
					open.delete(vault);
					if (waiting && waiting.vault === vault) {
						waiting.reject(`InvalidStateError: the linked folder ${vault} isn't open`);
						waiting = null;
					}
					return null;
				}
			};
			window.__TAURI_INTERNALS__ = {
				invoke: async (cmd, args) => {
					calls.push(cmd);
					if (!commands[cmd]) throw `NotSupportedError: unknown command ${cmd}`;
					return commands[cmd](args ?? {});
				}
			};
			// For the scenario: the folder's files, the commands called, and
			// "something else changed a file" (silent: the watcher hasn't noticed).
			window.__folder = {
				read: (rel) => (store.has(rel) ? store.get(rel) : null),
				list: () => [...store.keys()].sort(),
				calls: () => calls.filter((c) => c !== 'linked_changes'),
				revealed: () => revealed,
				change(rel, content, silent = false) {
					if (content === null) store.delete(rel);
					else store.set(rel, content);
					if (silent) return;
					if (!isNote(rel)) {
						// A file that isn't a note: reported only if the page has read it.
						if (!tracked.has(rel)) return;
						tracked.set(rel, stamp(rel));
						log.push(content === null ? { type: 'remove', rel } : { type: 'file', rel, size: atob(content).length, mtime: clock });
					} else log.push(content === null ? { type: 'remove', rel } : { type: 'upsert', note: noteFile(rel) });
					flush();
				}
			};
			// A linked vault from an earlier run of the app (only on the first load).
			if (config && !localStorage.getItem('kurumi-linked-vaults')) {
				localStorage.setItem('kurumi-linked-vaults', JSON.stringify([config]));
				localStorage.setItem('kurumi-active-linked-vault', config.id);
			}
		},
		files,
		LINKED_ROOT,
		config ?? null
	);
}

const linkedConfig = (settings = {}) => ({ id: 'lv-smoke001', name: 'Knowledge', path: LINKED_ROOT, created: 1, ...settings });
const folderFile = (page, rel) => page.evaluate((rel) => window.__folder.read(rel), rel);
const folderCalls = (page) => page.evaluate(() => window.__folder.calls());
const changeOutside = (page, rel, content, silent = false) => page.evaluate((rel, content, silent) => window.__folder.change(rel, content, silent), rel, content, silent);
const noticeText = (page) => page.evaluate(() => document.querySelector('.notice-toast')?.textContent.trim() ?? '');
const VAULT_MENU = 'aside button.flex.max-w-full';
// Titles of the current vault's notes (also those in folders the tree hasn't opened).
const vaultTitles = (page) => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => m.title).sort();`);

// Open a note from the tree and wait for its editor.
async function openTreeNote(page, title) {
	await clickText(page, '.note-row', title);
	await page.waitForFunction((title) => document.querySelector('[aria-label="Note title"]')?.value === title, { timeout: 15000 }, title);
	await page.waitForSelector('main .ProseMirror');
	// Deliberate: the editor finishes setting up before a scenario types or
	// clicks in it. Nothing is read here.
	await sleep(700);
}

// Put the caret right after `text` in the editor (as a click there would).
async function caretAfter(page, text) {
	const found = await page.evaluate((text) => {
		const pm = document.querySelector('main .ProseMirror');
		const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent.indexOf(text);
			if (at < 0) continue;
			pm.focus();
			const range = document.createRange();
			range.setStart(node, at + text.length);
			range.collapse(true);
			const selection = getSelection();
			selection.removeAllRanges();
			selection.addRange(range);
			return true;
		}
		return false;
	}, text);
	assert.ok(found, `"${text}" is not in the editor`);
	await sleep(200);
}

const LINKED_FOO =
	'---\nid: project.foo\ntype: project\nscope: "team"\ntitle: Foo launch\nsummary: Ship it.\nstatus: active\nsource: https://example.com/a#b\nupdated: 2026-01-02\npaths:\n  - src/a\n  - src/b\n---\n\n# Foo\n\nLine one.\nLine two.\nLine three.\n\nNeeds [[project.bar]] and [[Nowhere note]].\n';
const LINKED_BAR = '---\nid: project.bar\ntitle: Bar plan\n---\nThe bar plan, after [[project.foo|the launch]].\n';

// Waits until `read()` gives a value `ok` accepts, checking every 100 ms
// for up to 8 s, and returns it. Out of time it returns the last value read,
// so the assertion that follows fails on what was actually there (and says
// what that was, also where the assertion's message doesn't). For state
// the app produces late: stored notes, to-dos, the page after a debounced
// update, files in a folder. A fixed pause before reading it passed on a fast
// machine and failed on a busy CI runner.
async function settled(read, ok, timeout = 8000) {
	const until = Date.now() + timeout;
	for (;;) {
		const value = await read();
		if (await ok(value)) return value;
		if (Date.now() > until) {
			let shown;
			try {
				shown = JSON.stringify(value);
			} catch {
				shown = String(value);
			}
			console.log(`    waited ${timeout} ms; last seen: ${shown?.length > 2000 ? `${shown.slice(0, 2000)}…` : shown}`);
			return value;
		}
		await sleep(100);
	}
}

// The stored body of note `id`, once `ok` accepts it (see settled).
const storedBody = (page, id, ok) => settled(() => db(page, `return db.getMemoryObject(arg)?.bodyMarkdown ?? null;`, id), (body) => body !== null && ok(body));

// Everything the page has changed is in IndexedDB: before a reload or a
// full navigation, which would otherwise race the save.
const saved = (page) => db(page, 'await db.whenSaved();');

// Click the first element matching `selector` whose text includes `text`
// (waiting up to 8 s for it to appear: a menu or list being drawn).
async function clickText(page, selector, text) {
	const click = () =>
		page.evaluate(
			(selector, text) => {
				const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.includes(text));
				el?.click();
				return !!el;
			},
			selector,
			text
		);
	const found = await settled(click, (clicked) => clicked);
	assert.ok(found, `no ${selector} containing "${text}"`);
	await sleep(250);
}

// Real pointer click at the element's centre, but first assert that the
// element is actually what's on top there (catches menus hidden behind
// other panes).
async function clickOnTop(page, selector, text) {
	const where = () =>
		page.evaluate(
			(selector, text) => {
				const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.includes(text));
				if (!el) return null;
				const r = el.getBoundingClientRect();
				const x = r.left + r.width / 2;
				const y = r.top + r.height / 2;
				return { x, y, onTop: el.contains(document.elementFromPoint(x, y)) };
			},
			selector,
			text
		);
	// Waits for it to be there (a menu opening); being covered still fails at once.
	const point = await settled(where, (p) => p !== null);
	assert.ok(point, `no ${selector} containing "${text}"`);
	assert.ok(point.onTop, `${selector} "${text}" is covered by another element`);
	await page.mouse.click(point.x, point.y);
	await sleep(250);
}

async function newNote(page, title) {
	await page.keyboard.down(MOD);
	await page.keyboard.press('n');
	await page.keyboard.up(MOD);
	await page.waitForSelector('[aria-label="Note title"]');
	await sleep(400);
	await page.click('[aria-label="Note title"]');
	await page.keyboard.type(title);
	await sleep(600);
}

async function press(page, ...keys) {
	for (const k of keys.slice(0, -1)) await page.keyboard.down(k);
	await page.keyboard.press(keys[keys.length - 1]);
	for (const k of keys.slice(0, -1).reverse()) await page.keyboard.up(k);
	await sleep(300);
}

// Run code against the app's own store module (the instance the page uses)
// with `db` (src/lib/db/store.ts) and `kv` (idb-keyval) in scope.
async function db(page, source, arg) {
	return page.evaluate(
		async (source, arg) => {
			const url = performance
				.getEntriesByType('resource')
				.map((e) => e.name)
				.find((n) => n.includes('/src/lib/db/store.ts'));
			const db = await import(url);
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const result = await new Function('db', 'kv', 'arg', `return (async () => {${source}})()`)(db, kv, arg);
			// What it changed is in IndexedDB before the scenario goes on (a
			// reload or full navigation next would race the save).
			await Promise.race([db.whenSaved?.().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
			return result;
		},
		source,
		arg
	);
}

const bodyOf = (page, title) =>
	db(page, `let ms; db.allMemoryObjects.subscribe((v) => (ms = v))(); return ms.find((m) => m.title === arg)?.bodyMarkdown ?? null;`, title);

// Wait until the stored body of the note titled `title` matches `pattern`,
// and return it. An edit reaches the store about half a second after the
// last keystroke (the editor reports it 200ms late, autosave waits 300ms
// more), longer on a busy machine: a fixed pause before reading the body
// fails there, and reads '' (the first save holds everything typed). If it
// never matches, the error says what was where: the store, the editor, and
// the text stashed for the next start (src/lib/unsaved.ts).
// `pattern` is a regular expression, the exact text, or a function of the body.
async function savedBody(page, title, pattern, timeout = 8000) {
	const matches = typeof pattern === 'function' ? pattern : typeof pattern === 'string' ? (body) => body === pattern : (body) => pattern.test(body);
	const started = Date.now();
	let body = null;
	while (Date.now() - started < timeout) {
		body = await bodyOf(page, title);
		if (body !== null && matches(body)) return body;
		await sleep(50);
	}
	const seen = await page.evaluate(() => ({
		editor: document.querySelector('main .ProseMirror')?.textContent ?? null,
		title: document.querySelector('[aria-label="Note title"]')?.value ?? null,
		stash: localStorage.getItem('kurumi-unsaved-edits'),
		url: location.href
	}));
	assert.fail(
		`"${title}" was not saved as ${typeof pattern === 'string' ? JSON.stringify(pattern) : pattern} within ${timeout}ms.\n` +
			`stored body: ${JSON.stringify(body)}\neditor text: ${JSON.stringify(seen.editor)}\ntitle field: ${JSON.stringify(seen.title)}\n` +
			`stashed edits: ${seen.stash}\nat: ${seen.url}`
	);
}

// What the page looks like to someone at the keyboard: where it is, which
// note it shows, where the focus is, and the quick switcher if it is open.
const pageState = (page) =>
	page.evaluate(() => {
		const active = document.activeElement;
		const describe = (el) =>
			el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.getAttribute('aria-label') ? `[aria-label="${el.getAttribute('aria-label')}"]` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(/\s+/).slice(0, 2).join('.')}` : ''}` : null;
		const options = [...document.querySelectorAll('[role="option"]')];
		return {
			url: location.href,
			titleField: document.querySelector('[aria-label="Note title"]')?.value ?? null,
			editorNote: document.querySelector('main [data-note-id]')?.getAttribute('data-note-id') ?? null,
			focus: describe(active),
			focusInSwitcher: !!active?.closest?.('[aria-label="Command palette"]'),
			switcherOpen: !!document.querySelector('[role="listbox"]'),
			switcherSelected: options.find((o) => o.getAttribute('aria-selected') === 'true')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
			switcherOptions: options.map((o) => o.textContent.replace(/\s+/g, ' ').trim()),
			recent: localStorage.getItem('kurumi-recent-notes')
		};
	});

// Wait for the note page to show the note titled `title`. If it never does,
// the error says what the page showed instead, what it looked like `before`
// the step that should have opened the note (from pageState), which notes
// exist, and the page errors so far.
async function noteShown(page, title, { before = null, errors = [], timeout = 30000 } = {}) {
	try {
		await page.waitForFunction((title) => document.querySelector('[aria-label="Note title"]')?.value === title, { timeout }, title);
	} catch {
		const now = await pageState(page);
		const notes = await db(page, `let ms; db.allMemoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => ({ id: m.id, title: m.title, vault: m.vaultId }));`).catch((err) => `unreadable: ${err.message}`);
		assert.fail(
			`The note "${title}" was not shown within ${timeout}ms.\n` +
				`now: ${JSON.stringify(now)}\n` +
				`before the step: ${JSON.stringify(before)}\n` +
				`notes in the store: ${JSON.stringify(notes)}\n` +
				`page errors: ${JSON.stringify(errors)}`
		);
	}
}

async function typeInEditor(page, text, selector = 'main .ProseMirror') {
	// The stored body of the note that is open (null on other pages).
	const stored = () =>
		db(page, `const id = (location.hash || location.pathname).match(/\\/memory\\/([^/?#]+)/)?.[1]; return id ? (db.getMemoryObject(decodeURIComponent(id))?.bodyMarkdown ?? null) : null;`);
	const before = selector === 'main .ProseMirror' && text.trim() ? await stored() : null;
	await page.click(selector);
	await press(page, MOD, 'End');
	await page.keyboard.type(text);
	if (before === null) return sleep(700); // editor debounce + autosave
	// Until autosave has stored it: about half a second, more on a busy
	// machine (a fixed pause was too short there, see savedBody).
	const started = Date.now();
	while (Date.now() - started < 8000 && (await stored()) === before) await sleep(50);
	await sleep(150);
}

// The editor's HTML without attributes.
const editorHtml = (page, selector = 'main .ProseMirror') =>
	page.$eval(selector, (e) => {
		const copy = e.cloneNode(true);
		return copy.innerHTML.replace(/ (class|id|data-(?!item-type|checked)[\w-]+|contenteditable|draggable|style|aria-[\w-]+)="[^"]*"/g, '');
	});

const treeRowText = (page) =>
	page.$$eval('.note-row', (rows) => rows.map((r) => r.textContent.replace(/\s+/g, ' ').trim()));

// The real sync worker (worker/src/index.ts) behind a local HTTP server,
// with an in-memory R2 bucket.
async function startSyncServer(port, appUrl) {
	const { default: worker } = await import('../worker/src/index.ts');
	const objects = new Map();
	const bucket = {
		objects,
		async get(key) {
			const o = objects.get(key);
			return o && { body: o.body, httpEtag: '"x"', httpMetadata: { contentType: o.contentType }, text: async () => new TextDecoder().decode(o.body) };
		},
		async put(key, value, opts) {
			const body = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
			objects.set(key, { body, contentType: opts?.httpMetadata?.contentType });
		}
	};
	const env = { KURUMI_BUCKET: bucket, KURUMI_APP_URL: appUrl };
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const c of req) chunks.push(c);
		const body = ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : Buffer.concat(chunks);
		const response = await worker.fetch(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers, body }), env);
		res.writeHead(response.status, Object.fromEntries(response.headers));
		res.end(Buffer.from(await response.arrayBuffer()));
	});
	await new Promise((r) => server.listen(port, r));
	return { bucket, env, close: () => new Promise((r) => server.close(r)) };
}

/** The pairing dialog (DeviceDialog.svelte), once it shows `text`. */
async function waitDeviceDialog(page, text, timeout = 20_000) {
	await page.waitForFunction((text) => document.querySelector('.device-dialog')?.innerText.includes(text), { timeout }, text);
}

async function closeDeviceDialog(page) {
	await page.click('.device-dialog button[aria-label="Close"]');
	await page.waitForFunction(() => !document.querySelector('.device-dialog'));
}

/** Settings → Sync → Add a device on a device that syncs: its pairing link. */
async function pairingLinkOf(page) {
	await clickText(page, 'main button', 'Add a device');
	await page.waitForSelector('.device-dialog [data-testid="pairing-qr"]');
	const link = await page.$eval('.device-dialog input[aria-label="Pairing link"]', (i) => i.value);
	await closeDeviceDialog(page);
	return link;
}

// ------------------------------------------------------------ scenarios

const scenarios = {
	async 'sidebar row menu is clickable'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Menu test');
		await page.hover('.note-row');
		await page.click('.note-row .row-action');
		await sleep(250);
		await clickOnTop(page, '.k-menu .k-menu-item', 'Rename');
		assert.ok(await settled(() => page.$('.note-row input'), Boolean), 'rename input did not appear');
		assert.deepEqual(errors, []);
	},

	async 'menus and dialogs: Escape, a press outside and another page close them; the focus comes back'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Alpha');
		const focused = () =>
			page.evaluate(() => {
				const a = document.activeElement;
				return a === document.body ? 'body' : a.getAttribute('aria-label') || a.textContent.trim().slice(0, 40);
			});
		const open = (label) => page.evaluate((l) => !!document.querySelector(`[role="menu"][aria-label="${l}"]`), label);

		// The sidebar's "More places" menu, from the keyboard: arrows move, Escape closes and the focus goes back.
		await page.focus('button[aria-label="More places"]');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[role="menu"][aria-label="More places"]');
		assert.match(await focused(), /Graph/);
		await page.keyboard.press('ArrowDown');
		assert.match(await focused(), /Read mode/);
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowUp');
		assert.ok((await focused()).length > 0);
		await page.keyboard.press('Escape');
		assert.equal(await settled(() => open('More places'), (o) => !o), false, 'Escape left the menu open');
		assert.equal(await focused(), 'More places');
		// A press in the note closes it too (it used to stay open).
		await page.click('button[aria-label="More places"]');
		await page.waitForSelector('[role="menu"][aria-label="More places"]');
		await page.click('main .ProseMirror');
		assert.equal(await settled(() => open('More places'), (o) => !o), false, 'a press in the note left the menu open');

		// The note's menu: Escape from anywhere in it.
		await page.click('button[aria-label="More actions"]');
		await page.waitForSelector('[role="menu"][aria-label="Note actions"]');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Escape');
		assert.equal(await settled(() => open('Note actions'), (o) => !o), false);
		assert.equal(await focused(), 'More actions');

		// New vault: the focus starts in the field and Tab keeps it inside; Escape from the field closes it.
		await page.click(VAULT_MENU);
		await page.waitForSelector('[role="menu"][aria-label="Vaults"]');
		await clickText(page, '.k-menu-item', 'New vault');
		await page.waitForSelector('.k-dialog input');
		assert.equal(await settled(() => page.evaluate(() => document.activeElement.tagName), (t) => t === 'INPUT'), 'INPUT');
		for (let i = 0; i < 12; i++) {
			await page.keyboard.press('Tab');
			assert.ok(await page.evaluate(() => !!document.activeElement.closest('.k-dialog')), `Tab ${i + 1} left the dialog`);
		}
		await page.focus('.k-dialog input');
		const atEscape = await page.evaluate(() => `${document.activeElement.tagName}[${document.activeElement.getAttribute('aria-label') ?? document.activeElement.getAttribute('type') ?? ''}]`);
		await page.keyboard.press('Escape');
		// Escape starts the closing at once (the dialog turns inert); its 100 ms fade
		// may take longer on a busy machine, so the end is waited for.
		await sleep(150);
		const left = await page.evaluate(() => {
			const d = document.querySelector('.k-dialog');
			return d && !d.closest('[inert]') ? `still open; focus ${document.activeElement.tagName}` : null;
		});
		assert.equal(left, null, `Escape in the name field (focus on ${atEscape}) left the dialog open: ${left}`);
		await page.waitForFunction(() => !document.querySelector('.k-dialog'), { timeout: 3000 });
		assert.match(await page.$eval(VAULT_MENU, (b) => (document.activeElement === b ? 'vault button' : document.activeElement.tagName)), /vault button/);
		// Another page closes it.
		await page.click(VAULT_MENU);
		await page.waitForSelector('[role="menu"][aria-label="Vaults"]');
		await clickText(page, '.k-menu-item', 'New vault');
		await page.waitForSelector('.k-dialog');
		await page.evaluate(() => (location.hash = '#/actions'));
		await page.waitForFunction(() => !document.querySelector('.k-dialog'), { timeout: 3000 });
		assert.deepEqual(errors, []);
	},

	async 'keyboard: a skip link, and the notes tree opens with the arrow keys'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `const f = db.addFolder('Projects'); const n = db.addMemoryObject('Inside', 'x'); db.updateMemoryObject(n.id, { folderId: f.id }); db.addMemoryObject('Outside', 'y');`);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('.folder-row');
		const focused = () => page.evaluate(() => (document.activeElement === document.body ? 'body' : (document.activeElement.getAttribute('aria-label') || document.activeElement.textContent).trim().slice(0, 40)));
		// The first Tab stop goes straight past the sidebar.
		await page.evaluate(() => document.activeElement?.blur());
		await page.keyboard.press('Tab');
		assert.equal(await focused(), 'Skip to content');
		// The tree is one Tab stop; arrows move and open folders.
		await page.focus('[role="tree"] [role="treeitem"][tabindex="0"]');
		assert.equal(await page.$$eval('[role="tree"] [tabindex="0"]', (e) => e.length), 1, 'more than one Tab stop in the tree');
		await page.keyboard.press('Home');
		assert.equal(await focused(), 'Projects');
		assert.equal(await page.$eval('.folder-row', (r) => r.getAttribute('aria-expanded')), 'false');
		await page.keyboard.press('ArrowRight');
		await page.waitForFunction(() => document.querySelector('.folder-row').getAttribute('aria-expanded') === 'true');
		await page.keyboard.press('ArrowRight');
		assert.equal(await settled(focused, (f) => f === 'Inside'), 'Inside');
		await page.keyboard.press('Enter');
		await noteShown(page, 'Inside', { errors });
		await page.focus('[role="tree"] [role="treeitem"][aria-current="page"]');
		await page.keyboard.press('ArrowLeft');
		assert.equal(await focused(), 'Projects');
		await page.keyboard.press('ArrowLeft');
		await page.waitForFunction(() => document.querySelector('.folder-row').getAttribute('aria-expanded') === 'false');
		assert.deepEqual(errors, []);
	},

	async 'vault create, logo and edit'(browser) {
		const { page, errors } = await freshPage(browser);
		const trigger = 'aside button.flex.max-w-full';
		await page.click(trigger);
		await clickText(page, '.k-menu-item', 'New vault');
		await page.type('#vault-name', 'Work');
		await clickText(page, '.k-dialog button', 'Create vault');
		assert.match(await page.$eval(trigger, (b) => b.textContent), /Work/);

		await page.click(trigger);
		await clickText(page, '.k-menu-item', 'Edit “Work”');
		const png = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
			'base64'
		);
		const dir = mkdtempSync(join(tmpdir(), 'kurumi-e2e-'));
		const file = join(dir, 'logo.png');
		const { writeFileSync } = await import('node:fs');
		writeFileSync(file, png);
		await (await page.$('.k-dialog input[type=file]')).uploadFile(file);
		// The file is read before Save takes it.
		await page.waitForFunction(() => [...document.querySelectorAll('.k-dialog label')].some((b) => b.textContent.includes('Replace image')));
		await clickText(page, '.k-dialog button', 'Save');
		assert.ok(await settled(() => page.$(`${trigger} img`), Boolean), 'vault logo not shown');
		rmSync(dir, { recursive: true, force: true });
		// The upload control is a real label around the input (a click on it
		// opens the file dialog by itself), and the keyboard reaches it.
		await page.click(trigger);
		await clickText(page, '.k-menu-item', 'Edit “Work”');
		assert.equal(await page.$eval('.k-dialog input[type=file]', (i) => i.closest('label')?.textContent.trim()), 'Replace image');
		assert.notEqual(await page.$eval('.k-dialog input[type=file]', (i) => getComputedStyle(i).display), 'none');
		assert.deepEqual(errors, []);
	},

	async 'vault delete: says what is in the way, and takes the trash with it (the first vault too)'(browser) {
		const { page, errors } = await freshPage(browser);
		const trigger = 'aside button.flex.max-w-full';
		const dialogText = () => page.$eval('.k-dialog', (e) => e.innerText);
		const openDelete = async (name) => {
			await page.click(trigger);
			await clickText(page, '.k-menu-item', `Edit “${name}”`);
			await clickText(page, '.k-dialog button', 'Delete this vault');
		};
		const typeName = (name) => page.type('.k-dialog input[aria-label="Type vault name to confirm"]', name);
		const deleteDisabled = () =>
			page.$$eval('.k-dialog button', (bs) => bs.filter((b) => b.textContent.trim() === 'Delete vault').at(-1).disabled);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		// The first vault: two notes, a folder, a to-do
		const ids = await db(page, `
			const folder = db.addFolder('Plans');
			const a = db.addMemoryObject('Keep or not', 'text');
			const b = db.addMemoryObject('Another', 'text');
			db.addActionItem({ text: 'Call Sam' });
			return { a: a.id, b: b.id, folder: folder.id };
		`);
		// The only vault can't go, and the dialog says so before anything is typed
		await openDelete('Default');
		assert.match(await dialogText(), /your only vault/);
		await typeName('Default');
		assert.equal(await deleteDisabled(), true);
		await clickText(page, '.k-dialog button', 'Cancel');
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('.k-dialog'));

		// With a second vault it says what is still in it
		await db(page, `db.addVault('Fresh start');`);
		await openDelete('Default');
		assert.match(await dialogText(), /still has 2 notes and 1 folder/);
		await typeName('Default');
		assert.equal(await deleteDisabled(), true);
		// Everything goes to the trash while the dialog is open: now it can be deleted
		await db(page, `db.deleteMemoryObject(arg.a); db.deleteMemoryObject(arg.b); db.deleteFolder(arg.folder);`, ids);
		await page.waitForFunction(() => document.querySelector('.k-dialog')?.innerText.includes('items in its trash'));
		assert.match(await dialogText(), /and the 3 items in its trash/);
		assert.equal(await deleteDisabled(), false);
		await clickText(page, '.k-dialog button', 'Delete vault');
		await page.waitForFunction(() => !document.querySelector('.k-dialog'));
		const after = await db(page, `
			let vs, cur; db.vaults.subscribe((v) => (vs = v))(); db.currentVaultId.subscribe((v) => (cur = v))();
			const doc = JSON.parse(db.exportFullJSON());
			return {
				vaults: vs.map((v) => v.name),
				showing: vs.find((v) => v.id === cur)?.name,
				notes: Object.keys(doc.memoryObjects ?? {}).length,
				folders: Object.keys(doc.folders ?? {}).length,
				todos: Object.keys(doc.actionItems ?? {}).length
			};
		`);
		assert.deepEqual(after, { vaults: ['Fresh start'], showing: 'Fresh start', notes: 0, folders: 0, todos: 0 });
		// Still so after a restart, with the first vault gone for good
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		assert.match(await settled(() => page.$eval(trigger, (b) => b.textContent), (t) => /Fresh start/.test(t)), /Fresh start/);
		await newNote(page, 'First note in the new vault');
		assert.equal(await db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.length;`), 1);
		assert.deepEqual(errors, []);
	},

	async 'images: drag to resize, back to original size, and crop'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		// A 400×200 picture, left half red and right half blue, stored like a pasted one
		const id = await page.evaluate(async () => {
			const find = (f) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(f));
			const db = await import(find('/src/lib/db/store.ts'));
			const { processAndStoreImage } = await import('/src/lib/utils/image.ts');
			const canvas = document.createElement('canvas');
			canvas.width = 400;
			canvas.height = 200;
			const ctx = canvas.getContext('2d');
			ctx.fillStyle = '#ff0000';
			ctx.fillRect(0, 0, 200, 200);
			ctx.fillStyle = '#0000ff';
			ctx.fillRect(200, 0, 200, 200);
			const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
			const { ref } = await processAndStoreImage(blob);
			return db.addMemoryObject('Picture', `Before\n\n![Two halves](${ref} "Two halves")\n\nAfter`).id;
		});
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		const img = 'main .ProseMirror img';
		await page.waitForFunction((s) => document.querySelector(s)?.naturalWidth === 400, {}, img);
		const body = () => db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id);
		const box = async () => page.$eval(img, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
		// A title that only repeats the alt text isn't shown as a tooltip over the picture
		assert.equal(await page.$eval(img, (e) => e.title), '');
		// Pointing at it shows the handle; dragging it left makes the picture narrower
		let r = await box();
		assert.equal(Math.round(r.w), 400);
		await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
		await page.waitForSelector('.kurumi-image-tools:not([hidden]) .kurumi-image-handle');
		await page.mouse.move(r.x + r.w, r.y + r.h / 2);
		await page.mouse.down();
		await page.mouse.move(r.x + r.w - 80, r.y + r.h / 2, { steps: 4 });
		await page.mouse.move(r.x + r.w - 160, r.y + r.h / 2, { steps: 4 });
		assert.match(await page.$eval('.kurumi-image-size', (e) => e.textContent), /240 px/);
		await page.mouse.up();
		assert.match(await settled(body, (b) => /\|240\]/.test(b)), /!\[Two halves\|240\]\(blob:/);
		assert.equal(await page.$eval(img, (e) => e.title), '');
		r = await settled(box, (b) => Math.round(b.w) === 240);
		assert.equal(Math.round(r.w), 240);
		assert.equal(Math.round(r.h), 120, 'the picture kept its proportions');
		assert.ok(!(await page.$('.image-viewer, [data-testid="image-viewer"]')), 'resizing opened the viewer');
		// Read mode shows it the same width, with the alt text as written
		await sleep(600);
		await page.goto(`${BASE}/#/read/${id}`, { waitUntil: 'load' });
		await page.waitForFunction(() => !document.querySelector('main .ProseMirror') && document.querySelector('main img'));
		const read = await settled(
			() => page.$$eval('main img', (imgs) => imgs.map((i) => ({ w: Math.round(i.getBoundingClientRect().width), alt: i.alt }))),
			(list) => list.some((i) => i.w === 240 && !i.alt.includes('|'))
		);
		assert.deepEqual(read.filter((i) => i.alt.includes('halves')), [{ w: 240, alt: 'Two halves' }]);
		// Original size takes the width out of the note again
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForFunction((s) => document.querySelector(s)?.naturalWidth === 400, {}, img);
		r = await settled(box, (b) => Math.round(b.w) === 240);
		await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
		await page.waitForSelector('.kurumi-image-tools:not([hidden]) [data-do="reset"]:not([hidden])');
		await page.click('.kurumi-image-tools [data-do="reset"]');
		assert.match(await settled(body, (b) => !/\|240/.test(b)), /!\[Two halves\]\(blob:/);
		assert.equal(Math.round((await settled(box, (b) => Math.round(b.w) === 400)).w), 400);
		// Crop: pull the frame's left edge past the middle, keeping the blue half
		const before = (await body()).match(/blob:[0-9A-Za-z]+/)[0];
		r = await box();
		await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
		await page.waitForSelector('.kurumi-image-tools:not([hidden]) [data-do="crop"]');
		await page.click('.kurumi-image-tools [data-do="crop"]');
		await page.waitForSelector('[data-testid="crop-frame"]');
		const grip = await page.$eval('[data-testid="crop-frame"] [data-grip="w"]', (e) => { const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
		const shown = await page.$eval('.cropper .canvas img', (e) => e.getBoundingClientRect().width);
		await page.mouse.move(grip.x, grip.y);
		await page.mouse.down();
		await page.mouse.move(grip.x + shown * 0.5, grip.y, { steps: 6 });
		await page.mouse.up();
		await clickText(page, '.cropper button', 'Crop');
		await page.waitForFunction(() => !document.querySelector('.cropper'));
		const after = (await settled(body, (b) => !b.includes(before))).match(/blob:[0-9A-Za-z]+/)[0];
		assert.notEqual(after, before);
		await page.waitForFunction((s) => { const w = document.querySelector(s)?.naturalWidth; return w > 0 && w < 400; }, {}, img);
		const cropped = await page.$eval(img, (e) => {
			const canvas = document.createElement('canvas');
			canvas.width = e.naturalWidth;
			canvas.height = e.naturalHeight;
			const ctx = canvas.getContext('2d');
			ctx.drawImage(e, 0, 0);
			const [red, , blue] = ctx.getImageData(Math.floor(e.naturalWidth / 2), Math.floor(e.naturalHeight / 2), 1, 1).data;
			return { width: e.naturalWidth, height: e.naturalHeight, mostlyBlue: blue > 180 && red < 80 };
		});
		assert.ok(cropped.width >= 120 && cropped.width <= 200, `cropped to ${cropped.width} px wide`);
		assert.equal(cropped.height, 160);
		assert.equal(cropped.mostlyBlue, true, 'the wrong half was kept');
		// The old file is still stored, so undo has something to go back to
		assert.ok(await page.evaluate(async (ref) => !!(await (await import('/src/lib/db/blob-store.ts')).getBlob(ref)), before));
		// A click opens the viewer, which offers Crop too (the way to it without a mouse)
		const natural = cropped.width;
		r = await box();
		await page.mouse.move(5, 5);
		await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
		await page.waitForSelector('.viewer button[aria-label="Crop image"]');
		await page.click('.viewer button[aria-label="Crop image"]');
		await page.waitForSelector('[data-testid="crop-frame"]');
		assert.equal(await page.$('.viewer'), null, 'the viewer stayed open behind the cropper');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => !document.querySelector('.cropper'));
		await page.waitForFunction((s, was) => { const w = document.querySelector(s)?.naturalWidth; return w > 0 && w < was; }, {}, img, natural);
		// The viewer also sets the size in the note, for when there is no mouse to drag with
		r = await box();
		await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
		await page.waitForSelector('.viewer select[aria-label="Size in the note"]');
		await page.select('.viewer select[aria-label="Size in the note"]', '0');
		assert.match(await settled(body, (b) => /\|240\]/.test(b)), /!\[Two halves\|240\]/);
		assert.equal(await page.$('.viewer'), null);
		// In Read mode nothing may change the note, so the viewer has no Crop there
		await sleep(600);
		await page.goto(`${BASE}/#/read/${id}`, { waitUntil: 'load' });
		await page.waitForFunction(() => !document.querySelector('main .ProseMirror') && document.querySelector('main img')?.naturalWidth > 0);
		await page.click('main img');
		await page.waitForSelector('.viewer');
		assert.equal(await page.$('.viewer button[aria-label="Crop image"]'), null);
		assert.deepEqual(errors, []);
	},

	async 'study: toggles are cards, sorted by folder and heading, scheduled and scored'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		const toggle = (title, body, attrs = '') => `<details${attrs}>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;
		const ids = await db(page, `
			const folder = db.addFolder('Biology');
			const cells = db.addMemoryObject('Cells', arg.cells, folder.id);
			const loose = db.addMemoryObject('Capitals', arg.capitals);
			return { folder: folder.id, cells: cells.id, loose: loose.id };
		`, {
			cells: ['# Basics', '', toggle('What is a cell?', 'The smallest unit of **life**.'), '', '## Parts', '', toggle('Organelles', 'Parts of a cell.\n\n' + toggle('Mitochondria', 'The powerhouse.')), '', toggle('Nothing in here yet', '')].join('\n'),
			capitals: toggle('Capital of France', 'Paris')
		});
		const body = (id) => db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id);
		const before = await body(ids.cells);
		// The sidebar leads there; the toggles are cards without anything to set up
		await clickText(page, 'aside a', 'Study');
		await page.waitForSelector('[data-testid="study-start"]');
		await page.waitForFunction(() => document.querySelector('[data-testid="study-start"]').textContent.includes('4'));
		assert.match(await page.$eval('[data-testid="study-start"]', (b) => b.textContent.trim()), /Study 4 cards/);
		// Each toggle got an id in its tag, and nothing else in the note changed
		const after = await body(ids.cells);
		assert.equal(after.replace(/ id="kt-[a-z0-9]{8}"/g, ''), before);
		assert.equal((after.match(/<details id="kt-[a-z0-9]{8}">/g) ?? []).length, 4);
		// Decks follow folder, note and headings; the empty toggle is left out and listed
		const rows = () => page.$$eval('.decks .deck[data-deck]', (els) => els.map((e) => [e.dataset.deck, ...[...e.querySelectorAll('.num')].map((n) => n.textContent.trim())]));
		assert.deepEqual(await rows(), [['Biology', '', '3', '3'], ['Cells', '', '3', '3'], ['Capitals', '', '1', '1']]);
		await clickText(page, '.decks .deck .name', 'Cells');
		// The H2 "Parts" stands under the H1 "Basics": a deck inside a deck
		assert.deepEqual((await rows()).slice(1, 3), [['Cells', '', '3', '3'], ['Basics', '', '3', '3']]);
		await clickText(page, '.decks .deck .name', 'Basics');
		assert.deepEqual((await rows())[3], ['Parts', '', '2', '2']);
		assert.match(await page.$eval('[data-testid="study-page"]', (e) => e.innerText), /1 empty toggle, left out/);

		// One deck: the note "Capitals". Question first, then the answer, then a grade
		await page.click('.deck[data-deck="Capitals"] button[aria-label="Study Capitals"]');
		await page.waitForSelector('[data-testid="study-front"]');
		assert.equal(await page.$eval('[data-testid="study-front"]', (e) => e.textContent), 'Capital of France');
		assert.equal(await page.$('[data-testid="study-back"]'), null, 'the answer is showing before it was asked for');
		await page.keyboard.press('Space');
		await page.waitForSelector('[data-testid="study-back"]');
		assert.match(await page.$eval('[data-testid="study-back"]', (e) => e.innerText), /Paris/);
		const waits = await page.$$eval('.grade .when', (els) => els.map((e) => e.textContent.trim()));
		assert.equal(waits.length, 4);
		assert.match(waits[0], /min/);
		assert.match(waits[3], /\d+ d/);
		await page.keyboard.press('4'); // easy: gone for days
		await page.waitForSelector('[data-testid="study-summary"]');
		assert.match(await page.$eval('[data-testid="study-summary"]', (e) => e.innerText), /1 card answered · 100% remembered · \+17 points/);
		await clickText(page, '[data-testid="study-summary"] button', 'Back to the decks');
		await page.waitForSelector('[data-testid="study-start"]');
		assert.equal(await page.$eval('[data-testid="study-today"]', (e) => e.textContent.trim()), '1');
		assert.equal(await page.$eval('[data-testid="study-streak"]', (e) => e.textContent.trim()), '1');
		assert.deepEqual((await rows()).find((r) => r[0] === 'Capitals'), ['Capitals', '', '', '1']);
		assert.match(await page.$eval('.deck[data-deck="Capitals"] .mastery', (e) => e.textContent.trim()), /^(9\d|100)%$/);

		// The rest. A new card is asked once more in the same session before it counts as learned,
		// a forgotten one a further time; a parent's back hides its child's answer
		await page.click('[data-testid="study-start"]');
		await page.waitForSelector('[data-testid="study-front"]');
		const seen = [];
		for (let i = 0; i < 12 && !(await page.$('[data-testid="study-summary"]')); i++) {
			const front = await page.$eval('[data-testid="study-front"]', (e) => e.textContent);
			seen.push(front);
			await page.keyboard.press('Space');
			await page.waitForSelector('[data-testid="study-back"]');
			if (front === 'Organelles') {
				const back = await page.$eval('[data-testid="study-back"]', (e) => ({ text: e.innerText, open: !!e.querySelector('details[open]'), details: e.querySelectorAll('details').length }));
				assert.match(back.text, /Parts of a cell/);
				assert.equal(back.details, 1);
				assert.equal(back.open, false, 'the nested answer is showing');
			}
			// The first card is forgotten once, everything else is known
			await page.keyboard.press(i === 0 ? '1' : '3');
			await page.waitForFunction((was) => document.querySelector('[data-testid="study-summary"]') || !document.querySelector('[data-testid="study-back"]'), {}, front);
		}
		const times = (front) => seen.filter((f) => f === front).length;
		assert.deepEqual([...new Set(seen)].sort(), ['Mitochondria', 'Organelles', 'What is a cell?']);
		assert.equal(times(seen[0]), 3, `the forgotten card: ${seen.join(' | ')}`);
		assert.deepEqual(seen.slice(1, 3).map(times), [2, 2]);
		// Never the same card twice in a row
		assert.ok(seen.every((front, at) => at === 0 || front !== seen[at - 1]), seen.join(' | '));
		await page.waitForSelector('[data-testid="study-summary"]');
		// What was learned is in the synced document, by toggle id; the text of the cards is not
		const stored = await db(page, `
			const doc = JSON.parse(db.exportFullJSON());
			let cards; db.studyCards.subscribe((v) => (cards = v))();
			let days; db.studyDays.subscribe((v) => (days = v))();
			return { cards: Object.values(cards).map((c) => [c.id.slice(0, 3), !!c.memory, JSON.stringify(c).includes('powerhouse')]), reviews: days.reduce((n, d) => n + d.reviews, 0) };
		`);
		assert.deepEqual(stored.cards, Array(4).fill(['kt-', true, false]));
		assert.equal(stored.reviews, 8);

		// Editing a card's text keeps its history; rewriting it flags it; removing the toggle keeps what was learned
		await db(page, `
			const note = db.getMemoryObject(arg);
			db.updateMemoryObject(arg, { bodyMarkdown: note.bodyMarkdown.replace('Paris', 'Rome is the capital of Italy, on the Tiber').replace('Capital of France', 'Capital of Italy') });
		`, ids.loose);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="study-start"]');
		await page.waitForFunction(() => document.querySelector('[data-testid="study-page"]').innerText.includes('Changed since you learned them'));
		await clickText(page, '.look button', 'Start over');
		await page.waitForFunction(() => !document.querySelector('[data-testid="study-page"]').innerText.includes('Changed since you learned them'));
		assert.deepEqual((await rows()).find((r) => r[0] === 'Capitals'), ['Capitals', '', '1', '1']);
		await db(page, `db.updateMemoryObject(arg, { bodyMarkdown: 'No toggles any more.' });`, ids.cells);
		await page.waitForFunction(() => document.querySelector('[data-testid="study-page"]').innerText.includes('3 cards whose toggle is gone'));
		// A note can be left out, and brought back
		await page.hover('.deck[data-deck="Capitals"]');
		await page.click('.deck[data-deck="Capitals"] button[aria-label="Don’t study this note"]');
		await page.waitForFunction(() => document.querySelector('[data-testid="study-page"]').innerText.includes('1 switched off'));
		assert.equal(await page.$('.deck[data-deck="Capitals"]'), null);
		// …also when it held the last cards: the way back stays on the page
		await clickText(page, '.look summary', 'switched off');
		await clickText(page, '.look button', 'Study again');
		await page.waitForSelector('.deck[data-deck="Capitals"]');
		assert.deepEqual(errors, []);
	},

	async 'languages: the device\'s own by default, any of seven from Settings, kept on this device'(browser) {
		const { page, errors } = await freshPage(browser);
		// A device set to Swiss German gets German without asking
		await page.evaluateOnNewDocument(() => {
			Object.defineProperty(navigator, 'languages', { get: () => ['de-CH', 'en'] });
			Object.defineProperty(navigator, 'language', { get: () => 'de-CH' });
		});
		const dictionary = async (code) => (await import(`../src/lib/i18n/locales/${code}.json`, { with: { type: 'json' } })).default;
		const de = await dictionary('de');
		const ja = await dictionary('ja');
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		assert.equal(await page.$eval('html', (e) => e.lang), 'de');
		const welcome = await page.$eval('main', (e) => e.innerText);
		assert.ok(welcome.includes(de.messages['Welcome to Kurumi']), `no German welcome in: ${welcome.slice(0, 200)}`);
		assert.ok(!welcome.includes('Create your first note'), 'English left on the welcome screen');
		assert.ok((await page.$eval('aside', (e) => e.innerText)).includes(de.messages['Settings']));
		// Counts take the language's forms
		await db(page, `db.addMemoryObject('Eins', 'text'); db.addMemoryObject('Zwei', 'text'); db.addMemoryObject('Drei', 'text');`);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="storage-notice"]');
		assert.ok((await page.$eval('[data-testid="storage-notice"]', (e) => e.innerText)).includes('Deine 3 Notizen'));
		// Settings names each language in itself; choosing one restarts in it
		await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
		await page.waitForSelector('#language');
		assert.deepEqual(
			await page.$$eval('#language option', (os) => os.slice(1).map((o) => o.textContent.trim())),
			['English', 'Deutsch', 'Français', 'Español', '日本語', '한국어', '简体中文']
		);
		await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.select('#language', 'ja')]);
		await page.waitForSelector('#language');
		assert.equal(await page.$eval('html', (e) => e.lang), 'ja');
		assert.ok((await page.$eval('aside', (e) => e.innerText)).includes(ja.messages['Settings']));
		assert.ok((await page.$eval('main', (e) => e.innerText)).includes(ja.messages['Language']));
		// One form for every count in Japanese
		await page.goto(`${BASE}/#/settings/data`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="snapshots"]');
		// English again, and it stays after a restart although the device says German
		await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
		await page.waitForSelector('#language');
		await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.select('#language', 'en')]);
		await page.waitForSelector('#language');
		assert.equal(await page.$eval('html', (e) => e.lang), 'en');
		assert.match(await page.$eval('aside', (e) => e.innerText), /Settings/);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		assert.match(await page.$eval('[data-testid="storage-notice"]', (e) => e.innerText), /Your 3 notes are kept only in this browser/);
		assert.deepEqual(errors, []);
	},

	async 'safety net: a snapshot brings back notes that went missing; the home page says when notes live only here'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await db(page, `for (const t of ['Alpha', 'Beta', 'Gamma']) db.addMemoryObject(t, 'text of ' + t); db.addActionItem({ text: 'Call Sam' });`);
		// Three notes in a browser tab without sync: the home page says so, and can be told "not now"
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="storage-notice"]');
		assert.match(await page.$eval('[data-testid="storage-notice"]', (e) => e.innerText), /Your 3 notes are kept only in this browser/);
		await page.click('[data-testid="storage-notice"] button[aria-label="Not now"]');
		await page.waitForFunction(() => !document.querySelector('[data-testid="storage-notice"]'));
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await sleep(600);
		assert.equal(await page.$('[data-testid="storage-notice"]'), null, 'the notice came back right away');

		// A snapshot, then two notes and the to-do are deleted for good
		await page.goto(`${BASE}/#/settings/data`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="snapshots"]');
		await clickText(page, '[data-testid="snapshots"] button', 'Take one now');
		await page.waitForFunction(() => document.querySelector('[data-testid="snapshots"]')?.innerText.includes('3 notes'));
		await db(page, `
			let ms; db.allMemoryObjects.subscribe((v) => (ms = v))();
			for (const m of ms.filter((m) => m.title !== 'Alpha')) { db.deleteMemoryObject(m.id); db.permanentlyDeleteMemoryObject(m.id); }
			let as; db.actionItems.subscribe((v) => (as = v))();
			for (const a of as) db.deleteActionItem(a.id);
			db.addMemoryObject('Written after', 'newer than the snapshot');
		`);
		const state = () => db(page, `
			let ms; db.allMemoryObjects.subscribe((v) => (ms = v))();
			const doc = JSON.parse(db.exportFullJSON());
			return { notes: ms.map((m) => m.title).sort(), todos: Object.values(doc.actionItems ?? {}).length };
		`);
		assert.deepEqual(await state(), { notes: ['Alpha', 'Written after'], todos: 0 });
		// Bringing back adds what is missing and leaves what is here
		await clickText(page, '[data-testid="snapshots"] button', 'Bring back missing notes');
		await clickText(page, '[data-testid="snapshots"] button', 'Bring back');
		await page.waitForFunction(() => document.querySelector('[data-testid="snapshots"]')?.innerText.includes('Brought back 2 notes.'));
		assert.deepEqual(await state(), { notes: ['Alpha', 'Beta', 'Gamma', 'Written after'], todos: 1 });
		// A second time there is nothing to bring back
		await clickText(page, '[data-testid="snapshots"] button', 'Bring back missing notes');
		await clickText(page, '[data-testid="snapshots"] button', 'Bring back');
		await page.waitForFunction(() => document.querySelector('[data-testid="snapshots"]')?.innerText.includes('Nothing was missing'));
		assert.deepEqual(errors, []);
	},

	async 'report a problem: what Kurumi knows about itself, and no notes'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await db(page, `db.addMemoryObject('Private diary entry', 'nobody should see this text');`);
		await page.goto(`${BASE}/#/help`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="help-page"]');
		await clickText(page, '[data-testid="help-page"] button', 'Report a problem');
		await page.waitForFunction(() => document.querySelector('[data-testid="report-details"]')?.textContent.includes('Kurumi '));
		const details = await page.$eval('[data-testid="report-details"]', (e) => e.textContent);
		assert.match(details, /browser tab/);
		assert.match(details, /Browser: Mozilla/);
		assert.match(details, /Sync: not set up/);
		assert.match(details, /Notes: 1 in 1 vault/);
		assert.ok(!/diary|nobody should see/.test(details), 'note text in the report');
		await page.type('.report textarea', 'The upload button does nothing');
		const link = await page.$eval('.report a.k-btn-primary', (a) => a.href);
		assert.match(decodeURIComponent(link), /issues\/new\?title=The upload button does nothing&body=The upload button does nothing\n\n---\nKurumi /);
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('.report'));
		// Also from the command palette
		await press(page, MOD, 'k');
		await sleep(500);
		await page.keyboard.type('>report a problem');
		await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].some((o) => o.textContent.includes('Report a problem')));
		await page.keyboard.press('Enter');
		await page.waitForSelector('.report');
		assert.deepEqual(errors, []);
	},

	async 'notes tree: pick several notes and trash them at once, with one undo'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await db(page, `for (const t of ['One', 'Two', 'Three', 'Four', 'Five']) db.addMemoryObject(t, 'text');`);
		await page.waitForFunction(() => document.querySelectorAll('aside [data-tree-note]').length === 5);
		const rows = () => page.$$eval('aside [data-tree-note]', (els) => els.map((el) => ({ title: el.textContent.trim(), picked: el.classList.contains('tree-row-picked') })));
		const live = () => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => m.title).sort();`);
		const clickRow = async (index, key) => {
			if (key) await page.keyboard.down(key);
			await (await page.$$('aside [data-tree-note]'))[index].click({ offset: { x: 40, y: 10 } });
			if (key) await page.keyboard.up(key);
			await sleep(150);
		};
		const order = (await rows()).map((r) => r.title);
		// ⌘/Ctrl+click picks without opening; Shift+click takes the range from the last one
		await clickRow(0, MOD);
		await clickRow(2, MOD);
		assert.deepEqual((await rows()).filter((r) => r.picked).map((r) => r.title), [order[0], order[2]]);
		assert.match(await page.$eval('aside .pick-bar', (e) => e.innerText), /2 selected/);
		assert.ok(!(await page.evaluate(() => location.hash)).includes('/memory/'), 'picking opened a note');
		await clickRow(2, MOD); // unpick
		await clickRow(1, MOD);
		await clickRow(3, 'Shift');
		assert.deepEqual((await rows()).filter((r) => r.picked).map((r) => r.title), [order[0], order[1], order[2], order[3]]);
		// Escape lets go of them, a plain click too (and opens the note)
		await page.keyboard.press('Escape');
		assert.equal(await page.$('aside .pick-bar'), null);
		await clickRow(1, MOD);
		await clickRow(4);
		assert.equal(await page.$('aside .pick-bar'), null);
		await page.waitForFunction(() => location.hash.includes('/memory/'));
		// Delete moves the picked ones to the trash, the open note among them; one undo brings all back
		await clickRow(0, MOD);
		await clickRow(4, MOD);
		await clickRow(2, MOD);
		await page.keyboard.press('Delete');
		const kept = [order[1], order[3]].sort();
		assert.deepEqual(await settled(live, (t) => t.length === 2), kept);
		// Leaving the trashed note is a navigation: wait for it
		await page.waitForFunction(() => !location.href.includes('/memory/'), { timeout: 10_000 });
		// (The toast that offers the undo shows for six seconds; on a slow machine it may be gone by now,
		// and the undo doesn't need it.)
		await press(page, MOD, 'z');
		assert.deepEqual(await settled(live, (t) => t.length === 5), [...order].sort());
		// Several picked notes move together into a folder, from the bar
		const folderId = await db(page, `return db.addFolder('Archive').id;`);
		await page.waitForFunction(() => document.querySelectorAll('aside [data-tree-note]').length === 5);
		await sleep(600); // the tree redraws around the new folder
		await sleep(600);
		await clickRow(0, MOD);
		await clickRow(1, MOD);
		await page.select('aside .pick-bar select', folderId);
		const moved = await settled(
			() => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.filter((m) => m.folderId === arg).length;`, folderId),
			(n) => n === 2
		);
		assert.equal(moved, 2);
		assert.equal(await page.$('aside .pick-bar'), null);
		// …and one undo puts both back where they were
		const inFolder = () => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.filter((m) => m.folderId === arg).length;`, folderId);
		await press(page, MOD, 'z');
		assert.equal(await settled(inFolder, (n) => n === 0), 0);
		// A tag for several at once: written into each note that lacks it, undone as one
		const bodies = () => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => m.bodyMarkdown).sort();`);
		const before = await bodies();
		await page.waitForFunction(() => document.querySelectorAll('aside [data-tree-note]').length === 5);
		await sleep(600);
		await clickRow(0, MOD);
		await clickRow(1, MOD);
		await page.click('aside .pick-bar [data-pick-tag-open]');
		await page.waitForFunction(() => document.activeElement?.matches('[data-pick-tag]'));
		await page.keyboard.type('#Later Reading');
		await page.keyboard.press('Enter');
		const tagged = await settled(bodies, (all) => all.filter((b) => /#later-reading\n$/.test(b)).length === 2);
		assert.equal(tagged.filter((b) => /\n\n#later-reading\n$/.test(b)).length, 2, JSON.stringify(tagged));
		assert.equal(await page.$('aside .pick-bar'), null);
		await press(page, MOD, 'z');
		assert.deepEqual(await settled(bodies, (all) => !all.some((b) => b.includes('#later-reading'))), before);
		// The bar's button does the same; the row menu starts a selection without a keyboard
		await page.hover('aside [data-tree-note]');
		await page.click('aside [data-tree-note] .row-action');
		await clickOnTop(page, '.k-menu .k-menu-item', 'Select');
		assert.match(await page.$eval('aside .pick-bar', (e) => e.innerText), /1 selected/);
		await clickText(page, 'aside .pick-bar button', 'Trash');
		assert.equal((await settled(live, (t) => t.length === 4)).length, 4);
		assert.deepEqual(errors, []);
	},

	async 'vaults can be put in order, from Edit vault, and stay so'(browser) {
		const { page, errors } = await freshPage(browser);
		const trigger = 'aside button.flex.max-w-full';
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await db(page, `db.addVault('Work'); await new Promise((r) => setTimeout(r, 5)); db.addVault('Studies');`);
		const menuOrder = async () => {
			await page.click(trigger);
			await page.waitForSelector('[data-vault-row]');
			const names = await page.$$eval('[data-vault-row]', (rows) => rows.map((r) => r.dataset.vaultRow));
			await page.keyboard.press('Escape');
			await page.waitForFunction(() => !document.querySelector('[data-vault-row]'));
			return names;
		};
		assert.deepEqual(await menuOrder(), ['Default', 'Work', 'Studies']);
		await page.click(trigger);
		await page.waitForSelector('[data-vault-row]');
		await page.hover('[data-vault-row="Studies"]');
		await page.click('[data-vault-row="Studies"] button[aria-label="Edit vault Studies"]');
		await page.waitForFunction(() => document.querySelector('.k-dialog')?.innerText.includes('3 of 3'));
		await clickText(page, '.k-dialog button', 'Move up');
		await clickText(page, '.k-dialog button', 'Move up');
		await page.waitForFunction(() => document.querySelector('.k-dialog')?.innerText.includes('1 of 3'));
		assert.equal(await page.$$eval('.k-dialog button', (bs) => bs.find((b) => b.textContent.includes('Move up')).disabled), true);
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('.k-dialog'));
		assert.deepEqual(await menuOrder(), ['Studies', 'Default', 'Work']);
		// A vault made afterwards goes to the end; the order survives a restart
		await db(page, `db.addVault('Later');`);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		assert.deepEqual(await settled(menuOrder, (o) => o.length === 4), ['Studies', 'Default', 'Work', 'Later']);
		assert.deepEqual(errors, []);
	},

	async 'note icon, favorites and quick switcher'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Beta');
		await newNote(page, 'Alpha');

		// Add an icon via the picker (search + Enter).
		await clickText(page, 'button.insert-btn', 'Icon');
		await page.keyboard.type('rocket');
		await page.keyboard.press('Enter');
		assert.ok(await settled(() => page.$('button[aria-label="Change icon"]'), Boolean), 'page icon not shown above title');
		await settled(() => treeRowText(page), (rows) => rows.some((t) => t.includes('🚀') && t.includes('Alpha')));
		assert.ok((await treeRowText(page)).some((t) => t.includes('🚀') && t.includes('Alpha')), 'tree row has no icon');
		assert.match(await page.$eval('.tab-bar', (el) => el.textContent), /🚀/, 'tab has no icon');

		// Favorite via the header star; it appears in the sidebar section.
		await page.click('button[aria-label="Add to favorites"]');
		await page.waitForSelector('#favorites-list');
		assert.match(await settled(() => page.$eval('#favorites-list', (el) => el.textContent), (t) => /Alpha/.test(t)), /Alpha/);

		// Unfavorite from the tree row menu; the section disappears.
		await page.evaluate(() => {
			const row = [...document.querySelectorAll('.note-row')].find((r) => r.textContent.includes('Alpha'));
			row.querySelector('.row-action').click();
		});
		await sleep(250);
		await clickOnTop(page, '.k-menu .k-menu-item', 'Remove from favorites');
		assert.equal(await settled(() => page.$('#favorites-list'), (el) => el === null), null, 'favorites section still shown');

		// Persisted across reload.
		await page.click('button[aria-label="Add to favorites"]');
		await page.waitForSelector('#favorites-list');
		await saved(page);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('#favorites-list');
		assert.match(await page.$eval('#favorites-list', (el) => el.textContent), /🚀\s*Alpha/);
		// The note page arrives a moment after the sidebar: until then the
		// switcher doesn't know which note we're on.
		await noteShown(page, 'Alpha', { errors });

		// Cmd+O opens the switcher: recently opened notes first, minus the
		// one we're on, so Enter goes back to the previous note.
		await page.keyboard.down(MOD);
		await page.keyboard.press('o');
		await page.keyboard.up(MOD);
		await page.waitForSelector('[role="listbox"]');
		const items = await page.$$eval('[role="option"]', (opts) => opts.map((o) => o.textContent.replace(/\s+/g, ' ').trim()));
		assert.match(items[0], /Beta/, `first switcher item: ${items[0]}`);
		assert.match(items[0], /Recently opened/);
		assert.ok(!items.some((i) => i.includes('Alpha')), 'current note listed in switcher');
		// Enter opens the first item. (This step has timed out on CI and never
		// locally: if it does again, the error shows where the key went.)
		const before = await pageState(page);
		await page.keyboard.press('Enter');
		await noteShown(page, 'Beta', { before, errors });
		assert.deepEqual(errors, []);
	},

	async 'quick switcher opened right after a reload keeps the focus'(browser) {
		// After a reload on a note, the page for it loads a moment after the
		// sidebar. A switcher opened in between used to lose the focus to
		// <body> when the note page arrived (SvelteKit's focus reset at the end
		// of the start-up navigation), so Enter did nothing. The note page is
		// held back here to make that moment as long as a slow machine does.
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Beta');
		await newNote(page, 'Alpha');
		await page.click('button[aria-label="Add to favorites"]');
		await page.waitForSelector('#favorites-list');
		await saved(page);
		let hold = 0;
		await page.setRequestInterception(true);
		page.on('request', (request) => {
			const held = hold > 0 && /routes\/memory\/(\[id\]|%5Bid%5D)\/\+page\.svelte/.test(request.url());
			if (held) setTimeout(() => request.continue().catch(() => {}), hold);
			else request.continue().catch(() => {});
		});
		const inSwitcher = () => page.evaluate(() => !!document.activeElement?.closest?.('[aria-label="Command palette"]'));
		for (const delay of [0, 600, 1500]) {
			hold = delay;
			await page.reload({ waitUntil: 'domcontentloaded' });
			// As soon as the sidebar has the notes, before the note page is there.
			await page.waitForSelector('#favorites-list');
			await press(page, MOD, 'o');
			await page.waitForSelector('[role="listbox"]');
			await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Alpha', { timeout: 20000 });
			// Deliberate: the focus must still be in the switcher a moment after
			// the note page arrived (it used to be taken right then).
			await sleep(300);
			assert.ok(await inSwitcher(), `note page held ${delay}ms: the switcher lost the focus (${JSON.stringify(await pageState(page))})`);
			const before = await pageState(page);
			await page.keyboard.press('Enter');
			await noteShown(page, 'Beta', { before, errors, timeout: 10000 });
			// Back on Alpha for the next round.
			await press(page, MOD, 'o');
			await page.waitForSelector('[role="listbox"]');
			await page.keyboard.press('Enter');
			await noteShown(page, 'Alpha', { errors, timeout: 10000 });
			// The note's view is recorded before the next reload.
			await saved(page);
		}
		hold = 0;

		// Whatever takes the focus from the input while the switcher is open, it comes back.
		await press(page, MOD, 'o');
		await page.waitForSelector('[role="listbox"]');
		await page.evaluate(() => document.activeElement.blur());
		await page.waitForFunction(() => !!document.activeElement?.closest?.('[aria-label="Command palette"]'), { timeout: 5000 });
		await page.keyboard.press('Enter');
		await noteShown(page, 'Beta', { errors, timeout: 10000 });
		// And once it is closed, it holds nothing.
		await page.click('main .ProseMirror');
		// Deliberate: a closed switcher must not pull the focus back in this time.
		await sleep(200);
		assert.equal(await page.evaluate(() => !!document.activeElement?.closest?.('.ProseMirror')), true);
		assert.deepEqual(errors, []);
	},

	async 'wikilink hover preview shows the target'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Target');
		await clickText(page, 'button.insert-btn', 'Icon');
		await page.keyboard.type('idea');
		await page.keyboard.press('Enter');
		await newNote(page, 'Source');
		await page.click('.ProseMirror');
		await page.keyboard.type('See [[Target]] here');
		// Once saved, and (deliberate pause) the redraw that follows a save is
		// done: it would take the link from under the pointer.
		await savedBody(page, 'Source', /\[\[Target\]\] here/);
		await sleep(300);
		await page.hover('.ProseMirror .wikilink');
		await page.waitForSelector('[role="tooltip"]', { timeout: 3000 });
		const preview = await page.$eval('[role="tooltip"]', (el) => el.textContent);
		assert.match(preview, /💡\s*Target/);
		assert.deepEqual(errors, []);
	},

	async 'note title: a long one wraps on a phone and a desktop, Enter goes into the note, a pasted one is one line'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Short');
		const TITLE = '[aria-label="Note title"]';
		const storedTitle = () => db(page, `const id = decodeURIComponent((location.hash || location.pathname).match(/\\/memory\\/([^/?#]+)/)[1]); return db.getMemoryObject(id).title;`);
		const look = () =>
			page.$eval('[aria-label="Note title"]', (el) => {
				const cs = getComputedStyle(el);
				return {
					tag: el.tagName,
					value: el.value,
					height: Math.round(el.getBoundingClientRect().height),
					line: parseFloat(cs.lineHeight),
					// A hidden line, not a rounding pixel.
					clipped: el.scrollHeight - el.clientHeight >= parseFloat(cs.lineHeight) / 2,
					ellipsis: cs.textOverflow === 'ellipsis',
					resize: cs.resize
				};
			});
		const short = await look();
		assert.equal(short.tag, 'TEXTAREA', JSON.stringify(short));
		assert.ok(short.height < short.line * 1.5, `a short title takes more than a line: ${JSON.stringify(short)}`);
		assert.equal(short.resize, 'none');

		// A long title: more lines, all of it shown, on a desktop and on a phone.
		const long = 'Short notes on the quarterly planning meeting with the whole design and engineering team, and what came of it';
		await page.click(TITLE, { clickCount: 3 });
		await page.keyboard.type(long);
		assert.equal(await settled(storedTitle, (t) => t === long), long);
		for (const width of [1400, 390]) {
			await page.setViewport({ width, height: 844 });
			const seen = await settled(look, (l) => l.height >= l.line * 2 && !l.clipped);
			assert.ok(seen.height >= seen.line * 2, `${width}px: the title didn't wrap: ${JSON.stringify(seen)}`);
			assert.equal(seen.clipped, false, `${width}px: part of the title is hidden: ${JSON.stringify(seen)}`);
			assert.equal(seen.ellipsis, false);
			assert.equal(seen.value, long);
		}
		await page.setViewport({ width: 1400, height: 900 });

		// Enter: no new line, the cursor goes into the note.
		await page.focus(TITLE);
		await press(page, MOD, 'End');
		await page.keyboard.press('Enter');
		assert.equal(await settled(() => page.evaluate(() => !!document.activeElement?.closest('main .ProseMirror')), (inNote) => inNote), true, 'Enter did not move into the note');
		assert.equal((await look()).value, long);

		// A two-line title pasted in becomes one line.
		await page.focus(TITLE);
		await page.evaluate(() => {
			const field = document.querySelector('[aria-label="Note title"]');
			field.select();
			const data = new DataTransfer();
			data.setData('text/plain', 'First line\nSecond line');
			field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
		});
		assert.equal((await look()).value, 'First line Second line');
		assert.equal(await settled(storedTitle, (t) => t === 'First line Second line'), 'First line Second line');
		assert.deepEqual(errors, []);
	},

	async 'note lifecycle: create, rename, trash, restore, search'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Quarterly plan');
		await typeInEditor(page, 'Budget for Falcon');
		// Rename through the title field
		await page.click('[aria-label="Note title"]', { clickCount: 3 });
		await page.keyboard.type('Q3 plan');
		assert.ok((await settled(() => treeRowText(page), (rows) => rows.includes('Q3 plan'))).includes('Q3 plan'), 'rename not reflected in the tree');
		// Search finds it
		await page.click('.note-header');
		await press(page, MOD, 'k');
		await page.keyboard.type('falcon');
		const hits = await settled(() => page.$$eval('[role="option"]', (o) => o.map((x) => x.textContent)), (h) => h.some((x) => x.includes('Q3 plan')));
		assert.ok(hits.some((h) => h.includes('Q3 plan')), `search results: ${hits}`);
		await page.keyboard.press('Escape');
		// Trash from the note menu, then restore from Trash
		await page.click('button[aria-label="More actions"]');
		await clickText(page, '.k-menu-item', 'Move to trash');
		assert.ok(!(await settled(() => treeRowText(page), (rows) => !rows.includes('Q3 plan'))).includes('Q3 plan'), 'note still in tree after trash');
		await saved(page);
		await page.goto(`${BASE}/trash`, { waitUntil: 'load' });
		await page.waitForSelector('button[aria-label="Restore Q3 plan"]');
		await page.click('button[aria-label="Restore Q3 plan"]');
		assert.ok((await settled(() => treeRowText(page), (rows) => rows.includes('Q3 plan'))).includes('Q3 plan'), 'note not restored');
		assert.equal(await savedBody(page, 'Q3 plan', 'Budget for Falcon\n'), 'Budget for Falcon\n');
		assert.deepEqual(errors, []);
	},

	async 'editor: slash commands, block handle, tasks, paste link'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Blocks');
		await page.click('main .ProseMirror');
		for (const [cmd, text] of [['/heading 2', 'Title'], ['/checkbox', 'Call Sam'], ['/quote', 'Quoted']]) {
			await page.keyboard.type(cmd);
			await sleep(300);
			await page.keyboard.press('Enter');
			await page.keyboard.type(text);
			await page.keyboard.press('Enter');
			await page.keyboard.press('Enter');
			await page.keyboard.press('Enter');
		}
		await page.keyboard.type('Read the docs here');
		let html = await settled(() => editorHtml(page), (h) => /<h2>Title<\/h2>/.test(h) && /data-item-type="task"[^>]*data-checked="false"><p>Call Sam/.test(h) && /<blockquote><p>Quoted/.test(h));
		assert.match(html, /<h2>Title<\/h2>/, html);
		assert.match(html, /data-item-type="task"[^>]*data-checked="false"><p>Call Sam/, html);
		assert.match(html, /<blockquote><p>Quoted/, html);

		// Block handle: hover the paragraph, ⋮⋮ → Turn into Heading 3
		const para = await page.evaluate(() => {
			const p = [...document.querySelectorAll('main .ProseMirror > p')].find((x) => x.textContent.includes('Read the docs'));
			const r = p.getBoundingClientRect();
			return { x: r.left + 20, y: r.top + r.height / 2 };
		});
		await page.mouse.move(para.x, para.y);
		await page.waitForSelector('.bh-grip');
		const grip = await page.evaluate(() => {
			const r = document.querySelector('.bh-grip').getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		});
		await page.mouse.click(grip.x, grip.y);
		await sleep(300);
		await clickOnTop(page, '.k-menu .k-menu-item', 'Heading 3');
		assert.match(await settled(() => editorHtml(page), (h) => /<h3>Read the docs here<\/h3>/.test(h)), /<h3>Read the docs here<\/h3>/);

		// Tick the to-do
		const box = await page.evaluate(() => {
			const r = document.querySelector('main li[data-item-type="task"]').getBoundingClientRect();
			return { x: r.left + 8, y: r.top + 12 };
		});
		await page.mouse.click(box.x, box.y);
		await sleep(700);

		// Paste a URL onto selected text. The word is selected directly:
		// a double-click doesn't select under Linux/X11 (CI).
		await page.evaluate(() => {
			const editor = document.querySelector('main .ProseMirror');
			editor.focus();
			const h = editor.querySelector('h3').firstChild;
			const i = h.textContent.indexOf('docs');
			const r = document.createRange();
			r.setStart(h, i);
			r.setEnd(h, i + 4);
			const sel = getSelection();
			sel.removeAllRanges();
			sel.addRange(r);
		});
		await sleep(200); // ProseMirror reads the DOM selection on selectionchange
		await page.evaluate(() => {
			const dt = new DataTransfer();
			dt.setData('text/plain', 'https://example.com/docs');
			document.querySelector('main .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		});
		// Once the last thing done (the pasted link) is saved.
		const md = await savedBody(page, 'Blocks', /\]\(https:\/\/example\.com\/docs\)/);
		assert.match(md, /## Title/);
		assert.match(md, /- \[x\] Call Sam/);
		assert.match(md, /> Quoted/);
		assert.match(md, /### Read the \[docs\]\(https:\/\/example\.com\/docs\) here/);
		assert.deepEqual(errors, []);
	},

	async 'find and replace across notes, with undo'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Other');
		await typeInEditor(page, 'Project Falcon kickoff');
		await newNote(page, 'Main');
		await typeInEditor(page, 'Falcon is the plan. falcon again.');
		await press(page, MOD, 'Alt', 'KeyF');
		await page.keyboard.type('falcon');
		assert.equal(await settled(() => page.$$eval('main .find-match', (m) => m.length), (n) => n === 2), 2);
		await page.type('input[aria-label="Replace with"]', 'Osprey');
		await clickText(page, '.find-bar button', 'Replace in all notes');
		await clickText(page, '.find-bar button', 'Replace all');
		assert.equal(await savedBody(page, 'Main', 'Osprey is the plan. Osprey again.\n'), 'Osprey is the plan. Osprey again.\n');
		assert.equal(await savedBody(page, 'Other', 'Project Osprey kickoff\n'), 'Project Osprey kickoff\n');
		await page.keyboard.press('Escape');
		await page.click('.note-header');
		await press(page, MOD, 'z');
		assert.equal(await savedBody(page, 'Other', 'Project Falcon kickoff\n'), 'Project Falcon kickoff\n', 'undo did not restore the other note');
		assert.deepEqual(errors, []);
	},

	async 'leaving a note right after typing keeps the text and breaks nothing'(browser) {
		// The editor reports changes 200ms late; a note left sooner than that
		// used to leave those reports running against a destroyed editor
		// ("Context editorView not found", once per keystroke).
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Quick');
		await page.click('main .ProseMirror');
		await page.keyboard.type('typed and gone');
		await press(page, MOD, 'n'); // no pause: straight on to a new note
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === '', { timeout: 15000 });
		assert.equal(await savedBody(page, 'Quick', 'typed and gone\n'), 'typed and gone\n');
		assert.deepEqual(errors, []);
	},

	async 'embedded note renders live'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Specs');
		await typeInEditor(page, 'Must work offline');
		await newNote(page, 'Overview');
		await typeInEditor(page, '![[Specs]]');
		await page.waitForSelector('main .note-embed', { timeout: 3000 });
		assert.match(await page.$eval('main .note-embed', (e) => e.textContent), /Must work offline/);
		await db(page, `let ms; db.allMemoryObjects.subscribe((v) => (ms = v))(); const s = ms.find((m) => m.title === 'Specs'); db.updateMemoryObject(s.id, { bodyMarkdown: 'Updated spec' });`);
		assert.match(await settled(() => page.$eval('main .note-embed', (e) => e.textContent), (t) => /Updated spec/.test(t)), /Updated spec/);
		assert.deepEqual(errors, []);
	},

	async 'editor: callouts, toggles and highlights look finished, and their Markdown stays as written'(browser) {
		const { page, errors } = await freshPage(browser);
		const body =
			'Plain line with ==marked words==, a [[Somewhere]] link and a date //2026-11-20.\n\n' +
			'> [!info] Good to know\n> The body.\n\n' +
			'<details>\n<summary>Toggle title</summary>\n\nHidden body\n\n</details>\n\nLast line\n';
		await db(page, `db.addMemoryObject('Finished', arg);`, body);
		await openTreeNote(page, 'Finished');
		const look = () =>
			page.evaluate(() => {
				const pm = document.querySelector('main .ProseMirror');
				const callout = pm.querySelector('blockquote.kurumi-callout');
				const toggle = pm.querySelector('.kurumi-toggle');
				return {
					text: pm.innerText,
					callout: callout?.dataset.callout ?? null,
					title: callout?.querySelector('.callout-title')?.textContent ?? null,
					icon: callout?.querySelector('button.callout-icon')?.getAttribute('aria-label') ?? null,
					toggleOpen: toggle?.classList.contains('is-open') ?? null,
					summary: toggle?.querySelector('.kurumi-toggle-summary')?.textContent ?? null,
					caret: toggle?.querySelector('.kurumi-toggle-caret')?.getAttribute('aria-expanded') ?? null,
					highlight: pm.querySelector('.kurumi-highlight')?.textContent ?? null
				};
			});
		let seen = await look();
		assert.equal(seen.callout, 'info');
		assert.equal(seen.title, 'Good to know');
		assert.match(seen.icon, /Info callout/);
		assert.equal(seen.summary, 'Toggle title');
		assert.equal(seen.toggleOpen, false, 'a toggle starts closed');
		assert.equal(seen.caret, 'false');
		assert.equal(seen.highlight, 'marked words');
		// None of the syntax shows while the cursor is elsewhere.
		for (const raw of ['[!info]', '<details>', '<summary>', '==', '[[', ']]', '//2026', 'Hidden body']) assert.ok(!seen.text.includes(raw), `"${raw}" shows: ${seen.text}`);

		// Editing one line changes only that line of the Markdown.
		await caretAfter(page, 'Last line');
		await page.keyboard.type(' edited');
		await savedBody(page, 'Finished', body.replace('Last line', 'Last line edited'));

		// The caret opens the toggle; Enter in its title goes inside.
		await page.click('main .kurumi-toggle-caret');
		assert.equal((await settled(look, (l) => l.toggleOpen === true)).toggleOpen, true);
		await caretAfter(page, 'Toggle title');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Inside');
		await savedBody(page, 'Finished', (md) => md.includes('<summary>Toggle title</summary>\n\nInside\n\nHidden body\n\n</details>'));

		// Backspace at the start of a callout's title makes it a plain quote; undo brings it back.
		await caretAfter(page, 'Good to know');
		await press(page, 'Home');
		await page.keyboard.press('Backspace');
		await savedBody(page, 'Finished', (md) => md.includes('> Good to know\n> The body.') && !md.includes('[!info]'));
		await press(page, MOD, 'z');
		await savedBody(page, 'Finished', (md) => md.includes('> [!info] Good to know\n> The body.'));

		// The slash menu inserts a drawn callout and toggle, ready to type in.
		await caretAfter(page, 'Last line edited');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/warning');
		await sleep(300);
		await page.keyboard.press('Enter');
		await page.keyboard.type('Mind the gap');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/toggle');
		await sleep(300);
		await page.keyboard.press('Enter');
		await page.keyboard.type('My toggle');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Toggle body');
		const md = await savedBody(page, 'Finished', (md) => md.includes('Toggle body'));
		assert.match(md, /Last line edited\n\n> \[!warning\]\n> Mind the gap\n\n<details>\n<summary>My toggle<\/summary>\n\nToggle body\n\n<\/details>\n/, md);
		assert.equal(await page.$$eval('main blockquote.callout-warning', (q) => q.length), 1);
		assert.equal(await page.$$eval('main .kurumi-toggle.is-open', (t) => t.length), 2);
		// Leaving a toggle: Shift+Enter from anywhere in it. One empty line stays inside (there may be
		// more to write, and it is kept as a gap like anywhere else in a note); a second one leaves,
		// and the empty lines at the end go with it.
		await page.keyboard.down('Shift');
		await page.keyboard.press('Enter');
		await page.keyboard.up('Shift');
		await page.keyboard.type('Out by shift');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/toggle');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Second');
		await page.keyboard.press('Enter');
		await page.keyboard.type('One');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Two');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Out by enter');
		const left = await savedBody(page, 'Finished', (md) => md.includes('Out by enter'));
		assert.match(left, /Toggle body\n\n<\/details>\n\nOut by shift\n\n<details>\n<summary>Second<\/summary>\n\nOne\n\n<br \/>\n\nTwo\n\n<\/details>\n\nOut by enter\n/, left);
		assert.deepEqual(errors, []);
	},

	async 'outline: a long note lists its headings beside it, jumps to one, and can be hidden'(browser) {
		const { page, errors } = await freshPage(browser);
		const body = Array.from({ length: 12 }, (_, i) => `## Part ${i + 1}\n\n${'Some words to fill the part. '.repeat(30)}\n`).join('\n');
		await db(page, `db.addMemoryObject('Long read', arg); db.addMemoryObject('Short', '## One\\n\\nText\\n\\n## Two\\n');`, body);
		await openTreeNote(page, 'Long read');
		await page.waitForSelector('main nav[aria-label="Outline"] button', { timeout: 5000 });
		const labels = await page.$$eval('nav[aria-label="Outline"] button', (b) => b.map((x) => x.textContent.trim()));
		assert.equal(labels.length, 12);
		assert.equal(labels[8], 'Part 9');
		await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Outline"] button')][8].click());
		await page.waitForFunction(() => {
			const h = [...document.querySelectorAll('main .ProseMirror h2')].find((x) => x.textContent === 'Part 9');
			const area = h.closest('.overflow-y-auto').getBoundingClientRect();
			const r = h.getBoundingClientRect();
			return r.top >= area.top - 2 && r.top < area.top + 120;
		}, { timeout: 5000 });
		await page.waitForFunction(() => document.querySelector('nav[aria-label="Outline"] [aria-current="location"]')?.textContent.trim() === 'Part 9', { timeout: 3000 });
		// Two headings are not an outline.
		await openTreeNote(page, 'Short');
		assert.equal(await settled(() => page.$('nav[aria-label="Outline"]'), (el) => el === null), null);
		// The note's menu hides it, on this device.
		await openTreeNote(page, 'Long read');
		await page.click('button[aria-label="More actions"]');
		await clickText(page, '.k-menu-item', 'Hide outline');
		assert.equal(await settled(() => page.$('nav[aria-label="Outline"]'), (el) => el === null), null);
		assert.equal(await page.evaluate(() => localStorage.getItem('kurumi-outline')), 'off');
		assert.deepEqual(errors, []);
	},

	async 'split view edits the right note and never loses text'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Beta');
		await typeInEditor(page, 'Beta body');
		await newNote(page, 'Alpha');
		await typeInEditor(page, 'Alpha body');
		await page.evaluate(() => {
			const row = [...document.querySelectorAll('.note-row')].find((r) => r.textContent.includes('Beta'));
			row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
		});
		await page.waitForSelector('.split-pane .ProseMirror');
		assert.match(await settled(() => page.$eval('.split-pane .ProseMirror', (e) => e.textContent), (t) => /Beta body/.test(t)), /Beta body/, 'split pane opened empty');
		await typeInEditor(page, ' plus split', '.split-pane .ProseMirror');
		await typeInEditor(page, ' plus main');
		assert.equal(await savedBody(page, 'Beta', 'Beta body plus split\n'), 'Beta body plus split\n');
		assert.equal(await savedBody(page, 'Alpha', 'Alpha body plus main\n'), 'Alpha body plus main\n');
		// A note created in the background (sync, the morning digest) leaves both editors alone
		await db(page, `db.addMemoryObject('Arrived in the background', 'x');`);
		// Deliberate: the editors get time to (wrongly) react to the new note.
		await sleep(1500);
		assert.deepEqual(errors, [], 'a background note broke an editor');
		assert.equal(await bodyOf(page, 'Beta'), 'Beta body plus split\n');
		// Slash menus still work in the main editor after the split closes
		await page.click('button[aria-label="Close split view"]');
		await page.click('main .ProseMirror');
		await press(page, MOD, 'End');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/quote');
		await sleep(300);
		await page.keyboard.press('Enter');
		await page.keyboard.type('Q');
		assert.match(await settled(() => editorHtml(page), (h) => /<blockquote>/.test(h)), /<blockquote>/);
		assert.deepEqual(errors, []);
	},

	async 'action board moves items between columns'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `db.addActionItem({ text: 'Book venue', assignee: 'Ana' }); db.addActionItem({ text: 'Draft brief', assignee: 'Sam' });`);
		await page.goto(`${BASE}/actions`, { waitUntil: 'load' });
		await clickText(page, '.k-segmented button', 'Board');
		const column = (i) => page.$$eval('.board-col', (cs, i) => (cs[i] ? [...cs[i].querySelectorAll('.board-card-text')].map((t) => t.textContent) : []), i);
		assert.deepEqual((await settled(() => column(0), (c) => c.length === 2)).sort(), ['Book venue', 'Draft brief']);
		await page.evaluate(() => {
			const card = [...document.querySelectorAll('.board-card')].find((c) => c.textContent.includes('Book venue'));
			card.querySelector('button[title="Move right"]').click();
		});
		assert.deepEqual(await settled(() => column(1), (c) => c.length === 1), ['Book venue']);
		await page.select('select[aria-label="Filter by assignee"]', 'Sam');
		assert.deepEqual(await settled(() => column(1), (c) => c.length === 0), []);
		assert.deepEqual(errors, []);
	},

	async 'undo toast: shown once, gone after its time and on another page, ⌘Z still works'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `db.addActionItem({ text: 'Book venue' }); db.addActionItem({ text: 'Draft brief' });`);
		await page.goto(`${BASE}/actions`, { waitUntil: 'load' });
		await page.waitForFunction(() => document.querySelector('main')?.innerText.includes('Book venue'));
		const toast = () => page.evaluate(() => document.querySelector('.undo-toast .label')?.textContent ?? null);
		const remove = (text) =>
			page.evaluate((text) => {
				const row = [...document.querySelectorAll('main li, main .item, main [data-row-id]')].find((r) => r.textContent.includes(text) && r.querySelector('button[aria-label="Delete"]'));
				row.querySelector('button[aria-label="Delete"]').click();
			}, text);
		await remove('Book venue');
		await page.waitForFunction(() => !!document.querySelector('.undo-toast'));
		assert.match(await toast(), /Deleted "Book venue"/);
		// Six seconds, then it is gone, and stays gone.
		const shown = Date.now();
		await page.waitForFunction(() => !document.querySelector('.undo-toast'), { timeout: 10000 });
		assert.ok(Date.now() - shown > 4500, `gone after ${Date.now() - shown}ms`);
		// Deliberate: it must not come back in this time.
		await sleep(1500);
		assert.equal(await toast(), null, 'the toast came back');
		// The deletion can still be undone from the keyboard.
		await page.click('main h1, main');
		await press(page, MOD, 'z');
		await page.waitForFunction(() => document.querySelector('main')?.innerText.includes('Book venue'), { timeout: 5000 });
		// A new entry shows; going to another page takes it away at once.
		await remove('Draft brief');
		await page.waitForFunction(() => !!document.querySelector('.undo-toast'));
		await page.click('aside a[href="/inbox"]');
		await page.waitForFunction(() => !document.querySelector('.undo-toast'), { timeout: 2000 });
		// Deliberate: it must not come back on the new page.
		await sleep(600);
		assert.equal(await toast(), null);
		assert.deepEqual(errors, []);
	},

	async 'shortcuts can be rebound; Labs toggles its section'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/settings/shortcuts`, { waitUntil: 'load' });
		await page.waitForFunction(() => document.querySelectorAll('#shortcuts .set-row').length > 10);
		const rows = await page.$$eval('#shortcuts .set-row', (rs) => rs.map((r) => r.textContent.replace(/\s+/g, ' ').trim()));
		assert.ok(rows.some((r) => r.includes('Graph')), `shortcut rows: ${JSON.stringify(rows)} at ${page.url()}`);
		await page.evaluate(() => {
			const row = [...document.querySelectorAll('#shortcuts .set-row')].find((r) => r.textContent.includes('Graph'));
			row.querySelector('button').click();
		});
		await press(page, MOD, 'Shift', 'g');
		await page.click('#shortcuts-title');
		await press(page, MOD, 'g');
		assert.ok(!page.url().includes('graph'), 'old binding still active');
		await press(page, MOD, 'Shift', 'g');
		assert.ok(page.url().includes('graph'), 'new binding not active');
		await page.goto(`${BASE}/settings/labs`, { waitUntil: 'load' });
		await page.waitForSelector('#labs input[type=checkbox]');
		assert.equal(await page.$('#labs-list'), null);
		await page.evaluate(() => document.querySelector('#labs input[type=checkbox]').click());
		await clickText(page, 'button.section-label', 'Labs');
		const labs = () => page.$eval('#labs-list', (e) => e.textContent).catch(() => '');
		assert.match(await settled(labs, (t) => /Habits/.test(t)), /Habits/);
		assert.deepEqual(errors, []);
	},

	async 'settings: one page per section, About explains Kurumi'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/settings`, { waitUntil: 'load' });
		await page.waitForSelector('.settings-nav-link');
		const shown = () => page.$$eval('section.set-section', (s) => s.map((x) => x.id));
		const active = () => page.$eval('.settings-nav-link[aria-current="page"]', (e) => e.textContent.trim());
		assert.deepEqual(await shown(), ['appearance']);
		for (const [label, id] of [['About', 'about'], ['Danger zone', 'danger'], ['Sync', 'sync']]) {
			await clickText(page, '.settings-nav-link', label);
			await page.waitForFunction((id) => location.hash === `#/settings/${id}`, {}, id);
			assert.deepEqual(await shown(), [id]);
			assert.equal(await active(), label);
		}
		await page.goto(`${BASE}/settings/about`, { waitUntil: 'load' });
		await page.waitForSelector('.hero-title');
		const about = await page.$eval('#about', (e) => e.textContent);
		assert.match(about, /second brain for notes, voice memos and meetings/);
		// The real build version (package · commit · date), not a fixed string
		assert.match(about, /Kurumi \d+\.\d+\.\d+ · [0-9a-f]{7,} · \d{4}-\d{2}-\d{2}/);
		assert.deepEqual(errors, []);
	},

	async 'home: quick capture, new note, and the to-do card'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `
			const today = new Date().toISOString().slice(0, 10);
			db.addMemoryObject('Plan', '- [ ] Send budget\\n- [x] Done already\\n');
			db.addActionItem({ text: 'Standup notes', dueDate: today, recurrence: 'daily' });
			db.addActionItem({ text: 'Someday task' });
		`);
		await page.goto(BASE, { waitUntil: 'load' });
		// The note's checkbox is a to-do too, shown with its note.
		await page.waitForFunction(() => [...document.querySelectorAll('.todo-row')].some((r) => r.textContent.includes('Send budget')), { timeout: 10000 });
		const rows = () => page.$$eval('.todo-row', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
		const shown = (await rows()).map((r) => r.split(' ').slice(0, 2).join(' '));
		assert.equal(shown[0], 'Standup notes');
		assert.deepEqual([...shown].sort(), ['Send budget', 'Someday task', 'Standup notes']);
		assert.ok((await rows()).some((r) => r.startsWith('Send budget') && r.includes('Plan')), 'note link missing');
		// Quick capture saves without leaving the page
		await page.click('.capture-input');
		await page.keyboard.type('Call the bank');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[role=status]');
		assert.ok(page.url().endsWith('/#/'), page.url());
		assert.equal(await bodyOf(page, 'Call the bank'), '');
		// Ticking: recurring item rolls over; note task is checked in the note
		await page.evaluate(() => [...document.querySelectorAll('.todo-row')].find((r) => r.textContent.includes('Standup')).querySelector('.todo-check').click());
		await page.evaluate(() => [...document.querySelectorAll('.todo-row')].find((r) => r.textContent.includes('Send budget')).querySelector('.todo-check').click());
		assert.match(await savedBody(page, 'Plan', /- \[x\] Send budget/), /- \[x\] Send budget/);
		assert.ok((await rows()).some((r) => r.startsWith('Standup notes') && r.includes('Tomorrow')), 'next occurrence missing');
		// The big New note button opens a note
		await page.click('.capture-primary');
		await page.waitForSelector('[aria-label="Note title"]');
		assert.deepEqual(errors, []);
	},

	async 'pasted images: one copy each, and a zoomable viewer'(browser) {
		const { page, errors } = await freshPage(browser);
		await newNote(page, 'Photos');
		await page.click('main .ProseMirror');
		// Image file + HTML <img>, as when copying an image in a browser
		for (const color of ['#2b6cb0', '#c05621']) {
			await page.evaluate(async (color) => {
				const c = document.createElement('canvas');
				c.width = 1600;
				c.height = 1000;
				const ctx = c.getContext('2d');
				ctx.fillStyle = color;
				ctx.fillRect(0, 0, 1600, 1000);
				const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
				const dt = new DataTransfer();
				dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
				dt.setData('text/html', '<img src="https://example.com/x.png">');
				document.querySelector('main .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
			}, color);
		}
		const images = () => page.$$('main .ProseMirror img:not(.ProseMirror-separator)');
		await settled(images, (imgs) => imgs.length >= 2);
		// Deliberate: a second copy of either image would show up in this time.
		await sleep(1000);
		assert.equal((await images()).length, 2, 'each paste should insert one image');
		// Once both images are saved in the note.
		assert.doesNotMatch(await savedBody(page, 'Photos', (body) => (body.match(/!\[[^\]]*\]\(/g) ?? []).length === 2), /example\.com/);

		const state = () => page.evaluate(() => {
			const v = document.querySelector('.viewer');
			return v ? `${v.querySelector('.viewer-percent').textContent} ${v.querySelector('.viewer-count')?.textContent ?? ''}` : 'closed';
		});
		await (await images())[0].click();
		await page.waitForSelector('.viewer');
		// The fitted zoom is only known once the picture has loaded: reading
		// the label before that gave 100%, and "0" then went back to the real fit.
		await page.waitForFunction(() => {
			const img = document.querySelector('.viewer img');
			return img?.complete && img.naturalWidth > 0;
		});
		await sleep(150);
		const fit = await settled(state, (s) => /^\d+% 1 \/ 2$/.test(s));
		assert.match(fit, /^\d+% 1 \/ 2$/, fit);
		await page.keyboard.press('+');
		assert.notEqual(await settled(state, (s) => s !== fit), fit, 'zoom did not change');
		await page.keyboard.press('0');
		assert.equal(await settled(state, (s) => s === fit), fit);
		await page.keyboard.press('ArrowRight');
		assert.match(await settled(state, (s) => / 2 \/ 2$/.test(s)), / 2 \/ 2$/);
		await page.keyboard.press('Escape');
		assert.equal(await state(), 'closed');
		assert.equal((await images()).length, 2, 'opening the viewer changed the note');
		assert.deepEqual(errors, []);
	},

	async 'attachments open from the note, and edits survive a reload'(browser) {
		const { page, errors, context } = await freshPage(browser);
		await newNote(page, 'Files');
		await page.click('main .ProseMirror');
		await page.evaluate(() => {
			const dt = new DataTransfer();
			dt.items.add(new File(['%PDF-1.4\n%fake'], 'brief.pdf', { type: 'application/pdf' }));
			document.querySelector('main .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		});
		const chip = await page.waitForSelector('main .ProseMirror a[href^="blob:"]');
		assert.equal(await chip.evaluate((a) => a.textContent), 'brief.pdf');
		// The cursor ends up after the link
		await page.keyboard.type('signed');
		await page.waitForFunction(() => /brief\.pdf\s+signed/.test(document.querySelector('main .ProseMirror').textContent));
		// Once autosave has run (not after a fixed pause: see savedBody).
		await savedBody(page, 'Files', /\[brief\.pdf\]\(blob:[0-9A-Za-z]+\) signed/);
		// A PDF opens in Kurumi's viewer (this one isn't a real PDF: it says so),
		// which can open the stored file in a new tab
		await chip.click();
		await page.waitForFunction(() => document.querySelector('.pdf-viewer .pdf-name')?.textContent === 'brief.pdf');
		const opened = context.waitForTarget((t) => t.url().startsWith('blob:http'), { timeout: 10_000 });
		await page.click('.pdf-viewer button[aria-label="Open in a new tab"]');
		await (await (await opened).page())?.close();
		await page.bringToFront();
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('.pdf-viewer'));
		// Read mode too
		const id = await page.evaluate(() => location.hash.split('/').pop());
		await page.goto(`${BASE}/read/${id}`, { waitUntil: 'load' });
		const readChip = await page.waitForSelector('main a[href^="blob:"]');
		await readChip.click();
		await page.waitForSelector('.pdf-viewer');
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('.pdf-viewer'));
		// A file another device attached that hasn't synced here: a notice
		await db(page, `db.addMemoryObject('Elsewhere', '[minutes.docx](blob:notSyncedYet1)');`);
		await page.goto(`${BASE}/read/${await db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.find((m) => m.title === 'Elsewhere').id;`)}`, { waitUntil: 'load' });
		await (await page.waitForSelector('main a[href="blob:notSyncedYet1"]')).click();
		await page.waitForFunction(() => document.querySelector('.notice-toast')?.textContent.includes("isn't on this device yet"));
		// Typing and reloading at once (as when a shared file opens in this
		// window) keeps the last keystrokes: the editor saves on pagehide.
		await page.goto(`${BASE}/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		// Deliberate: the editor finishes drawing the note before the focus goes in.
		await sleep(500);
		// Focus, not a click (that would open the chip); the cursor lands at
		// the start of the line, right before the chip.
		await page.focus('main .ProseMirror');
		await page.keyboard.type('last words ');
		const typed = await page.$eval('main .ProseMirror', (e) => e.textContent);
		assert.match(typed, /last words/);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		// Saved on pagehide, or restored from the stash at this start.
		const body = await savedBody(page, 'Files', /last words/);
		// Typed at the start of the line, before the chip: not part of the link
		assert.match(body, /last words \[brief\.pdf\]\(blob:/);
		assert.deepEqual(errors, []);
	},

	async 'work: projects, waiting for, decisions, questions, recurring meetings'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `
			const m = db.addMemoryObject('Falcon weekly', 'body');
			db.setMemoryInProject(m.id, 'Falcon', true);
			db.addQuestion({ text: 'Who owns the budget?', memoryId: m.id, assignee: 'Sam' });
		`);
		await saved(page); // the save lands before the page is loaded anew
		// A note's project name is suggested, then made a project
		await page.goto(`${BASE}/projects`, { waitUntil: 'load' });
		await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Make project')));
		await clickText(page, 'button', 'Make project');
		await page.waitForSelector('input[aria-label="Project name"]');
		const quickAdd = async (prefix, value) => {
			await page.evaluate((p) => [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').startsWith(p)).focus(), prefix);
			await page.keyboard.type(value);
			await page.keyboard.press('Enter');
			await page.waitForFunction((v) => document.querySelector('main')?.innerText.includes(v.replace(/ @\w+$/, '')), {}, value);
		};
		await quickAdd('Add a to-do', 'Send the deck @Sam');
		await quickAdd('Log a decision', 'Launch in Q1');
		const projectText = await settled(
			() => page.$eval('main', (e) => e.innerText),
			(t) => /Send the deck\s+Waiting · Sam/.test(t) && /Who owns the budget\?/.test(t) && /Launch in Q1/.test(t)
		);
		await saved(page);
		assert.match(projectText, /Send the deck\s+Waiting · Sam/);
		assert.match(projectText, /Who owns the budget\?/, 'question from a project note missing');
		assert.match(projectText, /Launch in Q1/);
		// Waiting for
		await page.goto(`${BASE}/actions?filter=waiting`, { waitUntil: 'load' });
		await page.waitForSelector('.k-section-title');
		assert.match(await page.$eval('main', (e) => e.innerText), /Sam\s+1[\s\S]*Send the deck/);
		// Recurring meeting: agenda + start
		await page.goto(`${BASE}/meetings`, { waitUntil: 'load' });
		await page.waitForSelector('input[aria-label="Meeting name"]');
		await page.type('input[aria-label="Meeting name"]', '1:1 with Sam');
		await page.type('input[aria-label="People"]', 'Sam');
		await clickText(page, 'button', 'Create');
		await page.waitForFunction(() => location.hash.startsWith('#/meetings/'));
		await page.waitForSelector('.series-title');
		await quickAdd('Add something to discuss', 'Hiring plan');
		// An agenda item removed by mistake comes back with one undo
		const agendaOf = () => db(page, `let ms; db.meetingSeries.subscribe((v) => (ms = v))(); return ms.find((m) => m.name === '1:1 with Sam').agenda.map((a) => a.text);`);
		await quickAdd('Add something to discuss', 'Offsite');
		assert.deepEqual(await settled(agendaOf, (a) => a.length === 2), ['Hiring plan', 'Offsite']);
		await page.click('button[aria-label="Remove “Hiring plan”"]');
		assert.deepEqual(await settled(agendaOf, (a) => a.length === 1), ['Offsite']);
		await press(page, MOD, 'z');
		assert.deepEqual(await settled(agendaOf, (a) => a.length === 2), ['Hiring plan', 'Offsite']);
		await page.click('button[aria-label="Remove “Offsite”"]');
		await settled(agendaOf, (a) => a.length === 1);
		await clickText(page, 'button', 'Start meeting');
		await page.waitForSelector('[aria-label="Note title"]');
		const body = await settled(
			() => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.find((m) => m.title.startsWith('1:1 with Sam'))?.bodyMarkdown ?? '';`),
			(b) => /## Agenda\n\n- Hiring plan/.test(b) && /Send the deck \(@Sam\)/.test(b) && /Who owns the budget\? \(@Sam\)/.test(b)
		);
		assert.match(body, /## Agenda\n\n- Hiring plan/);
		assert.match(body, /Send the deck \(@Sam\)/);
		assert.match(body, /Who owns the budget\? \(@Sam\)/);
		// Profile: being Sam means nothing is waiting
		await page.goto(`${BASE}/settings/profile`, { waitUntil: 'load' });
		await page.waitForSelector('#my-names');
		await page.type('#my-names', 'Sam');
		await page.keyboard.press('Tab');
		await page.goto(`${BASE}/actions?filter=waiting`, { waitUntil: 'load' });
		await page.waitForSelector('.k-empty');
		// Full backup carries the new collections
		const backup = await db(page, `const j = JSON.parse(db.exportFullJSON()); return [j.projects.length, j.decisions.length, j.questions.length, j.meetingSeries.length];`);
		assert.deepEqual(backup, [1, 1, 1, 1]);
		assert.deepEqual(errors, []);
	},

	async 'person page and the dates agenda'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `
			db.addMemoryObject('Contract call', 'Talked to @Ana about the contract');
			const due = new Date(Date.now() + 2 * 864e5);
			const iso = [due.getFullYear(), String(due.getMonth() + 1).padStart(2, '0'), String(due.getDate()).padStart(2, '0')].join('-');
			db.addActionItem({ text: 'Send the contract', assignee: 'Ana', dueDate: iso });
			const series = db.addMeetingSeries({ name: 'Sync with Ana', people: ['Ana'], cadence: 'weekly' });
			db.startSeriesMeeting(series.id);
		`);
		await saved(page);
		// References → People rows open the person page
		await page.goto(`${BASE}/references?tab=people`, { waitUntil: 'load' });
		await page.waitForFunction(() => [...document.querySelectorAll('a')].some((a) => a.textContent.includes('@Ana')));
		await clickText(page, 'main a', '@Ana');
		await page.waitForFunction(() => location.hash.startsWith('#/people/Ana'));
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('Mentioned in'));
		const text = await page.$eval('main', (e) => e.innerText);
		assert.match(text, /Waiting for from Ana[\s\S]*Send the contract/);
		assert.match(text, /Meetings[\s\S]*Sync with Ana/);
		assert.match(text, /Mentioned in[\s\S]*Contract call/);
		// Profile: create, edit, clear
		await clickText(page, 'main button', 'Create profile');
		await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Edit'));
		await clickText(page, 'main button', 'Edit');
		await page.type('input[aria-label="Email"]', 'ana@example.com');
		await clickText(page, 'main button', 'Save');
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('ana@example.com'));
		await clickText(page, 'main button', 'Edit');
		await page.$eval('input[aria-label="Email"]', (i) => (i.value = '') || i.dispatchEvent(new Event('input', { bubbles: true })));
		await clickText(page, 'main button', 'Save');
		await page.waitForFunction(() => !document.querySelector('main').innerText.includes('ana@example.com'));
		// Old person links land on the person page too
		await page.goto(`${BASE}/references?tab=people&item=Ana`, { waitUntil: 'load' });
		await page.waitForFunction(() => location.hash.startsWith('#/people/Ana'));
		// Dates tab lists the due to-do and the next meeting
		await page.goto(`${BASE}/references?tab=dates`, { waitUntil: 'load' });
		await page.waitForSelector('.event-card');
		const agenda = await page.$eval('main', (e) => e.innerText);
		assert.match(agenda, /Send the contract[\s\S]*1 to-do/);
		assert.match(agenda, /Sync with Ana[\s\S]*1 meeting/);
		await clickText(page, '.event-card button', 'Send the contract');
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('To-dos due'));
		assert.deepEqual(errors, []);
	},

	async 'app arrivals: icon shortcuts, shares, notification actions'(browser) {
		const { page, errors } = await freshPage(browser);
		const notes = () => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => ({ title: m.title, body: m.bodyMarkdown, tags: [...m.tags] }));`);
		// App icon shortcut: new note, without leaving ?new=note in history
		await page.goto(`${BASE}/?new=note`, { waitUntil: 'load' });
		await page.waitForFunction(() => location.hash.startsWith('#/memory/'));
		assert.ok(!(await page.evaluate(() => location.search.includes('new='))));
		// Text share (GET params)
		await page.goto(`${BASE}/?share_title=Read%20later&share_text=Worth%20a%20look&share_url=https%3A%2F%2Fexample.org%2Fpost`, { waitUntil: 'load' });
		await page.waitForFunction(() => location.hash.startsWith('#/memory/'));
		const link = (await notes()).find((n) => n.title === 'Read later');
		assert.match(link.body, /Source: \[https:\/\/example\.org\/post\]\(https:\/\/example\.org\/post\)\n\nWorth a look/);
		// Files shared through the service worker's mailbox
		await page.evaluate(async () => {
			const canvas = Object.assign(document.createElement('canvas'), { width: 4, height: 4 });
			const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
			const files = [
				new File([png], 'whiteboard.png', { type: 'image/png' }),
				new File(['---\nname: "Spec draft"\ntags: [spec]\n---\nThe body'], 'spec.md', { type: 'text/markdown' })
			];
			const req = indexedDB.open('kurumi-sw', 1);
			req.onupgradeneeded = () => ['shared', 'pending', 'snoozed'].forEach((n) => req.result.createObjectStore(n, { keyPath: 'id' }));
			const idb = await new Promise((r) => (req.onsuccess = () => r(req.result)));
			await new Promise((r) => {
				const tx = idb.transaction('shared', 'readwrite');
				tx.objectStore('shared').put({ id: 'x', title: '', text: 'From my phone', url: '', files, receivedAt: Date.now() });
				tx.oncomplete = r;
			});
			idb.close();
		});
		await page.goto(`${BASE}/?share=incoming`, { waitUntil: 'load' });
		await page.waitForFunction(() => location.hash.startsWith('#/memory/'), { timeout: 15000 });
		const all = await settled(notes, (ns) => ns.some((n) => n.title === 'From my phone') && ns.some((n) => n.title === 'Spec draft'));
		const photo = all.find((n) => n.title === 'From my phone');
		assert.ok(photo, 'shared text + image note missing');
		assert.match(photo.body, /From my phone\n\n!\[whiteboard\]\(blob:/);
		const spec = all.find((n) => n.title === 'Spec draft');
		assert.deepEqual([spec?.body.trim(), spec?.tags], ['The body', ['spec']]);
		// Mark done from a notification while the app was closed
		const id = await db(page, `return db.addActionItem({ text: 'Renew passport', dueDate: db.todayIso() }).id;`);
		await saved(page);
		await page.evaluate(async (id) => {
			const req = indexedDB.open('kurumi-sw', 1);
			const idb = await new Promise((r) => (req.onsuccess = () => r(req.result)));
			await new Promise((r) => {
				const tx = idb.transaction('pending', 'readwrite');
				tx.objectStore('pending').put({ id, action: 'done', at: Date.now() });
				tx.oncomplete = r;
			});
			idb.close();
		}, id);
		await page.reload({ waitUntil: 'load' });
		await page.waitForFunction(
			async (id) => {
				const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts'));
				if (!url) return false;
				const db = await import(url);
				let items = [];
				db.actionItems.subscribe((v) => (items = v))();
				return items.find((a) => a.id === id)?.status === 'done';
			},
			{ timeout: 10000 },
			id
		);
		// Settings → Offline & storage
		await page.goto(`${BASE}/settings/offline`, { waitUntil: 'load' });
		await page.waitForSelector('#offline-title');
		// Status reads are async.
		const text = await settled(
			() => page.$eval('main', (e) => e.innerText),
			(t) => /Not in the development server/.test(t) && /Version/.test(t) && /The database loaded in \d+(\.\d)? m?s: \d+ notes? with/.test(t)
		);
		assert.match(text, /Not in the development server/);
		assert.match(text, /Version/);
		assert.match(text, /The database loaded in \d+(\.\d)? m?s: \d+ notes? with/);
		assert.deepEqual(errors, []);
	},

	async 'edits persist across reloads (incremental saves)'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `for (let i = 0; i < 5; i++) db.addMemoryObject('Saved ' + i, 'b');`);
		await saved(page);
		const chunks = await db(page, `return ((await kv.get('kurumi-doc-changes')) || []).length;`);
		assert.ok(chunks > 0, 'expected incremental chunks');
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		const titles = await settled(
			() => db(page, `let ms; db.allMemoryObjects.subscribe((v) => (ms = v))(); return (ms ?? []).map((m) => m.title);`),
			(ts) => Array.from({ length: 5 }, (_, i) => 'Saved ' + i).every((t) => ts.includes(t))
		);
		for (let i = 0; i < 5; i++) assert.ok(titles.includes('Saved ' + i), `missing Saved ${i}`);
		// Chunks loaded at start are folded into a snapshot shortly after
		await page.waitForFunction(
			async () => {
				const kv = await import('/node_modules/idb-keyval/dist/index.js');
				return ((await kv.get('kurumi-doc-changes')) || []).length === 0;
			},
			{ timeout: 20_000, polling: 500 }
		);
		assert.deepEqual(errors, []);
	},

	async 'autosaves store the edit, not a copy of the note'(browser) {
		const { page, errors } = await freshPage(browser);
		const growth = await db(page, `
			const W = 'falcon budget roadmap hiring launch review customer contract design meeting'.split(' ');
			const words = (n) => Array.from({ length: n }, (_, i) => W[(i * 7 + n) % W.length]).join(' ');
			const m = db.addMemoryObject('Long note', words(450));
			const stored = async () => {
				await db.whenSaved();
				const snap = (await kv.get('kurumi-doc'))?.length ?? 0;
				const chunks = ((await kv.get('kurumi-doc-changes')) || []).reduce((a, c) => a + c.length, 0);
				return snap + chunks;
			};
			const before = await stored();
			let body = words(450);
			for (let i = 0; i < 300; i++) {
				body += ' ' + W[i % W.length] + i;
				db.updateMemoryObject(m.id, { bodyMarkdown: body, title: 'Long note ' + (i % 3) });
				// Deliberate: lets saves run between the edits, as they do while typing.
				if (i % 50 === 0) await new Promise((r) => setTimeout(r, 0));
			}
			return (await stored()) - before;
		`);
		// Whole-text replacement grew it by ~1.5 MB here; diffs by ~50 KB
		// (mostly per-change overhead, which compaction folds away).
		assert.ok(growth < 150_000, `300 autosaves grew storage by ${growth} bytes`);
		assert.deepEqual(errors, []);
	},

	async 'import from Notion: pages, nesting, links, images'(browser) {
		const { page, errors } = await freshPage(browser);
		// A Notion "Markdown & CSV" export, wrapped in an outer ZIP as Notion does
		const id = (n) => String(n).padStart(32, 'a');
		const inner = new JSZip();
		inner.file(`Work ${id(1)}.md`, `# Work\n\nOur team space. See [Kickoff call](Work%20${id(1)}/Kickoff%20call%20${id(2)}.md).`);
		inner.file(`Work ${id(1)}/Kickoff call ${id(2)}.md`, `# Kickoff call\n\nDecided the scope.\n\n![](Kickoff%20call%20${id(2)}/whiteboard.png)\n\n[brief.pdf](Kickoff%20call%20${id(2)}/brief.pdf)\n\nBack to [Work](../Work%20${id(1)}.md)`);
		inner.file(`Work ${id(1)}/Kickoff call ${id(2)}/whiteboard.png`, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
		inner.file(`Work ${id(1)}/Kickoff call ${id(2)}/brief.pdf`, '%PDF-1.4');
		inner.file(`Work ${id(1)}/Tasks ${id(3)}.csv`, 'Name,Status,Due\nShip,Done,"November 9, 2026"\nPlan,Todo,\nTest,Done,');
		inner.file(`Work ${id(1)}/Tasks ${id(3)}/Ship ${id(4)}.md`, '# Ship\n\nStatus: Done\nDue: November 9, 2026\n\nRelease notes.');
		const outer = new JSZip();
		outer.file('Export-part-1.zip', await inner.generateAsync({ type: 'nodebuffer' }));
		const zipPath = join(tmpdir(), `kurumi-notion-${Date.now()}.zip`);
		writeFileSync(zipPath, await outer.generateAsync({ type: 'nodebuffer' }));

		await page.goto(`${BASE}/settings/data`, { waitUntil: 'load' });
		const input = await page.waitForSelector('input[aria-label="Notion export"]');
		await input.uploadFile(zipPath);
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('Imported 5 pages, 1 database and 2 files'), { timeout: 15_000 });
		rmSync(zipPath, { force: true });

		const notes = await db(page, `
			let ms; db.memoryObjects.subscribe((v) => (ms = v))();
			let fs; db.folders.subscribe((v) => (fs = v))();
			return { notes: ms.map((m) => ({ title: m.title, body: m.bodyMarkdown, folder: fs.find((f) => f.id === m.folderId)?.name ?? null })), folders: fs.map((f) => f.name) };
		`);
		const work = notes.notes.find((n) => n.title === 'Work');
		const kickoff = notes.notes.find((n) => n.title === 'Kickoff call');
		assert.equal(work.folder, null);
		assert.equal(kickoff.folder, 'Work');
		assert.deepEqual(notes.folders.sort(), ['Tasks', 'Work']);
		// The database: typed properties, values on the row pages, Notion's
		// property lines gone from the body
		const tasks = await db(page, `
			let vs; db.databaseViews.subscribe((v) => (vs = v))();
			let ms; db.memoryObjects.subscribe((v) => (ms = v))();
			const view = vs[0];
			const rows = ms.filter((m) => m.folderId === view.folderId).sort((a, b) => a.title.localeCompare(b.title));
			return { props: view.properties.map((p) => p.label + ':' + p.type), rows: rows.map((r) => [r.title, r.customProps, r.bodyMarkdown]) };
		`);
		assert.deepEqual(tasks.props, ['Status:select', 'Due:date']);
		assert.deepEqual(tasks.rows, [
			['Plan', { status: 'Todo' }, ''],
			['Ship', { status: 'Done', due: '2026-11-09' }, 'Release notes.'],
			['Test', { status: 'Done' }, '']
		]);
		assert.match(work.body, /See \[\[Kickoff call\]\]/);
		assert.match(kickoff.body, /!\[\]\(blob:[0-9A-Za-z]+\)/);
		assert.match(kickoff.body, /\[brief\.pdf\]\(blob:[0-9A-Za-z]+\)/);
		assert.match(kickoff.body, /Back to \[\[Work\]\]/);
		assert.doesNotMatch(kickoff.body, /^# Kickoff/);
		assert.deepEqual(errors, []);
	},

	async 'welcome: explore the example vault'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('Welcome to Kurumi'));
		await clickText(page, 'main button', 'explore an example');
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Start here', { timeout: 15_000 });
		const counts = await db(page, `
			let v; db.vaults.subscribe((x) => (v = x))();
			let cur; db.currentVaultId.subscribe((x) => (cur = x))();
			let ms; db.memoryObjects.subscribe((x) => (ms = x))();
			let ai; db.actionItems.subscribe((x) => (ai = x))();
			let ps; db.projects.subscribe((x) => (ps = x))();
			let ss; db.meetingSeries.subscribe((x) => (ss = x))();
			let ds; db.decisions.subscribe((x) => (ds = x))();
			let qs; db.questions.subscribe((x) => (qs = x))();
			return { vault: v.find((x) => x.id === cur).name, notes: ms.length, todos: ai.length, waiting: ai.filter((a) => a.assignee).length, projects: ps.map((p) => p.name), series: ss.map((s) => s.name), decisions: ds.length, questions: qs.length };
		`);
		assert.deepEqual(counts, { vault: 'Example', notes: 5, todos: 5, waiting: 2, projects: ['Falcon launch'], series: ['Falcon weekly'], decisions: 2, questions: 2 });
		// Its people are connected: an org chart from the first look
		const lines = await db(page, `let rs; db.relations.subscribe((x) => (rs = x))(); return rs.filter((r) => r.status === 'confirmed').map((r) => r.kind).sort();`);
		assert.deepEqual(lines, ['customer-of', 'member-of', 'other', 'reports-to', 'reports-to', 'works-with']);
		await page.goto(`${BASE}/#/people/chart`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="org-tree"] [data-person="Maya Chen"]');
		assert.deepEqual(await page.$$eval('[data-testid="org-tree"] [data-person]', (cs) => cs.map((c) => c.dataset.person)), ['Maya Chen', 'Ana Ruiz', 'Sam Okafor']);
		// The project page pulls it together
		await page.goto(`${BASE}/projects`, { waitUntil: 'load' });
		await page.waitForFunction(() => [...document.querySelectorAll('main a')].some((a) => a.textContent.includes('Falcon launch')), { timeout: 10_000 });
		await clickText(page, 'main a', 'Falcon launch');
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('Which SSO vendor fits our budget?'), { timeout: 10_000 });
		// Asking again switches to it instead of making a second one
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('aside');
		const vaultsAfter = await db(page, `let v; db.vaults.subscribe((x) => (v = x))(); return v.filter((x) => x.name === 'Example').length;`);
		assert.equal(vaultsAfter, 1);
		assert.deepEqual(errors, []);
	},

	async 'home example: a trip, the household and a book, with templates of their own'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/#/settings/about`, { waitUntil: 'load' });
		await page.waitForSelector('[data-home-example]');
		await page.$eval('[data-home-example]', (b) => b.click());
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Start here', { timeout: 15_000 });
		const made = await db(page, `
			let v; db.vaults.subscribe((x) => (v = x))();
			let cur; db.currentVaultId.subscribe((x) => (cur = x))();
			let ms; db.memoryObjects.subscribe((x) => (ms = x))();
			let ts; db.templates.subscribe((x) => (ts = x))();
			let ps; db.projects.subscribe((x) => (ps = x))();
			let rs; db.relations.subscribe((x) => (rs = x))();
			let ai; db.actionItems.subscribe((x) => (ai = x))();
			return { vault: v.find((x) => x.id === cur).name, notes: ms.map((m) => m.title).sort(), templates: ts.map((t) => t.name).sort(), projects: ps.map((p) => p.name), relations: rs.length, waiting: ai.filter((a) => a.assignee).map((a) => a.text) };
		`);
		assert.deepEqual(made, {
			vault: 'Example: Home',
			notes: ['Boiler and heating', 'Electricity contract', 'Lisbon in May', 'Packing list', 'Sintra day trip', 'Start here', 'Thinking in Systems'],
			templates: ['Book notes', 'Household record', 'Recipe', 'Trip plan'],
			projects: ['Lisbon in May'],
			relations: 5,
			waiting: ['Train tickets to Sintra']
		});
		// A word of one's own reads as written, from the page of the person it starts at
		await page.goto(`${BASE}/#/people/Carla%20Alvarez`, { waitUntil: 'load' });
		await page.waitForSelector('[data-connection="Noor Haddad"]');
		const groups = await page.$$eval('[data-testid="connections"] .group', (gs) => gs.map((g) => g.querySelector('dt').textContent.trim() + ': ' + [...g.querySelectorAll('[data-connection]')].map((c) => c.dataset.connection).join(',')));
		assert.deepEqual(groups.sort(), ['Supplied by: Becker Heating', 'landlady of: Noor Haddad']);
		// The book's toggles are cards
		await page.goto(`${BASE}/#/study`, { waitUntil: 'load' });
		await page.waitForFunction(() => /Study 3 cards/.test(document.querySelector('[data-testid="study-start"]')?.textContent ?? ''), { timeout: 15_000 });
		// It doesn't count as the person's own notes: no first steps ticked, and asking again makes no second one
		await page.goto(`${BASE}/#/settings/about`, { waitUntil: 'load' });
		await page.waitForSelector('[data-home-example]');
		await page.$eval('[data-home-example]', (b) => b.click());
		await sleep(800);
		assert.equal(await db(page, `let v; db.vaults.subscribe((x) => (v = x))(); return v.filter((x) => x.name === 'Example: Home').length;`), 1);
		assert.deepEqual(errors, []);
	},

	async 'undo: a folder deleted from its menu asks first, and every move in the tree can be taken back'(browser) {
		const { page, errors } = await freshPage(browser);
		const ids = await db(page, `
			const projects = db.addFolder('Projects');
			const archive = db.addFolder('Archive');
			const plan = db.addMemoryObject('Plan', 'The plan.');
			db.moveMemoryObjectToFolder(plan.id, projects.id);
			return { projects: projects.id, archive: archive.id, plan: plan.id };
		`);
		await page.goto(`${BASE}/#/`, { waitUntil: 'load' });
		await page.waitForSelector('aside .folder-row');
		const state = () => db(page, `
			let fs, ms; db.folders.subscribe((v) => (fs = v))(); db.memoryObjects.subscribe((v) => (ms = v))();
			return { folders: fs.filter((f) => !f.deletedAt).map((f) => f.name + (f.parentId ? ' in ' + fs.find((x) => x.id === f.parentId).name : '')).sort(), plan: fs.find((f) => f.id === ms.find((m) => m.id === arg.plan)?.folderId)?.name ?? null };
		`, ids);
		const folderRow = (name) => page.evaluateHandle((name) => [...document.querySelectorAll('aside .folder-row')].find((r) => r.textContent.includes(name)), name);
		const menu = async (row, item) => {
			await row.click({ button: 'right' });
			await page.waitForSelector('.k-menu .k-menu-item');
			await clickOnTop(page, '.k-menu .k-menu-item', item);
		};

		// Delete from the right-click menu: nothing happens until it is confirmed, and Cancel leaves it
		await menu(await folderRow('Projects'), 'Delete');
		await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Cancel'));
		assert.deepEqual((await state()).folders, ['Archive', 'Projects']);
		await clickOnTop(page, 'button', 'Cancel');
		await sleep(300);
		assert.deepEqual((await state()).folders, ['Archive', 'Projects']);
		// Confirmed, it goes; one undo brings the folder back with its note inside
		await menu(await folderRow('Projects'), 'Delete');
		await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Cancel'));
		await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Delete').at(-1).click());
		assert.deepEqual((await settled(state, (s) => s.folders.length === 1)).folders, ['Archive']);
		await press(page, MOD, 'z');
		assert.deepEqual(await settled(state, (s) => s.folders.length === 2 && s.plan === 'Projects'), { folders: ['Archive', 'Projects'], plan: 'Projects' });

		// A note moved out of its folder from the menu: undo puts it back
		if (!(await page.$('aside [data-tree-note]'))) await (await folderRow('Projects')).click();
		await page.waitForSelector('aside [data-tree-note]');
		await sleep(500);
		const noteRow = await page.evaluateHandle(() => [...document.querySelectorAll('aside [data-tree-note]')].find((r) => r.textContent.includes('Plan')));
		await menu(noteRow, 'Move to Root');
		assert.equal((await settled(state, (s) => s.plan === null)).plan, null);
		await press(page, MOD, 'z');
		assert.equal((await settled(state, (s) => s.plan === 'Projects')).plan, 'Projects');

		// A folder dragged into another: undo takes it out again
		const from = await (await folderRow('Archive')).boundingBox();
		const to = await (await folderRow('Projects')).boundingBox();
		await page.mouse.move(from.x + 40, from.y + from.height / 2);
		await page.mouse.down();
		await page.mouse.move(from.x + 44, from.y + from.height / 2 + 4, { steps: 3 });
		await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 8 });
		await sleep(200);
		await page.mouse.up();
		const dragged = await settled(state, (s) => s.folders.includes('Archive in Projects'), 4000);
		if (dragged.folders.includes('Archive in Projects')) {
			await press(page, MOD, 'z');
			assert.deepEqual((await settled(state, (s) => !s.folders.includes('Archive in Projects'))).folders, ['Archive', 'Projects']);
		} else {
			// The pointer can't drag in this browser: the same move through the store's own path is covered by the unit of work above
			console.log('    (folder drag not performed by the test browser; skipped)');
		}
		assert.deepEqual(errors, []);
	},

	async 'people: connections make a reporting line, an org chart and a network'(browser) {
		const { page, errors } = await freshPage(browser);
		// Two notes that mention Ada and Zoe together: a connection nobody wrote down
		await db(page, `
			db.addMemoryObject('Kickoff', 'With @Ada and @Zoe about the launch.');
			db.addMemoryObject('Follow-up', '@Zoe and @Ada again, and @Dev once.');
		`);
		const connect = async (name, kind, other, label) => {
			await page.goto(`${BASE}/#/people/${name}`, { waitUntil: 'load' });
			await page.waitForSelector('[data-add-connection]');
			// Not a click at coordinates: the buttons beside it shift as the page fills in
			await page.$eval('[data-add-connection]', (b) => b.click());
			await page.waitForSelector('[data-connection-name]');
			await page.select('[data-connection-kind]', kind);
			if (label) {
				await page.waitForSelector('[data-connection-label]');
				await page.type('[data-connection-label]', label);
			}
			await page.type('[data-connection-name]', other);
			await page.keyboard.press('Enter');
		};
		const has = (name) => page.waitForFunction((name) => !!document.querySelector(`[data-connection="${name}"]`), {}, name);
		// Dev is only a name in a note so far: connecting gives both people a profile
		await connect('Dev', 'reports-to', 'Ben');
		await has('Ben');
		await connect('Ben', 'reports-to', 'Ada');
		await has('Ada');
		// Said from the other end: Ada manages Cleo
		await connect('Ada', 'reports-to:back', 'Cleo');
		await has('Cleo');
		await connect('Dev', 'other', 'Eve', 'client');
		await has('Eve');
		const groups = await page.$$eval('[data-testid="connections"] .group', (gs) => gs.map((g) => g.querySelector('dt').textContent.trim() + ': ' + [...g.querySelectorAll('[data-connection]')].map((c) => c.dataset.connection).join(',')));
		assert.deepEqual(groups, ['Reports to: Ben', 'client: Eve']);
		assert.equal((await page.$eval('[data-testid="reporting-line"]', (p) => p.textContent)).replace(/\s+/g, ' ').trim(), 'Reporting line: Ada › Ben › Dev');
		// One record per relation, whichever end it was said from, with who said so
		const links = () =>
			db(
				page,
				`let ps; db.people.subscribe((v) => (ps = v))(); let es; db.entities.subscribe((v) => (es = v))(); let rs; db.relations.subscribe((v) => (rs = v))();
				const name = (ref) => (ref.type === 'person' ? ps : es).find((x) => x.id === ref.id)?.name;
				return rs.map((r) => name(r.from) + ' ' + r.kind + (r.label ? ':' + r.label : '') + ' ' + name(r.to) + ' [' + r.source + ',' + r.status + ']').sort();`
			);
		assert.deepEqual(await links(), ['Ben reports-to Ada [user,confirmed]', 'Cleo reports-to Ada [user,confirmed]', 'Dev other:client Eve [user,confirmed]', 'Dev reports-to Ben [user,confirmed]']);
		// A circle is refused
		await connect('Ada', 'reports-to', 'Dev');
		await page.waitForFunction(() => /would make a circle/.test(document.body.textContent));
		assert.equal((await links()).length, 4);
		// Removing a connection can be undone
		await page.goto(`${BASE}/#/people/Dev`, { waitUntil: 'load' });
		await has('Eve');
		await page.click('[data-connection="Eve"] button');
		await page.waitForFunction(() => !document.querySelector('[data-connection="Eve"]'));
		await page.waitForFunction(() => !!document.querySelector('.undo-toast'));
		await clickText(page, '.undo-toast button', 'Undo');
		await has('Eve');

		// The org chart: Ada on top, Ben and Cleo below, Dev under Ben and marked
		// Someone has one manager: a new one takes the old one's place
		await connect('Cleo', 'reports-to', 'Ben');
		await page.waitForFunction(() => /Reporting line: Ada › Ben › Cleo/.test(document.querySelector('[data-testid="reporting-line"]')?.textContent.replace(/\s+/g, ' ') ?? ''));
		assert.equal((await links()).filter((l) => l.startsWith('Cleo reports-to')).length, 1);
		await page.waitForFunction(() => !!document.querySelector('.undo-toast'));
		await clickText(page, '.undo-toast button', 'Undo');
		await settled(links, (ls) => ls.includes('Cleo reports-to Ada [user,confirmed]'));

		// A person and an organisation: said on the person, shown on the organisation's own page
		await connect('Dev', 'works-at', 'Acme');
		await has('Acme');
		await page.click('[data-connection="Acme"] a');
		await page.waitForSelector('[data-testid="entity-page"] [data-connection="Dev"]');
		assert.equal(await page.$eval('[data-testid="entity-page"] h1', (h) => h.textContent), 'Acme');
		assert.equal(await page.$eval('[data-testid="connections"] .group dt', (d) => d.textContent.trim()), 'Employs');
		await page.type('[data-entity-description]', 'Our largest customer.');
		await page.keyboard.press('Tab');
		// What an agent proposes waits for a yes, and counts for nothing until then
		await db(
			page,
			`const acme = db.refFor('organization', 'Acme'); const ada = db.refFor('person', 'Ada');
			db.addRelation({ from: acme, to: ada, kind: 'customer-of', source: 'agent', by: 'Claude Code', status: 'proposed' });`
		);
		await page.waitForSelector('[data-testid="proposed-connections"] [data-confirm-connection]');
		assert.match(await page.$eval('[data-testid="proposed-connections"]', (u) => u.textContent.replace(/\s+/g, ' ')), /Customer of Ada proposed by Claude Code/);
		assert.equal(await page.$('[data-connection="Ada"]'), null);
		await page.click('[data-confirm-connection]');
		await has('Ada');
		assert.match(await page.$eval('[data-connection="Ada"]', (c) => c.getAttribute('title')), /^Added by Claude Code on /);
		// The context pack: what the vault says about Acme, to read or hand to an AI
		await page.click('[data-open-pack]');
		await page.waitForSelector('[data-testid="context-pack"]');
		const pack = await page.$eval('[data-testid="context-pack"]', (p) => p.textContent);
		assert.match(pack, /^# Acme\n\nOrganisation · Our largest customer\./);
		assert.match(pack, /- Employs: Dev \(person\)/);
		assert.match(pack, /- Customer of: Ada \(person\) \(added by Claude Code\)/);
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('[data-testid="context-pack"]'));
		// References lists the organisation though no note names it, and opens its page
		await page.goto(`${BASE}/#/references?tab=organizations`, { waitUntil: 'load' });
		await page.waitForSelector('[data-ref="Acme"] [data-action="open"]');

		await page.goto(`${BASE}/#/people/Dev`, { waitUntil: 'load' });
		await has('Ben');
		await clickText(page, '[data-testid="connections"] a', 'Show in the chart');
		await page.waitForSelector('[data-testid="org-tree"] .card.focus');
		assert.equal(await page.$eval('.card.focus', (c) => c.dataset.person), 'Dev');
		const tree = await page.$eval('[data-testid="org-tree"] > ul > li', (top) => {
			const walk = (li) => ({ name: li.querySelector(':scope > .card').dataset.person, reports: [...li.querySelectorAll(':scope > ul > li')].map(walk) });
			return walk(top);
		});
		assert.deepEqual(tree, { name: 'Ada', reports: [{ name: 'Ben', reports: [{ name: 'Dev', reports: [] }] }, { name: 'Cleo', reports: [] }] });
		assert.match(await page.$eval('.unplaced summary', (s) => s.textContent), /1 person in no reporting line/);
		// Folding a branch
		await page.click('[data-person="Ben"] .fold');
		await page.waitForFunction(() => !document.querySelector('[data-person="Dev"]'));
		await page.click('[data-person="Ben"] .fold');
		await page.waitForSelector('[data-person="Dev"]');

		// The network: every connection as a link, and on request the people written about together
		await page.click('[data-view="network"]');
		await page.waitForSelector('[data-testid="people-network"][data-nodes="5"][data-links="4"] canvas');
		await page.click('[data-together]');
		await page.waitForSelector('[data-testid="people-network"][data-nodes="6"][data-links="5"]');
		// ...and organisations, projects and topics beside the people
		await page.click('[data-everything]');
		await page.waitForSelector('[data-testid="people-network"][data-nodes="7"][data-links="7"]');
		assert.match(await page.$eval('.legend', (l) => l.textContent), /Organization.*Works at.*Customer of/s);
		assert.match(await page.$eval('.legend', (l) => l.textContent), /Reports to.*Other.*In the same notes/s);
		assert.deepEqual(errors, []);
	},

	async 'connections suggested from a note: proposals in one list, confirmed or dismissed'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => localStorage.setItem('kurumi-openai-key', 'sk-test'));
		// Stand in for the model: it reads three relations out of the note, one of them for a project that doesn't exist
		const asked = [];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (!req.url().startsWith('https://api.openai.com/v1/chat/completions')) return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			const body = JSON.parse(req.postData());
			asked.push(body);
			const relations = [
				{ from: 'Dana Reyes', from_type: 'person', kind: 'works-at', to: 'Acme', to_type: 'organization', label: null },
				{ from: 'Sam Okafor', from_type: 'person', kind: 'reports-to', to: 'Dana Reyes', to_type: 'person', label: null },
				{ from: 'Acme', from_type: 'organization', kind: 'owns', to: 'Moonbase', to_type: 'project', label: null }
			];
			req.respond({ status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ relations }) } }] }) });
		});
		const added = await db(
			page,
			`const note = db.addMemoryObject('Kickoff', 'Dana Reyes is the CTO of Acme. Sam Okafor reports to her.');
			return [await db.proposeRelationsFor(note.id, note.bodyMarkdown), await db.proposeRelationsFor(note.id, note.bodyMarkdown)];`
		);
		// Two usable ones, and asking again proposes nothing twice
		assert.deepEqual(added, [2, 0]);
		assert.match(asked[0].messages[0].content, /Do NOT infer/);
		assert.equal(asked[0].messages[1].content, 'Dana Reyes is the CTO of Acme. Sam Okafor reports to her.');
		// The sidebar counts them with the reminders, and the list names the note they came from
		await page.goto(`${BASE}/#/proposals`, { waitUntil: 'load' });
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="proposed-overview"] [data-proposal]').length === 2);
		const rows = await page.$$eval('[data-proposal]', (ls) => ls.map((l) => l.querySelector('.what').textContent.replace(/\s+/g, ' ').trim()).sort());
		assert.deepEqual(rows, ['Dana Reyes works at Acme proposed by Kurumi, from a note, Kickoff', 'Sam Okafor reports to Dana Reyes proposed by Kurumi, from a note, Kickoff']);
		// Until confirmed it is no fact: the org chart is empty
		const facts = () => db(page, `let rs; db.relations.subscribe((v) => (rs = v))(); return rs.map((r) => r.kind + ':' + r.status + ':' + r.source).sort();`);
		assert.deepEqual(await facts(), ['reports-to:proposed:extracted', 'works-at:proposed:extracted']);
		await page.click('[data-proposal="Sam Okafor|reports-to|Dana Reyes"] [data-confirm-connection]');
		await page.waitForFunction(() => document.querySelectorAll('[data-proposal]').length === 1);
		await page.click('[data-proposal="Dana Reyes|works-at|Acme"] [data-dismiss-connection]');
		await page.waitForFunction(() => !document.querySelector('[data-testid="proposed-overview"]'));
		assert.deepEqual(await facts(), ['reports-to:confirmed:extracted']);
		await page.goto(`${BASE}/#/people/chart`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="org-tree"] [data-person="Sam Okafor"]');
		// Where it came from stays with it
		await page.goto(`${BASE}/#/people/Sam%20Okafor`, { waitUntil: 'load' });
		await page.waitForSelector('[data-connection="Dana Reyes"]');
		assert.match(await page.$eval('[data-connection="Dana Reyes"]', (c) => c.getAttribute('title')), /^Added by Kurumi, from a note on /);
		assert.deepEqual(errors, []);
	},

	async 'people: found in a long list, the way back from a page, and the org chart changed in place'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `
			const add = (name, company, title) => db.addPerson(name, { company, title });
			add('Ada Park', 'Acme', 'CEO'); add('Ben Ito', 'Acme', 'CFO'); add('Cleo Marsh', 'Acme', 'Design'); add('Dev Anand', 'Acme', 'Engineer');
			add('Eve Lund', 'Northwind', 'Sales'); add('Finn Roy', 'Northwind', 'Sales'); add('Gus Hale', '', ''); add('Jörg Müller', 'Contoso', 'CTO');
			db.addMemoryObject('Kickoff', 'With @Zoe and @Ada Park.');
		`);
		await page.goto(`${BASE}/#/references?tab=people`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="people-filter"]');
		const listed = () => page.$$eval('.items-list [data-ref]', (ls) => ls.map((l) => l.dataset.ref));
		assert.equal((await listed()).length, 9);
		// Text finds a name whatever its accents, a role or a company
		await page.type('[data-filter-text]', 'muller');
		await page.waitForFunction(() => document.querySelectorAll('.items-list [data-ref]').length === 1);
		assert.deepEqual(await listed(), ['Jörg Müller']);
		assert.equal(await page.$eval('[data-filter-count]', (c) => c.textContent), '1 of 9');
		await page.click('[data-filter-clear]');
		await page.waitForFunction(() => document.querySelectorAll('.items-list [data-ref]').length === 9);
		// Facets: a company, then only those without a profile
		await page.select('[data-filter-company]', 'Acme');
		await page.waitForFunction(() => document.querySelectorAll('.items-list [data-ref]').length === 4);
		await page.select('[data-filter-sort]', 'name');
		assert.deepEqual(await listed(), ['Ada Park', 'Ben Ito', 'Cleo Marsh', 'Dev Anand']);
		await page.type('[data-filter-text]', 'design');
		await page.waitForFunction(() => document.querySelectorAll('.items-list [data-ref]').length === 1);

		// Following a name, then back: the list is as it was left
		await page.click('.items-list [data-ref="Cleo Marsh"] a');
		await page.waitForFunction(() => document.querySelector('h1')?.textContent === '@Cleo Marsh');
		await page.waitForFunction(() => !document.querySelector('[data-history="back"]').disabled);
		await page.click('[data-history="back"]');
		await page.waitForSelector('[data-testid="people-filter"]');
		assert.deepEqual(await listed(), ['Cleo Marsh']);
		assert.equal(await page.$eval('[data-filter-company]', (sel) => sel.value), 'Acme');
		// ...and forward again
		await page.waitForFunction(() => !document.querySelector('[data-history="forward"]').disabled);
		await page.click('[data-history="forward"]');
		await page.waitForFunction(() => document.querySelector('h1')?.textContent === '@Cleo Marsh');
		await page.click('[data-history="back"]');
		await page.waitForSelector('[data-testid="people-filter"]');
		await page.click('[data-filter-clear]');
		await page.select('[data-filter-kind]', 'mentioned');
		await page.waitForFunction(() => document.querySelectorAll('.items-list [data-ref]').length === 1);
		assert.deepEqual(await listed(), ['Zoe']);

		// The org chart is put together on its own page: a line at a time
		await clickText(page, '.tab-actions a', 'Org chart');
		await page.waitForSelector('[data-testid="add-line"]');
		const line = async (who, whom) => {
			await page.$eval('[data-line-who]', (i) => (i.value = ''));
			await page.$eval('[data-line-whom]', (i) => (i.value = ''));
			await page.type('[data-line-who]', who);
			await page.type('[data-line-whom]', whom);
			await page.keyboard.press('Enter');
			await page.waitForFunction((who) => !!document.querySelector(`[data-testid="org-tree"] [data-person="${who}"]`), {}, who);
		};
		await line('Ben Ito', 'Ada Park');
		await line('Cleo Marsh', 'Ada Park');
		const tree = () =>
			page.$$eval('[data-testid="org-tree"] > ul > li', (tops) => {
				const walk = (li) => li.querySelector(':scope > .card').dataset.person + ([...li.querySelectorAll(':scope > ul > li')].length ? '(' + [...li.querySelectorAll(':scope > ul > li')].map(walk).join(',') + ')' : '');
				return tops.map(walk).join(' ');
			});
		assert.equal(await tree(), 'Ada Park(Ben Ito,Cleo Marsh)');
		// + on a card: the next name goes under it
		await page.$eval('[data-person="Ben Ito"] [data-add-under]', (b) => b.click());
		await page.waitForFunction(() => document.querySelector('[data-line-whom]').value === 'Ben Ito');
		await page.type('[data-line-who]', 'Dev Anand');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-person="Dev Anand"]');
		assert.equal(await tree(), 'Ada Park(Ben Ito(Dev Anand),Cleo Marsh)');
		// Dragging a card onto another moves the person, with those below them
		const drag = (from, to) =>
			page.evaluate(
				(from, to) => {
					const data = new DataTransfer();
					const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
					fire(document.querySelector(from), 'dragstart');
					fire(document.querySelector(to), 'dragover');
					fire(document.querySelector(to), 'drop');
					fire(document.querySelector(from), 'dragend');
				},
				from,
				to
			);
		await drag('[data-person="Ben Ito"]', '[data-person="Cleo Marsh"]');
		await settled(tree, (t) => t === 'Ada Park(Cleo Marsh(Ben Ito(Dev Anand)))');
		// Onto someone below oneself: a circle, refused
		await drag('[data-person="Cleo Marsh"]', '[data-person="Dev Anand"]');
		await page.waitForFunction(() => /would make a circle/.test(document.body.textContent));
		assert.equal(await tree(), 'Ada Park(Cleo Marsh(Ben Ito(Dev Anand)))');
		// Someone not in any line yet, dragged in from the list below
		await drag('[data-unplaced="Eve Lund"]', '[data-person="Ada Park"]');
		await settled(tree, (t) => t === 'Ada Park(Cleo Marsh(Ben Ito(Dev Anand)),Eve Lund)');
		// × takes someone out; one undo puts them back
		await page.$eval('[data-person="Eve Lund"] [data-detach]', (b) => b.click());
		await settled(tree, (t) => t === 'Ada Park(Cleo Marsh(Ben Ito(Dev Anand)))');
		await page.waitForFunction(() => !!document.querySelector('.undo-toast'));
		await clickText(page, '.undo-toast button', 'Undo');
		await settled(tree, (t) => t === 'Ada Park(Cleo Marsh(Ben Ito(Dev Anand)),Eve Lund)');
		// From a person's page and back, the chart is on the tab it was left on
		await page.click('[data-view="network"]');
		await page.waitForSelector('[data-testid="people-network"] canvas');
		await page.goto(`${BASE}/#/people/Ada%20Park`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="connections"]');
		await clickText(page, '[data-testid="connections"] a', 'Show in the chart');
		await page.waitForSelector('[data-testid="people-network"]');
		// References can now say who is in the chart and who isn't
		await page.goto(`${BASE}/#/references?tab=people`, { waitUntil: 'load' });
		await page.waitForSelector('[data-filter-chart]');
		await page.click('[data-filter-clear]').catch(() => {});
		await page.select('[data-filter-kind]', 'all');
		await page.select('[data-filter-chart]', 'placed');
		await page.waitForFunction(() => document.querySelectorAll('.items-list [data-ref]').length === 5);
		assert.deepEqual(errors, []);
	},

	async 'cards from elsewhere: pasted toggles and question-answer pairs, a picture in the question, and dictation into a note'(browser) {
		const { page, errors } = await freshPage(browser);
		// Speech to text by the remote provider here (the on-device model would be a download), and a microphone that hums
		await page.evaluate(() => {
			localStorage.setItem('kurumi-openai-key', 'sk-test');
			localStorage.setItem('kurumi-local-inference', JSON.stringify({ enabled: false }));
		});
		await page.evaluateOnNewDocument(() => {
			navigator.mediaDevices.getUserMedia = async () => {
				const audio = new AudioContext();
				const out = audio.createMediaStreamDestination();
				const tone = audio.createOscillator();
				tone.connect(out);
				tone.start();
				return out.stream;
			};
		});
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			const url = req.url();
			if (!url.startsWith('https://api.openai.com/v1/')) return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			if (url.includes('/audio/transcriptions')) return req.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ text: 'Cedric wants the report by Friday.' }) });
			return req.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ choices: [{ message: { content: '{}' } }] }) });
		});
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		await sleep(800);
		const paste = (data) =>
			page.evaluate((data) => {
				const dt = new DataTransfer();
				for (const [k, v] of Object.entries(data)) dt.setData(k, v);
				document.querySelector('main .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
			}, data);
		const toggles = () => page.$$eval('main .ProseMirror .kurumi-toggle-summary', (ts) => ts.map((t) => t.textContent));

		// What an assistant answers when asked for cards: <details> all on one line, inside a code block
		await newNote(page, 'Cards');
		await page.click('main .ProseMirror');
		await paste({ 'text/plain': 'Here are your cards:\n\n```html\n<details><summary>What is a <b>stock</b>?</summary>An accumulation, like water in a tub.</details>\n<details><summary>What is a flow?</summary>A rate of change.</details>\n```' });
		await settled(toggles, (ts) => ts.length === 2);
		assert.deepEqual(await toggles(), ['What is a stock?', 'What is a flow?']);
		await savedBody(page, 'Cards', /<details>\n<summary>What is a stock\?<\/summary>\n\nAn accumulation, like water in a tub\.\n\n<\/details>\n\n<details>\n<summary>What is a flow\?<\/summary>/);
		// The same from a rendered answer (HTML on the clipboard), and from plain question-answer pairs
		await page.keyboard.press('Enter');
		await paste({ 'text/plain': 'What is feedback? A loop.', 'text/html': '<p>One more:</p><details><summary>What is <strong>feedback</strong>?</summary><p>A loop that acts back on its cause.</p></details>' });
		await settled(toggles, (ts) => ts.length === 3);
		await page.keyboard.press('Enter');
		await paste({ 'text/plain': 'Q: What is a delay?\nA: The time between a cause and its effect.\n\nQ: What is a goal?\nA: What a balancing loop steers toward.' });
		await settled(toggles, (ts) => ts.length === 5);
		assert.deepEqual((await toggles()).slice(2), ['What is feedback?', 'What is a delay?', 'What is a goal?']);
		// A text that only mentions a question stays text
		await paste({ 'text/plain': 'Q: is this one card? Not on its own.' });
		await sleep(300);
		assert.equal((await toggles()).length, 5);

		// A picture pasted into a question is part of the question: shown under the title, and asked in Study
		await newNote(page, 'Pictures');
		await page.click('main .ProseMirror');
		await page.keyboard.type('/toggle');
		await page.keyboard.press('Enter');
		await page.waitForSelector('main .ProseMirror .kurumi-toggle-summary');
		await page.keyboard.type('What does this matrix show?');
		await page.evaluate(async () => {
			const c = document.createElement('canvas');
			c.width = 400;
			c.height = 300;
			c.getContext('2d').fillRect(0, 0, 400, 300);
			const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
			const dt = new DataTransfer();
			dt.items.add(new File([blob], 'matrix.png', { type: 'image/png' }));
			document.querySelector('main .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		});
		await page.waitForSelector('main .ProseMirror .kurumi-toggle-title-image img[src^="blob:http"]', { timeout: 15000 });
		// Not a picture block that fell out of the title
		assert.equal((await page.$$('main .ProseMirror .kurumi-toggle-content img:not(.ProseMirror-separator)')).length, 1);
		await page.keyboard.press('Enter');
		await page.keyboard.type('Features 7 to 9 move together.');
		await savedBody(page, 'Pictures', /<summary>What does this matrix show\? !\[matrix\]\(blob:[0-9A-Za-z]+\)<\/summary>\n\nFeatures 7 to 9 move together\./);
		// With the cursor elsewhere the picture's Markdown is out of sight in the title
		await page.waitForFunction(() => getComputedStyle(document.querySelector('main .ProseMirror .kurumi-toggle-title-source')).display === 'none');
		await page.goto(`${BASE}/#/study`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="study-start"]:not([disabled])', { timeout: 15000 });
		const decks = await page.$eval('.decks', (d) => d.textContent);
		assert.doesNotMatch(decks, /blob:/);
		await page.click('[data-deck="Pictures"] .go button.k-btn');
		await page.waitForSelector('[data-testid="study-front"] img[src^="blob:http"]', { timeout: 15000 });
		assert.match(await page.$eval('[data-testid="study-front"]', (f) => f.textContent), /What does this matrix show\?/);
		assert.equal(await page.$('[data-testid="study-back"]'), null);
		await page.keyboard.press('Escape');

		// /transcribe: a recorder opens in the note and starts; what was said lands at the cursor
		await newNote(page, 'Meeting with Cedric');
		await page.click('main .ProseMirror');
		await page.keyboard.type('Notes: ');
		await page.keyboard.type('/transcribe');
		await page.waitForFunction(() => [...document.querySelectorAll('.slash-menu [role="option"], .slash-command-menu button, [data-slash-item]')].length > 0 || !!document.querySelector('[class*="slash"]'));
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-testid="inline-dictation"][data-phase="recording"]');
		await page.waitForSelector('[data-testid="inline-dictation"] button[aria-label="Stop recording"]', { timeout: 10000 });
		await sleep(700);
		await page.click('[data-testid="inline-dictation"] button[aria-label="Stop recording"]');
		await page.waitForFunction(() => !document.querySelector('[data-testid="inline-dictation"]'), { timeout: 15000 });
		await savedBody(page, 'Meeting with Cedric', /^Notes: Cedric wants the report by Friday\.\s*$/);
		assert.deepEqual(errors, []);
	},

	async 'practice exams: PDFs become exercises, sorted by how often their type comes up, solved and repeated'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/#/study`, { waitUntil: 'load' });
		await page.waitForSelector('[data-open-exercises]');
		await page.click('[data-open-exercises]');
		await page.waitForSelector('[data-testid="exercises-page"] [data-exam-files]');
		// Two exams as real PDFs with text: one of two pages with three exercises, one with a single exercise
		await page.evaluate(() => {
			const pdf = (pages) => {
				const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
				for (const [i, lines] of pages.entries()) {
					const text = lines.map(([words, y]) => `BT /F1 14 Tf 72 ${y} Td (${words}) Tj ET`).join('\n');
					objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`);
					objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
				}
				let out = '%PDF-1.4\n';
				const offsets = objects.map((body, i) => {
					const at = out.length;
					out += `${i + 1} 0 obj\n${body}\nendobj\n`;
					return at;
				});
				const xref = out.length;
				out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
				return out;
			};
			const files = new DataTransfer();
			files.items.add(
				new File(
					[
						pdf([
							[['Analysis, Probepruefung 2025', 780], ['Aufgabe 1: Integrale (10 Punkte)', 700], ['Berechnen Sie das Integral.', 670], ['Aufgabe 2: Reihen', 400], ['Konvergiert die Reihe?', 370]],
							[['Aufgabe 3: Integrale', 760], ['Noch ein Integral.', 730]]
						])
					],
					'Analysis 2025.pdf',
					{ type: 'application/pdf' }
				)
			);
			files.items.add(new File([pdf([[['Aufgabe 1: Integrale', 700], ['Und noch eines.', 670]]])], 'Analysis 2024.pdf', { type: 'application/pdf' }));
			const input = document.querySelector('[data-exam-files]');
			input.files = files.files;
			input.dispatchEvent(new Event('change', { bubbles: true }));
		});
		await page.waitForFunction(() => document.querySelectorAll('[data-exam]').length === 2, { timeout: 30000 });
		// Integrals come up in both exams, series in one: integrals matter most
		await page.waitForFunction(() => [...document.querySelectorAll('[data-type]')].map((r) => r.dataset.type).join() === 'Integrale,Reihen');
		assert.match(await page.$eval('[data-type="Integrale"]', (r) => r.textContent), /in 2 of 2 exams/);
		assert.match(await page.$eval('[data-testid="exercises-start"]', (b) => b.textContent), /Solve 4 exercises/);
		// Each file is an attachment of a note in "Practice exams", so sync and export carry it
		const kept = await db(page, `
			let fs; db.folders.subscribe((v) => (fs = v))();
			let ns; db.memoryObjects.subscribe((v) => (ns = v))();
			const folder = fs.find((f) => f.name === 'Practice exams');
			return ns.filter((n) => n.folderId === folder?.id).map((n) => [n.title, n.bodyMarkdown.includes('.pdf](blob:')]).sort();
		`);
		assert.deepEqual(kept, [['Analysis 2024', true], ['Analysis 2025', true]]);

		// The exam's page: the marks found, one more drawn by hand, typed, and removed again
		await page.click('[data-exam="Analysis 2025.pdf"] a');
		await page.waitForSelector('[data-testid="exam-page"] .sheet[data-page="2"]');
		await page.waitForFunction(() => document.querySelectorAll('[data-mark]').length === 3);
		await page.waitForSelector('.sheet[data-page="1"] canvas');
		const first = await page.$eval('.sheet[data-page="1"] [data-mark="1"]', (m) => ({ top: parseFloat(m.style.top), height: parseFloat(m.style.height) }));
		assert.ok(first.top > 14 && first.top < 18 && first.height > 30 && first.height < 40, JSON.stringify(first));
		await page.$eval('.sheet[data-page="2"]', (el) => el.scrollIntoView({ block: 'center' }));
		await sleep(200);
		const sheet = await page.$eval('.sheet[data-page="2"]', (el) => {
			const r = el.getBoundingClientRect();
			return { x: r.left, y: r.top, w: r.width, h: r.height };
		});
		if ((await page.$eval('[data-marking]', (b) => b.getAttribute('aria-pressed'))) !== 'true') await page.click('[data-marking]');
		await page.mouse.move(sheet.x + sheet.w * 0.1, sheet.y + sheet.h * 0.5);
		await page.mouse.down();
		await page.mouse.move(sheet.x + sheet.w * 0.5, sheet.y + sheet.h * 0.6, { steps: 4 });
		await page.mouse.move(sheet.x + sheet.w * 0.9, sheet.y + sheet.h * 0.7, { steps: 4 });
		await page.mouse.up();
		await page.waitForFunction(() => document.querySelectorAll('[data-mark]').length === 4);
		await page.waitForSelector('[data-testid="exercise-panel"] [data-exercise-type]');
		assert.equal(await page.$eval('[data-exercise-label]', (i) => i.value), '4');
		await page.type('[data-exercise-type]', 'Beweise');
		await page.keyboard.press('Tab');
		const stored = () => db(page, `let xs; db.exercises.subscribe((v) => (xs = v))(); return xs.map((x) => ({ label: x.label, type: x.type, parts: x.parts.length, memory: x.memory ? x.memory.state : null, solution: !!x.solutionRef }));`);
		await settled(stored, (xs) => xs.some((x) => x.type === 'Beweise'));
		await page.click('[data-exercise-delete]');
		await page.waitForFunction(() => document.querySelectorAll('[data-mark]').length === 3);
		// A press on a mark picks it
		await page.mouse.click(sheet.x + sheet.w * 0.5, sheet.y + sheet.h * 0.3);
		await page.waitForFunction(() => document.querySelector('[data-exercise-label]')?.value === '3');

		// Solving: the most important type first, the types in turn
		await page.goto(`${BASE}/#/study/exercises`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="exercises-start"]:not([disabled])');
		await page.click('[data-testid="exercises-start"]');
		await page.waitForSelector('[data-exercise-picture][data-drawn="true"]', { timeout: 30000 });
		const name = () => page.$eval('[data-testid="exercise-name"]', (p) => p.textContent);
		assert.match(await name(), /^Integrale › Analysis 2025 · 1$/);
		const drawn = await page.$eval('[data-exercise-picture] canvas', (c) => ({ w: c.width, h: c.height }));
		assert.ok(drawn.w > 300 && drawn.h > 100 && drawn.h < drawn.w, JSON.stringify(drawn));
		// A photo of the solution, added on the way, is shown when it is time to look
		await page.evaluate((png) => {
			const files = new DataTransfer();
			files.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'solution.png', { type: 'image/png' }));
			const input = document.querySelector('[data-solution-file]');
			input.files = files.files;
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
		await settled(stored, (xs) => xs.some((x) => x.solution));
		await clickText(page, '[data-exercise-done]', 'Show solution');
		await page.waitForSelector('[data-testid="exercise-solution"] img');
		// Not solved: it comes back in this session, after the others
		await page.click('[data-grade="again"]');
		await page.waitForFunction(() => /Reihen › Analysis 2025 · 2/.test(document.querySelector('[data-testid="exercise-name"]')?.textContent ?? ''));
		for (const expected of [/Reihen › Analysis 2025 · 2/, /Integrale › Analysis 2025 · 3/, /Integrale › Analysis 2024 · 1/, /Integrale › Analysis 2025 · 1/]) {
			await page.waitForFunction((source) => new RegExp(source).test(document.querySelector('[data-testid="exercise-name"]')?.textContent ?? ''), {}, expected.source);
			await page.click('[data-exercise-done]');
			await page.waitForSelector('[data-grade="easy"]');
			await page.click('[data-grade="easy"]');
		}
		await page.waitForSelector('[data-testid="exercise-summary"]');
		assert.match(await page.$eval('[data-testid="exercise-summary"]', (s) => s.textContent), /5 exercises worked through ·\s+80% solved/);
		const after = await stored();
		assert.equal(after.length, 4);
		assert.ok(after.every((x) => x.memory !== null && x.memory !== 0), JSON.stringify(after));
		// The solution's photo is in the exam's note, where sync finds it
		const body = await db(page, `let ns; db.memoryObjects.subscribe((v) => (ns = v))(); return ns.find((n) => n.title === 'Analysis 2025').bodyMarkdown;`);
		assert.match(body, /!\[Solution 1\]\(blob:[0-9A-Za-z]+\)/);
		// Everything solved: nothing waits, and the reviews count toward the day
		await clickText(page, 'main button', 'Back to the exams');
		await page.waitForFunction(() => /Nothing to solve right now/.test(document.querySelector('[data-testid="exercises-start"]')?.textContent ?? ''));
		const days = await db(page, `let ds; db.studyDays.subscribe((v) => (ds = v))(); return ds.reduce((sum, d) => sum + d.reviews, 0);`);
		assert.equal(days, 5);
		assert.deepEqual(errors, []);
	},

	async 'flashcards lab: scheduled by FSRS, and a card from the old scheduler keeps what was learned'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => localStorage.setItem('kurumi-labs', '1'));
		// One new card, and one the old SM-2 scheduler passed three times: 15 days until its next review
		await db(page, `
			db.addFlashcard({ question: 'New question', answer: 'New answer' });
			const old = db.addFlashcard({ question: 'Old question', answer: 'Old answer' });
			for (let i = 0; i < 3; i++) db.gradeFlashcard(old.id, 4);
		`);
		// Sixteen days later, the old card is due. At noon, as the new card is due
		// again ten minutes after its review, which late in the evening is tomorrow
		const then = new Date();
		then.setDate(then.getDate() + 16);
		then.setHours(12, 0, 0, 0);
		const SHIFT = then.getTime() - Date.now();
		await page.evaluateOnNewDocument((shift) => {
			const Real = Date;
			class Later extends Real {
				constructor(...args) {
					if (args.length === 0) super(Real.now() + shift);
					else super(...args);
				}
				static now() {
					return Real.now() + shift;
				}
			}
			window.Date = Later;
		}, SHIFT);
		const ids = { today: [then.getFullYear(), String(then.getMonth() + 1).padStart(2, '0'), String(then.getDate()).padStart(2, '0')].join('-') };
		await page.goto(`${BASE}/#/flashcards`, { waitUntil: 'load' });
		await page.reload({ waitUntil: 'load' }); // a new document, so the later clock applies
		await page.waitForFunction(() => [...document.querySelectorAll('main button')].some((b) => /Review 2/.test(b.textContent)));
		await clickText(page, 'main button', 'Review 2');
		const cards = () => db(page, `let cs; db.flashcards.subscribe((v) => (cs = v))(); return Object.fromEntries(cs.map((c) => [c.question, { next: c.nextReview, interval: c.interval, fsrs: c.fsrs ? { state: c.fsrs.state, stability: c.fsrs.stability } : null }]));`);
		// Both answered Good
		for (let i = 0; i < 2; i++) {
			await clickText(page, 'main button', 'Show answer');
			await clickText(page, 'main .grade-btn', 'Good');
			await sleep(300);
		}
		const after = await settled(cards, (c) => c['New question'].fsrs && c['Old question'].fsrs);
		// The new card is in its first learning step: due again today
		assert.equal(after['New question'].next, ids.today, JSON.stringify(after));
		// The old one comes back later than the fifteen days it had under SM-2, not after a day
		assert.ok(after['Old question'].interval > 15, JSON.stringify(after));
		assert.ok(after['Old question'].next > ids.today);
		assert.equal(after['Old question'].fsrs.state, 2);
		assert.deepEqual(errors, []);
	},

	async 'leaving a block: a line below is one key away, also at the end of a note'(browser) {
		// A note that ends in each kind of block: there is no line below it until one is asked for
		const open = async (md) => {
			const { page, errors } = await freshPage(browser);
			const id = await db(page, `return db.addMemoryObject('Blocks', arg).id;`, `Intro\n\n${md}\n`);
			await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror');
			await sleep(400);
			const saved = async (ok) => (await settled(() => db(page, `return db.getMemoryObject(arg)?.bodyMarkdown ?? null;`, id), ok, 6000)) ?? '';
			return { page, errors, id, saved };
		};
		const COLUMNS = '::::columns\n:::column\nLeft text\n:::\n:::column\nRight text\n:::\n::::';
		// How far into the code block the caret is, or -1 when it is somewhere else
		const caretInCode = (page) => page.evaluate(() => {
			const code = document.querySelector('main .ProseMirror pre code');
			const { anchorNode, anchorOffset } = getSelection();
			if (!code?.contains(anchorNode)) return -1;
			const before = document.createRange();
			before.selectNodeContents(code);
			before.setEnd(anchorNode, anchorOffset);
			return before.toString().length;
		});
		const outside = (md) => /\n\nOUT\n*$/.test(md) && !/OUT\n+(:::|```|<\/details>)/.test(md);

		// Opening such a note changes nothing in it
		let note = await open(COLUMNS);
		await sleep(1500);
		assert.equal(await db(note.page, `return db.getMemoryObject(arg).bodyMarkdown;`, note.id), `Intro\n\n${COLUMNS}\n`);
		// ↓ from the last line of the last column
		await caretAfter(note.page, 'Right text');
		await note.page.keyboard.press('ArrowDown');
		await note.page.keyboard.type('OUT');
		assert.ok(outside(await note.saved((md) => md.includes('OUT'))), 'arrow down leaves the columns');
		assert.deepEqual(note.errors, []);

		// ⌘/Ctrl+Enter from the first column
		note = await open(COLUMNS);
		await caretAfter(note.page, 'Left text');
		await press(note.page, MOD, 'Enter');
		await note.page.keyboard.type('OUT');
		assert.ok(outside(await note.saved((md) => md.includes('OUT'))), 'mod+enter leaves the columns');

		// Enter on an empty last line of the last column; in the first column Enter just adds lines
		note = await open(COLUMNS);
		await caretAfter(note.page, 'Left text');
		await note.page.keyboard.press('Enter');
		await note.page.keyboard.press('Enter');
		await note.page.keyboard.type('STAYS');
		await caretAfter(note.page, 'Right text');
		await note.page.keyboard.press('Enter');
		await note.page.keyboard.press('Enter');
		await note.page.keyboard.type('OUT');
		const afterEnter = await note.saved((md) => md.includes('OUT'));
		assert.ok(outside(afterEnter), afterEnter);
		assert.match(afterEnter, /STAYS\n:::\n/, 'the first column keeps what was typed in it');
		assert.match(afterEnter, /Right text\n:::\n::::/, 'no empty line is left behind in the column');

		// A click below the last block
		note = await open('> [!info] Good to know\n> The body.');
		const below = await note.page.$eval('main .ProseMirror', (e) => ({ x: e.getBoundingClientRect().left + 80, y: e.lastElementChild.getBoundingClientRect().bottom + 24 }));
		await note.page.mouse.click(below.x, below.y);
		await note.page.keyboard.type('OUT');
		assert.match(await note.saved((md) => md.includes('OUT')), /> The body\.\n\nOUT\n*$/);

		// A code block: ↓ on its last line, and ⌘/Ctrl+Enter from its first
		for (const way of ['down', 'mod']) {
			note = await open('```js\nconst a = 1;\nconst b = 2;\n```');
			await note.page.click('main .ProseMirror pre');
			// To the very end of the code, whatever the click hit. The editor can put
			// its own caret back just after, so this counts once the caret has stayed
			const end = await note.page.evaluate(() => document.querySelector('main .ProseMirror pre code').textContent.length);
			const placed = await settled(async () => {
				await note.page.evaluate(() => {
					const range = document.createRange();
					range.selectNodeContents(document.querySelector('main .ProseMirror pre code'));
					range.collapse(false);
					getSelection().removeAllRanges();
					getSelection().addRange(range);
				});
				await sleep(250);
				return caretInCode(note.page);
			}, (at) => at === end);
			assert.equal(placed, end, `${way}: the caret is at the end of the code`);
			if (way === 'down') await note.page.keyboard.press('ArrowDown');
			else {
				await note.page.keyboard.press('ArrowUp');
				const up = await settled(() => caretInCode(note.page), (at) => at !== end);
				assert.ok(up >= 0 && up <= 'const a = 1;'.length, `arrow up goes to the first line of the code, not to ${up}`);
				await press(note.page, MOD, 'Enter');
			}
			await note.page.keyboard.type('OUT');
			const code = await note.saved((md) => md.includes('OUT'));
			assert.match(code, /const b = 2;\n```\n\nOUT\n*$/, `${way}: ${code}`);
		}

		// A toggle keeps its own keys, and a block with text after it needs no new line
		note = await open('> Quote text\n\nAFTER');
		await caretAfter(note.page, 'Quote text');
		await note.page.keyboard.press('ArrowDown');
		await note.page.keyboard.type('X');
		assert.match(await note.saved((md) => md.includes('X')), /> Quote text\n\n(XAFTER|AFTERX|AFXTER|AFTXER|AXFTER|AFTEXR)\n*$/);
	},

	async 'sync server: claim, pair a second device, end-to-end encryption'(browser) {
		const SERVER = `http://localhost:${PORT + 7}`;
		const server = await startSyncServer(PORT + 7, BASE);
		let a, b;
		try {
			// Device A: the server's page → Connect Kurumi → paired and synced
			a = await freshPage(browser);
			await a.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			await a.page.click('#connect');
			await a.page.waitForFunction(() => location.hash.startsWith('#/settings/sync') && !location.hash.includes('pair='), { timeout: 15_000 });
			// Nothing on this device yet, so it connects without asking
			await waitDeviceDialog(a.page, 'This device now syncs with localhost');
			await closeDeviceDialog(a.page);
			assert.ok(server.bucket.objects.has('kurumi-config/tokens.json'));

			// A note and an attachment, then encryption on
			await db(a.page, `
				const { storeAttachment } = await import('/src/lib/attachments.ts');
				const file = await storeAttachment(new File(['%PDF budget sheet'], 'budget.pdf', { type: 'application/pdf' }));
				db.addMemoryObject('Secret plan', 'Falcon budget is 120k. ' + file.markdown);
			`);
			await a.page.type('input[aria-label="Sync passphrase"]', 'walnut-tree-42');
			await clickText(a.page, 'main button', 'Turn on');
			await a.page.waitForFunction(() => document.querySelector('main').innerText.includes('Encrypted. Use the same passphrase'), { timeout: 20_000 });
			const docBytes = server.bucket.objects.get('kurumi-doc.automerge').body;
			assert.equal(new TextDecoder().decode(docBytes.slice(0, 8)), 'KRMENC01');
			assert.ok(!Buffer.from(docBytes).includes('Falcon'), 'document uploaded in the clear');
			const blobObjects = [...server.bucket.objects].filter(([k]) => k.startsWith('kurumi-blobs/'));
			assert.ok(blobObjects.length >= 2, 'manifest and file uploaded');
			for (const [key, o] of blobObjects) assert.equal(new TextDecoder().decode(o.body.slice(0, 8)), 'KRMENC01', `${key} not sealed`);

			// Add a device: A's code and link
			await clickText(a.page, 'main button', 'Add a device');
			await a.page.waitForSelector('.device-dialog [data-testid="pairing-qr"]');
			const link = await a.page.$eval('.device-dialog input[aria-label="Pairing link"]', (i) => i.value);
			assert.match(link, /#\/settings\/sync\?pair=/);
			assert.match(await a.page.$eval('.device-dialog', (e) => e.innerText), /also ask for your sync passphrase/);
			// The code on screen really is that link: photograph it and read it back
			const scanned = await a.page.evaluate(async () => {
				const svg = document.querySelector('.device-dialog [data-testid="pairing-qr"]');
				const image = new Image();
				image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
				await image.decode();
				const canvas = document.createElement('canvas');
				canvas.width = canvas.height = 600;
				const ctx = canvas.getContext('2d');
				ctx.drawImage(image, 0, 0, 600, 600);
				const { readQrPixels } = await import('/src/lib/qr.ts');
				return readQrPixels(ctx.getImageData(0, 0, 600, 600));
			});
			assert.equal(scanned, link);
			await closeDeviceDialog(a.page);

			// Device B: opens the link, is asked for the passphrase
			b = await freshPage(browser);
			await b.page.goto(link, { waitUntil: 'load' });
			await waitDeviceDialog(b.page, 'Your notes are encrypted');
			await b.page.waitForFunction(() => !location.hash.includes('pair='));
			await b.page.type('.device-dialog input[aria-label="Sync passphrase"]', 'wrong-passphrase');
			await clickText(b.page, '.device-dialog button', 'Unlock');
			await waitDeviceDialog(b.page, "doesn't open the synced copy");
			await b.page.type('.device-dialog input[aria-label="Sync passphrase"]', 'walnut-tree-42');
			await clickText(b.page, '.device-dialog button', 'Unlock');
			await waitDeviceDialog(b.page, 'This device now syncs with localhost');
			assert.match(await b.page.$eval('.device-dialog', (e) => e.innerText), /1 note is here/);
			await closeDeviceDialog(b.page);
			const synced = await db(b.page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.find((m) => m.title === 'Secret plan')?.bodyMarkdown ?? null;`);
			assert.match(synced, /Falcon budget is 120k/);
			// The attachment came along and opens on B
			const blob = await b.page.evaluate(async (ref) => {
				const { getBlob } = await import('/src/lib/db/blob-store.ts');
				const stored = await getBlob(ref);
				return stored ? await stored.blob.text() : null;
			}, synced.match(/blob:[0-9A-Za-z]+/)[0]);
			assert.equal(blob, '%PDF budget sheet');
			// Turning it off on A switches every device: B's next sync stays readable
			await a.page.reload({ waitUntil: 'load' });
			await a.page.waitForFunction(() => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Turn off'), { timeout: 15_000 });
			await clickText(a.page, 'main button', 'Turn off');
			await a.page.waitForFunction(() => document.querySelector('main').innerText.includes('The synced copy is readable again'), { timeout: 20_000 });
			const syncB = await b.page.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync());
			assert.deepEqual(syncB, { success: true });
			const after = server.bucket.objects.get('kurumi-doc.automerge').body;
			assert.notEqual(new TextDecoder().decode(after.slice(0, 8)), 'KRMENC01', 'B sealed the copy again');
			// On again with a new passphrase: B (old key only) is asked for the new one
			await a.page.type('input[aria-label="Sync passphrase"]', 'second-walnut-77');
			await clickText(a.page, 'main button', 'Turn on');
			await a.page.waitForFunction(() => document.querySelector('main').innerText.includes('Encrypted. Use the same passphrase'), { timeout: 20_000 });
			const lockedB = await b.page.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync());
			assert.match(lockedB.error, /encrypted\. Enter its passphrase/);
			await b.page.reload({ waitUntil: 'load' });
			await b.page.waitForSelector('#sync-title', { timeout: 15_000 });
			await clickText(b.page, 'main button', 'Sync now');
			await b.page.waitForFunction(() => [...document.querySelectorAll('main button')].some((x) => x.textContent.trim() === 'Unlock'), { timeout: 20_000 });
			await b.page.type('input[aria-label="Sync passphrase"]', 'second-walnut-77');
			await clickText(b.page, 'main button', 'Unlock');
			await b.page.waitForFunction(() => document.querySelector('main').innerText.includes('Unlocked'), { timeout: 20_000 });
			// The server's page no longer offers to connect
			await b.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			assert.match(await b.page.$eval('body', (e) => e.innerText), /already|is connected/);
			assert.deepEqual([...a.errors, ...b.errors], []);
		} finally {
			await server.close();
		}
	},

	async 'optimize vault: fast format, nothing lost, undo'(browser) {
		const { page, errors } = await freshPage(browser);
		const snapshot = `
			const strip = (d) => JSON.parse(JSON.stringify(d), (k, v) => (k === 'epoch' || k === 'textFormat' || k === 'minAppVersion' ? undefined : v));
			const doc = JSON.parse(db.exportFullJSON());
			return { doc, optimized: db.isVaultOptimized() };
		`;
		await db(page, `
			const words = 'falcon budget roadmap hiring launch review customer contract design meeting'.split(' ');
			db.batchUpdates(() => {
				for (let i = 0; i < 300; i++) {
					const m = db.addMemoryObject('Note ' + i, Array.from({ length: 120 }, (_, k) => words[(i + k) % words.length]).join(' ') + ' @Sam Lee #draft');
					if (i % 50 === 0) db.updateMemoryObject(m.id, { transcript: 'spoken words ' + i, summaryLong: 'summary ' + i });
				}
			});
			const p = db.addProject('Falcon');
			db.addActionItem({ text: 'Ship it', dueDate: '2026-11-02', projectId: p.id });
			db.addDecision({ text: 'Go', projectId: p.id });
			db.addQuestion({ text: 'Budget?', projectId: p.id });
			db.addMeetingSeries({ name: 'Weekly', people: ['Sam Lee'], cadence: 'weekly' });
		`);
		await saved(page);
		const before = await db(page, snapshot);
		assert.equal(before.optimized, false);
		// Load time of the stored database, before
		const loadMs = () =>
			page.evaluate(async () => {
				const find = (f) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(f));
				const A = await import(find('@automerge_automerge') ?? find('automerge'));
				const db = await import(find('/src/lib/db/store.ts'));
				const bytes = db.getDocBinary();
				const t = performance.now();
				for (let i = 0; i < 3; i++) A.load(bytes);
				return (performance.now() - t) / 3;
			});
		const slow = await loadMs();

		await page.goto(`${BASE}/settings/offline`, { waitUntil: 'load' });
		await page.waitForFunction(() => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Optimize'), { timeout: 15_000 });
		await clickText(page, 'main button', 'Optimize');
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('Optimized:'), { timeout: 30_000 });
		const after = await db(page, snapshot);
		assert.equal(after.optimized, true);
		// Every record, every collection, every field: unchanged
		const records = (d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)));
		assert.deepEqual(records(after.doc), records(before.doc));
		const fast = await loadMs();
		assert.ok(fast < slow / 2, `load ${slow.toFixed(0)} ms → ${fast.toFixed(0)} ms`);

		// Reading, editing, searching, people and tag renames work on the new format
		const checks = await db(page, `
			let ms; db.memoryObjects.subscribe((v) => (ms = v))();
			const n7 = ms.find((m) => m.title === 'Note 7');
			const types = new Set(ms.flatMap((m) => [typeof m.bodyMarkdown, typeof (m.transcript ?? '')]));
			db.updateMemoryObject(n7.id, { bodyMarkdown: n7.bodyMarkdown + ' appended' });
			db.renameTag('draft', 'final');
			const sam = db.addPerson('Sam Lee');
			const samuel = db.addPerson('Samuel Lee');
			db.mergePeople(sam.id, samuel.id);
			db.memoryObjects.subscribe((v) => (ms = v))();
			const edited = ms.find((m) => m.title === 'Note 7').bodyMarkdown;
			const search = await import('/src/lib/search/index.ts');
			search.syncIndex?.();
			return { types: [...types], edited: edited.slice(-40), searchHits: search.search('appended').length };
		`);
		assert.deepEqual(checks.types, ['string']);
		assert.match(checks.edited, /@Samuel Lee #final appended$/);
		assert.ok(checks.searchHits >= 1, 'search misses optimized notes');

		// A reload reads the new format, and the note opens in the editor
		await saved(page);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		const id = await db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.find((m) => m.title === 'Note 7').id;`);
		await page.goto(`${BASE}/memory/${id}`, { waitUntil: 'load' });
		await page.waitForFunction(() => document.querySelector('main .ProseMirror')?.textContent.includes('appended'), { timeout: 15_000 });

		// Undo: back to the previous format, keeping the edit made since
		await page.goto(`${BASE}/settings/offline`, { waitUntil: 'load' });
		await page.waitForFunction(() => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Undo'), { timeout: 15_000 });
		await clickText(page, 'main button', 'Undo');
		await page.waitForFunction(() => document.querySelector('main').innerText.includes('Back to the previous format'), { timeout: 30_000 });
		const undone = await db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return { optimized: db.isVaultOptimized(), body: ms.find((m) => m.title === 'Note 7').bodyMarkdown.slice(-9), notes: ms.length };`);
		assert.deepEqual(undone, { optimized: false, body: ' appended', notes: 300 });
		assert.deepEqual(errors, []);
	},

	async 'first steps tick themselves off; the guide explains and acts'(browser) {
		const { page, errors } = await freshPage(browser);
		const steps = () =>
			page.$$eval('[data-testid="first-steps"] li', (items) => Object.fromEntries(items.map((li) => [li.dataset.step, li.dataset.done === 'true'])));
		// The welcome screen points at the guide
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await clickText(page, 'main a', 'two-minute guide');
		await page.waitForSelector('[data-testid="help-page"]');
		assert.deepEqual(await steps(), { note: false, link: false, tag: false, voice: false, search: false, devices: false });
		// A how-to opens, and its button does the thing
		await page.click('[data-guide="devices"] summary');
		assert.match(await page.$eval('[data-guide="devices"]', (e) => e.innerText), /scan the code/);
		await clickText(page, '[data-guide="devices"] button', 'Connect this device');
		await waitDeviceDialog(page, 'Or paste the link');
		await closeDeviceDialog(page);
		// A step's button starts it; doing things ticks them off
		await clickText(page, '[data-testid="first-steps"] button', 'New note');
		await page.waitForSelector('[aria-label="Note title"]');
		await db(page, `
			db.addMemoryObject('Plan', 'See [[Roadmap]] with @Sam #idea');
			db.addMemoryObject('Roadmap', 'q3');
		`);
		await press(page, MOD, 'k');
		await sleep(400);
		await page.keyboard.press('Escape');
		// Home shows the same list to a newcomer, and it can be put away
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="first-steps"]');
		assert.deepEqual(await steps(), { note: true, link: true, tag: true, voice: false, search: true, devices: false });
		assert.match(await page.$eval('[data-testid="first-steps"]', (e) => e.innerText), /4 of 6 done/);
		await page.click('[data-testid="first-steps"] button[aria-label="Hide first steps"]');
		await page.waitForFunction(() => !document.querySelector('[data-testid="first-steps"]'));
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await sleep(500);
		assert.equal(await page.$('[data-testid="first-steps"]'), null, 'came back after being hidden');
		// …and stays available under Guide in the sidebar
		await page.click('aside a[aria-label="Guide"]');
		await page.waitForSelector('[data-testid="help-page"] [data-testid="first-steps"]');
		assert.deepEqual(errors, []);
	},

	async 'sync server: no device left: a saved recovery link, the server\'s own page, or a key typed by hand'(browser) {
		const SERVER = `http://localhost:${PORT + 13}`;
		const server = await startSyncServer(PORT + 13, BASE);
		const titles = (page) => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => m.title);`);
		const back = async (page) => assert.ok((await settled(() => titles(page), (t) => t.includes('Kept safe'), 20_000)).includes('Kept safe'), 'the note is back');
		try {
			// The only device connects, writes a note and syncs it
			const a = await freshPage(browser);
			await a.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			await a.page.click('#connect');
			await waitDeviceDialog(a.page, 'This device now syncs with localhost');
			await closeDeviceDialog(a.page);
			await db(a.page, `db.addMemoryObject('Kept safe', 'Still on the server.');`);
			await clickText(a.page, 'main button', 'Sync now');
			const onServer = () => Buffer.from(server.bucket.objects.get('kurumi-doc.automerge')?.body ?? []).includes('Kept safe');
			assert.ok(await settled(onServer, (yes) => yes, 20_000), 'the note reached the server');

			// Settings says that this one device is the only way in, and makes a link to keep
			await a.page.waitForSelector('[data-testid="way-back-in"].exposed');
			assert.match(await a.page.$eval('[data-testid="way-back-in"]', (e) => e.innerText), /Only this device can let another one in/);
			await a.page.click('[data-create-recovery]');
			await a.page.waitForSelector('[data-recovery-link]');
			const recovery = await a.page.$eval('[data-recovery-link]', (i) => i.value);
			assert.match(recovery, /#\/settings\/sync\?pair=/);
			// It is listed (and removable) like a device, and the warning is gone
			await a.page.waitForFunction(() => document.querySelector('[data-testid="device-list"] ul').innerText.includes('Recovery link'));
			assert.equal(await a.page.$('[data-testid="way-back-in"].exposed'), null);
			await a.page.browserContext().close();

			// 1. That device is gone. A new one, with the saved link
			const b = await freshPage(browser);
			await b.page.goto(`${BASE}/`, { waitUntil: 'load' });
			await b.page.waitForSelector('[data-testid="home-page"]');
			await clickText(b.page, 'main button', 'Connect this device');
			await waitDeviceDialog(b.page, 'No device left that syncs?');
			await b.page.type('#pairing-paste', recovery);
			await clickText(b.page, '.device-dialog button', 'Connect');
			await waitDeviceDialog(b.page, 'This device now syncs with localhost');
			await back(b.page);
			assert.deepEqual(b.errors, []);
			await b.page.browserContext().close();

			// 2. No link saved either: the server's page says where to set a key, then takes it
			const c = await freshPage(browser);
			await c.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			assert.match(await c.page.$eval('details', (e) => e.textContent), /Variables and Secrets/);
			assert.equal(await c.page.$('#key'), null);
			server.env.SYNC_TOKEN = 'a-key-i-made-up';
			await c.page.reload({ waitUntil: 'load' });
			await c.page.type('#key', 'a-key-i-made-ip');
			await clickText(c.page, 'button', 'Connect Kurumi');
			await c.page.waitForFunction(() => document.getElementById('error').textContent.includes('That is not the key saved on this server'));
			await c.page.$eval('#key', (i) => (i.value = ''));
			await c.page.type('#key', ' a-key-i-made-up');
			await clickText(c.page, 'button', 'Connect Kurumi');
			await waitDeviceDialog(c.page, 'This device now syncs with localhost');
			await back(c.page);
			await c.page.browserContext().close();

			// 3. Or by hand in Kurumi: the address as people type it (no /sync, a stray space), first with a typo in the key
			const d = await freshPage(browser);
			await d.page.goto(`${BASE}/#/settings/sync`, { waitUntil: 'load' });
			await clickText(d.page, 'main summary', 'Enter a server address and token by hand');
			await d.page.type('#syncUrl', `${SERVER}/ `);
			await d.page.type('#syncToken', 'a-key-i-made-ip');
			await clickText(d.page, 'main button', 'Test connection');
			await d.page.waitForFunction(() => document.querySelector('main').innerText.includes('The server does not accept this token'));
			assert.equal(await d.page.$eval('#syncUrl', (i) => i.value), `${SERVER}/sync`);
			await d.page.click('#syncToken', { clickCount: 3 });
			await d.page.type('#syncToken', ' a-key-i-made-up ');
			await clickText(d.page, 'main button', 'Test connection');
			await d.page.waitForFunction(() => [...document.querySelectorAll('main .k-badge-success')].some((e) => e.textContent.includes('Connected')));
			await clickText(d.page, 'main button', 'Sync now');
			await back(d.page);
			// With the owner's key on the server the page no longer warns: that key is a way back in
			await d.page.waitForSelector('[data-testid="way-back-in"]');
			assert.equal(await d.page.$('[data-testid="way-back-in"].exposed'), null);

			// Check sync: every step in turn, and all of them pass
			const checked = async () => {
				await d.page.click('[data-check-sync]');
				await d.page.waitForSelector('[data-verdict]', { timeout: 30_000 });
				return {
					verdict: await d.page.$eval('[data-verdict]', (e) => e.dataset.verdict),
					steps: await d.page.$$eval('[data-step]', (els) => els.map((e) => `${e.dataset.step}:${e.dataset.status}`)),
					text: await d.page.$eval('[data-testid="sync-check"]', (e) => e.innerText)
				};
			};
			assert.deepEqual((await checked()).steps, ['setup:ok', 'online:ok', 'reach:ok', 'write:ok', 'open:ok', 'sync:ok']);
			assert.ok(server.bucket.objects.has('kurumi-blobs/kurumi-sync/check'), 'the test write is one small object under a fixed name');
			// The owner takes the key away again: the check stops at that step and says why, the rest isn't tried
			delete server.env.SYNC_TOKEN;
			const refused = await checked();
			assert.equal(refused.verdict, 'fail');
			assert.deepEqual(refused.steps, ['setup:ok', 'online:ok', 'reach:fail', 'write:skipped', 'open:skipped', 'sync:skipped']);
			assert.match(refused.text, /The server does not accept this token/);
			assert.match(refused.text, /Sync stops at: The storage answers and accepts this device/);
			// A server that is down: said as that, with the technical message beside it
			server.env.SYNC_TOKEN = 'a-key-i-made-up';
			await server.close();
			const down = await checked();
			assert.deepEqual(down.steps.slice(0, 3), ['setup:ok', 'online:ok', 'reach:fail']);
			assert.match(down.text, /could not be reached/);
			assert.match(down.text, /Technical detail: /);
		} finally {
			await server.close();
		}
	},

	async 'self-hosted server: the setup link connects, notes land in its folder, a second device joins'(browser) {
		const { startServer } = await import('../server/kurumi-server.mjs');
		const dataDir = mkdtempSync(join(tmpdir(), 'kurumi-e2e-server-'));
		const hosted = await startServer({ port: PORT + 10, dataDir, appUrl: BASE });
		const SERVER = `http://localhost:${hosted.port}`;
		try {
			const a = await freshPage(browser);
			// Without the link from the log there's nothing to click
			await a.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			assert.match(await a.page.$eval('body', (e) => e.innerText), /open the setup link/);
			assert.equal(await a.page.$eval('#connect', (b) => b.hidden), true);
			await a.page.goto(`${SERVER}/?code=${hosted.setupCode}`, { waitUntil: 'load' });
			await a.page.click('#connect');
			await waitDeviceDialog(a.page, 'This device now syncs with localhost');
			await closeDeviceDialog(a.page);
			await db(a.page, `db.addMemoryObject('Kept at home', 'on my own disk');`);
			assert.deepEqual(await a.page.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync()), { success: true });
			assert.ok(existsSync(join(dataDir, 'kurumi-doc.automerge')), 'no sync copy in the data folder');
			assert.ok(existsSync(join(dataDir, 'kurumi-blobs/kurumi-sync/head')), 'no head marker in the data folder');
			// A second device pairs with A's link and gets the note
			const link = await pairingLinkOf(a.page);
			const b = await freshPage(browser);
			await b.page.goto(link, { waitUntil: 'load' });
			await waitDeviceDialog(b.page, 'This device now syncs with localhost');
			assert.match(await b.page.$eval('.device-dialog', (e) => e.innerText), /1 note is here/);
			assert.deepEqual([...a.errors, ...b.errors], []);
		} finally {
			await new Promise((done) => hosted.server.close(done));
			rmSync(dataDir, { recursive: true, force: true });
		}
	},

	async 'phone and laptop: connect from inside the app, sync without a click'(browser) {
		const SERVER = `http://localhost:${PORT + 9}`;
		const server = await startSyncServer(PORT + 9, BASE);
		const titles = (page) => db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => m.title).sort();`);
		const hasNote = (page, title, timeout) =>
			page.waitForFunction((title) => document.querySelector('aside')?.innerText.includes(title), { timeout }, title);
		try {
			// The laptop: has notes already, then gets a server. A device with notes is asked first
			const laptop = await freshPage(browser);
			await newNote(laptop.page, 'Laptop note');
			await laptop.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			await laptop.page.click('#connect');
			await waitDeviceDialog(laptop.page, 'Sync this device with localhost');
			assert.ok(!server.bucket.objects.has('kurumi-doc.automerge'), 'synced before being confirmed');
			await clickText(laptop.page, '.device-dialog button', 'Sync with it');
			await waitDeviceDialog(laptop.page, 'This device now syncs with localhost');
			await closeDeviceDialog(laptop.page);
			const link = await pairingLinkOf(laptop.page);

			// The phone: a fresh install, connected from its welcome screen by pasting the link
			const phone = await freshPage(browser);
			await phone.page.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
			await phone.page.goto(`${BASE}/`, { waitUntil: 'load' });
			await phone.page.waitForSelector('[data-testid="home-page"]');
			await clickText(phone.page, 'main button', 'Connect this device');
			await waitDeviceDialog(phone.page, 'Or paste the link');
			await phone.page.type('#pairing-paste', 'https://example.org/not-a-pairing');
			await clickText(phone.page, '.device-dialog button', 'Connect');
			await waitDeviceDialog(phone.page, "isn't a pairing link");
			await phone.page.$eval('#pairing-paste', (i) => (i.value = ''));
			await phone.page.type('#pairing-paste', link);
			await clickText(phone.page, '.device-dialog button', 'Connect');
			await waitDeviceDialog(phone.page, 'This device now syncs with localhost');
			await clickText(phone.page, '.device-dialog button', 'Open my notes');
			assert.deepEqual(await titles(phone.page), ['Laptop note']);

			// A thought on the phone, put away at once: sent as the app is hidden,
			// and the open laptop picks it up by itself
			await db(phone.page, `db.addMemoryObject('Thought on the go', 'from the phone');`);
			await phone.page.evaluate(() => {
				Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
				document.dispatchEvent(new Event('visibilitychange'));
			});
			await hasNote(laptop.page, 'Thought on the go', 45_000);

			// The laptop answers; the phone gets it when it's opened again
			await db(laptop.page, `db.addMemoryObject('Reply from the desk', 'from the laptop');`);
			await laptop.page.waitForFunction(async () => !(await import('/src/lib/sync/index.ts')).hasUnsyncedChanges(), { timeout: 30_000 });
			await phone.page.reload({ waitUntil: 'load' });
			await phone.page.waitForSelector('aside', { timeout: 15_000 });
			await phone.page.waitForFunction(
				async () => {
					const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts'));
					if (!url) return false;
					const db = await import(url);
					let ms = [];
					db.memoryObjects.subscribe((v) => (ms = v))();
					return ms.some((m) => m.title === 'Reply from the desk');
				},
				{ timeout: 30_000 }
			);
			assert.deepEqual(await titles(phone.page), ['Laptop note', 'Reply from the desk', 'Thought on the go']);

			// Each device has a key of its own: the laptop lists both, and removes the phone
			await laptop.page.goto(`${BASE}/#/settings/sync`, { waitUntil: 'load' });
			await laptop.page.waitForSelector('[data-testid="device-list"] li');
			const listed = await settled(
				() => laptop.page.$$eval('[data-testid="device-list"] li', (items) => items.map((li) => li.innerText.replace(/\s+/g, ' ').trim())),
				(items) => items.length === 2 && items.every((t) => /·/.test(t))
			);
			assert.equal(listed.length, 2, `devices listed: ${JSON.stringify(listed)}; server says ${await laptop.page.evaluate(async () => JSON.stringify(await (await import('/src/lib/sync/server-devices.ts')).listServerDevices()))}`);
			assert.match(listed[0], /This device/);
			assert.ok(!/This device/.test(listed[1]));
			const syncOnPhone = () => phone.page.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync());
			assert.deepEqual(await syncOnPhone(), { success: true });
			await laptop.page.click('[data-testid="device-list"] li:nth-child(2) button[title="Remove this device"]');
			await clickText(laptop.page, '[data-testid="device-list"] li:nth-child(2) button', 'Remove');
			await laptop.page.waitForFunction(() => document.querySelectorAll('[data-testid="device-list"] li').length === 1);
			const refused = await syncOnPhone();
			assert.equal(refused.success, false);
			assert.equal(refused.error, "The server does not accept this device's key. It was removed from the devices that sync, or the key was mistyped. Connect this device again.");
			// …and the laptop still syncs; the phone keeps the notes it has
			assert.deepEqual(await laptop.page.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync()), { success: true });
			assert.equal((await titles(phone.page)).length, 3);
			assert.deepEqual([...laptop.errors, ...phone.errors], []);
		} finally {
			await server.close();
		}
	},

	async 'tables and embedded databases follow Kurumi\'s theme, not the system\'s'(browser) {
		// A dark system with Kurumi set to light: the editor's bundled theme
		// painted every other column black.
		const { page, errors } = await freshPage(browser);
		await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
		await page.evaluateOnNewDocument(() => localStorage.setItem('kurumi-theme', 'light'));
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		const id = await db(page, `return db.addMemoryObject('Ideas', '| Name | Stage | Owner |\\n|---|---|---|\\n| Falcon | Draft | Sam |\\n\\nText').id;`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror table td');
		const colours = (selector) =>
			page.$$eval(selector, (cells) => cells.map((cell) => getComputedStyle(cell).backgroundColor));
		const page_ = await page.$eval('main .ProseMirror', (e) => getComputedStyle(e).color);
		assert.notEqual(page_, 'rgb(255, 255, 255)', 'the note itself should be in the light theme');
		const clear = 'rgba(0, 0, 0, 0)';
		assert.deepEqual(await colours('main .ProseMirror table td'), [clear, clear, clear]);
		const headers = await colours('main .ProseMirror table th');
		assert.equal(new Set(headers).size, 1, `header cells differ: ${headers.join(' | ')}`);
		// An embedded database: no painted cells at all
		await page.click('main .ProseMirror p:last-of-type');
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/database');
		await sleep(600);
		await page.keyboard.press('Enter');
		await page.waitForSelector('.kurumi-database-preview .db-table th');
		assert.deepEqual([...new Set(await colours('.kurumi-database-preview .db-table :is(th, td)'))], [clear]);
		assert.deepEqual(errors, []);
	},

	async 'two devices that each have notes: neither loses any, and each stays in its own vault'(browser) {
		const SERVER = `http://localhost:${PORT + 11}`;
		const server = await startSyncServer(PORT + 11, BASE);
		const all = (page) =>
			db(page, `
				let ms, as, vs, cur;
				db.allMemoryObjects.subscribe((v) => (ms = v))();
				db.actionItems.subscribe((v) => (as = v))();
				db.vaults.subscribe((v) => (vs = v))();
				db.currentVaultId.subscribe((v) => (cur = v))();
				const doc = JSON.parse(db.exportFullJSON());
				return {
					notes: ms.filter((m) => !m.deletedAt).map((m) => m.title).sort(),
					todos: Object.values(doc.actionItems ?? {}).map((a) => a.text).sort(),
					vaults: vs.map((v) => v.name).sort(),
					showing: vs.find((v) => v.id === cur)?.name
				};
			`);
		const syncOn = (page) => page.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync());
		const seed = (page, who) =>
			db(page, `
				for (const n of [1, 2, 3]) db.addMemoryObject(arg + ' note ' + n, 'written on ' + arg);
				db.addActionItem({ text: arg + ' to-do' });
			`, who);
		try {
			// A: three notes and a to-do, then a server
			const a = await freshPage(browser);
			await a.page.goto(`${BASE}/`, { waitUntil: 'load' });
			await a.page.waitForSelector('[data-testid="home-page"]');
			await seed(a.page, 'A');
			await a.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			await a.page.click('#connect');
			await waitDeviceDialog(a.page, 'Sync this device with localhost');
			await clickText(a.page, '.device-dialog button', 'Sync with it');
			await waitDeviceDialog(a.page, 'This device now syncs with localhost');
			await closeDeviceDialog(a.page);
			const link = await pairingLinkOf(a.page);

			// B: used on its own too, with as many notes. Counting can't tell
			// which side a merge hid, and an earlier version lost one of them.
			const b = await freshPage(browser);
			await b.page.goto(`${BASE}/`, { waitUntil: 'load' });
			await b.page.waitForSelector('[data-testid="home-page"]');
			await seed(b.page, 'B');
			await b.page.goto(link, { waitUntil: 'load' });
			await waitDeviceDialog(b.page, 'Sync this device with localhost');
			await clickText(b.page, '.device-dialog button', 'Sync with it');
			await waitDeviceDialog(b.page, 'This device now syncs with localhost');
			await closeDeviceDialog(b.page);
			const both = ['A note 1', 'A note 2', 'A note 3', 'B note 1', 'B note 2', 'B note 3'];
			assert.deepEqual((await all(b.page)).notes, both);
			assert.deepEqual((await all(b.page)).todos, ['A to-do', 'B to-do']);
			assert.deepEqual(await syncOn(a.page), { success: true });
			assert.deepEqual((await all(a.page)).notes, both);
			assert.deepEqual((await all(a.page)).todos, ['A to-do', 'B to-do']);
			// What arrived by merging was never missing: nothing to announce
			assert.equal(await a.page.$('[data-testid="recovered-records"]'), null);
			assert.equal(await b.page.$('[data-testid="recovered-records"]'), null);

			// C: looked at the example vault first, wrote one note there, then joins
			const c = await freshPage(browser);
			await c.page.goto(`${BASE}/`, { waitUntil: 'load' });
			await c.page.waitForSelector('[data-testid="home-page"]');
			await clickText(c.page, 'main button', 'explore an example');
			await c.page.waitForSelector('[aria-label="Note title"]');
			const example = (await all(c.page)).notes;
			assert.ok(example.length > 3, 'the example vault has notes');
			await c.page.goto(link, { waitUntil: 'load' });
			await waitDeviceDialog(c.page, 'Sync this device with localhost');
			await clickText(c.page, '.device-dialog button', 'Sync with it');
			await waitDeviceDialog(c.page, 'This device now syncs with localhost');
			await closeDeviceDialog(c.page);
			const everything = [...both, ...example].sort();
			const onC = await all(c.page);
			assert.deepEqual(onC.notes, everything);
			assert.equal(onC.showing, 'Example');

			// A and B get the example vault as one more vault, and stay where they were
			for (const device of [a, b]) {
				assert.deepEqual(await syncOn(device.page), { success: true });
				const state = await all(device.page);
				assert.deepEqual(state.notes, everything);
				assert.deepEqual(state.vaults, ['Default', 'Example']);
				assert.equal(state.showing, 'Default', 'a sync moved this device into another vault');
			}
			// Still so after a restart, and after one more round
			await a.page.reload({ waitUntil: 'load' });
			await a.page.waitForSelector('aside');
			assert.deepEqual(await syncOn(c.page), { success: true });
			assert.deepEqual(await syncOn(a.page), { success: true });
			const later = await all(a.page);
			assert.equal(later.showing, 'Default');
			assert.deepEqual(later.notes, everything);
			assert.deepEqual((await all(c.page)).notes, everything);
			assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
		} finally {
			await server.close();
		}
	},

	async 'notes hidden by an earlier merge come back when the app starts'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.goto(`${BASE}/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await db(page, `for (const n of [1, 2, 3]) db.addMemoryObject('Mine ' + n, 'my own words');`);
		// The damage as 0.9.0 and earlier left it: this device's copy merged
		// with a copy that never synced with it (five starter notes), one
		// side's notes hidden, stored like that.
		const visibleBefore = await page.evaluate(async () => {
			const find = (f) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(f));
			const A = await import(find('@automerge_automerge') ?? find('automerge'));
			const db = await import(find('/src/lib/db/store.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const mine = A.load(db.getDocBinary());
			const plain = JSON.parse(JSON.stringify(mine));
			const template = Object.values(plain.memoryObjects)[0];
			plain.memoryObjects = Object.fromEntries(
				[1, 2, 3, 4, 5].map((n) => [`starter-${n}`, { ...template, id: `starter-${n}`, title: `Starter ${n}` }])
			);
			const starter = A.from(plain);
			const damaged = A.merge(A.clone(mine), starter);
			await kv.set('kurumi-doc', A.save(damaged));
			await kv.del('kurumi-doc-changes');
			return Object.values(damaged.memoryObjects).map((m) => String(m.title)).sort();
		});
		assert.ok(visibleBefore.length === 3 || visibleBefore.length === 5, `one side should be hidden, saw ${visibleBefore.length}`);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="recovered-records"]', { timeout: 15_000 });
		const titles = () => db(page, `let ms; db.allMemoryObjects.subscribe((v) => (ms = v))(); return ms.map((m) => m.title).sort();`);
		const everything = ['Mine 1', 'Mine 2', 'Mine 3', 'Starter 1', 'Starter 2', 'Starter 3', 'Starter 4', 'Starter 5'];
		assert.deepEqual(await titles(), everything);
		const said = await page.$eval('[data-testid="recovered-records"]', (e) => e.innerText);
		assert.match(said, visibleBefore.length === 3 ? /brought back 5 notes/ : /brought back 3 notes/);
		await clickText(page, '[data-testid="recovered-records"] button', 'OK');
		// Once: a note deleted for good afterwards doesn't return at the next start
		await db(page, `
			let ms; db.allMemoryObjects.subscribe((v) => (ms = v))();
			for (const m of ms.filter((m) => m.title === 'Starter 1' || m.title === 'Mine 1')) { db.deleteMemoryObject(m.id); db.permanentlyDeleteMemoryObject(m.id); }
		`);
		await sleep(1500);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		await sleep(800);
		assert.deepEqual(await titles(), everything.filter((t) => t !== 'Starter 1' && t !== 'Mine 1'));
		assert.equal(await page.$('[data-testid="recovered-records"]'), null);
		assert.deepEqual(errors, []);
	},

	async 'sync across an optimize: other devices adopt the new format'(browser) {
		const SERVER = `http://localhost:${PORT + 8}`;
		const server = await startSyncServer(PORT + 8, BASE);
		try {
			const pair = async () => {
				const device = await freshPage(browser);
				return device;
			};
			// A claims the server; B joins with A's link; both have the notes
			const a = await pair();
			await a.page.goto(`${SERVER}/`, { waitUntil: 'load' });
			await a.page.click('#connect');
			await waitDeviceDialog(a.page, 'This device now syncs with localhost');
			await closeDeviceDialog(a.page);
			await db(a.page, `db.addMemoryObject('Shared', 'from A'); db.addMemoryObject('Edited later', 'v1');`);
			const syncOn = (p) => p.evaluate(async () => (await import('/src/lib/sync/index.ts')).sync());
			assert.deepEqual(await syncOn(a.page), { success: true });
			const link = await pairingLinkOf(a.page);
			const b = await pair();
			await b.page.goto(link, { waitUntil: 'load' });
			await waitDeviceDialog(b.page, 'This device now syncs with localhost');
			await closeDeviceDialog(b.page);
			// Deliberate: B's own sync on joining runs before this one starts.
			await sleep(1500);
			assert.deepEqual(await syncOn(b.page), { success: true });

			// B edits offline-from-sync, A optimizes and syncs
			await db(b.page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); db.updateMemoryObject(ms.find((m) => m.title === 'Edited later').id, { bodyMarkdown: 'v2 from B' }); db.addMemoryObject('B only', 'new on B');`);
			await db(a.page, `await db.optimizeVault();`);
			assert.deepEqual(await syncOn(a.page), { success: true });
			// B syncs: adopts A's new history, keeps its own edits
			assert.deepEqual(await syncOn(b.page), { success: true });
			const onB = await db(b.page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return { optimized: db.isVaultOptimized(), notes: Object.fromEntries(ms.map((m) => [m.title, m.bodyMarkdown])) };`);
			assert.deepEqual(onB, { optimized: true, notes: { Shared: 'from A', 'Edited later': 'v2 from B', 'B only': 'new on B' } });
			// …and A gets them on its next sync, in the same history (a normal merge now)
			assert.deepEqual(await syncOn(a.page), { success: true });
			const onA = await db(a.page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return Object.fromEntries(ms.map((m) => [m.title, m.bodyMarkdown]));`);
			assert.deepEqual(onA, { Shared: 'from A', 'Edited later': 'v2 from B', 'B only': 'new on B' });

			// A copy saved by a newer Kurumi is refused, not mixed in
			await b.page.evaluate(async () => {
				const find = (f) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(f));
				const A = await import(find('@automerge_automerge') ?? find('automerge'));
				const db = await import(find('/src/lib/db/store.ts'));
				const newer = A.change(A.load(db.getDocBinary()), (d) => { d.minAppVersion = '99.0.0'; });
				window.__newer = A.save(newer);
			});
			const refused = await b.page.evaluate(async () => {
				const find = (f) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(f));
				const db = await import(find('/src/lib/db/store.ts'));
				try {
					await db.mergeDoc(window.__newer);
					return 'merged';
				} catch (err) {
					return err.message;
				}
			});
			assert.match(refused, /newer Kurumi\. Reload this device/);
			assert.deepEqual([...a.errors, ...b.errors], []);
		} finally {
			await server.close();
		}
	},

	async 'pasting formatted text keeps its markdown'(browser) {
		const { page, errors } = await freshPage(browser);
		const paste = (data) =>
			page.evaluate((data) => {
				const dt = new DataTransfer();
				for (const [k, v] of Object.entries(data)) dt.setData(k, v);
				document.querySelector('main .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
			}, data);
		// Rendered chat output (HTML), as copied from a ChatGPT window
		await newNote(page, 'From chat');
		await page.click('main .ProseMirror');
		await paste({
			'text/plain': 'Plan Name Role Ana Lead print("hi")',
			'text/html':
				'<h2>Plan</h2><p>A <strong>bold</strong> idea</p><ul><li><p>one</p></li><li><p>two</p></li></ul>' +
				'<div class="overflow-x-auto"><table><thead><tr><th>Name</th><th>Role</th></tr></thead><tbody><tr><td>Ana</td><td>Lead</td></tr></tbody></table></div>' +
				'<pre><div class="code-header"><span>python</span><button>Copy code</button></div><code class="language-python">print("hi")</code></pre>'
		});
		// Once the paste is saved, to its last block.
		const md = await savedBody(page, 'From chat', /print\("hi"\)/);
		assert.match(md, /## Plan/);
		assert.match(md, /A \*\*bold\*\* idea/);
		assert.match(md, /- one\n- two/);
		assert.match(md, /\| Name \| Role \|/);
		assert.match(md, /```python\nprint\("hi"\)\n```/);
		assert.doesNotMatch(md, /Copy code/);
		// Markdown source as plain text (ChatGPT's copy button, editors)
		await newNote(page, 'From markdown');
		await page.click('main .ProseMirror');
		await paste({ 'text/plain': '# Title\n\n- [ ] task\n\n> quote', 'text/html': '<div><span># Title</span></div>' });
		const md2 = await savedBody(page, 'From markdown', /> quote/);
		assert.match(md2, /^# Title/);
		assert.match(md2, /- \[ \] task/);
		assert.match(md2, /> quote/);

		// Formulas from a chat window: what is selected is the formula drawn twice ("A=πr12"), with its TeX attached
		const katex = (tex, shown, display = false) => {
			const inner = `<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"${display ? ' display="block"' : ''}><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base">${shown}</span></span></span>`;
			return display ? `<span class="katex-display">${inner}</span>` : inner;
		};
		await newNote(page, 'Formulas');
		await page.click('main .ProseMirror');
		await paste({
			'text/plain': 'The area is A=πr12A = \\pi r_1^2A=πr12 here.\nβ^=(XTX+λI)−1XTy',
			'text/html': `<p>The area is ${katex('A = \\pi r_1^2', 'A=πr12')} here.</p><p>${katex('\\hat\\beta = (X^TX + \\lambda I)^{-1}X^Ty', 'β^=(XTX+λI)−1XTy', true)}</p><p>Done.</p>`
		});
		const md3 = await savedBody(page, 'Formulas', /Done\./);
		assert.ok(md3.includes('The area is $A = \\pi r_1^2$ here.'), md3);
		assert.ok(md3.includes('$$\n\\hat\\beta = (X^TX + \\lambda I)^{-1}X^Ty\n$$'), md3);
		assert.ok(!md3.includes('πr12'), 'the drawn copy of the formula is not pasted as text');
		// …and they are drawn as formulas in the note
		await page.waitForFunction(() => document.querySelectorAll('main .ProseMirror .katex').length >= 2, { timeout: 15_000 });

		// The chat's Copy button: plain Markdown with TeX's own delimiters
		await newNote(page, 'Copied answer');
		await page.click('main .ProseMirror');
		await paste({ 'text/plain': 'Euler: \\( e^{i\\pi} + 1 = 0 \\) holds.\n\n\\[\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n\\]\n\nIn code it stays: `\\(x\\)`.' });
		const md4 = await savedBody(page, 'Copied answer', /In code/);
		assert.ok(md4.includes('Euler: $e^{i\\pi} + 1 = 0$ holds.'), md4);
		assert.ok(md4.includes('$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$'), md4);
		assert.ok(md4.includes('`\\(x\\)`'), md4);
		assert.deepEqual(errors, []);
	},

	async 'files and folders added to the sync folder are imported'(browser) {
		const { page, errors } = await freshPage(browser);
		const out = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const svc = await import(find('/src/lib/sync/service.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-import-' + Date.now(), { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
			const write = async (path, text) => {
				const parts = path.split('/');
				const name = parts.pop();
				let d = dir;
				for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
				const w = await (await d.getFileHandle(name, { create: true })).createWritable();
				await w.write(text);
				await w.close();
			};
			await svc.sync();
			await write('Inbox idea.md', 'Just a thought');
			await write('Client X/Kickoff.md', '---\ntitle: "Kickoff call"\ntags: [client]\n---\nAgenda');
			await dir.getDirectoryHandle('Empty Dir', { create: true });
			await svc.sync();
			await svc.sync(); // a second pass must not duplicate anything
			let all;
			db.allMemoryObjects.subscribe((v) => (all = v))();
			let vaultId;
			db.currentVaultId.subscribe((v) => (vaultId = v))();
			const folders = db.getVaultContents(vaultId).folders;
			const names = [];
			for await (const h of dir.values()) names.push(h.name);
			return {
				notes: all.map((m) => `${folders.find((f) => f.id === m.folderId)?.name ?? '/'}:${m.title}:${m.tags.join(',')}`).sort(),
				folders: folders.map((f) => f.name).sort(),
				rootEntries: names.sort()
			};
		});
		assert.deepEqual(out.notes, ['/:Inbox idea:', 'Client X:Kickoff call:client']);
		assert.deepEqual(out.folders, ['Client X', 'Empty Dir']);
		assert.ok(!out.rootEntries.includes('Inbox idea.md'), 'original file not replaced');
		assert.ok(out.rootEntries.includes('inbox-idea.md') && out.rootEntries.includes('client-x'), out.rootEntries.join(', '));
		assert.deepEqual(errors, []);
	},

	async 'local folder sync writes every vault (all-vaults layout)'(browser) {
		const { page, errors } = await freshPage(browser);
		const tree = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const svc = await import(find('/src/lib/sync/service.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			// The folder picker can't be automated; an origin-private folder
			// stands in for the user's directory.
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-sync-' + Date.now(), { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
			localStorage.setItem('kurumi-local-fs-all-vaults', '1');
			let defId;
			db.currentVaultId.subscribe((v) => (defId = v))();
			db.addMemoryObject('Home note', 'h');
			const work = db.addVault('Work');
			db.setCurrentVault(work.id);
			db.addMemoryObject('Roadmap', 'r', db.addFolder('Projects').id);
			db.setCurrentVault(defId);
			const result = await svc.sync();
			const walk = async (d, p = '') => {
				const out = [];
				for await (const h of d.values()) {
					if (h.kind === 'directory') out.push(...(await walk(h, p + h.name + '/')));
					else out.push(p + h.name);
				}
				return out.sort();
			};
			return { result, files: await walk(dir) };
		});
		assert.deepEqual(tree.result, { success: true });
		for (const f of ['kurumi-sync.bin', '.kurumi/vaults.json', 'default/home-note.md', 'work/projects/roadmap.md', 'work/.kurumi/metadata.json']) {
			assert.ok(tree.files.includes(f), `missing ${f} in ${tree.files.join(', ')}`);
		}
		assert.deepEqual(errors, []);
	},

	async 'a coding agent can add records, notes and files through the folder'(browser) {
		const { page, errors } = await freshPage(browser);
		const out = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const svc = await import(find('/src/lib/sync/service.ts'));
			const blobs = await import(find('/src/lib/db/blob-store.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-agent-' + Date.now(), { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');

			const items = () => { let v; db.actionItems.subscribe((x) => (v = x))(); return v; };
			const write = async (d, name, data) => {
				const w = await (await d.getFileHandle(name, { create: true })).createWritable();
				await w.write(data);
				await w.close();
			};
			const sync = async () => {
				// The sync guards are for automatic runs; a stamp after the last
				// sync needs the clock to have moved on.
				await new Promise((r) => setTimeout(r, 20));
				const res = await svc.sync();
				await new Promise((r) => setTimeout(r, 20));
				return res;
			};
			const first = await sync();
			const kurumi = await dir.getDirectoryHandle('.kurumi');
			const guide = await (await (await kurumi.getFileHandle('AGENTS.md')).getFile()).text();
			const claudeDir = await dir.getDirectoryHandle('.claude');
			const claudeText = await (await (await claudeDir.getFileHandle('CLAUDE.md')).getFile()).text();
			await write(claudeDir, 'CLAUDE.md', '# Mine\n\nKeep this.\n');
			const readMeta = async () => JSON.parse(await (await (await kurumi.getFileHandle('metadata.json')).getFile()).text());

			// What an agent following the guide does.
			const m = await readMeta();
			const now = Date.now();
			m.actionItems.agenttodo1 = { id: 'agenttodo1', text: 'From the agent', dueDate: '2030-01-02', vaultId: m.vault.id, createdAt: now, updatedAt: now };
			m.work.projects.push({ id: 'agentproj1', name: 'Agent project', vaultId: m.vault.id, createdAt: now, updatedAt: now });
			m.people.agentperson = { id: 'agentperson', name: 'Dana Reyes', vaultId: m.vault.id, created: now, modified: now };
			m.blobs['blob:agentblob1'] = { mimeType: 'image/png' };
			m.work.reminderProposals.push({ id: 'agentrem1', memoryObjectId: 'agentnote1', text: 'Follow up', suggestedDate: '2030-01-03', vaultId: m.vault.id, createdAt: now });
			m.work.draftProposals.push({ id: 'agentdraft1', memoryObjectId: 'agentnote1', subject: 'Hello', vaultId: m.vault.id, createdAt: now });
			m.work.templates.push({ id: 'agenttpl1', name: 'Agent template', content: '# {title}', vaultId: m.vault.id, created: now, modified: now });
			await write(kurumi, 'metadata.json', JSON.stringify(m));
			await write(await kurumi.getDirectoryHandle('blobs', { create: true }), 'agentblob1', new Uint8Array([137, 80, 78, 71]));
			await write(dir, 'agent-note.md', '---\nid: agentnote1\nname: "Agent note"\ntags: ["from-agent"]\n---\n![Photo](blob:agentblob1)\n');
			const second = await sync();

			const after = await readMeta();
			const stored = await blobs.getBlob('blob:agentblob1');
			const full = JSON.parse(db.exportFullJSON());
			const proposals = {
				reminder: full.reminderProposals.find((r) => r.id === 'agentrem1')?.status,
				draft: full.draftProposals.find((r) => r.id === 'agentdraft1')?.kind,
				template: full.templates.find((t) => t.id === 'agenttpl1')?.name
			};
			const note = db.getMemoryObject('agentnote1');
			const added = {
				todo: items().find((a) => a.id === 'agenttodo1'),
				fileTodoStatus: after.actionItems.agenttodo1?.status,
				fileProject: after.work.projects.map((p) => p.name),
				filePerson: after.people.agentperson?.name,
				blobMime: stored?.mimeType,
				fileBlobMime: after.blobs['blob:agentblob1']?.mimeType,
				blobKept: !!(await (await kurumi.getDirectoryHandle('blobs')).getFileHandle('agentblob1')),
				noteTitle: note?.title,
				noteTags: note?.tags
			};

			// Deleted in the app: the file still lists it, and it stays deleted.
			db.deleteActionItem('agenttodo1');
			const third = await sync();
			const deleted = {
				gone: !items().some((a) => a.id === 'agenttodo1'),
				goneFromFile: !(await readMeta()).actionItems.agenttodo1
			};

			// An edit with a fresh stamp applies; an agent marking a to-do done.
			const m2 = await readMeta();
			const later = Date.now();
			m2.actionItems.agenttodo2 = { id: 'agenttodo2', text: 'Second', vaultId: m2.vault.id, createdAt: later, updatedAt: later };
			await write(kurumi, 'metadata.json', JSON.stringify(m2));
			await sync();
			const m3 = await readMeta();
			m3.actionItems.agenttodo2.status = 'done';
			m3.actionItems.agenttodo2.updatedAt = Date.now();
			await write(kurumi, 'metadata.json', JSON.stringify(m3));
			await sync();
			const done = items().find((a) => a.id === 'agenttodo2')?.status;

			const claudeAfter = await (await (await claudeDir.getFileHandle('CLAUDE.md')).getFile()).text();
			const notesNow = JSON.parse(db.exportFullJSON()).memoryObjects;
			const claude = {
				imports: claudeText.includes('@../.kurumi/AGENTS.md'),
				keptMine: claudeAfter.startsWith('# Mine\n\nKeep this.'),
				addedBack: claudeAfter.includes('@../.kurumi/AGENTS.md'),
				once: claudeAfter.split('@../.kurumi/AGENTS.md').length === 2,
				notImported: !notesNow.some((n) => /kurumi vault|mine|claude/i.test(n.title))
			};
			return { claude, proposals, results: [first, second, third], guideHasRules: guide.includes('## Rules'), added, deleted, done };
		});
		for (const r of out.results) assert.deepEqual(r, { success: true });
		assert.ok(out.guideHasRules, 'AGENTS.md not written');
		assert.deepEqual(out.claude, { imports: true, keptMine: true, addedBack: true, once: true, notImported: true });
		assert.deepEqual(out.proposals, { reminder: 'pending', draft: 'email', template: 'Agent template' });
		assert.equal(out.added.todo?.text, 'From the agent');
		assert.equal(out.added.todo?.dueDate, '2030-01-02');
		assert.equal(out.added.fileTodoStatus, 'open', 'defaults written back to the file');
		assert.deepEqual(out.added.fileProject, ['Agent project']);
		assert.equal(out.added.filePerson, 'Dana Reyes');
		assert.equal(out.added.blobMime, 'image/png');
		assert.equal(out.added.fileBlobMime, 'image/png');
		assert.ok(out.added.blobKept);
		assert.equal(out.added.noteTitle, 'Agent note');
		assert.deepEqual(out.added.noteTags, ['from-agent']);
		assert.deepEqual(out.deleted, { gone: true, goneFromFile: true });
		assert.equal(out.done, 'done');
		assert.deepEqual(errors, []);
	},
	async 'local folder sync is two-way and safe to edit during'(browser) {
		const { page, errors } = await freshPage(browser);
		const out = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const svc = await import(find('/src/lib/sync/service.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-twoway-' + Date.now(), { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
			const write = async (d, name, data) => {
				const w = await (await d.getFileHandle(name, { create: true })).createWritable();
				await w.write(data);
				await w.close();
			};
			const read = async (d, name) => (await (await d.getFileHandle(name)).getFile()).text();
			const stamp = async (d, name) => (await (await d.getFileHandle(name)).getFile()).lastModified;
			const items = () => { let v; db.actionItems.subscribe((x) => (v = x))(); return v; };
			const res = {};

			const note = db.addMemoryObject('Shared note', 'original');
			db.addMemoryObject('Other note', 'other');
			await svc.sync();
			const kurumi = await dir.getDirectoryHandle('.kurumi');

			// Nothing changed: files aren't rewritten.
			const before = await stamp(dir, 'other-note.md');
			// Deliberate: the clock moves on, so a rewrite would change the stamp.
			await new Promise((r) => setTimeout(r, 50));
			await svc.sync();
			res.untouched = before === (await stamp(dir, 'other-note.md'));

			// A record with a stale stamp, and an edit without a bump, still count.
			const m = JSON.parse(await read(kurumi, 'metadata.json'));
			m.actionItems.old1 = { id: 'old1', text: 'Stale stamp', vaultId: m.vault.id, createdAt: 1000, updatedAt: 1000 };
			await write(kurumi, 'metadata.json', JSON.stringify(m));
			await svc.sync();
			res.staleAccepted = items().some((a) => a.id === 'old1');
			const m2 = JSON.parse(await read(kurumi, 'metadata.json'));
			m2.actionItems.old1.status = 'done';
			await write(kurumi, 'metadata.json', JSON.stringify(m2));
			await svc.sync();
			res.noBumpApplied = items().find((a) => a.id === 'old1')?.status;

			// Half-written JSON is neither read nor overwritten.
			await write(kurumi, 'metadata.json', '{ "half": ');
			await svc.sync();
			res.badJsonKept = (await read(kurumi, 'metadata.json')) === '{ "half": ';
			await write(kurumi, 'metadata.json', JSON.stringify(m2));
			await svc.sync();

			// Title and tags edited in the file; then a move; then deleted.
			const shared = await read(dir, 'shared-note.md');
			await write(dir, 'shared-note.md', shared.replace('name: "Shared note"', 'name: "Renamed note"').replace('original', 'edited in file'));
			await svc.sync();
			const renamed = db.getMemoryObject(note.id);
			res.renamed = [renamed.title, renamed.bodyMarkdown.trim()];
			res.renamedFile = (await read(dir, 'renamed-note.md')).includes('edited in file');
			res.oldGone = await dir.getFileHandle('shared-note.md').then(() => false, () => true);

			const text = await read(dir, 'renamed-note.md');
			await dir.removeEntry('renamed-note.md');
			const area = await dir.getDirectoryHandle('area', { create: true });
			await write(area, 'renamed-note.md', text);
			await svc.sync();
			const moved = db.getMemoryObject(note.id);
			res.movedInto = moved.folderId ? 'folder' : 'top';
			res.movedOnDisk = (await read(area, 'renamed-note.md')).includes('edited in file');

			// Edited on both sides: neither is lost.
			const onDisk = await read(area, 'renamed-note.md');
			db.updateMemoryObject(note.id, { bodyMarkdown: 'edited in app' });
			await write(area, 'renamed-note.md', onDisk.replace('edited in file', 'edited by agent'));
			await svc.sync();
			let all; db.memoryObjects.subscribe((v) => (all = v))();
			res.conflict = {
				note: db.getMemoryObject(note.id).bodyMarkdown.trim(),
				copy: all.find((n) => n.title === 'Renamed note (edit from folder)')?.bodyMarkdown.trim()
			};

			// deleted: true goes to the Trash.
			const del = await read(dir, 'other-note.md');
			await write(dir, 'other-note.md', del.replace('---\n', '---\ndeleted: true\n'));
			await svc.sync();
			db.memoryObjects.subscribe((v) => (all = v))();
			res.trashed = !all.some((n) => n.title === 'Other note');

			// A note whose file can't be written: the rest still syncs, and says so.
			// (a directory in its place stands in for a path Windows refuses)
			await dir.getDirectoryHandle('blocked-note.md', { create: true });
			db.addMemoryObject('Blocked note', 'cannot be written');
			const after = db.addMemoryObject('After the long one', 'written');
			const failed = await svc.sync();
			res.failed = failed.error ?? '';
			res.restWritten = (await read(dir, 'after-the-long-one.md')).includes('written');
			res.metaWritten = JSON.parse(await read(kurumi, 'metadata.json')).noteIds['after-the-long-one.md'] === after.id;
			res.guide = (await read(kurumi, 'AGENTS.md')).includes('## Rules');
			return res;
		});
		assert.equal(out.untouched, true, 'unchanged file rewritten');
		assert.equal(out.staleAccepted, true, 'new record with an old stamp dropped');
		assert.equal(out.noBumpApplied, 'done', 'edit without a timestamp bump ignored');
		assert.equal(out.badJsonKept, true, 'invalid metadata overwritten');
		assert.deepEqual(out.renamed, ['Renamed note', 'edited in file']);
		assert.ok(out.renamedFile && out.oldGone, 'file not moved to the new title');
		assert.equal(out.movedInto, 'folder');
		assert.ok(out.movedOnDisk, 'moved file not kept');
		assert.deepEqual(out.conflict, { note: 'edited in app', copy: 'edited by agent' });
		assert.ok(out.trashed, 'deleted: true ignored');
		assert.match(out.failed, /couldn't be written/);
		assert.ok(out.restWritten && out.metaWritten && out.guide, JSON.stringify(out));
		assert.deepEqual(errors, []);
	},

	async 'the open app picks up folder changes by itself, both ways'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(async () => {
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-watch', { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
		});
		await page.reload({ waitUntil: 'load' });
		await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/src/lib/db/store.ts')), { timeout: 30000 });
		const seen = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-watch');
			const until = async (check) => {
				const end = Date.now() + 45000;
				while (Date.now() < end) {
					if (await check()) return true;
					await new Promise((r) => setTimeout(r, 500));
				}
				return false;
			};
			// Started by the watch alone: it writes the folder on opening.
			const kurumi = await until(() => dir.getDirectoryHandle('.kurumi').then((d) => d.getFileHandle('AGENTS.md')).then(() => true, () => false));
			const w = await (await dir.getFileHandle('from-agent.md', { create: true })).createWritable();
			await w.write('---\nid: watched1\nname: "From agent"\n---\nhello\n');
			await w.close();
			const inbound = await until(() => !!db.getMemoryObject('watched1'));
			// A to-do made in the app reaches the file without a click.
			db.addActionItem({ text: 'From app' });
			const outbound = await until(async () => {
				const d = await dir.getDirectoryHandle('.kurumi');
				const text = await (await (await d.getFileHandle('metadata.json')).getFile()).text();
				return text.includes('From app');
			});
			return { kurumi, inbound, outbound };
		});
		assert.deepEqual([seen.kurumi, seen.inbound, seen.outbound], [true, true, true], JSON.stringify(seen));
		assert.deepEqual(errors, []);
	},

	async 'a file written while the folder is syncing is picked up by the next look'(browser) {
		const { page, errors } = await freshPage(browser);
		const out = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const svc = await import(find('/src/lib/sync/service.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-midsync-' + Date.now(), { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
			const write = async (d, name, data) => { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); };
			const read = async (d, name) => (await (await d.getFileHandle(name)).getFile()).text();
			// The watch leaves the folder alone as long as this matches it.
			const settled = async () => (await kv.get('kurumi-local-fs-state')).signature !== null;

			const note = db.addMemoryObject('Edit me', 'before');
			db.addActionItem({ text: 'Seed to-do' });
			await svc.sync();
			const res = { quiet: await settled() };

			// Runs `during` once, when the sync has read and written every note
			// and record but hasn't yet noted what the folder looks like.
			const proto = FileSystemDirectoryHandle.prototype;
			const original = proto.getDirectoryHandle;
			const syncWhile = async (during) => {
				let ran = false;
				proto.getDirectoryHandle = async function (name, options) {
					if (name === '.claude' && !ran) {
						ran = true;
						await during();
					}
					return original.call(this, name, options);
				};
				try {
					await svc.sync();
				} finally {
					proto.getDirectoryHandle = original;
				}
				const noticed = !(await settled());
				await svc.sync();
				return [ran, noticed, await settled()];
			};

			res.added = await syncWhile(() => write(dir, 'from-agent.md', '---\nid: midsync1\nname: "From agent"\n---\nhello\n'));
			res.addedNote = !!db.getMemoryObject('midsync1');

			res.edited = await syncWhile(async () => write(dir, 'edit-me.md', (await read(dir, 'edit-me.md')).replace('before', 'after')));
			res.editedNote = db.getMemoryObject(note.id).bodyMarkdown.trim();

			res.record = await syncWhile(async () => {
				const kurumi = await original.call(dir, '.kurumi');
				const metadata = JSON.parse(await read(kurumi, 'metadata.json'));
				const seed = Object.values(metadata.actionItems).find((a) => a.text === 'Seed to-do');
				metadata.actionItems.midsync2 = { ...seed, id: 'midsync2', text: 'From agent' };
				await write(kurumi, 'metadata.json', JSON.stringify(metadata, null, 2));
			});
			res.recordText = JSON.parse(db.exportFullJSON()).actionItems.some((a) => a.text === 'From agent');
			return res;
		});
		assert.deepEqual(out, {
			quiet: true,
			added: [true, true, true],
			addedNote: true,
			edited: [true, true, true],
			editedNote: 'after',
			record: [true, true, true],
			recordText: true
		});
		assert.deepEqual(errors, []);
	},

	async 'local folder sync never loses what an agent wrote'(browser) {
		const { page, errors } = await freshPage(browser);
		const out = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const svc = await import(find('/src/lib/sync/service.ts'));
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('e2e-noloss-' + Date.now(), { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
			const write = async (d, name, data) => { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); };
			const read = (d, name) => d.getFileHandle(name).then((h) => h.getFile()).then((f) => f.text()).catch(() => null);
			const notes = () => JSON.parse(db.exportFullJSON()).memoryObjects;
			const withText = (t) => notes().filter((m) => !m.deletedAt && (m.bodyMarkdown || '').includes(t));
			const res = {};

			const rewrite = db.addMemoryObject('Rewrite me', 'old body');
			db.updateMemoryObject(rewrite.id, { tags: ['keep'] });
			const trash = db.addMemoryObject('Trash me', 'to trash');
			const first = db.addMemoryObject('Same Title', 'first with this title');
			await svc.sync();

			// Rewritten without frontmatter: an edit of that note.
			await write(dir, 'rewrite-me.md', 'REWRITTEN\n');
			await svc.sync();
			const r1 = db.getMemoryObject(rewrite.id);
			res.noFrontmatter = [r1.title, r1.bodyMarkdown.trim(), r1.tags.join()];
			res.noFrontmatterCount = withText('REWRITTEN').length;
			res.noFrontmatterFile = (await read(dir, 'rewrite-me.md')).includes('REWRITTEN');

			// Emptied: ignored, the file comes back.
			await write(dir, 'rewrite-me.md', '');
			await svc.sync();
			res.emptied = db.getMemoryObject(rewrite.id).bodyMarkdown.trim();
			res.emptiedFile = (await read(dir, 'rewrite-me.md')).includes('REWRITTEN');

			// Another id at that path: a new note, and the old note keeps its file.
			await write(dir, 'rewrite-me.md', '---\nid: otherid01\nname: "Different"\n---\nOTHERID\n');
			await svc.sync();
			res.otherId = withText('OTHERID').map((m) => [m.id, m.title]);
			res.otherIdOwnFile = (await read(dir, 'different.md'))?.includes('OTHERID');
			res.otherIdOldFile = (await read(dir, 'rewrite-me.md'))?.includes('REWRITTEN');
			res.oldNoteKept = db.getMemoryObject(rewrite.id).bodyMarkdown.trim();

			// Written to the path of a note just trashed: a new note, file stays.
			db.deleteMemoryObject(trash.id);
			await write(dir, 'trash-me.md', 'AFTERTRASH\n');
			await svc.sync();
			res.afterTrash = withText('AFTERTRASH').length;
			res.afterTrashFile = (await read(dir, 'trash-me.md'))?.includes('AFTERTRASH');
			res.trashStays = !!JSON.parse(db.exportFullJSON()).memoryObjects.find((m) => m.id === trash.id).deletedAt;

			// Same title: a file each, and it stays that way.
			await write(dir, 'collide.md', '---\nid: collide01\nname: "Same Title"\n---\nCOLLIDE\n');
			await svc.sync();
			await svc.sync();
			res.firstFile = (await read(dir, 'same-title.md'))?.includes('first with this title');
			res.collideFile = (await read(dir, 'same-title-collide0.md'))?.includes('COLLIDE');
			res.collideOriginal = await read(dir, 'collide.md');
			res.notDuplicated = [withText('COLLIDE').length, withText('first with this title').length];

			// A note edited after the app switched vaults: applied to its own vault.
			const vaultA = db.addMemoryObject('Vault A note', 'vault a body');
			const home = vaultA.vaultId;
			await svc.sync();
			const text = await read(dir, 'vault-a-note.md');
			const other = db.addVault('Vault B');
			db.setCurrentVault(other.id);
			await write(dir, 'vault-a-note.md', text.replace('vault a body', 'VAULTEDIT'));
			await write(dir, 'added-then.md', '---\nname: "Added then"\n---\nADDEDTHEN\n');
			await svc.sync();
			res.vaultEdit = db.getMemoryObject(vaultA.id).bodyMarkdown.trim();
			res.addedThen = withText('ADDEDTHEN').map((m) => m.vaultId === home);
			res.addedThenGone = await read(dir, 'added-then.md');
			await svc.sync();
			res.addedOnce = withText('ADDEDTHEN').length;

			// Invalid metadata: the folder stays exactly as it is meanwhile.
			const kurumi = await dir.getDirectoryHandle('.kurumi');
			const good = await read(kurumi, 'metadata.json');
			db.setCurrentVault(home);
			await svc.sync();
			const fresh = await read(kurumi, 'metadata.json');
			await write(dir, 'rewrite-me.md', 'WHILEBROKEN\n');
			await write(kurumi, 'metadata.json', '{ "half": ');
			await svc.sync();
			res.heldWhileBroken = (await read(dir, 'rewrite-me.md')) === 'WHILEBROKEN\n';
			await write(kurumi, 'metadata.json', fresh);
			await svc.sync();
			res.appliedAfterFix = db.getMemoryObject(rewrite.id).bodyMarkdown.trim();

			// Both edit different lines: merged, no copy.
			const merging = db.addMemoryObject('Merging note', 'line one\nline two\nline three\nline four\n');
			await svc.sync();
			const mergeFile = await read(dir, 'merging-note.md');
			db.updateMemoryObject(merging.id, { bodyMarkdown: 'LINE ONE IN APP\nline two\nline three\nline four\n' });
			await write(dir, 'merging-note.md', mergeFile.replace('line four', 'LINE FOUR FROM AGENT'));
			await svc.sync();
			res.merged = db.getMemoryObject(merging.id).bodyMarkdown;
			res.mergedNoCopy = !notes().some((m) => m.title.startsWith('Merging note (edit'));

			// Sync removes nothing outright: a renamed note's old file is archived.
			const renaming = db.addMemoryObject('Before rename', 'ARCHIVEME');
			await svc.sync();
			db.updateMemoryObject(renaming.id, { title: 'After rename' });
			await svc.sync();
			res.renamedAway = await read(dir, 'before-rename.md');
			const archive = await kurumi.getDirectoryHandle('archive');
			const archived = [];
			for await (const h of archive.values()) archived.push(await (await h.getFile()).text());
			res.archivedOld = archived.some((c) => c.includes('ARCHIVEME') && c.includes('Before rename'));

			// A file that repeats a note, without an id: recognised, not doubled.
			await write(dir, 'After rename.md', 'ARCHIVEME\n');
			await svc.sync();
			res.notDoubled = withText('ARCHIVEME').length;

			// Changed, and nothing can take it in: a copy is kept.
			const b = db.addVault('Vault C');
			db.setCurrentVault(b.id);
			const foreign = db.addMemoryObject('Other vault note', 'x');
			db.setCurrentVault(home);
			await svc.sync();
			await write(dir, 'same-title.md', `---\nid: ${foreign.id}\nname: "Other vault note"\n---\nSTRANDED\n`);
			await svc.sync();
			const rescued = await kurumi.getDirectoryHandle('rescued').catch(() => null);
			const copies = [];
			if (rescued) for await (const h of rescued.values()) copies.push(await (await h.getFile()).text());
			res.rescued = copies.some((c) => c.includes('STRANDED'));
			res.firstRestored = (await read(dir, 'same-title.md'))?.includes('first with this title');
			res.firstUntouched = db.getMemoryObject(first.id).bodyMarkdown.trim();

			// Switching layouts there and back: everything moved, nothing deleted.
			localStorage.setItem('kurumi-local-fs-all-vaults', '1');
			res.toAll = await svc.sync();
			const index = JSON.parse(await read(kurumi, 'vaults.json')).vaults;
			const vaultDirs = Object.values(index);
			localStorage.removeItem('kurumi-local-fs-all-vaults');
			res.toSingle = await svc.sync();
			const names = [];
			for await (const h of dir.values()) names.push(h.name);
			res.vaultDirsGone = vaultDirs.filter((d) => names.includes(d));
			const archivedNames = [];
			for await (const h of (await kurumi.getDirectoryHandle('archive')).values()) archivedNames.push(h.name);
			res.vaultMetaArchived = vaultDirs.every((d) => archivedNames.some((n) => n.includes(`${d}__.kurumi__metadata.json`)));
			res.notesBack = (await read(dir, 'merging-note.md'))?.includes('LINE FOUR FROM AGENT');
			return res;
		});
		assert.deepEqual(out.noFrontmatter, ['Rewrite me', 'REWRITTEN', 'keep']);
		assert.equal(out.noFrontmatterCount, 1);
		assert.ok(out.noFrontmatterFile);
		assert.equal(out.emptied, 'REWRITTEN');
		assert.ok(out.emptiedFile, 'emptied file not restored');
		assert.deepEqual(out.otherId, [['otherid01', 'Different']]);
		assert.ok(out.otherIdOwnFile && out.otherIdOldFile, JSON.stringify(out));
		assert.equal(out.oldNoteKept, 'REWRITTEN');
		assert.equal(out.afterTrash, 1);
		assert.ok(out.afterTrashFile, 'file at trashed path deleted');
		assert.ok(out.trashStays);
		assert.ok(out.firstFile && out.collideFile, JSON.stringify(out));
		assert.equal(out.collideOriginal, null);
		assert.deepEqual(out.notDuplicated, [1, 1]);
		assert.equal(out.vaultEdit, 'VAULTEDIT');
		assert.deepEqual(out.addedThen, [true]);
		assert.equal(out.addedThenGone, null);
		assert.equal(out.addedOnce, 1);
		assert.ok(out.heldWhileBroken, 'folder written while metadata invalid');
		assert.equal(out.appliedAfterFix, 'WHILEBROKEN');
		assert.match(out.merged, /LINE ONE IN APP/);
		assert.match(out.merged, /LINE FOUR FROM AGENT/);
		assert.ok(out.mergedNoCopy, 'made a copy instead of merging');
		assert.equal(out.renamedAway, null);
		assert.ok(out.archivedOld, 'old file not in the archive');
		assert.equal(out.notDoubled, 1);
		assert.ok(out.rescued, 'stranded change not rescued');
		assert.ok(out.firstRestored);
		assert.equal(out.firstUntouched, 'first with this title');
		assert.deepEqual(out.toAll, { success: true });
		assert.deepEqual(out.toSingle, { success: true });
		assert.deepEqual(out.vaultDirsGone, []);
		assert.ok(out.vaultMetaArchived, 'vault metadata not archived');
		assert.ok(out.notesBack, 'notes not back at the top level');
		assert.deepEqual(errors, []);
	},

	async 'images show when a note opens, without a click'(browser) {
		const { page, errors } = await freshPage(browser);
		const id = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			const blobs = await import(find('/src/lib/db/blob-store.ts'));
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = 40;
			canvas.getContext('2d').fillRect(0, 0, 40, 40);
			const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
			const ref = await blobs.storeBlob(png, 'image/png');
			return db.addMemoryObject('With image', `before\n\n![pasted image](${ref})\n\nafter`).id;
		});
		await saved(page);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		const loaded = () =>
			page.waitForFunction(() => {
				const img = document.querySelector('main .ProseMirror img:not(.ProseMirror-separator)');
				return img && img.naturalWidth === 40;
			}, { timeout: 15000 });
		await loaded();
		await page.reload({ waitUntil: 'load' });
		await loaded();
		assert.deepEqual(errors, []);
	},

	async 'content width: notes at a reading width, lists somewhat wider, wide and full in Appearance'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.setViewport({ width: 1800, height: 900 });
		const id = await page.evaluate(async () => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			return db.addMemoryObject('Wide note', 'text').id;
		});
		const column = async () => {
			await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror');
			return page.$eval('main .ProseMirror', (el) => el.closest('.mx-auto').getBoundingClientRect().width);
		};
		const pick = async (label) => {
			await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
			await page.waitForSelector('[aria-labelledby="width-label"] button');
			const buttons = await page.$$('[aria-labelledby="width-label"] button');
			for (const b of buttons) if ((await b.evaluate((e) => e.textContent.trim())) === label) await b.click();
		};
		const narrow = await column();
		// A list is scanned, not read: it gets more room than a note, less than the window
		await page.goto(`${BASE}/#/projects`, { waitUntil: 'load' });
		await page.waitForSelector('.k-page');
		const list = await page.$eval('.k-page', (el) => Math.round(el.getBoundingClientRect().width));
		await page.goto(`${BASE}/#/read`, { waitUntil: 'load' });
		// Its own marker, not .k-page: the page before is still up for a moment
		await page.waitForSelector('.k-page-reading');
		const reading = await page.$eval('.k-page-reading', (el) => Math.round(el.getBoundingClientRect().width));
		await pick('Wide');
		const wide = await column();
		await pick('Full');
		const full = await column();
		await page.reload({ waitUntil: 'load' }); // the choice survives a reload, before first paint
		const kept = await page.evaluate(() => document.documentElement.classList.contains('note-width-full'));
		// Other pages follow it: lists and the home page.
		await page.evaluate(() => localStorage.setItem('kurumi-note-width', 'wide'));
		const pageWidth = async (path, selector) => {
			await page.goto(`${BASE}/#${path}`, { waitUntil: 'load' });
			await page.reload({ waitUntil: 'load' });
			await page.waitForSelector(selector);
			await page.waitForFunction((s) => document.querySelector(s).getBoundingClientRect().width === 76 * 16, { timeout: 15000 }, selector).catch(() => {});
			return page.$eval(selector, (el) => Math.round(el.getBoundingClientRect().width));
		};
		const projects = await pageWidth('/projects', '.k-page');
		const home = await pageWidth('/', '[data-testid="home-page"]');
		assert.equal(narrow, 46 * 16);
		assert.equal(list, 60 * 16);
		assert.equal(reading, 46 * 16);
		assert.equal(wide, 64 * 16);
		assert.ok(full > wide + 200, `full ${full}`);
		assert.ok(kept);
		assert.equal(projects, 76 * 16);
		assert.equal(home, 76 * 16);
		assert.deepEqual(errors, []);
	},

	async 'editor font: chosen in Appearance, set everywhere notes are, kept, and only then downloaded'(browser) {
		const { page, errors } = await freshPage(browser);
		const fontFiles = [];
		page.on('request', (r) => {
			if (r.url().includes('/fonts/optional/')) fontFiles.push(r.url().split('/').pop());
		});
		const id = await db(page, `return db.addMemoryObject('Set in type', 'Plain and *italic* and **bold** words.').id;`);
		const openNote = async () => {
			await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror p');
		};
		const face = (selector) =>
			page.$eval(selector, (el) => {
				const cs = getComputedStyle(el);
				return { family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), size: parseFloat(cs.fontSize), leading: Math.round((parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)) * 100) / 100 };
			});
		// The default, and nothing fetched for the faces nobody chose.
		await openNote();
		const standard = await face('main .ProseMirror p');
		assert.equal(standard.family, 'iA Writer Quattro S');
		assert.equal(standard.leading, 1.7);
		// Deliberate: an optional face would be fetched in this time.
		await sleep(500);
		assert.deepEqual(fontFiles, [], 'an optional face was downloaded without being chosen');
		const ui = await face('aside .nav-row');

		// The picker names each face in its own type; choosing one sets notes in it.
		await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
		await page.waitForSelector('.font-option[data-font="newsreader"]');
		assert.deepEqual(await page.$$eval('.font-option', (o) => o.map((b) => `${b.dataset.font}:${b.getAttribute('aria-checked')}`)), ['quattro:true', 'geist:false', 'newsreader:false', 'atkinson:false']);
		assert.equal((await face('.font-option[data-font="newsreader"] .font-option-name')).family, 'Newsreader');
		assert.ok((await page.$eval('.font-option[data-font="atkinson"] .font-option-blurb', (e) => e.textContent)).length > 20);
		await page.click('.font-option[data-font="newsreader"]');
		assert.equal(await page.$eval('.font-option[data-font="newsreader"]', (b) => b.getAttribute('aria-checked')), 'true');
		await openNote();
		await page.waitForFunction(() => document.fonts.check('17px Newsreader') && document.fonts.check('italic 17px Newsreader'), { timeout: 15000 });
		const serif = await face('main .ProseMirror p');
		assert.equal(serif.family, 'Newsreader');
		// Its own size and leading: a low x-height, so larger type and tighter lines.
		assert.ok(serif.size > standard.size * 1.1 && serif.size < standard.size * 1.2, `size ${serif.size} against ${standard.size}`);
		assert.equal(serif.leading, 1.6);
		assert.equal((await face('main .ProseMirror em')).family, 'Newsreader');
		// The interface keeps its own face and size.
		assert.deepEqual(await face('aside .nav-row'), ui);
		// Read mode is set in it too.
		await page.goto(`${BASE}/#/read/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('.markdown-content p');
		const read = await face('.markdown-content p');
		assert.equal(read.family, 'Newsreader');
		assert.ok(read.size > 17 * 1.1 && read.size < 17 * 1.2, `read mode size ${read.size}`);
		assert.equal(read.leading, 1.6);

		// Kept across a reload, before first paint.
		await page.reload({ waitUntil: 'load' });
		assert.equal(await page.evaluate(() => document.documentElement.classList.contains('font-newsreader')), true);
		await page.waitForSelector('.markdown-content p');
		assert.equal((await face('.markdown-content p')).family, 'Newsreader');
		// Both of its files are kept for offline use, the italic too; the other optional face is not.
		await page.waitForFunction(async () => (await (await caches.open('kurumi-fonts')).keys()).length >= 2, { timeout: 15000 });
		const kept = await page.evaluate(async () => (await (await caches.open('kurumi-fonts')).keys()).map((r) => r.url.split('/').pop()).sort());
		assert.deepEqual(kept, ['Newsreader-Italic-Variable.woff2', 'Newsreader-Variable.woff2']);

		// The other new face, with its own adjustment.
		await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
		await page.waitForSelector('.font-option[data-font="atkinson"]');
		await page.click('.font-option[data-font="atkinson"]');
		await openNote();
		const plain = await face('main .ProseMirror p');
		assert.equal(plain.family, 'Atkinson Hyperlegible Next');
		assert.equal(plain.leading, 1.65);

		// A value from a newer Kurumi (or a broken one) is the default again, without an error.
		for (const stored of ['literata-2027', 'not a class']) {
			await page.evaluate((v) => localStorage.setItem('kurumi-editor-font', v), stored);
			await page.reload({ waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror p');
			assert.deepEqual(await face('main .ProseMirror p'), standard, `stored "${stored}"`);
			assert.equal(await page.evaluate(() => document.documentElement.classList.contains('font-size-medium')), true, 'the rest of the appearance was not applied');
		}
		await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
		await page.waitForSelector('.font-option');
		assert.equal(await page.$eval('.font-option[data-font="quattro"]', (b) => b.getAttribute('aria-checked')), 'true');
		assert.deepEqual(errors, []);
	},

	async 'mermaid diagrams render in notes, and accents can be chosen'(browser) {
		const { page, errors } = await freshPage(browser);
		const source = 'graph TD\n  A[Capture] --> B[Recall]';
		const id = await page.evaluate(async (src) => {
			const find = (frag) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes(frag));
			const db = await import(find('/src/lib/db/store.ts'));
			return db.addMemoryObject('Diagram', `Intro\n\n\`\`\`mermaid\n${src}\n\`\`\`\n\nAfter`).id;
		}, source);
		await saved(page);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .kurumi-mermaid-preview svg', { timeout: 30000 });
		const shown = await page.$eval('main .kurumi-mermaid', (el) => ({
			text: el.querySelector('svg').textContent,
			sourceHidden: getComputedStyle(el.querySelector('pre')).display === 'none'
		}));
		assert.match(shown.text, /Capture/);
		assert.ok(shown.sourceHidden, 'source shown while not editing');

		// Click the diagram: its source opens; edit it, and the diagram follows.
		await page.click('main .kurumi-mermaid-preview');
		await page.waitForFunction(() => getComputedStyle(document.querySelector('main .kurumi-mermaid pre')).display !== 'none');
		await page.keyboard.type('\n  B --> C[Act]');
		await page.waitForFunction(() => document.querySelector('main .kurumi-mermaid-preview svg')?.textContent.includes('Act'), { timeout: 15000 });
		// Broken source: an error, and the note keeps working.
		await page.keyboard.type(' -->');
		await page.waitForSelector('main .kurumi-mermaid-error', { timeout: 15000 });
		for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
		await page.waitForFunction(() => !document.querySelector('main .kurumi-mermaid-error'), { timeout: 15000 });
		const stored = await storedBody(page, id, (b) => /```mermaid\ngraph TD\n {2}A\[Capture\] --> B\[Recall\]\n {2}B --> C\[Act\]\n```/.test(b));
		assert.match(stored, /```mermaid\ngraph TD\n {2}A\[Capture\] --> B\[Recall\]\n {2}B --> C\[Act\]\n```/);

		// Read mode renders it too.
		await page.goto(`${BASE}/#/read/${id}`, { waitUntil: 'load' });
		await page.waitForFunction(() => [...document.querySelectorAll('svg')].some((s) => s.textContent.includes('Act')), { timeout: 30000 });

		// Accent colour: picked in Appearance, used by the app, kept on reload.
		await page.goto(`${BASE}/#/settings/appearance`, { waitUntil: 'load' });
		await page.waitForSelector('[aria-labelledby="accent-label"] button');
		await page.click('[aria-labelledby="accent-label"] button[aria-label="Teal"]');
		await page.reload({ waitUntil: 'load' });
		// (in the dev server styles arrive after `load`)
		await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim() !== '');
		const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim());
		assert.ok(['#127076', '#94e2d5'].includes(accent), accent);
		assert.deepEqual(errors, []);
	},

	async 'math, aliased links and a database'(browser) {
		const { page, errors } = await freshPage(browser);
		const ids = await db(page, `
			db.addMemoryObject('Roadmap', 'The plan.');
			const note = db.addMemoryObject('Notes', 'See [[Roadmap|the plan]] for $5 and $10.');
			const folder = db.addFolder('Tasks');
			const view = db.openFolderAsDatabase(folder.id);
			db.setDatabaseProperties(folder.id, [{ key: 'status', label: 'Status', type: 'select', options: ['Todo', 'Done'] }]);
			const row = db.addDatabaseRow(folder.id, 'Write spec', { status: 'Todo' });
			return { note: note.id, view: view.id, row: row.id, roadmap: db.findBacklinks(db.findMemoryObjectByTitle('Roadmap').id).length };
		`);
		assert.equal(ids.roadmap, 1, 'an aliased link is a backlink');

		// Math typed in the editor: a node, stored as LaTeX (not escaped);
		// the alias reads "the plan" (no brackets, as in Read mode) and dollar
		// amounts stay text.
		await page.goto(`${BASE}/#/memory/${ids.note}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror .wikilink');
		assert.deepEqual(await page.$$eval('main .wikilink-target-hidden', (e) => e.map((x) => x.textContent)), ['[[', 'Roadmap|', ']]']);
		assert.equal(await page.$eval('main .ProseMirror', (e) => e.innerText.trim()), 'See the plan for $5 and $10.');
		await page.click('main .ProseMirror');
		await page.keyboard.press('End');
		await page.keyboard.type(' Area $a_1^2$ done.');
		await page.waitForSelector('main .kurumi-math-inline .katex', { timeout: 15000 });
		assert.equal(await page.$$eval('main .kurumi-math-inline', (e) => e.length), 1);
		const body = await storedBody(page, ids.note, (b) => b.trim() === 'See [[Roadmap|the plan]] for $5 and $10. Area $a_1^2$ done.');
		assert.equal(body.trim(), 'See [[Roadmap|the plan]] for $5 and $10. Area $a_1^2$ done.');
		await page.goto(`${BASE}/#/read/${ids.note}`, { waitUntil: 'load' });
		await page.waitForSelector('.markdown-content .math-inline .katex', { timeout: 15000 });
		assert.equal(await page.$eval('.markdown-content a.wikilink', (a) => a.textContent), 'the plan');

		// The database: change a select through its popover (adding an option),
		// and see it on the board and on the note.
		await page.goto(`${BASE}/#/database/${ids.view}`, { waitUntil: 'load' });
		await page.waitForSelector('td .pv-btn');
		await page.click('td .pv-btn');
		await page.waitForSelector('[role="dialog"] input');
		await page.waitForFunction(() => document.activeElement?.matches('[role="dialog"] input'));
		await page.keyboard.type('Blocked');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => document.querySelector('td .k-chip')?.textContent === 'Blocked');
		const view = await settled(() => db(page, `let vs; db.databaseViews.subscribe((v) => (vs = v))(); return vs[0].properties[0].options;`), (o) => o.length === 3);
		assert.deepEqual(view, ['Todo', 'Done', 'Blocked']);
		await page.goto(`${BASE}/#/memory/${ids.row}`, { waitUntil: 'load' });
		await page.waitForSelector('.note-prop');
		assert.match(await page.$eval('.note-props', (e) => e.textContent), /Status\s*Blocked/);
		assert.deepEqual(errors, []);
	},

	async 'heading and block links, synced blocks, columns and folds'(browser) {
		const { page, errors } = await freshPage(browser);
		const filler = Array.from({ length: 25 }, (_, i) => `Filler paragraph ${i}.`).join('\n\n');
		const ids = await db(page, `
			const src = db.addMemoryObject('Plan', '# Plan\\n\\n' + arg + '\\n\\n## Goals\\n\\nShip the beta ^g01\\n\\n## Risks\\n\\nNone.');
			const note = db.addMemoryObject('Board', 'See [[Plan#Goals]].\\n\\n::::columns\\n:::column\\nLeft\\n:::\\n\\n:::column\\n- one\\n- two\\n:::\\n::::\\n\\n## Folded\\n\\nHidden text\\n\\n![[Plan#^g01]]\\n');
			return { src: src.id, note: note.id };
		`, filler);
		await page.goto(`${BASE}/#/memory/${ids.note}`, { waitUntil: 'load' });
		await page.waitForSelector('main .kurumi-columns');
		assert.deepEqual(await page.$$eval('main .kurumi-column', (c) => c.map((x) => x.textContent.trim())), ['Left', 'onetwo']);
		// Typing in a column keeps the markdown (and the list tight)
		await page.click('main .kurumi-column:nth-child(2) li:last-child p');
		await page.keyboard.press('End');
		await page.keyboard.type('!');
		const body = await storedBody(page, ids.note, (b) => b.includes('- two!'));
		assert.match(body, /::::columns\n:::column\nLeft\n:::\n\n:::column\n- one\n- two!\n:::\n::::/);
		// Folding hides the section, not the text
		await page.evaluate(() => {
			// The fold caret sits in the margin, left of the heading
			const h = document.querySelector('main .milkdown h2.foldable');
			const r = h.getBoundingClientRect();
			h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.left - 10, clientY: r.top + r.height / 2 }));
		});
		await page.waitForFunction(() => [...document.querySelectorAll('main .fold-hidden')].some((e) => e.textContent.includes('Hidden text')));
		// Synced block: edit it here, saved in Plan with its id
		await page.click('main .note-embed-edit');
		await page.waitForSelector('main .note-embed-editor');
		await page.evaluate(() => {
			const t = document.querySelector('main .note-embed-editor');
			t.value = 'Ship the beta and docs';
			t.dispatchEvent(new Event('input', { bubbles: true }));
		});
		await page.click('main .note-embed-edit');
		assert.match(await storedBody(page, ids.src, (b) => /Ship the beta and docs \^g01/.test(b)), /Ship the beta and docs \^g01/);
		// A heading link opens the note scrolled to the heading
		await page.click('main .milkdown .wikilink');
		await page.waitForFunction((id) => location.hash.includes(id), {}, ids.src);
		await page.waitForFunction(
			() => {
				const h = [...document.querySelectorAll('main .milkdown h2')].find((x) => x.textContent.includes('Goals'));
				if (!h) return false;
				const r = h.getBoundingClientRect();
				return r.top > 0 && r.bottom < innerHeight;
			},
			{ timeout: 10000 }
		);
		assert.deepEqual(errors, []);
	},

	async 'databases: relations, rollups, formulas, grouping and a timeline'(browser) {
		const { page, errors } = await freshPage(browser);
		const ids = await db(page, `
			const tasks = db.addFolder('Tasks');
			const tasksView = db.openFolderAsDatabase(tasks.id);
			db.setDatabaseProperties(tasks.id, [
				{ key: 'points', label: 'Points', type: 'number' },
				{ key: 'done', label: 'Done', type: 'checkbox' },
				{ key: 'start', label: 'Start', type: 'date' },
				{ key: 'stage', label: 'Stage', type: 'select', options: ['Todo', 'Done'] }
			]);
			const a = db.addDatabaseRow(tasks.id, 'Spec', { points: 3, done: true, start: '2026-11-02', stage: 'Done' });
			const b = db.addDatabaseRow(tasks.id, 'Build', { points: 5, start: '2026-11-09', stage: 'Todo' });
			const projects = db.addFolder('Projects');
			const projView = db.openFolderAsDatabase(projects.id);
			db.setDatabaseProperties(projects.id, [
				{ key: 'tasks', label: 'Tasks', type: 'relation', relationTo: tasks.id },
				{ key: 'total', label: 'Total', type: 'rollup', rollup: { relation: 'tasks', property: 'points', fn: 'sum' } },
				{ key: 'label', label: 'Label', type: 'formula', formula: 'concat(prop("Total"), " pts")' }
			]);
			db.addDatabaseRow(projects.id, 'Launch', { tasks: [a.id, b.id] });
			return { tasksView: tasksView.id, projView: projView.id };
		`);
		await page.goto(`${BASE}/#/database/${ids.projView}`, { waitUntil: 'load' });
		await page.waitForSelector('main tbody tr');
		const row = await page.$eval('main tbody tr', (r) => [...r.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim()));
		assert.deepEqual(row.slice(0, 4), ['Launch', 'Spec Build', '8', '8 pts']);
		await page.goto(`${BASE}/#/database/${ids.tasksView}`, { waitUntil: 'load' });
		await page.waitForSelector('main select[aria-label="Group by"]');
		await page.select('main select[aria-label="Group by"]', 'prop:stage');
		await page.waitForFunction(() => document.querySelectorAll('main .db-group-head').length === 2);
		await db(page, `db.updateDatabaseView(arg, { viewType: 'timeline', dateField: 'prop:start' });`, ids.tasksView);
		await page.waitForFunction(() => document.querySelectorAll('main .db-tl-bar').length === 2);
		assert.deepEqual(errors, []);
	},

	async 'canvas: cards, a connection, saved as JSON Canvas'(browser) {
		const { page, errors } = await freshPage(browser);
		const id = await db(page, `db.addMemoryObject('Roadmap', 'The plan.'); return db.addCanvas('Planning').id;`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .canvas-viewport');
		assert.match(await page.evaluate(() => location.hash), /canvas/);
		const vp = await (await page.$('main .canvas-viewport')).boundingBox();
		await page.mouse.click(vp.x + 250, vp.y + 220, { clickCount: 2 });
		await page.waitForSelector('main .card-editor');
		await page.waitForFunction(() => document.activeElement?.closest('main .card-editor'));
		await page.keyboard.type('An idea');
		await page.mouse.click(vp.x + vp.width - 40, vp.y + vp.height - 40);
		await clickText(page, 'main .canvas-toolbar button', 'Note');
		await page.waitForSelector('[role="dialog"] input');
		await page.waitForFunction(() => document.activeElement?.matches('[role="dialog"] input'));
		await page.keyboard.type('Road');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => document.querySelectorAll('main .canvas-card').length === 2);
		const cards = await page.$$('main .canvas-card');
		const text = await cards[0].boundingBox();
		await page.mouse.click(text.x + 15, text.y + 15);
		const handle = await (await page.waitForSelector('main .canvas-card.is-selected .handle-right')).boundingBox();
		const note = await cards[1].boundingBox();
		await page.mouse.move(handle.x + 6, handle.y + 6);
		await page.mouse.down();
		await page.mouse.move(note.x + note.width / 2, note.y + note.height / 2, { steps: 8 });
		await page.mouse.up();
		const asCanvas = (b) => {
			try {
				return JSON.parse(b);
			} catch {
				return null;
			}
		};
		const saved = JSON.parse(await storedBody(page, id, (b) => asCanvas(b)?.edges?.length === 1 && asCanvas(b).nodes?.[0]?.text === 'An idea'));
		assert.deepEqual(saved.nodes.map((n) => n.type), ['text', 'file']);
		assert.equal(saved.nodes[0].text, 'An idea');
		assert.equal(saved.edges.length, 1);
		assert.deepEqual(errors, []);
	},

	async 'vim mode: normal, insert and operators'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => localStorage.setItem('kurumi-vim', 'on'));
		const id = await db(page, `return db.addMemoryObject('Vim', 'alpha beta gamma\\n\\nsecond line').id;`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.reload({ waitUntil: 'load' });
		const p = await page.waitForSelector('main .milkdown .ProseMirror p');
		const box = await p.boundingBox();
		await page.mouse.click(box.x + 2, box.y + box.height / 2);
		await page.waitForSelector('main .vim-badge');
		for (const key of ['0', 'd', 'w', 'w', 'c', 'w']) await page.keyboard.type(key);
		await page.keyboard.type('GAMMA');
		await page.keyboard.press('Escape');
		for (const key of ['j', 'd', 'd', 'u']) await page.keyboard.type(key);
		assert.equal((await storedBody(page, id, (b) => b.trim() === 'beta GAMMA\n\nsecond line')).trim(), 'beta GAMMA\n\nsecond line');
		assert.equal(await page.$eval('main .vim-badge', (b) => b.textContent), 'NORMAL');
		assert.deepEqual(errors, []);
	},

	async 'code blocks: highlighting and language picker'(browser) {
		const { page, errors } = await freshPage(browser);
		const id = await db(page, `return db.addMemoryObject('Code', 'Intro\\n\\n\\u0060\\u0060\\u0060ts\\nconst answer = 42;\\n\\u0060\\u0060\\u0060\\n').id;`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .kurumi-code .hljs-keyword', { timeout: 15000 });
		assert.equal(await page.$eval('main .kurumi-code .hljs-keyword', (e) => e.textContent), 'const');
		// Switch the language from the header: saved in the markdown.
		await page.click('main .kurumi-code-lang', { clickCount: 3 });
		await page.keyboard.type('python');
		await page.keyboard.press('Enter');
		assert.match(await storedBody(page, id, (b) => /```python\nconst answer = 42;/.test(b)), /```python\nconst answer = 42;/);
		// Typing in the block keeps it highlighted.
		await page.click('main .kurumi-code pre');
		await press(page, MOD, 'End');
		await sleep(200);
		// Read mode highlights too.
		await page.goto(`${BASE}/#/read/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('.markdown-content pre code .hljs-number', { timeout: 15000 });
		assert.deepEqual(errors, []);
	},

	async 'tables: toolbar adds, sorts, aligns and deletes'(browser) {
		const { page, errors } = await freshPage(browser);
		const body = '| Name | Count |\\n| --- | --- |\\n| beta | 10 |\\n| alpha | 2 |\\n';
		const id = await db(page, `return db.addMemoryObject('Table', '${body}').id;`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		const cell = await page.waitForSelector('main .ProseMirror td:nth-child(2)');
		await cell.click();
		await page.waitForSelector('.kurumi-table-toolbar:not([hidden])');
		// The stored note, once it shows what the step did. An edit is stored about
		// half a second after the last change (the editor reports it 200 ms late,
		// autosave waits 300 ms more), later on a busy machine: a fixed pause read
		// the note too early on CI. Waits up to 8 s, then the assertions say what
		// was stored.
		const saved = async (done) => {
			const until = Date.now() + 8000;
			let md;
			do {
				md = (await db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id)).trim();
				if (done(md)) return md;
				await sleep(150);
			} while (Date.now() < until);
			return md;
		};
		// Sort by Count (numbers by value), then centre it.
		await page.click('.kurumi-table-toolbar [data-action="sort-asc"]');
		await page.click('.kurumi-table-toolbar [data-action="align-center"]');
		const sorted = /\| alpha +\| +2 +\|\n\| beta +\| +10 +\|/;
		const centred = /\| :?-+ \| :-+: \|/;
		let md = await saved((m) => sorted.test(m) && centred.test(m));
		assert.match(md, sorted);
		assert.match(md, centred);
		// A row below, typed into, and a new column.
		await page.click('.kurumi-table-toolbar [data-action="row-below"]');
		await page.keyboard.type('gamma');
		await page.click('.kurumi-table-toolbar [data-action="col-right"]');
		const columns = (m) => m.split('\n')[0].split('|').length - 2;
		md = await saved((m) => m.split('\n').length === 5 && /gamma/.test(m) && columns(m) === 3);
		assert.equal(md.split('\n').length, 5, md);
		assert.match(md, /gamma/);
		assert.equal(columns(md), 3, md);
		// Tab in the last cell adds a row and moves into it.
		await page.click('main .ProseMirror tr:last-child td:last-child');
		await page.keyboard.press('Tab');
		await page.keyboard.type('delta');
		md = await saved((m) => /^\| delta /.test(m.split('\n').at(-1)));
		assert.match(md.split('\n').at(-1), /^\| delta /, md);
		// The header row has no "insert above" and can't be deleted.
		await page.click('main .ProseMirror th');
		assert.ok(await settled(() => page.$eval('.kurumi-table-toolbar [data-action="row-above"]', (b) => b.disabled), (d) => d === true));
		// Delete the table from the menu.
		await page.click('.kurumi-table-toolbar button[aria-label="More table actions"]');
		await clickOnTop(page, '.kurumi-table-menu .k-menu-item', 'Delete table');
		md = await saved((m) => !/\|/.test(m));
		assert.doesNotMatch(md, /\|/);
		assert.ok(await page.$eval('.kurumi-table-toolbar', (b) => b.hidden));
		assert.deepEqual(errors, []);
	},

	async 'checkboxes in notes are to-dos, both ways'(browser) {
		const { page, errors } = await freshPage(browser);
		const id = await db(page, `return db.addMemoryObject('Plan', '- [ ] Send the draft @Alice //2030-01-15\\n- [ ] Book the room\\n').id;`);
		const items = () =>
			db(page, `let a; db.actionItems.subscribe((v) => (a = v))(); return a.filter((i) => i.memoryObjectId === arg).map((i) => ({ id: i.id, text: i.text, status: i.status, dueDate: i.dueDate, assignee: i.assignee }));`, id);
		const body = () => db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id);
		// The note's checkboxes become to-dos shortly after a change (store.ts,
		// scheduleNoteTaskSync: 800 ms after the last one), more on a busy machine.
		const itemsWhen = (ok) => settled(items, ok);
		const bodyWhen = (ok) => settled(body, ok);
		let list = await itemsWhen((l) => l.length === 2);
		assert.equal(list.length, 2);
		const draft = list.find((i) => i.text === 'Send the draft');
		assert.deepEqual([draft.dueDate, draft.assignee, draft.status], ['2030-01-15', 'Alice', 'open']);

		// Ticking in the note marks the to-do done.
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror li[data-item-type="task"]');
		await page.click('main .ProseMirror');
		// Deliberate: the click lands before the next one (no state is read).
		await sleep(300);
		const box = await page.$$eval('main .ProseMirror li[data-item-type="task"]', (ls) => {
			const r = ls.find((x) => x.textContent.includes('Book the room')).getBoundingClientRect();
			return { x: r.left + 8, y: r.top + 12 };
		});
		await page.mouse.click(box.x, box.y);
		assert.match(await bodyWhen((b) => /- \[x\] Book the room/.test(b)), /- \[x\] Book the room/);
		list = await itemsWhen((l) => l.find((i) => i.text === 'Book the room')?.status === 'done');
		assert.equal(list.find((i) => i.text === 'Book the room').status, 'done');

		// Done on /actions ticks the line; a new due date is written into it.
		await db(page, `db.updateActionItemStatus(arg, 'done'); db.updateActionItem(arg, { dueDate: '2030-02-01' });`, draft.id);
		assert.match(await bodyWhen((b) => /- \[x\] Send the draft @Alice \/\/2030-02-01/.test(b)), /- \[x\] Send the draft @Alice \/\/2030-02-01/);
		// Deleting the to-do removes the line; undo (restore) brings it back.
		const saved = (await db(page, `let a; db.actionItems.subscribe((v) => (a = v))(); return a.find((i) => i.id === arg);`, draft.id));
		await db(page, `db.deleteActionItem(arg);`, draft.id);
		assert.doesNotMatch(await bodyWhen((b) => !/Send the draft/.test(b)), /Send the draft/);
		assert.equal((await itemsWhen((l) => l.length === 1)).length, 1);
		await db(page, `db.restoreActionItem(arg);`, saved);
		assert.match(await bodyWhen((b) => /Send the draft/.test(b)), /Send the draft/);
		assert.equal((await itemsWhen((l) => l.length === 2)).length, 2);
		// Removing the line in the note removes the to-do.
		await db(page, `db.updateMemoryObject(arg, { bodyMarkdown: '- [x] Book the room\\n' });`, id);
		assert.deepEqual((await itemsWhen((l) => l.length === 1)).map((i) => i.text), ['Book the room']);
		assert.deepEqual(errors, []);
	},

	async 'link suggestions: underline, link and dismiss'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `db.addMemoryObject('Project Alpha', 'The plan.'); db.addMemoryObject('Garden', 'Plants.');`);
		const id = await db(page, `return db.addMemoryObject('Weekly', 'Talked about project alpha today.\\n\\nThe Garden needs water.').id;`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForFunction(() => document.querySelectorAll('main .kurumi-link-suggestion').length === 2, { timeout: 10000 });
		assert.deepEqual(await page.$$eval('main .kurumi-link-suggestion', (els) => els.map((e) => e.textContent)), ['project alpha', 'Garden']);
		// Link the first: becomes [[Title|text]] in the note.
		await page.click('main .kurumi-link-suggestion');
		await clickOnTop(page, '.kurumi-link-suggest-menu .k-menu-item', 'Link to');
		assert.match(await storedBody(page, id, (b) => /Talked about \[\[Project Alpha\|project alpha\]\] today/.test(b)), /Talked about \[\[Project Alpha\|project alpha\]\] today/);
		// Dismiss the second: gone, and stays gone after a reload.
		await page.waitForFunction(() => document.querySelectorAll('main .kurumi-link-suggestion').length === 1, { timeout: 10000 });
		await page.click('main .kurumi-link-suggestion');
		await clickOnTop(page, '.kurumi-link-suggest-menu .k-menu-item', 'Dismiss');
		assert.equal(await settled(() => page.$$eval('main .kurumi-link-suggestion', (els) => els.length), (n) => n === 0), 0);
		await saved(page);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		// Deliberate: suggestions are drawn within this time after a note opens
		// (they came up within it above); none may come back.
		await sleep(2500);
		assert.equal(await page.$$eval('main .kurumi-link-suggestion', (els) => els.length), 0);
		assert.deepEqual(errors, []);
	},

	async 'weekly review: written from /review, linked after'(browser) {
		const { page, errors } = await freshPage(browser);
		// An overdue to-do carries over into any week's review.
		await db(page, `db.addActionItem({ text: 'Overdue thing', dueDate: '2020-01-01' });`);
		await page.goto(`${BASE}/review`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="write-review"]');
		await page.click('[data-testid="write-review"]');
		await page.waitForFunction(() => location.hash.includes('/memory/review-'), { timeout: 15000 });
		const id = decodeURIComponent(page.url().split('/memory/')[1]);
		const body = await db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id);
		assert.match(body, /## Still open/);
		assert.match(body, /- Overdue thing \(due 2020-01-01\)/);
		assert.doesNotMatch(body, /- \[[ x]\]/);
		// Writing it again replaces the same note; the page now links it.
		await page.goto(`${BASE}/review`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="review-note"]');
		const count = await db(page, `let ms; db.memoryObjects.subscribe((v) => (ms = v))(); return ms.filter((m) => m.id.startsWith('review-')).length;`);
		assert.equal(count, 1);
		assert.deepEqual(errors, []);
	},

	async 'agent memory: remember, prompt, forget, open the note'(browser) {
		const { page, errors } = await freshPage(browser);
		const mod = (path) => `performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts')).replace('/db/store.ts', '${path}')`;
		const run = (path, source) => page.evaluate(`(async () => { const m = await import(${mod(path)}); ${source} })()`);
		await run('/agent-memory.ts', `m.remember('Prefers summaries as bullet points'); m.remember('prefers summaries as bullet points.'); m.remember('Works on Project Falcon');`);
		const prompt = await settled(() => run('/agent.ts', 'return m.systemPrompt();'), (p) => /What you remember about the user[^]*- Prefers summaries as bullet points\n- Works on Project Falcon/.test(p));
		assert.match(prompt, /What you remember about the user[^]*- Prefers summaries as bullet points\n- Works on Project Falcon/);
		assert.equal(prompt.match(/bullet points/g).length, 1);
		assert.deepEqual(await run('/agent-memory.ts', `return m.forget('falcon').removed;`), ['Works on Project Falcon']);
		assert.doesNotMatch(await run('/agent.ts', 'return m.systemPrompt();'), /Falcon/);
		// The note is an ordinary note, opened from the agent pane's menu.
		await press(page, MOD, '`');
		await page.waitForSelector('button[aria-label="More options"]');
		await page.click('button[aria-label="More options"]');
		await clickText(page, '.k-menu-item', 'What Kurumi remembers');
		await page.waitForFunction(() => location.hash.includes('/memory/agent-memory-'));
		await page.waitForSelector('main .ProseMirror li');
		assert.match(await page.$eval('main .ProseMirror', (e) => e.textContent), /Prefers summaries as bullet points/);
		assert.deepEqual(errors, []);
	},

	async 'highlights: study page, quiz and save as note'(browser) {
		const { page, errors } = await freshPage(browser);
		await db(page, `db.addMemoryObject('Book', '# Ideas\\nSystem 1 is ==fast and automatic==.\\n\\n\\u0060\\u0060\\u0060\\n==not this==\\n\\u0060\\u0060\\u0060'); db.addMemoryObject('Other', 'a == b and c == d');`);
		await page.goto(`${BASE}/#/read/highlights`, { waitUntil: 'load' });
		await page.waitForSelector('.passage');
		assert.deepEqual(await page.$$eval('.passage mark', (m) => m.map((x) => x.textContent)), ['fast and automatic']);
		// Quiz hides the highlight in its sentence; a click shows it.
		await page.click('.toolbar button[aria-pressed]');
		await page.waitForSelector('.cloze .blank');
		assert.equal(await page.$('.passage mark'), null);
		await page.click('.cloze');
		await page.waitForSelector('.passage mark');
		// Save as note: quotes, linked to the source.
		await clickText(page, 'button', 'Save as note');
		await page.waitForFunction(() => location.hash.includes('/memory/'));
		const id = page.url().split('/memory/')[1];
		assert.match(await db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id), /## \[\[Book\]\]\n\n> fast and automatic/);
		assert.deepEqual(errors, []);
	},

	async 'pinned tabs: stay first and survive a reload'(browser) {
		const { page, errors } = await freshPage(browser);
		const ids = await db(page, `return ['One', 'Two', 'Three'].map((t) => db.addMemoryObject(t, 'x').id);`);
		for (const id of ids) {
			await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror');
		}
		const tabs = () => page.$$eval('.tab-item', (t) => t.map((x) => (x.classList.contains('tab-pinned') ? '📌' : '') + x.querySelector('.truncate').textContent));
		assert.deepEqual(await tabs(), ['One', 'Two', 'Three']);
		// Pin the last one from its tab: it moves to the front.
		await page.hover('.tab-item:last-child');
		await page.click('.tab-item:last-child button[aria-label="Pin tab"]');
		assert.deepEqual(await settled(tabs, (t) => t[0] === '📌Three'), ['📌Three', 'One', 'Two']);
		// After a reload only the pinned tab is back (open tabs are per session).
		await saved(page);
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('.tab-item');
		assert.deepEqual((await tabs()).filter((t) => t.startsWith('📌')), ['📌Three']);
		// Right-click unpins.
		await page.click('.tab-item.tab-pinned', { button: 'right' });
		assert.equal((await settled(tabs, (t) => !t.some((x) => x.startsWith('📌')))).filter((t) => t.startsWith('📌')).length, 0);
		assert.deepEqual(errors, []);
	},

	async 'top bar: the note\'s controls beside the tabs, and tabs that stack'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.setViewport({ width: 1280, height: 800 });
		const titles = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'];
		const ids = await db(page, `return ${JSON.stringify(titles)}.map((t) => db.addMemoryObject(t, 'some words here').id);`);
		for (const id of ids) {
			await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror');
		}
		await noteShown(page, 'India', { errors });
		const bar = () =>
			page.evaluate(() => {
				const box = (el) => el?.getBoundingClientRect();
				// (A tab on its way into the stack shrinks away for a moment, inert: not counted.)
				const tabs = [...document.querySelectorAll('.tab-strip .tab-item:not([inert])')];
				const controls = box(document.querySelector('.note-bar-slot'));
				return {
					shown: tabs.map((t) => t.querySelector('.truncate').textContent),
					active: document.querySelector('.tab-strip .tab-item.tab-active:not([inert]) .truncate')?.textContent ?? null,
					stacked: [...document.querySelectorAll('.tab-stack-menu:not([inert]) .tab-stack-item')].map((t) => t.textContent.trim()),
					more: document.querySelector('.tab-stack')?.getAttribute('aria-label') ?? null,
					// No tab reaches under the stack control or the note's controls.
					overlap: tabs.some((t) => box(t).right > (box(document.querySelector('.tab-stack'))?.left ?? controls.left) + 0.5) || (box(document.querySelector('.tab-stack'))?.right ?? 0) > controls.left + 0.5,
					// Layout width: a tab arriving is scaled for a moment, which a bounding box would include.
					narrowest: Math.min(...tabs.map((t) => t.offsetWidth)),
					controlsInBar: !!document.querySelector('.tab-bar .note-bar-slot button[aria-label="More actions"]'),
					noteRow: document.querySelector('.note-top')?.getClientRects().length ?? 0,
					barHeight: document.querySelector('.tab-bar').offsetHeight,
					edited: !!document.querySelector('.note-edited')?.getClientRects().length,
					words: !!document.querySelector('.note-words')?.getClientRects().length
				};
			});
		// The controls are in the top bar, not in a row of the note.
		let now = await bar();
		assert.ok(now.controlsInBar, 'the note controls are not in the top bar');
		assert.equal(now.noteRow, 0, 'the note still shows its own header row');
		// Nine tabs don't fit beside them: the last ones are stacked, the open note's tab is not.
		assert.match(now.more ?? '', /^\d+ more tabs?$/, JSON.stringify(now));
		assert.equal(now.active, 'India', JSON.stringify(now));
		assert.equal(now.overlap, false, JSON.stringify(now));
		assert.ok(now.narrowest >= 88, `a tab is ${now.narrowest}px wide`);
		const shownBefore = now.shown.length;
		// Tabs that just arrived or moved into the stack slide for 160 ms, and the
		// stack control moves with them: a click aimed at it waits until they rest.
		const still = () => page.waitForFunction(() => document.querySelector('.tab-bar').getAnimations({ subtree: true }).length === 0, { timeout: 5000 });
		await still();
		// The stack lists the rest; arrow keys move, Enter opens, and the chosen tab is shown.
		await page.click('.tab-stack');
		await page.waitForSelector('.tab-stack-item');
		now = await bar();
		assert.equal(now.shown.length + now.stacked.length, titles.length, JSON.stringify(now));
		assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('tab-stack-item')), true, 'focus did not move into the stack');
		const second = now.stacked[1];
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await noteShown(page, second, { errors });
		now = await bar();
		assert.equal(now.active, second, JSON.stringify(now));
		assert.equal(now.shown.length, shownBefore);
		assert.equal(now.overlap, false, JSON.stringify(now));
		// Delete in the stack closes that tab.
		await still();
		await page.click('.tab-stack');
		await page.waitForSelector('.tab-stack-item');
		const gone = (await bar()).stacked[0];
		await page.keyboard.press('Delete');
		now = await settled(bar, (b) => !b.stacked.includes(gone) && !b.shown.includes(gone));
		assert.ok(!now.stacked.includes(gone) && !now.shown.includes(gone), `${gone} is still open`);
		await page.keyboard.press('Escape');
		assert.equal(await settled(() => page.$('.tab-stack-item'), (el) => el === null), null);
		// A narrower window: more are stacked, the text of the controls gives way, the icons stay.
		const height = now.barHeight;
		await page.setViewport({ width: 900, height: 800 });
		await still();
		now = await settled(bar, (b) => !b.overlap && b.edited === false && b.controlsInBar && b.shown.length < shownBefore && b.active === second);
		assert.equal(now.overlap, false, JSON.stringify(now));
		assert.equal(now.edited, false, 'the edited time still shows on a narrow bar');
		assert.ok(now.controlsInBar);
		assert.ok(now.shown.length < shownBefore, JSON.stringify(now));
		assert.equal(now.active, second);
		// A wide one: everything fits again, with the word count and the edited time.
		await page.setViewport({ width: 1900, height: 800 });
		await still();
		now = await settled(bar, (b) => b.more === null && b.edited && b.words);
		assert.equal(now.more, null, JSON.stringify(now));
		assert.ok(now.edited && now.words, JSON.stringify(now));
		// Another page: no note controls, and the bar keeps its height.
		await page.goto(`${BASE}/#/actions`, { waitUntil: 'load' });
		await page.waitForFunction(() => !document.querySelector('.note-bar-slot button'));
		assert.equal(await page.$eval('.tab-bar', (el) => el.offsetHeight), height);
		assert.deepEqual(errors, []);
	},

	async 'closing tabs: the next tab takes over, Home after the last, and the tabs hold still under the pointer'(browser) {
		const { page, errors } = await freshPage(browser);
		const ids = await db(page, `return ['One', 'Two', 'Three', 'Four'].map((t) => db.addMemoryObject(t, 'x').id);`);
		for (const id of ids) {
			await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
			await page.waitForSelector('main .ProseMirror');
		}
		// (A closed tab shrinks away for a moment, inert: not counted.)
		const tabs = () => page.$$eval('.tab-strip .tab-item:not([inert])', (t) => t.map((x) => x.querySelector('.truncate').textContent));
		const active = () => page.evaluate(() => document.querySelector('.tab-item.tab-active .truncate')?.textContent ?? null);
		const widths = () => page.$$eval('.tab-strip .tab-item:not([inert])', (t) => t.map((x) => Math.round(x.getBoundingClientRect().width)));
		// Switching tabs moves nothing: the open note's tab is no wider than it was.
		await page.mouse.move(700, 500);
		// Deliberate: the tabs settle once the pointer has left them.
		await sleep(300);
		const before = await widths();
		await clickOnTop(page, '.tab-strip .tab-item .truncate', 'Two');
		await noteShown(page, 'Two', { errors });
		await page.mouse.move(700, 500);
		assert.deepEqual(await settled(widths, (w) => JSON.stringify(w) === JSON.stringify(before)), before, 'the tabs changed width when another one became active');
		// Close Two's tab with the pointer: Three takes over.
		const close = async (title) => {
			const pt = await page.evaluate((title) => {
				const tab = [...document.querySelectorAll('.tab-strip .tab-item')].find((t) => t.textContent.includes(title));
				const r = tab.querySelector('button[aria-label="Close tab"]').getBoundingClientRect();
				return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
			}, title);
			await page.mouse.move(pt.x, pt.y);
			// Deliberate: the pointer rests on the tab, as a person's would.
			await sleep(150);
			await page.mouse.click(pt.x, pt.y);
			return pt;
		};
		const pt = await close('Two');
		await noteShown(page, 'Three', { errors });
		assert.deepEqual(await settled(tabs, (t) => t.length === 3), ['One', 'Three', 'Four']);
		// (The closed tab keeps its active look while it shrinks away.)
		assert.equal(await settled(active, (a) => a === 'Three'), 'Three');
		assert.equal(await page.$('main .ProseMirror') !== null, true);
		// The pointer hasn't moved: the tabs kept their width, so a close button is still under it.
		assert.deepEqual(await widths(), [before[1], before[1], before[1]], 'the tabs did not keep the closed tab\'s width under the pointer');
		assert.equal(
			await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), pt),
			'Close tab',
			'no close button under the pointer after closing'
		);
		// The last tab of the row hands over to the one before it.
		await close('Four');
		await noteShown(page, 'Three', { errors });
		assert.deepEqual(await tabs(), ['One', 'Three']);
		// The pointer leaves: the tabs settle.
		await page.mouse.move(700, 500);
		// Deliberate: the tabs settle once the pointer has left them.
		await sleep(400);
		// Closing the only remaining tabs ends on Home.
		await close('Three');
		await noteShown(page, 'One', { errors });
		await close('One');
		await page.waitForFunction(() => !location.hash.includes('/memory/') && document.querySelectorAll('.tab-strip .tab-item').length === 0, { timeout: 5000 });
		assert.deepEqual(errors, []);
	},

	async 'living notes: follow a topic, rewrite from its notes'(browser) {
		const { page, errors } = await freshPage(browser);
		const mod = (path) => `performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts')).replace('/db/store.ts', '${path}')`;
		// A stand-in remote provider: answers with a citation of the first source.
		await page.evaluate(`(async () => {
			const { inferenceRouter } = await import(${mod('/inference/index.ts')});
			window.__asked = [];
			inferenceRouter.register({
				capabilities: { id: 'test-remote', target: 'remote' },
				answerWithContext: async (input) => {
					window.__asked.push(input);
					return { ok: true, value: { answer: 'We launch in March [2]. Scope is fixed [1].', citations: [] } };
				}
			});
		})()`);
		const id = await db(page, `
			db.addMemoryObject('Kickoff', 'Launch moved to March. #falcon');
			db.addMemoryObject('Unrelated', 'Groceries.');
			const note = db.addMemoryObject('Falcon: what we know', 'My own line.');
			db.setLivingNote(note.id, { query: 'tag:falcon' });
			return note.id;
		`);
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('.living-bar');
		assert.match(await page.$eval('.living-bar', (e) => e.textContent.replace(/\s+/g, ' ')), /follows tag:falcon · 1 matching note · not written yet/);
		await page.click('[data-testid="living-update"]');
		await page.waitForFunction(() => document.querySelector('.living-bar')?.textContent.includes('Rewritten from 1 note'), { timeout: 10000 });
		const body = await db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id);
		assert.equal(body.trim(), 'We launch in March [[Kickoff]]. Scope is fixed.');
		// The rewrite started from the note's own text and only the matching note.
		const asked = await page.evaluate(() => window.__asked[0].context.map((c) => c.text.slice(0, 40)));
		assert.equal(asked.length, 2);
		assert.match(asked[0], /^CURRENT VERSION/);
		assert.match(asked[1], /^"Kickoff"/);
		await page.waitForFunction(() => document.querySelector('main .ProseMirror')?.textContent.includes('We launch in March'), { timeout: 10000 });
		// Nothing changed since: it isn't due on its own.
		assert.equal(await page.evaluate(`(async () => (await import(${mod('/living-notes.ts')})).maybeUpdateLivingNotes(Date.now() + 7 * 3600e3))()`), 0);
		assert.deepEqual(errors, []);
	},

	async 'knowledge graph: the agent walks links and the chat draws them'(browser) {
		const { page, errors } = await freshPage(browser);
		const mod = (path) => `performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts')).replace('/db/store.ts', '${path}')`;
		await db(page, `
			const plan = db.addMemoryObject('Q4 planning', 'With @Alice Chen. See [[Roadmap]].');
			db.addMemoryObject('Roadmap', 'Ship in March.');
			db.addActionItem({ text: 'Draft hiring plan', assignee: 'Alice Chen', memoryObjectId: plan.id });
		`);
		// What the agent's explore_graph tool returns, stored as a finished chat.
		const summary = await page.evaluate(`(async () => {
			const db = await import(${mod('/db/store.ts')});
			const gw = await import(${mod('/graph-walk.ts')});
			const read = (s) => { let v; s.subscribe((x) => (v = x))(); return v; };
			const g = gw.exploreGraph('Alice Chen', { notes: read(db.memoryObjects), projects: read(db.projects), todos: read(db.actionItems), decisions: read(db.decisions), questions: read(db.questions) });
			const session = { messages: [
				{ id: 'u', role: 'user', content: 'What is Alice working on?', createdAt: Date.now() },
				{ id: 'a', role: 'assistant', content: 'The hiring plan.', toolCalls: [{ id: 't', name: 'explore_graph', args: { start: 'Alice Chen' }, result: { found: true, start: g.start.label, nodes: g.nodes, edges: g.edges }, status: 'done' }], createdAt: Date.now() }
			], thinking: false, thinkingStatus: null, streamStats: null, error: null };
			localStorage.setItem('kurumi-agent-session-kg', JSON.stringify(session));
			localStorage.setItem('kurumi-agent-history', JSON.stringify([{ id: 'kg', title: 'Alice', createdAt: Date.now(), updatedAt: Date.now(), messageCount: 2 }]));
			return g.nodes.map((n) => n.id.split(':')[0]).join(',');
		})()`);
		assert.equal(summary, 'person,todo,note,note');
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('aside');
		await press(page, MOD, '`');
		await page.waitForSelector('.graph-fragment .node');
		assert.equal(await page.$$eval('.graph-fragment .node', (n) => n.length), 4);
		assert.match(await page.$eval('.tool-label', (e) => e.textContent), /Explored the graph from "Alice Chen"/);
		// A node opens what it stands for.
		await page.evaluate(() => [...document.querySelectorAll('.graph-fragment .node')].find((n) => n.textContent.includes('Roadmap')).dispatchEvent(new MouseEvent('click', { bubbles: true })));
		await page.waitForFunction(() => location.hash.includes('/memory/'));
		assert.deepEqual(errors, []);
	},

	async 'agent: knows the vault and the open note, edits one place, shows the diff with undo'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => localStorage.setItem('kurumi-openai-key', 'sk-test'));
		const id = await db(page, `
			const f = db.addFolder('Projects');
			db.addMemoryObject('Budget', 'Numbers, see [[Falcon plan]].');
			return db.addMemoryObject('Falcon plan', '# Plan\\n\\nIntro.\\n\\n## Goals\\n\\n- ship it\\n- keep it small\\n\\n## Risks\\n\\nNone yet.\\n', f.id).id;
		`);
		const body = () => db(page, `return db.getMemoryObject(arg).bodyMarkdown;`, id);
		const original = await body();
		// Stand in for the model: read a section, edit one line (plus a call that doesn't fit its tool), then answer.
		const requests = [];
		const local = [];
		const call = (index, cid, name, args) => ({ choices: [{ delta: { tool_calls: [{ index, id: cid, function: { name, arguments: JSON.stringify(args) } }] } }] });
		const say = (text) => [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 600 } } }];
		const script = [
			[call(0, 'c1', 'read_note', { note: id, section: 'Goals' }), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }],
			[call(0, 'c2', 'edit_note', { note: id, find: '- ship it', replace: '- ship it in March' }), call(1, 'c3', 'read_note', { note: 5 }), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }],
			say('Done: [[Falcon plan]] now says March.'),
			say('Three to five words'),
			say('Sure.')
		];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST' };
			const stream = (chunks) => req.respond({ status: 200, contentType: 'text/event-stream', headers: cors, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n' });
			if (req.url() === 'http://localhost:11434/v1/chat/completions') {
				if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
				local.push({ auth: req.headers().authorization ?? null, body: JSON.parse(req.postData()) });
				return stream(say('Hello from your own machine.'));
			}
			if (!req.url().startsWith('https://api.openai.com/v1/chat/completions')) return req.continue();
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			const sent = JSON.parse(req.postData());
			// The title for the conversation is asked for on the side; it isn't part of it.
			const titling = /^Write a title/.test(sent.messages[0].content);
			if (!titling) requests.push(sent);
			const chunks = titling ? say('Falcon in March') : script[requests.length - 1 + (requests.length > 3 ? 1 : 0)];
			stream(chunks);
		});
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		await press(page, MOD, '`');
		await page.waitForSelector('textarea[aria-label="Message the agent"]');
		await page.type('textarea[aria-label="Message the agent"]', 'Make the first goal say March');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-change]');
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('now says March')));

		// It was told about the vault and the note on screen, and given the tools to read and edit
		const first = requests[0].messages;
		assert.match(first[0].content, /^You are Kurumi, the assistant built into/);
		assert.match(first[1].content, /^<kurumi-context>\nVault "[^"]+": 2 notes in 1 folders\. Today is \d{4}-\d\d-\d\d\./);
		assert.match(first[1].content, /- Projects\/ \(1\)\n- \(no folder\) \(1\)/);
		assert.match(first[1].content, new RegExp(`The user is looking at the note "Falcon plan" \\[${id}\\] in Projects\\.`));
		assert.match(first[1].content, /Headings: # Plan, ## Goals, ## Risks\nLinked from: Budget\n/);
		assert.match(first[1].content, /<\/kurumi-context>\n\nMake the first goal say March$/);
		const offered = requests[0].tools.map((t) => t.function.name);
		for (const name of ['read_note', 'list_notes', 'edit_note', 'add_study_cards', 'explore_graph', 'search_memory']) assert.ok(offered.includes(name), name);
		assert.ok(!offered.includes('propose_todo'));
		// It read only the section it asked for
		const read = JSON.parse(requests[1].messages.at(-1).content);
		assert.equal(read.text, '## Goals\n\n- ship it\n- keep it small\n');
		assert.deepEqual(read.headings, ['# Plan', '## Goals', '## Risks']);
		// The edit changed one line; the call that didn't fit its tool was refused, not run
		assert.equal(await body(), original.replace('- ship it', '- ship it in March'));
		const [edited, refused] = requests[2].messages.slice(-2).map((m) => JSON.parse(m.content));
		assert.deepEqual([edited.ok, edited.linesAdded, edited.linesRemoved], [true, 1, 1]);
		assert.deepEqual(refused, { ok: false, error: 'note must be text' });
		// Nothing said earlier is rewritten: each request starts with the one before it
		for (const [at, later] of requests.slice(1, 3).entries()) {
			assert.deepEqual(later.messages.slice(0, requests[at].messages.length), requests[at].messages);
		}
		// The person sees what changed, and what the model was told
		const change = await page.$eval('[data-change]', (e) => ({ stat: e.querySelector('.change-stat').textContent.replace(/\s+/g, ' '), add: e.querySelector('.change-lines .add').textContent.trim(), remove: e.querySelector('.change-lines .remove').textContent.trim() }));
		assert.deepEqual(change, { stat: '+1 −1', add: '+ - ship it in March', remove: '− - ship it' });
		assert.match(await page.$eval('[data-context-toggle]', (e) => e.textContent), /Kurumi sees: Vault · Folders · Recent notes · Open note/);
		assert.match(await page.$eval('.context-usage', (e) => e.textContent.replace(/\s+/g, ' ')), /1\.2k in · 40 out · 50% cached/);
		// Undo puts the line back, from the card
		await clickText(page, '.change-undo', 'Undo');
		await page.waitForFunction(() => document.querySelector('[data-change] .change-undone'));
		assert.equal(await body(), original);

		// A second message: the same instructions, the same history, and no second map of the vault
		await page.type('textarea[aria-label="Message the agent"]', 'Thanks');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('Sure.')));
		const last = requests.at(-1).messages;
		assert.deepEqual(last.slice(0, requests[2].messages.length), requests[2].messages);
		assert.deepEqual(last.slice(-2), [{ role: 'assistant', content: 'Done: [[Falcon plan]] now says March.' }, { role: 'user', content: 'Thanks' }]);

		// Your own model: any OpenAI-compatible address, no key needed
		await page.click('[data-model-picker]');
		await clickText(page, '.k-menu-item', 'Your own model');
		await page.waitForSelector('.custom-model');
		await page.type('.custom-model input[aria-label="Model name"]', 'qwen3:14b');
		await clickText(page, '.custom-model button', 'Use this model');
		await page.waitForFunction(() => document.querySelector('[data-model-picker]').textContent.includes('qwen3:14b'));
		await page.type('textarea[aria-label="Message the agent"]', 'Are you local?');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('Hello from your own machine.')));
		const mine = local.find((r) => !/^Write a title/.test(r.body.messages[0].content));
		assert.equal(mine.body.model, 'qwen3:14b');
		assert.equal(mine.auth, null);
		// The conversation carries over to the other model as it stands
		assert.deepEqual(mine.body.messages.slice(0, last.length), last);
		assert.deepEqual(errors, []);
	},

	async 'references: rename and merge in place, topics and projects, add a person and an event'(browser) {
		const { page, errors } = await freshPage(browser);
		const ids = await db(page, `
			const a = db.addMemoryObject('Kickoff', 'Met @Ana Lopez and @Anna Lopez about #falcon and #Falcon-project.');
			const b = db.addMemoryObject('Budget', 'Numbers for #falcon-project, ask @Ana Lopez. #finance');
			db.addMemoryObject('Sources', 'The [report.pdf](blob:abc123) backs [[Kickoff]] and the [[Risk register]].');
			db.updateMemoryObject(a.id, { topics: ['Hiring', 'Recruiting'], projects: ['Falcon'] });
			db.updateMemoryObject(b.id, { topics: ['Recruiting'], projects: ['Project Falcon'] });
			return [a.id, b.id];
		`);
		const bodies = () => db(page, `return arg.map((id) => db.getMemoryObject(id)).map((m) => ({ body: m.bodyMarkdown, topics: m.topics, projects: m.projects }));`, ids);
		const rows = () => page.$$eval('[data-ref]', (els) => els.map((e) => `${e.dataset.ref}:${e.querySelector('.item-count').textContent.trim()}`));
		// Fields take the focus a frame after they appear
		const focused = (selector) => page.waitForFunction((sel) => document.activeElement?.matches(sel), {}, selector);
		const act = async (name, action) => {
			await page.hover(`[data-ref="${name}"] .ref-row`);
			await page.click(`[data-ref="${name}"] [data-action="${action}"]`);
		};
		await page.goto(`${BASE}/#/references`, { waitUntil: 'load' });
		await page.waitForSelector('[data-ref="falcon"]');
		assert.deepEqual(await page.$$eval('.tabs button', (b) => b.map((x) => x.textContent.replace(/\s+/g, ' ').trim())), ['Tags 3', 'People 2', 'Topics 2', 'Projects 2', 'Organizations 0', 'Dates 0', 'Web links 0', 'Files 1', 'Unwritten 1']);

		// Rename a tag where it is listed: the notes follow
		await act('finance', 'rename');
		await focused('.rename input');
		await page.keyboard.type('Money!');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-ref="money"]');
		assert.match((await bodies())[1].body, /#money$/);
		// Merge one tag into another, picked from the others
		await act('falcon-project', 'merge');
		await focused('.merge input');
		assert.deepEqual(await page.$$eval('[data-merge-target]', (b) => b.map((x) => x.dataset.mergeTarget)), ['falcon', 'money']);
		await page.keyboard.type('fal');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => !document.querySelector('[data-ref="falcon-project"]'));
		assert.deepEqual(await rows(), ['falcon:2 notes', 'money:1 note']);
		assert.deepEqual((await bodies()).map((b) => b.body), ['Met @Ana Lopez and @Anna Lopez about #falcon and #falcon.', 'Numbers for #falcon, ask @Ana Lopez. #money']);
		// One undo takes the merge back
		await press(page, MOD, 'z');
		await page.waitForSelector('[data-ref="falcon-project"]');
		assert.match((await bodies())[1].body, /#falcon-project/);

		// Topics and projects are listed and tidied the same way
		await clickText(page, '.tabs button', 'Topics');
		await page.waitForSelector('[data-ref="Recruiting"]');
		assert.deepEqual((await rows()).sort(), ['Hiring:1 note', 'Recruiting:2 notes']);
		await act('Hiring', 'merge');
		await page.click('[data-merge-target="Recruiting"]');
		await page.waitForFunction(() => !document.querySelector('[data-ref="Hiring"]'));
		assert.deepEqual((await bodies()).map((b) => b.topics), [['Recruiting'], ['Recruiting']]);
		await clickText(page, '.tabs button', 'Projects');
		await page.waitForSelector('[data-ref="Project Falcon"]');
		// Renaming onto a name that exists merges the two
		await act('Project Falcon', 'rename');
		await focused('.rename input');
		await page.keyboard.type('Falcon');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => !document.querySelector('[data-ref="Project Falcon"]'));
		assert.deepEqual(await rows(), ['Falcon:2 notes']);

		// People: a duplicate merged, mentions rewritten; and someone no note mentions yet
		await clickText(page, '.tabs button', 'People');
		await page.waitForSelector('[data-ref="Anna Lopez"]');
		await act('Anna Lopez', 'merge');
		await page.click('[data-merge-target="Ana Lopez"]');
		await page.waitForFunction(() => !document.querySelector('[data-ref="Anna Lopez"]'));
		assert.match((await bodies())[0].body, /^Met @Ana Lopez and @Ana Lopez about/);
		await page.click('[data-add="person"]');
		await focused('.add-form input');
		await page.keyboard.type('Ben Okri');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-ref="Ben Okri"]');
		// An event, added on its day
		await clickText(page, '.tabs button', 'Dates');
		await page.click('[data-add="event"]');
		await page.waitForSelector('.add-form input[type="date"]');
		await page.$eval('.add-form input[type="date"]', (e) => { e.value = '2027-01-15'; e.dispatchEvent(new Event('input', { bubbles: true })); });
		await page.type('.add-form input:not([type="date"])', 'Falcon launch');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => document.querySelector('.content').innerText.includes('Falcon launch'));
		const events = await db(page, `let ev; db.events.subscribe((v) => (ev = v))(); return ev.map((e) => e.date + ' ' + e.title);`);
		assert.deepEqual(events, ['2027-01-15 Falcon launch']);

		// A topic that is a company moves to Organizations; a tag can be taken off every note (its word stays)
		await clickText(page, '.tabs button', 'Topics');
		await page.waitForSelector('[data-ref="Recruiting"]');
		await act('Recruiting', 'organization');
		await page.waitForFunction(() => !document.querySelector('[data-ref="Recruiting"]'));
		await clickText(page, '.tabs button', 'Organizations');
		await page.waitForSelector('[data-ref="Recruiting"]');
		assert.deepEqual(await rows(), ['Recruiting:2 notes']);
		await act('Recruiting', 'remove');
		await page.waitForFunction(() => !document.querySelector('[data-ref="Recruiting"]'));
		await clickText(page, '.tabs button', 'Tags');
		await page.waitForSelector('[data-ref="money"]');
		await act('money', 'remove');
		await page.waitForFunction(() => !document.querySelector('[data-ref="money"]'));
		assert.match((await bodies())[1].body, /ask @Ana Lopez\. money$/);
		await press(page, MOD, 'z');
		await page.waitForSelector('[data-ref="money"]');
		assert.match((await bodies())[1].body, /#money$/);

		// Files the notes hold, and the note nobody has written yet: one click writes it
		await clickText(page, '.tabs button', 'Files');
		await page.waitForSelector('[data-file="report.pdf"]');
		assert.equal(await page.$eval('[data-file="report.pdf"] .in-notes', (e) => e.textContent.trim()), 'Sources');
		await clickText(page, '.tabs button', 'Unwritten');
		await page.waitForSelector('[data-unwritten="Risk register"]');
		assert.deepEqual(await page.$$eval('[data-unwritten]', (els) => els.map((e) => e.dataset.unwritten)), ['Risk register']);
		await page.click('[data-unwritten="Risk register"] [data-action="write"]');
		await page.waitForFunction(() => location.hash.includes('/memory/'));
		await page.waitForSelector('main .ProseMirror');
		assert.equal(await page.$eval('[data-note-title]', (e) => e.value ?? e.textContent), 'Risk register');
		// On a note, a topic is added and removed by hand
		await page.click('[data-add-topic]');
		await focused('.adding input');
		await page.keyboard.type('Risk');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-topic="Risk"]');
		await page.click('[data-topic="Risk"] button');
		await page.waitForFunction(() => !document.querySelector('[data-topic="Risk"]'));
		assert.deepEqual(errors, []);
	},

	async 'small comforts: related notes without a model, study from a note, formulas in questions, ask about a selection'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => localStorage.setItem('kurumi-openai-key', 'sk-test'));
		const id = await db(page, `
			db.addMemoryObject('Kickoff', 'With @Ana Lopez about #falcon.');
			db.addMemoryObject('Groceries', 'Milk. #home');
			return db.addMemoryObject('Ridge', 'Notes with @Ana Lopez. #falcon\\n\\nThe penalty shrinks the weights towards zero.\\n\\n<details>\\n<summary>What is $x^2$ at 3?</summary>\\n\\nNine.\\n\\n</details>\\n').id;
		`);
		const requests = [];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (!req.url().startsWith('https://api.openai.com/v1/chat/completions')) return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			const sent = JSON.parse(req.postData());
			if (!/^Write a title/.test(sent.messages[0].content)) requests.push(sent.messages.at(-1).content);
			const chunks = [{ choices: [{ delta: { content: 'It keeps weights small.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
			req.respond({ status: 200, contentType: 'text/event-stream', headers: cors, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n' });
		});
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		// Related: the note that shares a person and a tag, said so, with no model loaded; the unrelated one isn't there
		await page.waitForSelector('[data-related="Kickoff"]');
		assert.deepEqual(await page.$$eval('[data-related]', (els) => els.map((e) => e.dataset.related)), ['Kickoff']);
		assert.match(await page.$eval('[data-related="Kickoff"]', (e) => e.textContent), /@ana lopez · #falcon/);
		// Sharing a lot is not being a copy: only notes alike in meaning are offered as duplicates
		assert.equal(await page.$('.duplicate-hint'), null);

		// Select a passage, open the assistant: it offers what fits a selection, and "this" is the passage
		// (by keyboard, from the end of the sentence back to its start: a triple click selects nothing in the
		// pipeline's Chrome on Linux)
		const sentence = 'The penalty shrinks the weights towards zero.';
		await caretAfter(page, sentence);
		await page.keyboard.down('Shift');
		for (let i = 0; i < sentence.length; i++) await page.keyboard.press('ArrowLeft');
		await page.keyboard.up('Shift');
		await page.waitForFunction(() => getSelection().toString().includes('penalty'));
		await press(page, MOD, '`');
		await page.waitForSelector('[data-selection]');
		assert.match(await page.$eval('[data-selection]', (e) => e.textContent), /The penalty shrinks the weights towards zero\./);
		assert.deepEqual(await page.$$eval('.starter', (b) => b.map((x) => x.textContent.trim())), ['Explain this', 'Make this shorter and clearer', 'Turn this into a study card', 'What else do my notes say about this?']);
		await clickText(page, '.starter', 'Explain this');
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('keeps weights small')));
		assert.match(requests[0], /"this" in their message means it:\n<selection>\nThe penalty shrinks the weights towards zero\.\n<\/selection>\n<\/kurumi-context>\n\nExplain this$/);
		assert.equal(await page.$('[data-selection]'), null);
		await page.click('button[aria-label="Close agent pane"]');

		// Study this note: straight into its card, and the formula in the question is drawn
		// (once the pane has gone: while it closes, the note widens and the button moves from under the pointer)
		await page.waitForFunction(() => !document.querySelector('button[aria-label="Close agent pane"]'));
		await page.$eval('[data-study-note]', (b) => b.click());
		await page.waitForFunction(() => location.hash.startsWith('#/study'));
		await page.waitForSelector('[data-testid="study-front"] .katex');
		assert.match(await page.$eval('[data-testid="study-front"]', (e) => e.textContent), /What is/);
		await page.keyboard.press('Space');
		await page.waitForSelector('[data-testid="study-back"]');
		await page.keyboard.press('3');
		// The sidebar counts what is due: nothing right after learning, one once its time has come
		const due = () => page.$eval('aside a[href="/study"]', (a) => a.textContent.replace(/\s+/g, ' ').trim());
		assert.equal(await due(), 'Study');
		await page.evaluate(async () => {
			const base = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts'));
			const db = await import(base);
			const scheduler = await import(base.replace('/db/store.ts', '/study/scheduler.ts'));
			let cards; db.studyCards.subscribe((v) => (cards = v))();
			const card = Object.values(cards)[0];
			const past = new Date(Date.now() - 3 * 86400000);
			db.saveStudyReview({ id: card.id, noteId: card.noteId, vaultId: card.vaultId, memory: scheduler.grade(scheduler.newMemory(past), 'good', past), seen: card.seen }, { id: 'x:test', date: '2026-01-01', remembered: true, learned: false, points: 0 });
		});
		assert.equal(await settled(due, (text) => text !== 'Study', 12000), 'Study 1');
		assert.deepEqual(errors, []);
	},

	async 'assistant reorganises with a plan to approve; Ask uses your own model; history shows what changed'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => {
			localStorage.setItem('kurumi-agent-custom', JSON.stringify({ url: 'http://localhost:11434/v1', model: 'qwen3:14b' }));
			localStorage.setItem('kurumi-agent-model', 'custom');
			localStorage.setItem('kurumi-local-inference', JSON.stringify({ enabled: false }));
		});
		const ids = await db(page, `return ['Falcon plan', 'Falcon budget', 'A', 'B', 'C', 'D', 'E', 'F'].map((t, i) => db.addMemoryObject(t, i === 0 ? 'Falcon ships in March.' : 'Text ' + t).id);`);
		const folderOf = () => db(page, `let fs; db.folders.subscribe((v) => (fs = v))(); const path = (id) => { const out = []; for (let f = fs.find((x) => x.id === id); f; f = fs.find((x) => x.id === f.parentId)) out.unshift(f.name); return out.join('/'); }; return arg.map((id) => path(db.getMemoryObject(id).folderId));`, ids);
		const chat = [];
		const call = (name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c' + chat.length, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }];
		const say = (text) => [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (req.url() !== 'http://localhost:11434/v1/chat/completions') return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			const sent = JSON.parse(req.postData());
			const system = sent.messages[0].content;
			let chunks;
			if (/^Write a title/.test(system)) chunks = say('Tidying up');
			else if (/^You answer questions about a user's own notes/.test(system)) chunks = say('It ships in March [1].');
			else {
				chat.push(sent);
				const last = sent.messages.at(-1);
				if (last.role === 'tool') chunks = say(last.content.includes('waiting') ? 'I proposed moving six notes to Archive.' : 'Moved both to Projects/Falcon.');
				else if (/Falcon/.test(last.content)) chunks = call('move_notes', { notes: [ids[0], 'Falcon budget'], folder: 'Projects/Falcon', createFolder: true });
				else chunks = call('move_notes', { notes: ids.slice(2), folder: 'Archive', createFolder: true });
			}
			req.respond({ status: 200, contentType: 'text/event-stream', headers: cors, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n' });
		});
		await page.goto(`${BASE}/#/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');

		// Ask Kurumi answers with the model chosen for the assistant, and cites the note
		const asked = await page.evaluate(async (id) => {
			const base = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts'));
			const agent = await import(base.replace('/db/store.ts', '/agent.ts'));
			return agent.answerFromNotes('When does Falcon ship?', [{ memoryId: id, text: '# Falcon plan\nFalcon ships in March.' }, { memoryId: 'other', text: '# Other\nNothing.' }]);
		}, ids[0]);
		assert.deepEqual(asked, { answer: 'It ships in March [1].', citations: [ids[0]], model: 'qwen3:14b' });

		// Two notes: moved at once, into a folder made on the way, with Undo on the card
		await press(page, MOD, '`');
		await page.waitForSelector('textarea[aria-label="Message the agent"]');
		await page.type('textarea[aria-label="Message the agent"]', 'File the Falcon notes');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-plan="applied"]');
		assert.deepEqual((await folderOf()).slice(0, 3), ['Projects/Falcon', 'Projects/Falcon', '']);
		assert.ok(chat[0].tools.some((t) => t.function.name === 'move_notes') && chat[0].tools.some((t) => t.function.name === 'set_properties'));
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('Moved both')));
		// Six notes: a plan first. Nothing moves until it is approved; then one Undo takes all of it back
		await page.type('textarea[aria-label="Message the agent"]', 'Archive the rest');
		await page.keyboard.press('Enter');
		await page.waitForSelector('[data-plan="pending"]');
		assert.match(await page.$eval('[data-plan="pending"]', (e) => e.textContent.replace(/\s+/g, ' ')), /6 notes → Archive/);
		assert.deepEqual((await folderOf()).slice(2), ['', '', '', '', '', '']);
		assert.match(chat.at(-1).messages.at(-1).content, /Nothing has moved yet/);
		await page.click('[data-plan-apply]');
		assert.deepEqual(await settled(async () => (await folderOf()).slice(2), (f) => f[0] === 'Archive'), Array(6).fill('Archive'));
		// (the second card's Undo; the first move stays)
		await page.evaluate(() => [...document.querySelectorAll('[data-plan="applied"] .change-undo')].at(-1).click());
		assert.deepEqual(await settled(async () => (await folderOf()).slice(2), (f) => f[0] === ''), Array(6).fill(''));
		await page.click('button[aria-label="Close agent pane"]');

		// History: what has changed since an earlier version
		await db(page, `db.updateMemoryObject(arg, { bodyMarkdown: 'Falcon ships in April.\\n\\nNew line.' });`, ids[0]);
		await page.goto(`${BASE}/#/memory/${ids[0]}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		await page.click('button[aria-label="Version history"]');
		await page.waitForSelector('[data-show-changes]');
		await page.click('[data-show-changes]');
		assert.match(await page.$eval('.preview', (e) => e.innerText), /This is the note as it is now\./);
		await page.keyboard.press('ArrowDown');
		await page.waitForSelector('[data-version-changes]');
		const lines = await page.$$eval('[data-version-changes] span', (els) => els.map((e) => e.className[0] + e.textContent.trim()));
		assert.ok(lines.includes('r− Falcon ships in March.') && lines.includes('a+ Falcon ships in April.') && lines.includes('a+ New line.'), JSON.stringify(lines));
		assert.deepEqual(errors, []);
	},

	async 'agent on a phone: hold to talk, let go to send, hear the answer'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
		// Speech is turned into text by the remote provider here (the on-device model would be a download).
		await page.evaluate(() => {
			localStorage.setItem('kurumi-openai-key', 'sk-test');
			localStorage.setItem('kurumi-local-inference', JSON.stringify({ enabled: false }));
		});
		// A microphone that hums, and a player that counts what it is asked to play.
		await page.evaluateOnNewDocument(() => {
			navigator.mediaDevices.getUserMedia = async () => {
				const audio = new AudioContext();
				const out = audio.createMediaStreamDestination();
				const tone = audio.createOscillator();
				tone.connect(out);
				tone.start();
				return out.stream;
			};
			window.__played = [];
			HTMLMediaElement.prototype.play = function () {
				window.__played.push(this.src.startsWith('data:') ? 'silence' : 'speech');
				if (!this.src.startsWith('data:')) setTimeout(() => this.onended?.(new Event('ended')), 600);
				return Promise.resolve();
			};
		});
		const heard = ['What is due today', '', 'And tomorrow'];
		const calls = { transcribe: 0, chat: [], speech: [] };
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			const url = req.url();
			if (!url.startsWith('https://api.openai.com/v1/')) return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			if (url.includes('/audio/transcriptions')) return req.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ text: heard[calls.transcribe++] ?? '' }) });
			if (url.includes('/audio/speech')) {
				calls.speech.push(JSON.parse(req.postData()).input);
				return req.respond({ status: 200, contentType: 'audio/mpeg', headers: cors, body: Buffer.from([0xff, 0xfb, 0x90, 0x00]) });
			}
			const sent = JSON.parse(req.postData());
			const titling = /^Write a title/.test(sent.messages[0].content);
			if (!titling) calls.chat.push(sent.messages.at(-1).content);
			const text = titling ? 'Due today' : calls.chat.length === 1 ? '## Today\n\nOne thing: **send the draft** to [[Ana]].' : 'Nothing tomorrow.';
			const chunks = [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
			req.respond({ status: 200, contentType: 'text/event-stream', headers: cors, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n' });
		});
		await page.reload({ waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		// One tap from the top bar
		await page.click('[data-open-agent]');
		await page.waitForSelector('[data-talk-button]');
		const state = () => page.$eval('[data-talk]', (e) => e.dataset.talk);
		const hint = () => page.$eval('.talk-hint', (e) => e.textContent.replace(/\s+/g, ' ').trim());
		const point = async () => {
			const box = await (await page.$('[data-talk-button]')).boundingBox();
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		};
		assert.equal(await hint(), 'Hold to talk, or tap');
		// It is a thumb-sized target
		assert.ok((await (await page.$('[data-talk-button]')).boundingBox()).width >= 64);

		// Hold, speak, let go: what was said is sent, and the answer is read aloud as words
		let at = await point();
		await page.mouse.move(at.x, at.y);
		await page.mouse.down();
		await page.waitForFunction(() => document.querySelector('[data-talk]').dataset.talk === 'recording');
		assert.match(await hint(), /0:0\d · let go to send, slide away to cancel/);
		await sleep(700);
		await page.mouse.up();
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('send the draft')));
		assert.match(calls.chat[0], /What is due today$/);
		await settled(() => calls.speech.length, (n) => n === 1);
		assert.deepEqual(calls.speech, ['Today. One thing: send the draft to Ana.']);
		// The player was started inside the press (phones allow sound only then), and then played the answer
		assert.deepEqual(await settled(() => page.evaluate(() => window.__played), (p) => p.includes('speech')), ['silence', 'speech']);
		await page.waitForFunction(() => document.querySelector('.talk-hint').textContent.includes('Hold to talk'));

		// Slide away and let go: nothing is sent
		at = await point();
		await page.mouse.move(at.x, at.y);
		await page.mouse.down();
		await page.waitForFunction(() => document.querySelector('[data-talk]').dataset.talk === 'recording');
		await sleep(500);
		await page.mouse.move(at.x, at.y - 200, { steps: 4 });
		await page.mouse.up();
		assert.equal(await settled(state, (s) => s === 'idle'), 'idle');
		assert.equal(calls.transcribe, 1);

		// Nothing made out: said so, nothing sent
		at = await point();
		await page.mouse.move(at.x, at.y);
		await page.mouse.down();
		await page.waitForFunction(() => document.querySelector('[data-talk]').dataset.talk === 'recording');
		await sleep(600);
		await page.mouse.up();
		await page.waitForFunction(() => document.querySelector('.notice-toast')?.textContent.includes('didn’t catch that'));
		assert.equal(calls.chat.length, 1);

		// A tap keeps listening hands-free; the next tap sends. With answers read aloud switched off, it stays quiet
		await page.click('[data-speak-toggle]');
		assert.equal(await page.$eval('[data-speak-toggle]', (e) => e.getAttribute('aria-pressed')), 'false');
		at = await point();
		await page.mouse.click(at.x, at.y);
		await page.waitForFunction(() => document.querySelector('.talk-hint').textContent.includes('tap to send'));
		await sleep(600);
		await page.mouse.click(at.x, at.y);
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('Nothing tomorrow.')));
		assert.match(calls.chat[1], /And tomorrow$/);
		await sleep(400);
		assert.equal(calls.speech.length, 1);
		assert.deepEqual(errors, []);
	},

	async 'agent with Claude: cached instructions, tool input checked, its reasoning replayed as it came'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => {
			localStorage.setItem('kurumi-anthropic-key', 'sk-ant-test');
			localStorage.setItem('kurumi-agent-model', 'claude-opus-5-5');
		});
		const id = await db(page, `return db.addMemoryObject('Falcon plan', '# Plan\\n\\nShip in March.\\n').id;`);
		// Stand in for Anthropic's Messages API (the real SDK runs in the page).
		const requests = [];
		const events = (list) => list.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
		const start = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, cache_read_input_tokens: 900, cache_creation_input_tokens: 60, output_tokens: 1 } } };
		const end = (reason) => [{ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 30 } }, { type: 'message_stop' }];
		const block = (index, content_block, deltas) => [{ type: 'content_block_start', index, content_block }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }];
		const script = [
			[
				start,
				...block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'sig-abc' }]),
				...block(1, { type: 'tool_use', id: 'toolu_1', name: 'read_note', input: {} }, [{ type: 'input_json_delta', partial_json: '{"note":' }, { type: 'input_json_delta', partial_json: `"${id}"}` }]),
				...end('tool_use')
			],
			[start, ...block(0, { type: 'text', text: '' }, [{ type: 'text_delta', text: 'It ships ' }, { type: 'text_delta', text: 'in March.' }]), ...end('end_turn')]
		];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (!req.url().startsWith('https://api.anthropic.com/v1/messages')) return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			const sent = JSON.parse(req.postData());
			const titling = typeof sent.system?.[0]?.text === 'string' && sent.system[0].text.startsWith('Write a title');
			if (!titling) requests.push({ headers: req.headers(), body: sent });
			req.respond({ status: 200, contentType: 'text/event-stream', headers: cors, body: events(titling ? script[1] : script[requests.length - 1]) });
		});
		await page.goto(`${BASE}/#/`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="home-page"]');
		await press(page, MOD, '`');
		await page.waitForSelector('textarea[aria-label="Message the agent"]');
		assert.match(await page.$eval('[data-model-picker]', (e) => e.textContent), /Claude Opus 5\.5/);
		await page.type('textarea[aria-label="Message the agent"]', 'When does Falcon ship?');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant')].some((m) => m.textContent.includes('It ships in March.')), { timeout: 20000 });

		const [one, two] = requests;
		// However the SDK presents the key, it is the one from this device and goes nowhere else
		assert.ok([one.headers['x-api-key'], one.headers.authorization].some((h) => h?.endsWith('sk-ant-test')));
		assert.match(one.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
		assert.equal(one.body.model, 'claude-opus-5-5');
		assert.equal(one.body.stream, true);
		assert.equal(one.body.fallbacks, 'default');
		assert.deepEqual(one.body.output_config, { effort: 'medium' });
		assert.equal(one.body.thinking, undefined);
		assert.equal(one.body.temperature, undefined);
		// The instructions are one cached block; the conversation is cached as it grows
		assert.equal(one.body.system.length, 1);
		assert.deepEqual(one.body.system[0].cache_control, { type: 'ephemeral' });
		assert.deepEqual(one.body.cache_control, { type: 'ephemeral' });
		assert.match(one.body.system[0].text, /^You are Kurumi/);
		assert.doesNotMatch(one.body.system[0].text, /\d{4}-\d\d-\d\d/, 'a date in the instructions would break the cache every day');
		assert.ok(one.body.tools.every((t) => t.eager_input_streaming === true && t.input_schema.type === 'object'));
		assert.match(one.body.messages[0].content, /^<kurumi-context>\nVault /);
		// Second request: same instructions and tools, its own turn back exactly as it came, the result after it
		assert.deepEqual(two.body.system, one.body.system);
		assert.deepEqual(two.body.tools, one.body.tools);
		assert.deepEqual(two.body.messages[0], one.body.messages[0]);
		assert.deepEqual(two.body.messages[1], { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig-abc' }, { type: 'tool_use', id: 'toolu_1', name: 'read_note', input: { note: id } }] });
		assert.equal(two.body.messages[2].content[0].type, 'tool_result');
		assert.equal(two.body.messages[2].content[0].tool_use_id, 'toolu_1');
		assert.match(two.body.messages[2].content[0].content, /Ship in March/);
		assert.match(await page.$eval('.context-usage', (e) => e.textContent.replace(/\s+/g, ' ')), /2\.0k in · 60 out · 90% cached/);
		assert.deepEqual(errors, []);
	},

	async 'workflows: run with read-only tools, report saved as a note'(browser) {
		const { page, errors } = await freshPage(browser);
		await page.evaluate(() => {
			localStorage.setItem('kurumi-openai-key', 'sk-test');
			localStorage.setItem('kurumi-labs', '1');
		});
		// Stand in for OpenAI: first a tool round (one allowed, one not), then the report.
		const requests = [];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (!req.url().startsWith('https://api.openai.com/v1/chat/completions')) return req.continue();
			const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST' };
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
			const body = JSON.parse(req.postData());
			requests.push(body);
			const sse = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
			const first = requests.length === 1;
			const chunks = first
				? [
						{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'propose_todo', arguments: '{"text":"Send the Q4 plan","reason":"From the kickoff"}' } }] } }] },
						{ choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'create_memory', arguments: '{"title":"Sneaky","body":"x"}' } }] } }] },
						{ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
					]
				: [{ choices: [{ delta: { content: '## This week\n\nFalcon is on track.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
			req.respond({ status: 200, contentType: 'text/event-stream', headers: cors, body: sse(chunks) });
		});
		await page.goto(`${BASE}/#/workflows`, { waitUntil: 'load' });
		await page.waitForSelector('main .k-page-title');
		await clickText(page, 'main button', 'Monday planning');
		await page.waitForSelector('textarea[aria-label="Instructions"]');
		await clickText(page, 'main form button', 'Create');
		await page.waitForSelector('[data-testid="run-workflow"]');
		assert.match(await page.$eval('.workflow .meta', (e) => e.textContent), /Every Monday at 08:30 · next/);
		await page.click('[data-testid="run-workflow"]');
		await page.waitForFunction(() => document.querySelector('.workflow .last')?.textContent.includes('Last run'), { timeout: 15000 });
		// Only read tools + propose_todo were offered.
		assert.deepEqual(requests[0].tools.map((t) => t.function.name).sort(), ['about', 'explore_graph', 'list_action_items', 'list_notes', 'propose_todo', 'read_note', 'search_memory', 'search_people', 'search_topics']);
		assert.match(requests[0].messages[0].content, /scheduled workflow "Monday planning"/);
		const state = await db(page, `
			let ms; db.memoryObjects.subscribe((v) => (ms = v))();
			let ps; db.reminderProposals.subscribe((v) => (ps = v))();
			let ws; db.workflows.subscribe((v) => (ws = v))();
			return { notes: ms.map((m) => m.title + ': ' + m.bodyMarkdown.trim()), proposals: ps.map((p) => p.text), run: ws[0].runs[0] };
		`);
		assert.equal(state.run.status, 'ok');
		assert.deepEqual(state.proposals, ['Send the Q4 plan']);
		assert.ok(state.notes.some((n) => /^Monday planning — \d{4}-\d{2}-\d{2}: ## This week\n\nFalcon is on track\.$/.test(n)), JSON.stringify(state.notes));
		assert.ok(!state.notes.some((n) => n.startsWith('Sneaky')), 'a tool outside the workflow set ran');
		// The log (opened after a manual run) links the note.
		await page.waitForSelector('.log a');
		assert.deepEqual(errors, []);
	},

	async 'plugins: install after approval, commands work, the sandbox holds'(browser) {
		const { page, errors } = await freshPage(browser);
		const id = await db(page, `return db.addMemoryObject('Guide', '## Setup\\nInstall it.\\n\\n## Use\\nRun it, see [[Other]].').id;`);
		const notice = () => page.$eval('.notice-toast .label', (e) => e.textContent).catch(() => '');
		// Review the example: permissions are shown before anything runs.
		await page.goto(`${BASE}/#/settings/plugins`, { waitUntil: 'load' });
		await page.waitForSelector('#plugins', { timeout: 15000 });
		await clickText(page, 'button', 'Try the example');
		await page.waitForSelector('.approve');
		const review = await page.$eval('.approve', (e) => e.textContent.replace(/\s+/g, ' '));
		assert.match(review, /Install “Note tools” 1\.0\.0\?.*Read your notes.*Create and change notes.*can't use the network/);
		await clickText(page, '.approve button', 'Install');
		await page.waitForFunction(() => document.querySelector('#plugins')?.textContent.includes('Note tools'));
		// Its commands are in ⌘K, and act on the open note.
		await page.goto(`${BASE}/#/memory/${id}`, { waitUntil: 'load' });
		await page.waitForSelector('main .ProseMirror');
		const runCommand = async (title) => {
			await press(page, MOD, 'k');
			await page.waitForSelector('input[aria-label="Search notes or run an action"]');
			await page.keyboard.type(`>${title}`);
			await page.waitForFunction((t) => [...document.querySelectorAll('[role="option"]')].some((o) => o.textContent.includes(t)), {}, title);
			await page.keyboard.press('Enter');
		};
		await runCommand('Note statistics');
		assert.match(await settled(notice, (n) => /^Note tools: 8 words · 1 min read · 1 links · 0 open to-dos$/.test(n)), /^Note tools: 8 words · 1 min read · 1 links · 0 open to-dos$/);
		await runCommand('Add a table of contents');
		assert.match(await storedBody(page, id, (b) => /^## Contents\n\n- \[\[Guide#Setup\|Setup\]\]\n- \[\[Guide#Use\|Use\]\]\n\n## Setup/.test(b)), /^## Contents\n\n- \[\[Guide#Setup\|Setup\]\]\n- \[\[Guide#Use\|Use\]\]\n\n## Setup/);
		// A plugin with no permissions trying to get out of its sandbox.
		const hostile = `/* kurumi-plugin {"id":"escape","name":"Escape","permissions":[]} */
			(async () => {
				const tries = {};
				const attempt = async (name, fn) => { try { await fn(); tries[name] = 'ok'; } catch (e) { tries[name] = 'blocked'; } };
				await attempt('dom', () => parent.document.title);
				await attempt('storage', () => localStorage.getItem('x'));
				await attempt('idb', () => new Promise((res, rej) => { const r = indexedDB.open('kurumi'); r.onsuccess = res; r.onerror = () => rej(r.error); }));
				await attempt('cookie', () => { if (document.cookie === undefined) throw 0; document.cookie = 'a=b'; });
				await attempt('fetch', () => fetch('${BASE}/').then((r) => r.text()));
				await attempt('notes', () => kurumi.notes.list());
				kurumi.ui.notice(JSON.stringify(tries));
			})();`;
		await page.evaluate(`(async () => {
			const host = await import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/lib/db/store.ts')).replace('/db/store.ts', '/plugins/host.ts'));
			await host.installPlugin(${JSON.stringify(hostile)}, 'test');
		})()`);
		await page.waitForFunction(() => document.querySelector('.notice-toast .label')?.textContent.startsWith('Escape:'), { timeout: 10000 });
		const tries = JSON.parse((await notice()).replace(/^Escape: /, ''));
		assert.deepEqual(tries, { dom: 'blocked', storage: 'blocked', idb: 'blocked', cookie: 'blocked', fetch: 'blocked', notes: 'blocked' });
		assert.deepEqual(errors, []);
	},

	async 'settings show the selected local folder'(browser) {
		const { page, errors } = await freshPage(browser);
		const name = await page.evaluate(async () => {
			const kv = await import('/node_modules/idb-keyval/dist/index.js');
			const root = await navigator.storage.getDirectory();
			const dir = await root.getDirectoryHandle('my-kurumi-folder', { create: true });
			await kv.set('kurumi-local-fs-handle', dir);
			localStorage.setItem('kurumi-local-fs-configured', '1');
			localStorage.setItem('kurumi-sync-method', 'local-fs');
			return dir.name;
		});
		await page.goto(`${BASE}/settings/sync`, { waitUntil: 'load' });
		await page.waitForSelector('[data-testid="local-folder-name"]', { timeout: 15000 });
		const shown = await page.$eval('[data-testid="local-folder-name"]', (el) => el.textContent.trim());
		assert.equal(shown, name);
		await page.waitForFunction(() => document.querySelector('[data-testid="local-folder-entries"]')?.textContent.includes('.kurumi/'), { timeout: 30000 });
		assert.deepEqual(errors, []);
	},

	async 'linked folder: link, follow a keyed link, read-only refuses edits'(browser) {
		const files = { 'foo.md': LINKED_FOO, 'bar.md': LINKED_BAR, 'readme.md': '# Readme\n\nPlain text.\n' };
		const { page, errors } = await freshPage(browser, (page) => fakeDesktop(page, files));

		// Link it from the vault menu; the dialog looks at the notes first.
		await page.click(VAULT_MENU);
		await clickText(page, '.k-menu-item', 'Link a folder');
		await clickText(page, '[data-testid="linked-vault-dialog"] button', 'Choose folder');
		await page.waitForFunction((root) => document.querySelector('[data-testid="linked-folder-path"]')?.textContent.trim() === root, {}, LINKED_ROOT);
		await page.waitForSelector('[data-testid="linked-conventions"]');
		assert.match(await page.$eval('[data-testid="linked-conventions"]', (el) => el.textContent), /3 notes, 2 with frontmatter: id \(100%\)/);
		assert.equal(await page.$eval('#linked-name', (el) => el.value), 'knowledge');
		assert.equal(await page.$eval('#linked-key', (el) => el.value), 'id');
		assert.equal(await page.$eval('[data-testid="linked-allow-editing"]', (el) => el.checked), false);
		await clickText(page, '[data-testid="linked-vault-dialog"] button', 'Link folder');
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 3, { timeout: 15000 });
		assert.match(await page.$eval(VAULT_MENU, (b) => b.textContent), /knowledge/);
		assert.deepEqual((await treeRowText(page)).sort(), ['Bar plan', 'Foo launch', 'Readme']);
		// Records live in Kurumi vaults: no To-dos in the sidebar, no new-note button.
		assert.equal(await page.evaluate(() => [...document.querySelectorAll('aside .nav-row')].some((a) => a.textContent.includes('To-dos'))), false);
		assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('aside button[aria-label="New note"]')).display), 'none');

		// A note: its text without the frontmatter, which is listed under the title.
		await openTreeNote(page, 'Foo launch');
		assert.match(await page.$eval('[data-testid="linked-chip"]', (el) => el.textContent), /Read-only/);
		const editorText = await page.$eval('main .ProseMirror', (el) => el.textContent);
		assert.ok(editorText.includes('Line one.') && !editorText.includes('project.foo') && !editorText.includes('scope'), editorText);
		assert.match(await page.$eval('.linked-props', (el) => el.textContent), /id\s*project\.foo/);
		// A link by key shows the note's title, as in Read mode (brackets only
		// while the cursor is in a link); a link to nothing stays as written.
		const shown = await page.$eval('main .ProseMirror', (el) => el.innerText);
		assert.ok(shown.includes('Needs Bar plan and Nowhere note.') && !shown.includes('project.bar'), shown);
		assert.equal(await page.$eval('[aria-label="Note title"]', (el) => el.disabled), true);
		assert.equal(await page.$eval('main .ProseMirror', (el) => el.getAttribute('contenteditable')), 'false');

		// Typing changes nothing, on screen or in the file.
		await caretAfter(page, 'Line one.');
		await page.keyboard.type(' typed');
		// Deliberate: an edit would be on screen and written within this time.
		await sleep(900);
		assert.ok(!(await page.$eval('main .ProseMirror', (el) => el.textContent)).includes('typed'));
		assert.equal(await folderFile(page, 'foo.md'), LINKED_FOO);

		// [[project.bar]] is the note whose frontmatter id is project.bar.
		await page.click('main .ProseMirror .wikilink[data-wikilink-title="project.bar"]');
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Bar plan', { timeout: 15000 });
		await page.waitForSelector('main .ProseMirror');
		// And it knows who links to it.
		await page.waitForFunction(() => [...document.querySelectorAll('.link-section')].some((s) => s.textContent.includes('Foo launch')), { timeout: 10000 });

		// A new note isn't on offer here; a link to nothing creates nothing.
		await press(page, MOD, 'n');
		assert.match(await noticeText(page), /read-only linked folder/);
		await clickText(page, '.note-row', 'Foo launch');
		await page.waitForSelector('main .ProseMirror .wikilink[data-wikilink-title="Nowhere note"]');
		await page.click('main .ProseMirror .wikilink[data-wikilink-title="Nowhere note"]');
		// Deliberate: a new note would have opened in this time.
		await sleep(500);
		assert.equal(await page.$eval('[aria-label="Note title"]', (el) => el.value), 'Foo launch');

		// Nothing but scanning ever reached the folder.
		assert.deepEqual([...new Set(await folderCalls(page))].sort(), ['fs_open', 'folder_pick', 'linked_close', 'linked_open'].sort());
		assert.deepEqual(await page.evaluate(() => window.__folder.list()), Object.keys(files).sort());
		for (const [rel, content] of Object.entries(files)) assert.equal(await folderFile(page, rel), content, rel);
		// Back to the Kurumi vault: its own (empty) list, and capture again.
		await page.click(VAULT_MENU);
		await clickText(page, '.k-menu-item button[role="menuitemradio"]', 'Default');
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 0);
		assert.equal(await page.evaluate(() => [...document.querySelectorAll('aside .nav-row')].some((a) => a.textContent.includes('To-dos'))), true);
		assert.deepEqual(errors, []);
	},

	async 'linked folder: an edit changes only its line in the file'(browser) {
		// What the editor rewrites when it serialises a note: none of it may reach the file.
		const corpus = {
			'a-frontmatter.md': LINKED_FOO.replace('Line two.', 'EDIT HERE'),
			'b-table.md': '# Table\n\n| Name | Value |\n|------|------:|\n| a | 1 |\n| [[Alpha\\|first]] | x \\| y |\n\nEDIT HERE\n',
			'c-escapes.md': '# Escapes\n\nA snake_case_name and 2 * 3 * 4 and a_b.\nBrackets [not a link] and [[Wiki Link]] and [[Wiki#Head|alias]].\n\n* star bullet\n* star two\n\nEDIT HERE\n',
			'd-code.md': '# Code\n\n```rust\nfn main() {\n    println!("hi");\n}\n```\n\n    indented code\n\n~~~\ntilde fence\n~~~\n\nEDIT HERE\n',
			'e-lists.md': '# Lists\n\n- one\n- two\n  - nested a\n    1. deep one\n- three\n\n1. first\n2. second\n\n- [ ] todo\n- [x] done\n\nEDIT HERE\n',
			'f-crlf.md': '---\r\nid: note.crlf\r\n---\r\n# CRLF\r\n\r\nLine one\r\nLine two\r\n\r\nEDIT HERE\r\n',
			'g-loose.md': '\n# Loose\n\n- item one\n\n- item two\n\nText\n\n\n\nTriple blank above.\n\nEDIT HERE\n\n\n',
			'h-misc.md': 'Setext heading\n==============\n\n> quote line\n> second\n\nText with trailing spaces  \nhard break. A [link](https://example.com "t").\n\nEDIT HERE'
		};
		const titles = { 'a-frontmatter.md': 'Foo launch', 'b-table.md': 'Table', 'c-escapes.md': 'Escapes', 'd-code.md': 'Code', 'e-lists.md': 'Lists', 'f-crlf.md': 'CRLF', 'g-loose.md': 'Loose', 'h-misc.md': 'Setext heading' };
		const { page, errors } = await freshPage(browser, (page) => fakeDesktop(page, corpus, linkedConfig({ readOnly: false })));
		// The vault that was current comes back at start, without a dialog.
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 8, { timeout: 15000 });
		assert.match(await page.$eval(VAULT_MENU, (b) => b.textContent), /Knowledge/);

		// Opening and clicking around writes nothing.
		for (const rel of ['b-table.md', 'c-escapes.md', 'h-misc.md']) {
			await openTreeNote(page, titles[rel]);
			assert.equal(await page.$eval('main .ProseMirror', (el) => el.getAttribute('contenteditable')), 'true');
			await page.click('main .ProseMirror');
			// Deliberate: a write would start in this time.
			await sleep(500);
		}
		await clickText(page, '.note-row', 'Lists');
		// Deliberate: a write of the note left would be done in this time.
		await sleep(800);
		assert.equal((await folderCalls(page)).includes('linked_write'), false, 'a note was written without an edit');
		for (const [rel, content] of Object.entries(corpus)) assert.equal(await folderFile(page, rel), content, `${rel} changed without an edit`);

		// One typed change: that line, and not one other byte.
		for (const [rel, original] of Object.entries(corpus)) {
			await openTreeNote(page, titles[rel]);
			await caretAfter(page, 'EDIT HERE');
			await page.keyboard.type(' now');
			const want = original.replace('EDIT HERE', 'EDIT HERE now');
			assert.equal(await settled(() => folderFile(page, rel), (f) => f === want), want, `${rel}: more than the edited line changed`);
		}
		// The frontmatter of the first, byte for byte.
		const written = await folderFile(page, 'a-frontmatter.md');
		assert.equal(written.slice(0, written.indexOf('\n\n# Foo')), LINKED_FOO.slice(0, LINKED_FOO.indexOf('\n\n# Foo')));

		// The title is a frontmatter field here: changing it changes that line.
		await openTreeNote(page, 'Foo launch');
		assert.equal(await page.$eval('[aria-label="Note title"]', (el) => el.disabled), false);
		await page.click('[aria-label="Note title"]');
		await press(page, MOD, 'End');
		await page.keyboard.type(' 2');
		const retitled = corpus['a-frontmatter.md'].replace('EDIT HERE', 'EDIT HERE now').replace('title: Foo launch', 'title: Foo launch 2');
		assert.equal(await settled(() => folderFile(page, 'a-frontmatter.md'), (f) => f === retitled), retitled);
		// Where it comes from a heading it can't be changed here.
		await openTreeNote(page, 'Table');
		assert.equal(await page.$eval('[aria-label="Note title"]', (el) => el.disabled), true);

		// A table cell: its row comes back padded, the other rows stay.
		await caretAfter(page, '1');
		await page.keyboard.type('0');
		const table = (await settled(() => folderFile(page, 'b-table.md'), (f) => f.split('\n').some((line) => line.replace(/\s+/g, ' ') === '| a | 10 |'))).split('\n');
		const before = corpus['b-table.md'].replace('EDIT HERE', 'EDIT HERE now').split('\n');
		assert.equal(table.length, before.length);
		assert.deepEqual(table.filter((line, i) => line !== before[i]).map((line) => line.replace(/\s+/g, ' ')), ['| a | 10 |']);
		assert.deepEqual(errors, []);
	},

	async 'linked folder: outside changes show up, merge, or ask'(browser) {
		const files = { 'foo.md': LINKED_FOO, 'bar.md': LINKED_BAR };
		const { page, errors } = await freshPage(browser, (page) => fakeDesktop(page, files, linkedConfig({ readOnly: false })));
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 2, { timeout: 15000 });
		await openTreeNote(page, 'Foo launch');
		const editor = () => page.$eval('main .ProseMirror', (el) => el.textContent);

		// The keyed link reads as its note's title; with the cursor in it, as written.
		const drawn = () => page.$eval('main .ProseMirror', (el) => el.innerText);
		assert.ok((await drawn()).includes('Needs Bar plan and'), await drawn());
		await caretAfter(page, '[['); // the first link's opening brackets
		assert.ok((await drawn()).includes('Needs [[project.bar]] and'), await drawn());
		await caretAfter(page, 'Line one.');
		assert.ok((await settled(drawn, (d) => d.includes('Needs Bar plan and'))).includes('Needs Bar plan and'), await drawn());
		// Looking at it wrote nothing.
		assert.equal(await folderFile(page, 'foo.md'), LINKED_FOO);
		assert.equal((await folderCalls(page)).includes('linked_write'), false);

		// Changed and added outside while the note is open: both appear, no prompt.
		await changeOutside(page, 'foo.md', LINKED_FOO.replace('Line three.', 'Line three, from outside.'));
		await changeOutside(page, 'inbox/new.md', '---\nid: note.new\ntitle: Dropped in\n---\nNew file.\n');
		await page.waitForFunction(() => document.querySelector('main .ProseMirror')?.textContent.includes('Line three, from outside.'), { timeout: 10000 });
		assert.deepEqual(await vaultTitles(page), ['Bar plan', 'Dropped in', 'Foo launch']);
		assert.equal(await page.$('[data-testid="linked-save-issue"]'), null);
		// Deliberate: the change from outside settles before the next step.
		await sleep(600);

		// Changed outside on another line while typing here (the watcher hasn't said so yet): merged.
		const onDisk = await folderFile(page, 'foo.md');
		await changeOutside(page, 'foo.md', onDisk.replace('status: active', 'status: done').replace('Line three, from outside.', 'Line three, again.'), true);
		await caretAfter(page, 'Line one.');
		await page.keyboard.type(' Mine.');
		await page.waitForFunction(() => window.__folder.read('foo.md').includes('Line one. Mine.'), { timeout: 10000 });
		const merged = await folderFile(page, 'foo.md');
		assert.ok(merged.includes('status: done') && merged.includes('Line three, again.'), merged);
		// The edit was elsewhere in the note: the link is stored as it was written.
		assert.ok(merged.includes('\nNeeds [[project.bar]] and [[Nowhere note]].\n'), merged);
		assert.equal(merged, onDisk.replace('status: active', 'status: done').replace('Line three, from outside.', 'Line three, again.').replace('Line one.', 'Line one. Mine.'));
		assert.match(await noticeText(page), /Merged with a change made outside Kurumi/);
		// Once typing pauses the editor shows the merged note.
		await page.waitForFunction(() => document.querySelector('main .ProseMirror')?.textContent.includes('Line three, again.'), { timeout: 10000 });
		assert.ok((await editor()).includes('Line one. Mine.'));
		// Deliberate: the merge settles before the next step.
		await sleep(600);

		// The same line changed in both places: nothing is written, and the app asks.
		const theirs = (await folderFile(page, 'foo.md')).replace('Line two.', 'Line two, theirs.');
		await changeOutside(page, 'foo.md', theirs, true);
		await caretAfter(page, 'Line two.');
		await page.keyboard.type(' Mine too.');
		await page.waitForSelector('[data-testid="linked-save-issue"]', { timeout: 10000 });
		assert.equal(await folderFile(page, 'foo.md'), theirs);
		await page.keyboard.type(' And more.');
		// Deliberate: a write would be done in this time.
		await sleep(900);
		assert.equal(await folderFile(page, 'foo.md'), theirs, 'written while the conflict was open');
		await clickText(page, '[data-testid="linked-save-issue"] button', 'Resolve');
		await page.waitForSelector('[data-testid="linked-conflict-dialog"]');
		// What was typed after the banner appeared is in it too, once the editor has reported it.
		await page.waitForFunction(() => document.querySelector('[data-testid="conflict-mine"]').textContent.includes('Line two. Mine too. And more.'), { timeout: 10000 });
		assert.ok((await page.$eval('[data-testid="conflict-theirs"]', (el) => el.textContent)).includes('Line two, theirs.'));
		await clickText(page, '[data-testid="linked-conflict-dialog"] button', 'Keep mine');
		await page.waitForFunction(() => window.__folder.read('foo.md').includes('Line two. Mine too. And more.'), { timeout: 10000 });
		assert.equal(await page.$('[data-testid="linked-save-issue"]'), null);
		const kept = await folderFile(page, 'foo.md');
		assert.ok(!kept.includes('Line two, theirs.') && kept.includes('status: done') && kept.startsWith('---\nid: project.foo\n'), kept);

		// And the other way: take the file's version.
		const theirs2 = kept.replace('Line one. Mine.', 'Line one, theirs.');
		await changeOutside(page, 'foo.md', theirs2, true);
		await caretAfter(page, 'Line one. Mine.');
		await page.keyboard.type(' Again.');
		await page.waitForSelector('[data-testid="linked-save-issue"]', { timeout: 10000 });
		await clickText(page, '[data-testid="linked-save-issue"] button', 'Resolve');
		await clickText(page, '[data-testid="linked-conflict-dialog"] button', "Take the file's version");
		await page.waitForFunction(() => document.querySelector('main .ProseMirror')?.textContent.includes('Line one, theirs.'), { timeout: 10000 });
		assert.equal(await folderFile(page, 'foo.md'), theirs2);
		assert.ok(!(await editor()).includes('Again.'));

		// A file removed outside disappears from the list.
		await changeOutside(page, 'inbox/new.md', null);
		assert.deepEqual(await settled(() => vaultTitles(page), (t) => t.length === 2), ['Bar plan', 'Foo launch']);
		assert.deepEqual(errors, []);
	},

	async 'linked folder: new notes are files, also from a link to nothing'(browser) {
		const files = { 'foo.md': LINKED_FOO };
		const config = linkedConfig({ readOnly: false, newNoteDir: 'inbox', newNoteTemplate: '---\nid: note.{id}\ntitle: {title}\n---\n' });
		const { page, errors } = await freshPage(browser, (page) => fakeDesktop(page, files, config));
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 1, { timeout: 15000 });

		// A blank note gets its file with its first change.
		await press(page, MOD, 'n');
		await page.waitForSelector('main .ProseMirror');
		// Deliberate: a file would be written in this time.
		await sleep(700);
		assert.equal(await folderFile(page, 'inbox/Untitled.md'), null);
		await page.click('main .ProseMirror');
		await page.keyboard.type('First words.');
		await page.waitForFunction(() => window.__folder.read('inbox/Untitled.md')?.includes('First words.'), { timeout: 10000 });
		assert.equal(await folderFile(page, 'inbox/Untitled.md'), '---\nid: note.untitled\ntitle: Untitled\n---\nFirst words.');

		// Images, photos and databases need Kurumi's own storage: refused, and the note stays as it was.
		for (const [command, notice] of [['/image', /Files can't be added/], ['/take photo', /Files can't be added/], ['/database', /isn't available in a linked folder/]]) {
			await page.keyboard.type(` ${command}`);
			await page.waitForSelector('.slash-menu');
			await page.keyboard.press('Enter');
			await page.waitForFunction((source) => new RegExp(source).test(document.querySelector('.notice-toast')?.textContent ?? ''), { timeout: 5000 }, notice.source);
		}
		await page.waitForFunction(() => /First words\.\s*$/.test(window.__folder.read('inbox/Untitled.md')), { timeout: 10000 });
		assert.equal((await folderFile(page, 'inbox/Untitled.md')).includes('blob:'), false);

		// One that is left untouched never becomes a file.
		await press(page, MOD, 'n');
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === '', { timeout: 15000 });
		assert.deepEqual(await settled(() => vaultTitles(page), (t) => t.length === 3), ['Foo launch', 'Untitled', 'Untitled']);
		await openTreeNote(page, 'Foo launch');
		assert.deepEqual(await vaultTitles(page), ['Foo launch', 'Untitled']);
		assert.deepEqual(await page.evaluate(() => window.__folder.list()), ['foo.md', 'inbox/Untitled.md']);

		// A link to a note that doesn't exist makes it, named after the link.
		await page.click('main .ProseMirror .wikilink[data-wikilink-title="Nowhere note"]');
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Nowhere note', { timeout: 15000 });
		await page.waitForFunction(() => window.__folder.read('inbox/Nowhere note.md') !== null, { timeout: 10000 });
		assert.equal(await folderFile(page, 'inbox/Nowhere note.md'), '---\nid: note.nowhere-note\ntitle: Nowhere note\n---\n');
		assert.equal(await folderFile(page, 'foo.md'), LINKED_FOO);
		assert.deepEqual(await vaultTitles(page), ['Foo launch', 'Nowhere note', 'Untitled']);
		// Recordings still belong to Kurumi vaults.
		await page.evaluate(() => window.dispatchEvent(new Event('kurumi-voice-memo')));
		assert.match(await settled(() => noticeText(page), (t) => /Recordings and uploads aren't available in a linked folder/.test(t)), /Recordings and uploads aren't available in a linked folder/);
		assert.deepEqual(errors, []);
	},

	async 'linked folder: a file deleted while its note is open'(browser) {
		const files = { 'foo.md': LINKED_FOO, 'bar.md': LINKED_BAR };
		const { page, errors } = await freshPage(browser, (page) => fakeDesktop(page, files, linkedConfig({ readOnly: false })));
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 2, { timeout: 15000 });
		await openTreeNote(page, 'Foo launch');
		const editor = () => page.$eval('main .ProseMirror', (el) => el.textContent);

		// Typing, and the file goes: the note stays on screen with a banner.
		await caretAfter(page, 'Line one.');
		await page.keyboard.type(' Kept.');
		await page.waitForFunction(() => window.__folder.read('foo.md')?.includes('Line one. Kept.'), { timeout: 10000 });
		await changeOutside(page, 'foo.md', null);
		await page.waitForSelector('[data-testid="linked-file-gone"]', { timeout: 10000 });
		assert.match(await page.$eval('[data-testid="linked-file-gone"]', (el) => el.textContent), /deleted outside Kurumi/);
		assert.ok((await editor()).includes('Line one. Kept.'));
		assert.equal(await page.$eval('[aria-label="Note title"]', (el) => el.value), 'Foo launch');
		assert.deepEqual(await vaultTitles(page), ['Bar plan']);
		// More typing is not written anywhere, and not lost either.
		await caretAfter(page, 'Line two.');
		await page.keyboard.type(' After it was gone.');
		// Deliberate: a write would be done in this time.
		await sleep(900);
		assert.equal(await folderFile(page, 'foo.md'), null);
		assert.ok((await editor()).includes('Line two. After it was gone.'));

		// Save as new file: the same place, the frontmatter it had, the text as it is now.
		await clickText(page, '[data-testid="linked-file-gone"] button', 'Save as new file');
		await page.waitForFunction(() => window.__folder.read('foo.md') !== null, { timeout: 10000 });
		assert.equal(await folderFile(page, 'foo.md'), LINKED_FOO.replace('Line one.', 'Line one. Kept.').replace('Line two.', 'Line two. After it was gone.'));
		await page.waitForFunction(() => !document.querySelector('[data-testid="linked-file-gone"]'), { timeout: 10000 });
		assert.deepEqual(await vaultTitles(page), ['Bar plan', 'Foo launch']);
		// It is an ordinary note again.
		await caretAfter(page, 'Line three.');
		await page.keyboard.type(' On.');
		await page.waitForFunction(() => window.__folder.read('foo.md')?.includes('Line three. On.'), { timeout: 10000 });

		// Deleted again, and let go this time: back home, nothing recreated.
		await changeOutside(page, 'foo.md', null);
		await page.waitForSelector('[data-testid="linked-file-gone"]', { timeout: 10000 });
		await clickText(page, '[data-testid="linked-file-gone"] button', 'Discard');
		await page.waitForSelector('[data-testid="home-page"]', { timeout: 10000 });
		// Deliberate: nothing may recreate the file in this time.
		await sleep(500);
		assert.equal(await folderFile(page, 'foo.md'), null);
		assert.deepEqual(await settled(() => vaultTitles(page), (t) => t.length === 1), ['Bar plan']);
		assert.deepEqual(errors, []);
	},

	async 'linked folder: images, recordings and files beside a note; reveal'(browser) {
		const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
		const NOTE = '---\nid: note.pictures\ntitle: Pictures\n---\nBeside the note: ![beside](images/shot.png)\n\nFrom the top: ![top](/images/shot.png)\n\nMissing: ![missing](images/nope.png)\n\nOutside: ![outside](../outside.png)\n\n![audio:memo](rec/memo.mp3)\n\nThe [spec](files/spec.pdf) and [another note](other.md).\n';
		// Another one-pixel picture, with other bytes.
		const PIXEL2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
		const files = { 'pictures.md': NOTE, 'images/shot.png': PIXEL, 'rec/memo.mp3': btoa('ID3 not really audio'), 'files/spec.pdf': btoa('%PDF-1.4\n%fake') };
		const { page, errors, context } = await freshPage(browser, (page) => fakeDesktop(page, files, linkedConfig()));
		await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 1, { timeout: 15000 });
		await openTreeNote(page, 'Pictures');
		const images = (root) =>
			page.$$eval(`${root} img`, (imgs) => Object.fromEntries(imgs.filter((i) => i.alt).map((i) => [i.alt, { blob: i.src.startsWith('blob:'), width: i.naturalWidth, src: i.src }])));

		// The two that are files of the folder are read and drawn; the others stay broken.
		await page.waitForFunction(() => [...document.querySelectorAll('main .ProseMirror img')].filter((i) => i.src.startsWith('blob:') && i.naturalWidth === 1).length === 2, { timeout: 10000 });
		const inEditor = await images('main .ProseMirror');
		assert.ok(inEditor.beside.blob && inEditor.top.blob, JSON.stringify(inEditor));
		assert.equal(inEditor.beside.src, inEditor.top.src, 'one file, read once');
		assert.ok(!inEditor.missing.blob && !inEditor.outside.blob, JSON.stringify(inEditor));
		// Showing them changed nothing in the note.
		assert.equal(await folderFile(page, 'pictures.md'), NOTE);
		assert.equal((await folderCalls(page)).includes('linked_write'), false);

		// A recording by a path in the folder gets a player.
		await page.waitForFunction(() => document.querySelector('main .kurumi-audio-embed audio')?.src.startsWith('blob:'), { timeout: 10000 });

		// A link to a file of the folder opens it (a browser tab for a PDF); a link to a note doesn't.
		const opened = context.waitForTarget((t) => t.url().startsWith('blob:'), { timeout: 10_000 });
		await page.click('main .ProseMirror a[href="files/spec.pdf"]');
		const tab = await (await opened).page();
		assert.match(await tab.evaluate(() => fetch(location.href).then((r) => r.text())), /^%PDF-1\.4/);
		await tab.close();
		await page.bringToFront();

		// The picture is replaced by another program: the app reports it, and it is redrawn.
		await changeOutside(page, 'images/shot.png', PIXEL2);
		await page.waitForFunction((old) => { const img = document.querySelector('main .ProseMirror img[alt="beside"]'); return img.src.startsWith('blob:') && img.src !== old && img.naturalWidth === 1; }, { timeout: 10000 }, inEditor.beside.src);
		assert.equal(await page.evaluate(() => fetch(document.querySelector('main .ProseMirror img[alt="beside"]').src).then((r) => r.arrayBuffer()).then((b) => btoa(String.fromCharCode(...new Uint8Array(b))))), PIXEL2);
		assert.equal(await folderFile(page, 'pictures.md'), NOTE);
		// Deleted, it shows as broken; put back, it is drawn again. One that was missing appears when it is made.
		await changeOutside(page, 'images/shot.png', null);
		await page.waitForFunction(() => !document.querySelector('main .ProseMirror img[alt="beside"]').src.startsWith('blob:'), { timeout: 10000 });
		await changeOutside(page, 'images/shot.png', PIXEL);
		await changeOutside(page, 'images/nope.png', PIXEL2);
		await page.waitForFunction(() => ['beside', 'top', 'missing'].every((alt) => { const img = document.querySelector(`main .ProseMirror img[alt="${alt}"]`); return img.src.startsWith('blob:') && img.naturalWidth === 1; }), { timeout: 10000 });
		assert.equal((await folderCalls(page)).includes('linked_write'), false);

		// The note's menu shows its file in the file manager.
		await page.click('button[aria-label="More actions"]');
		await clickText(page, '.k-menu-item', 'Reveal in file manager');
		assert.deepEqual(await page.evaluate(() => window.__folder.revealed()), ['pictures.md']);

		const id = await page.evaluate(() => location.hash.split('/').pop());
		await page.evaluate((id) => (location.hash = `/read/${id}`), id);
		// Read mode draws them too (three by now: the missing one was made above).
		await page.waitForFunction(() => [...document.querySelectorAll('.markdown-content img')].filter((i) => i.src.startsWith('blob:') && i.naturalWidth === 1).length === 3, { timeout: 10000 });
		const url = (await images('.markdown-content')).beside.src;
		await page.waitForFunction(() => document.querySelector('.markdown-content audio')?.src.startsWith('blob:'), { timeout: 10000 });

		// Once no note shows the file, its URL is let go.
		await page.click('aside a[aria-label="Go to home"]');
		await page.waitForSelector('[data-testid="home-page"]', { timeout: 10000 });
		await page.waitForFunction((url) => fetch(url).then(() => false, () => true), { timeout: 10000 }, url);
		assert.equal(await folderFile(page, 'pictures.md'), NOTE);
		assert.deepEqual(errors, []);
	},

	async 'linked folder: a folder that is gone leaves the Kurumi vault current'(browser) {
		const { page, errors } = await freshPage(browser, (page) => fakeDesktop(page, { 'a.md': '# A\n' }, linkedConfig({ path: '/fake/unplugged' })));
		await page.waitForFunction(() => document.querySelector('.notice-toast')?.textContent.includes("wasn't found"), { timeout: 15000 });
		assert.match(await page.$eval(VAULT_MENU, (b) => b.textContent), /Default/);
		await page.click(VAULT_MENU);
		assert.ok(await page.evaluate(() => [...document.querySelectorAll('.k-menu-item')].some((i) => i.textContent.includes('Knowledge') && i.textContent.includes('Folder not found'))));
		// Nothing was forgotten: the vault is still listed and can be located later.
		assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('kurumi-linked-vaults'))).length, 1);
		assert.deepEqual(errors, []);
	}
};

// ------------------------------------------------------------ main

const only = process.argv[2];
const server = await startServer();
const profile = mkdtempSync(join(tmpdir(), 'kurumi-e2e-profile-'));
let browser;
let failed = 0;
try {
	browser = await launchBrowser(profile);
	for (const [name, run] of Object.entries(scenarios)) {
		if (only && !name.includes(only)) continue;
		pageEvents = [];
		const serverMark = serverLines.length;
		const started = new Date().toISOString().slice(11, 23);
		try {
			await run(browser);
			console.log(`  ✓ ${name}`);
		} catch (err) {
			failed++;
			console.log(`  ✗ ${name}\n      ${err.message.split('\n').join('\n      ')}`);
			const server = serverLines.slice(serverMark);
			const at = /smoke\.mjs:(\d+)/.exec(err.stack ?? '')?.[1];
			console.log(`      started ${started}, failed ${new Date().toISOString().slice(11, 23)}${at ? `, at line ${at}` : ''}`);
			if (pageEvents.length) console.log(`      page events:\n        ${pageEvents.join('\n        ')}`);
			if (server.length) console.log(`      dev server meanwhile:\n        ${server.slice(-30).join('\n        ')}`);
		} finally {
			for (const context of openContexts.splice(0)) await context.close().catch(() => {});
		}
	}
} finally {
	await browser?.close();
	stopServer(server);
	rmSync(profile, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
