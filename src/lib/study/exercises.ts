/**
 * Practice exams: exercises to solve, next to the cards to remember.
 *
 * An exercise is a region of a page of an exam PDF, shown as a picture
 * of that region, so formulas, figures and scans all look as printed.
 * Each has a type ("Integrals", "Thermodynamics"); how often a type
 * comes up across the exams is how much it matters, and the most
 * important exercises that are least well known are served first.
 * Nothing here asks a model: the split is read off the PDF's own
 * numbering and corrected by hand, the rest is counting and FSRS.
 */

import type { Exercise, ExercisePart } from '$lib/db/types';
import { isDue, isNew, recall, type Memory } from './scheduler';

// ------------------------------------------------------------ finding exercises in a PDF

/** A line of text on a page, top and height as shares of the page's height. */
export interface PageLine {
	text: string;
	top: number;
	height: number;
}

export interface Proposal {
	label: string;
	type: string;
	parts: ExercisePart[];
}

const WORDS =
	'Aufgabe|Übung|Uebung|Frage|Exercise|Problem|Question|Task|Exercice|Problème|Ejercicio|Problema|Pregunta|Esercizio|Opgave|問題|问题|题目|문제';
/** "Aufgabe 3", "Exercise 2b:", "Problem 4 (10 points)". */
const NAMED = new RegExp(`^\\s*(?:${WORDS})\\s*(\\d{1,3}\\s?[a-z]?)(?![\\w])\\s*[.:)\\-–]?\\s*(.*)$`, 'i');
/** "3.", "3)" at the start of a line. */
const NUMBERED = /^\s*(\d{1,2})\s?[.)]\s+(\S.*)$/;
/** "(10 Punkte)", "[5 points]", "8 P." at the end of a heading. */
const POINTS = /[([]?\s*\d+(?:[.,]\d+)?\s*(?:Punkte?n?|Pkte?\.?|P\.?|points?|pts?\.?|marks?|puntos?|分|점)\s*[)\]]?\s*$/i;

/** What an exercise's heading says it is about, or nothing when it reads like the task itself. */
export function typeFromHeading(rest: string): string {
	const text = rest.replace(POINTS, '').replace(/^[\s:.\-–]+|[\s:.\-–]+$/g, '').trim();
	if (!text || text.length > 40 || /[.?!=]/.test(text) || text.split(/\s+/).length > 5) return '';
	return text;
}

interface Start {
	page: number;
	top: number;
	label: string;
	type: string;
}

/** A little above the line, so its ascenders are in the picture. */
const ABOVE = 0.008;
const MARGIN_X = 0.03;
const PAGE_END = 0.97;
/** A start this close to the top of a page begins the page: nothing of the previous exercise is above it. */
const TOP_OF_PAGE = 0.12;
const round = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Where the exercises of a PDF begin and end, from its lines of text.
 * Headings that name themselves ("Aufgabe 3") are trusted; bare numbers
 * ("3.") only when no page has those and the numbers count up from the
 * first. An exercise runs to the next one, onto the following page if
 * the next begins there below the top. Nothing found (a scan): empty.
 */
export function proposeExercises(pages: PageLine[][]): Proposal[] {
	let starts: Start[] = [];
	pages.forEach((lines, at) => {
		for (const line of lines) {
			const m = NAMED.exec(line.text);
			if (m) starts.push({ page: at + 1, top: line.top, label: m[1].replace(/\s/g, ''), type: typeFromHeading(m[2]) });
		}
	});
	if (starts.length === 0) {
		const numbered: Start[] = [];
		pages.forEach((lines, at) => {
			for (const line of lines) {
				const m = NUMBERED.exec(line.text);
				// Only the next number in line counts: "2." inside exercise 1 is a list, not exercise 2.
				if (m && Number(m[1]) === numbered.length + 1) numbered.push({ page: at + 1, top: line.top, label: m[1], type: '' });
			}
		});
		if (numbered.length >= 2) starts = numbered;
	}
	starts.sort((a, b) => a.page - b.page || a.top - b.top);

	return starts.map((start, at) => {
		const next = starts[at + 1];
		const from = Math.max(0, start.top - ABOVE);
		const parts: ExercisePart[] = [];
		const part = (page: number, top: number, bottom: number) => {
			if (bottom - top > 0.02) parts.push({ page, rect: [MARGIN_X, round(top), 1 - 2 * MARGIN_X, round(bottom - top)] });
		};
		if (next && next.page === start.page) part(start.page, from, next.top - ABOVE);
		else {
			part(start.page, from, PAGE_END);
			// The pages between, and the top of the page the next one begins on.
			const last = next ? next.page : Math.min(pages.length, start.page);
			for (let page = start.page + 1; page <= last; page++) {
				if (next && page === next.page) {
					if (next.top > TOP_OF_PAGE) part(page, 0.03, next.top - ABOVE);
				} else part(page, 0.03, PAGE_END);
			}
		}
		return { label: start.label, type: start.type, parts };
	});
}

/** Text items of a PDF page (pdf.js `getTextContent`) as lines, top to bottom. */
export function linesOfPage(items: { str: string; transform: number[]; height: number }[], pageHeight: number): PageLine[] {
	const rows: { y: number; height: number; parts: { x: number; str: string }[] }[] = [];
	for (const item of items) {
		if (!item.str.trim()) continue;
		const y = item.transform[5];
		const height = item.height || Math.abs(item.transform[3]) || 10;
		let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, height * 0.4));
		if (!row) rows.push((row = { y, height, parts: [] }));
		row.height = Math.max(row.height, height);
		row.parts.push({ x: item.transform[4], str: item.str });
	}
	return rows
		.sort((a, b) => b.y - a.y)
		.map((row) => ({
			text: row.parts
				.sort((a, b) => a.x - b.x)
				.map((p) => p.str)
				.join(' ')
				.replace(/\s+/g, ' ')
				.trim(),
			top: round(Math.min(1, Math.max(0, (pageHeight - row.y - row.height) / pageHeight))),
			height: round(row.height / pageHeight)
		}));
}

// ------------------------------------------------------------ what matters most

export const UNSORTED = '';

export interface TypeStanding {
	type: string;
	exercises: Exercise[];
	/** How many of the exams it comes up in. */
	exams: number;
	/** 0 to 1: the share of exams it comes up in. In every exam: 1. */
	importance: number;
	/** How much of it would be solved right now, 0 to 1. */
	mastery: number;
	due: number;
	fresh: number;
}

const memoryOf = (exercise: Exercise) => exercise.memory as Memory | undefined;
const sameType = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The exercise types, most important first. Importance is how many of
 * the exams a type comes up in (an exam that asks it three times still
 * counts once: it says the type is on the exam, not that it is three
 * times as likely); with one exam only, how many exercises it has.
 * `examCount`: exams that have any exercise at all.
 */
export function standings(exercises: Exercise[], now: Date): TypeStanding[] {
	const live = exercises.filter((e) => !e.off);
	const examCount = new Set(live.map((e) => e.examId)).size;
	const groups: TypeStanding[] = [];
	for (const exercise of live) {
		let group = groups.find((g) => sameType(g.type, exercise.type ?? ''));
		if (!group) groups.push((group = { type: (exercise.type ?? '').trim(), exercises: [], exams: 0, importance: 0, mastery: 0, due: 0, fresh: 0 }));
		group.exercises.push(exercise);
	}
	const most = Math.max(1, ...groups.map((g) => g.exercises.length));
	for (const group of groups) {
		group.exams = new Set(group.exercises.map((e) => e.examId)).size;
		group.importance = examCount > 1 ? group.exams / examCount : group.exercises.length / most;
		group.mastery = group.exercises.reduce((sum, e) => sum + recall(memoryOf(e), now), 0) / group.exercises.length;
		group.due = group.exercises.filter((e) => !isNew(memoryOf(e)) && isDue(memoryOf(e)!, now)).length;
		group.fresh = group.exercises.filter((e) => isNew(memoryOf(e))).length;
	}
	// Unsorted exercises can't be said to matter: they come last.
	return groups.sort(
		(a, b) => Number(a.type === UNSORTED) - Number(b.type === UNSORTED) || b.importance - a.importance || b.exercises.length - a.exercises.length || a.type.localeCompare(b.type)
	);
}

/**
 * The exercises to solve now, in order: what is due or never tried,
 * the most important type first, and within a type what is least well
 * known. One exercise of each type in turn, so the session doesn't
 * spend itself on a single type while another, nearly as important,
 * waits (and solving alternating types is the better practice).
 */
export function exerciseQueue(exercises: Exercise[], now: Date, onlyType?: string): string[] {
	const groups = standings(exercises, now).filter((g) => onlyType === undefined || sameType(g.type, onlyType));
	const piles = groups
		.map((group) =>
			group.exercises
				.filter((e) => isNew(memoryOf(e)) || isDue(memoryOf(e)!, now))
				// Due ones before new ones: what was learned is about to be lost.
				.sort((a, b) => Number(isNew(memoryOf(a))) - Number(isNew(memoryOf(b))) || recall(memoryOf(a), now) - recall(memoryOf(b), now) || a.createdAt - b.createdAt)
		)
		.filter((pile) => pile.length > 0);
	const out: string[] = [];
	for (let round = 0; piles.some((pile) => round < pile.length); round++) {
		for (const pile of piles) if (round < pile.length) out.push(pile[round].id);
	}
	return out;
}

/** "Exam 2023 · 3b": what an exercise is called where a name is needed. */
export function exerciseName(exercise: Pick<Exercise, 'label'>, examName: string): string {
	const exam = examName.replace(/\.pdf$/i, '');
	return exercise.label ? `${exam} · ${exercise.label}` : exam;
}
