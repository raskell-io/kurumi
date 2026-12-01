import type { Entity, EntityRef, EntityType, Relation, RelationSource } from '../graph/model';
export type { Entity, EntityRef, EntityType, Relation, RelationSource };

import type { VaultKind } from '$lib/linked/types';

export const DEFAULT_VAULT_ID = 'default-vault';

// Compact ID generator - 12 chars of base62 (~71 bits of entropy)
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function generateId(length: number = 12): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let id = '';
	for (let i = 0; i < length; i++) {
		id += BASE62[bytes[i] % 62];
	}
	return id;
}

export interface Vault {
	id: string;
	name: string;
	icon?: string; // id from the built-in icon library ($lib/icons/vault-icons)
	iconImage?: string; // uploaded logo as a small square data: URL; wins over `icon`
	/** Place in the vault menu once the person has arranged them (moveVault); absent: by age, after the arranged ones. */
	order?: number;
	created: number;
	modified: number;
	/** Never stored: 'linked' on the display object of a linked folder ($lib/linked). */
	kind?: VaultKind;
}

/** The memory of one study card (a toggle). The card's text is not here: it is read from the note. */
export interface StudyCardRecord {
	/** The toggle's id (`<details id="…">`). */
	id: string;
	/** The note it was last seen in. */
	noteId: string;
	vaultId: string;
	/** FSRS state as plain JSON (src/lib/study/scheduler.ts). Absent: not studied yet. */
	memory?: Record<string, unknown>;
	/** What the card said when it was last studied, boiled down (`signature`), to notice a changed card. */
	seen: string;
	/** Not studied, by choice. */
	off?: boolean;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

export interface StudyDayRecord {
	id: string;
	date: string;
	reviews: number;
	remembered: number;
	learned: number;
	points: number;
	updatedAt: number;
	[key: string]: unknown;
}

export interface StudySettings {
	/** The share of cards meant to be remembered when they come due, 0.7 to 0.97. */
	retention?: number;
	newPerDay?: number;
	dailyGoal?: number;
	/** Type an answer before seeing the card's. */
	typing?: boolean;
}

/** A practice exam: a PDF whose exercises are studied (src/lib/study/exercises.ts). The file is attached to a note, so it syncs and exports like any attachment. */
export interface Exam {
	id: string;
	/** The PDF, `blob:<id>`. */
	ref: string;
	name: string;
	/** The note that holds the file (and the photos of solutions). */
	noteId: string;
	pages: number;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

/** A region of a page, as shares of the page: x, y, width, height. */
export interface ExercisePart {
	page: number; // 1-based
	rect: [number, number, number, number];
	[key: string]: unknown;
}

export interface Exercise {
	id: string;
	examId: string;
	/** "3", "2b": its number in the exam. */
	label: string;
	/** What kind of exercise it is ("Integrals"). Empty: not sorted yet. */
	type: string;
	/** Where it is in the PDF; more than one part when it runs over a page break. */
	parts: ExercisePart[];
	/** A photo or picture of the solution, `blob:<id>`, once there is one. */
	solutionRef?: string;
	/** FSRS state (src/lib/study/scheduler.ts). Absent: not tried yet. */
	memory?: Record<string, unknown>;
	off?: boolean;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

export interface Folder {
	id: string;
	name: string;
	parentId: string | null; // null = root level
	vaultId: string;
	created: number;
	modified: number;
	deletedAt: number | null; // null = not deleted, timestamp = when moved to trash
}

// Reference objects - first-class entities for people and events
export interface Person {
	id: string;
	name: string; // The @Name reference
	email?: string;
	phone?: string;
	company?: string;
	title?: string;
	customFields?: Record<string, string>;
	vaultId: string;
	created: number;
	modified: number;
}

export interface Event {
	id: string;
	date: string; // The //YYYY-MM-DD reference
	title?: string;
	time?: string;
	duration?: string;
	location?: string;
	attendees?: string[];
	customFields?: Record<string, string>;
	vaultId: string;
	created: number;
	modified: number;
}

export interface Template {
	id: string;
	name: string;
	content: string; // Markdown with {variable} placeholders
	description?: string;
	vaultId: string;
	created: number;
	modified: number;
	[key: string]: unknown; // Automerge compatibility
}

// ---------------------------------------------------------------------------
// Memory model (roadmap §7) — durable knowledge objects beyond simple notes.
// MemoryObject is the unified storage shape: text notes, voice memos, meetings,
// tasks, references, and uploaded files all live here, distinguished by `type`.
// ---------------------------------------------------------------------------

export type MemoryType =
	| 'note'
	| 'voice-memo'
	| 'meeting'
	| 'task'
	| 'reference'
	| 'file'
	| 'canvas';

export type MemorySpace = 'personal' | 'work' | 'shared' | 'archive';

export type ProcessingState =
	| 'pending'
	| 'transcribing'
	| 'summarizing'
	| 'extracting'
	| 'ready'
	| 'failed';

export type CaptureMode =
	| 'voice-memo'
	| 'in-person-meeting'
	| 'remote-meeting-basic'
	| 'remote-meeting-enhanced'
	| 'upload';

/** What extraction can find in a recording or note (the graph's own types are in src/lib/graph/model.ts). */
export type FoundEntityType =
	| 'project'
	| 'person'
	| 'topic'
	| 'place'
	| 'organization'
	| 'source';

export type ActionItemStatus = 'open' | 'in_progress' | 'done' | 'cancelled';

export interface TranscriptSegment {
	start: number; // seconds
	end: number;
	speaker?: string;
	text: string;
}

export interface ControlledLabel {
	class: 'type' | 'domain' | 'entity' | 'workflow';
	value: string;
}

/**
 * Lightweight action item shape used inside MeetingExtras. The full
 * ActionItem entity (with status, confidence, links to Person entities)
 * comes later when there's a real action management UI; for now we just
 * capture the text and any obvious metadata an LLM extracts.
 */
export interface MeetingActionItemDraft {
	text: string;
	assignee: string | null;
	dueDate: string | null;
}

/**
 * Structured output produced by the meeting summarization pipeline.
 * Stored on MemoryObject.meetingExtras when type === 'meeting'.
 */
export interface MeetingExtras {
	captureMode: CaptureMode;
	startedAt: number;
	endedAt: number | null;
	actionItems: MeetingActionItemDraft[];
	unresolvedQuestions: string[];
	followUpSuggestions: string[];
}

export interface MemoryObject {
	id: string;
	type: MemoryType;
	space: MemorySpace;
	parentBucket: string | null; // e.g. "Inbox", "Projects", "Meetings" (spec §6.2 navigation buckets)
	folderId: string | null; // existing nested-folder navigation; deviation from spec to keep folder UX
	title: string;
	rawText: string; // raw captured input; '' for empty
	bodyMarkdown: string; // primary editable markdown body; '' for empty
	rawAudioRef: string | null;
	rawMediaRef: string | null;
	transcript: string | null;
	transcriptSegments: TranscriptSegment[];
	summaryShort: string | null;
	summaryLong: string | null;
	createdAt: number;
	updatedAt: number;
	capturedAt: number;
	sourceDevice: string | null;
	sourceContext: string | null;
	language: string | null;
	tags: string[];
	controlledLabels: ControlledLabel[];
	participants: string[]; // entity ids
	entities: string[]; // entity ids
	projects: string[]; // entity ids
	topics: string[]; // entity ids
	/** Companies and other organisations the note is about (found in recordings, or sorted out of topics by hand). */
	organizations?: string[];
	dates: string[]; // ISO dates referenced
	actionItems: string[]; // ActionItem ids
	decisions: string[];
	relatedMemoryIds: string[];
	visibilityScope: MemorySpace;
	processingState: ProcessingState;
	processingError: string | null;
	confidenceScores: Record<string, number>;
	embeddingRef: string | null;
	meetingExtras: MeetingExtras | null;
	// User-defined properties for database views. Keys match
	// PropertyDefinition.key values from the parent folder's
	// DatabaseView. Values are typed per the definition.
	customProps: Record<string, unknown>;
	vaultId: string;
	deletedAt: number | null;
	// Page icon: an emoji, or an uploaded image as a small data: URL.
	icon?: string;
	// Set when the note is pinned to Favorites; also its sort key there.
	favoritedAt?: number;
	/** The toggles of this note aren't studied (Study page). */
	studyOff?: boolean;
	// Last time the note was starred or unstarred. Starring doesn't bump
	// updatedAt, so git sync merges favorites on this instead.
	favoriteChangedAt?: number;
	// The recurring meeting this note is an instance of.
	seriesId?: string;
	// A living note: rewritten by the assistant as notes on its topic change ($lib/living-notes).
	living?: LivingConfig;
	// Last change to customProps. Property edits merge on this in git sync
	// (like favorites), apart from the markdown.
	propsChangedAt?: number;
}

export interface MeetingMetadata {
	memoryObjectId: string;
	captureMode: CaptureMode;
	startedAt: number;
	endedAt: number | null;
	platform: string | null;
	diarizationEnabled: boolean;
	consentNoticeShown: boolean;
	transcriptStatus: ProcessingState;
	summaryStatus: ProcessingState;
}

export type Recurrence = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface ActionItem {
	id: string;
	// null for manually-created items that aren't sourced from a memory
	memoryObjectId: string | null;
	text: string;
	assignee: string | null; // entity id or freeform
	dueDate: string | null; // ISO date
	status: ActionItemStatus;
	confidence: number; // 0..1
	// Recurrence configuration. 'none' means a one-shot item; any other
	// value means the item rolls over to its next occurrence when
	// completed or when its dueDate passes.
	recurrence: Recurrence;
	// Project it belongs to, when set directly (otherwise it can still be
	// in a project through its source note).
	projectId?: string | null;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown; // Automerge compatibility
}

// --- Work resources (schema v17) -------------------------------------------
//
// Projects tie notes, to-dos, decisions, questions and meetings together.
// Notes link to a project by name (MemoryObject.projects, which entity
// extraction also fills), everything else by projectId.

export type ProjectStatus = 'active' | 'paused' | 'done' | 'archived';

export interface Project {
	id: string;
	name: string;
	status: ProjectStatus;
	owner: string | null;
	dueDate: string | null; // ISO date
	description: string;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown; // Automerge compatibility
}

/** An entry in the decision log. */
export interface Decision {
	id: string;
	text: string;
	rationale: string;
	decidedOn: string; // ISO date
	decidedBy: string[];
	memoryId: string | null; // note/meeting it came from
	projectId: string | null;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

export type QuestionStatus = 'open' | 'answered' | 'dropped';

/** An open question (e.g. left unresolved in a meeting) until answered. */
export interface Question {
	id: string;
	text: string;
	status: QuestionStatus;
	assignee: string | null;
	answer: string;
	answerMemoryId: string | null; // note holding the answer
	memoryId: string | null; // where it was raised
	projectId: string | null;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	resolvedAt: number | null;
	[key: string]: unknown;
}

export type MeetingCadence = 'weekly' | 'biweekly' | 'monthly' | 'none';

export interface AgendaItem {
	id: string;
	text: string;
	addedAt: number;
	meetingId: string | null; // the meeting note it was covered in
}

/** A recurring meeting (e.g. a weekly 1:1) with a running agenda. */
export interface MeetingSeries {
	id: string;
	name: string;
	people: string[];
	cadence: MeetingCadence;
	projectId: string | null;
	agenda: AgendaItem[];
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}

/**
 * Draft proposal — Phase 9 controlled action layer companion to
 * ReminderProposal. Extracted from memories when the LLM spots an
 * obvious follow-up email or calendar invite. Deliberately NOT sent
 * to anything — the user copies the draft into their real mail/
 * calendar client. Aliasing outgoing side-effects behind OAuth would
 * require a much larger scope.
 */
export type DraftStatus = 'pending' | 'used' | 'rejected';
export type DraftKind = 'email' | 'calendar-event';

export interface DraftProposal {
	id: string;
	memoryObjectId: string;
	kind: DraftKind;
	// Who / what is it directed at
	target: string | null; // recipient name, attendee list, etc.
	// For email: subject; for calendar-event: event title
	subject: string;
	// Main body (markdown ok for email, calendar description for events)
	body: string;
	// For calendar-event: suggested ISO date (YYYY-MM-DD) or datetime
	suggestedDate: string | null;
	suggestedTime: string | null; // HH:MM local, optional
	confidence: number;
	status: DraftStatus;
	vaultId: string;
	createdAt: number;
	decidedAt: number | null;
	[key: string]: unknown; // Automerge compatibility
}

/**
 * Reminder proposal — Phase 9 controlled action layer. Produced by
 * `proposeReminders` during memory processing. Lives as a user-review
 * queue: approving turns a proposal into a real ActionItem with a
 * dueDate; rejecting leaves an audit record.
 *
 * Proposals are kept forever even after decision so there's a
 * transparent log of what the assistant suggested and what the user
 * accepted.
 */
export type ReminderStatus = 'pending' | 'approved' | 'rejected' | 'snoozed';

// ---------------------------------------------------------------------------
// Database views — Notion-style structured views over a folder's memories.
// A DatabaseView defines how a folder is rendered as a table/board/calendar.
// Each column maps to either a built-in MemoryObject field or a custom
// property key. Custom properties live in `MemoryObject.customProps`.
// ---------------------------------------------------------------------------

export type PropertyType =
	| 'text'
	| 'number'
	| 'date'
	| 'select'
	| 'multiSelect'
	| 'checkbox'
	| 'url'
	| 'person'
	| 'relation'
	| 'rollup'
	| 'formula';

export type RollupFn =
	| 'count'
	| 'countValues'
	| 'countUnique'
	| 'sum'
	| 'average'
	| 'min'
	| 'max'
	| 'list'
	| 'percentChecked'
	| 'earliest'
	| 'latest';

export interface PropertyDefinition {
	key: string; // unique within the view, used as the key in customProps
	label: string;
	type: PropertyType;
	options?: string[]; // for select / multiSelect: allowed values
	/** relation: the database (folder id) it links to; null for any note. Values are note ids. */
	relationTo?: string | null;
	/** rollup: a value of the related rows (by a relation of this database), summarised. Computed. */
	rollup?: { relation: string; property: string; fn: RollupFn };
	/** formula: an expression ($lib/formula). Computed. */
	formula?: string;
}

export type DatabaseViewType = 'table' | 'board' | 'calendar' | 'gallery' | 'list' | 'timeline';

/** A starting point for new rows: title, body and property values. Shared by a database's views. */
export interface DatabaseTemplate {
	id: string;
	name: string;
	title: string;
	body: string;
	props: Record<string, unknown>;
}

export interface DatabaseColumn {
	// Either a built-in field name (title, type, createdAt, updatedAt,
	// tags, participants, topics, projects, processingState) OR a
	// custom property key prefixed with 'prop:' (e.g. 'prop:priority').
	field: string;
	width?: number; // pixels, optional
	visible: boolean;
}

/** A filter on a database view; rows must pass all of them. */
export interface DatabaseFilter {
	field: string; // 'title' or 'prop:<key>'
	op: 'contains' | 'is' | 'isNot' | 'empty' | 'notEmpty' | 'checked' | 'unchecked' | 'before' | 'after';
	value?: string;
}

/**
 * A view of a database. A database is a folder: its notes are the rows and
 * their `customProps` the cells. Every view of a folder shares one property
 * schema (`properties`, kept equal by setDatabaseProperties).
 */
export interface DatabaseView {
	id: string;
	name: string;
	folderId: string; // the folder whose memories this view renders
	viewType: DatabaseViewType;
	columns: DatabaseColumn[];
	properties: PropertyDefinition[]; // custom property schema
	sortField: string | null;
	sortDirection: 'asc' | 'desc';
	groupField: string | null; // for board view
	filterQuery: string; // search filter operators string, optional
	filters?: DatabaseFilter[];
	dateField?: string | null; // for calendar and timeline views: a 'prop:<key>' of type date
	endDateField?: string | null; // for the timeline: where a row ends (optional)
	templates?: DatabaseTemplate[]; // shared by the folder's views (setDatabaseTemplates)
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown; // Automerge compatibility
}

// ---------------------------------------------------------------------------
// Saved searches — pinned filter queries shown in the sidebar.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Flashcards (a lab) — cards written by hand or by a model. Scheduled by
// FSRS like Study (`fsrs`, set at a card's first review); the fields
// below it are what the list shows, and what SM-2 kept before.
// ---------------------------------------------------------------------------

export interface Flashcard {
	id: string;
	memoryObjectId: string | null; // source note, null for standalone
	question: string;
	answer: string;
	/** The FSRS memory ($lib/study/scheduler); absent until the card is reviewed under FSRS. */
	fsrs?: Record<string, unknown>;
	interval: number; // days until next review
	ease: number; // easiness factor (default 2.5)
	repetitions: number; // successful reviews in a row
	nextReview: string; // ISO YYYY-MM-DD
	lastReviewed: string | null; // ISO YYYY-MM-DD
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown; // Automerge compatibility
}

export interface SavedSearch {
	id: string;
	name: string;
	query: string; // same syntax as search filter operators
	icon?: string; // optional emoji or lucide icon name
	vaultId: string;
	createdAt: number;
	[key: string]: unknown; // Automerge compatibility
}

export interface ReminderProposal {
	id: string;
	memoryObjectId: string; // source memory that triggered the proposal
	text: string; // e.g. "Follow up with Alice about Q4 deck"
	suggestedDate: string; // ISO YYYY-MM-DD, resolved against memory.capturedAt
	reason: string | null; // short quote or rationale for user context
	confidence: number; // 0..1
	// Optional recurrence hint. If set, approving this proposal creates
	// an ActionItem with the matching recurrence so it rolls forward
	// automatically. Defaults to 'none' for legacy proposals.
	recurrence: Recurrence;
	status: ReminderStatus;
	vaultId: string;
	createdAt: number;
	decidedAt: number | null; // when the user approved/rejected
	// ActionItem id created on approval, for round-tripping and to
	// prevent duplicate promotions on retry.
	actionItemId: string | null;
	[key: string]: unknown; // Automerge compatibility
}

export interface FoundEntity {
	id: string;
	type: FoundEntityType;
	canonicalName: string;
	aliases: string[];
	description: string | null;
	links: string[];
	relatedEntityIds: string[];
	vaultId: string;
	createdAt: number;
	updatedAt: number;
}

/**
 * A highlight in a PDF attachment (PdfViewer.svelte). Kept per file (its
 * `blob:` ref), so every note linking the PDF sees the same highlights.
 * Rects are fractions of the page (x, y, width, height), so zoom doesn't
 * matter.
 */
export interface PdfHighlight {
	id: string;
	ref: string;
	page: number; // 1-based
	rects: [number, number, number, number][];
	text: string;
	color: 'yellow' | 'green' | 'blue' | 'pink';
	comment: string;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown; // Automerge compatibility
}

export interface KurumiDocument {
	memoryObjects: Record<string, MemoryObject>;
	folders: Record<string, Folder>;
	vaults: Record<string, Vault>;
	people: Record<string, Person>;
	events: Record<string, Event>;
	templates: Record<string, Template>;
	actionItems: Record<string, ActionItem>;
	reminderProposals: Record<string, ReminderProposal>;
	draftProposals: Record<string, DraftProposal>;
	databaseViews: Record<string, DatabaseView>;
	savedSearches: Record<string, SavedSearch>;
	flashcards: Record<string, Flashcard>;
	projects: Record<string, Project>;
	decisions: Record<string, Decision>;
	questions: Record<string, Question>;
	meetingSeries: Record<string, MeetingSeries>;
	/** Highlights in PDF attachments, by id (added in 0.6; absent before). */
	pdfHighlights?: Record<string, PdfHighlight>;
	// Scheduled agent workflows ($lib/workflows)
	workflows?: Record<string, Workflow>;
	currentVaultId: string;
	version: number;
	/** Sync end-to-end encryption is on (src/lib/sync/crypto.ts). In the
	 * document so every device follows the choice; keys stay per device. */
	syncEncrypted?: boolean;
	/** What is remembered of each studied toggle, by the toggle's id (src/lib/study). Made on first use. */
	studyCards?: Record<string, StudyCardRecord>;
	/** What was studied on each day, per device (`<date>:<device>`), so devices add up instead of overwriting. */
	studyDays?: Record<string, StudyDayRecord>;
	/** Study choices that follow the person to every device. */
	studySettings?: StudySettings;
	/** How things relate: what somebody recorded, between any two records (src/lib/graph). Made on first use. */
	relations?: Record<string, Relation>;
	/** Organisations and topics that have a page of their own (src/lib/graph). */
	entities?: Record<string, Entity>;
	/** Practice exams and their exercises (src/lib/study/exercises.ts). Made on first use. */
	exams?: Record<string, Exam>;
	exercises?: Record<string, Exercise>;
	/** Collections a merge had hidden whose records have been merged back in,
	 * by the id of the operation that made each (store.ts, recoverHiddenRecords). */
	recoveredCollections?: Record<string, boolean>;
	/** Which history this document is. "Optimize vault" starts a fresh one;
	 * sync then adopts the newer history instead of merging the two
	 * (src/lib/db/store.ts, mergeDoc). Absent: the original history. */
	epoch?: { id: string; createdAt: number };
	/** 'plain': long text fields (body, transcript, summary) are stored as
	 * plain strings (Automerge ImmutableString), not character-level text,
	 * so loading is fast. Absent: collaborative text everywhere. */
	textFormat?: 'plain';
	/** Oldest Kurumi that understands this document; older ones refuse it. */
	minAppVersion?: string;
	[key: string]: unknown; // Required for Automerge compatibility
}

export function createDefaultVault(): Vault {
	const now = Date.now();
	return {
		id: DEFAULT_VAULT_ID,
		name: 'Default',
		created: now,
		modified: now
	};
}

export function createVault(name: string, icon?: string, iconImage?: string): Vault {
	const now = Date.now();
	// Automerge rejects `undefined` values, so only set the optional fields
	// when they're present.
	return {
		id: generateId(),
		name,
		...(icon ? { icon } : {}),
		...(iconImage ? { iconImage } : {}),
		created: now,
		modified: now
	};
}

export function createEmptyDocument(): KurumiDocument {
	const defaultVault = createDefaultVault();
	return {
		memoryObjects: {},
		folders: {},
		vaults: { [DEFAULT_VAULT_ID]: defaultVault },
		people: {},
		events: {},
		templates: {},
		actionItems: {},
		reminderProposals: {},
		draftProposals: {},
		databaseViews: {},
		savedSearches: {},
		flashcards: {},
		projects: {},
		decisions: {},
		questions: {},
		meetingSeries: {},
		currentVaultId: DEFAULT_VAULT_ID,
		version: 17
	};
}

export function createMemoryObject(
	options: {
		type?: MemoryType;
		title?: string;
		bodyMarkdown?: string;
		folderId?: string | null;
		vaultId?: string;
		space?: MemorySpace;
	} = {}
): MemoryObject {
	const now = Date.now();
	const space = options.space ?? 'personal';
	return {
		id: generateId(),
		type: options.type ?? 'note',
		space,
		parentBucket: null,
		folderId: options.folderId ?? null,
		title: options.title ?? 'Untitled',
		rawText: '',
		bodyMarkdown: options.bodyMarkdown ?? '',
		rawAudioRef: null,
		rawMediaRef: null,
		transcript: null,
		transcriptSegments: [],
		summaryShort: null,
		summaryLong: null,
		createdAt: now,
		updatedAt: now,
		capturedAt: now,
		sourceDevice: null,
		sourceContext: null,
		language: null,
		tags: [],
		controlledLabels: [],
		participants: [],
		entities: [],
		projects: [],
		topics: [],
		dates: [],
		actionItems: [],
		decisions: [],
		relatedMemoryIds: [],
		visibilityScope: space,
		processingState: 'ready',
		processingError: null,
		confidenceScores: {},
		embeddingRef: null,
		meetingExtras: null,
		customProps: {},
		vaultId: options.vaultId ?? DEFAULT_VAULT_ID,
		deletedAt: null
	};
}

export function createFolder(
	name: string,
	parentId: string | null = null,
	vaultId: string = DEFAULT_VAULT_ID
): Folder {
	const now = Date.now();
	return {
		id: generateId(),
		name,
		parentId,
		vaultId,
		created: now,
		modified: now,
		deletedAt: null
	};
}

export function createPerson(
	name: string,
	vaultId: string = DEFAULT_VAULT_ID,
	fields?: Partial<Omit<Person, 'id' | 'name' | 'vaultId' | 'created' | 'modified'>>
): Person {
	const now = Date.now();
	return {
		id: generateId(),
		name,
		vaultId,
		created: now,
		modified: now,
		...fields
	};
}

export function createEvent(
	date: string,
	vaultId: string = DEFAULT_VAULT_ID,
	fields?: Partial<Omit<Event, 'id' | 'date' | 'vaultId' | 'created' | 'modified'>>
): Event {
	const now = Date.now();
	return {
		id: generateId(),
		date,
		vaultId,
		created: now,
		modified: now,
		...fields
	};
}

export function createTemplate(
	name: string,
	content: string,
	vaultId: string = DEFAULT_VAULT_ID,
	description?: string
): Template {
	const now = Date.now();
	return {
		id: generateId(),
		name,
		content,
		description,
		vaultId,
		created: now,
		modified: now
	};
}

/** A living note's topic and what its last rewrite was made from ($lib/living-notes). */
export interface LivingConfig {
	query: string; // a search query: `tag:falcon`, `person:"Ana Ruiz"`, words
	signature?: string; // the sources at the last rewrite (ids + updatedAt)
	updatedAt?: number; // when it was last rewritten
	sources?: string[]; // note ids that rewrite drew on
	[key: string]: unknown; // Automerge compatibility
}

/** When a workflow runs on its own. Times are local, HH:MM. */
export interface WorkflowSchedule {
	kind: 'manual' | 'daily' | 'weekly' | 'monthly';
	time: string; // 'HH:MM'
	weekday?: number; // weekly: 0 = Sunday … 6 = Saturday
	day?: number; // monthly: 1–31 (clamped to the month's length)
	[key: string]: unknown;
}

export interface WorkflowRun {
	at: number;
	status: 'ok' | 'error';
	noteId: string | null; // the note it wrote
	summary: string; // first words of the result, or the error
	tools: string[]; // tools it used
	[key: string]: unknown;
}

/** A scheduled agent workflow ($lib/workflows): instructions in plain words, run by the agent with read-only tools. */
export interface Workflow {
	id: string;
	name: string;
	instructions: string;
	schedule: WorkflowSchedule;
	output: 'note' | 'none'; // save the result as a note
	notify: boolean; // browser notification when it ran
	enabled: boolean;
	lastRunAt: number | null;
	runs: WorkflowRun[]; // newest first, at most 10
	vaultId: string;
	createdAt: number;
	updatedAt: number;
	[key: string]: unknown;
}
