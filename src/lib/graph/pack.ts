/**
 * A context pack: everything the vault knows about one thing, as one
 * compact Markdown document with its sources. For a person to read
 * before a meeting, and for an AI agent to be handed as context: the
 * same text serves both.
 *
 * It states only what is written down. Every line that comes from a
 * note names the note (`[n3]`), and the list of sources at the end
 * gives each note's title, id and date, so a claim can be checked.
 */

import { findNode, linksOf, type Graph, type GraphInput, type Link, type Node, type NoteLike } from './build.ts';
import { kindOf, type EntityType } from './model.ts';

export interface PackOptions {
	/** How many notes to quote from. */
	notes?: number;
	/** Characters of each note to quote. */
	excerpt?: number;
	/** Today, YYYY-MM-DD, for "overdue". */
	today?: string;
}

export interface Pack {
	markdown: string;
	/** The notes it draws on, in the order they are numbered. */
	sources: { n: number; id: string; title: string; date: string }[];
	found: boolean;
}

const TYPE_NAMES: Record<EntityType, string> = {
	person: 'Person',
	organization: 'Organisation',
	topic: 'Topic',
	project: 'Project',
	note: 'Note',
	decision: 'Decision',
	question: 'Question',
	meeting: 'Recurring meeting'
};

const day = (ms: number | undefined) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
const same = (a: string | null | undefined, b: string) => !!a && a.trim().replace(/^@/, '').toLowerCase() === b.trim().toLowerCase();
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The part of a note that is about the thing: the paragraphs naming it, else its start. */
function excerpt(note: NoteLike, name: string, length: number): string {
	const body = (note.bodyMarkdown ?? '').replace(/^---\n[\s\S]*?\n---\n/, '');
	const paragraphs = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
	const wanted = name.toLowerCase();
	const naming = paragraphs.filter((p) => p.toLowerCase().includes(wanted));
	const text = (naming.length > 0 ? naming : paragraphs).join('\n\n');
	return text.length > length ? `${text.slice(0, length).trimEnd()} …` : text;
}

/** Build the pack for a thing, by type and name (or id). */
export function contextPack(graph: Graph, input: GraphInput, type: EntityType, nameOrId: string, options: PackOptions = {}): Pack {
	const node = findNode(graph, type, nameOrId);
	if (!node) return { markdown: `Nothing in this vault is known as ${TYPE_NAMES[type].toLowerCase()} "${nameOrId}".\n`, sources: [], found: false };

	const maxNotes = options.notes ?? 8;
	const length = options.excerpt ?? 600;
	const today = options.today ?? new Date().toISOString().slice(0, 10);
	const notesById = new Map(input.notes.map((n) => [n.id, n]));
	const sources: Pack['sources'] = [];
	const cite = (noteId: string | null | undefined): string => {
		const note = noteId ? notesById.get(noteId) : undefined;
		if (!note) return '';
		let source = sources.find((s) => s.id === note.id);
		if (!source) sources.push((source = { n: sources.length + 1, id: note.id, title: note.title || 'Untitled', date: day(note.updatedAt ?? note.createdAt) }));
		return ` [n${source.n}]`;
	};

	const lines: string[] = [`# ${node.name}`, '', `${TYPE_NAMES[node.type]}${node.detail ? ` · ${oneLine(node.detail)}` : ''}`];
	const section = (title: string, body: string[]) => {
		if (body.length > 0) lines.push('', `## ${title}`, '', ...body);
	};

	// What the record itself says.
	const facts: string[] = [];
	if (node.type === 'person') {
		const p = input.people.find((x) => x.id === node.id);
		if (p?.email) facts.push(`- Email: ${p.email}`);
		if (p?.phone) facts.push(`- Phone: ${p.phone}`);
	} else if (node.type === 'organization' || node.type === 'topic') {
		const e = input.entities.find((x) => x.id === node.id);
		if (e?.website) facts.push(`- Website: ${e.website}`);
		if (e?.description?.trim()) facts.push('', e.description.trim());
	} else if (node.type === 'project') {
		const p = input.projects.find((x) => x.id === node.id);
		if (p?.owner) facts.push(`- Owner: ${p.owner}`);
		if (p?.dueDate) facts.push(`- Due: ${p.dueDate}`);
		if (p?.description?.trim()) facts.push('', p.description.trim());
	} else if (node.type === 'decision') {
		const d = input.decisions.find((x) => x.id === node.id);
		if (d?.rationale?.trim()) facts.push(`- Why: ${oneLine(d.rationale)}`);
	} else if (node.type === 'question') {
		const q = input.questions.find((x) => x.id === node.id);
		if (q?.answer?.trim()) facts.push(`- Answer: ${oneLine(q.answer)}`);
	}
	if (facts.length > 0) lines.push('', ...facts);

	// How it relates to other things: stored relations and what the records say, grouped by wording.
	const links = linksOf(graph, node.key, { proposed: true });
	const structural = links.filter((l) => l.other.type !== 'note' && l.edge.status === 'confirmed' && !['decision', 'question'].includes(l.other.type));
	const groups = new Map<string, Link[]>();
	for (const link of structural) (groups.get(link.wording) ?? groups.set(link.wording, []).get(link.wording)!).push(link);
	const describe = (other: Node) => `${other.name}${other.type !== node.type ? ` (${TYPE_NAMES[other.type].toLowerCase()})` : ''}${other.detail && other.type === 'person' ? `, ${oneLine(other.detail)}` : ''}`;
	section(
		'Connections',
		[...groups].map(([wording, items]) => {
			const names = [...new Map(items.map((l) => [l.other.key, l])).values()].map((l) => `${describe(l.other)}${l.edge.origin === 'stored' && l.edge.source !== 'user' ? ` (added by ${l.edge.by || l.edge.source})` : ''}${cite(l.edge.via)}`);
			return `- ${wording}: ${names.join('; ')}`;
		})
	);
	const proposed = links.filter((l) => l.edge.status === 'proposed');
	section('Proposed, not confirmed', proposed.map((l) => `- ${l.wording}: ${describe(l.other)} (proposed by ${l.edge.by || l.edge.source})${cite(l.edge.via)}`));

	// To-dos: theirs to do (a person), or in it (a project).
	const projectId = node.type === 'project' ? node.id : null;
	const open = input.actionItems.filter((a) => (a.status ?? 'open') === 'open' || a.status === 'in_progress');
	const todos = open.filter((a) => (node.type === 'person' && same(a.assignee, node.name)) || (projectId && a.projectId === projectId));
	section(
		node.type === 'person' ? 'Open to-dos assigned to them' : 'Open to-dos',
		todos.slice(0, 20).map((a) => `- ${oneLine(a.text)}${a.dueDate ? ` (due ${a.dueDate}${a.dueDate < today ? ', overdue' : ''})` : ''}${a.assignee && node.type !== 'person' ? ` · ${a.assignee}` : ''}${cite(a.memoryObjectId)}`)
	);

	const decisions = links.filter((l) => l.other.type === 'decision').map((l) => input.decisions.find((d) => d.id === l.other.id)).filter((d): d is NonNullable<typeof d> => !!d);
	section(
		'Decisions',
		[...new Map(decisions.map((d) => [d.id, d])).values()]
			.sort((a, b) => (b.decidedOn ?? '').localeCompare(a.decidedOn ?? ''))
			.slice(0, 15)
			.map((d) => `- ${d.decidedOn ? `${d.decidedOn}: ` : ''}${oneLine(d.text)}${d.rationale?.trim() ? ` Why: ${oneLine(d.rationale)}` : ''}${cite(d.memoryId)}`)
	);
	const questions = links.filter((l) => l.other.type === 'question').map((l) => input.questions.find((q) => q.id === l.other.id)).filter((q): q is NonNullable<typeof q> => !!q && (q.status ?? 'open') === 'open');
	section('Open questions', [...new Map(questions.map((q) => [q.id, q])).values()].slice(0, 15).map((q) => `- ${oneLine(q.text)}${q.assignee ? ` (for ${q.assignee})` : ''}${cite(q.memoryId)}`));

	// The notes around it, newest first.
	const noteIds = node.type === 'note' ? [] : [...new Set(links.filter((l) => l.other.type === 'note').map((l) => l.other.id!))];
	const around = noteIds.map((id) => notesById.get(id)).filter((n): n is NoteLike => !!n).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
	if (node.type === 'note') {
		const self = notesById.get(node.id ?? '');
		if (self) section('Text', [excerpt(self, '', Math.max(length, 4000))]);
		const linked = links.filter((l) => l.other.type === 'note');
		section('Linked notes', linked.map((l) => `- ${l.wording}: ${l.other.name}${cite(l.other.id)}`));
	} else if (around.length > 0) {
		const body: string[] = [];
		for (const note of around.slice(0, maxNotes)) {
			body.push(`### ${note.title || 'Untitled'}${cite(note.id)}`, '', excerpt(note, node.name, length), '');
		}
		if (around.length > maxNotes) body.push(`${around.length - maxNotes} more ${around.length - maxNotes === 1 ? 'note mentions' : 'notes mention'} it: ${around.slice(maxNotes, maxNotes + 20).map((n) => `${n.title || 'Untitled'}${cite(n.id)}`).join(', ')}`);
		section(`Notes (${around.length})`, body);
	}

	section('Sources', sources.map((s) => `- [n${s.n}] ${s.title}${s.date ? `, ${s.date}` : ''} (note ${s.id})`));
	return { markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n', sources, found: true };
}

/** A line for a relation's origin: who said so, and when. Untranslated; for tooltips the app words it itself. */
export function provenanceOf(link: Link): string {
	const { edge } = link;
	const who = edge.origin === 'derived' ? (edge.source === 'notes' ? 'read from a note' : 'from the record') : edge.source === 'user' ? 'added by you' : `${edge.status === 'proposed' ? 'proposed' : 'added'} by ${edge.by || edge.source}`;
	return `${kindOf(edge.kind).kind}: ${who}${edge.at ? `, ${day(edge.at)}` : ''}`;
}
