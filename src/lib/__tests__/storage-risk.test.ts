import { describe, it, expect } from 'vitest';
import { BACKUP_GOOD_FOR, NOTES_WORTH_A_BACKUP, REMIND_AFTER, storageRisk, type StorageFacts } from '../storage-risk';

const facts = (over: Partial<StorageFacts> = {}): StorageFacts => ({ notes: 10, syncConfigured: false, installed: false, persisted: false, dismissedAt: null, now: 1_000_000_000_000, ...over });

describe('warning that notes exist in one fragile place', () => {
	it('warns in a plain browser tab without sync', () => {
		expect(storageRisk(facts())).toBe('only-copy');
		expect(storageRisk(facts({ persisted: null }))).toBe('only-copy');
		// kept storage in a tab is still one "clear site data" away
		expect(storageRisk(facts({ persisted: true }))).toBe('only-copy');
	});

	it('says nothing while there is nothing to lose', () => {
		expect(storageRisk(facts({ notes: 0 }))).toBe('none');
		expect(storageRisk(facts({ notes: 2 }))).toBe('none');
	});

	it('says nothing with sync, or as an installed app whose storage is kept', () => {
		expect(storageRisk(facts({ syncConfigured: true }))).toBe('none');
		expect(storageRisk(facts({ installed: true, persisted: true }))).toBe('none');
		expect(storageRisk(facts({ installed: true, persisted: null }))).toBe('none');
		expect(storageRisk(facts({ installed: true, persisted: false }))).toBe('only-copy');
	});

	it('stays away for a month once put away, then comes back', () => {
		const now = 1_000_000_000_000;
		expect(storageRisk(facts({ now, dismissedAt: now - 1000 }))).toBe('none');
		expect(storageRisk(facts({ now, dismissedAt: now - REMIND_AFTER - 1 }))).toBe('only-copy');
	});

	it('says so when a growing vault lives on one installed device with no second copy', () => {
		const now = 1_000_000_000_000;
		const app = (over: Partial<StorageFacts> = {}) => facts({ installed: true, persisted: true, notes: NOTES_WORTH_A_BACKUP, now, ...over });
		expect(storageRisk(app())).toBe('one-device');
		expect(storageRisk(app({ notes: NOTES_WORTH_A_BACKUP - 1 }))).toBe('none');
		expect(storageRisk(app({ syncConfigured: true }))).toBe('none');
		// A recent backup or export is a second copy; an old one no longer is
		expect(storageRisk(app({ lastBackupAt: now - 1000 }))).toBe('none');
		expect(storageRisk(app({ lastBackupAt: now - BACKUP_GOOD_FOR - 1 }))).toBe('one-device');
		// Put away, it stays away like the other notice
		expect(storageRisk(app({ dismissedAt: now - 1000 }))).toBe('none');
	});
});
