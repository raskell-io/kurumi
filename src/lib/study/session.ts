/**
 * A study session: which cards, in which order.
 *
 * Due cards first matter most, so they are all in; new ones are let in
 * up to the day's allowance. The order mixes notes (interleaving: recall
 * is harder, and sticks better, when topics alternate) and spreads the
 * new cards among the reviews instead of putting them in a block.
 */

import type { Card } from './decks';
import { isDue, isNew, recall } from './scheduler';

export const DEFAULT_NEW_PER_DAY = 20;

/** Round-robin over the notes, each note's cards kept in their own order. */
function interleave(cards: Card[]): Card[] {
	const byNote = new Map<string, Card[]>();
	for (const card of cards) (byNote.get(card.noteId) ?? byNote.set(card.noteId, []).get(card.noteId)!).push(card);
	const piles = [...byNote.values()];
	const out: Card[] = [];
	for (let round = 0; out.length < cards.length; round++) {
		for (const pile of piles) if (round < pile.length) out.push(pile[round]);
	}
	return out;
}

/** The ids to study, in order. `newAllowed`: how many new cards may still be started today. */
export function buildQueue(cards: Card[], now: Date, newAllowed: number): string[] {
	// What is closest to being forgotten comes first.
	const due = cards.filter((c) => !isNew(c.memory) && isDue(c.memory!, now)).sort((a, b) => recall(a.memory, now) - recall(b.memory, now));
	// New cards in the order they are written: a toggle before the ones inside it.
	const fresh = cards.filter((c) => isNew(c.memory)).slice(0, Math.max(0, newAllowed));
	const reviews = interleave(due);
	if (fresh.length === 0) return reviews.map((c) => c.id);
	if (reviews.length === 0) return fresh.map((c) => c.id);
	// Spread the new ones evenly through the reviews.
	const out: Card[] = [];
	const every = Math.max(1, Math.floor(reviews.length / fresh.length));
	let nextNew = 0;
	reviews.forEach((card, at) => {
		out.push(card);
		if ((at + 1) % every === 0 && nextNew < fresh.length) out.push(fresh[nextNew++]);
	});
	while (nextNew < fresh.length) out.push(fresh[nextNew++]);
	return out.map((c) => c.id);
}

/** A card answered "again" or still being learned comes back in the same session if it is due within this long. */
export const SAME_SESSION_MS = 20 * 60 * 1000;
/** …but not before this many other cards, so it is recalled, not repeated. */
export const GAP = 3;

/** The queue after answering its first card: gone, or put back a few cards on if it is due again soon. */
export function afterAnswer(queue: string[], dueAgain: Date, now: Date): string[] {
	const [answered, ...rest] = queue;
	if (!answered) return queue;
	if (dueAgain.getTime() - now.getTime() > SAME_SESSION_MS) return rest;
	const at = Math.min(rest.length, GAP);
	return [...rest.slice(0, at), answered, ...rest.slice(at)];
}
