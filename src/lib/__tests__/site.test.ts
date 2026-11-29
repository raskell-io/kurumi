import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { manualContents, renderGuide, siteHref, slug } from '../../../scripts/site-lib';

describe('the website (scripts/site.mjs)', () => {
	it('gives headings the anchors GitHub gives them, so one link works in both places', () => {
		expect(slug('Add your phone or another computer')).toBe('add-your-phone-or-another-computer');
		expect(slug('On your device (Settings → Local AI)')).toBe('on-your-device-settings--local-ai');
		expect(slug("What a plugin can and can't do")).toBe('what-a-plugin-can-and-cant-do');
		const taken = new Map();
		expect([slug('Notes', taken), slug('Notes', taken)]).toEqual(['notes', 'notes-1']);
	});

	it('sends a guide’s links to the manual, and everything else to the repository', () => {
		const guides = new Set(['sync', 'ai']);
		expect(siteHref('sync.md#pick-a-method', guides)).toBe('/manual/sync#pick-a-method');
		expect(siteHref('README.md', guides)).toBe('/manual/');
		expect(siteHref('images/home.webp', guides)).toBe('/manual/images/home.webp');
		expect(siteHref('../worker/README.md', guides)).toBe('https://github.com/raskell-io/kurumi/blob/main/worker/README.md');
		expect(siteHref('https://example.org/x', guides)).toBe('https://example.org/x');
		expect(siteHref('#here', guides)).toBe('#here');
	});

	it('renders a guide: title out of the body, sections, pictures that open full size', () => {
		const page = renderGuide(
			'# Sync\n\nKeep devices in step.\n\n<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="images/a-dark.webp">\n  <img src="images/a.webp" alt="A">\n</picture>\n\n## Pick a method\n\nSee [AI](ai.md#x) and `code`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
			new Set(['sync', 'ai'])
		);
		expect(page.title).toBe('Sync');
		expect(page.html).not.toContain('<h1');
		expect(page.sections).toEqual([{ id: 'pick-a-method', text: 'Pick a method' }]);
		expect(page.images).toEqual(['/manual/images/a.webp']);
		expect(page.html).toContain('<a class="shot" href="/manual/images/a.webp">');
		expect(page.html).toContain('srcset="/manual/images/a-dark.webp"');
		expect(page.html).toContain('href="/manual/ai#x"');
		expect(page.html).toContain('<div class="table"><table>');
		expect(page.description).toBe('Keep devices in step.');
	});

	it('reads the manual’s contents off the docs index', () => {
		const groups = manualContents('# Docs\n\n## Using\n\n| Guide | In it |\n|---|---|\n| [Sync](sync.md) | Every method |\n| [Server](../worker/README.md) | Routes |\n');
		expect(groups).toEqual([
			{
				title: 'Using',
				guides: [
					{ title: 'Sync', name: 'sync', href: '/manual/sync', blurb: 'Every method' },
					{ title: 'Server', name: null, href: 'https://github.com/raskell-io/kurumi/blob/main/worker/README.md', blurb: 'Routes' }
				]
			}
		]);
	});

	describe('as built from docs/', () => {
		let out: string;
		const pages = new Map<string, string>();
		beforeAll(() => {
			out = mkdtempSync(join(tmpdir(), 'kurumi-site-'));
			execFileSync('node', ['scripts/site.mjs'], { env: { ...process.env, SITE_OUT: out }, stdio: 'pipe' });
			pages.set('/welcome', readFileSync(join(out, 'welcome.html'), 'utf8'));
			pages.set('/manual/', readFileSync(join(out, 'manual/index.html'), 'utf8'));
			for (const file of readdirSync(join(out, 'manual')).filter((f) => f.endsWith('.html') && f !== 'index.html')) {
				pages.set(`/manual/${file.replace(/\.html$/, '')}`, readFileSync(join(out, 'manual', file), 'utf8'));
			}
		});
		afterAll(() => rmSync(out, { recursive: true, force: true }));

		it('has a page for every guide, and the welcome page', () => {
			const guides = readdirSync('docs').filter((f) => f.endsWith('.md') && f !== 'README.md');
			expect(pages.size).toBe(guides.length + 2);
			expect(pages.get('/welcome')).toContain('Offload a thought in seconds');
			expect(pages.get('/manual/tour')).toContain('<h1>Tour: Kurumi screen by screen</h1>');
		});

		it('has no link or picture that leads nowhere', () => {
			const ids = new Map([...pages].map(([path, html]) => [path, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));
			const broken: string[] = [];
			for (const [path, html] of pages) {
				for (const [, attr, value] of html.matchAll(/\b(href|src|srcset)="([^"]+)"/g)) {
					if (/^(https?:|mailto:)/.test(value)) continue;
					const [target, anchor] = value.split('#');
					if (target === '' && anchor) {
						if (!ids.get(path)!.has(anchor)) broken.push(`${path}: #${anchor}`);
					} else if (pages.has(target)) {
						if (anchor && !ids.get(target)!.has(anchor)) broken.push(`${path}: ${value}`);
					} else if (target.startsWith('/manual/images/') || target.startsWith('/site.css')) {
						if (!existsSync(join(out, target.split('?')[0]))) broken.push(`${path}: ${attr} ${value}`);
					} else if (target !== '/' && !existsSync(join('static', target))) {
						broken.push(`${path}: ${value}`);
					}
				}
			}
			expect(broken).toEqual([]);
		});

		it('shows every screenshot in both themes', () => {
			const images = new Set(readdirSync('docs/images'));
			const unpaired = [...images].filter((f) => f.endsWith('.webp') && !f.endsWith('-dark.webp') && !images.has(f.replace('.webp', '-dark.webp')));
			expect(unpaired).toEqual([]);
		});
	});
});
