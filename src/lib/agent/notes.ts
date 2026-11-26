/**
 * What the agent needs to work on a note like a person would: see how it
 * is laid out, read the part it needs, and change one place without
 * rewriting the rest. Pure functions over Markdown, no store.
 */

export interface Heading {
	level: number;
	text: string;
	/** 1-based line of the heading. */
	line: number;
}

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** The headings of a note, outside code blocks. */
export function outline(markdown: string): Heading[] {
	const out: Heading[] = [];
	let fenced = false;
	markdown.split('\n').forEach((line, at) => {
		if (FENCE.test(line)) fenced = !fenced;
		if (fenced) return;
		const match = HEADING.exec(line);
		if (match) out.push({ level: match[1].length, text: match[2], line: at + 1 });
	});
	return out;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The lines a heading's section covers: from the heading to the next one of its level or higher. 0-based, end exclusive. */
export function sectionRange(markdown: string, heading: string): { start: number; end: number; level: number } | null {
	const headings = outline(markdown);
	const wanted = heading.replace(/^#+\s*/, '');
	const at = headings.findIndex((h) => same(h.text, wanted));
	if (at === -1) return null;
	const next = headings.slice(at + 1).find((h) => h.level <= headings[at].level);
	return { start: headings[at].line - 1, end: next ? next.line - 1 : markdown.split('\n').length, level: headings[at].level };
}

/** How much of a note one read returns. More than this and the agent reads on with `from`. */
export const READ_CHARS = 12_000;

export interface NoteExcerpt {
	/** The text, as written. */
	text: string;
	/** 1-based lines it covers. */
	from: number;
	to: number;
	totalLines: number;
	/** The line to continue from, when there is more. */
	next?: number;
}

/** Part of a note: a section by heading, or lines from `from`, at most READ_CHARS. */
export function readPart(markdown: string, options: { section?: string; from?: number } = {}): NoteExcerpt | { error: string } {
	const lines = markdown.split('\n');
	let start = Math.max(1, Math.floor(options.from ?? 1));
	let end = lines.length;
	if (options.section) {
		const range = sectionRange(markdown, options.section);
		if (!range) return { error: `No heading "${options.section}" in this note. Its headings: ${outline(markdown).map((h) => h.text).join(' | ') || '(none)'}` };
		start = range.start + 1;
		end = range.end;
	}
	if (start > lines.length) return { error: `The note has ${lines.length} lines.` };
	let chars = 0;
	let to = start - 1;
	while (to < end && (to === start - 1 || chars + lines[to].length + 1 <= READ_CHARS)) {
		chars += lines[to].length + 1;
		to++;
	}
	return { text: lines.slice(start - 1, to).join('\n'), from: start, to, totalLines: lines.length, ...(to < end ? { next: to + 1 } : {}) };
}

export type NoteEdit =
	| { kind: 'replace'; find: string; replace: string; all?: boolean }
	| { kind: 'section'; heading: string; content: string }
	| { kind: 'append'; content: string }
	| { kind: 'prepend'; content: string };

/**
 * Apply one edit. A `replace` must name text that is in the note exactly
 * once (or say `all`): an edit that could land in the wrong place is
 * refused with what to do instead, never guessed.
 */
export function applyEdit(markdown: string, edit: NoteEdit): { ok: true; body: string } | { ok: false; error: string } {
	switch (edit.kind) {
		case 'replace': {
			if (!edit.find) return { ok: false, error: '`find` is empty. Give the exact text to replace, or use append.' };
			const count = markdown.split(edit.find).length - 1;
			if (count === 0) return { ok: false, error: 'That text is not in the note. Read the note again and copy the text exactly, including punctuation and line breaks.' };
			if (count > 1 && !edit.all) return { ok: false, error: `That text is in the note ${count} times. Include more of the surrounding text so it matches one place, or set all to true.` };
			return { ok: true, body: edit.all ? markdown.split(edit.find).join(edit.replace) : markdown.replace(edit.find, () => edit.replace) };
		}
		case 'section': {
			const range = sectionRange(markdown, edit.heading);
			if (!range) return { ok: false, error: `No heading "${edit.heading}" in this note. Its headings: ${outline(markdown).map((h) => h.text).join(' | ') || '(none)'}` };
			const lines = markdown.split('\n');
			const content = edit.content.replace(/^\n+|\n+$/g, '');
			const tail = lines.slice(range.end);
			// The heading stays; what is under it is replaced.
			const body = [...lines.slice(0, range.start + 1), '', ...(content ? [content, ''] : []), ...tail].join('\n');
			return { ok: true, body: tail.length ? body : body.replace(/\n+$/, '\n') };
		}
		case 'append':
			return { ok: true, body: markdown.replace(/\n*$/, '') + (markdown.trim() ? '\n\n' : '') + edit.content.replace(/^\n+/, '') };
		case 'prepend':
			return { ok: true, body: edit.content.replace(/\n+$/, '') + (markdown.trim() ? '\n\n' : '') + markdown.replace(/^\n+/, '') };
	}
}

export interface DiffLine {
	kind: 'same' | 'add' | 'remove';
	text: string;
}

/**
 * A line diff for showing an edit: changed lines with a little context,
 * `…` where unchanged lines are left out. Longest common subsequence;
 * for very long notes only the changed window is compared.
 */
export function diffLines(before: string, after: string, context = 2): DiffLine[] {
	const a = before.split('\n');
	const b = after.split('\n');
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	const midA = a.slice(head, a.length - tail);
	const midB = b.slice(head, b.length - tail);
	let middle: DiffLine[];
	if (midA.length * midB.length > 250_000) {
		middle = [...midA.map((text) => ({ kind: 'remove' as const, text })), ...midB.map((text) => ({ kind: 'add' as const, text }))];
	} else {
		const table = Array.from({ length: midA.length + 1 }, () => new Uint16Array(midB.length + 1));
		for (let i = midA.length - 1; i >= 0; i--) {
			for (let j = midB.length - 1; j >= 0; j--) {
				table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
			}
		}
		middle = [];
		let i = 0;
		let j = 0;
		while (i < midA.length && j < midB.length) {
			if (midA[i] === midB[j]) {
				middle.push({ kind: 'same', text: midA[i] });
				i++;
				j++;
			} else if (table[i + 1][j] >= table[i][j + 1]) middle.push({ kind: 'remove', text: midA[i++] });
			else middle.push({ kind: 'add', text: midB[j++] });
		}
		while (i < midA.length) middle.push({ kind: 'remove', text: midA[i++] });
		while (j < midB.length) middle.push({ kind: 'add', text: midB[j++] });
	}
	const all: DiffLine[] = [...a.slice(0, head).map((text) => ({ kind: 'same' as const, text })), ...middle, ...a.slice(a.length - tail).map((text) => ({ kind: 'same' as const, text }))];
	// Keep changed lines and `context` lines around them.
	const keep = new Uint8Array(all.length);
	all.forEach((line, at) => {
		if (line.kind === 'same') return;
		for (let k = Math.max(0, at - context); k <= Math.min(all.length - 1, at + context); k++) keep[k] = 1;
	});
	const out: DiffLine[] = [];
	all.forEach((line, at) => {
		if (keep[at]) out.push(line);
		else if (out.length && out[out.length - 1].text !== '…' && keep.indexOf(1, at) !== -1) out.push({ kind: 'same', text: '…' });
	});
	return out;
}

/** How many lines an edit added and removed. */
export function diffStat(lines: DiffLine[]): { added: number; removed: number } {
	return { added: lines.filter((l) => l.kind === 'add').length, removed: lines.filter((l) => l.kind === 'remove').length };
}
