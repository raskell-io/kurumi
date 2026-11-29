/**
 * The website's pure parts: turning the guides in docs/ into manual pages
 * (scripts/site.mjs writes the files; Node runs this file as it is). Tested in src/lib/__tests__/site.test.ts.
 */
import { marked } from 'marked';

export const REPO_URL = 'https://github.com/raskell-io/kurumi';
export const SITE_URL = 'https://kurumi.raskell.io';

/** A heading's anchor, the way GitHub makes it, so links written for the repo work on the site. */
export function slug(text: string, taken = new Map<string, number>()): string {
	const base = text
		.trim()
		.toLowerCase()
		.replace(/<[^>]+>/g, '')
		.replace(/&[a-z]+;|&#\d+;/g, '')
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.replace(/\s/g, '-');
	const seen = taken.get(base) ?? 0;
	taken.set(base, seen + 1);
	return seen ? `${base}-${seen}` : base;
}

/** Where a link written in a guide leads on the site. `from` is the guide's file name. */
export function siteHref(href: string, guides: Set<string>): string {
	if (/^(https?:|mailto:|#|\/)/.test(href)) return href;
	const [path, anchor] = href.split('#');
	const hash = anchor ? `#${anchor}` : '';
	if (path === 'README.md') return `/manual/${hash}`;
	const guide = /^([a-z0-9-]+)\.md$/.exec(path)?.[1];
	if (guide && guides.has(guide)) return `/manual/${guide}${hash}`;
	if (path.startsWith('images/')) return `/manual/${path}`;
	// Anything else is a file of the repository (../worker/README.md, ../LICENSE).
	const inRepo = path.startsWith('../') ? path.slice(3) : `docs/${path}`;
	return `${REPO_URL}/blob/main/${inRepo}${hash}`;
}

const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/**
 * One guide as a page body: its title (the first heading, taken out of the
 * body), the HTML, its sections for "On this page", and the pictures it shows.
 */
export interface GuidePage {
	title: string;
	html: string;
	sections: { id: string; text: string }[];
	images: string[];
	description: string;
}

export function renderGuide(markdown: string, guides: Set<string>): GuidePage {
	let html = marked.parse(markdown, { gfm: true, async: false });
	let title = '';
	html = html.replace(/<h1>([\s\S]*?)<\/h1>\n?/, (_, inner: string) => {
		title = plain(inner);
		return '';
	});
	const taken = new Map<string, number>();
	const sections: GuidePage['sections'] = [];
	html = html.replace(/<h([2-4])>([\s\S]*?)<\/h\1>/g, (_, depth: string, inner: string) => {
		const id = slug(plain(inner), taken);
		if (depth === '2') sections.push({ id, text: plain(inner) });
		return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${inner}</h${depth}>`;
	});
	html = html.replace(/\b(href|src|srcset)="([^"]+)"/g, (_, attr: string, value: string) => `${attr}="${siteHref(value, guides)}"`);
	html = html.replace(/<a href="(https?:[^"]+)"/g, '<a href="$1" rel="noopener"');
	html = html.replace(/<table>/g, '<div class="table"><table>').replace(/<\/table>/g, '</table></div>');
	// A picture opens full size; it is lazy unless it is the page's first.
	let pictures = 0;
	const images: string[] = [];
	html = html.replace(/<picture>([\s\S]*?)<\/picture>/g, (whole: string, inner: string) => {
		const src = /<img[^>]*\ssrc="([^"]+)"/.exec(inner)?.[1];
		if (!src) return whole;
		images.push(src);
		const lazy = pictures++ ? inner.replace('<img ', '<img loading="lazy" ') : inner;
		return `<a class="shot" href="${src}"><picture>${lazy}</picture></a>`;
	});
	const lead = plain(/<p>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim();
	return { title, html, sections, images, description: lead.length > 180 ? `${lead.slice(0, 177).replace(/\s\S*$/, '')}…` : lead };
}

/**
 * The manual's contents, read off docs/README.md: its `##` sections, and in
 * each the table rows `| [Title](file.md) | What's in it |`. A row that
 * links outside docs/ becomes a link to the repository.
 */
export interface GuideGroup {
	title: string;
	/** `name` is the guide's file in docs/ without `.md`, or null for a file elsewhere in the repository. */
	guides: { title: string; name: string | null; href: string; blurb: string }[];
}

export function manualContents(readme: string): GuideGroup[] {
	const groups: GuideGroup[] = [];
	for (const line of readme.split('\n')) {
		const heading = /^## (.+)$/.exec(line);
		if (heading) groups.push({ title: heading[1].trim(), guides: [] });
		const row = /^\|\s*\[([^\]]+)\]\(([^)]+)\)\s*\|\s*(.+?)\s*\|$/.exec(line);
		if (row && groups.length) {
			const name = /^([a-z0-9-]+)\.md$/.exec(row[2])?.[1] ?? null;
			groups[groups.length - 1].guides.push({ title: row[1], name, href: name ? `/manual/${name}` : `${REPO_URL}/blob/main/${row[2].replace(/^\.\.\//, '')}`, blurb: row[3] });
		}
	}
	return groups.filter((g) => g.guides.length);
}

export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
