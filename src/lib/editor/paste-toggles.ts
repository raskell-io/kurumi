/**
 * Toggles written by someone else: a chat assistant asked for study
 * cards answers with <details> in whatever shape it likes (all on one
 * line, inside a code block, with bold in the title), or with plain
 * "Q: … A: …" pairs. Pasted, both become toggles, which means cards in
 * Study. Pure, for tests; pasteMarkdown.ts calls it.
 */

const FENCE = /^(```|~~~)([\w-]*)[ \t]*\n([\s\S]*?)\n\1[ \t]*$/gm;
const DETAILS = /<details[\s>]/i;

/** Whether a text holds <details> toggles, as tags (not as a mention of the word). */
export function hasToggles(text: string): boolean {
	return DETAILS.test(text) && /<summary[\s>]/i.test(text) && /<\/details>/i.test(text);
}

/** A title as one line of plain text: no tags (a title can't hold them), no line breaks. */
export function toggleTitle(raw: string): string {
	return raw
		.replace(/<[^>]*>/g, '')
		.replace(/&nbsp;/g, ' ')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/\s+/g, ' ')
		.replace(/</g, '‹')
		.trim();
}

/** One toggle as Kurumi writes it (toggle-markdown.ts). */
export function toggleMarkdown(title: string, body: string): string {
	return `<details>\n<summary>${toggleTitle(title)}</summary>\n\n${body.trim()}\n\n</details>`;
}

/** Lines without the indentation they share: an answer written indented inside its tags would read as a code block. */
function dedent(lines: string[]): string[] {
	const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
	const shared = indents.length ? Math.min(...indents) : 0;
	return shared ? lines.map((l) => l.slice(Math.min(shared, /^[ \t]*/.exec(l)![0].length))) : lines;
}

function tidy(text: string): string {
	const marked = text
		.replace(/[ \t]*<details(?:\s[^>]*)?>\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/gi, (_all, title: string) => `\n\n<details>\n<summary>${toggleTitle(title)}</summary>\n\n`)
		.replace(/[ \t]*<\/details>/gi, '\n\n</details>\n\n');
	// Each stretch between tags is one answer (or the text around the toggles): dedent it on its own.
	const out: string[] = [];
	let stretch: string[] = [];
	const flush = () => {
		out.push(...dedent(stretch));
		stretch = [];
	};
	for (const line of marked.split('\n')) {
		if (/^<details>$|^<summary>[^<\n]*<\/summary>$|^<\/details>$/.test(line)) {
			flush();
			out.push(line);
		} else stretch.push(line);
	}
	flush();
	return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/**
 * <details> toggles in any shape as the shape Kurumi reads. A code block
 * that holds toggles (the assistant wrapped its answer in ```html) is
 * opened up; any other code block is left as it is.
 */
export function normalizeToggles(text: string): string {
	if (!hasToggles(text)) return text;
	const kept: string[] = [];
	const outside = text.replace(/\r\n/g, '\n').replace(FENCE, (block, _fence: string, lang: string, inner: string) => {
		if (hasToggles(inner) && /^(|html|xml|markdown|md|text)$/i.test(lang)) return inner;
		kept.push(block);
		return `\u0000${kept.length - 1}\u0000`;
	});
	return tidy(outside)
		.replace(/\u0000(\d+)\u0000/g, (_all, at: string) => kept[Number(at)])
		.trim();
}

const QUESTION = /^\s*(?:[-*]\s*|\d+[.)]\s*)?(?:\*\*)?(?:Q|Question|Frage|F|Pregunta|P|Domanda|Vraag)(?:\s*\d+)?\s*[:.)]\s*(?:\*\*)?\s*(.*)$/i;
const ANSWER = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:A|Answer|Antwort|Réponse|R|Respuesta|Risposta|Antwoord)(?:\s*\d+)?\s*[:.)]\s*(?:\*\*)?\s*(.*)$/i;

/**
 * "Q: … A: …" pairs as toggles, or null when the text isn't a list of
 * such pairs. Strict on purpose: at least two pairs, and nothing else
 * in the text but an optional line before the first, so a note that
 * merely contains "Q:" somewhere is left alone.
 */
export function qaToToggles(text: string): string | null {
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	const pairs: { question: string; answer: string[] }[] = [];
	const intro: string[] = [];
	let current: { question: string; answer: string[] } | null = null;
	let answering = false;
	for (const line of lines) {
		const q = QUESTION.exec(line);
		const a = ANSWER.exec(line);
		if (q && q[1].trim()) {
			if (current && !answering) return null; // a question without an answer
			current = { question: q[1].trim().replace(/\*\*$/, ''), answer: [] };
			answering = false;
			pairs.push(current);
		} else if (a && current && !answering) {
			answering = true;
			if (a[1].trim()) current.answer.push(a[1]);
		} else if (current && answering) current.answer.push(line);
		else if (current) {
			// More of a question that runs over lines.
			if (line.trim()) current.question += ` ${line.trim()}`;
		} else if (line.trim()) intro.push(line);
	}
	if (pairs.length < 2 || intro.length > 1 || pairs.some((p) => !p.answer.join('').trim())) return null;
	return [...intro, ...pairs.map((p) => toggleMarkdown(p.question, p.answer.join('\n')))].join('\n\n');
}

/** Whatever of the above applies to a pasted text; null when none does. */
export function pastedToggles(text: string): string | null {
	if (hasToggles(text)) return normalizeToggles(text);
	return qaToToggles(text);
}

// ------------------------------------------------------------ toggles in copied HTML

const OPEN = 'KURUMITOGGLEOPEN';
const CLOSE = 'KURUMITOGGLECLOSE';

/**
 * Take the <details> elements out of a copied page, leaving a marker
 * paragraph where each begins and ends (`restoreToggles` puts the tags
 * there once the rest is Markdown). Returns their titles.
 */
export function liftToggles(doc: Document): string[] {
	const titles: string[] = [];
	// Innermost first, so a toggle inside a toggle is already markers when its parent is handled.
	for (const details of [...doc.querySelectorAll('details')].reverse()) {
		const summary = [...details.children].find((el) => el.tagName === 'SUMMARY');
		const marker = (text: string) => Object.assign(doc.createElement('p'), { textContent: text });
		titles.push(toggleTitle(summary?.textContent ?? ''));
		summary?.remove();
		details.replaceWith(marker(`${OPEN}${titles.length - 1}X`), ...details.childNodes, marker(CLOSE));
	}
	return titles;
}

export function restoreToggles(markdown: string, titles: string[]): string {
	if (titles.length === 0) return markdown;
	return markdown
		.replace(new RegExp(`^${OPEN}(\\d+)X$`, 'gm'), (_all, at: string) => `<details>\n<summary>${titles[Number(at)] ?? ''}</summary>`)
		.replace(new RegExp(`^${CLOSE}$`, 'gm'), '</details>');
}
