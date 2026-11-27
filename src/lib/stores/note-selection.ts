/**
 * The passage selected in the open note, remembered after the selection
 * itself has moved on (opening the assistant puts the cursor in its
 * message box). The assistant sends it along as what "this" means.
 */

import { writable } from 'svelte/store';

export const noteSelection = writable('');

/** Follow the selection in notes. Returns how to stop. */
export function watchNoteSelection(): () => void {
	const onSelection = () => {
		const chosen = document.getSelection();
		const anchor = chosen?.anchorNode;
		const element = anchor instanceof Element ? anchor : anchor?.parentElement;
		// Only what happens in a note counts: a selection elsewhere leaves the remembered one alone.
		if (!element?.closest('main .ProseMirror, main .markdown-content')) return;
		const text = chosen!.toString().trim();
		noteSelection.set(text.length >= 3 ? text : '');
	};
	document.addEventListener('selectionchange', onSelection);
	return () => document.removeEventListener('selectionchange', onSelection);
}
