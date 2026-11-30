/**
 * Formulas in pasted text. Chat assistants and many sites write TeX with
 * its own delimiters, `\( … \)` in a line and `\[ … \]` on lines of their
 * own; Kurumi (like Pandoc and Obsidian) writes `$…$` and `$$…$$`. Pasted
 * as it came, the formula stayed a line of backslashes. Pure: no DOM.
 */

/** Does the text hold a formula in TeX's own delimiters? */
export function hasTexDelimiters(text: string): boolean {
	return /\\\([^\n]+?\\\)|\\\[[\s\S]+?\\\]/.test(text);
}

const block = (tex: string) => `\n\n$$\n${tex.trim()}\n$$\n\n`;
const inline = (tex: string) => `$${tex.trim().replace(/\s*\n\s*/g, ' ')}$`;

function convert(prose: string): string {
	return prose
		.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => block(tex))
		.replace(/\\\(([^\n]+?)\\\)/g, (_, tex: string) => inline(tex));
}

/**
 * `\( … \)` → `$…$` and `\[ … \]` → a `$$` block. Code is left alone:
 * fenced blocks and `inline code` keep their backslashes.
 */
export function texDelimitersToDollars(markdown: string): string {
	if (!hasTexDelimiters(markdown)) return markdown;
	// Fenced code blocks first (``` or ~~~, closed by the same fence), then inline code.
	const parts = markdown.split(/(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[ \t]*$)/m);
	const out: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		// split() with two capture groups yields: text, fenced block, fence, text, …
		if (i % 3 === 1) out.push(parts[i]);
		else if (i % 3 === 0) {
			out.push(
				parts[i]
					.split(/(`+[^`\n]*`+)/)
					.map((piece, at) => (at % 2 ? piece : convert(piece)))
					.join('')
			);
		}
	}
	return out.join('').replace(/\n{3,}/g, '\n\n');
}

/** A stand-in for a formula while HTML is turned into Markdown, which would escape its backslashes and underscores. */
export const mathToken = (index: number) => `KURUMIMATHTOKEN${index}END`;

/** Put the formulas back where their stand-ins are. */
export function restoreMath(markdown: string, formulas: { tex: string; display: boolean }[]): string {
	if (formulas.length === 0) return markdown;
	return markdown
		.replace(/KURUMIMATHTOKEN(\d+)END/g, (whole, index: string) => {
			const formula = formulas[Number(index)];
			if (!formula) return whole;
			return formula.display ? block(formula.tex) : inline(formula.tex);
		})
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}
