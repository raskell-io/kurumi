import { describe, expect, it } from 'vitest';
import { syncAddress, syncToken } from '$lib/sync/server-address';

describe('a sync server address typed by hand', () => {
	it('gets /sync when only the server was given', () => {
		expect(syncAddress('https://kurumi-sync.me.workers.dev')).toBe('https://kurumi-sync.me.workers.dev/sync');
		expect(syncAddress(' https://kurumi-sync.me.workers.dev/ \n')).toBe('https://kurumi-sync.me.workers.dev/sync');
		expect(syncAddress('kurumi-sync.me.workers.dev')).toBe('https://kurumi-sync.me.workers.dev/sync');
	});

	it('is kept when it is already complete', () => {
		expect(syncAddress('https://kurumi-sync.me.workers.dev/sync')).toBe('https://kurumi-sync.me.workers.dev/sync');
		expect(syncAddress('https://kurumi-sync.me.workers.dev/sync/')).toBe('https://kurumi-sync.me.workers.dev/sync');
		expect(syncAddress('http://localhost:8787/sync')).toBe('http://localhost:8787/sync');
		expect(syncAddress('https://example.org/notes/sync?x=1#top')).toBe('https://example.org/notes/sync');
	});

	it('leaves alone what is no address', () => {
		expect(syncAddress('')).toBe('');
		expect(syncAddress('https://')).toBe('https://');
	});

	it('drops what came along with a pasted token', () => {
		expect(syncToken('  abc-123\n')).toBe('abc-123');
	});
});
