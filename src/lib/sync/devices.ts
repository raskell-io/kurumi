/**
 * Using a pairing (`pairing.ts`) on a device: making one from this
 * device's sync setup, and setting this device up from one.
 */

import { get, writable } from 'svelte/store';
import { allMemoryObjects } from '$lib/db';
import { isTauri } from '$lib/desktop';
import { getGitSyncConfig, saveGitSyncConfig } from '$lib/git/status';
import { getS3Config, saveS3Config } from './s3';
import { getWebDAVConfig, saveWebDAVConfig } from './webdav';
import { getAzureBlobConfig, saveAzureBlobConfig } from './azure-blob';
import { isLockMessage } from './crypto';
import { getSyncMethod, setSyncMethod, isSyncConfigured, sync } from './service';
import { PUBLIC_APP_URL, pairingLink, samePairing, type Pairing } from './pairing';

/** Which dialog is open (DeviceDialog.svelte, mounted by the layout). */
export const deviceDialog = writable<null | 'add' | 'connect'>(null);

/** A pairing from a link opened outside the app, for the connect dialog to take. */
export const pendingPairing = writable<Pairing | null>(null);

/** Counts pairings applied on this device: sync settings live in localStorage, which nothing can watch. */
export const pairingApplied = writable(0);

/** This device's sync setup as a pairing; null if it has none, or one that can't be shared (local folder). */
export function pairingForThisDevice(): Pairing | null {
	if (!isSyncConfigured()) return null;
	switch (getSyncMethod()) {
		case 'r2': {
			const url = localStorage.getItem('kurumi-sync-url');
			const token = localStorage.getItem('kurumi-sync-token');
			return url && token ? { method: 'r2', url, token } : null;
		}
		case 'git': {
			const config = getGitSyncConfig();
			return config && { method: 'git', config };
		}
		case 's3': {
			const config = getS3Config();
			return config && { method: 's3', config };
		}
		case 'webdav': {
			const config = getWebDAVConfig();
			return config && { method: 'webdav', config };
		}
		case 'azure-blob': {
			const config = getAzureBlobConfig();
			return config && { method: 'azure-blob', config };
		}
		default:
			return null;
	}
}

/** Where another device opens Kurumi: here, unless this is the desktop app. */
export function appOrigin(): string {
	return isTauri() || !/^https?:$/.test(location.protocol) ? PUBLIC_APP_URL : location.origin;
}

/** A link that sets up another device like this one, or null. */
export function linkForThisDevice(): string | null {
	const pairing = pairingForThisDevice();
	return pairing && pairingLink(pairing, appOrigin());
}

/** Use a pairing as this device's sync. */
export function applyPairing(pairing: Pairing): void {
	switch (pairing.method) {
		case 'r2':
			localStorage.setItem('kurumi-sync-url', pairing.url);
			localStorage.setItem('kurumi-sync-token', pairing.token);
			break;
		case 'git':
			saveGitSyncConfig(pairing.config);
			break;
		case 's3':
			saveS3Config(pairing.config);
			break;
		case 'webdav':
			saveWebDAVConfig(pairing.config);
			break;
		case 'azure-blob':
			saveAzureBlobConfig(pairing.config);
			break;
	}
	setSyncMethod(pairing.method);
	pairingApplied.update((n) => n + 1);
}

/**
 * Should the person confirm before this pairing is used? A link someone
 * else sent would otherwise send this device's notes to their storage just
 * by being opened. A device with nothing on it and no sync has nothing to
 * give away, so a new phone still pairs in one step.
 */
export function pairingNeedsConfirmation(pairing: Pairing): boolean {
	if (samePairing(pairing, pairingForThisDevice())) return false;
	return isSyncConfigured() || get(allMemoryObjects).length > 0;
}

export interface ConnectResult {
	success: boolean;
	/** The synced copy is encrypted and this device has no passphrase for it yet. */
	locked: boolean;
	error?: string;
}

/** Set this device up from a pairing and run the first sync. */
export async function connectDevice(pairing: Pairing): Promise<ConnectResult> {
	applyPairing(pairing);
	return firstSync();
}

/** The first sync after pairing or after entering the passphrase. */
export async function firstSync(): Promise<ConnectResult> {
	const result = await sync();
	return { success: result.success, locked: !result.success && isLockMessage(result.error), error: result.error };
}

/** iPhone and iPad keep a Home Screen app's data apart from Safari's. */
export function isIOS(): boolean {
	if (typeof navigator === 'undefined') return false;
	return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** Running as an installed app (Home Screen, dock), not in a browser tab. */
export function isInstalled(): boolean {
	if (typeof window === 'undefined') return false;
	return (
		isTauri() ||
		window.matchMedia('(display-mode: standalone)').matches ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true
	);
}
