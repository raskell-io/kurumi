/**
 * Sync errors in plain words. The transports throw what they got ("S3 PUT
 * failed (403): <xml>", "Pull failed: 500", "Failed to fetch"); a person
 * needs to know what that means and what to do next. Whole sentences that
 * were written for people (a locked copy, a refused key) pass through as
 * they are. Pure, and the sentences are constants, so they are translated
 * where they are shown (`$t(error)`) and can be compared in code.
 */
import { msg } from '$lib/i18n';

export const SYNC_OFFLINE = msg('No connection. Kurumi syncs again by itself when you are back online.');
export const SYNC_UNREACHABLE = msg('The storage you sync with could not be reached. Check its address in Settings → Sync, and that it is running.');
export const SYNC_REFUSED = msg('The storage you sync with refused this device. Check the key, token or password in Settings → Sync.');
export const SYNC_NOT_FOUND = msg('Nothing was found where Kurumi syncs. Check the address, bucket or folder in Settings → Sync.');
export const SYNC_SERVER_PROBLEM = msg('The storage you sync with had a problem of its own. Your notes are safe on this device; Kurumi tries again.');
export const SYNC_SLOW_DOWN = msg('The storage you sync with asked for a pause. Kurumi tries again shortly.');
export const SYNC_TOO_LARGE = msg('The storage you sync with refused an upload as too large.');
export const SYNC_FULL = msg('The storage you sync with is full.');
export const SYNC_SAME_MOMENT = msg('Another device synced at the same moment. Sync again.');
export const SYNC_UNREADABLE = msg('The synced copy could not be merged with the notes on this device. Nothing was changed. Run Check sync in Settings → Sync.');

export interface ExplainedError {
	/** What to show. */
	text: string;
	/** The technical message it stands for, when the two differ. */
	detail: string | null;
}

/** The HTTP status in a transport's message: "(403)", ": 403", "HTTP Error: 403". */
function statusIn(raw: string): number | null {
	const found = /(?:\((\d{3})\)|(?:failed|returned|Error|status)[:\s]+(?:code\s+)?(\d{3})\b)/i.exec(raw);
	const status = found ? Number(found[1] ?? found[2]) : NaN;
	return status >= 400 && status < 600 ? status : null;
}

export function explainSyncError(raw: string, online = true): ExplainedError {
	const as = (text: string): ExplainedError => ({ text, detail: text === raw ? null : raw });
	// A browser's words for "the request never got an answer".
	if (/Failed to fetch|NetworkError|Load failed|network error|ERR_INTERNET|ECONNREFUSED|ENOTFOUND|timed? ?out/i.test(raw)) {
		return as(online ? SYNC_UNREACHABLE : SYNC_OFFLINE);
	}
	if (/QuotaExceeded|insufficient storage|quota/i.test(raw)) return as(SYNC_FULL);
	if (/^Merge failed/i.test(raw)) return as(SYNC_UNREADABLE);
	const status = statusIn(raw);
	if (status === null) return as(raw);
	if (status === 401 || status === 403) return as(SYNC_REFUSED);
	if (status === 404 || status === 405 || status === 400) return as(SYNC_NOT_FOUND);
	if (status === 409 || status === 412) return as(SYNC_SAME_MOMENT);
	if (status === 413) return as(SYNC_TOO_LARGE);
	if (status === 429) return as(SYNC_SLOW_DOWN);
	if (status === 507) return as(SYNC_FULL);
	if (status >= 500) return as(SYNC_SERVER_PROBLEM);
	return as(raw);
}
