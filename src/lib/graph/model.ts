/**
 * The graph of a vault: its things (people, organisations, topics,
 * projects, notes, decisions, questions, meetings) and how they relate.
 *
 * Two kinds of relation meet here. Stored ones are records
 * (`doc.relations`): somebody said "Dana reports to Ada" or "Acme is a
 * customer of ours". Derived ones are read off what is already written:
 * a note links to a note, mentions a person, is about a project; a
 * decision was made in a note; a person's profile names their company.
 * Nothing derived is stored, so it can't go stale.
 *
 * This folder is plain TypeScript with relative imports and no browser
 * or Svelte in it, because two programs use it: the app, and the MCP
 * server (`agent/kurumi-mcp.mjs`), which runs in Node on the synced
 * folder and imports these files as they are.
 */

export type EntityType = 'person' | 'organization' | 'topic' | 'project' | 'note' | 'decision' | 'question' | 'meeting';

export const ENTITY_TYPES: EntityType[] = ['person', 'organization', 'topic', 'project', 'note', 'decision', 'question', 'meeting'];

/** One end of a stored relation: a record, by its id. */
export interface EntityRef {
	type: EntityType;
	id: string;
	[key: string]: unknown;
}

/** Who said so. `user`: by hand in the app. `agent`: an AI agent. `extracted`: found in a note or recording. `import`: came with imported data. */
export type RelationSource = 'user' | 'agent' | 'extracted' | 'import';

/** A relation somebody recorded. */
export interface Relation {
	id: string;
	from: EntityRef;
	to: EntityRef;
	kind: string;
	/** The person's own word, for kind `other`. */
	label?: string;
	source: RelationSource;
	/** Which agent or tool, when it wasn't the person. */
	by?: string;
	/** The note it was read from or concluded in. */
	sourceMemoryId?: string | null;
	/** `proposed`: waiting for the person's yes. Only confirmed ones count as facts. */
	status: 'confirmed' | 'proposed';
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

/** An organisation or a topic with a page of its own. */
export interface Entity {
	id: string;
	type: 'organization' | 'topic';
	name: string;
	description: string;
	/** Organisations: their site. */
	website?: string;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

// ------------------------------------------------------------ the vocabulary

// Marks a text for the translation catalog (src/lib/i18n/extract.ts reads the call); the app translates it where it is shown.
const msg = (text: string) => text;

export interface Kind {
	kind: string;
	/** Read from where it starts: "Reports to". */
	out: string;
	/** Read from the other end: "Manages". */
	back: string;
	symmetric: boolean;
	/** The types it can start from and point to. Empty: any. */
	from: EntityType[];
	to: EntityType[];
	/** Not for people to add: read off notes and records. */
	derived?: boolean;
}

const WORK: EntityType[] = ['project', 'topic', 'decision', 'question', 'note'];
const PARTY: EntityType[] = ['person', 'organization'];

/**
 * How things can relate. Small on purpose: a handful of kinds everyone
 * means the same thing by, and `other` with a word of your own for the
 * rest. A kind added here needs no other code.
 */
export const KINDS: Kind[] = [
	{ kind: 'reports-to', out: msg('Reports to'), back: msg('Manages'), symmetric: false, from: ['person'], to: ['person'] },
	{ kind: 'dotted-line', out: msg('Dotted line to'), back: msg('Dotted-line manager of'), symmetric: false, from: ['person'], to: ['person'] },
	{ kind: 'works-with', out: msg('Works with'), back: msg('Works with'), symmetric: true, from: ['person'], to: ['person'] },
	{ kind: 'mentors', out: msg('Mentors'), back: msg('Mentored by'), symmetric: false, from: ['person'], to: ['person'] },
	{ kind: 'assists', out: msg('Assists'), back: msg('Assisted by'), symmetric: false, from: ['person'], to: ['person'] },
	{ kind: 'knows', out: msg('Knows'), back: msg('Knows'), symmetric: true, from: ['person'], to: ['person'] },
	{ kind: 'works-at', out: msg('Works at'), back: msg('Employs'), symmetric: false, from: ['person'], to: ['organization'] },
	{ kind: 'member-of', out: msg('Member of'), back: msg('Has as member'), symmetric: false, from: ['person'], to: ['project', 'organization', 'topic', 'meeting'] },
	{ kind: 'owns', out: msg('Responsible for'), back: msg('In the hands of'), symmetric: false, from: PARTY, to: WORK },
	{ kind: 'customer-of', out: msg('Customer of'), back: msg('Has as customer'), symmetric: false, from: PARTY, to: PARTY },
	{ kind: 'supplier-of', out: msg('Supplier of'), back: msg('Supplied by'), symmetric: false, from: PARTY, to: PARTY },
	{ kind: 'partner-of', out: msg('Partner of'), back: msg('Partner of'), symmetric: true, from: PARTY, to: PARTY },
	{ kind: 'part-of', out: msg('Part of'), back: msg('Includes'), symmetric: false, from: ['organization', 'topic', 'project', 'note', 'decision', 'question'], to: ['organization', 'topic', 'project'] },
	{ kind: 'depends-on', out: msg('Depends on'), back: msg('Needed by'), symmetric: false, from: WORK, to: [...WORK, 'organization', 'person'] },
	{ kind: 'supersedes', out: msg('Replaces'), back: msg('Replaced by'), symmetric: false, from: WORK, to: WORK },
	{ kind: 'related-to', out: msg('Related to'), back: msg('Related to'), symmetric: true, from: [], to: [] },
	{ kind: 'other', out: msg('Other'), back: msg('Other'), symmetric: true, from: [], to: [] },
	// Read off what is written, never stored.
	{ kind: 'links-to', out: msg('Links to'), back: msg('Linked from'), symmetric: false, from: ['note'], to: ['note'], derived: true },
	{ kind: 'mentions', out: msg('Mentions'), back: msg('Mentioned in'), symmetric: false, from: ['note'], to: ['person'], derived: true },
	{ kind: 'about', out: msg('About'), back: msg('Notes'), symmetric: false, from: ['note'], to: ['project', 'organization', 'topic'], derived: true },
	{ kind: 'decided-in', out: msg('Decided in'), back: msg('Decisions'), symmetric: false, from: ['decision'], to: ['note', 'project'], derived: true },
	{ kind: 'decided-by', out: msg('Decided by'), back: msg('Decided'), symmetric: false, from: ['decision'], to: ['person'], derived: true },
	{ kind: 'raised-in', out: msg('Raised in'), back: msg('Questions'), symmetric: false, from: ['question'], to: ['note', 'project'], derived: true },
	{ kind: 'asked-of', out: msg('Asked of'), back: msg('Asked'), symmetric: false, from: ['question'], to: ['person'], derived: true },
	{ kind: 'attends', out: msg('Attends'), back: msg('Attended by'), symmetric: false, from: ['person'], to: ['meeting'], derived: true },
	{ kind: 'meeting-of', out: msg('Meeting of'), back: msg('Meetings'), symmetric: false, from: ['meeting', 'note'], to: ['project', 'meeting'], derived: true }
];

export const kindOf = (kind: string): Kind => KINDS.find((k) => k.kind === kind) ?? KINDS.find((k) => k.kind === 'other')!;
export const isKnownKind = (kind: string) => KINDS.some((k) => k.kind === kind && !k.derived);

/** The kinds a person can add. */
export const STORED_KINDS = KINDS.filter((k) => !k.derived);

/** A way of saying how a thing of one type relates to another, read from that thing. */
export interface Choice {
	id: string;
	kind: string;
	/** The thing being edited is where the relation starts. */
	outward: boolean;
	label: string;
	/** What can be at the other end. Empty: anything. */
	others: EntityType[];
}

/** Every way a thing of this type can be said to relate to something, in the order worth offering. */
export function choicesFor(type: EntityType): Choice[] {
	const out: Choice[] = [];
	const fits = (types: EntityType[]) => types.length === 0 || types.includes(type);
	for (const k of STORED_KINDS) {
		if (fits(k.from)) out.push({ id: k.kind, kind: k.kind, outward: true, label: k.out, others: k.to });
		if (!k.symmetric && fits(k.to)) out.push({ id: `${k.kind}:back`, kind: k.kind, outward: false, label: k.back, others: k.from });
	}
	return out;
}

/** Whether a relation of this kind may run between these types. */
export function kindFits(kind: string, from: EntityType, to: EntityType): boolean {
	const k = kindOf(kind);
	const ok = (types: EntityType[], type: EntityType) => types.length === 0 || types.includes(type);
	return (ok(k.from, from) && ok(k.to, to)) || (k.symmetric && ok(k.from, to) && ok(k.to, from));
}
