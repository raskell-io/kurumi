import { describe, it, expect } from 'vitest';
import { assignToggleIds, backOf, likeness, parseToggles, signature, CHANGED_BELOW } from '../study/toggles';
import { grade, isDue, isNew, newMemory, preview, recall } from '../study/scheduler';
import { buildDecks, deckPath, findDeck, type Card } from '../study/decks';
import { afterAnswer, buildQueue } from '../study/session';
import { levelFor, standing, streak, totalsByDay, type StudyDay } from '../study/game';

const toggle = (title: string, body: string, attrs = '') => `<details${attrs}>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;

describe('toggles as cards', () => {
	it('reads title, content, headings and ids', () => {
		const note = ['# Biology', '', '## Cells', '', toggle('What is a cell?', 'The smallest unit of **life**.', ' id="kt-aaaaaaaa"'), '', '## Energy', '', toggle('ATP &amp; ADP', '- one\n- two')].join('\n');
		const cards = parseToggles(note);
		expect(cards.map((c) => [c.id, c.title, c.section, c.depth, c.empty])).toEqual([
			['kt-aaaaaaaa', 'What is a cell?', ['Biology', 'Cells'], 0, false],
			[null, 'ATP & ADP', ['Biology', 'Energy'], 0, false]
		]);
		expect(cards[0].body).toBe('The smallest unit of **life**.');
		expect(cards[1].body).toBe('- one\n- two');
	});

	it('makes a card of every nested toggle, and hides their answers on the parent', () => {
		const inner = toggle('Mitochondria', 'The powerhouse.', ' open id="kt-inner000"');
		const cards = parseToggles(toggle('Organelles', `Parts of a cell.\n\n${inner}`, ' id="kt-outer000"'));
		expect(cards.map((c) => [c.title, c.depth, c.parentId])).toEqual([
			['Organelles', 0, null],
			['Mitochondria', 1, 'kt-outer000']
		]);
		expect(cards[0].body).toContain('<summary>Mitochondria</summary>');
		expect(backOf(cards[0])).toContain('<details id="kt-inner000">');
		expect(backOf(cards[0])).not.toMatch(/<details[^>]*\sopen/);
	});

	it('marks empty toggles, and leaves out examples in code and ones that never close', () => {
		const note = [toggle('Empty', ''), '', '```html', toggle('In code', 'not a card'), '```', '', '<details>\n<summary>Never closed</summary>\n\ntext'].join('\n');
		expect(parseToggles(note).map((c) => [c.title, c.empty])).toEqual([['Empty', true]]);
		expect(parseToggles('No toggles here.')).toEqual([]);
		expect(parseToggles('<details><summary>One line</summary>\n\nBody\n\n</details>').map((c) => c.body)).toEqual(['Body']);
	});

	it('gives ids where there are none, changes nothing else, and is stable', () => {
		const note = [toggle('A', 'a'), '', toggle('B', 'b', ' id="kt-keepme00"'), '', toggle('C', toggle('D', 'd'), ' open')].join('\n');
		let n = 0;
		const taken = new Set<string>();
		const first = assignToggleIds(note, taken, () => `kt-new0000${n++}`);
		expect(first.assigned).toBe(3);
		expect(parseToggles(first.markdown).map((c) => c.id)).toEqual(['kt-new00000', 'kt-keepme00', 'kt-new00001', 'kt-new00002']);
		expect(first.markdown).toContain('<details id="kt-new00001" open>');
		expect(first.markdown.replace(/ id="kt-new0000\d"/g, '')).toBe(note);
		const again = assignToggleIds(first.markdown, new Set());
		expect(again.assigned).toBe(0);
		expect(again.markdown).toBe(first.markdown);
	});

	it('gives a copied toggle an id of its own', () => {
		const original = toggle('Q', 'a', ' id="kt-same0000"');
		const taken = new Set<string>();
		expect(assignToggleIds(original, taken).assigned).toBe(0);
		const copy = assignToggleIds(original, taken, () => 'kt-copy0000');
		expect(copy.assigned).toBe(1);
		expect(parseToggles(copy.markdown)[0].id).toBe('kt-copy0000');
	});

	it('tells a touched-up card from a different question', () => {
		const learned = signature({ title: 'What is a cell?', body: 'The smallest unit of life, with a membrane.' });
		expect(likeness(learned, signature({ title: 'What is a cell?', body: 'The smallest unit of life — with a membrane!' }))).toBe(1);
		expect(likeness(learned, signature({ title: 'What is a cell?', body: 'The smallest living unit, with a membrane.' }))).toBeGreaterThan(CHANGED_BELOW);
		expect(likeness(learned, signature({ title: 'Capital of France', body: 'Paris' }))).toBeLessThan(CHANGED_BELOW);
	});
});

describe('scheduling (FSRS)', () => {
	const now = new Date('2026-11-26T10:00:00Z');

	it('starts new, and spaces a remembered card further each time', () => {
		let memory = newMemory(now);
		expect(isNew(memory)).toBe(true);
		expect(recall(memory, now)).toBe(0);
		const intervals: number[] = [];
		let at = now;
		for (let i = 0; i < 5; i++) {
			memory = grade(memory, 'good', at);
			const due = new Date(memory.due);
			intervals.push(due.getTime() - at.getTime());
			at = due;
		}
		expect(isNew(memory)).toBe(false);
		// From minutes to weeks
		expect(intervals[0]).toBeLessThan(60 * 60 * 1000);
		expect(intervals[4]).toBeGreaterThan(7 * 86_400_000);
		expect(intervals[4]).toBeGreaterThan(intervals[2]);
		// Plain JSON all the way: it lives in the synced document
		expect(JSON.parse(JSON.stringify(memory))).toEqual(memory);
	});

	it('brings a forgotten card back soon, an easy one later', () => {
		const learned = grade(grade(newMemory(now), 'easy', now), 'good', new Date('2026-12-05T10:00:00Z'));
		const at = new Date(learned.due);
		const next = preview(learned, at);
		expect(next.again.getTime()).toBeLessThan(next.hard.getTime());
		expect(next.hard.getTime()).toBeLessThanOrEqual(next.good.getTime());
		expect(next.good.getTime()).toBeLessThan(next.easy.getTime());
		expect(next.again.getTime() - at.getTime()).toBeLessThan(86_400_000);
	});

	it('estimates recall near the target when a card comes due, and lower later', () => {
		const learned = grade(grade(newMemory(now), 'easy', now), 'good', new Date('2026-12-05T10:00:00Z'));
		const due = new Date(learned.due);
		expect(isDue(learned, due)).toBe(true);
		expect(isDue(learned, new Date(due.getTime() - 3_600_000 * 30))).toBe(false);
		expect(recall(learned, due)).toBeGreaterThan(0.8);
		expect(recall(learned, new Date(due.getTime() + 60 * 86_400_000))).toBeLessThan(recall(learned, due));
	});

	it('waits longer when asked for less retention', () => {
		const at = new Date('2026-12-05T10:00:00Z');
		const base = grade(newMemory(now), 'easy', now);
		expect(new Date(grade(base, 'good', at, 0.8).due).getTime()).toBeGreaterThan(new Date(grade(base, 'good', at, 0.95).due).getTime());
	});
});

const card = (id: string, over: Partial<Card> = {}): Card => ({ id, noteId: 'n1', noteTitle: 'Plan', folders: [], section: [], title: id, body: 'answer', parentId: null, changed: false, ...over });

describe('decks and sessions', () => {
	const now = new Date('2026-11-26T10:00:00Z');
	const known = grade(grade(newMemory(new Date('2026-11-01T10:00:00Z')), 'easy', new Date('2026-11-01T10:00:00Z')), 'good', new Date('2026-11-09T10:00:00Z'));
	const overdue = { ...known, due: '2026-11-20T10:00:00.000Z' };
	const later = { ...known, due: '2026-12-20T10:00:00.000Z' };

	it('sorts cards by folder, note and heading, and counts each level', () => {
		const work = [{ id: 'f1', name: 'Work' }];
		const cards = [
			card('a', { folders: work, noteId: 'n1', noteTitle: 'Plan', section: ['Goals'], memory: overdue }),
			card('b', { folders: work, noteId: 'n1', noteTitle: 'Plan', section: ['Goals', 'Q3'] }),
			card('c', { folders: work, noteId: 'n2', noteTitle: 'Budget', memory: later }),
			card('d', { noteId: 'n3', noteTitle: 'Loose' })
		];
		const root = buildDecks(cards, now);
		expect([root.total, root.due, root.fresh]).toEqual([4, 1, 2]);
		expect(root.children.map((c) => [c.kind, c.name])).toEqual([
			['folder', 'Work'],
			['note', 'Loose']
		]);
		const workDeck = root.children[0];
		expect(workDeck.children.map((c) => c.name)).toEqual(['Budget', 'Plan']);
		const goals = findDeck(root, 's:n1/Goals')!;
		expect([goals.total, goals.due, goals.fresh]).toEqual([2, 1, 1]);
		expect(goals.children.map((c) => c.name)).toEqual(['Q3']);
		expect(deckPath(root, 's:n1/Goals/Q3')).toEqual(['Work', 'Plan', 'Goals', 'Q3']);
		expect(root.mastery).toBeGreaterThan(0);
		expect(root.mastery).toBeLessThan(1);
		expect(findDeck(root, 'n:n3')!.mastery).toBe(0);
	});

	it('queues what is due, mixes notes, and lets new cards in up to the allowance', () => {
		const cards = [
			card('a1', { noteId: 'a', memory: overdue }),
			card('a2', { noteId: 'a', memory: overdue }),
			card('b1', { noteId: 'b', memory: overdue }),
			card('b2', { noteId: 'b', memory: overdue }),
			card('later', { noteId: 'a', memory: later }),
			card('new1', { noteId: 'c' }),
			card('new2', { noteId: 'c' }),
			card('new3', { noteId: 'c' })
		];
		const queue = buildQueue(cards, now, 2);
		expect(queue).not.toContain('later');
		expect(queue).not.toContain('new3');
		expect(queue.filter((id) => id.startsWith('new'))).toEqual(['new1', 'new2']);
		const reviews = queue.filter((id) => !id.startsWith('new'));
		expect(reviews.map((id) => id[0])).toEqual(['a', 'b', 'a', 'b']);
		// New cards are among the reviews, not all at the end
		expect(queue.indexOf('new1')).toBeLessThan(queue.length - 2);
		expect(buildQueue(cards, now, 0).some((id) => id.startsWith('new'))).toBe(false);
		expect(buildQueue([card('only')], now, 5)).toEqual(['only']);
	});

	it('brings a card back in the same session only if it is due again soon', () => {
		const queue = ['x', 'a', 'b', 'c', 'd'];
		expect(afterAnswer(queue, new Date(now.getTime() + 60_000), now)).toEqual(['a', 'b', 'c', 'x', 'd']);
		expect(afterAnswer(queue, new Date(now.getTime() + 3 * 86_400_000), now)).toEqual(['a', 'b', 'c', 'd']);
		expect(afterAnswer(['x'], new Date(now.getTime() + 60_000), now)).toEqual(['x']);
	});
});

describe('points, levels and streaks', () => {
	const day = (date: string, device: string, reviews: number, points = reviews * 10): StudyDay => ({ id: `${date}:${device}`, date, reviews, remembered: reviews, learned: 0, points, updatedAt: 0 });

	it('adds up what each device did on a day', () => {
		expect(totalsByDay([day('2026-11-26', 'phone', 5), day('2026-11-26', 'laptop', 7), day('2026-11-25', 'phone', 2)])).toEqual([
			{ date: '2026-11-25', reviews: 2, remembered: 2, learned: 0, points: 20 },
			{ date: '2026-11-26', reviews: 12, remembered: 12, learned: 0, points: 120 }
		]);
	});

	it('counts days in a row, and today not yet studied does not break it', () => {
		const totals = totalsByDay([day('2026-11-23', 'a', 1), day('2026-11-24', 'a', 1), day('2026-11-25', 'a', 1)]);
		expect(streak(totals, '2026-11-26')).toEqual({ days: 3, doneToday: false });
		expect(streak(totals, '2026-11-25')).toEqual({ days: 3, doneToday: true });
		expect(streak(totals, '2026-11-27')).toEqual({ days: 0, doneToday: false });
		expect(streak([], '2026-11-26').days).toBe(0);
	});

	it('levels up at 100, then 150 more, then 200 more', () => {
		expect(levelFor(0)).toEqual({ level: 1, into: 0, needed: 100 });
		expect(levelFor(99).level).toBe(1);
		expect(levelFor(100)).toEqual({ level: 2, into: 0, needed: 150 });
		expect(levelFor(250)).toEqual({ level: 3, into: 0, needed: 200 });
	});

	it('sums up where someone stands', () => {
		const s = standing([day('2026-11-20', 'a', 3), day('2026-11-24', 'a', 10), day('2026-11-25', 'a', 10), day('2026-11-26', 'a', 25)], '2026-11-26', 20);
		expect(s.points).toBe(480);
		expect(s.streak).toBe(3);
		expect(s.bestStreak).toBe(3);
		expect(s.today.reviews).toBe(25);
		expect(s.goalReached).toBe(true);
		expect(standing([], '2026-11-26').goalReached).toBe(false);
	});
});

import { fromSm2, grade as gradeMemory, isNew as memoryIsNew, recall as memoryRecall } from '$lib/study/scheduler';

describe('a card from the old SM-2 scheduler, carried over to FSRS', () => {
	const now = new Date('2026-11-30T10:00:00Z');

	it('starts new when it was never passed', () => {
		expect(memoryIsNew(fromSm2({ interval: 0, ease: 2.5, repetitions: 0, nextReview: '2026-11-30', lastReviewed: null }, now))).toBe(true);
		expect(memoryIsNew(fromSm2({ interval: 0, ease: 2.1, repetitions: 0, nextReview: '2026-12-01', lastReviewed: '2026-11-30' }, now))).toBe(true);
	});

	it('keeps what was learned: a long interval stays long, and a hard card stays harder', () => {
		const known = fromSm2({ interval: 30, ease: 2.5, repetitions: 5, nextReview: '2026-11-30', lastReviewed: '2026-10-31' }, now);
		expect(memoryIsNew(known)).toBe(false);
		expect(known.stability).toBe(30);
		// Due today after a month: about nine in ten, as SM-2 meant it
		expect(memoryRecall(known, now)).toBeGreaterThan(0.85);
		expect(memoryRecall(known, now)).toBeLessThan(0.95);
		// Answered well, it comes back later than the month it had; forgotten, within the day
		const good = gradeMemory(known, 'good', now);
		expect(new Date(good.due).getTime() - now.getTime()).toBeGreaterThan(30 * 86400000);
		const again = gradeMemory(known, 'again', now);
		expect(new Date(again.due).getTime() - now.getTime()).toBeLessThan(86400000);
		const hard = fromSm2({ interval: 30, ease: 1.3, repetitions: 5, nextReview: '2026-11-30', lastReviewed: '2026-10-31' }, now);
		const easy = fromSm2({ interval: 30, ease: 3.0, repetitions: 5, nextReview: '2026-11-30', lastReviewed: '2026-10-31' }, now);
		expect(hard.difficulty).toBe(10);
		expect(easy.difficulty).toBeLessThan(known.difficulty);
		expect(known.difficulty).toBe(5);
	});
});

