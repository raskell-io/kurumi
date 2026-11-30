#!/usr/bin/env node
/**
 * The website, written into build/ after `vite build`:
 *
 *   /welcome          what Kurumi is (site/welcome.html)
 *   /manual/          the guides in docs/, as pages (docs/README.md is the contents)
 *   /manual/images/   their screenshots (docs/images)
 *
 * Plain HTML and one stylesheet, no script: it loads at once, reads without
 * the app, and search engines see it. `npm run site`; SITE_OUT=<dir> writes
 * elsewhere. GitHub Pages serves /welcome from welcome.html.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml, manualContents, renderGuide, REPO_URL, SITE_URL } from './site-lib.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = process.env.SITE_OUT ?? join(ROOT, 'build');
const DOCS = join(ROOT, 'docs');
const read = (...path) => readFileSync(join(ROOT, ...path), 'utf8');
const version = JSON.parse(read('package.json')).version;

if (!existsSync(OUT)) {
	console.error(`${OUT} does not exist: run \`npm run build\` first.`);
	process.exit(1);
}

function write(path, content) {
	const file = join(OUT, path);
	mkdirSync(join(file, '..'), { recursive: true });
	writeFileSync(file, content);
}

const picture = (name, alt, kind = '') => {
	for (const file of [`${name}.webp`, `${name}-dark.webp`]) {
		if (!existsSync(join(DOCS, 'images', file))) throw new Error(`docs/images/${file} is missing (npm run screenshots)`);
	}
	return `<figure class="frame${kind}"><picture><source media="(prefers-color-scheme: dark)" srcset="/manual/images/${name}-dark.webp"><img src="/manual/images/${name}.webp" alt="${escapeHtml(alt)}"></picture></figure>`;
};

function shell({ title, description, path, body, current }) {
	const link = (href, label, cls = '') => `<a href="${href}"${current === href ? ' aria-current="page"' : ''}${cls ? ` class="${cls}"` : ''}>${label}</a>`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${SITE_URL}${path}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${SITE_URL}${path}">
<meta property="og:image" content="${SITE_URL}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1e1e2e" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.ico">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css?v=${version}">
</head>
<body>
<header class="top"><div class="wrap">
<a class="brand" href="/welcome"><img src="/icon-192.png" alt="" width="28" height="28">Kurumi</a>
<nav aria-label="Site">
${link('/welcome', 'Overview', 'wide')}
${link('/manual/', 'Manual')}
<a href="${REPO_URL}" rel="noopener" class="wide">Source</a>
</nav>
<a class="btn small primary" href="/">Open Kurumi</a>
</div></header>
<main>
${body}
</main>
<footer><div class="wrap">
<span>Kurumi ${version} · MIT licensed · made by <a href="https://raskell.io/" rel="noopener">Raffael Schneider</a></span>
<nav aria-label="More">
<a href="/welcome">Overview</a>
<a href="/manual/">Manual</a>
<a href="${REPO_URL}/releases" rel="noopener">Releases</a>
<a href="${REPO_URL}" rel="noopener">GitHub</a>
<a href="https://codeberg.org/raskell-io/kurumi" rel="noopener">Codeberg</a>
<a href="/manual/code-signing">Code signing policy</a>
<a href="${REPO_URL}/issues" rel="noopener">Report a problem</a>
</nav>
</div></footer>
</body>
</html>
`;
}

// ---------- /welcome ----------
const welcome = read('site', 'welcome.html')
	.replace(/<!--[\s\S]*?-->\s*/, '')
	.replace(/\{\{shot:([a-z0-9-]+)\|([^}]+)\}\}/g, (_, name, alt) => picture(name, alt))
	.replace(/\{\{phone:([a-z0-9-]+)\|([^}]+)\}\}/g, (_, name, alt) => picture(name, alt, ' phone'))
	.replaceAll('{{version}}', version);
if (/\{\{/.test(welcome)) throw new Error('site/welcome.html has a placeholder nothing filled');
write(
	'welcome.html',
	shell({
		title: 'Kurumi: a second brain that stays yours',
		description:
			'Notes, voice memos and meetings in one place. Kurumi runs in your browser, works offline, syncs through storage you own and exports as plain Markdown. Free and open source.',
		path: '/welcome',
		current: '/welcome',
		body: welcome
	})
);

// ---------- /manual ----------
const contents = manualContents(read('docs', 'README.md'));
const pages = contents.flatMap((group) => group.guides.filter((g) => g.name));
const names = new Set(pages.map((g) => g.name));
for (const file of readdirSync(DOCS)) {
	const name = /^([a-z0-9-]+)\.md$/.exec(file)?.[1];
	if (name && !names.has(name)) throw new Error(`docs/${file} is not listed in docs/README.md, so the manual would not link to it`);
}

// The contents twice: a column beside the page, and folded away above it on a narrow screen.
const sidebar = (current) => {
	const links = `<a href="/manual/"${current === null ? ' aria-current="page"' : ''}>All guides</a>
${contents
	.map(
		(group) =>
			`<h2>${escapeHtml(group.title)}</h2>\n` +
			group.guides.map((g) => `<a href="${g.href}"${g.name === current ? ' aria-current="page"' : ''}${g.name ? '' : ' rel="noopener"'}>${escapeHtml(g.title)}${g.name ? '' : ' ↗'}</a>`).join('\n')
	)
	.join('\n')}`;
	return `<details class="contents folded"><summary>Contents</summary>\n${links}\n</details>\n<nav class="contents beside" aria-label="Manual">\n${links}\n</nav>`;
};

let shots = 0;
pages.forEach((guide, at) => {
	const { title, html, sections, images, description } = renderGuide(read('docs', `${guide.name}.md`), names);
	for (const src of images) {
		if (!existsSync(join(DOCS, src.replace('/manual/', '')))) throw new Error(`docs/${guide.name}.md shows ${src}, which does not exist`);
	}
	shots += images.length;
	const before = pages[at - 1];
	const after = pages[at + 1];
	const body = `<div class="wrap manual">
${sidebar(guide.name)}
<article class="prose">
<h1>${escapeHtml(title)}</h1>
${html}
<div class="pager">
${before ? `<a href="/manual/${before.name}"><small>Previous</small>← ${escapeHtml(before.title)}</a>` : '<span></span>'}
${after ? `<a href="/manual/${after.name}" style="text-align:right"><small>Next</small>${escapeHtml(after.title)} →</a>` : ''}
</div>
<p class="edit"><a href="${REPO_URL}/blob/main/docs/${guide.name}.md" rel="noopener">This page on GitHub</a></p>
</article>
${sections.length > 1 ? `<nav class="onpage" aria-label="On this page"><h2>On this page</h2>\n${sections.map((s) => `<a href="#${s.id}">${escapeHtml(s.text)}</a>`).join('\n')}</nav>` : '<span></span>'}
</div>`;
	write(`manual/${guide.name}.html`, shell({ title: `${title} · Kurumi manual`, description: description || guide.blurb, path: `/manual/${guide.name}`, current: '/manual/', body }));
});

write(
	'manual/index.html',
	shell({
		title: 'Kurumi manual',
		description: 'How to use Kurumi: capturing notes and recordings, finding them again, to-dos and projects, study, AI, sync and your data.',
		path: '/manual/',
		current: '/manual/',
		body: `<div class="wrap manual">
${sidebar(null)}
<article class="prose guide-groups" style="max-width:none">
<h1>Kurumi manual</h1>
<p>Kurumi is a second brain that runs in your browser. These guides explain how to use it, how to sync it, and how it works inside. New here? Start with the <a href="/manual/tour">tour</a>, or read <a href="/welcome">what Kurumi is</a>.</p>
${contents
	.map(
		(group) =>
			`<h2>${escapeHtml(group.title)}</h2>\n<div class="cards">\n` +
			group.guides.map((g) => `<a class="card" href="${g.href}"${g.name ? '' : ' rel="noopener"'}><h3>${escapeHtml(g.title)}${g.name ? '' : ' ↗'}</h3><p>${escapeHtml(g.blurb)}</p></a>`).join('\n') +
			'\n</div>'
	)
	.join('\n')}
</article>
<span></span>
</div>`
	})
);

// ---------- files beside the pages ----------
copyFileSync(join(ROOT, 'site', 'site.css'), join(OUT, 'site.css'));
mkdirSync(join(OUT, 'manual', 'images'), { recursive: true });
const images = readdirSync(join(DOCS, 'images')).filter((f) => /\.(webp|png|svg)$/.test(f));
for (const file of images) copyFileSync(join(DOCS, 'images', file), join(OUT, 'manual', 'images', file));

const urls = ['/', '/welcome', '/manual/', ...pages.map((g) => `/manual/${g.name}`)];
write(
	'sitemap.xml',
	`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${SITE_URL}${u}</loc></url>`).join('\n')}\n</urlset>\n`
);

console.log(`site: /welcome, ${pages.length} manual pages with ${shots} pictures, ${images.length} image files → ${OUT}`);
