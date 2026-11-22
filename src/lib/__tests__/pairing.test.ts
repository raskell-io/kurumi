import { describe, it, expect } from 'vitest';
import {
	encodePairing,
	decodePairing,
	parsePairingInput,
	pairingLink,
	pairingTarget,
	samePairing,
	type Pairing
} from '../sync/pairing';

const b64url = (value: unknown) =>
	btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const server: Pairing = { method: 'r2', url: 'https://kurumi-sync.me.workers.dev/sync', token: 'tok-123' };
const s3: Pairing = {
	method: 's3',
	config: { endpoint: 'https://s3.eu-central-1.amazonaws.com', bucket: 'notes', region: 'eu-central-1', accessKeyId: 'AKIA', secretAccessKey: 's3cr3t/+=' }
};
const git: Pairing = {
	method: 'git',
	config: { provider: 'codeberg', repoUrl: 'https://codeberg.org/me/notes', branch: 'main', token: 't', authorName: 'Me', authorEmail: 'me@example.org' }
};
const webdav: Pairing = { method: 'webdav', config: { url: 'https://cloud.example.org/dav/files/me', username: 'me', password: 'pässwörd' } };
const azure: Pairing = { method: 'azure-blob', config: { accountUrl: 'https://me.blob.core.windows.net', container: 'kurumi', sasToken: '?sv=2023&sig=a%2Fb' } };

describe('pairing', () => {
	it('round-trips every method that can be shared', () => {
		for (const pairing of [server, s3, git, webdav, azure]) {
			expect(decodePairing(encodePairing(pairing))).toEqual(pairing);
		}
	});

	it("reads the sync server's own links ({url, token}, no method)", () => {
		expect(decodePairing(b64url({ url: 'https://kurumi-sync.me.workers.dev/sync', token: 'tok-123' }))).toEqual(server);
	});

	it('refuses storage that is not https, except on this machine', () => {
		expect(decodePairing(b64url({ url: 'http://evil.example/sync', token: 't' }))).toBeNull();
		expect(decodePairing(b64url({ url: 'javascript:alert(1)', token: 't' }))).toBeNull();
		expect(decodePairing(b64url({ url: 'http://localhost:8787/sync', token: 't' }))).not.toBeNull();
		expect(decodePairing(b64url({ m: 'webdav', c: { url: 'http://nas.local/dav', username: 'a', password: 'b' } }))).toBeNull();
	});

	it('refuses incomplete, unknown and malformed codes', () => {
		expect(decodePairing('not base64 json')).toBeNull();
		expect(decodePairing(b64url('a string'))).toBeNull();
		expect(decodePairing(b64url({ url: 'https://x.example/sync' }))).toBeNull();
		expect(decodePairing(b64url({ m: 's3', c: { endpoint: 'https://s3.example', bucket: 'b' } }))).toBeNull();
		expect(decodePairing(b64url({ m: 'local-fs', c: {} }))).toBeNull();
		expect(decodePairing(b64url({ m: 'git', c: { ...git.config, provider: 'elsewhere' } }))).toBeNull();
	});

	it('keeps only the settings it knows', () => {
		const decoded = decodePairing(b64url({ m: 'webdav', c: { ...webdav.config, extra: 'x' } }));
		expect(decoded).toEqual(webdav);
	});

	it('finds the pairing in a scanned or pasted link, or a bare code', () => {
		const link = pairingLink(s3, 'https://kurumi.raskell.io/');
		expect(link.startsWith('https://kurumi.raskell.io/#/settings/sync?pair=')).toBe(true);
		expect(parsePairingInput(link)).toEqual(s3);
		expect(parsePairingInput(`  ${link}\n`)).toEqual(s3);
		expect(parsePairingInput(encodePairing(server))).toEqual(server);
		expect(parsePairingInput('https://example.org/some/page')).toBeNull();
		expect(parsePairingInput('WIFI:S:home;T:WPA;P:secret;;')).toBeNull();
		expect(parsePairingInput('')).toBeNull();
	});

	it('names what a pairing syncs with, without its secrets', () => {
		expect(pairingTarget(server)).toBe('kurumi-sync.me.workers.dev');
		expect(pairingTarget(git)).toBe('codeberg.org/me/notes');
		expect(pairingTarget(s3)).toBe('notes on s3.eu-central-1.amazonaws.com');
		for (const pairing of [server, s3, git, webdav, azure]) {
			expect(pairingTarget(pairing)).not.toMatch(/tok-123|s3cr3t|pässwörd|sig=/);
		}
	});

	it('compares pairings', () => {
		expect(samePairing(server, { ...server })).toBe(true);
		expect(samePairing(server, { ...server, token: 'other' })).toBe(false);
		expect(samePairing(server, null)).toBe(false);
	});
});
