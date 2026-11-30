/**
 * "Check sync": the sync taken apart into steps, so a person sees which
 * one fails instead of one error for all of them. Each step says what it
 * found in plain words; the technical message is kept beside it.
 *
 * Nothing here changes notes. The one write is a few bytes under a fixed
 * name in the storage (`kurumi-sync/check`), to prove that saving works.
 */
import { get } from 'svelte/store';
import { msg, tr } from '$lib/i18n';
import { encryptingTransport, isLockMessage } from './crypto';
import { explainSyncError } from './explain';
import {
	getSyncMethod,
	isSyncConfigured,
	sync,
	syncObjects,
	testAzureBlobConnection,
	testConnection,
	testLocalFSConnection,
	testS3Connection,
	testWebDAVConnection,
	type SyncMethod
} from './service';
import { syncState } from './status';

export type CheckStatus = 'ok' | 'fail' | 'skipped';

export interface CheckStep {
	id: 'online' | 'setup' | 'reach' | 'write' | 'open' | 'sync';
	/** What was checked. */
	label: string;
	status: CheckStatus;
	/** What was found, for a person. */
	note?: string;
	/** The technical message, when the note stands for one. */
	detail?: string | null;
}

export const METHOD_NAMES: Record<Exclude<SyncMethod, null>, string> = {
	r2: msg('Kurumi server'),
	git: msg('Git repository'),
	s3: msg('S3 storage'),
	webdav: msg('WebDAV'),
	'azure-blob': msg('Azure storage'),
	'local-fs': msg('Folder on this computer')
};

const LABELS = {
	online: msg('This device is online'),
	setup: msg('Sync is set up'),
	reach: msg('The storage answers and accepts this device'),
	write: msg('Notes can be saved there'),
	open: msg('This device can read the synced copy'),
	sync: msg('A full sync goes through')
} as const;

const tests: Partial<Record<Exclude<SyncMethod, null>, () => Promise<{ success: boolean; error?: string }>>> = {
	r2: testConnection,
	s3: testS3Connection,
	webdav: testWebDAVConnection,
	'azure-blob': testAzureBlobConnection,
	'local-fs': testLocalFSConnection
};

const failure = (err: unknown) => explainSyncError(err instanceof Error ? err.message : String(err), navigator.onLine);

/**
 * Run the steps in order and report each as it is known. A step that
 * fails stops the ones that depend on it: they are reported as skipped.
 */
export async function checkSync(report: (steps: CheckStep[]) => void = () => {}): Promise<CheckStep[]> {
	const steps: CheckStep[] = [];
	const add = (step: CheckStep) => {
		steps.push(step);
		report([...steps]);
		return step.status === 'ok';
	};
	const skipRest = (from: CheckStep['id'][]) => {
		for (const id of from) add({ id, label: LABELS[id], status: 'skipped' });
		return steps;
	};

	const method = getSyncMethod();
	const local = method === 'local-fs';

	if (!isSyncConfigured() || !method) {
		add({ id: 'setup', label: LABELS.setup, status: 'fail', note: tr('Nothing is set up yet. Choose how to sync above.') });
		return skipRest(['reach', 'write', 'open', 'sync']);
	}
	add({ id: 'setup', label: LABELS.setup, status: 'ok', note: tr(METHOD_NAMES[method]) });

	if (!local && !add({ id: 'online', label: LABELS.online, status: navigator.onLine ? 'ok' : 'fail', note: navigator.onLine ? undefined : tr('This device has no connection. Sync waits and runs by itself once it is back.') })) {
		return skipRest(['reach', 'write', 'open', 'sync']);
	}

	// Does the storage answer, and take this device's key?
	const test = tests[method];
	if (test) {
		let result: { success: boolean; error?: string };
		try {
			result = await test();
		} catch (err) {
			result = { success: false, error: err instanceof Error ? err.message : String(err) };
		}
		const why = result.error ? explainSyncError(result.error, navigator.onLine) : null;
		if (!add({ id: 'reach', label: LABELS.reach, status: result.success ? 'ok' : 'fail', note: why ? tr(why.text) : undefined, detail: why?.detail })) {
			return skipRest(['write', 'open', 'sync']);
		}
	}

	// Saving and reading back a few bytes, and opening what is sealed.
	const objects = syncObjects();
	if (objects) {
		const probe = new TextEncoder().encode(`kurumi check ${new Date().toISOString()}`);
		try {
			await objects.transport.put('kurumi-sync/check', probe, 'text/plain');
			const back = await objects.transport.get('kurumi-sync/check');
			const same = !!back && back.length === probe.length && back.every((byte, at) => byte === probe[at]);
			if (!add({ id: 'write', label: LABELS.write, status: same ? 'ok' : 'fail', note: same ? undefined : tr('What was saved did not come back the same. Something between this device and the storage changes or caches it.') })) {
				return skipRest(['open', 'sync']);
			}
		} catch (err) {
			const why = failure(err);
			add({ id: 'write', label: LABELS.write, status: 'fail', note: tr(why.text), detail: why.detail });
			return skipRest(['open', 'sync']);
		}
		try {
			const head = await encryptingTransport(objects.transport).get(objects.key);
			add({ id: 'open', label: LABELS.open, status: 'ok', note: head ? undefined : tr('Nothing is synced there yet. The first sync creates it.') });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const why = isLockMessage(message) ? { text: message, detail: null } : failure(err);
			add({ id: 'open', label: LABELS.open, status: 'fail', note: tr(why.text), detail: why.detail });
			return skipRest(['sync']);
		}
	}

	// The real thing, end to end.
	let result: { success: boolean; error?: string };
	try {
		result = await sync();
	} catch (err) {
		result = { success: false, error: err instanceof Error ? err.message : String(err) };
	}
	const state = get(syncState);
	const why = result.success ? null : explainSyncError(result.error ?? state.error ?? 'Sync failed', navigator.onLine);
	add({ id: 'sync', label: LABELS.sync, status: result.success ? 'ok' : 'fail', note: why ? tr(why.text) : undefined, detail: why?.detail ?? (result.success ? null : state.detail) });
	return steps;
}
