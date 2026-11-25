/**
 * Labs: features that work but aren't polished enough to show everyone
 * (habits, flashcards, timeline, smart folders, workflows). Off by default; when on,
 * they get a sidebar section and command-palette entries. Per device.
 */

import { writable } from 'svelte/store';
import { msg } from '$lib/i18n';

const KEY = 'kurumi-labs';

function load(): boolean {
	try {
		return localStorage.getItem(KEY) === '1';
	} catch {
		return false;
	}
}

export const labsEnabled = writable<boolean>(typeof localStorage === 'undefined' ? false : load());

labsEnabled.subscribe((on) => {
	try {
		if (on) localStorage.setItem(KEY, '1');
		else localStorage.removeItem(KEY);
	} catch {
		// Not persisted; fine.
	}
});

export const LAB_PAGES = [
	{ href: '/habits', label: msg('Habits'), description: msg('Daily habit tracker with streaks') },
	{ href: '/flashcards', label: msg('Flashcards'), description: msg('Spaced-repetition cards from your notes') },
	{ href: '/timeline', label: msg('Timeline'), description: msg('Everything you captured, by date') },
	{ href: '/smart-folders', label: msg('Smart folders'), description: msg('Saved filters that stay up to date') },
	{ href: '/workflows', label: msg('Workflows'), description: msg('Instructions the assistant runs on a schedule') }
] as const;
