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
	now: number;
}

/** Worth saying once there is this much to lose. */
export const NOTES_WORTH_WARNING = 3;
/** Put away, it stays away this long: a nudge, not a nag. */
export const REMIND_AFTER = 30 * 24 * 60 * 60 * 1000;

export type StorageRisk = 'none' | 'only-copy';

export function storageRisk(facts: StorageFacts): StorageRisk {
	if (facts.notes < NOTES_WORTH_WARNING) return 'none';
	if (facts.syncConfigured) return 'none';
	// An installed app's storage isn't wiped by "clear browsing data" habits or tab-burning,
	// and browsers grant it persistence; kept storage is as safe as a single device gets.
	if (facts.installed && facts.persisted !== false) return 'none';
	if (facts.dismissedAt !== null && facts.now - facts.dismissedAt < REMIND_AFTER) return 'none';
	return 'only-copy';
}
