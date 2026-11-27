/**
 * Study: every toggle in the current vault's notes as a card, with what
 * is remembered of it. Derived from the notes, so it is never out of
 * step: write a toggle and it is a card; move the note and the card moves
 * deck. See toggles.ts (reading them), scheduler.ts (FSRS), decks.ts,
 * session.ts and game.ts.
 */

import { derived, get, type Readable } from 'svelte/store';
import { currentVaultId, folders, giveTogglesIds, memoryObjects, studyCards, studyDays, studySettings } from '$lib/db';
import type { Folder, MemoryObject, StudyCardRecord } from '$lib/db/types';
import type { Card } from './decks';
import { DEFAULT_DAILY_GOAL, standing, type Standing, type StudyDay } from './game';
import { DEFAULT_RETENTION, isDue, type Memory } from './scheduler';
import { DEFAULT_NEW_PER_DAY } from './session';
import { CHANGED_BELOW, assignToggleIds, likeness, parseToggles, signature, type ToggleCard } from './toggles';

export interface StudyIndex {
	/** Cards that can be studied. */
	cards: Card[];
	/** Toggles that have no id yet: they become cards once `prepareToggles` has run. */
	withoutId: number;
	/** Toggles with nothing inside. */
	empty: { noteId: string; noteTitle: string; title: string }[];
	/** Cards switched off one by one. */
	off: Card[];
	/** Notes whose toggles aren't studied, with how many they hold. */
	notesOff: { noteId: string; noteTitle: string; toggles: number }[];
	/** Studied cards whose toggle is in no note any more. */
	archived: StudyCardRecord[];
}

// Parsing every note on every change would be wasteful: a note is parsed again only when its text is another.
const parsed = new Map<string, { body: string; toggles: ToggleCard[] }>();
function togglesOf(note: MemoryObject): ToggleCard[] {
	const body = note.bodyMarkdown ?? '';
	const known = parsed.get(note.id);
	if (known && known.body === body) return known.toggles;
	const toggles = parseToggles(body);
	parsed.set(note.id, { body, toggles });
	return toggles;
}

function folderTrail(folderId: string | null | undefined, byId: Map<string, Folder>): { id: string; name: string }[] {
	const trail: { id: string; name: string }[] = [];
	const seen = new Set<string>();
	for (let id = folderId; id && byId.has(id) && !seen.has(id); id = byId.get(id)!.parentId) {
		seen.add(id);
		trail.unshift({ id, name: byId.get(id)!.name });
	}
	return trail;
}

/** Build the index from notes, folders and records. Pure, for tests. */
export function indexToggles(notes: MemoryObject[], allFolders: Folder[], records: Record<string, StudyCardRecord>, vaultId: string): StudyIndex {
	const byId = new Map(allFolders.map((f) => [f.id, f]));
	const index: StudyIndex = { cards: [], withoutId: 0, empty: [], off: [], notesOff: [], archived: [] };
	const found = new Set<string>();
	for (const note of notes) {
		if (note.deletedAt || !/<details/i.test(note.bodyMarkdown ?? '')) continue;
		const toggles = togglesOf(note);
		if (toggles.length === 0) continue;
		const noteTitle = note.title || '';
		for (const toggle of toggles) if (toggle.id) found.add(toggle.id);
		if (note.studyOff) {
			index.notesOff.push({ noteId: note.id, noteTitle, toggles: toggles.length });
			continue;
		}
		const trail = folderTrail(note.folderId, byId);
		for (const toggle of toggles) {
			if (toggle.empty) {
				index.empty.push({ noteId: note.id, noteTitle, title: toggle.title });
				continue;
			}
			if (!toggle.id) {
				index.withoutId++;
				continue;
			}
			const record = records[toggle.id];
			const memory = record?.memory as Memory | undefined;
			const card: Card = {
				id: toggle.id,
				noteId: note.id,
				noteTitle,
				folders: trail,
				section: toggle.section,
				title: toggle.title,
				body: toggle.body,
				parentId: toggle.parentId,
				memory,
				// Only something learned can have changed since.
				changed: !!memory && !!record?.seen && likeness(record.seen, signature(toggle)) < CHANGED_BELOW
			};
			if (record?.off) index.off.push(card);
			else index.cards.push(card);
		}
	}
	index.archived = Object.values(records).filter((r) => r.vaultId === vaultId && !found.has(r.id) && (r.memory || r.off));
	return index;
}

/** The current vault's toggles as cards. */
export const studyIndex: Readable<StudyIndex> = derived([memoryObjects, folders, studyCards, currentVaultId], ([$notes, $folders, $records, $vaultId]) =>
	indexToggles($notes, $folders, $records, $vaultId)
);

/** How many cards are due for review right now (what the sidebar shows beside Study). */
export const studyDue: Readable<number> = derived(studyIndex, ($index) => {
	const now = new Date();
	return $index.cards.filter((c) => c.memory && isDue(c.memory, now)).length;
});

/** Give ids to toggles that have none (see `giveTogglesIds`). `skip`: notes open in an editor. */
export function prepareToggles(skip: string[] = []): number {
	return get(studyIndex).withoutId > 0 ? giveTogglesIds(assignToggleIds, skip) : 0;
}

// ------------------------------------------------------------ settings and standing

export interface Choices {
	retention: number;
	newPerDay: number;
	dailyGoal: number;
	typing: boolean;
}

export const choices: Readable<Choices> = derived(studySettings, ($s) => ({
	retention: $s.retention ?? DEFAULT_RETENTION,
	newPerDay: $s.newPerDay ?? DEFAULT_NEW_PER_DAY,
	dailyGoal: $s.dailyGoal ?? DEFAULT_DAILY_GOAL,
	typing: $s.typing ?? false
}));

/** Today as the person's calendar has it, YYYY-MM-DD. */
export function today(now = new Date()): string {
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Points, level, streak and today's progress. */
export const studyStanding: Readable<Standing> = derived([studyDays, choices], ([$days, $choices]) =>
	standing($days as unknown as StudyDay[], today(), $choices.dailyGoal)
);

const DEVICE_KEY = 'kurumi-device-id';
/** A name for this device's own row of day totals. */
export function deviceId(): string {
	try {
		let id = localStorage.getItem(DEVICE_KEY);
		if (!id) {
			id = Math.random().toString(36).slice(2, 10);
			localStorage.setItem(DEVICE_KEY, id);
		}
		return id;
	} catch {
		return 'device';
	}
}
