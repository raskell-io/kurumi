/**
 * The devices that may sync with a Kurumi server, each with a token of
 * its own (`/devices` on the server, worker/src/index.ts): listing them,
 * making a token for one more, removing one. Servers deployed before
 * this existed answer 404 (or refuse the request outright, having no
 * CORS for it): every function then says "not supported" and the caller
 * falls back to sharing this device's own token, as before.
 */

import { storedSyncServer } from './server-address';

export interface ServerDevice {
	id: string;
	name: string;
	addedAt: string;
	/** This device. */
	current: boolean;
}

export interface ServerDevices {
	devices: ServerDevice[];
	/** Devices paired before each had its own token still share one. */
	legacy: boolean;
	/** This device is one of those. */
	currentIsLegacy: boolean;
	/** The server has a key of its owner's making (a SYNC_TOKEN secret): a way back in that no device holds. */
	secret: boolean;
}

/** Where the server's device list is, and the token to ask with; null unless this device syncs with a Kurumi server. */
function endpoint(): { url: string; token: string } | null {
	const server = storedSyncServer();
	if (!server) return null;
	const { url: sync, token } = server;
	try {
		const url = new URL(sync);
		url.pathname = url.pathname.replace(/\/sync\/?$/, '') + '/devices';
		url.search = '';
		return { url: url.toString(), token };
	} catch {
		return null;
	}
}

async function ask(init: RequestInit, query = ''): Promise<Response | null> {
	const at = endpoint();
	if (!at) return null;
	try {
		return await fetch(at.url + query, { ...init, headers: { Authorization: `Bearer ${at.token}`, ...(init.headers ?? {}) } });
	} catch {
		return null; // offline, or an older server refusing the request
	}
}

/** The devices that may sync; null when the server can't say (older server, offline). */
export async function listServerDevices(): Promise<ServerDevices | null> {
	const response = await ask({ method: 'GET' });
	if (!response?.ok) return null;
	const body = await response.json().catch(() => null);
	if (!body || !Array.isArray(body.devices)) return null;
	return { devices: body.devices, legacy: !!body.legacy, currentIsLegacy: !!body.currentIsLegacy, secret: !!body.secret };
}

/** A token of its own for one more device; null when the server can't make one. */
export async function addServerDevice(name: string): Promise<{ id: string; token: string } | null> {
	const response = await ask({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
	if (!response?.ok) return null;
	const body = await response.json().catch(() => null);
	return body && typeof body.token === 'string' ? { id: String(body.id), token: body.token } : null;
}

/** Tell the server what this device is, for the list ("iPhone · Safari"). Quietly does nothing on an older server. */
export async function nameThisDevice(name: string): Promise<void> {
	await ask({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
}

/** What this device is, in a few words, from what the browser says about itself. */
export function describeThisDevice(userAgent = navigator.userAgent, installed = false): string {
	const device = /iPhone/.test(userAgent)
		? 'iPhone'
		: /iPad/.test(userAgent)
			? 'iPad'
			: /Android/.test(userAgent)
				? 'Android'
				: /Macintosh|Mac OS X/.test(userAgent)
					? 'Mac'
					: /Windows/.test(userAgent)
						? 'Windows'
						: /Linux/.test(userAgent)
							? 'Linux'
							: 'Device';
	const browser = /Tauri/i.test(userAgent)
		? 'Kurumi app'
		: /DuckDuckGo/i.test(userAgent)
			? 'DuckDuckGo'
			: /Edg\//.test(userAgent)
				? 'Edge'
				: /Firefox|FxiOS/.test(userAgent)
					? 'Firefox'
					: /Chrome|CriOS/.test(userAgent)
						? 'Chrome'
						: /Safari/.test(userAgent)
							? 'Safari'
							: 'browser';
	return installed && browser !== 'Kurumi app' ? `${device} · ${browser}, installed` : `${device} · ${browser}`;
}

/** Stop a device (or 'legacy': all devices paired the old way) from syncing. The server's reason when it refuses. */
export async function removeServerDevice(id: string): Promise<{ removed: boolean; error?: string }> {
	const response = await ask({ method: 'DELETE' }, `?id=${encodeURIComponent(id)}`);
	if (!response) return { removed: false };
	if (response.ok) return { removed: true };
	const body = await response.json().catch(() => null);
	return { removed: false, error: typeof body?.error === 'string' ? body.error : undefined };
}
