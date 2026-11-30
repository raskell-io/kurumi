/**
 * Is this the only place these notes exist, in a place that is easily
 * emptied? A browser tab that isn't an installed app, without sync, in
 * storage the browser hasn't promised to keep: clearing the site's data,
 * a privacy browser's "burn" button or a week unused in Safari erases
 * everything. The home page says so (StorageNotice.svelte), once there is
 * something to lose.
 */

export interface StorageFacts {
	notes: number;
	syncConfigured: boolean;
	/** Running as an installed app (Home Screen, dock, desktop app). */
	installed: boolean;
	/** The browser has promised not to evict the data (`navigator.storage.persisted()`); null when it can't say. */
	persisted: boolean | null;
	/** When the person last put the notice away, or null. */
	dismissedAt: number | null;
	/** When a backup file or an export was last saved from this device, or null. */
	lastBackupAt?: number | null;
	now: number;
}

/** Worth saying once there is this much to lose. */
export const NOTES_WORTH_WARNING = 3;
/** Put away, it stays away this long: a nudge, not a nag. */
export const REMIND_AFTER = 30 * 24 * 60 * 60 * 1000;

/** An installed app on one device is safe from the browser, not from a lost or broken device: worth saying once there is this much. */
export const NOTES_WORTH_A_BACKUP = 25;
/** A backup this recent counts. */
export const BACKUP_GOOD_FOR = 30 * 24 * 60 * 60 * 1000;

/**
 * `only-copy`: a browser tab that can be emptied any day. `one-device`: kept
 * safely, but on this device alone, with no sync and no recent backup.
 */
export type StorageRisk = 'none' | 'only-copy' | 'one-device';

const BACKUP_KEY = 'kurumi-last-backup';

/** A backup file or an export was saved just now. */
export function noteBackupMade(now = Date.now()): void {
	try {
		localStorage.setItem(BACKUP_KEY, String(now));
	} catch {
		// Nothing to remember it in.
	}
}

export function lastBackupAt(): number | null {
	try {
		const at = Number(localStorage.getItem(BACKUP_KEY));
		return at > 0 ? at : null;
	} catch {
		return null;
	}
}

export function storageRisk(facts: StorageFacts): StorageRisk {
	if (facts.notes < NOTES_WORTH_WARNING) return 'none';
	if (facts.syncConfigured) return 'none';
	if (facts.dismissedAt !== null && facts.now - facts.dismissedAt < REMIND_AFTER) return 'none';
	// An installed app's storage isn't wiped by "clear browsing data" habits or tab-burning,
	// and browsers grant it persistence; kept storage is as safe as a single device gets.
	// That still leaves the device itself: a growing vault with no second copy anywhere.
	if (facts.installed && facts.persisted !== false) {
		if (facts.notes < NOTES_WORTH_A_BACKUP) return 'none';
		const backedUp = facts.lastBackupAt != null && facts.now - facts.lastBackupAt < BACKUP_GOOD_FOR;
		return backedUp ? 'none' : 'one-device';
	}
	return 'only-copy';
}
