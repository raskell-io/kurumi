import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileBucket, startServer } from './kurumi-server.mjs';

// The real server over real HTTP, with a real folder: what a self-hoster runs.
const running = [];
const folders = [];

async function start(options = {}) {
	const dataDir = options.dataDir ?? (await mkdtemp(join(tmpdir(), 'kurumi-server-test-')));
	if (!options.dataDir) folders.push(dataDir);
	const started = await startServer({ port: 0, dataDir, ...options });
	running.push(started.server);
	return { ...started, url: `http://127.0.0.1:${started.port}` };
}

afterEach(async () => {
	for (const server of running.splice(0)) await new Promise((done) => server.close(done));
	for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const pairingIn = (link) => JSON.parse(Buffer.from(link.split('pair=')[1], 'base64url').toString());

async function connect(server, origin = server.url) {
	const res = await fetch(`${origin}/claim?code=${server.setupCode}`, { method: 'POST' });
	expect(res.status).toBe(200);
	return pairingIn((await res.json()).link);
}

describe('self-hosted sync server', () => {
	it('connects through its setup link only, then syncs and keeps the data in its folder', async () => {
		const server = await start();
		expect(server.setupCode).toBeTruthy();
		expect(await (await fetch(`${server.url}/health`)).text()).toBe('ok');
		expect(await (await fetch(`${server.url}/`)).text()).toContain('Connect Kurumi');

		// Not without the code from the log, and not with a wrong one
		expect((await fetch(`${server.url}/claim`, { method: 'POST' })).status).toBe(403);
		expect((await fetch(`${server.url}/claim?code=guess`, { method: 'POST' })).status).toBe(403);

		const { url, token } = await connect(server);
		expect(url).toBe(`${server.url}/sync`);
		expect((await fetch(`${server.url}/claim?code=${server.setupCode}`, { method: 'POST' })).status).toBe(409);

		const auth = { Authorization: `Bearer ${token}` };
		expect((await fetch(url, { headers: auth })).status).toBe(404);
		expect((await fetch(url, { method: 'PUT', headers: auth, body: new Uint8Array([1, 2, 3]) })).status).toBe(200);
		expect(new Uint8Array(await (await fetch(url, { headers: auth })).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect((await fetch(`${url}?key=kurumi-sync/head`, { method: 'PUT', headers: auth, body: 'abc' })).status).toBe(200);
		expect(await (await fetch(`${url}?key=kurumi-sync/head`, { headers: auth })).text()).toBe('abc');
		expect((await fetch(url, { headers: { Authorization: 'Bearer nope' } })).status).toBe(403);
		expect((await fetch(url)).status).toBe(401);

		// Plain files, the token only as a hash, nothing left half-written
		expect(new Uint8Array(await readFile(join(server.dataDir, 'kurumi-doc.automerge')))).toEqual(new Uint8Array([1, 2, 3]));
		expect(await readFile(join(server.dataDir, 'kurumi-blobs/kurumi-sync/head'), 'utf8')).toBe('abc');
		expect(await readFile(join(server.dataDir, 'kurumi-config/tokens.json'), 'utf8')).not.toContain(token);
		expect((await readdir(server.dataDir, { recursive: true })).filter((name) => name.endsWith('.part'))).toEqual([]);
	});

	it('is still connected after a restart, and offers no new setup link', async () => {
		const first = await start();
		const { token } = await connect(first);
		await fetch(`${first.url}/sync`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: 'notes' });
		await new Promise((done) => first.server.close(done));
		running.length = 0;

		const second = await start({ dataDir: first.dataDir });
		expect(second.setupCode).toBeNull();
		expect(await (await fetch(`${second.url}/`)).text()).not.toContain('Connect Kurumi');
		expect((await fetch(`${second.url}/claim`, { method: 'POST' })).status).toBe(409);
		expect(await (await fetch(`${second.url}/sync`, { headers: { Authorization: `Bearer ${token}` } })).text()).toBe('notes');
	});

	it('hands out its public https address behind a proxy', async () => {
		// The proxy says who it is…
		const proxied = await start();
		const res = await fetch(`${proxied.url}/claim?code=${proxied.setupCode}`, {
			method: 'POST',
			headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'sync.example.org' }
		});
		expect(pairingIn((await res.json()).link).url).toBe('https://sync.example.org/sync');
		// …or PUBLIC_URL does, and wins
		const stated = await start({ publicUrl: 'https://notes.example.org/', appUrl: 'https://kurumi.example.org' });
		const answer = await (await fetch(`${stated.url}/claim?code=${stated.setupCode}`, { method: 'POST', headers: { 'X-Forwarded-Host': 'other.example' } })).json();
		expect(answer.link.startsWith('https://kurumi.example.org/#/settings/sync?pair=')).toBe(true);
		expect(pairingIn(answer.link).url).toBe('https://notes.example.org/sync');
	});

	it('accepts a fixed SYNC_TOKEN, and refuses uploads over the limit', async () => {
		const server = await start({ syncToken: 'manual-secret', maxUploadBytes: 16 });
		expect(server.setupCode).toBeNull();
		const auth = { Authorization: 'Bearer manual-secret' };
		expect((await fetch(`${server.url}/sync`, { method: 'PUT', headers: auth, body: 'small' })).status).toBe(200);
		const big = await fetch(`${server.url}/sync`, { method: 'PUT', headers: auth, body: 'x'.repeat(64) }).then((r) => r.status, () => 413);
		expect(big).toBe(413);
		expect(await (await fetch(`${server.url}/sync`, { headers: auth })).text()).toBe('small');
	});

	it('keeps every object inside its folder', async () => {
		const server = await start({ syncToken: 'manual-secret' });
		const auth = { Authorization: 'Bearer manual-secret' };
		await fetch(`${server.url}/sync?key=${encodeURIComponent('../../escape')}`, { method: 'PUT', headers: auth, body: 'x' });
		await fetch(`${server.url}/sync?key=${encodeURIComponent('../kurumi-config/tokens.json')}`, { method: 'PUT', headers: auth, body: 'x' });
		const files = await readdir(server.dataDir, { recursive: true });
		expect(files.some((name) => name.startsWith('kurumi-config'))).toBe(false);
		expect(files.filter((name) => !name.startsWith('kurumi-blobs')).length).toBe(0);

		const bucket = fileBucket(server.dataDir);
		await expect(bucket.put('../outside', 'x')).rejects.toThrow(/Refusing/);
		await expect(bucket.get('a/../../outside')).rejects.toThrow(/Refusing/);
		await expect(bucket.put('a//b', 'x')).rejects.toThrow(/Refusing/);
		// A folder where an object is asked for reads as missing, not as an error
		await mkdir(join(server.dataDir, 'dir'));
		await writeFile(join(server.dataDir, 'file'), 'x');
		expect(await bucket.get('dir')).toBeNull();
		expect(await bucket.get('file/under')).toBeNull();
	});

	it('adds and removes devices over HTTP, and remembers them across a restart', async () => {
		const first = await start();
		const { token } = await connect(first);
		const as = (t) => ({ Authorization: `Bearer ${t}` });
		const added = await (await fetch(`${first.url}/devices`, { method: 'POST', headers: as(token), body: JSON.stringify({ name: 'Phone' }) })).json();
		expect(added.name).toBe('Phone');
		await new Promise((done) => first.server.close(done));
		running.length = 0;

		const second = await start({ dataDir: first.dataDir });
		expect(second.setupCode).toBeNull();
		const listed = await (await fetch(`${second.url}/devices`, { headers: as(added.token) })).json();
		expect(listed.devices.map((d) => [d.name, d.current])).toEqual([['First device', false], ['Phone', true]]);
		expect((await fetch(`${second.url}/devices?id=${added.id}`, { method: 'DELETE', headers: as(token) })).status).toBe(200);
		expect((await fetch(`${second.url}/sync`, { headers: as(added.token) })).status).toBe(403);
		// Browsers ask first before a DELETE or POST from another address
		const preflight = await fetch(`${second.url}/devices`, { method: 'OPTIONS' });
		expect(preflight.headers.get('access-control-allow-methods')).toMatch(/POST.*DELETE/);
	});
});
