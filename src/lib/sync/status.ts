import { writable, type Readable } from 'svelte/store';

export type SyncStatus = 'idle' | 'syncing' | 'success' | 'error';

import { explainSyncError } from './explain';

export interface SyncState {
	status: SyncStatus;
	lastSyncedAt: number | null;
	error: string | null;
	/** The technical message behind `error`, when that was put in plainer words. */
	detail?: string | null;
}

const LAST_SYNC_KEY = 'kurumi-last-sync';

const initialState: SyncState = {
	status: 'idle',
	lastSyncedAt: null,
	error: null
};

export const syncState = writable<SyncState>(initialState);

export function setSyncing(): void {
	syncState.update((s) => ({ ...s, status: 'syncing', error: null, detail: null }));
}

export function setSyncSuccess(): void {
	const timestamp = Date.now();
	syncState.update((s) => ({ ...s, status: 'success', lastSyncedAt: timestamp, error: null, detail: null }));
	if (typeof localStorage !== 'undefined') {
		localStorage.setItem(LAST_SYNC_KEY, String(timestamp));
	}
}

export function setSyncError(error: string): void {
	const { text, detail } = explainSyncError(error, typeof navigator === 'undefined' || navigator.onLine);
	syncState.update((s) => ({ ...s, status: 'error', error: text, detail }));
}

export function setSyncIdle(): void {
	syncState.update((s) => ({ ...s, status: 'idle' }));
}

export function initSyncState(): void {
	if (typeof localStorage !== 'undefined') {
		const lastSync = localStorage.getItem(LAST_SYNC_KEY);
		if (lastSync) {
			syncState.update((s) => ({ ...s, lastSyncedAt: parseInt(lastSync, 10) }));
		}
	}
}
