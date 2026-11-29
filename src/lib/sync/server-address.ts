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

/**
 * The Kurumi server this device syncs with, as the sync should use it. An
 * address saved before it was completed on entry (no `https://`, no
 * `/sync`) is put right here and saved back: without a scheme the browser
 * read it as a path on Kurumi's own site, so every sync went to the wrong
 * place while the settings looked filled in.
 */
export function storedSyncServer(): { url: string; token: string } | null {
	if (typeof localStorage === 'undefined') return null;
	const savedUrl = localStorage.getItem('kurumi-sync-url');
	const savedToken = localStorage.getItem('kurumi-sync-token');
	if (!savedUrl || !savedToken) return null;
	const url = syncAddress(savedUrl);
	const token = syncToken(savedToken);
	if (!url || !token) return null;
	try {
		if (url !== savedUrl) localStorage.setItem('kurumi-sync-url', url);
		if (token !== savedToken) localStorage.setItem('kurumi-sync-token', token);
	} catch {
		// Used as read; saved the next time it can be.
	}
	return { url, token };
}
