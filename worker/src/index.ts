/**
 * Kurumi sync server: a Cloudflare Worker storing the sync copy and blobs
 * in R2. Kurumi only ever stores opaque bytes here (sealed, when the user
 * turns on encryption).
 *
 *   GET  /        setup page: claim the server and connect Kurumi
 *   POST /claim   first visit only: create the token, return a pairing link
 *   GET  /sync    download the document (or `?key=` a blob object)
 *   PUT  /sync    upload it
 *   GET    /devices        the devices that may sync (name, when added)
 *   POST   /devices        a token of its own for one more device
 *   PUT    /devices        the calling device names itself ("iPhone · Safari")
 *   DELETE /devices?id=…   a device may no longer sync
 *   POST   /connect        a pairing link for the device asking (the server's page, when no device is left)
 *
 * Tokens: the SYNC_TOKEN secret (manual setup, still supported) or the one
 * created by claiming, stored as a SHA-256 hash in R2 under kurumi-config/
 * (out of reach of `?key=`, which is confined to kurumi-blobs/). Claiming
 * works once; a claimed server shows no secrets on its page. Further
 * devices are paired from Kurumi (Settings → Sync → Add a device), each
 * with a token of its own, so one that is lost can be removed without
 * touching the others. Devices paired before that existed share one token
 * ("legacy"), which can be removed as a whole.
 *
 * The same code is the self-hosted server (`server/kurumi-server.mjs`),
 * which gives it a folder on disk for a bucket. It only needs `get` and
 * `put` of the bucket: keep it that way. There, SETUP_CODE is set, and
 * claiming needs the link the server printed when it started: on a home
 * server "whoever comes first" could be anyone.
 */

export interface Env {
	KURUMI_BUCKET: R2Bucket;
	SYNC_TOKEN?: string;
	/** When set, claiming needs `?code=` to match (the self-hosted server's setup link). */
	SETUP_CODE?: string;
	/** Where Kurumi runs; pairing links open it. */
	KURUMI_APP_URL?: string;
}

const OBJECT_KEY = 'kurumi-doc.automerge';
const TOKENS_KEY = 'kurumi-config/tokens.json';
const DEFAULT_APP_URL = 'https://kurumi.raskell.io';

/**
 * Resolve the R2 object key for a request. The Automerge document lives at
 * the fixed OBJECT_KEY (backward compatible). Blob sync passes a `?key=`
 * query param (manifest + per-blob objects), which we namespace under
 * `kurumi-blobs/` and sanitize so it can't escape the prefix.
 */
function resolveKey(url: URL): string {
	const key = url.searchParams.get('key');
	if (!key) return OBJECT_KEY;
	const safe = key.replace(/[^A-Za-z0-9._\-/]/g, '_').replace(/\.{2,}/g, '_');
	return `kurumi-blobs/${safe}`;
}

const CORS_HEADERS = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Authorization, Content-Type'
};

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A device that may sync: its token is stored only as a hash. */
interface Device {
	id: string;
	name: string;
	hash: string;
	addedAt: string;
}

interface Tokens {
	/** Tokens from before devices had their own: shared by whoever was paired then. */
	hashes: string[];
	devices: Device[];
	claimedAt?: string;
}

async function readTokens(env: Env): Promise<Tokens> {
	const object = await env.KURUMI_BUCKET.get(TOKENS_KEY);
	if (!object) return { hashes: [], devices: [] };
	try {
		const parsed = JSON.parse(await object.text());
		return {
			hashes: Array.isArray(parsed.hashes) ? parsed.hashes : [],
			devices: Array.isArray(parsed.devices) ? parsed.devices : [],
			claimedAt: parsed.claimedAt
		};
	} catch {
		return { hashes: [], devices: [] };
	}
}

async function writeTokens(env: Env, tokens: Tokens): Promise<void> {
	await env.KURUMI_BUCKET.put(TOKENS_KEY, JSON.stringify(tokens), { httpMetadata: { contentType: 'application/json' } });
}

async function isClaimed(env: Env): Promise<boolean> {
	if (env.SYNC_TOKEN) return true;
	const tokens = await readTokens(env);
	return tokens.hashes.length > 0 || tokens.devices.length > 0;
}

/** Constant-time comparison for equal-length strings. */
function sameText(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/** Who a token belongs to: a device's id, 'legacy' (the shared token), 'secret' (SYNC_TOKEN), or null. */
async function identify(env: Env, token: string): Promise<string | null> {
	if (env.SYNC_TOKEN && sameText(token, env.SYNC_TOKEN)) return 'secret';
	const hash = await sha256(token);
	const tokens = await readTokens(env);
	const device = tokens.devices.find((d) => sameText(d.hash, hash));
	if (device) return device.id;
	return tokens.hashes.some((h) => sameText(h, hash)) ? 'legacy' : null;
}

const newToken = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));
const newId = () => base64Url(crypto.getRandomValues(new Uint8Array(9)));
const deviceName = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 60) : fallback);

const base64Url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function pairingLink(appUrl: string, syncUrl: string, token: string): string {
	const code = base64Url(new TextEncoder().encode(JSON.stringify({ url: syncUrl, token })));
	return `${appUrl.replace(/\/$/, '')}/#/settings/sync?pair=${code}`;
}

async function claim(request: Request, env: Env): Promise<Response> {
	if (await isClaimed(env)) {
		return Response.json({ error: 'This sync server is already connected. Add devices from Kurumi: Settings → Sync → Add a device.' }, { status: 409 });
	}
	if (env.SETUP_CODE) {
		const code = new URL(request.url).searchParams.get('code') ?? '';
		if (!sameText(await sha256(code), await sha256(env.SETUP_CODE))) {
			return Response.json({ error: 'Open the setup link this server printed when it started (see its log).' }, { status: 403 });
		}
	}
	const token = newToken();
	const now = new Date().toISOString();
	await writeTokens(env, { hashes: [], devices: [{ id: newId(), name: 'First device', hash: await sha256(token), addedAt: now }], claimedAt: now });
	const origin = new URL(request.url).origin;
	return Response.json({ link: pairingLink(env.KURUMI_APP_URL || DEFAULT_APP_URL, `${origin}/sync`, token) });
}

/**
 * A pairing link for whoever holds a valid key: the way back in from the
 * server's own page when no device is left that could add one. The new
 * device gets a key of its own, like any other.
 */
async function connect(request: Request, env: Env): Promise<Response> {
	const tokens = await readTokens(env);
	const token = newToken();
	const device: Device = { id: newId(), name: 'New device', hash: await sha256(token), addedAt: new Date().toISOString() };
	await writeTokens(env, { ...tokens, devices: [...tokens.devices, device] });
	const origin = new URL(request.url).origin;
	return Response.json({ link: pairingLink(env.KURUMI_APP_URL || DEFAULT_APP_URL, `${origin}/sync`, token) });
}

/** The devices that may sync, and adding or removing one. Any device that may sync may do this: they are all the same person's. */
async function devices(request: Request, env: Env, who: string): Promise<Response> {
	const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS_HEADERS });
	const tokens = await readTokens(env);
	if (request.method === 'GET') {
		return json({
			devices: tokens.devices.map((d) => ({ id: d.id, name: d.name, addedAt: d.addedAt, current: d.id === who })),
			// Devices paired before each had a token of its own, as one entry.
			legacy: tokens.hashes.length > 0,
			currentIsLegacy: who === 'legacy',
			// A token set as a secret on the server can't be removed from here.
			secret: !!env.SYNC_TOKEN
		});
	}
	if (request.method === 'POST') {
		const body = (await request.json().catch(() => ({}))) as { name?: unknown };
		const token = newToken();
		const device: Device = { id: newId(), name: deviceName(body.name, 'New device'), hash: await sha256(token), addedAt: new Date().toISOString() };
		await writeTokens(env, { ...tokens, devices: [...tokens.devices, device] });
		return json({ id: device.id, name: device.name, token });
	}
	if (request.method === 'PUT') {
		// A device says what it is once it has joined: whoever added it couldn't know.
		const body = (await request.json().catch(() => ({}))) as { name?: unknown };
		const mine = tokens.devices.find((d) => d.id === who);
		if (!mine) return json({ error: 'This device has no entry of its own.' }, 404);
		mine.name = deviceName(body.name, mine.name);
		await writeTokens(env, tokens);
		return json({ id: mine.id, name: mine.name });
	}
	if (request.method === 'DELETE') {
		const id = new URL(request.url).searchParams.get('id') ?? '';
		const next: Tokens =
			id === 'legacy' ? { ...tokens, hashes: [] } : { ...tokens, devices: tokens.devices.filter((d) => d.id !== id) };
		if (next.hashes.length === tokens.hashes.length && next.devices.length === tokens.devices.length) {
			return json({ error: 'No such device.' }, 404);
		}
		// Never lock everyone out: with nothing left, the server could be claimed by a stranger.
		if (next.hashes.length === 0 && next.devices.length === 0 && !env.SYNC_TOKEN) {
			return json({ error: 'This is the last device that can sync. Add another one first.' }, 409);
		}
		await writeTokens(env, next);
		return json({ removed: id });
	}
	return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
}

/** The claimed server's page, for someone with no device left: where to set a key, or the field to enter it. */
function wayBackIn(hasSecret: boolean, selfHosted: boolean): string {
	const where = selfHosted
		? `Set <code>SYNC_TOKEN</code> to a long password you make up, in the server's environment (<code>compose.yml</code>, or the command that starts it). Restart the server and reload this page.`
		: `In your Cloudflare dashboard open <b>Workers &amp; Pages</b>, this Worker, then <b>Settings → Variables and Secrets → Add</b>. Type <b>Secret</b>, name exactly <code>SYNC_TOKEN</code>, value a long password you make up. Press <b>Deploy</b> and reload this page.`;
	const steps = hasSecret
		? `<p>This server has a key of its own (<code>SYNC_TOKEN</code>). Enter it to connect this device:</p>
		   <form id="back"><input id="key" type="password" autocomplete="off" placeholder="Your SYNC_TOKEN" aria-label="Your SYNC_TOKEN" required>
		   <button>Connect Kurumi</button></form>
		   <p id="error" class="error" role="alert"></p>
		   <p class="muted">Keep that key in a password manager: it lets you back in whenever no device is left.</p>
		   <script>
		   document.getElementById('back').onsubmit = async (e) => {
		     e.preventDefault();
		     const error = document.getElementById('error');
		     error.textContent = '';
		     const res = await fetch('/connect', { method: 'POST', headers: { Authorization: 'Bearer ' + document.getElementById('key').value.trim() } }).catch(() => null);
		     if (res && res.ok) location.href = (await res.json()).link;
		     else error.textContent = res && res.status === 403
		       ? 'That is not the key saved on this server. Check it for a typo. If you changed it just now, the server has to be deployed or restarted first.'
		       : 'The server did not answer. Try again.';
		   };
		   </script>`
		: `<p>Give this server a key of your own, then come back here:</p><p>${where}</p>`;
	return `<details${hasSecret ? ' open' : ''}><summary>No device left that syncs?</summary>
		   <p>Your notes are still here. A reset or lost device took its key with it, and the server can't show a key: it only keeps a fingerprint of each.</p>
		   ${steps}</details>`;
}

function setupPage(claimed: boolean, needsCode = false, hasSecret = false): Response {
	const body = claimed
		? `<p>This sync server is connected to Kurumi.</p>
		   <p class="muted">To add another device, open Kurumi on a device that already syncs and go to <b>Settings → Sync → Add a device</b>.</p>
		   ${wayBackIn(hasSecret, needsCode)}`
		: `<p>Your own sync server is running. Connect it to Kurumi:</p>
		   <button id="connect">Connect Kurumi</button>
		   <p class="muted">Opens Kurumi and sets up sync on this device. This works once: whoever connects first owns the server, so do it now.</p>
		   <p id="error" class="error"></p>
		   <script>
		   const button = document.getElementById('connect');
		   const code = new URLSearchParams(location.search).get('code');
		   const stop = (why) => { button.hidden = true; document.getElementById('error').textContent = why; };
		   // Kurumi only syncs over https (browsers block anything else from an https page).
		   if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) {
		     stop('This address is not https, so Kurumi cannot sync with it. Put the server behind https first, then open the setup link there.');
		   } else if (${needsCode} && !code) {
		     stop('To connect, open the setup link this server printed when it started (see its log).');
		   }
		   button.onclick = async (e) => {
		     e.target.disabled = true;
		     const res = await fetch('/claim' + (code ? '?code=' + encodeURIComponent(code) : ''), { method: 'POST' });
		     const data = await res.json();
		     if (res.ok) location.href = data.link;
		     else { document.getElementById('error').textContent = data.error; e.target.disabled = false; }
		   };
		   </script>`;
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
		<title>Kurumi sync server</title>
		<style>
		  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 12vh auto; padding: 0 1rem; color: #1e1e2e; background: #fff; }
		  @media (prefers-color-scheme: dark) { body { color: #cdd6f4; background: #1e1e2e; } }
		  h1 { font-size: 1.4rem; } .muted { opacity: .7; font-size: .9rem; } .error { color: #d20f39; }
		  button { font: inherit; padding: .6rem 1.1rem; border: 0; border-radius: .5rem; background: #7287fd; color: #fff; cursor: pointer; }
		  button:disabled { opacity: .6; }
		  details { margin-top: 1.5rem; font-size: .9rem; } summary { cursor: pointer; } code { font-size: .9em; }
		  input { font: inherit; padding: .55rem .7rem; border: 1px solid #9ca0b0; border-radius: .5rem; background: transparent; color: inherit; width: 16rem; max-width: 100%; margin-right: .4rem; }
		</style></head><body><h1>🌰 Kurumi sync server</h1>${body}</body></html>`,
		{ headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
	);
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		// Handle CORS preflight
		if (request.method === 'OPTIONS') {
			return new Response(null, { headers: CORS_HEADERS });
		}

		const url = new URL(request.url);
		if (url.pathname === '/' && request.method === 'GET') return setupPage(await isClaimed(env), !!env.SETUP_CODE, !!env.SYNC_TOKEN);
		if (url.pathname === '/claim' && request.method === 'POST') return claim(request, env);
		if (url.pathname !== '/sync' && url.pathname !== '/devices' && url.pathname !== '/connect') {
			return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
		}

		// Authenticate
		const authHeader = request.headers.get('Authorization');
		if (!authHeader || !authHeader.startsWith('Bearer ')) {
			return new Response('Unauthorized', { status: 401, headers: CORS_HEADERS });
		}
		const who = await identify(env, authHeader.slice(7));
		if (!who) {
			return new Response('Forbidden', { status: 403, headers: CORS_HEADERS });
		}
		if (url.pathname === '/devices') return devices(request, env, who);
		if (url.pathname === '/connect') return request.method === 'POST' ? connect(request, env) : new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });

		const objectKey = resolveKey(url);

		// Handle GET - Download document or blob object
		if (request.method === 'GET') {
			const object = await env.KURUMI_BUCKET.get(objectKey);
			if (!object) {
				return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
			}

			return new Response(object.body, {
				headers: {
					...CORS_HEADERS,
					'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
					ETag: object.httpEtag
				}
			});
		}

		// Handle PUT - Upload document or blob object
		if (request.method === 'PUT') {
			const body = await request.arrayBuffer();
			await env.KURUMI_BUCKET.put(objectKey, body, {
				httpMetadata: {
					contentType: request.headers.get('Content-Type') || 'application/octet-stream'
				}
			});

			return new Response('OK', { status: 200, headers: CORS_HEADERS });
		}

		return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
	}
};
