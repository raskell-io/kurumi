/**
 * Snapshots: copies of the whole document kept on this device, one a day,
 * so there is something to go back to when notes go missing, whatever the
 * cause (a sync gone wrong, a mistaken bulk delete). They are not a backup
 * against losing the device or clearing the browser's data: they live in
 * the same storage. Sync or an exported backup covers that.
 *
 * Going back is "bring back what's missing" (`restoreMissingRecords`):
 * records the snapshot has and the document no longer does are added
 * again; nothing that exists now is touched.
 */

import { get, set, del } from 'idb-keyval';
import { getDocBinary, restoreMissingRecords, storedNoteCount } from './store';

export type SnapshotKind = 'daily' | 'manual' | 'before-pairing';

export interface Snapshot {
	id: string;
	at: number;
	kind: SnapshotKind;
	/** Notes in the copy, the trash included. */
	notes: number;
	bytes: number;
}

const INDEX_KEY = 'kurumi-snapshots';
const copyKey = (id: string) => `kurumi-snapshot-${id}`;

// How many to keep of each kind, and how much room they may take together.
const KEEP: Record<SnapshotKind, number> = { daily: 7, manual: 3, 'before-pairing': 2 };
const MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const DAY = 20 * 60 * 60 * 1000; // a little under a day: someone opening Kurumi each morning gets one each morning

export async function listSnapshots(): Promise<Snapshot[]> {
	const list = (await get<Snapshot[]>(INDEX_KEY)) ?? [];
	return [...list].sort((a, b) => b.at - a.at);
}

/** Which snapshots to keep: the newest of each kind up to its limit, then the newest overall while they fit. Pure, for tests. */
export function snapshotsToKeep(list: Snapshot[]): Snapshot[] {
	const newestFirst = [...list].sort((a, b) => b.at - a.at);
	const count: Record<string, number> = {};
	let total = 0;
	const keep: Snapshot[] = [];
	for (const snapshot of newestFirst) {
		count[snapshot.kind] = (count[snapshot.kind] ?? 0) + 1;
		if (count[snapshot.kind] > KEEP[snapshot.kind]) continue;
		// Always keep the newest one, however large the vault is.
		if (keep.length > 0 && total + snapshot.bytes > MAX_TOTAL_BYTES) continue;
		total += snapshot.bytes;
		keep.push(snapshot);
	}
	return keep;
}

/** Keep a copy of the document as it is now. Null when there is nothing to keep (no notes). */
export async function takeSnapshot(kind: SnapshotKind): Promise<Snapshot | null> {
	const notes = storedNoteCount();
	if (notes === 0) return null;
	const binary = getDocBinary();
	const snapshot: Snapshot = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), kind, notes, bytes: binary.length };
	await set(copyKey(snapshot.id), binary);
	const all = [...(await listSnapshots()), snapshot];
	const keep = snapshotsToKeep(all);
	await set(INDEX_KEY, keep);
	for (const old of all) if (!keep.includes(old)) await del(copyKey(old.id));
	return keep.includes(snapshot) ? snapshot : null;
}

/** The once-a-day copy: taken if the last daily one is older than about a day. */
export async function takeDailySnapshot(): Promise<Snapshot | null> {
	const last = (await listSnapshots()).find((s) => s.kind === 'daily');
	if (last && Date.now() - last.at < DAY) return null;
	return takeSnapshot('daily');
}

/** Bring back what this snapshot has and the document no longer does. Says how much came back. */
export async function restoreFromSnapshot(id: string): Promise<{ notes: number; other: number }> {
	const binary = await get<Uint8Array>(copyKey(id));
	if (!binary) throw new Error('That snapshot is no longer on this device.');
	return restoreMissingRecords(binary);
}

export async function deleteSnapshot(id: string): Promise<void> {
	await del(copyKey(id));
	await set(INDEX_KEY, (await listSnapshots()).filter((s) => s.id !== id));
}
