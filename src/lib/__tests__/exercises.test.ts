import { describe, expect, it } from 'vitest';
import type { Exercise } from '$lib/db/types';
import { exerciseName, exerciseQueue, linesOfPage, proposeExercises, standings, typeFromHeading, type PageLine } from '$lib/study/exercises';
import { grade, newMemory } from '$lib/study/scheduler';

const line = (text: string, top: number): PageLine => ({ text, top, height: 0.015 });

describe('finding the exercises of an exam', () => {
	it('splits a page at headings that name themselves', () => {
		const found = proposeExercises([
			[line('Analysis I, Probeprüfung', 0.05), line('Aufgabe 1: Integrale (10 Punkte)', 0.2), line('Berechnen Sie …', 0.24), line('Aufgabe 2 Grenzwerte', 0.55), line('Bestimmen Sie …', 0.6)]
		]);
		expect(found.map((f) => [f.label, f.type])).toEqual([
			['1', 'Integrale'],
			['2', 'Grenzwerte']
		]);
		// The first ends where the second begins; the second runs to the end of the page.
		expect(found[0].parts).toHaveLength(1);
		expect(found[0].parts[0].rect[1]).toBeCloseTo(0.192);
		expect(found[0].parts[0].rect[1] + found[0].parts[0].rect[3]).toBeCloseTo(0.542);
		expect(found[1].parts[0].rect[1] + found[1].parts[0].rect[3]).toBeCloseTo(0.97);
	});

	it('follows an exercise over the page break', () => {
		const found = proposeExercises([
			[line('Exercise 1', 0.1), line('Exercise 2b: Series', 0.6)],
			[line('… continued', 0.1), line('Exercise 3', 0.5)],
			[line('Exercise 4', 0.05)]
		]);
		expect(found.map((f) => f.label)).toEqual(['1', '2b', '3', '4']);
		expect(found[1].parts.map((p) => p.page)).toEqual([1, 2]);
		expect(found[1].parts[1].rect[1] + found[1].parts[1].rect[3]).toBeCloseTo(0.492);
		// The next one starts at the top of its page: nothing of this one is there.
		expect(found[2].parts.map((p) => p.page)).toEqual([2]);
	});

	it('takes bare numbers only when they count up, and nothing from a scan', () => {
		const numbered = proposeExercises([[line('1. Compute the derivative', 0.1), line('2. of this and', 0.15), line('7. not this', 0.3), line('3. Then integrate', 0.5)]]);
		expect(numbered.map((f) => f.label)).toEqual(['1', '2', '3']);
		expect(proposeExercises([[line('1. A lone numbered line', 0.2)]])).toEqual([]);
		expect(proposeExercises([[], []])).toEqual([]);
		// Named headings win: the numbered list inside an exercise is not split.
		expect(proposeExercises([[line('Problem 1', 0.1), line('1. first step', 0.2), line('2. second step', 0.3)]])).toHaveLength(1);
	});

	it('reads a type off a heading, not off a sentence', () => {
		expect(typeFromHeading('Integralrechnung (10 Punkte)')).toBe('Integralrechnung');
		expect(typeFromHeading(': Linear algebra [5 points]')).toBe('Linear algebra');
		expect(typeFromHeading('(8 P.)')).toBe('');
		expect(typeFromHeading('Compute the following integral and explain each step.')).toBe('');
		expect(typeFromHeading('Sei f(x) = x^2')).toBe('');
	});

	it('puts text items into lines, top to bottom', () => {
		const item = (str: string, x: number, y: number) => ({ str, transform: [12, 0, 0, 12, x, y], height: 12 });
		const lines = linesOfPage([item('Berechnen', 50, 600), item('1:', 110, 700), item('Aufgabe', 50, 700.5), item(' ', 100, 700)], 800);
		expect(lines.map((l) => l.text)).toEqual(['Aufgabe 1:', 'Berechnen']);
		expect(lines[0].top).toBeCloseTo((800 - 700.5 - 12) / 800, 2);
	});
});

describe('what to solve first', () => {
	const now = new Date('2026-12-01T10:00:00Z');
	let n = 0;
	const exercise = (examId: string, type: string, extra: Partial<Exercise> = {}): Exercise => ({
		id: `x${++n}`,
		examId,
		label: String(n),
		type,
		parts: [{ page: 1, rect: [0, 0, 1, 0.5] }],
		vaultId: 'v',
		createdAt: n,
		updatedAt: n,
		...extra
	});
	const solved = (days: number) => grade(grade(newMemory(new Date(now.getTime() - days * 864e5)), 'good', new Date(now.getTime() - days * 864e5)), 'easy', new Date(now.getTime() - days * 864e5 + 600_000));

	it('ranks types by how many exams they come up in', () => {
		const all = [exercise('a', 'Integrals'), exercise('a', 'Integrals'), exercise('b', 'integrals '), exercise('c', 'Integrals'), exercise('a', 'Series'), exercise('b', 'Series'), exercise('c', 'Proofs'), exercise('c', ''), exercise('c', 'Proofs', { off: true })];
		const ranked = standings(all, now);
		expect(ranked.map((g) => [g.type, g.exams, g.exercises.length])).toEqual([
			['Integrals', 3, 4],
			['Series', 2, 2],
			['Proofs', 1, 1],
			['', 1, 1]
		]);
		expect(ranked[0].importance).toBe(1);
		expect(ranked[1].importance).toBeCloseTo(2 / 3);
		expect(ranked[0].fresh).toBe(4);
	});

	it('with one exam, counts exercises', () => {
		const ranked = standings([exercise('a', 'Proofs'), exercise('a', 'Series'), exercise('a', 'Series')], now);
		expect(ranked.map((g) => g.type)).toEqual(['Series', 'Proofs']);
		expect(ranked[1].importance).toBe(0.5);
	});

	it('serves the most important type first, a type in turn, and leaves out what is known', () => {
		const i1 = exercise('a', 'Integrals');
		const i2 = exercise('b', 'Integrals');
		const known = exercise('c', 'Integrals', { memory: solved(0) });
		const fading = exercise('c', 'Integrals', { memory: solved(400) });
		const s1 = exercise('a', 'Series');
		const off = exercise('b', 'Series', { off: true });
		const queue = exerciseQueue([s1, i1, i2, known, fading, off], now);
		// What was learned and is fading comes before what is new; types alternate.
		expect(queue).toEqual([fading.id, s1.id, i1.id, i2.id]);
		expect(exerciseQueue([s1, i1, i2], now, 'series')).toEqual([s1.id]);
		expect(standings([known, fading], now)[0].due).toBe(1);
	});

	it('names an exercise by its exam and number', () => {
		expect(exerciseName({ label: '3b' }, 'Analysis 2023.pdf')).toBe('Analysis 2023 · 3b');
		expect(exerciseName({ label: '' }, 'Scan.PDF')).toBe('Scan');
	});
});
