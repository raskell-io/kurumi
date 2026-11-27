/**
 * Reads the texts to translate off the source: every string literal given
 * to `$t(…)`, `tr(…)`, `msg(…)`, their `.html(…)`, and the two forms given
 * to `.n(count, one, other)`. Used by the catalog test and `npm run i18n`.
 * No imports: it runs in Node as it is.
 */

export interface Catalog {
	/** Texts, each with the files that use it. */
	messages: Map<string, Set<string>>;
	/** Plural texts by their singular form; the value is the plural form. */
	plurals: Map<string, { other: string; files: Set<string> }>;
	/** Calls whose text isn't a plain string literal, so can't be collected. */
	problems: string[];
}

export function emptyCatalog(): Catalog {
	return { messages: new Map(), plurals: new Map(), problems: [] };
}

/** A string literal starting at `at` (quote included): its value and the index after it, or null. */
function literalAt(source: string, at: number): { value: string; end: number } | null {
	const quote = source[at];
	if (quote !== "'" && quote !== '"' && quote !== '`') return null;
	let value = '';
	for (let i = at + 1; i < source.length; i++) {
		const ch = source[i];
		if (ch === '\\') {
			const next = source[++i];
			if (next === 'n') value += '\n';
			else if (next === 't') value += '\t';
			else if (next === 'u') {
				value += String.fromCharCode(parseInt(source.slice(i + 1, i + 5), 16));
				i += 4;
			} else value += next;
		} else if (ch === quote) return { value, end: i + 1 };
		else if (quote === '`' && ch === '$' && source[i + 1] === '{') return null; // a template with values in it
		else if (ch === '\n' && quote !== '`') return null;
		else value += ch;
	}
	return null;
}

const skipSpace = (source: string, at: number) => {
	while (/\s/.test(source[at] ?? '')) at++;
	return at;
};

/** The index after the first argument of a call whose `(` is at `open` (after its comma), or -1. */
function afterFirstArgument(source: string, open: number): number {
	let depth = 0;
	for (let i = open + 1; i < source.length; i++) {
		const ch = source[i];
		if (ch === "'" || ch === '"' || ch === '`') {
			const literal = literalAt(source, i);
			if (!literal) return -1;
			i = literal.end - 1;
		} else if (ch === '(' || ch === '[' || ch === '{') depth++;
		else if (ch === ')' || ch === ']' || ch === '}') {
			if (depth === 0) return -1;
			depth--;
		} else if (ch === ',' && depth === 0) return i + 1;
	}
	return -1;
}

const CALL = /(?<![\w$.])(\$t|tr|msg|mark)(\.n|\.html)?\(/g;

/** Add the texts found in one file's source to the catalog. */
export function collect(source: string, file: string, catalog: Catalog): void {
	for (const match of source.matchAll(CALL)) {
		const open = match.index! + match[0].length - 1;
		const where = `${file}:${source.slice(0, match.index).split('\n').length}`;
		if (match[2] === '.n') {
			const first = afterFirstArgument(source, open);
			const one = first < 0 ? null : literalAt(source, skipSpace(source, first));
			const comma = one ? skipSpace(source, one.end) : -1;
			const other = one && source[comma] === ',' ? literalAt(source, skipSpace(source, comma + 1)) : null;
			if (!one || !other) {
				catalog.problems.push(`${where}: the two forms of ${match[1]}.n(…) must be string literals`);
				continue;
			}
			const known = catalog.plurals.get(one.value);
			if (known && known.other !== other.value) {
				catalog.problems.push(`${where}: "${one.value}" has two different plurals ("${known.other}", "${other.value}")`);
				continue;
			}
			(known ?? catalog.plurals.set(one.value, { other: other.value, files: new Set() }).get(one.value)!).files.add(file);
			continue;
		}
		const literal = literalAt(source, skipSpace(source, open + 1));
		// `$t(item.label)`: text marked with msg() elsewhere. Nothing to collect here.
		if (!literal) continue;
		if (!literal.value.trim()) continue;
		(catalog.messages.get(literal.value) ?? catalog.messages.set(literal.value, new Set()).get(literal.value)!).add(file);
	}
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const tags = (text: string) => [...text.matchAll(/<\/?([a-zA-Z][\w-]*)/g)].map((m) => m[0].toLowerCase()).sort().join(',');

/**
 * What is wrong with a language's dictionary against the catalog: texts
 * it lacks, texts it has that the app no longer uses, and translations
 * that lost or gained a {placeholder} or a <tag>.
 */
export function check(catalog: Catalog, dictionary: { messages?: Record<string, string>; plurals?: Record<string, string[]> }): string[] {
	const wrong: string[] = [];
	const messages = dictionary.messages ?? {};
	const plurals = dictionary.plurals ?? {};
	for (const text of catalog.messages.keys()) {
		const translated = messages[text];
		if (typeof translated !== 'string' || !translated.trim()) wrong.push(`missing: ${JSON.stringify(text)}`);
		else if (placeholders(translated) !== placeholders(text)) wrong.push(`placeholders differ: ${JSON.stringify(text)} → ${JSON.stringify(translated)}`);
		else if (tags(translated) !== tags(text)) wrong.push(`markup differs: ${JSON.stringify(text)} → ${JSON.stringify(translated)}`);
	}
	for (const text of Object.keys(messages)) if (!catalog.messages.has(text)) wrong.push(`no longer used: ${JSON.stringify(text)}`);
	for (const [one, { other }] of catalog.plurals) {
		const forms = plurals[one];
		if (!Array.isArray(forms) || forms.length === 0 || forms.some((f) => typeof f !== 'string' || !f.trim())) wrong.push(`missing plural: ${JSON.stringify(one)}`);
		else {
			// {n} may be left out of a form ("one note"); anything else must be there.
			const needed = placeholders(other.replace(/\{n\}/g, ''));
			for (const form of forms) if (placeholders(form.replace(/\{n\}/g, '')) !== needed) wrong.push(`placeholders differ in plural: ${JSON.stringify(one)} → ${JSON.stringify(form)}`);
		}
	}
	for (const one of Object.keys(plurals)) if (!catalog.plurals.has(one)) wrong.push(`plural no longer used: ${JSON.stringify(one)}`);
	return wrong;
}
