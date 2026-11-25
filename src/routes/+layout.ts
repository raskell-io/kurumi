import { initI18n } from '$lib/i18n';

// Enable prerendering for static site generation
export const prerender = true;
export const ssr = false; // Client-side only for local-first app

// The language is loaded before anything is shown, so the app doesn't
// flash English first.
export const load = async () => {
	if (typeof window !== 'undefined') await initI18n();
	return {};
};
