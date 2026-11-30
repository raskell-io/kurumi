import { describe, expect, it } from 'vitest';
import {
	explainSyncError,
	SYNC_FULL,
	SYNC_NOT_FOUND,
	SYNC_OFFLINE,
	SYNC_REFUSED,
	SYNC_SAME_MOMENT,
	SYNC_SERVER_PROBLEM,
	SYNC_SLOW_DOWN,
	SYNC_TOO_LARGE,
	SYNC_UNREACHABLE,
	SYNC_UNREADABLE
} from '$lib/sync/explain';

describe('sync errors in plain words', () => {
	const said = (raw: string, online = true) => explainSyncError(raw, online).text;

	it('says what a status code means, whichever storage reported it', () => {
		expect(said('S3 PUT failed (403): <Error><Code>AccessDenied</Code></Error>')).toBe(SYNC_REFUSED);
		expect(said('WebDAV GET failed (401)')).toBe(SYNC_REFUSED);
		expect(said('Azure Blob GET failed (404)')).toBe(SYNC_NOT_FOUND);
		expect(said('Pull failed: 500')).toBe(SYNC_SERVER_PROBLEM);
		expect(said('R2 PUT failed: 502')).toBe(SYNC_SERVER_PROBLEM);
		expect(said('Server returned 429')).toBe(SYNC_SLOW_DOWN);
		expect(said('Push failed: 413')).toBe(SYNC_TOO_LARGE);
		expect(said('WebDAV PUT failed (507)')).toBe(SYNC_FULL);
		expect(said('S3 PUT failed (412): PreconditionFailed')).toBe(SYNC_SAME_MOMENT);
		expect(said('HTTP Error: 401 Unauthorized')).toBe(SYNC_REFUSED);
	});

	it('tells no connection from a storage that does not answer', () => {
		expect(said('Failed to fetch', false)).toBe(SYNC_OFFLINE);
		expect(said('Failed to fetch')).toBe(SYNC_UNREACHABLE);
		expect(said('Pull failed: Load failed')).toBe(SYNC_UNREACHABLE);
		expect(said('NetworkError when attempting to fetch resource.')).toBe(SYNC_UNREACHABLE);
	});

	it('keeps the technical message beside the sentence', () => {
		expect(explainSyncError('Pull failed: 500')).toEqual({ text: SYNC_SERVER_PROBLEM, detail: 'Pull failed: 500' });
		expect(said('Merge failed: invalid document')).toBe(SYNC_UNREADABLE);
	});

	it('leaves alone what was written for people, and what it does not know', () => {
		const forPeople = "The server does not accept this device's key. It was removed from the devices that sync, or the key was mistyped. Connect this device again.";
		expect(explainSyncError(forPeople)).toEqual({ text: forPeople, detail: null });
		expect(said('The synced copy is encrypted. Enter your passphrase.')).toBe('The synced copy is encrypted. Enter your passphrase.');
		expect(said('Something else entirely')).toBe('Something else entirely');
		// A number that is no status
		expect(said('Imported 404 notes')).toBe('Imported 404 notes');
	});
});
