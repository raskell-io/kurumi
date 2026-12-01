import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import { canGoBack, canGoForward, movedByBrowser, resetHistory, tracked } from '$lib/stores/history';

const state = () => [get(canGoBack), get(canGoForward)];

describe('back and forward', () => {
	beforeEach(resetHistory);

	it('has nowhere to go at the start, also after the address is brought in line', () => {
		tracked('/');
		tracked('/references?tab=people', true);
		expect(state()).toEqual([false, false]);
	});

	it('follows links, back, forward, and a new page from the middle', () => {
		const t = 1000;
		tracked('/a', false, t);
		tracked('/b', false, t);
		tracked('/c', false, t);
		expect(state()).toEqual([true, false]);
		// Back arrives as the bare address first, then the page (the hash router)
		movedByBrowser(t);
		tracked('/', false, t);
		tracked('/b', true, t);
		expect(state()).toEqual([true, true]);
		movedByBrowser(t);
		tracked('/a', true, t);
		expect(state()).toEqual([false, true]);
		movedByBrowser(t);
		tracked('/b', true, t);
		expect(state()).toEqual([true, true]);
		// Somewhere new from here: what lay ahead is gone
		tracked('/d', false, t + 5000);
		expect(state()).toEqual([true, false]);
		// The same page again is no step
		tracked('/d', false, t + 5000);
		// An address opened from outside moves the browser too, to a page that is new
		movedByBrowser(t + 5500);
		tracked('/e', true, t + 5500);
		expect(state()).toEqual([true, false]);
		movedByBrowser(t + 5800);
		tracked('/d', true, t + 5800);
		movedByBrowser(t + 6000);
		tracked('/b', true, t + 6000);
		movedByBrowser(t + 7000);
		tracked('/a', true, t + 7000);
		expect(state()).toEqual([false, true]);
	});
});
