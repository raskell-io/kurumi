/**
 * Reading records back out of `.kurumi/metadata.json`, which people and
 * coding agents can edit by hand (the format they're told about is
 * `agent-guide.md`, written next to that file).
 *
 * A record from the file is taken as-is where it's valid and filled in with
 * neutral defaults where it isn't complete, so a hand-written one can't put
 * something into the database the app can't display.
 */

import type { GitMetadata } from '$lib/git/convert';
import { canonicalJSON, hashText } from './folder-state';
import type {
	ActionItem,
	DatabaseView,
	Entity,
	Decision,
	DraftProposal,
	Event,
	MeetingSeries,
	Person,
	Project,
	Question,
	Relation,
	ReminderProposal,
	Template
} from '$lib/db/types';
import { ENTITY_TYPES, isKnownKind, type EntityType } from '$lib/graph/model';

export interface MetadataRecords {
	people: Person[];
	events: Event[];
	actionItems: ActionItem[];
	work: {
		projects: Project[];
		decisions: Decision[];
		questions: Question[];
		meetingSeries: MeetingSeries[];
		reminderProposals: ReminderProposal[];
		draftProposals: DraftProposal[];
		templates: Template[];
		databaseViews: DatabaseView[];
		relations: Relation[];
		entities: Entity[];
	};
}

type Raw = Record<string, unknown>;

/** Milliseconds from what a hand-written record may hold (ms, s or ISO). */
function timeOf(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
		return value < 1e11 ? value * 1000 : value;
	}
	if (typeof value === 'string') {
		const parsed = Date.parse(value);
		return Number.isNaN(parsed) ? null : parsed;
	}
	return null;
}

const present = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const orNull = (value: unknown): string | null => (present(value) ? value : null);
const orEmpty = (value: unknown): string => (typeof value === 'string' ? value : '');
const stringList = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
	allowed.includes(value as T) ? (value as T) : fallback;

// One collection: valid records only, with their timestamps as numbers and
// `vaultId` set to the vault the file belongs to.
function readList<T>(
	source: unknown,
	vaultId: string,
	[createdKey, updatedKey]: [string, string],
	build: (raw: Raw) => object | null
): T[] {
	if (!source || typeof source !== 'object') return [];
	const out: T[] = [];
	for (const value of Object.values(source)) {
		if (!value || typeof value !== 'object') continue;
		const raw = value as Raw;
		const updated = timeOf(raw[updatedKey]);
		const fields = present(raw.id) && updated !== null ? build(raw) : null;
		if (!fields) {
			console.warn('Ignoring invalid record in .kurumi/metadata.json:', raw.id ?? raw);
			continue;
		}
		out.push({
			...raw,
			...fields,
			vaultId,
			[createdKey]: timeOf(raw[createdKey]) ?? updated,
			[updatedKey]: updated
		} as T);
	}
	return out;
}

const CREATED_UPDATED: [string, string] = ['createdAt', 'updatedAt'];
const CREATED_MODIFIED: [string, string] = ['created', 'modified'];
const CREATED_ONLY: [string, string] = ['createdAt', 'createdAt'];
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);

/** The records a metadata file holds. */
export function readMetadataRecords(metadata: GitMetadata, fallbackVaultId: string): MetadataRecords {
	const vaultId = metadata.vault?.id || fallbackVaultId;
	const work = (metadata.work ?? {}) as Partial<Record<keyof MetadataRecords['work'], unknown>>;
	return {
		people: readList<Person>(metadata.people, vaultId, CREATED_MODIFIED, (r) => (present(r.name) ? {} : null)),
		events: readList<Event>(metadata.events, vaultId, CREATED_MODIFIED, (r) =>
			isDate(r.date) ? {} : null
		),
		actionItems: readList<ActionItem>(metadata.actionItems, vaultId, CREATED_UPDATED, (r) =>
			present(r.text)
				? {
						memoryObjectId: orNull(r.memoryObjectId),
						assignee: orNull(r.assignee),
						dueDate: orNull(r.dueDate),
						status: oneOf(r.status, ['open', 'in_progress', 'done', 'cancelled'], 'open'),
						confidence: typeof r.confidence === 'number' ? r.confidence : 1,
						recurrence: oneOf(r.recurrence, ['none', 'daily', 'weekly', 'monthly', 'yearly'], 'none')
					}
				: null
		),
		work: {
			projects: readList<Project>(work.projects, vaultId, CREATED_UPDATED, (r) =>
				present(r.name)
					? {
							status: oneOf(r.status, ['active', 'paused', 'done', 'archived'], 'active'),
							owner: orNull(r.owner),
							dueDate: orNull(r.dueDate),
							description: orEmpty(r.description)
						}
					: null
			),
			decisions: readList<Decision>(work.decisions, vaultId, CREATED_UPDATED, (r) =>
				present(r.text)
					? {
							rationale: orEmpty(r.rationale),
							decidedOn: present(r.decidedOn)
								? r.decidedOn
								: new Date(timeOf(r.updatedAt)!).toISOString().slice(0, 10),
							decidedBy: stringList(r.decidedBy),
							memoryId: orNull(r.memoryId),
							projectId: orNull(r.projectId)
						}
					: null
			),
			questions: readList<Question>(work.questions, vaultId, CREATED_UPDATED, (r) =>
				present(r.text)
					? {
							status: oneOf(r.status, ['open', 'answered', 'dropped'], 'open'),
							assignee: orNull(r.assignee),
							answer: orEmpty(r.answer),
							answerMemoryId: orNull(r.answerMemoryId),
							memoryId: orNull(r.memoryId),
							projectId: orNull(r.projectId),
							resolvedAt: timeOf(r.resolvedAt)
						}
					: null
			),
			meetingSeries: readList<MeetingSeries>(work.meetingSeries, vaultId, CREATED_UPDATED, (r) =>
				present(r.name)
					? {
							people: stringList(r.people),
							cadence: oneOf(r.cadence, ['weekly', 'biweekly', 'monthly', 'none'], 'none'),
							projectId: orNull(r.projectId),
							agenda: Array.isArray(r.agenda)
								? r.agenda.filter((a) => present(a?.id) && present(a?.text))
								: []
						}
					: null
			),
			reminderProposals: readList<ReminderProposal>(work.reminderProposals, vaultId, CREATED_ONLY, (r) =>
				present(r.text) && present(r.memoryObjectId) && isDate(r.suggestedDate)
					? {
							reason: orNull(r.reason),
							confidence: typeof r.confidence === 'number' ? r.confidence : 1,
							recurrence: oneOf(r.recurrence, ['none', 'daily', 'weekly', 'monthly', 'yearly'], 'none'),
							status: oneOf(r.status, ['pending', 'approved', 'rejected', 'snoozed'], 'pending'),
							decidedAt: timeOf(r.decidedAt),
							actionItemId: orNull(r.actionItemId)
						}
					: null
			),
			draftProposals: readList<DraftProposal>(work.draftProposals, vaultId, CREATED_ONLY, (r) =>
				present(r.subject) && present(r.memoryObjectId)
					? {
							kind: oneOf(r.kind, ['email', 'calendar-event'], 'email'),
							target: orNull(r.target),
							body: orEmpty(r.body),
							suggestedDate: orNull(r.suggestedDate),
							suggestedTime: orNull(r.suggestedTime),
							confidence: typeof r.confidence === 'number' ? r.confidence : 1,
							status: oneOf(r.status, ['pending', 'used', 'rejected'], 'pending'),
							decidedAt: timeOf(r.decidedAt)
						}
					: null
			),
			templates: readList<Template>(work.templates, vaultId, CREATED_MODIFIED, (r) =>
				present(r.name) && typeof r.content === 'string' ? {} : null
			),
			databaseViews: readList<DatabaseView>(work.databaseViews, vaultId, CREATED_UPDATED, (r) =>
				present(r.name) && present(r.folderId)
					? {
							viewType: oneOf(r.viewType, ['table', 'board', 'calendar', 'gallery', 'list', 'timeline'], 'table'),
							columns: Array.isArray(r.columns)
								? r.columns.filter((c) => present(c?.field)).map((c) => ({ ...c, visible: c.visible !== false }))
								: [{ field: 'title', visible: true }],
							properties: Array.isArray(r.properties)
								? r.properties.filter((p) => present(p?.key) && present(p?.label)).map((p) => ({
										...p,
										type: oneOf(
											p.type,
											['text', 'number', 'date', 'select', 'multiSelect', 'checkbox', 'url', 'person', 'relation', 'rollup', 'formula'],
											'text'
										)
									}))
								: [],
							sortField: orNull(r.sortField),
							sortDirection: oneOf(r.sortDirection, ['asc', 'desc'], 'desc'),
							groupField: orNull(r.groupField),
							filterQuery: orEmpty(r.filterQuery)
						}
					: null
			),
			// A relation an agent writes is a proposal unless it says the person asked for it.
			relations: readList<Relation>(work.relations, vaultId, CREATED_UPDATED, (r) => {
				const end = (value: unknown) => {
					const ref = value as { type?: unknown; id?: unknown } | null;
					return ref && ENTITY_TYPES.includes(ref.type as EntityType) && present(ref.id) ? { type: ref.type as EntityType, id: String(ref.id) } : null;
				};
				const from = end(r.from);
				const to = end(r.to);
				if (!from || !to || !present(r.kind)) return null;
				const kind = isKnownKind(String(r.kind)) ? String(r.kind) : 'other';
				return {
					from,
					to,
					kind,
					...(kind === 'other' && !present(r.label) && r.kind !== 'other' ? { label: String(r.kind) } : {}),
					source: oneOf(r.source, ['user', 'agent', 'extracted', 'import'], 'agent'),
					status: oneOf(r.status, ['confirmed', 'proposed'], 'proposed')
				};
			}),
			entities: readList<Entity>(work.entities, vaultId, CREATED_UPDATED, (r) =>
				present(r.name) && (r.type === 'organization' || r.type === 'topic') ? { description: orEmpty(r.description) } : null
			)
		}
	};
}

type Section = 'people' | 'events' | 'actionItems' | keyof MetadataRecords['work'];

// Every list with its section name, for walking the records generically.
function sections(records: MetadataRecords): [Section, { id: string }[]][] {
	return [
		['people', records.people],
		['events', records.events],
		['actionItems', records.actionItems],
		['projects', records.work.projects],
		['decisions', records.work.decisions],
		['questions', records.work.questions],
		['meetingSeries', records.work.meetingSeries],
		['reminderProposals', records.work.reminderProposals],
		['draftProposals', records.work.draftProposals],
		['templates', records.work.templates],
		['databaseViews', records.work.databaseViews],
		['relations', records.work.relations],
		['entities', records.work.entities]
	];
}

const stampKey = (section: Section) =>
	section === 'people' || section === 'events' || section === 'templates'
		? 'modified'
		: section === 'reminderProposals' || section === 'draftProposals'
			? 'createdAt'
			: 'updatedAt';

function fingerprint(record: object): string {
	return hashText(canonicalJSON(record));
}

/** `<section>:<id>` → fingerprint, to compare a later file against. */
export function recordFingerprints(records: MetadataRecords): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [section, list] of sections(records)) {
		for (const record of list) out[`${section}:${record.id}`] = fingerprint(record);
	}
	return out;
}

// Three-way, field by field: each side's changes survive unless both changed
// the same field.
function mergeFields<T extends object>(base: T, ours: T, theirs: T, theirsIsNewer: boolean): T {
	const out = { ...ours } as unknown as Record<string, unknown>;
	const b = base as unknown as Record<string, unknown>;
	const o = ours as unknown as Record<string, unknown>;
	const t = theirs as unknown as Record<string, unknown>;
	for (const field of new Set([...Object.keys(o), ...Object.keys(t)])) {
		const theirsChanged = canonicalJSON(t[field]) !== canonicalJSON(b[field]);
		const oursChanged = canonicalJSON(o[field]) !== canonicalJSON(b[field]);
		if (theirsChanged && (!oursChanged || theirsIsNewer) && t[field] !== undefined) out[field] = t[field];
	}
	return out as T;
}

export interface ExternalChanges {
	changes: MetadataRecords;
	/** Records marked `"deleted": true` in the file. */
	deletions: { section: Section; id: string }[];
}

/**
 * What a metadata file changes compared with the database, as a three-way
 * merge against `base`, the fingerprints of what we last wrote there:
 *
 * - not in the database, but in base: deleted in the app, stays deleted;
 * - not in the database or base: new from outside;
 * - same as base or the database: nothing happened;
 * - differs, database unchanged since base: edited outside, whatever its
 *   timestamp says (it's bumped so it wins everywhere else too);
 * - differs on both sides: merged field by field; a field both changed goes to
 *   the newer timestamp, the app on a tie.
 *
 * Without a base (first sync after picking a folder) timestamps decide: newer
 * than the local copy, or for an unknown record newer than the last sync.
 */
export function pickExternalChanges(
	incoming: MetadataRecords,
	known: MetadataRecords,
	base: Record<string, string> | undefined,
	since: number | null,
	baseRecords?: MetadataRecords
): ExternalChanges {
	const knownBySection = new Map(sections(known));
	const baseBySection = new Map(baseRecords ? sections(baseRecords) : []);
	const deletions: ExternalChanges['deletions'] = [];

	const pick = <T extends { id: string }>(section: Section, list: T[]): T[] => {
		const key = stampKey(section);
		const stampOf = (record: T) => (record as unknown as Record<string, number>)[key];
		const locals = new Map((knownBySection.get(section) as T[]).map((r) => [r.id, r]));
		const out: T[] = [];
		for (const record of list) {
			const local = locals.get(record.id);
			if ((record as Record<string, unknown>).deleted === true) {
				if (local) deletions.push({ section, id: record.id });
				continue;
			}
			const seen = base?.[`${section}:${record.id}`];
			if (!base) {
				if (local ? stampOf(record) > stampOf(local) : since === null || stampOf(record) > since) out.push(record);
			} else if (!local) {
				if (seen === undefined) out.push(record);
			} else {
				const print = fingerprint(record);
				const localPrint = fingerprint(local);
				if (print === seen || print === localPrint) continue;
				const bumped = Math.max(stampOf(record), stampOf(local) + 1);
				const ancestor = (baseBySection.get(section) as T[] | undefined)?.find((r) => r.id === record.id);
				if (localPrint === seen) {
					out.push({ ...record, [key]: bumped });
				} else if (ancestor) {
					const merged = mergeFields(ancestor, local, record, stampOf(record) > stampOf(local));
					if (fingerprint(merged) !== localPrint) out.push({ ...merged, [key]: bumped });
				} else if (stampOf(record) > stampOf(local)) {
					out.push({ ...record, [key]: bumped });
				}
			}
		}
		return out;
	};

	const changes: MetadataRecords = {
		people: pick('people', incoming.people),
		events: pick('events', incoming.events),
		actionItems: pick('actionItems', incoming.actionItems),
		work: {
			projects: pick('projects', incoming.work.projects),
			decisions: pick('decisions', incoming.work.decisions),
			questions: pick('questions', incoming.work.questions),
			meetingSeries: pick('meetingSeries', incoming.work.meetingSeries),
			reminderProposals: pick('reminderProposals', incoming.work.reminderProposals),
			draftProposals: pick('draftProposals', incoming.work.draftProposals),
			templates: pick('templates', incoming.work.templates),
			databaseViews: pick('databaseViews', incoming.work.databaseViews),
			relations: pick('relations', incoming.work.relations),
			entities: pick('entities', incoming.work.entities)
		}
	};
	return { changes, deletions };
}

export function hasRecords(records: MetadataRecords): boolean {
	return (
		[records.people, records.events, records.actionItems, ...Object.values(records.work)].some(
			(list) => list.length > 0
		)
	);
}
