import { describe, it, expect, vi } from 'vitest';

// The module under test only needs the store for taking and restoring; the rule for what to keep is pure.
vi.mock('../db/store', () => ({ getDocBinary: () => new Uint8Array(), restoreMissingRecords: async () => ({ notes: 0, other: 0 }), storedNoteCount: () => 0 }));
vi.mock('idb-keyval', () => ({ get: async () => undefined, set: async () => {}, del: async () => {} }));

import { snapshotsToKeep, type Snapshot } from '../db/snapshots';

const MB = 1024 * 1024;
const snap = (day: number, kind: Snapshot['kind'] = 'daily', bytes = MB): Snapshot => ({ id: `${kind}-${day}`, at: day * 86_400_000, kind, notes: 10, bytes });

describe('which snapshots are kept', () => {
	it('the seven newest daily ones', () => {
		const kept = snapshotsToKeep(Array.from({ length: 10 }, (_, day) => snap(day)));
		expect(kept.map((s) => s.id)).toEqual(['daily-9', 'daily-8', 'daily-7', 'daily-6', 'daily-5', 'daily-4', 'daily-3']);
	});

	it('each kind by its own count, so daily ones never push out the copy made before pairing', () => {
		const kept = snapshotsToKeep([
			...Array.from({ length: 9 }, (_, day) => snap(day + 10)),
			snap(1, 'before-pairing'),
			snap(2, 'before-pairing'),
			snap(3, 'before-pairing'),
			snap(4, 'manual')
		]);
		expect(kept.filter((s) => s.kind === 'daily').length).toBe(7);
		expect(kept.filter((s) => s.kind === 'before-pairing').map((s) => s.id)).toEqual(['before-pairing-3', 'before-pairing-2']);
		expect(kept.some((s) => s.id === 'manual-4')).toBe(true);
	});

	it('fewer when the vault is large, but always the newest', () => {
		const big = snapshotsToKeep(Array.from({ length: 7 }, (_, day) => snap(day, 'daily', 100 * MB)));
		expect(big.map((s) => s.id)).toEqual(['daily-6', 'daily-5']);
		expect(snapshotsToKeep([snap(1, 'daily', 900 * MB), snap(2, 'daily', 900 * MB)]).map((s) => s.id)).toEqual(['daily-2']);
	});

	it('keeps nothing when there is nothing', () => {
		expect(snapshotsToKeep([])).toEqual([]);
	});
});
