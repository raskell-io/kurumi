/**
 * What the agent knows before it is asked anything: a map of the vault
 * (folders, projects, people, tags, what changed lately, what is due) and
 * the note the person is looking at. Built from the vault's own structure,
 * so there is nothing to index and nothing leaves the device until a
 * message is sent. Pure: plain data in, text out, within a budget.
 *
 * The map goes with the first message of a conversation; later messages
 * carry only what is new (the note now open). Nothing sent earlier is
 * rewritten, which keeps the provider's prompt cache and lets a model's
 * reasoning carry over between turns.
 */

import { outline } from './notes';

export interface BriefNote {
	id: string;
	title: string;
	folderId?: string | null;
	tags?: string[];
	updatedAt: number;
	bodyMarkdown?: string;
	type?: string;
}

export interface BriefData {
	vaultName: string;
	notes: BriefNote[];
	folders: { id: string; name: string; parentId?: string | null }[];
	projects: { name: string; status?: string }[];
	people: { name: string; count: number }[];
	tags: { name: string; count: number }[];
	todos: { text: string; status: string; dueDate?: string | null; assignee?: string | null }[];
	openQuestions: number;
	/** Study cards due today and new (src/lib/study), when the vault has any. */
	study?: { due: number; fresh: number; total: number };
	/** Whether notes here can be changed (a linked folder may be read-only). */
	writable: boolean;
	today: string;
}

export interface OpenNote {
	id: string;
	title: string;
	path: string[];
	tags: string[];
	body: string;
	linksTo: string[];
	linkedFrom: string[];
}

export interface BriefPart {
	label: string;
	text: string;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const list = (items: string[], max: number) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));

function folderLines(data: BriefData): string[] {
	const count = new Map<string | null, number>();
	for (const note of data.notes) count.set(note.folderId ?? null, (count.get(note.folderId ?? null) ?? 0) + 1);
	const children = new Map<string | null, BriefData['folders']>();
	for (const folder of data.folders) {
		const key = folder.parentId ?? null;
		children.set(key, [...(children.get(key) ?? []), folder]);
	}
	const total = (id: string): number => (count.get(id) ?? 0) + (children.get(id) ?? []).reduce((sum, f) => sum + total(f.id), 0);
	const lines: string[] = [];
	const walk = (parent: string | null, depth: number) => {
		const here = (children.get(parent) ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
		for (const folder of here) {
			if (lines.length >= 40) return;
			const below = children.get(folder.id)?.length ?? 0;
			lines.push(`${'  '.repeat(depth)}- ${folder.name}/ (${total(folder.id)})${depth >= 2 && below ? ` … ${below} subfolders` : ''}`);
			if (depth < 2) walk(folder.id, depth + 1);
		}
	};
	walk(null, 0);
	const loose = count.get(null) ?? 0;
	if (loose) lines.push(`- (no folder) (${loose})`);
	return lines;
}

/** The vault map, as labelled parts (the pane shows what was sent). */
export function vaultBrief(data: BriefData): BriefPart[] {
	const parts: BriefPart[] = [];
	const notes = data.notes;
	parts.push({
		label: 'Vault',
		text: `Vault "${data.vaultName}": ${notes.length} notes in ${data.folders.length} folders. Today is ${data.today}.${data.writable ? '' : ' This vault is read-only: you can read and search, not change.'}`
	});
	const folders = folderLines(data);
	if (folders.length) parts.push({ label: 'Folders', text: `Folders (notes inside):\n${folders.join('\n')}` });
	const active = data.projects.filter((p) => !p.status || p.status === 'active' || p.status === 'planned');
	if (active.length) parts.push({ label: 'Projects', text: `Projects: ${list(active.map((p) => p.name), 20)}` });
	const people = data.people.slice().sort((a, b) => b.count - a.count);
	if (people.length) parts.push({ label: 'People', text: `People mentioned most: ${list(people.map((p) => p.name), 20)}` });
	const tags = data.tags.slice().sort((a, b) => b.count - a.count);
	if (tags.length) parts.push({ label: 'Tags', text: `Tags used most: ${list(tags.map((t) => `#${t.name}`), 25)}` });
	const recent = notes.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12);
	if (recent.length) {
		parts.push({ label: 'Recent notes', text: `Edited most recently:\n${recent.map((n) => `- ${clip(n.title || 'Untitled', 70)} [${n.id}]`).join('\n')}` });
	}
	const open = data.todos.filter((t) => t.status === 'open' || t.status === 'in_progress');
	const due = open.filter((t) => t.dueDate && t.dueDate.slice(0, 10) <= data.today);
	const now: string[] = [];
	if (open.length) now.push(`${open.length} open to-dos${due.length ? `, ${due.length} due or overdue: ${list(due.map((t) => clip(t.text, 50)), 5)}` : ''}`);
	if (data.openQuestions) now.push(`${data.openQuestions} open questions`);
	if (data.study?.total) now.push(`${data.study.total} study cards (${data.study.due} due, ${data.study.fresh} new)`);
	if (now.length) parts.push({ label: 'Right now', text: `Right now: ${now.join('; ')}.` });
	return parts;
}

/** The note on screen: where it is, how it is laid out, what it connects to, and how it starts. */
export function openNoteBrief(note: OpenNote, excerpt = 1500): BriefPart {
	const headings = outline(note.body);
	const lines = [
		`The user is looking at the note "${note.title || 'Untitled'}" [${note.id}]${note.path.length ? ` in ${note.path.join(' / ')}` : ''}.`,
		note.tags.length ? `Tags: ${note.tags.map((t) => `#${t}`).join(' ')}` : '',
		headings.length ? `Headings: ${list(headings.map((h) => `${'#'.repeat(h.level)} ${h.text}`), 30)}` : '',
		note.linksTo.length ? `Links to: ${list(note.linksTo, 15)}` : '',
		note.linkedFrom.length ? `Linked from: ${list(note.linkedFrom, 15)}` : '',
		`${note.body.split('\n').length} lines. ${note.body.length > excerpt ? `It starts:\n${note.body.slice(0, excerpt)}…\n(read_note has the rest)` : note.body.trim() ? `In full:\n${note.body}` : 'It is empty.'}`
	];
	return { label: 'Open note', text: lines.filter(Boolean).join('\n') };
}

/** Parts as one block of text, cut to a budget (later parts go first). */
export function briefText(parts: BriefPart[], budget = 8000): string {
	const kept = [...parts];
	while (kept.length > 1 && kept.reduce((n, p) => n + p.text.length + 2, 0) > budget) kept.splice(kept.length - 2, 1);
	return kept.map((p) => p.text).join('\n\n');
}
