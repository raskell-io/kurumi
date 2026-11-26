/**
 * When to see a card again: FSRS (ts-fsrs), the scheduler that models how
 * well something is remembered instead of doubling intervals. All of it
 * is arithmetic on the device; nothing is asked of any model or service.
 */

import { State, createEmptyCard, fsrs, generatorParameters, type Card, type FSRS } from 'ts-fsrs';

export type Grade = 'again' | 'hard' | 'good' | 'easy';
export const GRADES: Grade[] = ['again', 'hard', 'good', 'easy'];

// ts-fsrs's Rating: Again 1, Hard 2, Good 3, Easy 4.
const RATING: Record<Grade, 1 | 2 | 3 | 4> = { again: 1, hard: 2, good: 3, easy: 4 };

/** A card's memory state, as plain JSON (dates as ISO strings) so it can live in the synced document. */
export interface Memory {
	due: string;
	stability: number;
	difficulty: number;
	scheduled_days: number;
	reps: number;
	lapses: number;
	learning_steps: number;
	/** 0 new, 1 learning, 2 review, 3 relearning. */
	state: number;
	last_review?: string;
	[key: string]: unknown;
}

export const DEFAULT_RETENTION = 0.9;

const schedulers = new Map<number, FSRS>();
function scheduler(retention: number): FSRS {
	const key = Math.round(Math.min(0.97, Math.max(0.7, retention)) * 100) / 100;
	let found = schedulers.get(key);
	if (!found) {
		found = fsrs(generatorParameters({ request_retention: key, enable_fuzz: true }));
		schedulers.set(key, found);
	}
	return found;
}

const plain = (card: Card): Memory => JSON.parse(JSON.stringify(card));
const revive = (memory: Memory): Card => ({ ...memory, due: new Date(memory.due), last_review: memory.last_review ? new Date(memory.last_review) : undefined }) as unknown as Card;

/** A card never studied. */
export function newMemory(now: Date): Memory {
	return plain(createEmptyCard(now));
}

/** The memory after answering with this grade now. */
export function grade(memory: Memory, answer: Grade, now: Date, retention = DEFAULT_RETENTION): Memory {
	return plain(scheduler(retention).next(revive(memory), now, RATING[answer]).card);
}

/** When each grade would bring the card back, for the buttons ("10 min", "3 d"). */
export function preview(memory: Memory, now: Date, retention = DEFAULT_RETENTION): Record<Grade, Date> {
	const out = {} as Record<Grade, Date>;
	for (const answer of GRADES) out[answer] = new Date(grade(memory, answer, now, retention).due);
	return out;
}

export const isNew = (memory: Memory | undefined) => !memory || memory.state === State.New;
export const isDue = (memory: Memory, now: Date) => new Date(memory.due).getTime() <= now.getTime();

/** The chance, 0 to 1, that the card would be remembered right now. A card never studied: 0. */
export function recall(memory: Memory | undefined, now: Date): number {
	if (!memory || isNew(memory)) return 0;
	const value = scheduler(DEFAULT_RETENTION).get_retrievability(revive(memory), now, false) as unknown;
	return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
