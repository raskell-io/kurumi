#!/usr/bin/env node
/**
 * Translation catalog tool.
 *
 *   npm run i18n              what each language lacks, and what is stale
 *   npm run i18n -- todo de   the texts German still needs, as JSON to fill in
 *   npm run i18n -- merge de <file.json>   add filled-in translations to de.json
 *   npm run i18n -- prune     drop translations of texts the app no longer uses
 *
 * A `todo` file is { "messages": { "English": "" }, "plurals": { "one form": ["other form"] } };
 * fill in the values (plurals: the forms the language needs, one first) and `merge` it.
 */
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, check, emptyCatalog } from '../src/lib/i18n/extract.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const LOCALES = ['de', 'fr', 'es', 'ja', 'ko', 'zh'];
const localeFile = (code) => join(root, 'src/lib/i18n/locales', `${code}.json`);

function sources(dir, out = []) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			if (name !== '__tests__' && name !== 'locales') sources(path, out);
		} else if (/\.(svelte|ts)$/.test(name) && !/\.(test|d)\.ts$/.test(name) && !/i18n\/(extract|index)\.ts$/.test(path)) out.push(path);
	}
	return out;
}

export function readCatalog() {
	const catalog = emptyCatalog();
	for (const file of sources(join(root, 'src'))) collect(readFileSync(file, 'utf8'), relative(root, file), catalog);
	return catalog;
}

const read = (code) => JSON.parse(readFileSync(localeFile(code), 'utf8'));
const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const write = (code, dictionary) =>
	writeFileSync(localeFile(code), JSON.stringify({ messages: sorted(dictionary.messages ?? {}), plurals: sorted(dictionary.plurals ?? {}) }, null, '\t') + '\n');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const [command, code, file] = process.argv.slice(2);
	const catalog = readCatalog();
	if (catalog.problems.length) {
		console.error(catalog.problems.join('\n'));
		process.exit(1);
	}
	if (command === 'todo') {
		const dictionary = read(code);
		const todo = { messages: {}, plurals: {} };
		for (const text of [...catalog.messages.keys()].sort()) if (!dictionary.messages?.[text]) todo.messages[text] = '';
		for (const [one, { other }] of [...catalog.plurals].sort()) if (!dictionary.plurals?.[one]?.length) todo.plurals[one] = [other];
		console.log(JSON.stringify(todo, null, '\t'));
	} else if (command === 'merge') {
		const dictionary = read(code);
		const filled = JSON.parse(readFileSync(file, 'utf8'));
		let added = 0;
		for (const [text, translated] of Object.entries(filled.messages ?? {})) {
			if (typeof translated === 'string' && translated.trim() && catalog.messages.has(text)) {
				(dictionary.messages ??= {})[text] = translated;
				added++;
			}
		}
		for (const [one, forms] of Object.entries(filled.plurals ?? {})) {
			if (Array.isArray(forms) && forms.length && catalog.plurals.has(one)) {
				(dictionary.plurals ??= {})[one] = forms;
				added++;
			}
		}
		write(code, dictionary);
		const left = check(catalog, read(code));
		console.log(`${code}: ${added} added, ${left.length} problems left`);
		if (left.length) console.log(left.slice(0, 40).join('\n'));
	} else if (command === 'prune') {
		for (const each of LOCALES) {
			const dictionary = read(each);
			const messages = Object.fromEntries(Object.entries(dictionary.messages ?? {}).filter(([text]) => catalog.messages.has(text)));
			const plurals = Object.fromEntries(Object.entries(dictionary.plurals ?? {}).filter(([one]) => catalog.plurals.has(one)));
			write(each, { messages, plurals });
		}
		console.log('pruned');
	} else {
		console.log(`${catalog.messages.size} texts, ${catalog.plurals.size} plurals`);
		let bad = 0;
		for (const each of LOCALES) {
			const wrong = check(catalog, read(each));
			bad += wrong.length;
			const missing = wrong.filter((w) => w.startsWith('missing')).length;
			console.log(`${each}: ${missing} missing, ${wrong.length - missing} other problems`);
			for (const line of wrong.filter((w) => !w.startsWith('missing')).slice(0, 15)) console.log(`  ${line}`);
		}
		process.exit(bad ? 1 : 0);
	}
}
