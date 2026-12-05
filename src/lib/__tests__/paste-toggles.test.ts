import { describe, expect, it } from 'vitest';
import { hasToggles, normalizeToggles, pastedToggles, qaToToggles, toggleTitle } from '$lib/editor/paste-toggles';
import { titleImage, titleImages, titleImagesToHtml, titleText, toggleParts } from '$lib/editor/toggle-markdown';

describe('toggles an assistant wrote', () => {
	const canonical = '<details>\n<summary>What is a stock?</summary>\n\nAn accumulation.\n\n</details>';

	it('brings <details> in any shape into the shape Kurumi reads', () => {
		expect(normalizeToggles('<details><summary>What is a stock?</summary>An accumulation.</details>')).toBe(canonical);
		expect(normalizeToggles('<details open>\n  <summary><b>What is</b> a stock?</summary>\n  An accumulation.\n</details>')).toBe(canonical);
		// An answer indented inside its tags keeps its own shape (a list), not the indentation
		expect(normalizeToggles('<details>\n    <summary>Q</summary>\n    - one\n      - nested\n</details>')).toBe('<details>\n<summary>Q</summary>\n\n- one\n  - nested\n\n</details>');
		// Wrapped in a code block, as assistants like to: opened up
		expect(normalizeToggles('Here you go:\n\n```html\n<details><summary>What is a stock?</summary>An accumulation.</details>\n```')).toBe(`Here you go:\n\n${canonical}`);
		// Two in a row, and one inside another
		const two = normalizeToggles('<details><summary>A</summary>one</details><details><summary>B</summary>two<details><summary>C</summary>three</details></details>');
		expect(two.match(/<details>\n<summary>/g)).toHaveLength(3);
		expect(two.match(/^<\/details>$/gm)).toHaveLength(3);
		// Every opening line is one the editor takes for a toggle
		for (const line of two.split('\n\n').filter((b) => b.startsWith('<details>'))) expect(toggleParts(line)).not.toBeNull();
	});

	it('leaves other code, and text that only mentions the tags, alone', () => {
		const code = '```js\nconst html = "<details><summary>x</summary>y</details>";\n```';
		expect(normalizeToggles(`${code}\n\n<details><summary>Q</summary>A</details>`)).toBe(`${code}\n\n<details>\n<summary>Q</summary>\n\nA\n\n</details>`);
		expect(hasToggles('Use <details> for this.')).toBe(false);
		expect(pastedToggles('Just a sentence.')).toBeNull();
		expect(toggleTitle('  a <i>b</i>\n c < d ')).toBe('a b c ‹ d');
	});

	it('reads "Q: … A: …" pairs, in a few languages, and only when that is all there is', () => {
		const made = qaToToggles('Cards for chapter 2:\n\nQ: What is a stock?\nA: An accumulation.\nIt changes through flows.\n\n**Frage 2:** Was ist ein Fluss?\n**Antwort:** Eine Änderungsrate.\n');
		expect(made).toBe('Cards for chapter 2:\n\n<details>\n<summary>What is a stock?</summary>\n\nAn accumulation.\nIt changes through flows.\n\n</details>\n\n<details>\n<summary>Was ist ein Fluss?</summary>\n\nEine Änderungsrate.\n\n</details>');
		expect(qaToToggles('Q: only one?\nA: yes')).toBeNull();
		expect(qaToToggles('Q: first\nQ: second\nA: two')).toBeNull();
		expect(qaToToggles('Some notes.\nMore notes.\nQ: a\nA: b\nQ: c\nA: d')).toBeNull();
		expect(qaToToggles('A: an answer\nB: something else')).toBeNull();
		expect(pastedToggles('1. Q: a?\n   A: b\n2. Q: c?\n   A: d')).toContain('<summary>c?</summary>');
	});
});

describe('pictures in a toggle title', () => {
	it('are written as Markdown that keeps the title one line of text', () => {
		expect(titleImage('plot [v2] <final>\nx', 'blob:abc123')).toBe('![plot v2 final x](blob:abc123)');
		const title = `What does it show? ${titleImage('matrix', 'blob:abc123')}`;
		expect(toggleParts(`<details>\n<summary>${title}</summary>`)?.summary).toBe(title);
		expect(titleImages(title)).toEqual([{ from: 19, to: 41, alt: 'matrix', ref: 'blob:abc123' }]);
		expect(titleImages('A link ![x](https://example.com/x.png) is not one')).toEqual([]);
	});

	it('read as words in lists and as pictures where the title is drawn', () => {
		expect(titleText('What does it show? ![matrix](blob:abc123)', '(picture)')).toBe('What does it show? matrix');
		expect(titleText('![pasted image](blob:abc123)', '(picture)')).toBe('(picture)');
		expect(titleImagesToHtml('<details>\n<summary>See ![a "b"](blob:abc123)</summary>\n\n![body](blob:def456)\n\n</details>')).toBe(
			'<details>\n<summary>See <img src="blob:abc123" alt="a &quot;b&quot;"></summary>\n\n![body](blob:def456)\n\n</details>'
		);
	});
});
