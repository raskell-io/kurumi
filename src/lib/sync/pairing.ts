/**
 * Pairing: one device's sync setup as a link (shown as a QR code), which
 * sets up another device in one step. This file is the format only; using
 * it on a device is `devices.ts`.
 *
 *   https://kurumi.raskell.io/#/settings/sync?pair=<base64url JSON>
 *
 * The JSON is `{url, token}` for a Kurumi sync server (the Cloudflare
 * Worker in `worker/`, whose setup page makes the first link), or
 * `{m: <method>, c: <that method's settings>}` for git, S3, WebDAV and
 * Azure. The local folder can't be paired: it exists on one computer.
 *
 * The link is a credential: whoever opens it can sync with that storage
 * (and, without encryption, read the notes). The passphrase is never in it.
 */

import type { GitSyncConfig } from '$lib/git/status';
import type { S3Config } from './s3';
import type { WebDAVConfig } from './webdav';
import type { AzureBlobConfig } from './azure-blob';

export type Pairing =
	| { method: 'r2'; url: string; token: string }
	| { method: 'git'; config: GitSyncConfig }
	| { method: 's3'; config: S3Config }
	| { method: 'webdav'; config: WebDAVConfig }
	| { method: 'azure-blob'; config: AzureBlobConfig };

/** Where Kurumi runs for devices that open a link (the desktop app has no web address of its own). */
export const PUBLIC_APP_URL = 'https://kurumi.raskell.io';

const toBase64Url = (s: string) =>
	btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = (s: string) =>
	new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

export function encodePairing(pairing: Pairing): string {
	return toBase64Url(
		JSON.stringify(
			pairing.method === 'r2' ? { url: pairing.url, token: pairing.token } : { m: pairing.method, c: pairing.config }
		)
	);
}

/** An address notes may be sent to: https, or this machine (development). */
function safeUrl(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	try {
		const url = new URL(value);
		if (url.protocol === 'https:') return value;
		if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return value;
	} catch {
		// not a URL
	}
	return null;
}

/** The named fields of `value`, if all are non-empty strings and `urlField` is a safe address. */
function settings<T>(value: unknown, fields: (keyof T & string)[], urlField: keyof T & string): T | null {
	if (!value || typeof value !== 'object') return null;
	const source = value as Record<string, unknown>;
	const out: Record<string, string> = {};
	for (const field of fields) {
		const v = source[field];
		if (typeof v !== 'string' || !v) return null;
		out[field] = v;
	}
	return safeUrl(out[urlField]) ? (out as T) : null;
}

/** The pairing in a `pair` parameter, or null if it isn't one. */
export function decodePairing(code: string): Pairing | null {
	let value: Record<string, unknown>;
	try {
		value = JSON.parse(fromBase64Url(code));
	} catch {
		return null;
	}
	if (!value || typeof value !== 'object') return null;

	if (value.m === undefined) {
		const url = safeUrl(value.url);
		if (!url || typeof value.token !== 'string' || !value.token) return null;
		return { method: 'r2', url: new URL(url).toString(), token: value.token };
	}
	switch (value.m) {
		case 'git': {
			const config = settings<GitSyncConfig>(
				value.c,
				['provider', 'repoUrl', 'branch', 'token', 'authorName', 'authorEmail'],
				'repoUrl'
			);
			return config && ['github', 'gitlab', 'codeberg'].includes(config.provider) ? { method: 'git', config } : null;
		}
		case 's3': {
			const config = settings<S3Config>(
				value.c,
				['endpoint', 'bucket', 'region', 'accessKeyId', 'secretAccessKey'],
				'endpoint'
			);
			return config && { method: 's3', config };
		}
		case 'webdav': {
			const config = settings<WebDAVConfig>(value.c, ['url', 'username', 'password'], 'url');
			return config && { method: 'webdav', config };
		}
		case 'azure-blob': {
			const config = settings<AzureBlobConfig>(value.c, ['accountUrl', 'container', 'sasToken'], 'accountUrl');
			return config && { method: 'azure-blob', config };
		}
		default:
			return null;
	}
}

/**
 * The pairing in something a person scanned or pasted: the whole link, or
 * only its code. Null if there's none.
 */
export function parsePairingInput(text: string): Pairing | null {
	const trimmed = text.trim();
	if (!trimmed) return null;
	const match = /[?&]pair=([A-Za-z0-9_-]+)/.exec(trimmed);
	if (match) return decodePairing(match[1]);
	return /^[A-Za-z0-9_-]+$/.test(trimmed) ? decodePairing(trimmed) : null;
}

/** The link that sets up another device with this pairing. */
export function pairingLink(pairing: Pairing, appOrigin: string): string {
	return `${appOrigin.replace(/\/$/, '')}/#/settings/sync?pair=${encodePairing(pairing)}`;
}

const host = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

/** What a pairing syncs with, to show before and after connecting. */
export function pairingTarget(pairing: Pairing): string {
	switch (pairing.method) {
		case 'r2':
			return host(pairing.url);
		case 'git':
			return pairing.config.repoUrl.replace(/^https?:\/\//, '').replace(/\.git$/, '');
		case 's3':
			return `${pairing.config.bucket} on ${host(pairing.config.endpoint)}`;
		case 'webdav':
			return host(pairing.config.url);
		case 'azure-blob':
			return `${pairing.config.container} on ${host(pairing.config.accountUrl)}`;
	}
}

export function samePairing(a: Pairing | null, b: Pairing | null): boolean {
	return !!a && !!b && encodePairing(a) === encodePairing(b);
}
