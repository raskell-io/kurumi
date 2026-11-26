/**
 * Toggles as study cards: reading them off a note's Markdown.
 *
 * A toggle is `<details>` with a `<summary>` line and Markdown up to its
 * `</details>` (editor/toggle-markdown.ts). Its title is the front of a
 * card, its content the back. Toggles nest; each is a card of its own.
 *
 * A card is tied to its toggle by an id written into the tag,
 * `<details id="kt-x7k2p9">`: it survives editing the text and moving the
 * toggle, also to another note. Ids are only written by `assignToggleIds`,
 * when the person uses Study; the editor leaves the tag as it finds it.
 *
 * Pure: no DOM, no store. Works on lines, like the note is written.
 */

export interface ToggleCard {
	/** The id in its `<details>` tag, or null if it has none yet. */
	id: string | null;
	/** The title, as plain text: the front. */
	title: string;
	/** The Markdown inside, nested toggles included: the back. */
	body: string;
	/** The id of the toggle this one is inside, if any (null also when that one has no id yet). */
	parentId: string | null;
	/** How deep it is nested: 0 at the top of the note. */
	depth: number;
	/** The headings it stands under, outermost first (H1, then H2). */
	section: string[];
	/** Nothing but whitespace inside: nothing to learn. */
	empty: boolean;
	/** The line of its `<details>`, from 0. */
	line: number;
}

const DETAILS_ONLY = /^<details(\s[^>]*)?>[ \t]*$/i;
const SUMMARY_ONLY = /^<summary>([^<\n]*)<\/summary>[ \t]*$/i;
const ONE_LINE = /^<details(\s[^>]*)?>[ \t]*<summary>([^<\n]*)<\/summary>[ \t]*$/i;
const CLOSING = /^<\/details>[ \t]*$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{1,2})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const ID = /\bid="([^"]*)"/i;

export const TOGGLE_ID_PREFIX = 'kt-';

/** A new toggle id: `kt-` and eight letters and digits. */
export function newToggleId(): string {
	const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
	let id = TOGGLE_ID_PREFIX;
	for (let i = 0; i < 8; i++) id += chars[Math.floor(Math.random() * chars.length)];
	return id;
}

interface Opening {
	/** Lines the opening takes: 1 (`<details><summary>…`) or 2. */
	lines: number;
	attrs: string;
	title: string;
}

function openingAt(lines: string[], at: number): Opening | null {
	const one = ONE_LINE.exec(lines[at]);
	if (one) return { lines: 1, attrs: one[1] ?? '', title: one[2] };
	const details = DETAILS_ONLY.exec(lines[at]);
	const summary = details && at + 1 < lines.length ? SUMMARY_ONLY.exec(lines[at + 1]) : null;
	return details && summary ? { lines: 2, attrs: details[1] ?? '', title: summary[1] } : null;
}

const unescapeHtml = (text: string) =>
	text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

interface Open {
	card: ToggleCard;
	bodyStart: number;
}

/**
 * Walks a note's lines, calling back for each toggle's opening line (to
 * read or rewrite it) and when one closes. Fenced code is skipped, so a
 * toggle shown as an example isn't a card.
 */
function walk(
	lines: string[],
	onOpen: (at: number, opening: Opening, stack: Open[], section: string[]) => Open,
	onClose: (open: Open, closingLine: number) => void
): void {
	const stack: Open[] = [];
	let fence: string | null = null;
	let h1 = '';
	let h2 = '';
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fenced = FENCE.exec(line);
		if (fence) {
			if (fenced && fenced[1][0] === fence[0] && fenced[1].length >= fence.length && line.trim() === fenced[1]) fence = null;
			continue;
		}
		if (fenced) {
			fence = fenced[1];
			continue;
		}
		const opening = openingAt(lines, i);
		if (opening) {
			stack.push(onOpen(i, opening, stack, [h1, h2].filter(Boolean)));
			i += opening.lines - 1;
			stack[stack.length - 1].bodyStart = i + 1;
			continue;
		}
		if (CLOSING.test(line) && stack.length > 0) {
			onClose(stack.pop()!, i);
			continue;
		}
		// Headings sort the cards into decks; only those outside any toggle count.
		const heading = stack.length === 0 ? HEADING.exec(line) : null;
		if (heading?.[1].length === 1) {
			h1 = heading[2];
			h2 = '';
		} else if (heading) h2 = heading[2];
	}
}

/** Every toggle of a note, in the order they are written. Unclosed ones are left out. */
export function parseToggles(markdown: string): ToggleCard[] {
	if (!/<details/i.test(markdown)) return [];
	const lines = markdown.split('\n');
	const cards: ToggleCard[] = [];
	// One that never closes isn't a toggle in the editor either: only closed ones are returned.
	const closed = new Set<ToggleCard>();
	walk(
		lines,
		(at, opening, stack, section) => {
			const card: ToggleCard = {
				id: ID.exec(opening.attrs)?.[1] || null,
				title: unescapeHtml(opening.title).trim(),
				body: '',
				parentId: stack[stack.length - 1]?.card.id ?? null,
				depth: stack.length,
				section,
				empty: true,
				line: at
			};
			cards.push(card);
			return { card, bodyStart: at + opening.lines };
		},
		(open, closingLine) => {
			open.card.body = lines.slice(open.bodyStart, closingLine).join('\n').trim();
			open.card.empty = open.card.body === '';
			closed.add(open.card);
		}
	);
	return cards.filter((card) => closed.has(card));
}

/**
 * The back of a card, ready to show: toggles inside it closed, whatever
 * the note says, so their answers stay hidden behind their titles.
 */
export function backOf(card: Pick<ToggleCard, 'body'>): string {
	return card.body
		.split('\n')
		.map((line) => (/^<details(\s|>)/i.test(line) ? line.replace(/\sopen(="[^"]*")?(?=[\s>])/i, '') : line))
		.join('\n');
}

/**
 * Give every toggle that has no id one, and a new one to any whose id is
 * already `taken` (a toggle copied with its id). Ids found or given are
 * added to `taken`. Returns the Markdown, changed only in those tags.
 */
export function assignToggleIds(markdown: string, taken: Set<string>, makeId: () => string = newToggleId): { markdown: string; assigned: number } {
	if (!/<details/i.test(markdown)) return { markdown, assigned: 0 };
	const lines = markdown.split('\n');
	// Only toggles that close: the same ones parseToggles returns.
	const real = new Set(parseToggles(markdown).map((card) => card.line));
	let assigned = 0;
	walk(
		lines,
		(at, opening) => {
			const open: Open = { card: null as unknown as ToggleCard, bodyStart: 0 };
			if (!real.has(at)) return open;
			const existing = ID.exec(opening.attrs)?.[1] || null;
			if (existing && !taken.has(existing)) {
				taken.add(existing);
				return open;
			}
			let id = makeId();
			while (taken.has(id)) id = makeId();
			taken.add(id);
			assigned++;
			lines[at] = existing
				? lines[at].replace(ID, `id="${id}"`)
				: lines[at].replace(/^<details/i, (tag) => `${tag} id="${id}"`);
			return open;
		},
		() => {}
	);
	return { markdown: assigned ? lines.join('\n') : markdown, assigned };
}

// ------------------------------------------------------------ has it changed?

// FNV-1a, 32 bit: enough to tell words apart.
function hashWord(word: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < word.length; i++) {
		h ^= word.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

/**
 * What a card says, boiled down for comparing later: a fingerprint of its
 * words (case, markup and punctuation ignored; the first 120 different
 * ones). The words themselves aren't in it: the note is where the text
 * lives, and the record of what was learned shouldn't hold a second copy.
 */
export function signature(card: Pick<ToggleCard, 'title' | 'body'>): string {
	const words = `${card.title}\n${card.body}`
		.toLowerCase()
		.replace(/<[^>]+>/g, ' ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.split(' ')
		.filter(Boolean);
	return [...new Set(words)].slice(0, 120).map(hashWord).join(' ');
}

/** How alike two signatures are, from 0 (nothing in common) to 1 (the same words). */
export function likeness(a: string, b: string): number {
	if (a === b) return 1;
	const words = (text: string) => new Set(text.split(' ').filter(Boolean));
	const wa = words(a);
	const wb = words(b);
	if (wa.size === 0 || wb.size === 0) return 0;
	let shared = 0;
	for (const word of wa) if (wb.has(word)) shared++;
	return shared / (wa.size + wb.size - shared);
}

/** Below this likeness to what was learned, a card counts as changed: it may be a different question now. */
export const CHANGED_BELOW = 0.5;
