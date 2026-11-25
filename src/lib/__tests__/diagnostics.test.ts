import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/db', () => ({ allMemoryObjects: { subscribe: () => () => {} }, vaults: { subscribe: () => () => {} } }));
vi.mock('$lib/pwa', () => ({ storageInfo: async () => ({ persisted: null, usage: null, quota: null }) }));
vi.mock('$lib/sync', () => ({ getSyncMethod: () => null, isSyncConfigured: () => false, syncState: { subscribe: () => () => {} } }));
vi.mock('$lib/sync/devices', () => ({ isInstalled: () => false }));

vi.stubGlobal('location', { origin: 'https://kurumi.raskell.io' });

import { issueLink, reportText, scrub, type Report } from '../diagnostics';

const report: Report = {
	version: '0.10.0 · abc1234',
	browser: 'Mozilla/5.0 (Macintosh) Safari/605',
	device: '1280×800, mouse',
	installed: false,
	language: 'de (device: de-CH)',
	online: true,
	sync: 'r2, error: Pull failed: 403',
	storage: '12 MB, not kept by the browser',
	notes: 42,
	vaults: 2,
	errors: ['12:00:01 TypeError: x is undefined']
};

describe('report a problem', () => {
	it('puts the person\'s words first, then what Kurumi knows about itself', () => {
		const text = reportText(report, '  Upload image does nothing  ');
		expect(text.split('\n')[0]).toBe('Upload image does nothing');
		expect(text).toContain('Kurumi 0.10.0 · abc1234, browser tab');
		expect(text).toContain('Sync: r2, error: Pull failed: 403');
		expect(text).toContain('Notes: 42 in 2 vaults');
		expect(text).toContain('12:00:01 TypeError: x is undefined');
		expect(reportText({ ...report, errors: [], vaults: 1, installed: true }, '')).toMatch(/^\(no description\)[\s\S]*installed app[\s\S]*in 1 vault\n[\s\S]*Recent errors: none$/);
	});

	it('keeps secrets and other people\'s addresses out of error texts', () => {
		expect(scrub('Pull failed for https://kurumi-sync.someone.workers.dev/sync?key=abc')).toBe('Pull failed for [address]');
		expect(scrub('at https://kurumi.raskell.io/_app/chunk.js?v=1')).toBe('at https://kurumi.raskell.io/_app/chunk.js');
		expect(scrub('Authorization: Bearer AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd')).toBe('Authorization: [long value]');
		expect(scrub('x'.repeat(1000)).length).toBeLessThanOrEqual(300);
	});

	it('opens an issue with the report filled in', () => {
		const link = issueLink('Upload image does nothing\n\n---\nKurumi 0.10.0');
		expect(link.startsWith('https://github.com/raskell-io/kurumi/issues/new?title=Upload%20image%20does%20nothing&body=')).toBe(true);
		expect(decodeURIComponent(link.split('body=')[1])).toContain('Kurumi 0.10.0');
	});
});
