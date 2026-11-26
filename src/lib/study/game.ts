/**
 * The game around studying: points, levels, a daily goal and a streak.
 * Kept honest on purpose: points come from reviews done, not from time
 * spent or taps; nothing is lost by missing a day except the streak count;
 * there are no notifications nagging to come back.
 */

import type { Grade } from './scheduler';

/** What one device did on one day. Days are summed across devices, so two devices never overwrite each other. */
export interface StudyDay {
	/** `<YYYY-MM-DD>:<device>`. */
	id: string;
	date: string;
	reviews: number;
	/** Reviews answered with anything but "again". */
	remembered: number;
	/** Cards seen for the first time. */
	learned: number;
	points: number;
	updatedAt: number;
	[key: string]: unknown;
}

/** Points for one answer: remembering is worth more than forgetting, and effort ("hard") nearly as much as ease. */
export const POINTS: Record<Grade, number> = { again: 2, hard: 8, good: 10, easy: 12 };
/** Extra for a card met for the first time. */
export const POINTS_NEW = 5;

export const DEFAULT_DAILY_GOAL = 20;

export interface DayTotal {
	date: string;
	reviews: number;
	remembered: number;
	learned: number;
	points: number;
}

/** The days, each summed over its devices, oldest first. */
export function totalsByDay(days: StudyDay[]): DayTotal[] {
	const byDate = new Map<string, DayTotal>();
	for (const day of days) {
		const total = byDate.get(day.date) ?? { date: day.date, reviews: 0, remembered: 0, learned: 0, points: 0 };
		total.reviews += day.reviews || 0;
		total.remembered += day.remembered || 0;
		total.learned += day.learned || 0;
		total.points += day.points || 0;
		byDate.set(day.date, total);
	}
	return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

const dayBefore = (iso: string): string => {
	const d = new Date(`${iso}T12:00:00`);
	d.setDate(d.getDate() - 1);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Days in a row with at least one review, counting back from today. Today
 * without a review yet doesn't break it: the streak is still yesterday's
 * until the day is over.
 */
export function streak(totals: DayTotal[], today: string): { days: number; doneToday: boolean } {
	const studied = new Set(totals.filter((t) => t.reviews > 0).map((t) => t.date));
	const doneToday = studied.has(today);
	let days = 0;
	for (let day = doneToday ? today : dayBefore(today); studied.has(day); day = dayBefore(day)) days++;
	return { days, doneToday };
}

/** Points needed to reach a level from the one before: 100, 150, 200, … Level 1 starts at 0. */
const stepTo = (level: number) => 50 + 50 * (level - 1);

export interface Level {
	level: number;
	/** Points into the current level, and how many it takes. */
	into: number;
	needed: number;
}

export function levelFor(points: number): Level {
	let level = 1;
	let left = Math.max(0, Math.floor(points));
	while (left >= stepTo(level + 1)) {
		left -= stepTo(level + 1);
		level++;
	}
	return { level, into: left, needed: stepTo(level + 1) };
}

export interface Standing {
	points: number;
	level: Level;
	streak: number;
	/** The longest run of days so far. */
	bestStreak: number;
	today: DayTotal;
	goal: number;
	goalReached: boolean;
}

export function standing(days: StudyDay[], today: string, goal = DEFAULT_DAILY_GOAL): Standing {
	const totals = totalsByDay(days);
	const points = totals.reduce((sum, t) => sum + t.points, 0);
	let best = 0;
	let run = 0;
	let previous: string | null = null;
	for (const total of totals) {
		if (total.reviews === 0) continue;
		run = previous !== null && dayBefore(total.date) === previous ? run + 1 : 1;
		previous = total.date;
		best = Math.max(best, run);
	}
	const todayTotal = totals.find((t) => t.date === today) ?? { date: today, reviews: 0, remembered: 0, learned: 0, points: 0 };
	return {
		points,
		level: levelFor(points),
		streak: streak(totals, today).days,
		bestStreak: best,
		today: todayTotal,
		goal,
		goalReached: todayTotal.reviews >= goal
	};
}
