/**
 * Building the graph from a vault's data, and reading it: what a thing
 * is connected to, and what lies around it. See model.ts.
 */

import { kindOf, type Entity, type EntityRef, type EntityType, type Relation, type RelationSource } from './model.ts';

// What the builder needs of each record. The app's types and the records in a synced folder both fit.
export interface NoteLike {
	id: string;
	title: string;
	bodyMarkdown: string;
	type?: string;
	tags?: string[];
	participants?: string[];
	projects?: string[];
	topics?: string[];
	organizations?: string[];
	seriesId?: string | null;
	updatedAt?: number;
	createdAt?: number;
	deletedAt?: number | null;
	/** Read by the app's own parsers when given; otherwise read here, more simply. */
	people?: string[];
	links?: string[];
}
export interface PersonLike {
	id: string;
	name: string;
	title?: string;
	company?: string;
	email?: string;
	phone?: string;
}
export interface ProjectLike {
	id: string;
	name: string;
	status?: string;
	owner?: string | null;
	dueDate?: string | null;
	description?: string;
}
export interface DecisionLike {
	id: string;
	text: string;
	rationale?: string;
	decidedOn?: string;
	decidedBy?: string[];
	memoryId?: string | null;
	projectId?: string | null;
}
export interface QuestionLike {
	id: string;
	text: string;
	status?: string;
	assignee?: string | null;
	answer?: string;
	memoryId?: string | null;
	projectId?: string | null;
}
export interface MeetingLike {
	id: string;
	name: string;
	people?: string[];
	cadence?: string;
	projectId?: string | null;
}
export interface TodoLike {
	id: string;
	text: string;
	status?: string;
	assignee?: string | null;
	dueDate?: string | null;
	projectId?: string | null;
	memoryObjectId?: string | null;
}

export interface GraphInput {
	notes: NoteLike[];
	people: PersonLike[];
	entities: Entity[];
	projects: ProjectLike[];
	decisions: DecisionLike[];
	questions: QuestionLike[];
	meetings: MeetingLike[];
	actionItems: TodoLike[];
	relations: Relation[];
}

export const emptyInput = (): GraphInput => ({ notes: [], people: [], entities: [], projects: [], decisions: [], questions: [], meetings: [], actionItems: [], relations: [] });

export interface Node {
	key: string;
	type: EntityType;
	/** The record's id. Null for a name that only appears in notes. */
	id: string | null;
	name: string;
	/** A line about it: a person's role, a project's status. */
	detail: string;
}

export interface Edge {
	from: string;
	to: string;
	kind: string;
	label: string;
	/** `stored`: a relation record. `derived`: read off notes and records. */
	origin: 'stored' | 'derived';
	relationId?: string;
	source: RelationSource | 'notes' | 'records';
	by?: string;
	status: 'confirmed' | 'proposed';
	/** The note that says so. */
	via?: string;
	at: number;
}

export interface Graph {
	nodes: Map<string, Node>;
	edges: Edge[];
	/** Edges by the key of either end. */
	around: Map<string, Edge[]>;
}

const NAMED: EntityType[] = ['person', 'organization', 'topic', 'project'];
const norm = (name: string) => name.trim().replace(/^[@#]/, '').replace(/\s+/g, ' ').toLowerCase();

/** A thing's key in the graph. People, organisations, topics and projects go by name (that is how notes refer to them), the rest by id. */
export function nodeKey(type: EntityType, nameOrId: string): string {
	return `${type}:${NAMED.includes(type) ? norm(nameOrId) : nameOrId}`;
}

const WIKILINK = /!?\[\[([^\]\n|#]+)(?:[#|][^\]\n]*)?\]\]/g;

function withoutCode(body: string): string {
	return body.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
}

/** The @names in a text. Known names are matched whole ("@Dana Reyes"); an unknown one is the capitalised words after the @, as the app reads them, or else the one word. */
export function mentionsIn(body: string, known: string[]): string[] {
	const found = new Map<string, string>();
	const text = withoutCode(body);
	const sorted = [...known].sort((a, b) => b.length - a.length);
	for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
		if (at > 0 && /[\w.]/.test(text[at - 1])) continue; // an email address
		const rest = text.slice(at + 1);
		const name = sorted.find((n) => rest.toLowerCase().startsWith(n.toLowerCase()) && !/[\p{L}\p{N}]/u.test(rest[n.length] ?? '')) ?? /^\p{Lu}[\p{L}'-]+(?: \p{Lu}[\p{L}'-]+)*/u.exec(rest)?.[0] ?? /^[\p{L}][\p{L}\p{N}_'-]*/u.exec(rest)?.[0];
		if (name && !found.has(norm(name))) found.set(norm(name), name);
	}
	return [...found.values()];
}

/** Build the graph. `derived: false` leaves out what is read off notes (for a view of stored relations only). */
export function buildGraph(input: GraphInput, options: { derived?: boolean } = {}): Graph {
	const nodes = new Map<string, Node>();
	const edges: Edge[] = [];
	const refKeys = new Map<string, string>(); // `${type}:${record id}` → key

	const node = (type: EntityType, nameOrId: string, name: string, id: string | null = null, detail = ''): Node => {
		const key = nodeKey(type, nameOrId);
		let found = nodes.get(key);
		if (!found) nodes.set(key, (found = { key, type, id, name, detail }));
		else {
			if (id && !found.id) found.id = id;
			if (detail && !found.detail) found.detail = detail;
		}
		if (id) refKeys.set(`${type}:${id}`, key);
		return found;
	};
	const seen = new Set<string>();
	const edge = (from: Node, to: Node, kind: string, extra: Partial<Edge> = {}) => {
		if (from.key === to.key) return;
		const once = `${from.key}|${to.key}|${kind}|${extra.relationId ?? ''}`;
		if (seen.has(once)) return;
		seen.add(once);
		edges.push({ from: from.key, to: to.key, kind, label: '', origin: 'derived', source: 'records', status: 'confirmed', at: 0, ...extra });
	};

	// Records first, so a name in a note finds its record.
	for (const p of input.people) node('person', p.name, p.name, p.id, [p.title, p.company].filter(Boolean).join(' · '));
	for (const e of input.entities) node(e.type, e.name, e.name, e.id, e.description ? e.description.split('\n')[0].slice(0, 120) : '');
	for (const p of input.projects) node('project', p.name, p.name, p.id, p.status ?? '');
	const live = input.notes.filter((n) => !n.deletedAt);
	for (const n of live) node('note', n.id, n.title || 'Untitled', n.id);
	for (const m of input.meetings) node('meeting', m.id, m.name, m.id, m.cadence && m.cadence !== 'none' ? m.cadence : '');
	for (const d of input.decisions) node('decision', d.id, d.text, d.id, d.decidedOn ?? '');
	for (const q of input.questions) node('question', q.id, q.text, q.id, q.status ?? '');

	// What somebody recorded.
	for (const r of input.relations) {
		const from = nodes.get(refKeys.get(`${r.from.type}:${r.from.id}`) ?? '');
		const to = nodes.get(refKeys.get(`${r.to.type}:${r.to.id}`) ?? '');
		if (!from || !to) continue; // one end is gone: the relation waits, should it come back
		edge(from, to, r.kind, { label: r.label ?? '', origin: 'stored', relationId: r.id, source: r.source, by: r.by, status: r.status, via: r.sourceMemoryId ?? undefined, at: r.updatedAt || r.createdAt });
	}

	if (options.derived !== false) {
		const records = { source: 'records' as const };
		for (const p of input.people) if (p.company?.trim()) edge(node('person', p.name, p.name), node('organization', p.company, p.company.trim()), 'works-at', records);
		const projectById = new Map(input.projects.map((p) => [p.id, p]));
		const project = (id: string | null | undefined) => (id && projectById.has(id) ? node('project', projectById.get(id)!.name, projectById.get(id)!.name) : null);
		const noteNode = (id: string | null | undefined) => (id ? nodes.get(nodeKey('note', id)) : undefined);
		for (const p of input.projects) if (p.owner?.trim()) edge(node('person', p.owner, p.owner.trim().replace(/^@/, '')), node('project', p.name, p.name), 'owns', records);
		for (const d of input.decisions) {
			const self = node('decision', d.id, d.text);
			const where = noteNode(d.memoryId);
			if (where) edge(self, where, 'decided-in', { ...records, via: where.id ?? undefined });
			const about = project(d.projectId);
			if (about) edge(self, about, 'decided-in', records);
			for (const who of d.decidedBy ?? []) if (who.trim()) edge(self, node('person', who, who.trim().replace(/^@/, '')), 'decided-by', records);
		}
		for (const q of input.questions) {
			const self = node('question', q.id, q.text);
			const where = noteNode(q.memoryId);
			if (where) edge(self, where, 'raised-in', { ...records, via: where.id ?? undefined });
			const about = project(q.projectId);
			if (about) edge(self, about, 'raised-in', records);
			if (q.assignee?.trim()) edge(self, node('person', q.assignee, q.assignee.trim().replace(/^@/, '')), 'asked-of', records);
		}
		for (const m of input.meetings) {
			const self = node('meeting', m.id, m.name);
			for (const who of m.people ?? []) if (who.trim()) edge(node('person', who, who.trim().replace(/^@/, '')), self, 'attends', records);
			const about = project(m.projectId);
			if (about) edge(self, about, 'meeting-of', records);
		}

		const byTitle = new Map<string, string>();
		for (const n of live) if (n.title && !byTitle.has(norm(n.title))) byTitle.set(norm(n.title), n.id);
		const knownPeople = input.people.map((p) => p.name);
		for (const n of live) {
			const self = nodes.get(nodeKey('note', n.id))!;
			const at = n.updatedAt ?? n.createdAt ?? 0;
			const notes = { source: 'notes' as const, via: n.id, at };
			const body = n.bodyMarkdown ?? '';
			const targets = n.links ?? [...withoutCode(body).matchAll(WIKILINK)].map((m) => byTitle.get(norm(m[1]))).filter((id): id is string => !!id);
			for (const id of targets) {
				const target = nodes.get(nodeKey('note', id));
				if (target) edge(self, target, 'links-to', notes);
			}
			const people = new Map<string, string>();
			for (const name of [...(n.people ?? mentionsIn(body, knownPeople)), ...(n.participants ?? [])]) if (norm(name)) people.set(norm(name), name.trim().replace(/^@/, ''));
			for (const name of people.values()) edge(self, node('person', name, name), 'mentions', notes);
			for (const name of n.projects ?? []) {
				// Only a project that exists: a project name on a note that isn't one is a suggestion, not a fact.
				const found = nodes.get(nodeKey('project', name));
				if (found) edge(self, found, 'about', notes);
			}
			for (const name of n.organizations ?? []) if (norm(name)) edge(self, node('organization', name, name.trim()), 'about', notes);
			for (const name of n.topics ?? []) if (norm(name)) edge(self, node('topic', name, name.trim()), 'about', notes);
			if (n.seriesId) {
				const series = nodes.get(nodeKey('meeting', n.seriesId));
				if (series) edge(self, series, 'meeting-of', notes);
			}
		}
	}

	const around = new Map<string, Edge[]>();
	for (const e of edges) {
		for (const key of [e.from, e.to]) (around.get(key) ?? around.set(key, []).get(key)!).push(e);
	}
	return { nodes, edges, around };
}

/** The key of a stored relation's end, if that record is in the graph. */
export function keyOfRef(graph: Graph, ref: EntityRef): string | null {
	for (const node of graph.nodes.values()) if (node.type === ref.type && node.id === ref.id) return node.key;
	return null;
}

/** Find a thing by type and name (or id, for the types that go by id). */
export function findNode(graph: Graph, type: EntityType, nameOrId: string): Node | null {
	const direct = graph.nodes.get(nodeKey(type, nameOrId));
	if (direct) return direct;
	const wanted = norm(nameOrId);
	for (const node of graph.nodes.values()) if (node.type === type && (node.id === nameOrId || norm(node.name) === wanted)) return node;
	return null;
}

export interface Link {
	edge: Edge;
	other: Node;
	/** This thing is where the relation starts. */
	outward: boolean;
	/** How it reads from this thing, untranslated (the kind's wording), or the person's own word. */
	wording: string;
	custom: boolean;
}

/** Everything one thing is connected to, as read from it. */
export function linksOf(graph: Graph, key: string, options: { stored?: boolean; proposed?: boolean } = {}): Link[] {
	const out: Link[] = [];
	for (const edge of graph.around.get(key) ?? []) {
		if (options.stored && edge.origin !== 'stored') continue;
		if (!options.proposed && edge.status === 'proposed') continue;
		const outward = edge.from === key;
		const other = graph.nodes.get(outward ? edge.to : edge.from);
		if (!other) continue;
		const kind = kindOf(edge.kind);
		const custom = !!edge.label;
		out.push({ edge, other, outward, wording: custom ? edge.label : outward ? kind.out : kind.back, custom });
	}
	return out;
}

/** The things within `depth` steps of one, nearest first, with the edges among them. Notes are leaves: the walk doesn't go on through them unless asked. */
export function neighbourhood(graph: Graph, key: string, depth = 1, options: { limit?: number; throughNotes?: boolean } = {}): { nodes: Node[]; edges: Edge[] } {
	const limit = options.limit ?? 60;
	const start = graph.nodes.get(key);
	if (!start) return { nodes: [], edges: [] };
	const found = new Map<string, Node>([[key, start]]);
	let frontier = [key];
	for (let step = 0; step < depth && found.size < limit; step++) {
		const next: string[] = [];
		for (const at of frontier) {
			if (step > 0 && !options.throughNotes && graph.nodes.get(at)?.type === 'note') continue;
			for (const edge of graph.around.get(at) ?? []) {
				if (edge.status === 'proposed') continue;
				const other = edge.from === at ? edge.to : edge.from;
				if (found.has(other) || found.size >= limit) continue;
				found.set(other, graph.nodes.get(other)!);
				next.push(other);
			}
		}
		frontier = next;
	}
	return { nodes: [...found.values()], edges: graph.edges.filter((e) => e.status !== 'proposed' && found.has(e.from) && found.has(e.to)) };
}
