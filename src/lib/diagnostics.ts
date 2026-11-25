/**
 * "Report a problem": what a maintainer needs to know to help, gathered
 * so the person doesn't have to (version, browser, how the app is set up,
 * the last errors). Never note text, titles, tokens or addresses of the
 * person's storage. The report is shown before it leaves, and nothing is
 * sent by Kurumi itself: the person copies it or opens an issue with it.
 */

import { get, writable } from 'svelte/store';
import { allMemoryObjects, vaults } from '$lib/db';
import { currentLocale } from '$lib/i18n';
import { storageInfo } from '$lib/pwa';
import { getSyncMethod, isSyncConfigured, syncState } from '$lib/sync';
import { isInstalled } from '$lib/sync/devices';
import { recentErrors, scrub } from './recent-errors';

export { scrub };

/** Whether the dialog is open (ReportProblem.svelte, mounted by the layout). */
export const reportDialog = writable(false);

export interface Report {
	version: string;
	browser: string;
	device: string;
	installed: boolean;
	language: string;
	online: boolean;
	sync: string;
	storage: string;
	notes: number;
	vaults: number;
	errors: string[];
}

export async function collectReport(): Promise<Report> {
	const storage = await storageInfo();
	const sync = get(syncState);
	const method = getSyncMethod();
	const megabytes = storage.usage === null ? 'unknown size' : `${Math.round(storage.usage / 1024 / 1024)} MB`;
	return {
		version: typeof __KURUMI_VERSION__ === 'string' ? __KURUMI_VERSION__ : 'unknown',
		browser: navigator.userAgent,
		device: `${window.innerWidth}×${window.innerHeight}, ${window.matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse'}`,
		installed: isInstalled(),
		language: `${currentLocale()} (device: ${navigator.language})`,
		online: navigator.onLine,
		sync: !isSyncConfigured()
			? 'not set up'
			: `${method}, ${sync.status}${sync.error ? `: ${scrub(sync.error)}` : ''}${sync.lastSyncedAt ? `, last ${Math.round((Date.now() - sync.lastSyncedAt) / 60000)} min ago` : ''}`,
		storage: `${megabytes}, ${storage.persisted === null ? 'persistence unknown' : storage.persisted ? 'kept by the browser' : 'not kept by the browser'}`,
		notes: get(allMemoryObjects).length,
		vaults: get(vaults).length,
		errors: recentErrors().map((e) => `${new Date(e.at).toISOString().slice(11, 19)} ${e.text}`)
	};
}

/** The report as text, in English: it is for whoever maintains Kurumi. */
export function reportText(report: Report, what: string): string {
	return [
		what.trim() || '(no description)',
		'',
		'---',
		`Kurumi ${report.version}${report.installed ? ', installed app' : ', browser tab'}`,
		`Browser: ${report.browser}`,
		`Window: ${report.device}`,
		`Language: ${report.language}`,
		`Online: ${report.online ? 'yes' : 'no'}`,
		`Sync: ${report.sync}`,
		`Storage: ${report.storage}`,
		`Notes: ${report.notes} in ${report.vaults} vault${report.vaults === 1 ? '' : 's'}`,
		report.errors.length ? `Recent errors:\n${report.errors.map((e) => `  ${e}`).join('\n')}` : 'Recent errors: none'
	].join('\n');
}

export const ISSUES_URL = 'https://github.com/raskell-io/kurumi/issues/new';

/** A link that opens a new issue with the report filled in. */
export function issueLink(text: string): string {
	const title = text.split('\n')[0].slice(0, 80);
	return `${ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(text.slice(0, 6000))}`;
}
