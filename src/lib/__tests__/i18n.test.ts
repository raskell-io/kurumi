import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, localeFor, msg, tr, useDictionaryForTest } from '../i18n';
import { check, collect, emptyCatalog } from '../i18n/extract';

afterEach(() => useDictionaryForTest('en', { messages: {}, plurals: {} }));

describe('translating', () => {
	it('is English, as written, without a dictionary', () => {
		expect(tr('Add a device')).toBe('Add a device');
		expect(tr('Syncing with {host}', { host: 'example.org' })).toBe('Syncing with example.org');
		expect(tr.n(1, '{n} note', '{n} notes')).toBe('1 note');
		expect(tr.n(3, '{n} note', '{n} notes')).toBe('3 notes');
		expect(tr.n(0, '{n} note', '{n} notes')).toBe('0 notes');
		expect(msg('Projects')).toBe('Projects');
	});

	it('uses the dictionary, and English for what it lacks', () => {
		useDictionaryForTest('de', {
			messages: { 'Add a device': 'Gerät hinzufügen', 'Syncing with {host}': 'Synchronisiert mit {host}' },
			plurals: { '{n} note': ['{n} Notiz', '{n} Notizen'] }
		});
		expect(tr('Add a device')).toBe('Gerät hinzufügen');
		expect(tr('Syncing with {host}', { host: 'example.org' })).toBe('Synchronisiert mit example.org');
		expect(tr('Not translated yet')).toBe('Not translated yet');
		expect(tr.n(1, '{n} note', '{n} notes')).toBe('1 Notiz');
		expect(tr.n(2, '{n} note', '{n} notes')).toBe('2 Notizen');
	});

	it('picks plural forms by the language: one form in Japanese, 0 is singular in French', () => {
		useDictionaryForTest('ja', { messages: {}, plurals: { '{n} note': ['{n} 件のノート'] } });
		expect(tr.n(1, '{n} note', '{n} notes')).toBe('1 件のノート');
		expect(tr.n(5, '{n} note', '{n} notes')).toBe('5 件のノート');
		useDictionaryForTest('fr', { messages: {}, plurals: { '{n} note': ['{n} note', '{n} notes'] } });
		expect(tr.n(0, '{n} note', '{n} notes')).toBe('0 note');
		expect(tr.n(2, '{n} note', '{n} notes')).toBe('2 notes');
	});

	it('writes numbers the language\'s way', () => {
		useDictionaryForTest('de', { messages: {}, plurals: {} });
		expect(tr('{count} words', { count: 12345 })).toBe('12.345 words');
	});

	it('escapes what is put into text with markup, and only that', () => {
		expect(tr.html('Type <strong>{name}</strong> to confirm.', { name: '<img src=x onerror=alert(1)>' })).toBe(
			'Type <strong>&lt;img src=x onerror=alert(1)&gt;</strong> to confirm.'
		);
		expect(tr('Type {name}', { name: '<b>' })).toBe('Type <b>');
	});

	it('maps a device language to one of ours', () => {
		expect(localeFor(['de-CH', 'en'])).toBe('de');
		expect(localeFor(['zh-Hant-TW'])).toBe('zh');
		expect(localeFor(['it-IT', 'fr-CH'])).toBe('fr');
		expect(localeFor(['it-IT'])).toBe('en');
		expect(localeFor([])).toBe('en');
	});
});

describe('reading texts off the source', () => {
	const read = (source: string) => {
		const catalog = emptyCatalog();
		collect(source, 'x.svelte', catalog);
		return catalog;
	};

	it('finds literals of every kind of call', () => {
		const catalog = read(`
			<p>{$t('Plain')} {$t("Double")} {@html $t.html('With <b>markup</b>')}</p>
			{$t('It\\'s here', { n })} {$t.n(items.filter((i) => i.done).length, '{n} item', '{n} items')}
			const a = tr('In a module'); const b = msg('Marked'); tr.n(count, 'one', 'many');
		`);
		expect([...catalog.messages.keys()].sort()).toEqual(['Double', 'In a module', "It's here", 'Marked', 'Plain', 'With <b>markup</b>']);
		expect([...catalog.plurals.entries()].map(([one, v]) => [one, v.other])).toEqual([
			['{n} item', '{n} items'],
			['one', 'many']
		]);
		expect(catalog.problems).toEqual([]);
	});

	it('leaves alone what is not a call of ours, and text looked up at run time', () => {
		const catalog = read(`const x = attr('nope'); obj.tr('nope'); $t(item.label); format('{n}'); $tx('nope');`);
		expect(catalog.messages.size).toBe(0);
		expect(catalog.problems).toEqual([]);
	});

	it('reports plurals it cannot read', () => {
		expect(read('$t.n(count, one, other)').problems.length).toBe(1);
		expect(read("$t.n(count, '{n} a', '{n} as'); $t.n(other, '{n} a', '{n} aaa')").problems.length).toBe(1);
	});

	it('says what a dictionary lacks or got wrong', () => {
		const catalog = read(`$t('Hello {name}'); $t.html('A <b>b</b>'); $t('Gone soon'); $t.n(c, '{n} cat', '{n} cats')`);
		expect(
			check(catalog, {
				messages: { 'Hello {name}': 'Hallo', 'A <b>b</b>': 'A b', Stale: 'x' },
				plurals: { '{n} cat': ['{n} Katze', '{n} Katzen'] }
			}).sort()
		).toEqual([
			'markup differs: "A <b>b</b>" → "A b"',
			'missing: "Gone soon"',
			'no longer used: "Stale"',
			'placeholders differ: "Hello {name}" → "Hallo"'
		]);
		expect(check(catalog, { messages: { 'Hello {name}': '{name}, hallo', 'A <b>b</b>': '<b>b</b> A', 'Gone soon': 'Bald weg' }, plurals: { '{n} cat': ['猫 {n} 匹'] } })).toEqual([]);
	});
});

// Every language has every text the app shows, with its placeholders and markup intact.
describe('the dictionaries', () => {
	const sources = (dir: string, out: string[] = []): string[] => {
		for (const name of readdirSync(dir)) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) {
				if (name !== '__tests__' && name !== 'locales') sources(path, out);
			} else if (/\.(svelte|ts)$/.test(name) && !/\.(test|d)\.ts$/.test(name) && !/i18n\/(extract|index)\.ts$/.test(path)) out.push(path);
		}
		return out;
	};
	const catalog = emptyCatalog();
	for (const file of sources('src')) collect(readFileSync(file, 'utf8'), file, catalog);

	it('can be read off the source', () => {
		expect(catalog.problems).toEqual([]);
	});

	for (const { code } of LOCALES) {
		if (code === 'en') continue;
		it(`${code} is complete`, () => {
			const dictionary = JSON.parse(readFileSync(`src/lib/i18n/locales/${code}.json`, 'utf8'));
			expect(check(catalog, dictionary)).toEqual([]);
		});
	}
});
