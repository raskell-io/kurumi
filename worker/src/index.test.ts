import { describe, it, expect } from 'vitest';
import worker, { type Env } from './index';

// Just enough of R2 for the worker: a Map of objects.
function fakeBucket() {
	const objects = new Map<string, { body: ArrayBuffer; contentType?: string }>();
	return {
		objects,
		async get(key: string) {
			const o = objects.get(key);
			if (!o) return null;
			return {
				body: o.body,
				httpEtag: '"x"',
				httpMetadata: { contentType: o.contentType },
				text: async () => new TextDecoder().decode(o.body)
			};
		},
		async put(key: string, value: ArrayBuffer | string, opts?: { httpMetadata?: { contentType?: string } }) {
			const body = typeof value === 'string' ? new TextEncoder().encode(value).buffer : value;
			objects.set(key, { body: body as ArrayBuffer, contentType: opts?.httpMetadata?.contentType });
		}
	};
}

const call = (env: Env, path: string, init?: RequestInit) => worker.fetch(new Request(`https://kurumi-sync.example.workers.dev${path}`, init), env);
const tokenFrom = (link: string) => JSON.parse(atob(link.split('pair=')[1].replace(/-/g, '+').replace(/_/g, '/'))).token as string;

describe('sync worker', () => {
	it('is claimed once, through its setup page, and then syncs with the token', async () => {
		const bucket = fakeBucket();
		const env = { KURUMI_BUCKET: bucket } as unknown as Env;
		expect(await (await call(env, '/')).text()).toContain('Connect Kurumi');

		const claimed = await call(env, '/claim', { method: 'POST' });
		const { link } = (await claimed.json()) as { link: string };
		expect(link).toMatch(/^https:\/\/kurumi\.raskell\.io\/#\/settings\/sync\?pair=/);
		const token = tokenFrom(link);
		expect(JSON.parse(atob(link.split('pair=')[1].replace(/-/g, '+').replace(/_/g, '/'))).url).toBe('https://kurumi-sync.example.workers.dev/sync');

		// Only the hash is stored, and only one claim
		expect(new TextDecoder().decode(bucket.objects.get('kurumi-config/tokens.json')!.body)).not.toContain(token);
		expect((await call(env, '/claim', { method: 'POST' })).status).toBe(409);
		expect(await (await call(env, '/')).text()).not.toContain('Connect Kurumi');

		const auth = { Authorization: `Bearer ${token}` };
		expect((await call(env, '/sync', { headers: auth })).status).toBe(404);
		expect((await call(env, '/sync', { method: 'PUT', headers: auth, body: new Uint8Array([1, 2, 3]) })).status).toBe(200);
		expect(new Uint8Array(await (await call(env, '/sync', { headers: auth })).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect((await call(env, '/sync', { headers: { Authorization: 'Bearer nope' } })).status).toBe(403);
	});

	it('keeps blob keys out of the config, and accepts the SYNC_TOKEN secret', async () => {
		const bucket = fakeBucket();
		const env = { KURUMI_BUCKET: bucket, SYNC_TOKEN: 'manual-secret' } as unknown as Env;
		expect((await call(env, '/claim', { method: 'POST' })).status).toBe(409);
		const auth = { Authorization: 'Bearer manual-secret' };
		await call(env, '/sync?key=../kurumi-config/tokens.json', { method: 'PUT', headers: auth, body: 'x' });
		expect(bucket.objects.has('kurumi-config/tokens.json')).toBe(false);
		expect([...bucket.objects.keys()][0]).toMatch(/^kurumi-blobs\//);
	});

	it('lets its owner back in from its own page when no device is left', async () => {
		const bucket = fakeBucket();
		const env = { KURUMI_BUCKET: bucket } as unknown as Env;
		const { link } = (await (await call(env, '/claim', { method: 'POST' })).json()) as { link: string };
		const lost = JSON.parse(atob(link.split('pair=')[1].replace(/-/g, '+').replace(/_/g, '/'))).token as string;
		await call(env, '/sync', { method: 'PUT', headers: { Authorization: `Bearer ${lost}` }, body: new Uint8Array([7]) });

		// Without a key of the owner's making the page says where to set one, and shows no field
		const before = await (await call(env, '/')).text();
		expect(before).toContain('No device left that syncs?');
		expect(before).toContain('Variables and Secrets');
		expect(before).not.toContain('id="key"');
		expect((await call(env, '/connect', { method: 'POST', headers: { Authorization: 'Bearer guess' } })).status).toBe(403);
		expect((await call(env, '/connect', { method: 'POST' })).status).toBe(401);

		// With one, the page takes it and hands out a pairing link with a key of the new device's own
		const withKey = { ...env, SYNC_TOKEN: 'made-up-by-the-owner' } as unknown as Env;
		expect(await (await call(withKey, '/')).text()).toContain('id="key"');
		expect((await call(withKey, '/connect', { method: 'POST', headers: { Authorization: 'Bearer made-up-by-the-ownr' } })).status).toBe(403);
		expect((await call(withKey, '/connect', { headers: { Authorization: 'Bearer made-up-by-the-owner' } })).status).toBe(405);
		const back = (await (await call(withKey, '/connect', { method: 'POST', headers: { Authorization: 'Bearer made-up-by-the-owner' } })).json()) as { link: string };
		const pairing = JSON.parse(atob(back.link.split('pair=')[1].replace(/-/g, '+').replace(/_/g, '/')));
		expect(pairing.url).toMatch(/\/sync$/);
		expect(pairing.token).not.toBe('made-up-by-the-owner');
		// The new key reads what the lost device wrote, also once the owner's key is taken away again
		expect(new Uint8Array(await (await call(env, '/sync', { headers: { Authorization: `Bearer ${pairing.token}` } })).arrayBuffer())).toEqual(new Uint8Array([7]));
		// A self-hosted server says where its own setting is
		expect(await (await call({ ...env, SETUP_CODE: 'x' } as unknown as Env, '/')).text()).toContain('compose.yml');
	});

	it('with a setup code, only the setup link can claim', async () => {
		const bucket = fakeBucket();
		const env = { KURUMI_BUCKET: bucket, SETUP_CODE: 'from-the-log' } as unknown as Env;
		expect(await (await call(env, '/')).text()).toContain('open the setup link');
		expect((await call(env, '/claim', { method: 'POST' })).status).toBe(403);
		expect((await call(env, '/claim?code=wrong', { method: 'POST' })).status).toBe(403);
		expect(bucket.objects.size).toBe(0);
		expect((await call(env, '/claim?code=from-the-log', { method: 'POST' })).status).toBe(200);
		expect((await call(env, '/claim?code=from-the-log', { method: 'POST' })).status).toBe(409);
	});

	it('gives each further device a token of its own, lists them, and removes one without touching the others', async () => {
		const bucket = fakeBucket();
		const env = { KURUMI_BUCKET: bucket } as unknown as Env;
		const first = tokenFrom(((await (await call(env, '/claim', { method: 'POST' })).json()) as { link: string }).link);
		const as = (token: string) => ({ Authorization: `Bearer ${token}` });
		const list = async (token: string) =>
			(await (await call(env, '/devices', { headers: as(token) })).json()) as {
				devices: { id: string; name: string; current: boolean }[];
				legacy: boolean;
			};

		// Only a device that may sync can look or add
		expect((await call(env, '/devices')).status).toBe(401);
		expect((await call(env, '/devices', { headers: as('nope') })).status).toBe(403);

		const added = (await (await call(env, '/devices', { method: 'POST', headers: as(first), body: JSON.stringify({ name: '  Phone  ' }) })).json()) as { id: string; token: string; name: string };
		expect(added.name).toBe('Phone');
		expect(added.token).not.toBe(first);
		expect(new TextDecoder().decode(bucket.objects.get('kurumi-config/tokens.json')!.body)).not.toContain(added.token);
		expect((await list(first)).devices.map((d) => [d.name, d.current])).toEqual([['First device', true], ['Phone', false]]);
		expect((await list(added.token)).devices.map((d) => [d.name, d.current])).toEqual([['First device', false], ['Phone', true]]);

		// A device names itself once it has joined; only itself
		expect((await call(env, '/devices', { method: 'PUT', headers: as(added.token), body: JSON.stringify({ name: 'iPhone · Safari' }) })).status).toBe(200);
		expect((await list(first)).devices.map((d) => d.name)).toEqual(['First device', 'iPhone · Safari']);

		// The phone syncs with its own token…
		expect((await call(env, '/sync', { method: 'PUT', headers: as(added.token), body: new Uint8Array([7]) })).status).toBe(200);
		// …until it is removed; the first device is untouched
		expect((await call(env, `/devices?id=${added.id}`, { method: 'DELETE', headers: as(first) })).status).toBe(200);
		expect((await call(env, '/sync', { headers: as(added.token) })).status).toBe(403);
		expect((await call(env, '/sync', { headers: as(first) })).status).toBe(200);
		expect((await call(env, '/devices?id=nobody', { method: 'DELETE', headers: as(first) })).status).toBe(404);
		// The last one can't remove itself: the server would be anyone's to claim
		const me = (await list(first)).devices[0].id;
		expect((await call(env, `/devices?id=${me}`, { method: 'DELETE', headers: as(first) })).status).toBe(409);
		expect((await call(env, '/sync', { headers: as(first) })).status).toBe(200);
	});

	it('keeps devices paired before working as one entry that can be removed as a whole', async () => {
		const bucket = fakeBucket();
		const env = { KURUMI_BUCKET: bucket } as unknown as Env;
		// As written by a server from before devices had their own tokens
		const old = 'shared-token-from-before';
		const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(old)))].map((b) => b.toString(16).padStart(2, '0')).join('');
		await bucket.put('kurumi-config/tokens.json', JSON.stringify({ hashes: [hash], claimedAt: '2026-11-01T00:00:00Z' }));
		const as = (token: string) => ({ Authorization: `Bearer ${token}` });
		expect((await call(env, '/sync', { headers: as(old) })).status).toBe(404); // may sync, nothing stored yet
		const seen = (await (await call(env, '/devices', { headers: as(old) })).json()) as { devices: unknown[]; legacy: boolean; currentIsLegacy: boolean };
		expect(seen).toMatchObject({ devices: [], legacy: true, currentIsLegacy: true });
		// It can't be removed while it is all there is
		expect((await call(env, '/devices?id=legacy', { method: 'DELETE', headers: as(old) })).status).toBe(409);
		// A device with its own token, then the shared one goes
		const mine = (await (await call(env, '/devices', { method: 'POST', headers: as(old), body: JSON.stringify({ name: 'Laptop' }) })).json()) as { token: string };
		expect((await call(env, '/devices?id=legacy', { method: 'DELETE', headers: as(mine.token) })).status).toBe(200);
		expect((await call(env, '/sync', { headers: as(old) })).status).toBe(403);
		expect((await call(env, '/sync', { headers: as(mine.token) })).status).toBe(404);
	});
});
