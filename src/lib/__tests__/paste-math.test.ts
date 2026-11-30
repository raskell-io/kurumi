import { describe, expect, it } from 'vitest';
import { hasTexDelimiters, mathToken, restoreMath, texDelimitersToDollars } from '$lib/editor/paste-math';

describe('formulas in pasted text', () => {
	it('turns TeX delimiters into dollars', () => {
		expect(texDelimitersToDollars('The area is \\( A = \\pi r^2 \\) for radius \\(r\\).')).toBe('The area is $A = \\pi r^2$ for radius $r$.');
		expect(texDelimitersToDollars('Ridge:\n\\[\n\\hat\\beta = (X^TX + \\lambda I)^{-1}X^Ty\n\\]\nwhere \\(\\lambda > 0\\).')).toBe(
			'Ridge:\n\n$$\n\\hat\\beta = (X^TX + \\lambda I)^{-1}X^Ty\n$$\n\nwhere $\\lambda > 0$.'
		);
		expect(texDelimitersToDollars('\\[ E = mc^2 \\]')).toBe('\n\n$$\nE = mc^2\n$$\n\n');
	});

	it('leaves code, existing dollars and ordinary text alone', () => {
		const code = 'Use `\\(x\\)` in TeX:\n\n```tex\n\\[ a^2 + b^2 = c^2 \\]\n```\n';
		expect(texDelimitersToDollars(code + '\nand \\(y\\).')).toBe(code + '\nand $y$.');
		expect(texDelimitersToDollars('Already $x^2$ and $$y$$.')).toBe('Already $x^2$ and $$y$$.');
		expect(hasTexDelimiters('plain text with (parentheses) and [brackets]')).toBe(false);
		expect(hasTexDelimiters('\\(x\\)')).toBe(true);
	});

	it('puts lifted formulas back as written, not escaped', () => {
		const md = `Solve ${mathToken(0)} to get\n\n${mathToken(1)}\n\nDone.`;
		expect(restoreMath(md, [{ tex: 'x_1^2 + x_2 = 0', display: false }, { tex: '\\frac{a_b}{c}', display: true }])).toBe(
			'Solve $x_1^2 + x_2 = 0$ to get\n\n$$\n\\frac{a_b}{c}\n$$\n\nDone.'
		);
		expect(restoreMath('no formulas', [])).toBe('no formulas');
	});
});
