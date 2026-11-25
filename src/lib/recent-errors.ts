/**
 * The last few errors, kept in memory for "Report a problem"
 * (`diagnostics.ts`). On its own, importing nothing: it is started from
 * hooks.client.ts, before the app, and anything heavier there (the
 * database, sync) ties the start-up into a knot that only the production
 * build trips over.
 */

const MAX_ERRORS = 12;
const recent: { at: number; text: string }[] = [];

/** Anything that looks like a secret or an address of someone's storage is cut out of an error text. */
export function scrub(text: string): string {
	return text
		.replace(/https?:\/\/[^\s'")]+/g, (url) => {
			try {
				// The app's own address is useful; anyone else's host is theirs.
				return new URL(url).origin === location.origin ? url.split('?')[0] : '[address]';
			} catch {
				return '[address]';
			}
		})
		.replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{32,}\b/g, '[long value]')
		.slice(0, 300);
}

function remember(text: string): void {
	recent.push({ at: Date.now(), text: scrub(text) });
	if (recent.length > MAX_ERRORS) recent.shift();
}

/** Start noting errors (hooks.client.ts). They stay in memory, for the report only. */
export function watchErrors(): void {
	if (typeof window === 'undefined') return;
	window.addEventListener('error', (e) => remember(e.message || 'error'));
	window.addEventListener('unhandledrejection', (e) => remember(`unhandled: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`));
}

/** The errors noted so far, oldest first. */
export function recentErrors(): { at: number; text: string }[] {
	return [...recent];
}
