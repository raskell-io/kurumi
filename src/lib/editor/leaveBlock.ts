/**
 * Getting out of a block with the keyboard. A code block, quote, callout,
 * list or set of columns that is the last thing in a note left no line
 * below it to go to (the trailing-paragraph plugin only acts after an
 * edit, and never knew columns), and inside columns nothing led out at all.
 *
 * - ⌘/Ctrl+Enter anywhere in such a block: continue on a line below it.
 *   Toggles, tables and formula blocks keep their own handling of that key.
 * - ↓ on the last line of the note's last block: the same.
 * - Enter on an empty last line of the last column: leave the columns, as
 *   a second Enter leaves a list or a quote.
 * - A click below the last block puts the cursor on a line below it.
 *
 * The line is only made when the person asks for it, so opening a note
 * changes nothing in it.
 */
import { Plugin, PluginKey, Selection, TextSelection } from '@milkdown/kit/prose/state';
import type { Node as PMNode } from '@milkdown/kit/prose/model';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';

const key = new PluginKey('leave-block');

/** Blocks a cursor can be "inside" with nowhere below to go. */
const CONTAINERS = new Set(['code_block', 'math_block', 'blockquote', 'table', 'columns', 'toggle', 'bullet_list', 'ordered_list']);
/** Blocks that answer ⌘/Ctrl+Enter themselves. */
const OWN_EXIT = new Set(['toggle', 'table', 'math_block']);

const isEmptyParagraph = (node: PMNode | null | undefined) => !!node && node.type.name === 'paragraph' && node.content.size === 0;

/** The top-level block the cursor is in, if it is one to get out of. */
function outerBlock(view: EditorView): { node: PMNode; pos: number } | null {
	const { $from } = view.state.selection;
	if ($from.depth < 1) return null;
	const node = $from.node(1);
	return CONTAINERS.has(node.type.name) ? { node, pos: $from.before(1) } : null;
}

/** Put the cursor on a line right below `at`: the empty one that is there, or a new one. */
function continueBelow(view: EditorView, at: { node: PMNode; pos: number }, remove?: { from: number; to: number }): boolean {
	let tr = view.state.tr;
	let end = at.pos + at.node.nodeSize;
	if (remove) {
		tr = tr.delete(remove.from, remove.to);
		end -= remove.to - remove.from;
	}
	if (!isEmptyParagraph(tr.doc.nodeAt(end))) tr = tr.insert(end, view.state.schema.nodes.paragraph.create());
	view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView());
	return true;
}

function modEnter(view: EditorView): boolean {
	const { $from } = view.state.selection;
	for (let depth = $from.depth; depth >= 1; depth--) {
		if (OWN_EXIT.has($from.node(depth).type.name)) return false;
	}
	const at = outerBlock(view);
	return at ? continueBelow(view, at) : false;
}

function arrowDown(view: EditorView): boolean {
	const { selection, doc } = view.state;
	if (!selection.empty) return false;
	const at = outerBlock(view);
	if (!at || at.pos + at.node.nodeSize !== doc.content.size) return false;
	// Still a line, a cell or a column to go down to inside the block?
	if (!view.endOfTextblock('down')) return false;
	const after = selection.$from.after();
	if (Selection.findFrom(doc.resolve(after), 1, true)) return false;
	return continueBelow(view, at);
}

function enterInLastColumn(view: EditorView): boolean {
	const { selection } = view.state;
	const { $from } = selection;
	if (!selection.empty || !isEmptyParagraph($from.parent) || $from.depth < 3) return false;
	const column = $from.node($from.depth - 1);
	const columns = $from.node($from.depth - 2);
	if (column.type.name !== 'column' || columns.type.name !== 'columns') return false;
	const lastInColumn = $from.index($from.depth - 1) === column.childCount - 1;
	const lastColumn = $from.index($from.depth - 2) === columns.childCount - 1;
	// The only paragraph of a column is where one starts typing, not a way out.
	if (!lastInColumn || !lastColumn || column.childCount < 2) return false;
	const pos = $from.before($from.depth - 2);
	return continueBelow(view, { node: columns, pos }, { from: $from.before(), to: $from.after() });
}

function clickBelow(view: EditorView, event: MouseEvent): boolean {
	const last = view.state.doc.lastChild;
	const lastEl = view.dom.lastElementChild;
	if (!last || !lastEl || !CONTAINERS.has(last.type.name)) return false;
	if (event.clientY <= lastEl.getBoundingClientRect().bottom) return false;
	const pos = view.state.doc.content.size - last.nodeSize;
	return continueBelow(view, { node: last, pos });
}

export const leaveBlockPlugin = $prose(
	() =>
		new Plugin({
			key,
			props: {
				handleKeyDown(view, event) {
					if (event.isComposing) return false;
					if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) return modEnter(view);
					if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) return enterInLastColumn(view);
					if (event.key === 'ArrowDown' && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) return arrowDown(view);
					return false;
				},
				handleClick(view, _pos, event) {
					return clickBelow(view, event);
				}
			}
		})
);
