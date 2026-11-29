/**
 * A Kurumi server's address as a person types or pastes it, made into the
 * one the sync uses: `https://…/sync`. The server's own page lives at `/`
 * and answers anyone, so an address without `/sync` looked connected and
 * then never synced.
 */
export function syncAddress(typed: string): string {
	const text = typed.trim();
	if (!text) return '';
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
	} catch {
		return text;
	}
	if (url.pathname === '' || url.pathname === '/') url.pathname = '/sync';
	else url.pathname = url.pathname.replace(/\/+$/, '');
	url.search = '';
	url.hash = '';
	return url.toString();
}

/** A token as pasted: without the spaces or line break that came along. */
export const syncToken = (typed: string): string => typed.trim();
