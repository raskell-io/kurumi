/**
 * Decks: the cards sorted the way the notes already are. Folder, then
 * subfolder, then note, then the H1 and H2 a toggle stands under. Nothing
 * to set up or keep in order: move a note and its cards move with it.
 */

import { isDue, isNew, recall, type Memory } from './scheduler';

/** A card as the study pages see it: the toggle, where it is, and what is remembered of it. */
export interface Card {
	id: string;
	noteId: string;
	noteTitle: string;
	/** The folders the note is in, outermost first, as `{ id, name }`. */
	folders: { id: string; name: string }[];
	/** The headings it stands under in the note (H1, H2). */
	section: string[];
	title: string;
	/** The Markdown of its answer. */
	body: string;
	parentId: string | null;
	/** Nothing learned yet: no memory. */
	memory?: Memory;
	/** Its text is no longer much like what was learned. */
	changed: boolean;
}

export interface Deck {
	key: string;
	kind: 'all' | 'folder' | 'note' | 'section';
	name: string;
	children: Deck[];
	/** Every card in it and below, in the order they are written. */
	cards: Card[];
	total: number;
	due: number;
	fresh: number;
	/** How much of it would be remembered right now, 0 to 1. */
	mastery: number;
}

function deck(key: string, kind: Deck['kind'], name: string): Deck {
	return { key, kind, name, children: [], cards: [], total: 0, due: 0, fresh: 0, mastery: 0 };
}

function child(parent: Deck, key: string, kind: Deck['kind'], name: string): Deck {
	let found = parent.children.find((c) => c.key === key);
	if (!found) {
		found = deck(key, kind, name);
		parent.children.push(found);
	}
	return found;
}

function count(node: Deck, now: Date): void {
	for (const sub of node.children) count(sub, now);
	node.total = node.cards.length;
	node.due = node.cards.filter((c) => !isNew(c.memory) && isDue(c.memory!, now)).length;
	node.fresh = node.cards.filter((c) => isNew(c.memory)).length;
	node.mastery = node.total ? node.cards.reduce((sum, c) => sum + recall(c.memory, now), 0) / node.total : 0;
	// Folders first, then notes, each by name; sections stay in the order of the note.
	if (node.kind !== 'note' && node.kind !== 'section') {
		node.children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1));
	}
}

/** The tree of decks for these cards. The root holds everything. */
export function buildDecks(cards: Card[], now: Date): Deck {
	const root = deck('all', 'all', '');
	for (const card of cards) {
		const path: Deck[] = [root];
		let at = root;
		for (const folder of card.folders) {
			at = child(at, `f:${folder.id}`, 'folder', folder.name);
			path.push(at);
		}
		at = child(at, `n:${card.noteId}`, 'note', card.noteTitle);
		path.push(at);
		let sectionKey = `s:${card.noteId}`;
		for (const heading of card.section) {
			sectionKey += `/${heading}`;
			at = child(at, sectionKey, 'section', heading);
			path.push(at);
		}
		for (const node of path) node.cards.push(card);
	}
	count(root, now);
	return root;
}

/** The deck with this key, anywhere in the tree. */
export function findDeck(root: Deck, key: string): Deck | null {
	if (root.key === key) return root;
	for (const sub of root.children) {
		const found = findDeck(sub, key);
		if (found) return found;
	}
	return null;
}

/** The names from the top down to this deck ("Work › Falcon › Plan"), without the root. */
export function deckPath(root: Deck, key: string): string[] {
	const walk = (node: Deck, trail: string[]): string[] | null => {
		const here = node.kind === 'all' ? trail : [...trail, node.name];
		if (node.key === key) return here;
		for (const sub of node.children) {
			const found = walk(sub, here);
			if (found) return found;
		}
		return null;
	};
	return walk(root, []) ?? [];
}
