import { afterEach, describe, expect, it, vi } from 'vitest';
import { storedSyncServer, syncAddress, syncToken } from '$lib/sync/server-address';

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

	describe('saved on a device', () => {
		const saved = new Map<string, string>();
		const store = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
		afterEach(() => {
			saved.clear();
			vi.unstubAllGlobals();
		});

		it('is put right when read, and saved back: no scheme meant a path on Kurumi’s own site', () => {
			vi.stubGlobal('localStorage', store);
			saved.set('kurumi-sync-url', 'kurumi-sync.me.workers.dev/');
			saved.set('kurumi-sync-token', ' made-up \n');
			expect(storedSyncServer()).toEqual({ url: 'https://kurumi-sync.me.workers.dev/sync', token: 'made-up' });
			expect(saved.get('kurumi-sync-url')).toBe('https://kurumi-sync.me.workers.dev/sync');
			expect(saved.get('kurumi-sync-token')).toBe('made-up');
		});

		it('is nothing until both the address and the token are there', () => {
			vi.stubGlobal('localStorage', store);
			expect(storedSyncServer()).toBeNull();
			saved.set('kurumi-sync-url', 'https://kurumi-sync.me.workers.dev/sync');
			expect(storedSyncServer()).toBeNull();
			saved.set('kurumi-sync-token', '   ');
			expect(storedSyncServer()).toBeNull();
		});
	});
});
