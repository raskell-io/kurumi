/**
 * Slash commands plugin for Milkdown.
 *
 * Detects `/` typed at the start of a line or after whitespace and
 * opens a floating command palette filtered by what the user types
 * after the slash. Selecting a command replaces the `/query` text
 * with the command's output (a heading, list item, code block, etc.)
 * or triggers a side-effect (open search, ask Kurumi, etc.).
 *
 * Architecture:
 *
 *   1. slashCommandPlugin — ProseMirror plugin that watches keystrokes
 *      in the editor and fires callbacks to the Svelte UI layer.
 *   2. SlashCommandMenu.svelte — floating popup that renders the
 *      filtered command list and handles selection.
 *   3. Command registry — plain array of SlashCommand objects. New
 *      features (block types, AI actions, macros) just push to the
 *      registry.
 */

import { insertInlineMath } from './math';
import { columnsMarkdown } from './columns-markdown';
import { addFolder, getMemoryObject, openFolderAsDatabase } from '$lib/db';
import { isLinkedNoteId } from '$lib/linked/backend';
import { NO_FILES, NOT_IN_LINKED } from '$lib/linked/capabilities';
import { showNotice } from '$lib/stores/notice';
import { msg, tr } from '$lib/i18n';
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
import type { EditorView } from '@milkdown/kit/prose/view';
import { turnInto, insertMarkdownBlocks, type BlockKind } from './blocks';
import { selectCalloutBody } from './callout';
import { createRegistry } from './registry';

const slashKey = new PluginKey('slash-commands');

/**
 * In a note of a linked folder ($lib/linked): take the typed command out
 * again and say why it isn't available there. Images, photos and databases
 * are kept in Kurumi's own storage, which a file in the folder can't use.
 */
function refusedInLinkedNote(view: EditorView, from: number, to: number, message: string): boolean {
	if (!isLinkedNoteId(view.dom.closest<HTMLElement>('[data-note-id]')?.dataset.noteId)) return false;
	view.dispatch(view.state.tr.delete(from, to));
	view.focus();
	showNotice(tr(message));
	return true;
}

export interface SlashCommand {
	id: string;
	label: string;
	description: string;
	icon: string; // lucide icon name (rendered by the Svelte popup)
	category: string; // e.g. "Basic", "Insert", "AI", "Navigate"
	/** Run the command. Receives the editor view and the range to
	 *  replace (the `/query` text). Return true if the command handled
	 *  the replacement itself; false to let the plugin delete the
	 *  slash-prefix for you. */
	execute: (view: EditorView, from: number, to: number) => boolean;
}

export interface SlashState {
	query: string;
	from: number;
	to: number;
	position: { x: number; y: number } | null;
}

export interface SlashCallbacks {
	onOpen: (state: SlashState) => void;
	onClose: () => void;
	onUpdate: (state: SlashState) => void;
}

// Callbacks per editor (see ./registry); looked up via the view in use.
const registry = createRegistry<SlashCallbacks>();
const callbacksFor = () => registry.get(currentView);
let currentView: EditorView | null = null;
let isOpen = false;

/** Register (or, with null, remove) the callbacks for the editor rooted at `root`. */
export function setSlashCallbacks(root: Element, cb: SlashCallbacks | null) {
	if (cb) registry.set(root, cb);
	else registry.delete(root);
}

/**
 * Execute a command, replacing the /query range with whatever the
 * command produces. Called from the Svelte popup on Enter/click.
 */
export function executeSlashCommand(command: SlashCommand) {
	if (!currentView) return;
	const slashState = getSlashState(currentView);
	if (!slashState) return;

	const handled = command.execute(currentView, slashState.from, slashState.to);
	if (!handled) {
		// Default: just delete the /query text so the cursor is clean.
		const tr = currentView.state.tr.delete(slashState.from, slashState.to);
		currentView.dispatch(tr);
	}

	currentView.focus();
	isOpen = false;
	callbacksFor()?.onClose();
}

export function closeSlashMenu() {
	isOpen = false;
	callbacksFor()?.onClose();
}

function getCursorCoords(view: EditorView, pos: number): { x: number; y: number } | null {
	try {
		const coords = view.coordsAtPos(pos);
		return { x: coords.left, y: coords.bottom + 4 };
	} catch {
		return null;
	}
}

function getSlashState(view: EditorView): SlashState | null {
	const { state } = view;
	const { selection } = state;
	if (!selection.empty) return null;

	const pos = selection.from;
	const $pos = state.doc.resolve(pos);
	const textBefore = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '\ufffc');

	// Match a / at the start of a line or after whitespace, followed
	// by optional query characters (letters, digits, spaces).
	const match = textBefore.match(/(?:^|\s)\/([a-zA-Z0-9 ]*)$/);
	if (!match) return null;

	const blockStart = pos - $pos.parentOffset;
	// Skip the leading whitespace if the match was anchored on \s.
	const matchStart = match.index! + (match[0].startsWith('/') ? 0 : 1);
	const from = blockStart + matchStart;
	const query = match[1] || '';

	return {
		query,
		from,
		to: pos,
		position: getCursorCoords(view, pos)
	};
}

export const slashCommandPlugin = $prose(() => {
	return new Plugin({
		key: slashKey,
		view(editorView) {
			currentView = editorView;

			return {
				update(view) {
					currentView = view;
					const state = getSlashState(view);

					const wasOpen = isOpen;
					const nowOpen = state !== null;

					if (nowOpen && state) {
						if (!wasOpen) {
							isOpen = true;
							callbacksFor()?.onOpen(state);
						} else {
							callbacksFor()?.onUpdate(state);
						}
					} else if (wasOpen && !nowOpen) {
						isOpen = false;
						callbacksFor()?.onClose();
					}
				},
				destroy() {
					currentView = null;
					isOpen = false;
				}
			};
		}
	});
});

// ---------------------------------------------------------------------------
// Built-in command registry
// ---------------------------------------------------------------------------

/**
 * Helper: replace the /query range with a markdown string and re-parse.
 * Uses `view.dispatch` to insert raw text that Milkdown's markdown
 * parser will convert to the right node type on the next tick.
 */
/**
 * Helper: delete the /query text and convert the current block, keeping
 * whatever was already typed on the line.
 */
function convertBlock(view: EditorView, from: number, to: number, kind: BlockKind): boolean {
	view.dispatch(view.state.tr.delete(from, to));
	turnInto(view, kind);
	return true;
}

/**
 * Helper: replace the /query text with real blocks parsed from markdown
 * (tables, callouts, …). Falls back to inserting the text.
 */
function insertBlocks(
	view: EditorView,
	from: number,
	to: number,
	markdown: string,
	select: 'first' | 'last' = 'last'
): boolean {
	return insertMarkdownBlocks(view, from, to, markdown, select) || replaceWithText(view, from, to, markdown);
}

/** A callout with its body selected, ready to type over (editor/callout.ts). */
function insertCallout(view: EditorView, from: number, to: number, type: string): boolean {
	if (!insertMarkdownBlocks(view, from, to, `> [!${type}]\n> Write here`, 'first')) return replaceWithText(view, from, to, `[!${type}] `);
	selectCalloutBody(view);
	return true;
}

function replaceWithText(
	view: EditorView,
	from: number,
	to: number,
	text: string
): boolean {
	const tr = view.state.tr.replaceWith(from, to, view.state.schema.text(text));
	view.dispatch(tr);
	return true;
}

export const builtInSlashCommands: SlashCommand[] = [
	// --- Basic blocks -------------------------------------------------------
	{
		id: 'heading1',
		label: msg('Heading 1'),
		description: msg('Large heading'),
		icon: 'heading',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'h1')
	},
	{
		id: 'heading2',
		label: msg('Heading 2'),
		description: msg('Medium heading'),
		icon: 'heading',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'h2')
	},
	{
		id: 'heading3',
		label: msg('Heading 3'),
		description: msg('Small heading'),
		icon: 'heading',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'h3')
	},
	{
		id: 'bullet-list',
		label: msg('Bullet list'),
		description: msg('Unordered list item'),
		icon: 'list',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'bullet')
	},
	{
		id: 'numbered-list',
		label: msg('Numbered list'),
		description: msg('Ordered list item'),
		icon: 'list-ordered',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'ordered')
	},
	{
		id: 'checkbox',
		label: msg('Checkbox'),
		description: msg('To-do item'),
		icon: 'check-square',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'task')
	},
	{
		id: 'quote',
		label: msg('Quote'),
		description: msg('Block quote'),
		icon: 'quote',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'quote')
	},
	{
		id: 'divider',
		label: msg('Divider'),
		description: msg('Horizontal rule'),
		icon: 'minus',
		category: msg('Basic'),
		execute: (view, from, to) => insertBlocks(view, from, to, '---\n\n')
	},
	{
		id: 'code-block',
		label: msg('Code block'),
		description: msg('Fenced code block'),
		icon: 'code',
		category: msg('Basic'),
		execute: (view, from, to) => convertBlock(view, from, to, 'code')
	},

	// --- Insert references --------------------------------------------------
	{
		id: 'date',
		label: msg('Date reference'),
		description: msg('Insert //YYYY-MM-DD'),
		icon: 'calendar',
		category: msg('Insert'),
		execute: (view, from, to) => replaceWithText(view, from, to, '//')
	},
	{
		id: 'mention',
		label: msg('Mention person'),
		description: msg('Insert @Name'),
		icon: 'at-sign',
		category: msg('Insert'),
		execute: (view, from, to) => replaceWithText(view, from, to, '@')
	},
	{
		id: 'tag',
		label: msg('Tag'),
		description: msg('Insert #tag'),
		icon: 'hash',
		category: msg('Insert'),
		execute: (view, from, to) => replaceWithText(view, from, to, '#')
	},
	{
		id: 'wikilink',
		label: msg('Link to note'),
		description: msg('Insert [[wikilink]]'),
		icon: 'link',
		category: msg('Insert'),
		execute: (view, from, to) => replaceWithText(view, from, to, '[[')
	},
	{
		id: 'table',
		label: msg('Table'),
		description: msg('Insert a markdown table'),
		icon: 'table',
		category: msg('Insert'),
		execute: (view, from, to) =>
			insertBlocks(
				view,
				from,
				to,
				'| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n',
				'first'
			)
	},

	// --- Insert advanced blocks ---------------------------------------------
	{
		id: 'callout-info',
		label: msg('Info callout'),
		description: msg('Blue information box'),
		icon: 'info',
		category: msg('Insert'),
		execute: (view, from, to) => insertCallout(view, from, to, 'info')
	},
	{
		id: 'callout-warning',
		label: msg('Warning callout'),
		description: msg('Yellow warning box'),
		icon: 'alert-triangle',
		category: msg('Insert'),
		execute: (view, from, to) => insertCallout(view, from, to, 'warning')
	},
	{
		id: 'callout-tip',
		label: msg('Tip callout'),
		description: msg('Green tip box'),
		icon: 'lightbulb',
		category: msg('Insert'),
		execute: (view, from, to) => insertCallout(view, from, to, 'tip')
	},
	{
		id: 'dataview',
		label: msg('Live query'),
		description: msg('Kurumi dataview query block'),
		icon: 'database',
		category: msg('Insert'),
		execute: (view, from, to) =>
			insertBlocks(view, from, to, '```kurumi\ntype:note\nview: list\nlimit: 20\n```\n')
	},

	{
		id: 'highlight',
		label: msg('Highlight'),
		description: msg('Highlighted text; on a selection, ⌘/Ctrl+Shift+H'),
		icon: 'minus',
		category: msg('Basic'),
		execute: (view, from, to) => {
			// Drawn highlighted; the placeholder is selected, to type over.
			replaceWithText(view, from, to, '==highlighted text==');
			view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from + 2, from + 18)));
			view.focus();
			return true;
		}
	},

	{
		id: 'camera',
		label: msg('Take photo'),
		description: msg('Capture a photo with your camera'),
		icon: 'minus',
		category: msg('Insert'),
		execute: (view, from, to) => {
			if (refusedInLinkedNote(view, from, to, NO_FILES)) return true;
			// Delete the /camera text and dispatch a custom event the
			// Editor component listens for to open the camera modal.
			const tr = view.state.tr.delete(from, to);
			view.dispatch(tr);
			view.focus();
			window.dispatchEvent(new CustomEvent('kurumi-open-camera'));
			return true;
		}
	},
	{
		id: 'transcribe',
		label: msg('Transcribe'),
		description: msg('Record what you say and put it here as text'),
		icon: 'minus',
		category: msg('Insert'),
		execute: (view, from, to) => {
			view.dispatch(view.state.tr.delete(from, to));
			view.focus();
			// The editor this was typed in opens the recorder (Editor.svelte listens on its own container).
			view.dom.dispatchEvent(new CustomEvent('kurumi-dictate', { bubbles: true }));
			return true;
		}
	},
	{
		id: 'image',
		label: msg('Image'),
		description: msg('Upload and embed an image (auto-converts to AVIF)'),
		icon: 'minus',
		category: msg('Insert'),
		execute: (view, from, to) => {
			if (refusedInLinkedNote(view, from, to, NO_FILES)) return true;
			// Delete the /image text first
			const tr = view.state.tr.delete(from, to);
			view.dispatch(tr);
			view.focus();

			// Open a file picker for images
			const input = document.createElement('input');
			input.type = 'file';
			input.accept = 'image/*';
			input.onchange = async () => {
				const file = input.files?.[0];
				if (!file) return;
				try {
					const { processAndStoreImage } = await import('$lib/utils/image');
					const result = await processAndStoreImage(file, file.name.replace(/\.[^.]+$/, ''));
					// Insert markdown at current cursor
					const pos = view.state.selection.from;
					const insertTr = view.state.tr.insertText(result.markdown + '\n', pos);
					view.dispatch(insertTr);
					view.focus();
				} catch (err) {
					console.error('Image upload failed:', err);
				}
			};
			input.click();
			return true;
		}
	},

	// --- Tier 2 rich blocks -----------------------------------------------
	{
		id: 'toggle',
		label: msg('Toggle / collapsible'),
		description: msg('Expandable section'),
		icon: 'list',
		category: msg('Insert'),
		execute: (view, from, to) =>
			insertBlocks(
				view,
				from,
				to,
				'<details>\n<summary>Toggle title</summary>\n\n</details>\n',
				'first'
			)
	},
	{
		id: 'memory-embed',
		label: msg('Embed memory'),
		description: msg('Inline preview of another note'),
		icon: 'link',
		category: msg('Insert'),
		execute: (view, from, to) => replaceWithText(view, from, to, '![[')
	},
	{
		id: 'columns-2',
		label: msg('Two columns'),
		description: msg('Side by side blocks'),
		icon: 'columns',
		category: msg('Insert'),
		execute: (view, from, to) => insertBlocks(view, from, to, columnsMarkdown(2), 'first')
	},
	{
		id: 'columns-3',
		label: msg('Three columns'),
		description: msg('Three blocks side by side'),
		icon: 'columns',
		category: msg('Insert'),
		execute: (view, from, to) => insertBlocks(view, from, to, columnsMarkdown(3), 'first')
	},
	{
		id: 'database',
		label: msg('Database'),
		description: msg('A table of notes with properties, inside this note'),
		icon: 'table',
		category: msg('Insert'),
		execute: (view, from, to) => {
			if (refusedInLinkedNote(view, from, to, NOT_IN_LINKED)) return true;
			// A new database in this note's folder, shown here as a ```database block.
			const noteId = view.dom.closest<HTMLElement>('[data-note-id]')?.dataset.noteId;
			const note = noteId ? getMemoryObject(noteId) : undefined;
			const folder = addFolder(note?.title ? `${note.title} database` : 'Untitled database', note?.folderId ?? null);
			const dbView = openFolderAsDatabase(folder.id);
			return insertBlocks(view, from, to, '```database\nview: ' + dbView.id + '\n```\n');
		}
	},
	{
		id: 'math-block',
		label: msg('Math block'),
		description: msg('LaTeX math equation'),
		icon: 'code',
		category: msg('Insert'),
		execute: (view, from, to) => insertBlocks(view, from, to, '$$\nx^2 + y^2 = z^2\n$$\n')
	},
	{
		id: 'math-inline',
		label: msg('Inline math'),
		description: msg('Inline LaTeX expression'),
		icon: 'code',
		category: msg('Insert'),
		execute: (view, from, to) => insertInlineMath(view, from, to, 'E = mc^2') || replaceWithText(view, from, to, '$E = mc^2$')
	}
];
