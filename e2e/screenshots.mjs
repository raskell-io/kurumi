#!/usr/bin/env node
/**
 * Screenshots for the docs (docs/images/), taken from the example vault in
 * a fresh browser profile, so no one's own notes end up in them.
 *
 *   npm run screenshots              # light theme
 *   THEME=dark npm run screenshots   # dark copies (*-dark.webp)
 *
 * Builds the app and serves it with `vite preview` (a production build, so
 * the offline settings show what users see). Set CHROME_PATH to use a
 * specific Chrome.
 *
 * For design reviews, without touching docs/images:
 *   SHOTS_OUT=<dir>      write there instead (nothing is copied to static/)
 *   SHOTS_FORMAT=png     PNG instead of WebP; files are <shot>-<light|dark>
 *   SHOTS_SET=design     the app shell set (home, note, split view, project,
 *                        to-dos, graph, command palette, settings, sidebar
 *                        collapsed, and home and a note at phone width)
 *   SHOTS_FONT=<id>      an editor font from Settings → Appearance for the
 *                        note shots (with SHOTS_SET=design: only those)
 *   SHOTS_DEV=1          serve with `vite dev` (no build needed)
 */

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import puppeteer from 'puppeteer';

const PORT = Number(process.env.E2E_PORT ?? 5298);
const BASE = `http://localhost:${PORT}`;
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const THEME = process.env.THEME === 'dark' ? 'dark' : 'light';
const DOCS = new URL('../docs/images/', import.meta.url).pathname;
const OUT = process.env.SHOTS_OUT ? join(process.env.SHOTS_OUT, '/') : DOCS;
const FORMAT = process.env.SHOTS_FORMAT === 'png' ? 'png' : 'webp';
const DESIGN = process.env.SHOTS_SET === 'design';
const FONT = process.env.SHOTS_FONT || null;
// Docs images are name.webp / name-dark.webp; review sets name-light / name-dark.
const fileOf = (name) => join(OUT, OUT === DOCS ? `${name}${THEME === 'dark' ? '-dark' : ''}.${FORMAT}` : `${name}-${THEME}.${FORMAT}`);
const capture = (page, name) => page.screenshot({ path: fileOf(name), type: FORMAT, ...(FORMAT === 'webp' ? { quality: 85 } : {}) });
const ABOUT = new URL('../static/about/', import.meta.url).pathname;
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
	const server = spawn('npx', ['vite', process.env.SHOTS_DEV ? 'dev' : 'preview', '--port', String(PORT), '--strictPort'], {
		stdio: ['ignore', 'pipe', 'pipe'],
		detached: true
	});
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('vite preview did not start')), 60_000);
		server.stdout.on('data', (chunk) => {
			if (chunk.toString().replace(/\x1b\[[0-9;]*m/g, '').includes(`localhost:${PORT}`)) {
				clearTimeout(timer);
				resolve(server);
			}
		});
		server.on('exit', (code) => reject(new Error(`vite preview exited (${code})`)));
	});
}

async function launchBrowser(profileDir) {
	const candidates = [process.env.CHROME_PATH, undefined, existsSync(MAC_CHROME) ? MAC_CHROME : null];
	let lastError;
	for (const executablePath of candidates.filter((c) => c !== null)) {
		try {
			return await puppeteer.launch({
				headless: true,
				userDataDir: profileDir,
				// Same dates and number formats on every machine.
				args: ['--lang=en-US'],
				env: { ...process.env, LANG: 'en_US.UTF-8' },
				...(executablePath ? { executablePath } : {})
			});
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError;
}

const mainIncludes = (page, text) =>
	page.waitForFunction((t) => document.querySelector('main')?.innerText.includes(t), { timeout: 15_000 }, text);

async function clickText(page, selector, text) {
	const found = await page.evaluate(
		(selector, text) => {
			const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.includes(text));
			el?.click();
			return !!el;
		},
		selector,
		text
	);
	if (!found) throw new Error(`no ${selector} with "${text}"`);
}

async function shot(page, name) {
	// Let transitions, fonts and lazy content settle; no caret in the picture.
	await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
	await sleep(700);
	// No "works offline" toast in the picture.
	await page.evaluate(() => document.querySelector('.update-toast .close-btn')?.click());
	await sleep(200);
	const file = fileOf(name);
	await capture(page, name);
	console.log(`  ✓ ${file}`);
	// Settings → About shows the note screenshot (AboutKurumi.svelte).
	if (name === 'note' && OUT === DOCS) copyFileSync(file, join(ABOUT, basename(file)));
}

// The built app routes by hash (/#/projects), like on a static host.
async function go(page, path) {
	await page.goto(path === '/' ? BASE : `${BASE}/#${path}`, { waitUntil: 'load' });
	await page.waitForSelector('aside');
	await sleep(500);
}

const server = await startServer();
const profile = mkdtempSync(join(tmpdir(), 'kurumi-shots-'));
let browser;
mkdirSync(OUT, { recursive: true });

try {
	browser = await launchBrowser(profile);
	const page = await browser.newPage();
	await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US' });
	await page.emulateTimezone('Europe/Zurich');
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
	await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: THEME }]);
	await page.evaluateOnNewDocument((theme) => {
		if (window !== window.top) return; // plugin sandboxes have no storage
		const d = new Date();
		const iso = (x) => [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'), String(x.getDate()).padStart(2, '0')].join('-');
		const today = iso(d);
		localStorage.setItem('kurumi-last-auto-digest', today);
		// Nor last week's automatic review note (weekly-review.ts).
		const monday = new Date(d);
		monday.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7);
		localStorage.setItem('kurumi-last-auto-review', iso(monday));
		localStorage.setItem('kurumi-theme', theme);
		// No model downloads while taking pictures.
		localStorage.setItem('kurumi-local-inference', JSON.stringify({ preloadOnStartup: false }));
	}, THEME);

	if (DESIGN) {
		await designSet(page);
		process.exitCode = 0;
	} else {
		await docsSet(page);
	}
} finally {
	await browser?.close();
	try {
		process.kill(-server.pid);
	} catch {
		server.kill();
	}
	rmSync(profile, { recursive: true, force: true });
}

/** The quick switcher: open a note of the example vault by its title. */
async function openNote(page, title) {
	await page.keyboard.down(MOD);
	await page.keyboard.press('o');
	await page.keyboard.up(MOD);
	await sleep(400);
	await page.keyboard.type(title);
	await sleep(700);
	await page.keyboard.press('Enter');
	await page.waitForFunction((t) => document.querySelector('[aria-label="Note title"]')?.value === t, { timeout: 10_000 }, title);
	await sleep(900);
}

/**
 * The screens the manual walks through (docs/tour.md and the guides), one
 * picture each. A screen that can't be reached is reported and skipped, so
 * the others are still taken.
 */
async function manualSet(page) {
	const failed = [];
	const take = async (name, reach) => {
		try {
			await reach();
			await shot(page, name);
		} catch (err) {
			failed.push(name);
			console.log(`  ✗ ${name}: ${err.message.split('\n')[0]}`);
		}
	};
	const screen = (name, path, text, wait = 600) =>
		take(name, async () => {
			await go(page, path);
			if (text) await mainIncludes(page, text);
			await sleep(wait);
		});

	// Notes and the editor
	await take('editor', async () => {
		await go(page, '/');
		await openNote(page, 'Falcon launch brief');
	});
	await take('note-links', async () => {
		// The foot of a note: what links here and what is related
		await page.evaluate(() => {
			const foot = [...document.querySelectorAll('main h2, main h3, main summary, main button')].find((e) => /Linked from|Backlinks|Related/.test(e.textContent));
			foot?.scrollIntoView({ block: 'start' });
		});
		await sleep(600);
	});
	await take('toggles', async () => {
		await openNote(page, 'Launch review prep');
		await page.evaluate(() => document.querySelector('main .kurumi-toggle-caret')?.click());
		await sleep(400);
	});
	await take('split', async () => {
		await openNote(page, 'Falcon launch brief');
		// Alt+click a note in the tree: it opens beside this one
		await page.evaluate(() => {
			const row = [...document.querySelectorAll('.note-row')].find((r) => r.textContent.includes('Customer interviews'));
			row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
		});
		await page.waitForSelector('.split-pane .ProseMirror', { timeout: 10_000 });
		await sleep(800);
	});
	await page.click('button[aria-label="Close split view"]').catch(() => {});
	await take('quick-switcher', async () => {
		await page.keyboard.down(MOD);
		await page.keyboard.press('o');
		await page.keyboard.up(MOD);
		await sleep(600);
	});
	await page.keyboard.press('Escape');
	await take('slash-menu', async () => {
		await openNote(page, 'Customer interviews');
		await page.click('main .ProseMirror p:last-of-type');
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/');
		await sleep(700);
	});
	await page.keyboard.press('Escape');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await sleep(1500);

	// The sidebar, top to bottom
	await screen('inbox', '/inbox', null, 900);
	await take('daily', async () => {
		await go(page, '/daily');
		await page.waitForSelector('main .ProseMirror', { timeout: 15_000 });
		await sleep(1200);
	});
	await screen('calendar', '/calendar', null, 900);
	await take('todos-waiting', async () => {
		await go(page, '/actions');
		await sleep(600);
		await clickText(page, 'main button', 'Waiting for');
		await sleep(700);
	});
	await take('todos-board', async () => {
		await clickText(page, 'main button', 'Active');
		await clickText(page, 'main button', 'Board');
		await sleep(700);
	});
	// Back to the list: the choice is remembered
	await clickText(page, 'main button', 'List').catch(() => {});
	await screen('projects', '/projects', 'Falcon launch');
	await screen('meetings', '/meetings', 'Falcon weekly');
	await screen('decisions', '/decisions', 'Signup form drops to three fields');
	await screen('questions', '/questions', 'Which SSO vendor fits our budget?');
	await screen('people', '/people', 'Ana Ruiz');
	await take('references', async () => {
		await go(page, '/references');
		await sleep(700);
	});
	await screen('read', '/read', null, 1200);
	await take('templates', async () => {
		await go(page, '/templates');
		await sleep(600);
		// The example vault starts without any: add the starter set
		await clickText(page, 'main button', 'Add starter templates').catch(() => {});
		await sleep(900);
	});
	await screen('review', '/review', null, 1200);
	await screen('help', '/help', 'First steps', 800);
	await take('database', async () => {
		await go(page, '/');
		const projects = await page.evaluateHandle(() => [...document.querySelectorAll('.folder-row')].find((r) => r.textContent.includes('Projects')));
		await projects.click({ button: 'right' });
		await sleep(400);
		await clickText(page, 'button, [role="menuitem"]', 'Open as database');
		await page.waitForFunction(() => location.hash.includes('/database/') || location.pathname.includes('/database/'), { timeout: 10_000 });
		await sleep(1500);
	});

	// The assistant, before a key is set: what it asks for
	await take('assistant', async () => {
		await go(page, '/');
		await openNote(page, 'Falcon launch brief');
		await page.keyboard.down(MOD);
		await page.keyboard.press('Backquote');
		await page.keyboard.up(MOD);
		await page.waitForSelector('button[aria-label="Close agent pane"]', { timeout: 10_000 });
		await sleep(900);
	});
	await page.click('button[aria-label="Close agent pane"]').catch(() => {});

	// Connections: a person's, the org chart, the network, an organisation, the context pack
	await take('connections', async () => {
		await go(page, '/people/Sam%20Okafor');
		await page.waitForSelector('[data-testid="reporting-line"]', { timeout: 10_000 });
		await page.$eval('[data-testid="connections"]', (el) => el.scrollIntoView({ block: 'center' }));
	});
	await take('org-chart', async () => {
		await go(page, '/people/chart');
		await page.waitForSelector('[data-testid="org-tree"] [data-person="Sam Okafor"]', { timeout: 10_000 });
	});
	await take('network', async () => {
		await page.click('[data-view="network"]');
		await page.waitForSelector('[data-testid="people-network"] canvas', { timeout: 10_000 });
		await page.click('[data-everything]');
		// The layout settles and zooms to fit.
		await sleep(4500);
	});
	await take('organization', async () => {
		await go(page, '/organizations/Contoso');
		await page.waitForSelector('[data-testid="entity-page"] [data-connection="Northwind"]', { timeout: 10_000 });
	});
	await take('context-pack', async () => {
		await go(page, '/people/Ana%20Ruiz');
		await page.waitForSelector('[data-open-pack]', { timeout: 10_000 });
		await page.$eval('[data-open-pack]', (b) => b.click());
		await page.waitForSelector('[data-testid="context-pack"]', { timeout: 10_000 });
	});
	await page.keyboard.press('Escape');

	// Settings
	for (const section of ['appearance', 'local-ai', 'ai', 'shortcuts', 'data', 'plugins', 'labs', 'about']) {
		await screen(`settings-${section}`, `/settings/${section}`, null, 900);
	}

	// A phone
	await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await take('home-phone', async () => {
		await go(page, '/');
		await mainIncludes(page, 'Ask Kurumi');
	});
	await take('note-phone', async () => {
		const noteId = await page.evaluate(() => JSON.parse(localStorage.getItem('kurumi-recent-notes') ?? '[]')[0]);
		await go(page, `/memory/${noteId}`);
		await page.waitForSelector('main .ProseMirror', { timeout: 15_000 });
		await sleep(1200);
	});
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
	await page.reload({ waitUntil: 'load' });

	// Practice exams, last: they add a folder to the sidebar of everything after them.
	await take('practice-exams', async () => {
		await go(page, '/study/exercises');
		await page.waitForSelector('[data-exam-files]', { timeout: 10_000 });
		await page.evaluate(examPdfs);
		await page.waitForFunction(() => document.querySelectorAll('[data-exam]').length === 3, { timeout: 30_000 });
		await page.waitForSelector('[data-type="Integrals"]');
		// The notice about what was found has said its piece.
		await page.evaluate(() => document.querySelector('.notice-toast button')?.click());
		await sleep(600);
	});
	await take('practice-exam', async () => {
		await page.click('[data-exam="Analysis 2025.pdf"] a');
		await page.waitForSelector('.sheet[data-page="1"] canvas', { timeout: 20_000 });
		await page.waitForSelector('[data-mark="2"]');
		const mark = await page.$eval('.sheet[data-page="1"] [data-mark="2"]', (m) => {
			const r = m.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		});
		await page.mouse.click(mark.x, mark.y);
		await page.waitForSelector('[data-testid="exercise-panel"]');
	});
	await take('practice-solve', async () => {
		await go(page, '/study/exercises');
		await page.waitForSelector('[data-testid="exercises-start"]:not([disabled])', { timeout: 10_000 });
		await page.click('[data-testid="exercises-start"]');
		await page.waitForSelector('[data-exercise-picture][data-drawn="true"]', { timeout: 30_000 });
		await page.click('[data-exercise-done]');
		await page.waitForSelector('[data-grade="good"]');
	});
	await page.keyboard.press('Escape');
	if (failed.length) console.log(`  not taken: ${failed.join(', ')}`);
}

/**
 * Three small mock exams as real PDFs (text, so the exercises are found by
 * their numbering), handed to the page's file input. Runs in the page.
 */
function examPdfs() {
	const pdf = (pages) => {
		const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + 2 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'];
		for (const [i, lines] of pages.entries()) {
			const text = lines.map(([words, y, bold, size]) => `BT /${bold ? 'F2' : 'F1'} ${size ?? 12} Tf 72 ${y} Td (${words.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
			objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + 2 * i} 0 R >>`);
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
	const exercise = (y, number, type, points, ...lines) => [[`Exercise ${number}: ${type} (${points} points)`, y, true, 13], ...lines.map((line, i) => [line, y - 24 - i * 18])];
	const head = (year) => [[`Analysis I, mock exam ${year}`, 780, true, 16], ['90 minutes. No calculators. Show your work.', 756]];
	const exams = {
		'Analysis 2025.pdf': [
			[...head(2025), ...exercise(700, 1, 'Integrals', 10, 'Compute the integral of x^2 e^x dx.', 'State the method you use and check the result by differentiating.'), ...exercise(520, 2, 'Series', 8, 'Does the series sum 1/(n ln n), n >= 2, converge?', 'Justify your answer with a suitable test.'), ...exercise(340, 3, 'Limits', 6, 'Find the limit of (sin x - x) / x^3 as x tends to 0.')],
			[...exercise(760, 4, 'Integrals', 12, 'Let f(x) = 1 / (x^2 + 4x + 13). Find an antiderivative of f', 'and evaluate the integral over the whole real line.')]
		],
		'Analysis 2024.pdf': [[...head(2024), ...exercise(700, 1, 'Integrals', 10, 'Compute the integral of ln(x) / x^2 dx from 1 to infinity.'), ...exercise(540, 2, 'Limits', 8, 'Find the limit of (1 + 2/n)^n as n tends to infinity.'), ...exercise(380, 3, 'Differential equations', 12, 'Solve y\' + 2y = e^(-x) with y(0) = 1.')]],
		'Analysis 2023.pdf': [[...head(2023), ...exercise(700, 1, 'Series', 10, 'Find the radius of convergence of sum n! x^n / n^n.'), ...exercise(540, 2, 'Integrals', 10, 'Compute the integral of cos^2(x) dx over one period.')]]
	};
	const files = new DataTransfer();
	for (const [name, pages] of Object.entries(exams)) files.items.add(new File([pdf(pages)], name, { type: 'application/pdf' }));
	const input = document.querySelector('[data-exam-files]');
	input.files = files.files;
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The app shell, for a design review: the same screens in every run. */
async function designSet(page) {
	const notesOnly = !!FONT;
	await go(page, '/');
	await mainIncludes(page, 'Welcome to Kurumi');
	await clickText(page, 'main button', 'explore an example');
	await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Start here', { timeout: 15_000 });
	if (FONT) {
		// As Settings → Appearance → Editor font does.
		await page.evaluate((font) => localStorage.setItem('kurumi-editor-font', font), FONT);
		await page.reload({ waitUntil: 'load' });
		await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Start here', { timeout: 15_000 });
	}
	await sleep(1500);
	await shot(page, 'note');

	// A second note beside it.
	const other = () => page.evaluate(() => !![...document.querySelectorAll('.note-row')].find((r) => !r.textContent.includes('Start here')));
	// The example's other notes are in folders: open the first.
	if (!(await other())) {
		await page.click('.folder-row');
		await sleep(400);
	}
	await page.evaluate(() => {
		const row = [...document.querySelectorAll('.note-row')].find((r) => !r.textContent.includes('Start here'));
		row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
	});
	await page.waitForSelector('.split-pane .ProseMirror', { timeout: 15_000 });
	await sleep(800);
	await shot(page, 'split');
	await page.click('button[aria-label="Close split view"]');

	if (!notesOnly) {
		await page.keyboard.down(MOD);
		await page.keyboard.press('Backslash');
		await page.keyboard.up(MOD);
		await sleep(600);
		await shot(page, 'sidebar-collapsed');
		await page.keyboard.down(MOD);
		await page.keyboard.press('Backslash');
		await page.keyboard.up(MOD);

		await go(page, '/projects');
		await page.waitForFunction(() => [...document.querySelectorAll('main a')].some((a) => a.textContent.includes('Falcon launch')), { timeout: 10_000 });
		await clickText(page, 'main a', 'Falcon launch');
		await mainIncludes(page, 'Which SSO vendor fits our budget?');
		await shot(page, 'project');

		await go(page, '/actions');
		await sleep(800);
		await shot(page, 'todos');

		await go(page, '/graph');
		await sleep(2500);
		for (let i = 0; i < 3; i++) {
			await page.click('button[aria-label="Zoom out"]').catch(() => {});
			await sleep(300);
		}
		await sleep(800);
		await shot(page, 'graph');

		await go(page, '/settings/appearance');
		await sleep(800);
		await shot(page, 'settings');

		await go(page, '/');
		await mainIncludes(page, 'Ask Kurumi');
		await shot(page, 'home');
		await page.keyboard.down(MOD);
		await page.keyboard.press('k');
		await page.keyboard.up(MOD);
		await sleep(400);
		await page.keyboard.type('falcon');
		await sleep(800);
		await capture(page, 'command-palette');
		console.log(`  ✓ ${fileOf('command-palette')}`);
		await page.keyboard.press('Escape');
	}

	// A phone.
	await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	if (!notesOnly) {
		await go(page, '/');
		await mainIncludes(page, 'Ask Kurumi');
		await shot(page, 'home-phone');
	}
	await go(page, '/');
	const noteId = await page.evaluate(() => JSON.parse(localStorage.getItem('kurumi-recent-notes') ?? '[]')[0]);
	await go(page, `/memory/${noteId}`);
	await page.waitForSelector('main .ProseMirror', { timeout: 15_000 });
	await sleep(1200);
	await shot(page, 'note-phone');
}

async function docsSet(page) {

	await go(page, '/');
	await mainIncludes(page, 'Welcome to Kurumi');
	await shot(page, 'welcome');

	await clickText(page, 'main button', 'explore an example');
	await page.waitForFunction(() => document.querySelector('[aria-label="Note title"]')?.value === 'Start here', { timeout: 15_000 });
	await sleep(1500);
	await shot(page, 'note');

	await go(page, '/projects');
	await page.waitForFunction(() => [...document.querySelectorAll('main a')].some((a) => a.textContent.includes('Falcon launch')), { timeout: 10_000 });
	await clickText(page, 'main a', 'Falcon launch');
	await mainIncludes(page, 'Which SSO vendor fits our budget?');
	await shot(page, 'project');

	await go(page, '/meetings');
	await mainIncludes(page, 'Falcon weekly');
	await clickText(page, 'main a', 'Falcon weekly');
	await sleep(800);
	await shot(page, 'meeting-series');

	await go(page, '/actions');
	await sleep(800);
	await shot(page, 'todos');

	await go(page, '/people/Ana%20Ruiz');
	await mainIncludes(page, 'Ana Ruiz');
	await shot(page, 'person');

	await go(page, '/references');
	await sleep(500);
	await clickText(page, 'main button', 'Dates');
	await shot(page, 'references-dates');

	// Study: a card with its answer shown, then the decks after a few answers
	await go(page, '/study');
	await page.waitForSelector('[data-testid="study-start"]:not([disabled])', { timeout: 10_000 });
	await page.click('[data-testid="study-start"]');
	for (let i = 0; i < 3; i++) {
		await page.waitForSelector('[data-testid="study-front"]');
		await sleep(300);
		await page.keyboard.press('Space');
		await page.waitForSelector('[data-testid="study-back"]');
		if (i === 2) await shot(page, 'study-card');
		await page.keyboard.press('3');
		await sleep(300);
	}
	await go(page, '/');
	await go(page, '/study');
	await page.waitForSelector('[data-deck="Launch review prep"]');
	await page.click('[data-deck="Launch review prep"] button.name');
	await shot(page, 'study');

	await go(page, '/graph');
	await sleep(2500);
	// The notes fill the screen at the default zoom.
	for (let i = 0; i < 3; i++) {
		await page.click('button[aria-label="Zoom out"]').catch(() => {});
		await sleep(300);
	}
	await sleep(800);
	await shot(page, 'graph');

	await go(page, '/');
	await mainIncludes(page, 'Ask Kurumi');
	await shot(page, 'home');
	await page.keyboard.down(MOD);
	await page.keyboard.press('k');
	await page.keyboard.up(MOD);
	await sleep(400);
	await page.keyboard.type('falcon');
	await sleep(800);
	await capture(page, 'command-palette');
	console.log(`  ✓ ${fileOf('command-palette')}`);
	await page.keyboard.press('Escape');

	await go(page, '/settings/sync');
	await mainIncludes(page, 'Use Kurumi on another device');
	await shot(page, 'settings-sync');

	await go(page, '/settings/offline');
	await mainIncludes(page, 'Offline');
	await shot(page, 'settings-offline');

	await manualSet(page);
}
