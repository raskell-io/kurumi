/**
 * Translations. English is written in the code; the other languages are
 * dictionaries from the English text to theirs (`locales/<code>.json`),
 * loaded when chosen. See docs/translations.md for how to write text so
 * it can be translated.
 *
 *   {$t('Add a device')}
 *   {$t('Syncing with {host}', { host })}
 *   {$t.n(count, '{n} note', '{n} notes')}
 *   {@html $t.html('Type <strong>{name}</strong> to confirm.', { name })}
 *
 * In a `.ts` module, where nothing re-renders: `tr('…')`, `tr.n(…)`.
 * Text kept in a constant is marked with `msg('…')` where it is written
 * and translated where it is shown: `$t(item.label)`.
 *
 * The first argument is always a string literal: the catalog is read off
 * the source (`i18n/extract.ts`), and a test fails when a language lacks
 * a text or drops one of its {placeholders}.
 */

import { derived, writable, type Readable } from 'svelte/store';

export const LOCALES = [
	{ code: 'en', name: 'English' },
	{ code: 'de', name: 'Deutsch' },
	{ code: 'fr', name: 'Français' },
	{ code: 'es', name: 'Español' },
	{ code: 'ja', name: '日本語' },
	{ code: 'ko', name: '한국어' },
	{ code: 'zh', name: '简体中文' }
] as const;

export type Locale = (typeof LOCALES)[number]['code'];
export type LocaleChoice = Locale | 'auto';

/** One language's dictionary. A plural entry has the forms its language needs, fewest first. */
export interface Dictionary {
	messages: Record<string, string>;
	plurals: Record<string, string[]>;
}

const CHOICE_KEY = 'kurumi-language';
const EMPTY: Dictionary = { messages: {}, plurals: {} };

const loaders: Record<Exclude<Locale, 'en'>, () => Promise<{ default: Dictionary }>> = {
	de: () => import('./locales/de.json'),
	fr: () => import('./locales/fr.json'),
	es: () => import('./locales/es.json'),
	ja: () => import('./locales/ja.json'),
	ko: () => import('./locales/ko.json'),
	zh: () => import('./locales/zh.json')
};

const isLocale = (value: unknown): value is Locale => LOCALES.some((l) => l.code === value);

/** The language of the interface right now. */
export const locale = writable<Locale>('en');
/** What the person chose in Settings: a language, or 'auto' for the device's. */
export const localeChoice = writable<LocaleChoice>('auto');

let current: Locale = 'en';
// Dates follow a language the person picked; with 'auto' they stay the device's own.
let dateLocaleTag: string | undefined;
/** The language dates are written in when a call names none: undefined is the device's. */
export function dateLocale(): string | undefined {
	return dateLocaleTag;
}
let dictionary: Dictionary = EMPTY;
let pluralRules = new Intl.PluralRules('en');

/** The app's language for a device language tag such as "de-CH" or "zh-Hant-TW"; English when there is none. */
export function localeFor(tags: readonly string[]): Locale {
	for (const tag of tags) {
		const base = tag.toLowerCase().split('-')[0];
		if (isLocale(base)) return base;
	}
	return 'en';
}

function deviceLocale(): Locale {
	if (typeof navigator === 'undefined') return 'en';
	return localeFor(navigator.languages?.length ? navigator.languages : [navigator.language ?? 'en']);
}

function storedChoice(): LocaleChoice {
	try {
		const stored = localStorage.getItem(CHOICE_KEY);
		return isLocale(stored) ? stored : 'auto';
	} catch {
		return 'auto';
	}
}

async function use(code: Locale): Promise<void> {
	let next = EMPTY;
	if (code !== 'en') {
		try {
			next = (await loaders[code]()).default;
		} catch (err) {
			// Offline before this language was ever loaded: English, not a broken app.
			console.warn(`Couldn't load the ${code} translation:`, err);
			code = 'en';
		}
	}
	dictionary = next;
	current = code;
	pluralRules = new Intl.PluralRules(code);
	if (typeof document !== 'undefined') document.documentElement.lang = code === 'zh' ? 'zh-Hans' : code;
	locale.set(code);
}

/** Load the language to start in. Call before anything is shown. */
export async function initI18n(): Promise<void> {
	const choice = storedChoice();
	localeChoice.set(choice);
	dateLocaleTag = choice === 'auto' ? undefined : choice;
	await use(choice === 'auto' ? deviceLocale() : choice);
}

/** Change the language (Settings → Appearance). Kept per device. */
export async function chooseLocale(choice: LocaleChoice): Promise<void> {
	try {
		if (choice === 'auto') localStorage.removeItem(CHOICE_KEY);
		else localStorage.setItem(CHOICE_KEY, choice);
	} catch {
		// Not remembered; it still applies now.
	}
	localeChoice.set(choice);
	dateLocaleTag = choice === 'auto' ? undefined : choice;
	await use(choice === 'auto' ? deviceLocale() : choice);
}

// ------------------------------------------------------------ translating

export type Params = Record<string, string | number>;

const escapeHtml = (value: string) =>
	value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function fill(text: string, params: Params | undefined, escape: boolean): string {
	if (!params) return text;
	return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
		if (!(name in params)) return whole;
		const value = params[name];
		const shown = typeof value === 'number' ? value.toLocaleString(current) : value;
		return escape ? escapeHtml(shown) : shown;
	});
}

function translate(text: string, params?: Params): string {
	return fill(dictionary.messages[text] ?? text, params, false);
}

/** Text with inline markup written in the text itself. The values put in are escaped; the text is ours. */
function translateHtml(text: string, params?: Params): string {
	return fill(dictionary.messages[text] ?? text, params, true);
}

/** "1 note" or "3 notes", in whatever forms the language has. `{n}` is the count. */
function translatePlural(count: number, one: string, other: string, params?: Params): string {
	const forms = dictionary.plurals[one];
	let text: string;
	if (forms?.length) text = pluralRules.select(count) === 'one' ? forms[0] : forms[forms.length - 1];
	else text = count === 1 ? one : other;
	return fill(text, { ...params, n: count }, false);
}

export interface Translate {
	(text: string, params?: Params): string;
	n(count: number, one: string, other: string, params?: Params): string;
	html(text: string, params?: Params): string;
}

function translator(): Translate {
	return Object.assign((text: string, params?: Params) => translate(text, params), { n: translatePlural, html: translateHtml });
}

/** For templates: `$t('…')` re-renders when the language changes. */
export const t: Readable<Translate> = derived(locale, () => translator());

/** For modules: the text in the language of this moment. */
export const tr: Translate = Object.assign((text: string, params?: Params) => translate(text, params), {
	n: translatePlural,
	html: translateHtml
});

/** Marks text written in a constant, to be translated where it is shown (`$t(item.label)`). Returns it unchanged. */
export function msg<T extends string>(text: T): T {
	return text;
}

/** The current language (for `Intl` formatters and the like). */
export function currentLocale(): Locale {
	return current;
}

/** For tests: use this dictionary as the given language. */
export function useDictionaryForTest(code: Locale, next: Dictionary): void {
	dictionary = next;
	current = code;
	dateLocaleTag = code === 'en' ? undefined : code;
	pluralRules = new Intl.PluralRules(code);
	locale.set(code);
}
