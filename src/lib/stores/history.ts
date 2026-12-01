/**
 * Where the person is in the pages they have been to, so the app can
 * offer Back and Forward itself: an installed app has no browser
 * buttons, and a link that leads off a list should have a way back to
 * it.
 *
 * The browser keeps the pages; this keeps the list of their paths
 * alongside, only to know whether there is anywhere to go. It can't
 * read that off the browser: the hash router rewrites the address after
 * every navigation ($lib/hash-router), which also makes one step Back
 * arrive as two navigations (the bare address, then the page). So after
 * the browser's own Back or Forward only the router's final hop counts,
 * as a step to the page before or after; and at start, the hop that
 * brings the page in line with the address replaces the entry.
 */

import { derived, writable } from 'svelte/store';

const place = writable<{ stack: string[]; index: number }>({ stack: [], index: -1 });

// The browser moved through its history a moment ago: what arrives next is that move, not a link followed.
let movingUntil = 0;
if (typeof window !== 'undefined') window.addEventListener('popstate', () => (movingUntil = Date.now() + 3000));

/**
 * A navigation arrived at `path`. `aligned`: it is the hash router bringing
 * the page in line with the address (at start, and as the last hop of a
 * move through the browser's history).
 */
export function tracked(path: string, aligned = false, now = Date.now()): void {
	place.update(({ stack, index }) => {
		if (index < 0) return { stack: [path], index: 0 };
		const moving = now < movingUntil;
		if (path === stack[index]) {
			if (aligned) movingUntil = 0;
			return { stack, index };
		}
		if (moving) {
			// Not the last hop yet: a stop on the way (the bare address), not a place.
			if (!aligned) return { stack, index };
			movingUntil = 0;
			if (path === stack[index - 1]) return { stack, index: index - 1 };
			if (path === stack[index + 1]) return { stack, index: index + 1 };
			// An address typed or opened from outside: a new page after all.
		} else if (aligned) return { stack: stack.map((entry, at) => (at === index ? path : entry)), index };
		// A new page: what lay ahead is gone.
		return { stack: [...stack.slice(0, index + 1), path], index: index + 1 };
	});
}

/** For tests: as if the browser's Back or Forward had just been used. */
export function movedByBrowser(now = Date.now()): void {
	movingUntil = now + 3000;
}

export function resetHistory(): void {
	movingUntil = 0;
	place.set({ stack: [], index: -1 });
}

export const canGoBack = derived(place, ($place) => $place.index > 0);
export const canGoForward = derived(place, ($place) => $place.index < $place.stack.length - 1);

export const goBack = () => history.back();
export const goForward = () => history.forward();
