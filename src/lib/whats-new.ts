/**
 * "Kurumi was updated": said once after a new version starts, with a link
 * to what changed. Updates arrive quietly (a reload picks them up), and
 * without this nobody knows that the thing they asked for is there now.
 * Per device; a first visit is not an update.
 */
const SEEN_KEY = 'kurumi-seen-version';
export const RELEASES_URL = 'https://github.com/raskell-io/kurumi/releases';

/** The version this device last ran, when it differs from the one running now; null on a first visit or when nothing changed. */
export function updatedFrom(seen: string | null, current: string): string | null {
	if (!seen || !current || seen === current) return null;
	return seen;
}

export const releaseNotesUrl = (version: string) => `${RELEASES_URL}/tag/v${version}`;

/** Note the running version; returns it if this start is the first one after an update. */
export function noteVersion(current: string, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string | null {
	try {
		const seen = storage.getItem(SEEN_KEY);
		if (seen !== current) storage.setItem(SEEN_KEY, current);
		return updatedFrom(seen, current) ? current : null;
	} catch {
		return null;
	}
}
