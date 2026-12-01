import * as Automerge from '@automerge/automerge';
import { buildLinkIndex, extractLinkTargets, type LinkResolver } from '$lib/linked/links';
import {
	closeLinkedVault,
	createLinkedNote,
	getOpenLinkedVaultId,
	isLinkedFolderId,
	isLinkedId,
	isLinkedNoteId,
	linkedFolder,
	linkedFolders,
	linkedLinks,
	linkedNote,
	linkedNoteInfo,
	linkedNotes,
	linkedRevision,
	linkedVaultAsVault,
	linkedVaultId,
	linkedWritable,
	openLinkedVault,
	saveLinkedNote
} from '$lib/linked/backend';
import { capabilitiesFor, NO_CAPTURE, NO_NEW_NOTES, NOT_IN_LINKED, READ_ONLY_NOTE } from '$lib/linked/capabilities';
import { getLinkedVault, isLinkedVaultId, linkedVaultConfigs } from '$lib/linked/config';
import type { VaultCapabilities } from '$lib/linked/types';
import { showNotice } from '$lib/stores/notice';
import {
	fieldsFromTask,
	insertLine,
	parseNoteTasks,
	removeTaskFromBody,
	updateTaskInBody,
	type ParsedTask,
	type TaskChange
} from '$lib/note-tasks';
import { get, set, setMany, del } from 'idb-keyval';
import { writable, derived, type Readable } from 'svelte/store';
import { msg, tr } from '$lib/i18n';
import { deleteBlob, getBlob } from './blob-store';
import { deleteEmbedding, embedMemory } from '$lib/embeddings';
import { inferenceRouter } from '$lib/inference';
import {
	createEmptyDocument,
	createMemoryObject,
	createFolder,
	createVault,
	createDefaultVault,
	createPerson,
	createEvent,
	createTemplate,
	generateId,
	DEFAULT_VAULT_ID,
	type KurumiDocument,
	type MemoryObject,
	type LivingConfig,
	type Workflow,
	type WorkflowRun,
	type Folder,
	type Vault,
	type Person,
	type Event,
	type Template,
	type ActionItem,
	type ActionItemStatus,
	type Recurrence,
	type MeetingActionItemDraft,
	type ReminderProposal,
	type ReminderStatus,
	type DraftProposal,
	type DraftStatus,
	type DraftKind,
	type DatabaseView,
	type DatabaseViewType,
	type PropertyDefinition,
	type PdfHighlight,
	type DatabaseTemplate,
	type DatabaseColumn,
	type SavedSearch,
	type Flashcard,
	type Project,
	type ProjectStatus,
	type Decision,
	type Question,
	type QuestionStatus,
	type MeetingSeries,
	type MeetingCadence,
	type AgendaItem
} from './types';
import type { ExtractedRelation } from '$lib/graph/extract';
import type { Entity, EntityRef, EntityType, Exam, Exercise, Relation, RelationSource, StudyCardRecord, StudyDayRecord, StudySettings } from './types';

const STORAGE_KEY = 'kurumi-doc';
// Changes saved since the snapshot under STORAGE_KEY (see saveDoc).
const CHANGES_KEY = 'kurumi-doc-changes';

// The Automerge document
let doc: Automerge.Doc<KurumiDocument>;

// Internal store for current vault ID (for derived stores to use)
const currentVaultIdStore = writable<string>(DEFAULT_VAULT_ID);

// Which vault this device shows is this device's business. The document has
// a `currentVaultId` too, and it syncs: following it made a device jump to
// whatever vault another device was looking at (a laptop landing in the
// example vault its owner had opened on the phone, with "all notes gone").
// So the choice is kept per device, and the document's is only the
// starting point for a device that hasn't chosen yet.
const DEVICE_VAULT_KEY = 'kurumi-current-vault';
let shownVaultId = DEFAULT_VAULT_ID;
currentVaultIdStore.subscribe((id) => (shownVaultId = id));

function rememberVault(id: string): void {
	try {
		localStorage.setItem(DEVICE_VAULT_KEY, id);
	} catch {
		// No storage (tests, private mode): the document's vault is used at the next start.
	}
}

/**
 * Show the vault this device chose, if the document still has it. Without
 * a choice: at start (`starting`) the document's, which is where a device
 * from before this was kept per device left off; after a merge the one
 * being shown, so that what another device was looking at changes nothing.
 */
function showVaultOf(d: KurumiDocument, starting = false): void {
	let chosen: string | null = null;
	try {
		chosen = localStorage.getItem(DEVICE_VAULT_KEY);
	} catch {
		// see rememberVault
	}
	const has = (id: string | null | undefined): id is string => !!id && !!d.vaults?.[id];
	// The last resort is any vault there is: the default one can be deleted too.
	const id = has(chosen)
		? chosen
		: !starting && has(shownVaultId)
			? shownVaultId
			: has(d.currentVaultId)
				? d.currentVaultId
				: has(DEFAULT_VAULT_ID)
					? DEFAULT_VAULT_ID
					: (Object.keys(d.vaults ?? {})[0] ?? DEFAULT_VAULT_ID);
	if (!chosen || chosen !== id) rememberVault(id);
	currentVaultIdStore.set(id);
}

// Svelte store for reactive updates
const docStore = writable<Automerge.Doc<KurumiDocument> | null>(null);

// ---- Linked folders ($lib/linked) -----------------------------------------
//
// A linked folder is a vault whose notes are files the desktop app reads
// where they lie. They are never in the document. The rule that keeps it so:
// `memoriesView()`, `getCurrentVaultId()` and everything that saves, syncs,
// exports or generates stay document-only; only the readers below that say
// so look at the open linked folder. The `doc…` exports are the
// document-only twins of the stores that do (sync uses those).

// Derived store for the vaults in the document
export const docVaults: Readable<Vault[]> = derived(docStore, ($doc) => {
	if (!$doc || !$doc.vaults) return [];
	return Object.values($doc.vaults).sort(byVaultOrder);
});

/** Vaults as the person arranged them; ones never arranged (new, or from another device) follow by age. */
function byVaultOrder(a: Vault, b: Vault): number {
	const ao = a.order ?? Number.POSITIVE_INFINITY;
	const bo = b.order ?? Number.POSITIVE_INFINITY;
	return ao !== bo ? ao - bo : a.created - b.created;
}

// All vaults of this device: the document's, then its linked folders
export const vaults: Readable<Vault[]> = derived([docVaults, linkedVaultConfigs], ([$vaults, $linked]) =>
	$linked.length ? [...$vaults, ...$linked.map(linkedVaultAsVault)] : $vaults
);

// The Kurumi vault this device shows (not a linked folder), as a readable
// store. This device's own choice comes first: the document's
// `currentVaultId` syncs, and is whatever some device chose last.
export const docCurrentVaultId: Readable<string> = derived(
	[docStore, currentVaultIdStore],
	([$doc, $vaultId]) => {
		return $vaultId || $doc?.currentVaultId || DEFAULT_VAULT_ID;
	}
);

// Current vault ID: the open linked folder on this device, else the document's
export const currentVaultId: Readable<string> = derived(
	[docCurrentVaultId, linkedVaultId],
	([$vaultId, $linked]) => $linked ?? $vaultId
);

// Current vault object
export const currentVault: Readable<Vault | undefined> = derived(
	[docStore, currentVaultId, linkedVaultConfigs],
	([$doc, $vaultId, $linked]) => {
		if (isLinkedVaultId($vaultId)) {
			const config = $linked.find((c) => c.id === $vaultId);
			return config && linkedVaultAsVault(config);
		}
		if (!$doc?.vaults) return undefined;
		return $doc.vaults[$vaultId];
	}
);

/** What the current vault can do (a linked folder: notes only, editable if its settings say so). */
export const currentVaultCaps: Readable<VaultCapabilities> = derived([currentVault, linkedVaultConfigs], ([$vault, $linked]) =>
	capabilitiesFor($vault, $linked.find((c) => c.id === $vault?.id)?.readOnly ?? true)
);

// Derived store for the document's memory objects (sorted by updatedAt desc) - filtered by its current vault, excludes deleted
export const docMemoryObjects: Readable<MemoryObject[]> = derived(
	[docStore, docCurrentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc) return [];
		return Object.values(memoriesOf($doc))
			.filter((m) => m.vaultId === $vaultId && !m.deletedAt)
			.sort((a, b) => b.updatedAt - a.updatedAt);
	}
);

// Memory objects of the current vault (sorted by updatedAt desc): the open linked folder's notes, else the document's
export const memoryObjects: Readable<MemoryObject[]> = derived(
	[docMemoryObjects, linkedVaultId, linkedRevision],
	([$memories, $linked]) => ($linked ? linkedNotes().sort((a, b) => b.updatedAt - a.updatedAt) : $memories)
);

// Derived store for memory objects count
export const memoryObjectsCount: Readable<number> = derived(
	memoryObjects,
	($memoryObjects) => $memoryObjects.length
);

// Derived store for the document's folders (sorted by name) - filtered by its current vault, excludes deleted
export const docFolders: Readable<Folder[]> = derived(
	[docStore, docCurrentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.folders) return [];
		return Object.values($doc.folders)
			.filter((folder) => folder.vaultId === $vaultId && !folder.deletedAt)
			.sort((a, b) => a.name.localeCompare(b.name));
	}
);

// Folders of the current vault (sorted by name): the open linked folder's directories, else the document's
export const folders: Readable<Folder[]> = derived(
	[docFolders, linkedVaultId, linkedRevision],
	([$folders, $linked]) => ($linked ? linkedFolders().sort((a, b) => a.name.localeCompare(b.name)) : $folders)
);

// Derived store for people (sorted by name) - filtered by current vault
const peopleOf = (vaultId: Readable<string>): Readable<Person[]> =>
	derived([docStore, vaultId], ([$doc, $vaultId]) => {
		if (!$doc || !$doc.people) return [];
		return Object.values($doc.people)
			.filter((person) => person.vaultId === $vaultId)
			.sort((a, b) => a.name.localeCompare(b.name));
	});
export const people: Readable<Person[]> = peopleOf(currentVaultId);
/** The same for the document's own current vault (sync). */
export const docPeople: Readable<Person[]> = peopleOf(docCurrentVaultId);

// Derived store for events (sorted by date) - filtered by current vault
const eventsOf = (vaultId: Readable<string>): Readable<Event[]> =>
	derived([docStore, vaultId], ([$doc, $vaultId]) => {
		if (!$doc || !$doc.events) return [];
		return Object.values($doc.events)
			.filter((event) => event.vaultId === $vaultId)
			.sort((a, b) => a.date.localeCompare(b.date));
	});
export const events: Readable<Event[]> = eventsOf(currentVaultId);
/** The same for the document's own current vault (sync). */
export const docEvents: Readable<Event[]> = eventsOf(docCurrentVaultId);

// Derived store for templates (sorted by name) - filtered by current vault
export const templates: Readable<Template[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.templates) return [];
		return Object.values($doc.templates)
			.filter((template) => template.vaultId === $vaultId)
			.sort((a, b) => a.name.localeCompare(b.name));
	}
);

// Derived store for action items in the current vault. Sorted so that
// non-terminal statuses come first (open > in_progress > done/cancelled),
// then by due date ascending (nulls last), then by createdAt descending.
const actionItemsOf = (vaultId: Readable<string>): Readable<ActionItem[]> =>
	derived([docStore, vaultId], ([$doc, $vaultId]) => {
		if (!$doc || !$doc.actionItems) return [];
		const statusOrder: Record<ActionItemStatus, number> = {
			open: 0,
			in_progress: 1,
			done: 2,
			cancelled: 3
		};
		return Object.values($doc.actionItems)
			.filter((item) => item.vaultId === $vaultId)
			.sort((a, b) => {
				const s = statusOrder[a.status] - statusOrder[b.status];
				if (s !== 0) return s;
				// Due date asc, nulls last
				if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
				if (a.dueDate) return -1;
				if (b.dueDate) return 1;
				return b.createdAt - a.createdAt;
			});
	});
export const actionItems: Readable<ActionItem[]> = actionItemsOf(currentVaultId);
/** The same for the document's own current vault (sync). */
export const docActionItems: Readable<ActionItem[]> = actionItemsOf(docCurrentVaultId);

// Derived store for reminder proposals in the current vault. Pending
// first, then sorted by suggestedDate asc. Decided proposals (approved/
// rejected) stay visible as an audit trail but after pending ones.
export const reminderProposals: Readable<ReminderProposal[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.reminderProposals) return [];
		const statusOrder: Record<ReminderStatus, number> = {
			pending: 0,
			snoozed: 1,
			approved: 2,
			rejected: 3
		};
		return Object.values($doc.reminderProposals)
			.filter((p) => p.vaultId === $vaultId)
			.sort((a, b) => {
				const s = statusOrder[a.status] - statusOrder[b.status];
				if (s !== 0) return s;
				if (a.suggestedDate && b.suggestedDate)
					return a.suggestedDate.localeCompare(b.suggestedDate);
				return b.createdAt - a.createdAt;
			});
	}
);

// Derived store for saved searches in the current vault.
export const savedSearches: Readable<SavedSearch[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.savedSearches) return [];
		return Object.values($doc.savedSearches)
			.filter((s) => s.vaultId === $vaultId)
			.sort((a, b) => a.createdAt - b.createdAt);
	}
);

// Derived store for database views in the current vault.
export const databaseViews: Readable<DatabaseView[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.databaseViews) return [];
		return Object.values($doc.databaseViews)
			.filter((v) => v.vaultId === $vaultId)
			.sort((a, b) => a.name.localeCompare(b.name));
	}
);

// Derived store for draft proposals (email / calendar-event).
export const draftProposals: Readable<DraftProposal[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.draftProposals) return [];
		const statusOrder: Record<DraftStatus, number> = {
			pending: 0,
			used: 1,
			rejected: 2
		};
		return Object.values($doc.draftProposals)
			.filter((p) => p.vaultId === $vaultId)
			.sort((a, b) => {
				const s = statusOrder[a.status] - statusOrder[b.status];
				if (s !== 0) return s;
				return b.createdAt - a.createdAt;
			});
	}
);

// All memory objects across all vaults (for cross-vault operations), excludes deleted
export const allMemoryObjects: Readable<MemoryObject[]> = derived(docStore, ($doc) => {
	if (!$doc) return [];
	return Object.values(memoriesOf($doc))
		.filter((m) => !m.deletedAt)
		.sort((a, b) => b.updatedAt - a.updatedAt);
});

// Live (non-deleted) contents of any vault, not just the current one — the
// per-vault derived stores above only ever see the current vault. Used by
// all-vaults export and the local-folder mirror.
export function getVaultContents(vaultId: string): {
	memories: MemoryObject[];
	folders: Folder[];
	people: Person[];
	events: Event[];
	actionItems: ActionItem[];
} {
	const d = doc;
	if (!d) return { memories: [], folders: [], people: [], events: [], actionItems: [] };
	const inVault = <T extends { vaultId: string }>(items: Record<string, T> | undefined) =>
		Object.values(items ?? {}).filter((item) => item.vaultId === vaultId);
	return {
		memories: inVault(memoriesOf(d)).filter((m) => !m.deletedAt),
		folders: inVault(d.folders).filter((f) => !f.deletedAt),
		people: inVault(d.people),
		events: inVault(d.events),
		actionItems: inVault(d.actionItems)
	};
}

/** A vault's records that travel in metadata.json's `work` section. */
export interface WorkRecords {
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
}

export function getVaultWorkRecords(vaultId: string): WorkRecords {
	const inVault = <T extends { vaultId: string }>(items: Record<string, T> | undefined) =>
		Object.values(items ?? {}).filter((item) => item.vaultId === vaultId);
	return {
		projects: inVault(doc?.projects),
		decisions: inVault(doc?.decisions),
		questions: inVault(doc?.questions),
		meetingSeries: inVault(doc?.meetingSeries),
		reminderProposals: inVault(doc?.reminderProposals),
		draftProposals: inVault(doc?.draftProposals),
		templates: inVault(doc?.templates),
		databaseViews: inVault(doc?.databaseViews),
		relations: inVault(doc?.relations as Record<string, Relation> | undefined),
		entities: inVault(doc?.entities as Record<string, Entity> | undefined)
	};
}

/**
 * Take work records from a git pull: each is added if new, or replaces the
 * local copy if it was edited more recently there.
 */
export function applyWorkImport(work: Partial<WorkRecords>): void {
	updateDoc((d) => {
		// Not every kind has `updatedAt`: templates have `modified`, proposals
		// only `createdAt`.
		type Stamped = { id: string; updatedAt?: number; modified?: number; createdAt?: number };
		const stamp = (r: Stamped) => r.updatedAt ?? r.modified ?? r.createdAt ?? 0;
		for (const [key, incoming] of Object.entries(work)) {
			if (!Array.isArray(incoming)) continue;
			const target = ((d as Record<string, unknown>)[key] ??= {}) as Record<string, Stamped>;
			for (const rec of incoming as Stamped[]) {
				if (!rec?.id) continue;
				const local = target[rec.id];
				if (!local || stamp(rec) > stamp(local)) target[rec.id] = deepCopy(rec);
			}
		}
	});
}

/** Remove records by collection and id (a `"deleted": true` from the sync folder). */
export function deleteRecords(items: { section: string; id: string }[]): void {
	updateDoc((d) => {
		for (const { section, id } of items) {
			const target = (d as Record<string, unknown>)[section] as Record<string, unknown> | undefined;
			if (target) delete target[id];
		}
	});
}

/**
 * Called when the document really changed, anywhere in it. A merge or a
 * refresh that brings nothing new doesn't count, so syncing can't trigger
 * itself.
 */
export function subscribeDocChanges(callback: () => void): () => void {
	let heads: string | null = null;
	return docStore.subscribe((current) => {
		if (!current) return;
		const next = Automerge.getHeads(current).join();
		if (heads !== null && next !== heads) callback();
		heads = next;
	});
}

// Trash: deleted memory objects in current vault (sorted by deletedAt, newest first)
export const trashedMemoryObjects: Readable<MemoryObject[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc) return [];
		return Object.values(memoriesOf($doc))
			.filter((m) => m.vaultId === $vaultId && m.deletedAt !== null)
			.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
	}
);

// Trash: deleted folders in current vault (sorted by deletedAt, newest first)
export const trashedFolders: Readable<Folder[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.folders) return [];
		return Object.values($doc.folders)
			.filter((folder) => folder.vaultId === $vaultId && folder.deletedAt !== null)
			.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
	}
);

// Count of items in trash
export const trashCount: Readable<number> = derived(
	[trashedMemoryObjects, trashedFolders],
	([$memories, $folders]) => $memories.length + $folders.length
);

// Initialize the database
/** How the last start went: shown in Settings → Offline & storage. */
export interface LoadStats {
	loadMs: number;
	storedBytes: number;
	chunks: number;
}
let loadStats: LoadStats | null = null;
export const getLoadStats = () => loadStats;

/** Size of what loading has to rebuild: notes and their text, all vaults. */
export function getVaultSizeStats(): { notes: number; textChars: number } {
	let notes = 0;
	let textChars = 0;
	for (const m of Object.values(memoriesView())) {
		notes++;
		textChars += (m.bodyMarkdown?.length ?? 0) + (m.title?.length ?? 0) + (m.transcript?.length ?? 0);
	}
	return { notes, textChars };
}

const BEFORE_OPTIMIZE_KEY = 'kurumi-doc-before-optimize';

/** The stored vault was saved by a newer Kurumi than this one (a reload updates it). */
export const vaultNeedsNewerApp = writable(false);

/**
 * Records brought back since the app started (see `recoverHiddenRecords`):
 * a sync had hidden them. The layout tells the person.
 */
export const recoveredRecords = writable<{ notes: number; other: number } | null>(null);

/** Whether this vault already uses the fast format (see optimizeVault). */
export function isVaultOptimized(): boolean {
	return isPlainFormat(doc);
}

/**
 * "Optimize vault": rebuild the document as a fresh history with long text
 * fields as plain strings, which loads many times faster. Version history
 * before this point is dropped. The old database is kept under
 * BEFORE_OPTIMIZE_KEY (undoOptimizeVault). Synced devices adopt the new
 * history on their next sync (mergeDoc) once they run PLAIN_FORMAT_SINCE
 * or later; older Kurumi versions must be updated first.
 */
export async function optimizeVault(): Promise<{ beforeBytes: number; afterBytes: number }> {
	if (!doc) throw new Error('Database not initialized');
	const before = Automerge.save(doc);
	await set(BEFORE_OPTIMIZE_KEY, before);
	const json = plainJSON(doc);

	let fresh = Automerge.change(Automerge.init<KurumiDocument>(), (d) => {
		const root = d as unknown as Record<string, unknown>;
		for (const [key, value] of Object.entries(json)) {
			if (SCALAR_KEYS.has(key)) {
				if (key !== 'notes' && value !== undefined && value !== null) root[key] = value;
			} else if (value && typeof value === 'object' && !Array.isArray(value)) root[key] = {};
		}
		d.epoch = { id: generateId(16), createdAt: Date.now() };
		d.textFormat = 'plain';
		d.minAppVersion = PLAIN_FORMAT_SINCE;
	});
	// Records in batches: one change with everything can exceed Automerge's limits.
	const records: [string, string, unknown][] = [];
	for (const [key, value] of Object.entries(json)) {
		if (SCALAR_KEYS.has(key) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
		for (const [id, record] of Object.entries(value as Record<string, unknown>)) records.push([key, id, record]);
	}
	for (let i = 0; i < records.length; i += 500) {
		fresh = Automerge.change(fresh, (d) => {
			const root = d as unknown as Record<string, Record<string, unknown>>;
			for (const [key, id, record] of records.slice(i, i + 500)) {
				root[key][id] = key === 'memoryObjects' ? toStored(record as MemoryObject, d) : record;
			}
		});
	}

	doc = fresh;
	docStore.set(doc);
	await saveDoc(); // a fresh snapshot: the new history doesn't descend from the stored one
	return { beforeBytes: before.length, afterBytes: Automerge.save(doc).length };
}

/** Whether a pre-optimize copy exists (undoOptimizeVault can restore it). */
export async function hasPreOptimizeCopy(): Promise<boolean> {
	return !!(await get(BEFORE_OPTIMIZE_KEY));
}

/**
 * Put the database back as it was before optimizing. Edits made since are
 * merged in record by record, so nothing typed afterwards is lost.
 */
export async function undoOptimizeVault(): Promise<void> {
	const saved = await get<Uint8Array>(BEFORE_OPTIMIZE_KEY);
	if (!saved || !doc) throw new Error(tr('No copy from before optimizing on this device'));
	const since = plainJSON(doc);
	doc = mergeRecords(Automerge.load<KurumiDocument>(saved), [since]);
	// The restored history must win over the optimized one everywhere: a
	// fresh epoch, newer than the optimize, in the original text format.
	doc = Automerge.change(doc, (d) => {
		d.epoch = { id: generateId(16), createdAt: Date.now() };
	});
	docStore.set(doc);
	await saveDoc();
	await del(BEFORE_OPTIMIZE_KEY);
}

export async function initDB(): Promise<void> {
	let savedData: Uint8Array | undefined;
	try {
		const loadStart = performance.now();
		savedData = await get<Uint8Array>(STORAGE_KEY);

		if (savedData) {
			doc = Automerge.load<KurumiDocument>(savedData);

			// Apply changes saved incrementally since that snapshot. A chunk
			// that won't load is skipped rather than failing the whole load.
			const chunks = (await get<Uint8Array[]>(CHANGES_KEY)) ?? [];
			for (const chunk of chunks) {
				try {
					doc = Automerge.loadIncremental(doc, chunk);
				} catch (chunkError) {
					console.error('Skipping unreadable saved change chunk:', chunkError);
				}
			}
			savedChunks = chunks;
			persistedHeads = Automerge.getHeads(doc);
			if (!canReadDocument(doc)) vaultNeedsNewerApp.set(true);
			loadStats = {
				loadMs: Math.round(performance.now() - loadStart),
				storedBytes: savedData.length + chunks.reduce((n, c) => n + c.length, 0),
				chunks: chunks.length
			};

			// Legacy docs (v1-v5) stored memories under `notes`. Treat the field as
			// untyped during these older migrations; v5→v6 below relocates it.
			type LegacyDoc = KurumiDocument & {
				notes?: Record<string, LegacyNote>;
			};
			type LegacyNote = {
				id: string;
				title: string;
				content: string;
				tags: string[];
				folderId?: string | null;
				vaultId?: string;
				created: number;
				modified: number;
				deletedAt?: number | null;
			};

			// Migrate: add folders object if missing
			if (!doc.folders) {
				doc = Automerge.change(doc, (d) => {
					d.folders = {};
				});
			}

			// Migrate: add folderId to existing notes if missing
			const legacy0 = doc as LegacyDoc;
			if (legacy0.notes) {
				const needsFolderIdMigration = Object.values(legacy0.notes).some(
					(note) => note.folderId === undefined
				);
				if (needsFolderIdMigration) {
					doc = Automerge.change(doc, (d) => {
						const dl = d as LegacyDoc;
						if (!dl.notes) return;
						for (const note of Object.values(dl.notes)) {
							if (note.folderId === undefined) {
								note.folderId = null;
							}
						}
					});
				}
			}

			// Migrate: add vaults if missing (version 1 -> version 2)
			if (!doc.vaults) {
				doc = Automerge.change(doc, (d) => {
					// Create vaults collection with default vault
					d.vaults = {};
					const defaultVault = createDefaultVault();
					d.vaults[DEFAULT_VAULT_ID] = defaultVault;

					// Set current vault
					d.currentVaultId = DEFAULT_VAULT_ID;

					const dl = d as LegacyDoc;
					if (dl.notes) {
						for (const note of Object.values(dl.notes)) {
							if (note.vaultId === undefined) {
								note.vaultId = DEFAULT_VAULT_ID;
							}
						}
					}

					// Migrate all existing folders to default vault
					for (const folder of Object.values(d.folders)) {
						if (folder.vaultId === undefined) {
							(folder as Folder).vaultId = DEFAULT_VAULT_ID;
						}
					}

					// Update version
					d.version = 2;
				});
				await saveDoc();
			}

			// Migrate: add people and events collections (version 2 -> version 3)
			if (!doc.people || !doc.events) {
				doc = Automerge.change(doc, (d) => {
					if (!d.people) d.people = {};
					if (!d.events) d.events = {};
					d.version = 3;
				});
				await saveDoc();
			}

			// Migrate: add templates collection with starter templates (version 3 -> version 4)
			if (!doc.templates) {
				const now = Date.now();
				const vaultId = doc.currentVaultId || DEFAULT_VAULT_ID;
				doc = Automerge.change(doc, (d) => {
					d.templates = {};

					// Add default starter templates
					const meetingNotesId = generateId();
					d.templates[meetingNotesId] = {
						id: meetingNotesId,
						name: 'Meeting Notes',
						description: 'Template for meeting notes with agenda and to-dos',
						content: `# Meeting: {title}

**Date:** {date}
**Attendees:**

## Agenda
-

## Notes

## To-dos
- [ ] `,
						vaultId,
						created: now,
						modified: now
					};

					const dailyJournalId = generateId();
					d.templates[dailyJournalId] = {
						id: dailyJournalId,
						name: 'Daily Journal',
						description: 'Daily reflection and planning template',
						// No heading of its own: the note's title already says the day.
						content: `## How I'm feeling

## Today's priorities
- [ ]

## Notes

## Gratitude
`,
						vaultId,
						created: now,
						modified: now
					};

					const projectBriefId = generateId();
					d.templates[projectBriefId] = {
						id: projectBriefId,
						name: 'Project Brief',
						description: 'Template for project planning and documentation',
						content: `# {title}

## Overview

## Goals

## Timeline

## Resources

## Notes
`,
						vaultId,
						created: now,
						modified: now
					};

					d.version = 4;
				});
				await saveDoc();
			}

			// Migrate: add deletedAt field to notes and folders (version 4 -> version 5)
			const legacy5 = doc as LegacyDoc;
			const needsDeletedAtMigration =
				(legacy5.notes &&
					Object.values(legacy5.notes).some((note) => note.deletedAt === undefined)) ||
				Object.values(doc.folders).some((folder) => folder.deletedAt === undefined);

			if (needsDeletedAtMigration) {
				doc = Automerge.change(doc, (d) => {
					const dl = d as LegacyDoc;
					if (dl.notes) {
						for (const note of Object.values(dl.notes)) {
							if (note.deletedAt === undefined) {
								note.deletedAt = null;
							}
						}
					}
					for (const folder of Object.values(d.folders)) {
						if (folder.deletedAt === undefined) {
							(folder as Folder).deletedAt = null;
						}
					}
					d.version = 5;
				});
				await saveDoc();
			}

			// Migrate: relocate `notes` -> `memoryObjects` and expand each Note into
			// a full MemoryObject (version 5 -> version 6).
			const legacy6 = doc as LegacyDoc;
			if (!doc.memoryObjects || legacy6.notes) {
				doc = Automerge.change(doc, (d) => {
					const dl = d as LegacyDoc;
					if (!d.memoryObjects) d.memoryObjects = {};
					if (dl.notes) {
						for (const note of Object.values(dl.notes)) {
							if (d.memoryObjects[note.id]) continue;
							d.memoryObjects[note.id] = {
								id: note.id,
								type: 'note',
								space: 'personal',
								parentBucket: null,
								folderId: note.folderId ?? null,
								title: note.title,
								rawText: '',
								bodyMarkdown: note.content ?? '',
								rawAudioRef: null,
								rawMediaRef: null,
								transcript: null,
								transcriptSegments: [],
								summaryShort: null,
								summaryLong: null,
								createdAt: note.created,
								updatedAt: note.modified,
								capturedAt: note.created,
								sourceDevice: null,
								sourceContext: null,
								language: null,
								tags: Array.isArray(note.tags) ? [...note.tags] : [],
								controlledLabels: [],
								participants: [],
								entities: [],
								projects: [],
								topics: [],
								dates: [],
								actionItems: [],
								decisions: [],
								relatedMemoryIds: [],
								visibilityScope: 'personal',
								processingState: 'ready',
								processingError: null,
								confidenceScores: {},
								embeddingRef: null,
								meetingExtras: null,
								customProps: {},
								vaultId: note.vaultId ?? DEFAULT_VAULT_ID,
								deletedAt: note.deletedAt ?? null
							};
						}
						delete dl.notes;
					}
					d.version = 6;
				});
				await saveDoc();
			}

			// Migrate: add processingError field to existing memory objects
			// (version 6 -> version 7). Defaults to null.
			if ((doc.version ?? 0) < 7) {
				doc = Automerge.change(doc, (d) => {
					for (const memory of Object.values(d.memoryObjects)) {
						if ((memory as { processingError?: unknown }).processingError === undefined) {
							(memory as { processingError: string | null }).processingError = null;
						}
					}
					d.version = 7;
				});
				await saveDoc();
			}

			// Migrate: add meetingExtras field for the meeting capture path
			// (version 7 -> version 8). Defaults to null for non-meetings.
			if ((doc.version ?? 0) < 8) {
				doc = Automerge.change(doc, (d) => {
					for (const memory of Object.values(d.memoryObjects)) {
						if ((memory as { meetingExtras?: unknown }).meetingExtras === undefined) {
							(memory as { meetingExtras: null }).meetingExtras = null;
						}
					}
					d.version = 8;
				});
				await saveDoc();
			}

			// Migrate: add top-level actionItems collection (v8 -> v9) so
			// extracted drafts can be promoted to persistent entities with
			// status tracking.
			if ((doc.version ?? 0) < 9) {
				doc = Automerge.change(doc, (d) => {
					if (!d.actionItems) d.actionItems = {};
					d.version = 9;
				});
				await saveDoc();
			}

			// Migrate: add reminderProposals collection (v9 -> v10) for the
			// Phase 9 controlled action layer. Proposals are persisted
			// forever as an audit trail.
			if ((doc.version ?? 0) < 10) {
				doc = Automerge.change(doc, (d) => {
					if (!d.reminderProposals) d.reminderProposals = {};
					d.version = 10;
				});
				await saveDoc();
			}

			// Migrate: add draftProposals collection (v10 -> v11). Same
			// audit-log semantics as reminderProposals.
			if ((doc.version ?? 0) < 11) {
				doc = Automerge.change(doc, (d) => {
					if (!d.draftProposals) d.draftProposals = {};
					d.version = 11;
				});
				await saveDoc();
			}

			// Migrate: add recurrence field to existing action items
			// (v11 -> v12). Defaults to 'none' so legacy items behave
			// identically to before the change.
			if ((doc.version ?? 0) < 12) {
				doc = Automerge.change(doc, (d) => {
					for (const item of Object.values(d.actionItems ?? {})) {
						if ((item as { recurrence?: unknown }).recurrence === undefined) {
							(item as { recurrence: Recurrence }).recurrence = 'none';
						}
					}
					d.version = 12;
				});
				await saveDoc();
			}

			// Migrate: add recurrence field to existing reminder proposals
			// (v12 -> v13). Defaults to 'none' so legacy proposals behave
			// identically to before the change.
			if ((doc.version ?? 0) < 13) {
				doc = Automerge.change(doc, (d) => {
					for (const proposal of Object.values(d.reminderProposals ?? {})) {
						if ((proposal as { recurrence?: unknown }).recurrence === undefined) {
							(proposal as { recurrence: Recurrence }).recurrence = 'none';
						}
					}
					d.version = 13;
				});
				await saveDoc();
			}

			// Migrate: add databaseViews collection + customProps on
			// existing memories (v13 -> v14).
			if ((doc.version ?? 0) < 14) {
				doc = Automerge.change(doc, (d) => {
					if (!d.databaseViews) d.databaseViews = {};
					for (const memory of Object.values(d.memoryObjects)) {
						if ((memory as { customProps?: unknown }).customProps === undefined) {
							(memory as { customProps: Record<string, unknown> }).customProps = {};
						}
					}
					d.version = 14;
				});
				await saveDoc();
			}

			// Migrate: add savedSearches collection (v14 -> v15).
			if ((doc.version ?? 0) < 15) {
				doc = Automerge.change(doc, (d) => {
					if (!d.savedSearches) d.savedSearches = {};
					d.version = 15;
				});
				await saveDoc();
			}

			// Migrate: add flashcards collection (v15 -> v16).
			if ((doc.version ?? 0) < 16) {
				doc = Automerge.change(doc, (d) => {
					if (!d.flashcards) d.flashcards = {};
					d.version = 16;
				});
				await saveDoc();
			}

			// Migrate: work resources (v16 -> v17). Projects aren't created from
			// existing note project names (the Projects page suggests them);
			// meetings' extracted decisions and unresolved questions are
			// backfilled into the logs below, after the doc is live.
			let backfillMeetingRecords = false;
			if ((doc.version ?? 0) < 17) {
				doc = Automerge.change(doc, (d) => {
					if (!d.projects) d.projects = {};
					if (!d.decisions) d.decisions = {};
					if (!d.questions) d.questions = {};
					if (!d.meetingSeries) d.meetingSeries = {};
					d.version = 17;
				});
				backfillMeetingRecords = true;
				await saveDoc();
			}
			if (backfillMeetingRecords) {
				for (const m of Object.values(memoriesView())) {
					if (m.deletedAt) continue;
					if ((m.decisions?.length ?? 0) > 0 || (m.meetingExtras?.unresolvedQuestions?.length ?? 0) > 0) {
						promoteMeetingRecords(m.id);
					}
				}
			}

			// Notes an earlier sync hid (two copies that never synced, merged
			// by a version that could lose one side): bring them back.
			const recovered = recoverHiddenRecords(doc, [], true);
			if (recovered !== doc) {
				doc = recovered;
				await saveDoc();
			}

			// Update internal vault ID store
			showVaultOf(doc, true);
		} else {
			doc = Automerge.from<KurumiDocument>(createEmptyDocument());
			currentVaultIdStore.set(DEFAULT_VAULT_ID);
			await saveDoc();
		}

		docStore.set(doc);

		// A copy of today's notes, once a day, kept on this device: something
		// to go back to whatever happens to sync (snapshots.ts). After the
		// start, not during it.
		setTimeout(() => void import('./snapshots').then((m) => m.takeDailySnapshot()).catch((err) => console.warn('Daily snapshot failed:', err)), 8_000);

		// Fold the chunks just loaded into a snapshot soon after start.
		// Compaction otherwise only follows an edit plus 20s idle, so a
		// capture-and-close habit let chunks pile up and slowed every load.
		scheduleCompaction(3_000);

		// Auto-cleanup old trash items (>30 days)
		const cleanedUp = cleanupOldTrashInternal();
		if (cleanedUp > 0) {
			console.log(`Auto-cleaned ${cleanedUp} items from trash`);
		}

		// Roll any overdue recurring action items forward so the user
		// sees the next occurrence waiting instead of a stale past date.
		rolloverRecurringActionItems();

		// Checkbox lines in notes are to-dos too ($lib/note-tasks).
		startNoteTaskSync();
	} catch (error) {
		console.error('Failed to initialize database:', error);
		// Keep the unreadable data before starting fresh, so it can still be
		// recovered by hand instead of being overwritten.
		if (savedData) {
			try {
				await set(`kurumi-doc-unreadable-${Date.now()}`, savedData);
			} catch {
				// Best effort.
			}
		}
		// Start fresh if there's a corruption
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		currentVaultIdStore.set(DEFAULT_VAULT_ID);
		docStore.set(doc);
		await saveDoc();
	}
}

// Internal cleanup function that returns count without triggering store update during init
function cleanupOldTrashInternal(): number {
	const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
	let deletedCount = 0;

	const memoryIdsToDelete: string[] = [];
	const foldersToDelete: string[] = [];

	// Collect items to delete
	for (const m of Object.values(memoriesView())) {
		if (m.deletedAt && m.deletedAt < thirtyDaysAgo) {
			memoryIdsToDelete.push(m.id);
			deleteBlobsForMemory(m);
		}
	}
	for (const folder of Object.values(doc.folders)) {
		if (folder.deletedAt && folder.deletedAt < thirtyDaysAgo) {
			foldersToDelete.push(folder.id);
		}
	}

	if (memoryIdsToDelete.length > 0 || foldersToDelete.length > 0) {
		doc = Automerge.change(doc, (d) => {
			for (const id of memoryIdsToDelete) {
				delete d.memoryObjects[id];
				deletedCount++;
			}
			for (const id of foldersToDelete) {
				delete d.folders[id];
				deletedCount++;
			}
		});
		saveDoc();
	}

	return deletedCount;
}

// Save document to IndexedDB
// Persistence. A full Automerge.save() of a large vault takes ~100ms on
// the main thread, too slow for every autosave. So the stored form is a
// snapshot (STORAGE_KEY) plus the changes made since (CHANGES_KEY), each
// save appending only what's new. When idle, or once enough chunks pile
// up, the chunks are folded into a fresh snapshot.
//
// Saves are coalesced: changes made in the same tick, or while a write is
// in flight, go out in one more write. The returned promise resolves once
// a write that includes the state at call time has finished.
let saving: Promise<void> | null = null;
let saveDirty = false;
// Heads of the state that's in IndexedDB, and the chunks stored after it.
let persistedHeads: Automerge.Heads | null = null;
let savedChunks: Uint8Array[] = [];
let compactTimer: ReturnType<typeof setTimeout> | undefined;
const MAX_CHUNKS = 200;
const COMPACT_AFTER_IDLE_MS = 20_000;

async function writeSnapshot(current: Automerge.Doc<KurumiDocument>): Promise<void> {
	// One transaction, so the snapshot and the chunk list never disagree.
	await setMany([
		[STORAGE_KEY, Automerge.save(current)],
		[CHANGES_KEY, []]
	]);
	savedChunks = [];
}

async function writeDocLoop(): Promise<void> {
	// Let synchronous bursts (imports, bulk edits) finish first.
	await Promise.resolve();
	while (saveDirty) {
		saveDirty = false;
		const current = doc;
		// Append only if this doc descends from what's stored. A doc that
		// was replaced (restore, adopt-remote, reset) gets a fresh snapshot;
		// appending its changes would merge the old data back in on load.
		if (persistedHeads && savedChunks.length < MAX_CHUNKS && Automerge.hasHeads(current, persistedHeads)) {
			const chunk = Automerge.saveSince(current, persistedHeads);
			if (chunk.length > 0) {
				const next = [...savedChunks, chunk];
				await set(CHANGES_KEY, next);
				savedChunks = next;
			}
		} else {
			await writeSnapshot(current);
		}
		persistedHeads = Automerge.getHeads(current);
	}
	scheduleCompaction();
}

function scheduleCompaction(delay = COMPACT_AFTER_IDLE_MS): void {
	clearTimeout(compactTimer);
	if (savedChunks.length === 0) return;
	compactTimer = setTimeout(() => {
		const run = () => {
			// Fold chunks into a snapshot, unless a save is running (it will
			// reschedule this when it's done).
			if (saving || savedChunks.length === 0) return;
			// Heads of exactly what the snapshot contains; changes made while
			// it's being written are saved by the next write.
			const snapshot = doc;
			saving = writeSnapshot(snapshot)
				.then(() => {
					persistedHeads = Automerge.getHeads(snapshot);
				})
				.finally(() => {
					saving = null;
				});
		};
		if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 10_000 });
		else run();
	}, delay);
}

/**
 * Resolves once every change made so far is in IndexedDB: for anything about
 * to reload or leave the page (the browser tests use it instead of guessing
 * how long a save takes).
 */
export function whenSaved(): Promise<void> {
	if (!saving) return saveDirty ? saveDoc() : Promise.resolve();
	return saving.then(() => (saveDirty ? saveDoc() : undefined));
}

function saveDoc(): Promise<void> {
	saveDirty = true;
	if (!saving) {
		saving = writeDocLoop().finally(() => {
			saving = null;
		});
	}
	// If what's in flight was a compaction (or started before this change),
	// follow up with a save that includes it.
	return saving.then(() => (saveDirty ? saveDoc() : undefined));
}

// ============ Text format and history epochs (Phase 2) ============
//
// "Optimize vault" (optimizeVault) rebuilds the document with a fresh
// history and long text fields as plain strings (Automerge
// ImmutableString) instead of character-level text: loading costs
// ~0.65 s per million characters as text, a fraction of that as plain
// strings. The trade: two devices editing the *same* note body at the
// same moment no longer merge character by character; the later save
// wins (Automerge keeps the other as a conflict value).
//
// Reading: ImmutableString values come back as objects, so everything
// outside a change callback reads memories through memoriesOf() /
// memoriesView(), which return them with plain JS strings (cached per
// memory object, so unchanged notes keep their identity). Writing:
// toStored() / setMemoryText() / storedText() turn strings into
// ImmutableStrings when the document is in the plain format.

/** Long text fields that are plain strings in optimized vaults. */
const PLAIN_FIELDS = ['bodyMarkdown', 'transcript', 'summaryLong', 'rawText'] as const;
type PlainField = (typeof PLAIN_FIELDS)[number];
const isPlainField = (field: string): field is PlainField => (PLAIN_FIELDS as readonly string[]).includes(field);

/** A stored text value as a JS string (ImmutableString, text or nothing). */
export function plainText(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof Automerge.ImmutableString) return value.toString();
	return value == null ? '' : String(value);
}

function isPlainFormat(d: { textFormat?: unknown } | null | undefined): boolean {
	return d?.textFormat === 'plain';
}

/** The value to store for a long text field: an ImmutableString in plain-format documents. */
function storedText<T extends string | null | undefined>(d: KurumiDocument, value: T): T | Automerge.ImmutableString {
	return typeof value === 'string' && isPlainFormat(d) ? new Automerge.ImmutableString(value) : value;
}

/** A memory as it goes into the document. */
function toStored<T extends Partial<MemoryObject>>(m: T, d: KurumiDocument): T {
	if (!isPlainFormat(d)) return m;
	const out: Record<string, unknown> = { ...m };
	for (const field of PLAIN_FIELDS) if (typeof out[field] === 'string') out[field] = new Automerge.ImmutableString(out[field] as string);
	return out as T;
}

const memoryReads = new WeakMap<object, MemoryObject>();
/** A memory with its long text fields as JS strings. */
function readMemory(m: MemoryObject): MemoryObject {
	const raw = m as unknown as Record<string, unknown>;
	if (!PLAIN_FIELDS.some((f) => raw[f] instanceof Automerge.ImmutableString)) return m;
	let read = memoryReads.get(m);
	if (!read) {
		const copy: Record<string, unknown> = { ...raw };
		for (const f of PLAIN_FIELDS) if (raw[f] instanceof Automerge.ImmutableString) copy[f] = plainText(raw[f]);
		read = copy as unknown as MemoryObject;
		memoryReads.set(m, read);
	}
	return read;
}

const recordReads = new WeakMap<object, Record<string, MemoryObject>>();
/** A document's memories, readable as plain JS (see readMemory). */
function memoriesOf(d: KurumiDocument | null | undefined): Record<string, MemoryObject> {
	const source = d?.memoryObjects;
	if (!source) return {};
	if (!isPlainFormat(d)) return source;
	let read = recordReads.get(source);
	if (!read) {
		read = {};
		for (const [id, m] of Object.entries(source)) read[id] = readMemory(m);
		recordReads.set(source, read);
	}
	return read;
}
const memoriesView = () => memoriesOf(doc);

/** This app's version, compared with a document's minAppVersion. */
const APP_SEMVER = __KURUMI_SEMVER__;
/** The first version that reads plain-format documents and history epochs. */
const PLAIN_FORMAT_SINCE = '0.4.0';

function semverAtLeast(version: string, minimum: string): boolean {
	const a = version.split('.').map((n) => parseInt(n, 10) || 0);
	const b = minimum.split('.').map((n) => parseInt(n, 10) || 0);
	for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	return true;
}

/** Whether this app can read a document (its minAppVersion isn't newer than us). */
export function canReadDocument(d: { minAppVersion?: unknown } | null | undefined): boolean {
	return typeof d?.minAppVersion !== 'string' || semverAtLeast(APP_SEMVER, d.minAppVersion);
}

export class NewerVaultError extends Error {
	constructor() {
		// Compared by sync (`=== new NewerVaultError().message`): English here, translated where shown.
		super(msg('A device saved this vault with a newer Kurumi. Reload this device to update it, then sync again.'));
		this.name = 'NewerVaultError';
	}
}

/**
 * Set a note's text field by diff (Automerge.updateText), so a save stores
 * the edit instead of a full new copy of the text. Assigning a string
 * replaces the whole collaborative text: with autosave every pause in
 * typing added the note again to the history, growing the vault (and its
 * load time) without bound.
 */
type MemoryTextField = 'title' | 'bodyMarkdown' | 'rawText' | 'summaryLong' | 'transcript';
function setMemoryText(d: KurumiDocument, id: string, field: MemoryTextField, value: string): void {
	const memory = d.memoryObjects[id] as unknown as Record<string, unknown> | undefined;
	if (!memory) return;
	const current = memory[field];
	if (plainText(current) === value && current != null) return;
	// Optimized vaults keep long fields as plain strings: replace, don't diff.
	if (isPlainField(field) && isPlainFormat(d)) memory[field] = new Automerge.ImmutableString(value);
	else if (typeof current === 'string') Automerge.updateText(d, ['memoryObjects', id, field], value);
	else memory[field] = value;
}

// Update document with a change function
function updateDoc(changeFn: (doc: KurumiDocument) => void): void {
	if (!doc) {
		console.error('Database not initialized');
		return;
	}
	doc = Automerge.change(doc, changeFn);
	if (batchDepth > 0) {
		batchDirty = true;
		return;
	}
	docStore.set(doc);
	saveDoc(); // Fire and forget, we have local state
}

let batchDepth = 0;
let batchDirty = false;

/**
 * Run many updates (imports, bulk edits) with one store refresh and one
 * save at the end. Every update otherwise re-derives each list from the
 * whole document and starts a save, which made a 10,000-note import take
 * minutes. Changes still apply to the document immediately, so code in
 * the batch reads them; only subscribers see the result late.
 */
export function batchUpdates<T>(fn: () => T): T {
	batchDepth++;
	try {
		return fn();
	} finally {
		batchDepth--;
		if (batchDepth === 0 && batchDirty) {
			batchDirty = false;
			docStore.set(doc);
			saveDoc();
		}
	}
}

// Fire-and-forget deletion of any blob refs and the cached embedding for
// a memory. Used when permanently deleting memories so blobs and vectors
// don't leak in IndexedDB.
function deleteBlobsForMemory(memory: MemoryObject): void {
	if (memory.rawAudioRef) {
		void deleteBlob(memory.rawAudioRef);
	}
	if (memory.rawMediaRef) {
		void deleteBlob(memory.rawMediaRef);
	}
	void deleteEmbedding(memory.id);
}

// Get current vault ID synchronously
function getCurrentVaultId(): string {
	return shownVaultId || doc?.currentVaultId || DEFAULT_VAULT_ID;
}

// ============ Sync encryption setting ============

/** Whether sync uploads are encrypted; synced, so all devices agree. */
export const syncEncrypted: Readable<boolean> = derived(docStore, ($doc) => !!$doc?.syncEncrypted);

export function getSyncEncrypted(): boolean {
	return !!doc?.syncEncrypted;
}

export function setSyncEncrypted(on: boolean): void {
	if (getSyncEncrypted() === on) return;
	updateDoc((d) => {
		d.syncEncrypted = on;
	});
}

// ============ Vault Operations ============

export function setCurrentVault(vaultId: string): void {
	if (isLinkedVaultId(vaultId)) {
		// A linked folder is current on this device only: the document, and
		// with it every other device, keeps its own current vault.
		const config = getLinkedVault(vaultId);
		if (!config) {
			console.error('Vault not found:', vaultId);
			return;
		}
		void openLinkedVault(config).catch((err) => {
			const missing = err instanceof DOMException && err.name === 'NotFoundError';
			showNotice(
				missing
					? tr('The folder of "{name}" wasn\'t found.', { name: config.name })
					: tr('Couldn\'t open "{name}": {reason}', { name: config.name, reason: err instanceof Error ? err.message : String(err) })
			);
		});
		return;
	}
	if (!doc?.vaults?.[vaultId]) {
		console.error('Vault not found:', vaultId);
		return;
	}
	closeLinkedVault();
	updateDoc((d) => {
		d.currentVaultId = vaultId;
	});
	rememberVault(vaultId);
	currentVaultIdStore.set(vaultId);
}

export function addVault(name: string, icon?: string, iconImage?: string): Vault {
	if (!doc) {
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vault = createVault(name, icon, iconImage);
	updateDoc((d) => {
		d.vaults[vault.id] = vault;
	});
	return vault;
}

export function getVault(id: string): Vault | undefined {
	if (isLinkedVaultId(id)) {
		const config = getLinkedVault(id);
		return config && linkedVaultAsVault(config);
	}
	return doc?.vaults?.[id];
}

/**
 * Who a [[link]] points at among `notes`, the current vault's: by title
 * (`options` as for buildLinkIndex), or in a linked folder by its link key
 * and fallbacks, whatever the options.
 */
export function vaultLinkResolver(notes: MemoryObject[], options: { trim?: boolean; prefer?: 'first' | 'last' } = {}): LinkResolver<MemoryObject> {
	return linkedLinks() ?? buildLinkIndex(notes, options);
}

/** What links address a note by in the current vault, when not its title (for graph-walk). */
export function vaultLinkKeyOf(): ((note: { id: string }) => string | null | undefined) | undefined {
	return getOpenLinkedVaultId() ? (note) => linkedNoteInfo(note.id)?.linkKeyValue : undefined;
}

/**
 * Whether something may be created now, for the UI's entry points before
 * they create it; says why not and returns false otherwise. A 'note' can be
 * created in a Kurumi vault and in a linked folder whose settings allow
 * editing; a 'capture' (recording, upload: they need the document) only in
 * a Kurumi vault.
 */
export function canCreateNotes(kind: 'note' | 'capture' = 'note'): boolean {
	if (!getOpenLinkedVaultId()) return true;
	if (kind === 'note' && linkedWritable()) return true;
	showNotice(tr(kind === 'capture' ? NO_CAPTURE : NO_NEW_NOTES));
	return false;
}

/**
 * What Kurumi doesn't do to a note or folder of a linked folder (move,
 * rename, delete, icons, favourites, properties): say so and return true,
 * so the caller changes nothing.
 */
function refuseLinked(...ids: (string | null | undefined)[]): boolean {
	if (!ids.some(isLinkedId)) return false;
	showNotice(tr(linkedWritable() ? NOT_IN_LINKED : READ_ONLY_NOTE));
	return true;
}

/**
 * The notes of the current vault for readers that scan it (tags, dates,
 * links, mentions): the open linked folder's, else the document's.
 */
function currentVaultNotes(): MemoryObject[] {
	if (getOpenLinkedVaultId()) return linkedNotes();
	const vaultId = getCurrentVaultId();
	return Object.values(memoriesView()).filter((memory) => memory.vaultId === vaultId);
}

// `null` clears an optional field (Automerge can't store `undefined`);
// leaving a key out keeps the current value.
/** Move a vault to a place in the vault menu (0 is the top). The order syncs. */
export function moveVault(id: string, toIndex: number): void {
	if (!doc?.vaults?.[id]) return;
	const ids = Object.values(doc.vaults).sort(byVaultOrder).map((v) => v.id);
	const from = ids.indexOf(id);
	const to = Math.max(0, Math.min(ids.length - 1, toIndex));
	if (from === to) return;
	ids.splice(to, 0, ...ids.splice(from, 1));
	updateDoc((d) => {
		ids.forEach((vaultId, index) => {
			if (d.vaults[vaultId] && d.vaults[vaultId].order !== index) d.vaults[vaultId].order = index;
		});
	});
}

export function updateVault(
	id: string,
	updates: { name?: string; icon?: string | null; iconImage?: string | null }
): void {
	updateDoc((d) => {
		const vault = d.vaults[id];
		if (vault) {
			if (updates.name !== undefined) vault.name = updates.name;
			for (const key of ['icon', 'iconImage'] as const) {
				const value = updates[key];
				if (value === null) delete vault[key];
				else if (value !== undefined) vault[key] = value;
			}
			vault.modified = Date.now();
		}
	});
}

/** What deleting a vault would take with it, or what stands in the way. */
export interface VaultContents {
	/** Notes and folders still in use: these keep a vault from being deleted. */
	notes: number;
	folders: number;
	/** Notes and folders in its trash: deleted along with the vault. */
	trashed: number;
	/** The only vault there is can't be deleted. */
	last: boolean;
}

export function vaultContents(id: string): VaultContents {
	const memories = Object.values(memoriesView()).filter((m) => m.vaultId === id);
	const vaultFolders = Object.values(doc?.folders ?? {}).filter((f) => f.vaultId === id);
	return {
		notes: memories.filter((m) => !m.deletedAt).length,
		folders: vaultFolders.filter((f) => !f.deletedAt).length,
		trashed: memories.filter((m) => m.deletedAt).length + vaultFolders.filter((f) => f.deletedAt).length,
		last: Object.keys(doc?.vaults ?? {}).length <= 1
	};
}

/**
 * Delete a vault. One that still has notes or folders in use is refused,
 * saying how many. What is in its trash goes with it (the person already
 * threw that away, and an emptied-looking vault that "contains memories"
 * can't be understood), and so do its other records (to-dos, people, …),
 * which nothing could reach any more.
 */
export function deleteVault(id: string): { success: boolean; error?: string } {
	if (!doc?.vaults) return { success: false, error: tr('Database not initialized') };

	const contents = vaultContents(id);
	if (contents.last) {
		return { success: false, error: tr('This is your only vault. Create another one first.') };
	}
	if (contents.notes > 0 || contents.folders > 0) {
		const notes = tr.n(contents.notes, '{n} note', '{n} notes');
		const folders = tr.n(contents.folders, '{n} folder', '{n} folders');
		const what = contents.notes > 0 && contents.folders > 0 ? tr('{notes} and {folders}', { notes, folders }) : contents.notes > 0 ? notes : folders;
		return {
			success: false,
			error: tr('This vault still has {what}. Move them to another vault or to the trash first.', { what })
		};
	}

	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId === id) deleteBlobsForMemory(memory);
	}
	const wasCurrentVault = doc.currentVaultId === id;
	const wasShown = shownVaultId === id;

	updateDoc((d) => {
		const root = d as unknown as Record<string, Record<string, { vaultId?: string } | undefined>>;
		for (const [key, collection] of Object.entries(root)) {
			if (SCALAR_KEYS.has(key) || key === 'vaults' || !collection || typeof collection !== 'object' || Array.isArray(collection)) continue;
			for (const [recordId, record] of Object.entries(collection)) {
				if (record && typeof record === 'object' && record.vaultId === id) delete collection[recordId];
			}
		}
		delete d.vaults[id];
		// Switch to another vault if deleting current
		if (wasCurrentVault) {
			d.currentVaultId = Object.keys(d.vaults)[0];
		}
	});

	if (wasShown) showVaultOf(doc);

	return { success: true };
}

// Move memory object to a different vault
export function moveMemoryObjectToVault(memoryId: string, targetVaultId: string): void {
	if (refuseLinked(memoryId)) return;
	if (!doc?.vaults?.[targetVaultId]) {
		console.error('Target vault not found:', targetVaultId);
		return;
	}
	updateDoc((d) => {
		const memory = d.memoryObjects[memoryId];
		if (memory) {
			memory.vaultId = targetVaultId;
			memory.folderId = null; // Reset folder since folders don't cross vaults
			memory.updatedAt = Date.now();
		}
	});
}

// Move folder to a different vault (including all nested content)
export function moveFolderToVault(folderId: string, targetVaultId: string): void {
	if (refuseLinked(folderId)) return;
	if (!doc?.vaults?.[targetVaultId]) {
		console.error('Target vault not found:', targetVaultId);
		return;
	}

	updateDoc((d) => {
		const folder = d.folders[folderId];
		if (!folder) return;

		// Collect all subfolder IDs recursively
		const folderIds = new Set<string>([folderId]);
		function collectSubfolders(parentId: string) {
			for (const f of Object.values(d.folders)) {
				if (f.parentId === parentId && !folderIds.has(f.id)) {
					folderIds.add(f.id);
					collectSubfolders(f.id);
				}
			}
		}
		collectSubfolders(folderId);

		// Move all collected folders
		for (const id of folderIds) {
			const f = d.folders[id];
			if (f) {
				f.vaultId = targetVaultId;
				f.modified = Date.now();
			}
		}

		// Move root folder to root level in new vault
		folder.parentId = null;

		// Move all memory objects in these folders
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.folderId && folderIds.has(memory.folderId)) {
				memory.vaultId = targetVaultId;
				memory.updatedAt = Date.now();
			}
		}
	});
}

// ============ MemoryObject CRUD Operations ============

export function addMemoryObject(
	title?: string,
	bodyMarkdown?: string,
	folderId?: string | null
): MemoryObject {
	if (!doc) {
		console.error('Cannot add memory: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	// In a linked folder that allows editing, a new note is a new file there
	// ($lib/linked). In a read-only one the UI doesn't get here; if it does,
	// the note lands in the document's own vault, never in limbo.
	const linked = createLinkedNote(title, bodyMarkdown, folderId);
	if (linked) return linked;
	const vaultId = getCurrentVaultId();
	const memory = createMemoryObject({
		title,
		bodyMarkdown,
		// A linked folder's directory is not a folder of the document.
		folderId: isLinkedId(folderId) ? null : (folderId ?? null),
		vaultId
	});
	updateDoc((d) => {
		d.memoryObjects[memory.id] = toStored(memory, d);
	});
	return memory;
}

/**
 * Write a generated note (weekly review, …) under a fixed id in the current
 * vault: created the first time, replaced after. A fixed id means two devices
 * generating the same note end up with one.
 */
export function putGeneratedNote(id: string, title: string, bodyMarkdown: string): MemoryObject {
	const existing = memoriesView()[id];
	if (existing) {
		if (existing.deletedAt) restoreMemoryObject(id);
		updateMemoryObject(id, { title, bodyMarkdown });
		return memoriesView()[id] ?? existing;
	}
	const memory = createMemoryObject({ title, bodyMarkdown, folderId: null, vaultId: getCurrentVaultId() });
	memory.id = id;
	updateDoc((d) => {
		d.memoryObjects[id] = toStored(memory, d);
	});
	return memoriesView()[id] ?? memory;
}

/**
 * Create a note from a file found on disk (local folder sync): any vault,
 * keeping the file's dates and, when it carries one, its Kurumi id.
 */
export function addImportedMemoryObject(options: {
	id?: string;
	title: string;
	bodyMarkdown: string;
	tags: string[];
	folderId: string | null;
	vaultId: string;
	createdAt: number;
	updatedAt: number;
}): MemoryObject {
	const memory = createMemoryObject({
		title: options.title,
		bodyMarkdown: options.bodyMarkdown,
		folderId: options.folderId,
		vaultId: options.vaultId
	});
	if (options.id) memory.id = options.id;
	memory.tags = [...options.tags];
	memory.createdAt = memory.capturedAt = options.createdAt;
	memory.updatedAt = options.updatedAt;
	updateDoc((d) => {
		d.memoryObjects[memory.id] = toStored(memory, d);
	});
	return memory;
}

export function addVoiceMemo(options: {
	title: string;
	rawAudioRef: string;
	folderId?: string | null;
}): MemoryObject {
	if (!doc) {
		console.error('Cannot add voice memo: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vaultId = getCurrentVaultId();
	const memory = createMemoryObject({
		type: 'voice-memo',
		title: options.title,
		folderId: options.folderId ?? null,
		vaultId
	});
	memory.rawAudioRef = options.rawAudioRef;
	memory.processingState = 'pending';
	updateDoc((d) => {
		d.memoryObjects[memory.id] = toStored(memory, d);
	});
	return memory;
}

/**
 * Create a meeting memory from a recording or upload. Same shape as a voice
 * memo but with type='meeting' and meetingExtras populated with capture
 * metadata so the post-transcribe pipeline knows to run summarizeMeeting().
 */
export function addMeetingMemo(options: {
	title: string;
	rawAudioRef: string;
	captureMode: import('./types').CaptureMode;
	folderId?: string | null;
	startedAt?: number;
	endedAt?: number | null;
}): MemoryObject {
	if (!doc) {
		console.error('Cannot add meeting: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vaultId = getCurrentVaultId();
	const memory = createMemoryObject({
		type: 'meeting',
		title: options.title,
		folderId: options.folderId ?? null,
		vaultId
	});
	memory.rawAudioRef = options.rawAudioRef;
	memory.processingState = 'pending';
	memory.meetingExtras = {
		captureMode: options.captureMode,
		startedAt: options.startedAt ?? Date.now(),
		endedAt: options.endedAt ?? null,
		actionItems: [],
		unresolvedQuestions: [],
		followUpSuggestions: []
	};
	updateDoc((d) => {
		d.memoryObjects[memory.id] = toStored(memory, d);
	});
	return memory;
}

/**
 * Run the post-capture pipeline on a voice memo's audio:
 *   1. Transcribe via the first registered provider that supports it.
 *   2. If transcription succeeds, run summarize() and generateTitle() in
 *      parallel through the inference router. The local text provider runs
 *      first when enabled, with the remote provider as a fallback.
 *
 * processingState reflects the current phase: pending → transcribing →
 * summarizing → ready (or failed with processingError set).
 *
 * Each step degrades gracefully: if no transcribe provider is configured,
 * the memory is marked ready and no summary runs. If transcription succeeds
 * but no text provider can summarize, the transcript still lands and the
 * summary is just skipped.
 */
/**
 * Re-run the post-capture pipeline on an existing memory by id. Looks up
 * the audio blob from the blob store and feeds it back into
 * transcribeMemoryAudio. Used for the "Transcribe" / "Retry" button on the
 * memory page so users can recover memos that got stuck (model wasn't
 * downloaded, network failed, app was on an older code version, etc.).
 */
export async function retryMemoryProcessing(memoryId: string): Promise<void> {
	const memory = memoriesView()[memoryId];
	if (!memory || !memory.rawAudioRef) {
		return;
	}
	const stored = await getBlob(memory.rawAudioRef);
	if (!stored) {
		updateMemoryObject(memoryId, {
			processingState: 'failed',
			processingError: 'Audio blob not found in local storage'
		});
		return;
	}
	await transcribeMemoryAudio(memoryId, stored.blob, stored.mimeType);
}

export async function transcribeMemoryAudio(
	memoryId: string,
	audio: Blob,
	mimeType: string
): Promise<void> {
	const transcribeProvider = inferenceRouter.findProvider((cap) => cap.supportsTranscribe);
	if (!transcribeProvider) {
		updateMemoryObject(memoryId, { processingState: 'ready', processingError: null });
		return;
	}

	updateMemoryObject(memoryId, { processingState: 'transcribing', processingError: null });

	let transcriptText = '';
	try {
		const result = await transcribeProvider.transcribe({ audio, mimeType });
		if (!result.ok || !result.value) {
			updateMemoryObject(memoryId, {
				processingState: 'failed',
				processingError: result.error ?? 'Transcription failed'
			});
			return;
		}

		transcriptText = result.value.text;
		updateDoc((d) => {
			const memory = d.memoryObjects[memoryId];
			if (!memory) return;
			setMemoryText(d, memory.id, 'transcript', result.value!.text);
			memory.processingState = 'summarizing';
			memory.processingError = null;
			memory.transcriptSegments.splice(0, memory.transcriptSegments.length);
			for (const seg of result.value!.segments) {
				memory.transcriptSegments.push(seg);
			}
			if (result.value!.language) {
				memory.language = result.value!.language;
			}
			memory.updatedAt = Date.now();
		});
	} catch (err) {
		updateMemoryObject(memoryId, {
			processingState: 'failed',
			processingError: err instanceof Error ? err.message : 'Transcription error'
		});
		return;
	}

	// --- Summarization + title pass --------------------------------------
	if (transcriptText.length === 0) {
		updateMemoryObject(memoryId, { processingState: 'ready' });
		return;
	}

	const memoryType = memoriesView()[memoryId]?.type;

	// Entity extraction runs in parallel with summarization for both meeting
	// and voice-memo paths. The pipeline degrades gracefully if no provider
	// supports it (returns null → we just skip the storage step).
	const entitiesPromise = runFirstSuccessful((p) =>
		p.extractEntities({ text: transcriptText })
	);

	// Reminder proposal extraction also runs in parallel. Anchored to
	// the memory's capturedAt so "tomorrow" resolves relative to when
	// the memo was taken, not when we happen to process it.
	const anchorDate = (() => {
		const captured = memoriesView()[memoryId]?.capturedAt ?? Date.now();
		return new Date(captured).toISOString().split('T')[0];
	})();
	const remindersPromise = runFirstSuccessful((p) =>
		p.proposeReminders({ text: transcriptText, anchorDate })
	);
	const draftsPromise = runFirstSuccessful((p) =>
		p.proposeDrafts({ text: transcriptText, anchorDate })
	);
	// How the people and organisations named relate, as proposals to confirm.
	void proposeRelationsFor(memoryId, transcriptText);

	if (memoryType === 'meeting') {
		// Meetings get a structured summary with action items, decisions, etc.
		const [meetingSummary, entities, reminders, drafts] = await Promise.all([
			runFirstSuccessful((p) => p.summarizeMeeting({ transcript: transcriptText })),
			entitiesPromise,
			remindersPromise,
			draftsPromise
		]);

		updateDoc((d) => {
			const memory = d.memoryObjects[memoryId];
			if (!memory) return;
			if (meetingSummary) {
				if (meetingSummary.summaryShort) memory.summaryShort = meetingSummary.summaryShort;
				if (meetingSummary.summaryLong) setMemoryText(d, memory.id, 'summaryLong', meetingSummary.summaryLong);

				// Replace decisions and topics arrays (Automerge needs in-place mutation)
				memory.decisions.splice(0, memory.decisions.length);
				for (const d2 of meetingSummary.decisions) memory.decisions.push(d2);

				memory.topics.splice(0, memory.topics.length);
				for (const t of meetingSummary.keyTopics) memory.topics.push(t);

				// Stuff the meeting-specific bits into meetingExtras
				const existing = memory.meetingExtras;
				memory.meetingExtras = {
					captureMode: existing?.captureMode ?? 'in-person-meeting',
					startedAt: existing?.startedAt ?? memory.capturedAt,
					endedAt: existing?.endedAt ?? null,
					actionItems: meetingSummary.actionItems.map((a) => ({
						text: a.text,
						assignee: a.assignee,
						dueDate: a.dueDate
					})),
					unresolvedQuestions: [...meetingSummary.unresolvedQuestions],
					followUpSuggestions: [...meetingSummary.followUpSuggestions]
				};

				// Auto-title if user hasn't set one
				if (meetingSummary.title) {
					const looksAutoTitled =
						memory.title.startsWith('Meeting —') ||
						memory.title.startsWith('Voice memo —') ||
						memory.title === 'Untitled';
					if (looksAutoTitled) {
						setMemoryText(d, memory.id, 'title', meetingSummary.title);
					}
				}
			}

			// Merge extracted entities into the memory's participant/project/topic
			// arrays. The summarizeMeeting result already populated participants
			// for meetings, so we union with anything extractEntities found that
			// isn't already there.
			applyExtractedEntities(memory, entities, meetingSummary?.participants ?? []);

			memory.processingState = 'ready';
			memory.processingError = null;
			memory.updatedAt = Date.now();
		});
		// Promote meeting action item drafts into persistent ActionItem
		// entities so they surface on the /actions dashboard. Safe to call
		// repeatedly (dedupes by text).
		promoteDraftActionItems(memoryId);
		promoteMeetingRecords(memoryId);
		// Stash any extracted reminders / drafts as pending proposals.
		if (reminders) stashReminderProposals(memoryId, reminders);
		if (drafts) stashDraftProposals(memoryId, drafts);
		// Refresh the embedding so semantic search picks up the new transcript
		// + summary immediately rather than waiting for the next ask.
		void embedMemory(memoryId);
		return;
	}

	// Voice memo / default path: simple summary + title + entities
	const [summary, title, entities, reminders, drafts] = await Promise.all([
		runFirstSuccessful((p) => p.summarize({ text: transcriptText, style: 'short' })),
		runFirstSuccessful((p) => p.generateTitle({ text: transcriptText })),
		entitiesPromise,
		remindersPromise,
		draftsPromise
	]);

	updateDoc((d) => {
		const memory = d.memoryObjects[memoryId];
		if (!memory) return;
		if (summary && summary.length > 0) {
			memory.summaryShort = summary;
		}
		if (title && title.length > 0) {
			// Only auto-rename if the title still looks auto-generated.
			// This is a deliberately loose check — if the user has typed a
			// real title, we don't want to clobber it.
			const looksAutoTitled =
				memory.title.startsWith('Voice memo —') || memory.title === 'Untitled';
			if (looksAutoTitled) {
				setMemoryText(d, memory.id, 'title', title);
			}
		}

		applyExtractedEntities(memory, entities, []);

		memory.processingState = 'ready';
		memory.processingError = null;
		memory.updatedAt = Date.now();
	});
	if (reminders) stashReminderProposals(memoryId, reminders);
	if (drafts) stashDraftProposals(memoryId, drafts);
	// Refresh the embedding so semantic search picks up the new transcript
	// + summary immediately rather than waiting for the next ask.
	void embedMemory(memoryId);
}

/**
 * Manually run reminder + draft extraction against a memory. Works for
 * any memory type — the audio pipeline runs it automatically after
 * transcription, but notes need an explicit trigger. Uses the memory's
 * transcript (if present) otherwise its bodyMarkdown, and anchors
 * relative dates to capturedAt.
 *
 * Returns an object with the count of NEW reminders and NEW drafts
 * created (dedupe drops repeats). Both fields are -1 if no provider
 * supports the task or the memory has no processable text.
 */
export async function extractRemindersFromMemory(
	memoryId: string
): Promise<{ reminders: number; drafts: number }> {
	if (!doc) return { reminders: -1, drafts: -1 };
	const memory = memoriesView()[memoryId];
	if (!memory) return { reminders: -1, drafts: -1 };

	const text = (memory.transcript?.trim() || memory.bodyMarkdown?.trim()) ?? '';
	if (!text) return { reminders: -1, drafts: -1 };

	const anchorDate = new Date(memory.capturedAt ?? Date.now())
		.toISOString()
		.split('T')[0];

	const [reminders, drafts] = await Promise.all([
		runFirstSuccessful((p) => p.proposeReminders({ text, anchorDate })),
		runFirstSuccessful((p) => p.proposeDrafts({ text, anchorDate }))
	]);

	let remindersAdded = -1;
	if (reminders) {
		const before = Object.values(doc.reminderProposals ?? {}).filter(
			(p) => p.memoryObjectId === memoryId
		).length;
		stashReminderProposals(memoryId, reminders);
		const after = Object.values(doc.reminderProposals ?? {}).filter(
			(p) => p.memoryObjectId === memoryId
		).length;
		remindersAdded = after - before;
	}

	let draftsAdded = -1;
	if (drafts) {
		const before = Object.values(doc.draftProposals ?? {}).filter(
			(p) => p.memoryObjectId === memoryId
		).length;
		stashDraftProposals(memoryId, drafts);
		const after = Object.values(doc.draftProposals ?? {}).filter(
			(p) => p.memoryObjectId === memoryId
		).length;
		draftsAdded = after - before;
	}

	void proposeRelationsFor(memoryId, text);

	return { reminders: remindersAdded, drafts: draftsAdded };
}

/**
 * Ask a model how the things a text names relate, and keep what it says as
 * proposals on the pages concerned (never as facts: `status: 'proposed'`,
 * `source: 'extracted'`, the note as the source). Nothing happens without a
 * provider that can, or for a note in another vault than the one open.
 * Returns how many were proposed.
 */
export async function proposeRelationsFor(memoryId: string, text: string): Promise<number> {
	if (!text.trim() || isLinkedNoteId(memoryId)) return 0;
	const found = await runFirstSuccessful<ExtractedRelation[]>((p) => (p.proposeRelations ? p.proposeRelations({ text }) : Promise.resolve({ ok: false })));
	if (!found || memoriesView()[memoryId]?.vaultId !== getCurrentVaultId()) return 0;
	let added = 0;
	batchUpdates(() => {
		for (const item of found) {
			// A project has to exist; people, organisations and topics get their record with the proposal.
			const from = refFor(item.fromType, item.from);
			const to = refFor(item.toType, item.to);
			if (!from || !to) continue;
			if (addRelation({ from, to, kind: item.kind, label: item.label, source: 'extracted', sourceMemoryId: memoryId, status: 'proposed' })) added++;
		}
	});
	return added;
}

/**
 * Persist extracted reminders as pending proposals. Dedupes against
 * existing proposals for the same memory by exact text + suggestedDate
 * pair so re-running the pipeline doesn't create duplicates. Carries
 * the recurrence hint through from the extraction.
 */
function stashReminderProposals(
	memoryId: string,
	reminders: Array<{
		text: string;
		suggestedDate: string;
		reason: string | null;
		confidence: number;
		recurrence?: Recurrence;
	}>
): void {
	if (!doc || reminders.length === 0) return;
	const existing = new Set<string>();
	for (const p of Object.values(doc.reminderProposals ?? {})) {
		if (p.memoryObjectId === memoryId) {
			existing.add(`${p.text}|${p.suggestedDate}`);
		}
	}
	for (const r of reminders) {
		const key = `${r.text}|${r.suggestedDate}`;
		if (existing.has(key)) continue;
		addReminderProposal({
			memoryObjectId: memoryId,
			text: r.text,
			suggestedDate: r.suggestedDate,
			reason: r.reason,
			confidence: r.confidence,
			recurrence: r.recurrence ?? 'none'
		});
		existing.add(key);
	}
}

/**
 * Merge extractEntities() results into the memory's participants/projects/
 * topics arrays. Dedupes case-insensitively against existing values.
 * `seedParticipants` is an optional list (e.g. from summarizeMeeting) that's
 * unioned in alongside the LLM's entity extraction.
 */
function applyExtractedEntities(
	memory: MemoryObject,
	entities: Array<{ type: string; canonicalName: string }> | null,
	seedParticipants: string[]
): void {
	const personNames = new Set<string>();
	const projectNames = new Set<string>();
	const topicNames = new Set<string>();
	const orgNames = new Set<string>();

	for (const seed of seedParticipants) {
		if (seed) personNames.add(seed.trim());
	}

	if (entities) {
		for (const entity of entities) {
			const name = entity.canonicalName.trim();
			if (!name) continue;
			switch (entity.type) {
				case 'person':
					personNames.add(name);
					break;
				case 'project':
					projectNames.add(name);
					break;
				case 'topic':
					topicNames.add(name);
					break;
				case 'organization':
					orgNames.add(name);
					break;
			}
		}
	}

	mergeIntoArray(memory.participants, [...personNames]);
	mergeIntoArray(memory.projects, [...projectNames]);
	mergeIntoArray(memory.topics, [...topicNames]);
	// Organizations don't have a dedicated field on MemoryObject; surface them
	// as topics for now so they're at least findable. Can be split out later.
	if (orgNames.size > 0) {
		if (!memory.organizations) memory.organizations = [];
		mergeIntoArray(memory.organizations, [...orgNames]);
	}
}

/**
 * Push items into an existing Automerge array, deduplicating against the
 * existing entries case-insensitively. Mutates `target` in place.
 */
function mergeIntoArray(target: string[], incoming: string[]): void {
	const existing = new Set(target.map((v) => v.toLowerCase()));
	for (const item of incoming) {
		if (!existing.has(item.toLowerCase())) {
			target.push(item);
			existing.add(item.toLowerCase());
		}
	}
}

/**
 * Walk every registered provider in priority order and return the first
 * successful result. Returns null if no provider produces a value (e.g. no
 * provider supports the task or every one errors). Generic over the result
 * value type so callers can use it for both string-typed and structured
 * results (meeting summaries, etc.).
 */
async function runFirstSuccessful<T>(
	call: (provider: import('$lib/inference').InferenceProvider) => Promise<{
		ok: boolean;
		value?: T;
		error?: string;
	}>
): Promise<T | null> {
	for (const provider of inferenceRouter.allProviders()) {
		try {
			const result = await call(provider);
			if (result.ok && result.value !== undefined) {
				return result.value;
			}
		} catch {
			// Try next provider
		}
	}
	return null;
}

export function getMemoryObject(id: string): MemoryObject | undefined {
	if (isLinkedNoteId(id)) return linkedNote(id);
	return memoriesView()[id];
}

export function updateMemoryObject(
	id: string,
	updates: Partial<Omit<MemoryObject, 'id' | 'createdAt'>>
): void {
	// A linked note is a file: its text (and title, where that is a
	// frontmatter field) goes there, never into the document. Other fields
	// have no place in the file and are dropped.
	if (isLinkedNoteId(id)) {
		if (updates.title !== undefined || updates.bodyMarkdown !== undefined) saveLinkedNote(id, { title: updates.title, bodyMarkdown: updates.bodyMarkdown });
		return;
	}
	updateDoc((d) => {
		const memory = d.memoryObjects[id];
		if (!memory) return;
		if (updates.title !== undefined) setMemoryText(d, memory.id, 'title', updates.title);
		if (updates.bodyMarkdown !== undefined) setMemoryText(d, memory.id, 'bodyMarkdown', updates.bodyMarkdown);
		if (updates.rawText !== undefined) setMemoryText(d, memory.id, 'rawText', updates.rawText);
		if (updates.tags !== undefined) {
			// Clear and repopulate tags array for Automerge
			while (memory.tags.length > 0) memory.tags.pop();
			updates.tags.forEach((tag) => memory.tags.push(tag));
		}
		// Topics and projects named on the note, set as a whole like tags.
		for (const field of ['topics', 'projects', 'organizations'] as const) {
			const next = updates[field];
			if (next === undefined) continue;
			if (!memory[field]) memory[field] = [];
			memory[field].splice(0, memory[field].length);
			for (const name of next) memory[field].push(name);
		}
		if (updates.folderId !== undefined) memory.folderId = updates.folderId;
		if (updates.processingState !== undefined) memory.processingState = updates.processingState;
		if (updates.processingError !== undefined) memory.processingError = updates.processingError;
		if (updates.summaryShort !== undefined) memory.summaryShort = updates.summaryShort;
		// Written once by processing, and nullable: assigned, not diffed.
		if (updates.summaryLong !== undefined) memory.summaryLong = storedText(d, updates.summaryLong) as string | null;
		if (updates.transcript !== undefined) memory.transcript = storedText(d, updates.transcript) as string | null;
		memory.updatedAt = Date.now();
	});
}

/** A new, empty canvas ($lib/canvas, /canvas/[id]). */
export function addCanvas(title = 'Untitled canvas', folderId: string | null = null): MemoryObject {
	const memory = addMemoryObject(title, '{\n\t"nodes": [],\n\t"edges": []\n}', folderId);
	updateDoc((d) => {
		const m = d.memoryObjects[memory.id];
		if (m) m.type = 'canvas';
	});
	return memoriesView()[memory.id] ?? memory;
}

/** Where a note opens: canvases on their board, everything else in the editor. */
export function notePath(memory: Pick<MemoryObject, 'id' | 'type'>): string {
	return memory.type === 'canvas' ? `/canvas/${memory.id}` : `/memory/${memory.id}`;
}

// Set or clear (null) a note's page icon.
export function setMemoryIcon(id: string, icon: string | null): void {
	if (refuseLinked(id)) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[id];
		if (!memory) return;
		if (icon) memory.icon = icon;
		else delete memory.icon;
		memory.updatedAt = Date.now();
	});
}

/**
 * Make a note living (follow `config.query`), update its rewrite record, or
 * stop it (null). Doesn't touch updatedAt: it isn't an edit of the text.
 */
export function setLivingNote(id: string, config: LivingConfig | null): void {
	updateDoc((d) => {
		const memory = d.memoryObjects[id];
		if (!memory) return;
		if (config) memory.living = deepCopy(config);
		else delete memory.living;
	});
}

// Pin to / unpin from Favorites. Deliberately leaves updatedAt alone:
// starring a note isn't an edit and shouldn't reorder "recently edited".
export function setMemoryFavorite(id: string, favorite: boolean): void {
	if (refuseLinked(id)) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[id];
		if (!memory) return;
		const now = Date.now();
		if (favorite) memory.favoritedAt = now;
		else delete memory.favoritedAt;
		memory.favoriteChangedAt = now;
	});
}

// Favorites in the current vault, in the order they were pinned.
export const favoriteMemoryObjects: Readable<MemoryObject[]> = derived(memoryObjects, ($memories) =>
	$memories
		.filter((m) => m.favoritedAt)
		.sort((a, b) => (a.favoritedAt ?? 0) - (b.favoritedAt ?? 0))
);

export function deleteMemoryObject(id: string): void {
	if (refuseLinked(id)) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[id];
		if (memory) {
			memory.deletedAt = Date.now();
		}
	});
}

// ============ Folder CRUD Operations ============

export function addFolder(name: string, parentId?: string | null, inVaultId?: string): Folder {
	if (!doc) {
		console.error('Cannot add folder: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vaultId = inVaultId ?? getCurrentVaultId();
	const folder = createFolder(name, parentId ?? null, vaultId);
	// Not in a linked folder: its directories come with its files (a new
	// note's directory is made with it). The folder returned exists nowhere.
	if (isLinkedId(parentId) || isLinkedVaultId(inVaultId) || (!inVaultId && getOpenLinkedVaultId())) {
		showNotice(tr(linkedWritable() ? NOT_IN_LINKED : READ_ONLY_NOTE));
		return folder;
	}
	updateDoc((d) => {
		d.folders[folder.id] = folder;
	});
	return folder;
}

export function getFolder(id: string): Folder | undefined {
	if (isLinkedFolderId(id)) return linkedFolder(id);
	return doc?.folders?.[id];
}

export function updateFolder(id: string, updates: Partial<Omit<Folder, 'id' | 'created'>>): void {
	if (refuseLinked(id, updates.parentId)) return;
	updateDoc((d) => {
		const folder = d.folders[id];
		if (folder) {
			if (updates.name !== undefined) folder.name = updates.name;
			if (updates.parentId !== undefined) folder.parentId = updates.parentId;
			folder.modified = Date.now();
		}
	});
}

export function deleteFolder(id: string, deleteContents: boolean = false): void {
	if (refuseLinked(id)) return;
	const now = Date.now();
	updateDoc((d) => {
		const folder = d.folders[id];
		if (!folder) return;

		if (deleteContents) {
			// Soft delete all memories in this folder
			for (const memory of Object.values(d.memoryObjects)) {
				if (memory.folderId === id && !memory.deletedAt) {
					memory.deletedAt = now;
				}
			}
			// Recursively soft delete subfolders and their memories
			const collectSubfolderIds = (parentId: string): string[] => {
				const ids: string[] = [];
				for (const f of Object.values(d.folders)) {
					if (f.parentId === parentId && !f.deletedAt) {
						ids.push(f.id);
						ids.push(...collectSubfolderIds(f.id));
					}
				}
				return ids;
			};

			const subfolderIds = collectSubfolderIds(id);
			for (const subfolderId of subfolderIds) {
				// Soft delete memories in subfolder
				for (const memory of Object.values(d.memoryObjects)) {
					if (memory.folderId === subfolderId && !memory.deletedAt) {
						memory.deletedAt = now;
					}
				}
				// Soft delete subfolder
				const subfolder = d.folders[subfolderId];
				if (subfolder) {
					subfolder.deletedAt = now;
				}
			}
		} else {
			// Move memories to root level
			for (const memory of Object.values(d.memoryObjects)) {
				if (memory.folderId === id && !memory.deletedAt) {
					memory.folderId = null;
				}
			}
			// Move subfolders to root level
			for (const f of Object.values(d.folders)) {
				if (f.parentId === id && !f.deletedAt) {
					f.parentId = null;
				}
			}
		}
		// Soft delete the folder itself
		folder.deletedAt = now;
	});
}

// ============ Trash Operations ============

// Restore a memory object from trash
export function restoreMemoryObject(id: string): void {
	updateDoc((d) => {
		const memory = d.memoryObjects[id];
		if (memory && memory.deletedAt) {
			memory.deletedAt = null;
			// If the memory was in a deleted folder, move to root
			if (memory.folderId && d.folders[memory.folderId]?.deletedAt) {
				memory.folderId = null;
			}
		}
	});
}

// Restore a folder from trash (and optionally its contents)
export function restoreFolder(id: string, restoreContents: boolean = true): void {
	updateDoc((d) => {
		const folder = d.folders[id];
		if (!folder || !folder.deletedAt) return;

		// Restore the folder
		folder.deletedAt = null;

		// If parent folder is deleted, move to root
		if (folder.parentId && d.folders[folder.parentId]?.deletedAt) {
			folder.parentId = null;
		}

		if (restoreContents) {
			// Restore all memories that were in this folder
			for (const memory of Object.values(d.memoryObjects)) {
				if (memory.folderId === id && memory.deletedAt) {
					memory.deletedAt = null;
				}
			}

			// Restore subfolders recursively
			const restoreSubfolders = (parentId: string) => {
				for (const f of Object.values(d.folders)) {
					if (f.parentId === parentId && f.deletedAt) {
						f.deletedAt = null;
						// Restore memories in this subfolder
						for (const memory of Object.values(d.memoryObjects)) {
							if (memory.folderId === f.id && memory.deletedAt) {
								memory.deletedAt = null;
							}
						}
						restoreSubfolders(f.id);
					}
				}
			};
			restoreSubfolders(id);
		}
	});
}

// Permanently delete a memory object (cannot be undone)
export function permanentlyDeleteMemoryObject(id: string): void {
	const memory = memoriesView()[id];
	if (memory) {
		deleteBlobsForMemory(memory);
	}
	updateDoc((d) => {
		delete d.memoryObjects[id];
	});
}

// Permanently delete a folder (cannot be undone)
export function permanentlyDeleteFolder(id: string): void {
	if (!doc) return;

	// Collect every memory that will be removed so we can clean up blobs.
	const folderIdsToDelete = new Set<string>([id]);
	const collectSubfolders = (parentId: string) => {
		for (const f of Object.values(doc.folders)) {
			if (f.parentId === parentId && !folderIdsToDelete.has(f.id)) {
				folderIdsToDelete.add(f.id);
				collectSubfolders(f.id);
			}
		}
	};
	collectSubfolders(id);

	for (const memory of Object.values(memoriesView())) {
		if (memory.folderId && folderIdsToDelete.has(memory.folderId)) {
			deleteBlobsForMemory(memory);
		}
	}

	updateDoc((d) => {
		// Also permanently delete all memories that were in this folder
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.folderId === id) {
				delete d.memoryObjects[memory.id];
			}
		}

		// Permanently delete subfolders recursively
		const deleteSubfolders = (parentId: string) => {
			for (const f of Object.values(d.folders)) {
				if (f.parentId === parentId) {
					// Delete memories in subfolder
					for (const memory of Object.values(d.memoryObjects)) {
						if (memory.folderId === f.id) {
							delete d.memoryObjects[memory.id];
						}
					}
					deleteSubfolders(f.id);
					delete d.folders[f.id];
				}
			}
		};
		deleteSubfolders(id);

		delete d.folders[id];
	});
}

// Empty entire trash (permanently delete all trashed items)
export function emptyTrash(): void {
	const vaultId = getCurrentVaultId();
	if (doc) {
		for (const memory of Object.values(memoriesView())) {
			if (memory.vaultId === vaultId && memory.deletedAt) {
				deleteBlobsForMemory(memory);
			}
		}
	}
	updateDoc((d) => {
		// Delete all trashed memories in current vault
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.vaultId === vaultId && memory.deletedAt) {
				delete d.memoryObjects[memory.id];
			}
		}

		// Delete all trashed folders in current vault
		for (const folder of Object.values(d.folders)) {
			if (folder.vaultId === vaultId && folder.deletedAt) {
				delete d.folders[folder.id];
			}
		}
	});
}

// Auto-cleanup: permanently delete items that have been in trash for more than 30 days
export function cleanupOldTrash(): number {
	const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
	let deletedCount = 0;

	if (doc) {
		for (const memory of Object.values(memoriesView())) {
			if (memory.deletedAt && memory.deletedAt < thirtyDaysAgo) {
				deleteBlobsForMemory(memory);
			}
		}
	}

	updateDoc((d) => {
		// Delete old trashed memories
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.deletedAt && memory.deletedAt < thirtyDaysAgo) {
				delete d.memoryObjects[memory.id];
				deletedCount++;
			}
		}

		// Delete old trashed folders
		for (const folder of Object.values(d.folders)) {
			if (folder.deletedAt && folder.deletedAt < thirtyDaysAgo) {
				delete d.folders[folder.id];
				deletedCount++;
			}
		}
	});

	return deletedCount;
}

export function moveMemoryObjectToFolder(memoryId: string, folderId: string | null): void {
	if (refuseLinked(memoryId, folderId)) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[memoryId];
		if (memory) {
			memory.folderId = folderId;
			memory.updatedAt = Date.now();
		}
	});
}

export function moveFolderToFolder(folderId: string, parentId: string | null): void {
	if (refuseLinked(folderId, parentId)) return;
	// Prevent moving a folder into itself or its descendants
	if (folderId === parentId) return;
	if (parentId && isDescendantFolder(folderId, parentId)) return;

	updateDoc((d) => {
		const folder = d.folders[folderId];
		if (folder) {
			folder.parentId = parentId;
			folder.modified = Date.now();
		}
	});
}

function isDescendantFolder(ancestorId: string, descendantId: string): boolean {
	if (!doc?.folders) return false;
	let current = doc.folders[descendantId];
	while (current?.parentId) {
		if (current.parentId === ancestorId) return true;
		current = doc.folders[current.parentId];
	}
	return false;
}

export function getMemoryObjectsInFolder(folderId: string | null): MemoryObject[] {
	if (isLinkedFolderId(folderId) || (folderId === null && getOpenLinkedVaultId())) {
		return linkedNotes()
			.filter((m) => m.folderId === folderId)
			.sort((a, b) => b.updatedAt - a.updatedAt);
	}
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	return Object.values(memoriesView())
		.filter((m) => m.folderId === folderId && m.vaultId === vaultId)
		.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getSubfolders(parentId: string | null): Folder[] {
	if (isLinkedFolderId(parentId) || (parentId === null && getOpenLinkedVaultId())) {
		return linkedFolders()
			.filter((folder) => folder.parentId === parentId)
			.sort((a, b) => a.name.localeCompare(b.name));
	}
	if (!doc?.folders) return [];
	const vaultId = getCurrentVaultId();
	return Object.values(doc.folders)
		.filter((folder) => folder.parentId === parentId && folder.vaultId === vaultId)
		.sort((a, b) => a.name.localeCompare(b.name));
}

export function getFolderPath(folderId: string | null): Folder[] {
	if (!folderId) return [];
	const folderOf = isLinkedFolderId(folderId) ? linkedFolder : (id: string) => doc?.folders?.[id];
	const path: Folder[] = [];
	let current: Folder | undefined = folderOf(folderId);
	while (current) {
		path.unshift(current);
		current = current.parentId ? folderOf(current.parentId) : undefined;
	}
	return path;
}

// ============ People CRUD Operations ============

export function addPerson(
	name: string,
	fields?: Partial<Omit<Person, 'id' | 'name' | 'vaultId' | 'created' | 'modified'>>
): Person {
	if (!doc) {
		console.error('Cannot add person: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vaultId = getCurrentVaultId();
	const person = createPerson(name, vaultId, fields);
	updateDoc((d) => {
		if (!d.people) d.people = {};
		d.people[person.id] = person;
	});
	return person;
}

export function getPerson(id: string): Person | undefined {
	return doc?.people?.[id];
}

export function getPersonByName(name: string): Person | undefined {
	if (!doc?.people) return undefined;
	const vaultId = getCurrentVaultId();
	return Object.values(doc.people).find((p) => p.name === name && p.vaultId === vaultId);
}

export function updatePerson(
	id: string,
	updates: Partial<Omit<Person, 'id' | 'created' | 'vaultId'>>
): void {
	updateDoc((d) => {
		const person = d.people?.[id];
		if (person) {
			if (updates.name !== undefined) person.name = updates.name;
			if (updates.email !== undefined) person.email = updates.email;
			if (updates.phone !== undefined) person.phone = updates.phone;
			if (updates.company !== undefined) person.company = updates.company;
			if (updates.title !== undefined) person.title = updates.title;
			if (updates.customFields !== undefined) person.customFields = updates.customFields;
			person.modified = Date.now();
		}
	});
}

export function deletePerson(id: string): void {
	updateDoc((d) => {
		if (d.people) {
			delete d.people[id];
		}
	});
}

// ---------------------------------------------------------------------------
// Relations and entities (src/lib/graph): how the things in a vault relate.
// A relation is a record between two records, whatever their types; an
// entity is an organisation or a topic with a page of its own. What notes
// and records already say (links, mentions, a decision's note) is not
// stored again: the graph reads it (graph/build.ts).
// ---------------------------------------------------------------------------

/** The current vault's recorded relations. */
export const relations: Readable<Relation[]> = derived([docStore, docCurrentVaultId], ([$doc, $vaultId]) =>
	Object.values(($doc?.relations ?? {}) as Record<string, Relation>).filter((r) => r.vaultId === $vaultId)
);

/** The current vault's organisations and topics that have a record. */
export const entities: Readable<Entity[]> = derived([docStore, docCurrentVaultId], ([$doc, $vaultId]) =>
	Object.values(($doc?.entities ?? {}) as Record<string, Entity>)
		.filter((e) => e.vaultId === $vaultId)
		.sort((a, b) => a.name.localeCompare(b.name))
);

const sameThing = (a: string, b: string) => a.trim().replace(/^[@#]/, '').toLowerCase() === b.trim().replace(/^[@#]/, '').toLowerCase();

/** The person of this name in the current vault, made if there is none yet. */
export function ensurePerson(name: string): Person {
	const vaultId = getCurrentVaultId();
	const clean = name.trim().replace(/^@/, '');
	return Object.values(doc?.people ?? {}).find((p) => p.vaultId === vaultId && sameThing(p.name, clean)) ?? addPerson(clean);
}

export function getEntityByName(type: Entity['type'], name: string): Entity | undefined {
	const vaultId = getCurrentVaultId();
	return Object.values((doc?.entities ?? {}) as Record<string, Entity>).find((e) => e.vaultId === vaultId && e.type === type && sameThing(e.name, name));
}

/** The organisation or topic of this name, made if there is none yet. */
export function ensureEntity(type: Entity['type'], name: string): Entity {
	const found = getEntityByName(type, name);
	if (found) return found;
	const now = Date.now();
	const entity: Entity = { id: generateId(), type, name: name.trim(), description: '', vaultId: getCurrentVaultId(), createdAt: now, updatedAt: now };
	updateDoc((d) => {
		if (!d.entities) d.entities = {};
		d.entities[entity.id] = deepCopy(entity);
	});
	return entity;
}

export function updateEntity(id: string, patch: Partial<Pick<Entity, 'description' | 'website'>>): void {
	updateDoc((d) => {
		const entity = d.entities?.[id];
		if (!entity) return;
		if (patch.description !== undefined) entity.description = patch.description;
		if (patch.website !== undefined) entity.website = patch.website;
		entity.updatedAt = Date.now();
	});
}

/**
 * The record a relation's end points at, for a thing named the way notes
 * name it. People, organisations and topics get their record when it is
 * first needed; a project must exist; the rest go by id.
 */
export function refFor(type: EntityType, nameOrId: string, create = true): EntityRef | null {
	const vaultId = getCurrentVaultId();
	const value = nameOrId.trim();
	if (!value) return null;
	if (type === 'person') {
		const found = Object.values(doc?.people ?? {}).find((p) => p.vaultId === vaultId && sameThing(p.name, value));
		return found || create ? { type, id: (found ?? ensurePerson(value)).id } : null;
	}
	if (type === 'organization' || type === 'topic') {
		const found = getEntityByName(type, value);
		return found || create ? { type, id: (found ?? ensureEntity(type, value)).id } : null;
	}
	if (type === 'project') {
		const found = Object.values(doc?.projects ?? {}).find((p) => p.vaultId === vaultId && (p.id === value || sameThing(p.name, value)));
		return found ? { type, id: found.id } : null;
	}
	if (type === 'note') {
		const notes = Object.values(memoriesView()).filter((m) => m.vaultId === vaultId && !m.deletedAt);
		const found = notes.find((m) => m.id === value) ?? notes.find((m) => sameThing(m.title ?? '', value));
		return found ? { type, id: found.id } : null;
	}
	const collection = type === 'decision' ? doc?.decisions : type === 'question' ? doc?.questions : doc?.meetingSeries;
	const records = Object.values((collection ?? {}) as Record<string, { id: string; vaultId: string; text?: string; name?: string }>).filter((r) => r.vaultId === vaultId);
	const found = records.find((r) => r.id === value) ?? records.find((r) => sameThing(r.name ?? r.text ?? '', value));
	return found ? { type, id: found.id } : null;
}

const sameEnd = (a: EntityRef, b: EntityRef) => a.type === b.type && a.id === b.id;

/** Relations a new one takes the place of: the same one said before (either way round), and for "reports to" the manager someone had. */
function replacedBy(next: Pick<Relation, 'from' | 'to' | 'kind' | 'status'>, all: Relation[], except?: string): Relation[] {
	return all.filter(
		(r) =>
			r.id !== except &&
			((r.kind === next.kind && ((sameEnd(r.from, next.from) && sameEnd(r.to, next.to)) || (sameEnd(r.from, next.to) && sameEnd(r.to, next.from)))) ||
				// One solid-line manager. A proposal replaces nothing until it is confirmed.
				(next.kind === 'reports-to' && next.status === 'confirmed' && r.kind === 'reports-to' && r.status === 'confirmed' && sameEnd(r.from, next.from)))
	);
}

/**
 * Record that two things relate. Returns the relation and what it
 * replaced, for undo (`restoreRelations([added.id], replaced)`).
 */
export function addRelation(input: {
	from: EntityRef;
	to: EntityRef;
	kind: string;
	label?: string;
	source?: RelationSource;
	by?: string;
	sourceMemoryId?: string | null;
	status?: Relation['status'];
}): { added: Relation; replaced: Relation[] } | null {
	if (!doc || sameEnd(input.from, input.to)) return null;
	const now = Date.now();
	const vaultId = getCurrentVaultId();
	const added: Relation = {
		id: generateId(),
		from: { type: input.from.type, id: input.from.id },
		to: { type: input.to.type, id: input.to.id },
		kind: input.kind,
		source: input.source ?? 'user',
		status: input.status ?? 'confirmed',
		vaultId,
		createdAt: now,
		updatedAt: now
	};
	if (input.label?.trim()) added.label = input.label.trim();
	if (input.by) added.by = input.by;
	if (input.sourceMemoryId) added.sourceMemoryId = input.sourceMemoryId;
	const existing = Object.values((doc.relations ?? {}) as Record<string, Relation>).filter((r) => r.vaultId === vaultId);
	// A proposal of what is already recorded is nothing new.
	if (added.status === 'proposed' && replacedBy(added, existing).some((r) => r.kind === added.kind)) return null;
	const replaced = replacedBy(added, existing).map((r) => deepCopy(r));
	updateDoc((d) => {
		if (!d.relations) d.relations = {};
		for (const old of replaced) delete d.relations[old.id];
		d.relations[added.id] = deepCopy(added);
	});
	return { added, replaced };
}

export function removeRelation(id: string): Relation | null {
	const removed = doc?.relations?.[id] ? deepCopy(doc.relations[id] as Relation) : null;
	if (!removed) return null;
	updateDoc((d) => {
		if (d.relations) delete d.relations[id];
	});
	return removed;
}

/** Take relations away and put others (back): the undo of adding, removing and confirming. */
export function restoreRelations(remove: string[], put: Relation[]): void {
	updateDoc((d) => {
		if (!d.relations) d.relations = {};
		for (const id of remove) delete d.relations[id];
		for (const relation of put) d.relations[relation.id] = deepCopy(relation);
	});
}

/** Say yes to a proposed relation. Returns how things were, for undo. */
export function confirmRelation(id: string): { before: Relation; replaced: Relation[] } | null {
	const current = doc?.relations?.[id] as Relation | undefined;
	if (!current || current.status === 'confirmed') return null;
	const before = deepCopy(current);
	const all = Object.values((doc!.relations ?? {}) as Record<string, Relation>).filter((r) => r.vaultId === current.vaultId);
	const replaced = replacedBy({ ...before, status: 'confirmed' }, all, id).map((r) => deepCopy(r));
	updateDoc((d) => {
		const relation = d.relations?.[id];
		if (!relation) return;
		for (const old of replaced) delete d.relations![old.id];
		relation.status = 'confirmed';
		relation.updatedAt = Date.now();
	});
	return { before, replaced };
}

/** Point every relation at `to` that pointed at `from` (two records of one thing were merged). */
function repointRelations(d: KurumiDocument, from: EntityRef, to: EntityRef): void {
	const seen = new Set<string>();
	for (const relation of Object.values((d.relations ?? {}) as Record<string, Relation>)) {
		const touches = sameEnd(relation.from, from) || sameEnd(relation.to, from);
		if (touches) {
			if (sameEnd(relation.from, from)) relation.from = { type: to.type, id: to.id };
			if (sameEnd(relation.to, from)) relation.to = { type: to.type, id: to.id };
			relation.updatedAt = Date.now();
		}
		const key = `${relation.kind}|${relation.from.type}:${relation.from.id}|${relation.to.type}:${relation.to.id}`;
		if (sameEnd(relation.from, relation.to) || (touches && seen.has(key))) delete d.relations![relation.id];
		else seen.add(key);
	}
}

/** An organisation or topic was renamed in the notes: its record follows, or joins the one already there under the new name. */
function renameEntityRecord(d: KurumiDocument, type: Entity['type'], from: string, to: string | null, vaultId: string): void {
	const all = Object.values((d.entities ?? {}) as Record<string, Entity>).filter((e) => e.vaultId === vaultId && e.type === type);
	const record = all.find((e) => sameThing(e.name, from));
	if (!record || to === null) return; // taken off the notes: the record and its relations stay
	const target = all.find((e) => e.id !== record.id && sameThing(e.name, to));
	if (!target) {
		record.name = to.trim();
		record.updatedAt = Date.now();
		return;
	}
	if (!target.description && record.description) target.description = record.description;
	if (!target.website && record.website) target.website = record.website;
	target.updatedAt = Date.now();
	repointRelations(d, { type, id: record.id }, { type, id: target.id });
	delete d.entities![record.id];
}

/**
 * Restore a deleted person exactly as it was, preserving id. Used by
 * undo.
 */
export function restorePerson(person: Person): void {
	updateDoc((d) => {
		if (!d.people) d.people = {};
		d.people[person.id] = deepCopy(person);
	});
}

/**
 * Snapshot of the fields we rewrite during a merge/rename operation.
 * Only the fields actually touched are populated so restoring can be
 * surgical. Used by mergePeople / mergeTags / mergeTopics /
 * mergeProjects to produce undoable deltas.
 */
export interface MemoryFieldSnapshot {
	memoryId: string;
	bodyMarkdown?: string;
	participants?: string[];
	topics?: string[];
	projects?: string[];
	organizations?: string[];
	tags?: string[];
}

export interface PeopleMergeSnapshot {
	kind: 'people';
	sourceId: string;
	targetId: string;
	sourcePerson: Person;
	targetBefore: Person;
	memories: MemoryFieldSnapshot[];
	actionItems: Array<{ id: string; assignee: string | null }>;
}

/**
 * Merge two people entries. The source is deleted after moving its
 * metadata into the target and rewriting every reference across
 * memories and action items:
 *
 * 1. Markdown bodies: @Source → @Target (whole-word match on the name)
 * 2. memory.participants: replace Source with Target, dedupe
 * 3. actionItem.assignee: replace Source with Target
 * 4. Target person gets any email/phone/company/title/customFields
 *    from the source that the target was missing
 *
 * The rewrite keeps IDs, so backlinks / search results / embeddings
 * stay valid.
 *
 * Returns a snapshot that can be passed to restoreFromPeopleMergeSnapshot
 * to fully undo the operation. Returns null if the merge couldn't run
 * (missing source or target).
 */
export function mergePeople(sourceId: string, targetId: string): PeopleMergeSnapshot | null {
	if (!doc || sourceId === targetId) return null;
	const source = doc.people?.[sourceId];
	const target = doc.people?.[targetId];
	if (!source || !target) return null;

	const snapshot: PeopleMergeSnapshot = {
		kind: 'people',
		sourceId,
		targetId,
		sourcePerson: deepCopy(source),
		targetBefore: deepCopy(target),
		memories: [],
		actionItems: []
	};

	// First pass: scan the memories we're going to touch and capture
	// their pre-merge state. Done BEFORE the mutation so the snapshot
	// is clean.
	const sourceEsc = source.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const scanRegex = new RegExp(`@${sourceEsc}(?![A-Za-z])`, 'g');
	const lower = source.name.toLowerCase();
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== target.vaultId) continue;
		const bodyWillChange = scanRegex.test(memory.bodyMarkdown);
		scanRegex.lastIndex = 0;
		const participantsWillChange = (memory.participants ?? []).some(
			(p) => p.toLowerCase() === lower
		);
		if (bodyWillChange || participantsWillChange) {
			snapshot.memories.push({
				memoryId: memory.id,
				bodyMarkdown: bodyWillChange ? memory.bodyMarkdown : undefined,
				participants: participantsWillChange ? [...memory.participants] : undefined
			});
		}
	}
	if (doc.actionItems) {
		for (const item of Object.values(doc.actionItems)) {
			if (item.assignee && item.assignee.toLowerCase() === lower) {
				snapshot.actionItems.push({ id: item.id, assignee: item.assignee });
			}
		}
	}

	// Second pass: apply the actual merge.
	updateDoc((d) => {
		const src = d.people?.[sourceId];
		const tgt = d.people?.[targetId];
		if (!src || !tgt) return;

		// Fill in missing fields on the target from the source
		if (!tgt.email && src.email) tgt.email = src.email;
		if (!tgt.phone && src.phone) tgt.phone = src.phone;
		if (!tgt.company && src.company) tgt.company = src.company;
		repointRelations(d, { type: 'person', id: sourceId }, { type: 'person', id: targetId });
		if (!tgt.title && src.title) tgt.title = src.title;
		if (src.customFields) {
			tgt.customFields = { ...(tgt.customFields ?? {}), ...src.customFields };
		}
		tgt.modified = Date.now();

		// Rewrite markdown bodies + participants on every matched memory.
		const atRegex = new RegExp(`@${sourceEsc}(?![A-Za-z])`, 'g');
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.vaultId !== tgt.vaultId) continue;

			if (atRegex.test(memory.bodyMarkdown)) {
				setMemoryText(d, memory.id, 'bodyMarkdown', plainText(memory.bodyMarkdown).replace(atRegex, `@${tgt.name}`));
				memory.updatedAt = Date.now();
			}
			atRegex.lastIndex = 0;

			const participants = memory.participants ?? [];
			let changed = false;
			const next: string[] = [];
			const seen = new Set<string>();
			for (const p of participants) {
				const replacement = p.toLowerCase() === lower ? tgt.name : p;
				if (replacement !== p) changed = true;
				const key = replacement.toLowerCase();
				if (seen.has(key)) {
					changed = true;
					continue;
				}
				seen.add(key);
				next.push(replacement);
			}
			if (changed) {
				memory.participants.splice(0, memory.participants.length);
				for (const p of next) memory.participants.push(p);
				memory.updatedAt = Date.now();
			}
		}

		if (d.actionItems) {
			for (const item of Object.values(d.actionItems)) {
				if (item.assignee && item.assignee.toLowerCase() === lower) {
					item.assignee = tgt.name;
					item.updatedAt = Date.now();
				}
			}
		}

		// Finally drop the source Person
		delete d.people![sourceId];
	});

	return snapshot;
}

/**
 * Revert a people merge: re-creates the source person, restores the
 * target's pre-merge state, and undoes every memory/action-item
 * rewrite captured in the snapshot.
 */
export function restoreFromPeopleMergeSnapshot(snapshot: PeopleMergeSnapshot): void {
	updateDoc((d) => {
		if (!d.people) d.people = {};
		d.people[snapshot.sourceId] = deepCopy(snapshot.sourcePerson);
		// Restore target's fields (cleanly replace since we only added).
		d.people[snapshot.targetId] = deepCopy(snapshot.targetBefore);

		for (const m of snapshot.memories) {
			const memory = d.memoryObjects[m.memoryId];
			if (!memory) continue;
			if (m.bodyMarkdown !== undefined) {
				setMemoryText(d, memory.id, 'bodyMarkdown', m.bodyMarkdown);
			}
			if (m.participants !== undefined) {
				memory.participants.splice(0, memory.participants.length);
				for (const p of m.participants) memory.participants.push(p);
			}
			memory.updatedAt = Date.now();
		}

		if (d.actionItems) {
			for (const a of snapshot.actionItems) {
				const item = d.actionItems[a.id];
				if (!item) continue;
				item.assignee = a.assignee;
				item.updatedAt = Date.now();
			}
		}
	});
}

/**
 * Propose pairs of people that look like duplicates. Uses a cheap
 * heuristic:
 *
 * - case-insensitive exact name match (guaranteed dupe)
 * - one name is a prefix of the other (e.g. "Alice" vs "Alice Smith")
 * - normalized (letters only, lowercased) strings are equal
 *
 * Returns pairs sorted with the lower-count candidate as the source
 * (so merges default to moving fewer refs). Fuzzy matching (Levenshtein,
 * phonetic) is intentionally out of scope for the first pass.
 */
export function proposePersonMerges(): Array<{ source: Person; target: Person }> {
	if (!doc?.people) return [];
	const vaultId = getCurrentVaultId();
	const list = Object.values(doc.people).filter((p) => p.vaultId === vaultId);
	const proposals: Array<{ source: Person; target: Person; score: number }> = [];

	const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

	for (let i = 0; i < list.length; i++) {
		for (let j = i + 1; j < list.length; j++) {
			const a = list[i];
			const b = list[j];
			const aLower = a.name.toLowerCase();
			const bLower = b.name.toLowerCase();

			if (aLower === bLower) {
				proposals.push({ source: b, target: a, score: 3 });
				continue;
			}

			if (
				aLower !== bLower &&
				(aLower.startsWith(bLower + ' ') || bLower.startsWith(aLower + ' '))
			) {
				// Prefer the longer name as target.
				if (a.name.length >= b.name.length) {
					proposals.push({ source: b, target: a, score: 2 });
				} else {
					proposals.push({ source: a, target: b, score: 2 });
				}
				continue;
			}

			if (norm(a.name) === norm(b.name)) {
				proposals.push({ source: b, target: a, score: 1 });
			}
		}
	}

	return proposals
		.sort((a, b) => b.score - a.score)
		.map(({ source, target }) => ({ source, target }));
}

// ============ Events CRUD Operations ============

export function addEvent(
	date: string,
	fields?: Partial<Omit<Event, 'id' | 'date' | 'vaultId' | 'created' | 'modified'>>
): Event {
	if (!doc) {
		console.error('Cannot add event: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vaultId = getCurrentVaultId();
	const event = createEvent(date, vaultId, fields);
	updateDoc((d) => {
		if (!d.events) d.events = {};
		d.events[event.id] = event;
	});
	return event;
}

export function getEvent(id: string): Event | undefined {
	return doc?.events?.[id];
}

export function getEventByDate(date: string): Event | undefined {
	if (!doc?.events) return undefined;
	const vaultId = getCurrentVaultId();
	return Object.values(doc.events).find((e) => e.date === date && e.vaultId === vaultId);
}

export function getEventsByDate(date: string): Event[] {
	if (!doc?.events) return [];
	const vaultId = getCurrentVaultId();
	return Object.values(doc.events).filter((e) => e.date === date && e.vaultId === vaultId);
}

export function updateEvent(
	id: string,
	updates: Partial<Omit<Event, 'id' | 'created' | 'vaultId'>>
): void {
	updateDoc((d) => {
		const event = d.events?.[id];
		if (event) {
			if (updates.date !== undefined) event.date = updates.date;
			if (updates.title !== undefined) event.title = updates.title;
			if (updates.time !== undefined) event.time = updates.time;
			if (updates.duration !== undefined) event.duration = updates.duration;
			if (updates.location !== undefined) event.location = updates.location;
			if (updates.attendees !== undefined) event.attendees = updates.attendees;
			if (updates.customFields !== undefined) event.customFields = updates.customFields;
			event.modified = Date.now();
		}
	});
}

export function deleteEvent(id: string): void {
	updateDoc((d) => {
		if (d.events) {
			delete d.events[id];
		}
	});
}

// ============ Template CRUD Operations ============

export function addTemplate(name: string, content: string, description?: string): Template {
	if (!doc) {
		console.error('Cannot add template: database not initialized');
		doc = Automerge.from<KurumiDocument>(createEmptyDocument());
		docStore.set(doc);
	}
	const vaultId = getCurrentVaultId();
	const template = createTemplate(name, content, vaultId, description);
	updateDoc((d) => {
		if (!d.templates) d.templates = {};
		d.templates[template.id] = template;
	});
	return template;
}

export function getTemplate(id: string): Template | undefined {
	return doc?.templates?.[id];
}

export function getTemplateByName(name: string): Template | undefined {
	if (!doc?.templates) return undefined;
	const vaultId = getCurrentVaultId();
	return Object.values(doc.templates).find((t) => t.name === name && t.vaultId === vaultId);
}

/**
 * Format a date for the daily note title. Uses a single consistent format
 * (`YYYY-MM-DD`) so lookups are deterministic across vaults.
 */
export function dailyNoteTitle(isoDate: string): string {
	return `Daily • ${isoDate}`;
}

/**
 * Find an existing daily note for a given ISO date (YYYY-MM-DD), or create
 * one from the "Daily Journal" template if none exists yet. Returns the
 * memory. Date variables in the template are resolved relative to the
 * requested date, not "today", so past dates generate correct weekday
 * names.
 */
export function getOrCreateDailyNote(isoDate: string): MemoryObject {
	const vaultId = getCurrentVaultId();
	const expectedTitle = dailyNoteTitle(isoDate);

	// Look up by title within current vault (excludes soft-deleted).
	if (doc?.memoryObjects) {
		for (const m of Object.values(memoriesView())) {
			if (
				m.vaultId === vaultId &&
				!m.deletedAt &&
				m.title === expectedTitle
			) {
				return m;
			}
		}
	}

	const template = getTemplateByName('Daily Journal');
	const body = template
		? applyTemplateVariables(template.content, { date: isoDate })
		: '';

	const memory = addMemoryObject(expectedTitle, body, null);

	// Fire-and-forget: generate journal prompts and append them.
	// Runs async so the daily note opens immediately without waiting.
	import('../digest').then(({ generateJournalPrompts }) => {
		generateJournalPrompts(isoDate).then((prompts) => {
			if (prompts) {
				updateMemoryObject(memory.id, {
					bodyMarkdown: (memory.bodyMarkdown ? memory.bodyMarkdown + '\n\n' : '') + prompts
				});
			}
		}).catch(() => {});
	}).catch(() => {});

	return memory;
}

/**
 * Today's date in ISO (YYYY-MM-DD) format, local timezone. Kept here so
 * callers share one definition and the "Today" button always matches the
 * daily note route.
 */
export function todayIso(): string {
	const now = new Date();
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, '0');
	const d = String(now.getDate()).padStart(2, '0');
	return `${y}-${m}-${d}`;
}

export function updateTemplate(
	id: string,
	updates: { name?: string; content?: string; description?: string }
): void {
	updateDoc((d) => {
		const template = d.templates?.[id];
		if (template) {
			if (updates.name !== undefined) template.name = updates.name;
			if (updates.content !== undefined) template.content = updates.content;
			if (updates.description !== undefined) template.description = updates.description;
			template.modified = Date.now();
		}
	});
}

export function deleteTemplate(id: string): void {
	updateDoc((d) => {
		if (d.templates) {
			delete d.templates[id];
		}
	});
}

// ============ ActionItem CRUD ============

export function addActionItem(options: {
	memoryObjectId?: string | null;
	text: string;
	assignee?: string | null;
	dueDate?: string | null;
	status?: ActionItemStatus;
	confidence?: number;
	recurrence?: Recurrence;
	projectId?: string | null;
}): ActionItem {
	const now = Date.now();
	const item: ActionItem = {
		id: generateId(),
		memoryObjectId: options.memoryObjectId ?? null,
		text: options.text,
		assignee: options.assignee ?? null,
		dueDate: options.dueDate ?? null,
		status: options.status ?? 'open',
		confidence: options.confidence ?? 1,
		recurrence: options.recurrence ?? 'none',
		...(options.projectId ? { projectId: options.projectId } : {}),
		vaultId: getCurrentVaultId(),
		createdAt: now,
		updatedAt: now
	};
	updateDoc((d) => {
		if (!d.actionItems) d.actionItems = {};
		d.actionItems[item.id] = item;
		// Also record the id on the source memory for fast lookup.
		if (options.memoryObjectId) {
			const memory = d.memoryObjects[options.memoryObjectId];
			if (memory && !memory.actionItems.includes(item.id)) {
				memory.actionItems.push(item.id);
			}
		}
	});
	return item;
}

export function updateActionItemStatus(id: string, status: ActionItemStatus): void {
	updateDoc((d) => {
		const item = d.actionItems?.[id];
		if (item) {
			item.status = status;
			item.updatedAt = Date.now();
			writeBackNoteTask(d, item, { checked: status === 'done' });
		}
	});
}

export function updateActionItem(
	id: string,
	updates: {
		text?: string;
		assignee?: string | null;
		dueDate?: string | null;
		recurrence?: Recurrence;
	}
): void {
	updateDoc((d) => {
		const item = d.actionItems?.[id];
		if (!item) return;
		if (updates.text !== undefined) item.text = updates.text;
		if (updates.assignee !== undefined) item.assignee = updates.assignee;
		if (updates.dueDate !== undefined) item.dueDate = updates.dueDate;
		if (updates.recurrence !== undefined) item.recurrence = updates.recurrence;
		item.updatedAt = Date.now();
		writeBackNoteTask(d, item, { text: updates.text, assignee: updates.assignee, dueDate: updates.dueDate });
	});
}

/**
 * Compute the next occurrence date for a recurring action item.
 * Input is an ISO YYYY-MM-DD and a recurrence. Returns the next
 * ISO date; 'none' is a no-op and returns the input unchanged.
 *
 * Uses local-timezone Date arithmetic so "next week" from 2026-04-08
 * Wednesday is 2026-04-15 Wednesday, not something offset by hours
 * through UTC.
 */
export function nextOccurrence(isoDate: string, recurrence: Recurrence): string {
	if (recurrence === 'none') return isoDate;
	const parts = isoDate.split('-').map((n) => parseInt(n, 10));
	if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return isoDate;
	const [y, m, d] = parts;
	const date = new Date(y, m - 1, d);

	switch (recurrence) {
		case 'daily':
			date.setDate(date.getDate() + 1);
			break;
		case 'weekly':
			date.setDate(date.getDate() + 7);
			break;
		case 'monthly':
			date.setMonth(date.getMonth() + 1);
			break;
		case 'yearly':
			date.setFullYear(date.getFullYear() + 1);
			break;
	}

	const yy = date.getFullYear();
	const mm = String(date.getMonth() + 1).padStart(2, '0');
	const dd = String(date.getDate()).padStart(2, '0');
	return `${yy}-${mm}-${dd}`;
}

/**
 * Complete a recurring action item: mark the current occurrence as
 * done and create a new open occurrence dated at the next
 * recurrence step. Non-recurring items just transition to 'done'.
 *
 * Called from UI when the user checks off a recurring item.
 */
export function completeRecurring(id: string): void {
	if (!doc) return;
	const current = doc.actionItems?.[id];
	if (!current) return;

	// Non-recurring: just mark done.
	if (current.recurrence === 'none') {
		updateActionItemStatus(id, 'done');
		return;
	}

	// Recurring: mark done AND create the next occurrence.
	const nextDue = current.dueDate
		? nextOccurrence(current.dueDate, current.recurrence)
		: null;

	updateActionItemStatus(id, 'done');
	addActionItem({
		memoryObjectId: current.memoryObjectId,
		text: current.text,
		assignee: current.assignee,
		dueDate: nextDue,
		confidence: current.confidence,
		recurrence: current.recurrence
	});
}

/**
 * Roll any overdue recurring items forward to the NEXT occurrence that
 * is today or in the future. Called on app boot AND periodically while
 * the app is running (see layout's setInterval) so long-lived tabs
 * don't miss rollover just because they were never reloaded.
 *
 * Only affects items with status 'open' or 'in_progress' — done /
 * cancelled items are left alone. The overdue item is kept at its
 * original date so the user still sees they missed it; a single new
 * occurrence is created at the next valid date.
 *
 * Idempotency: if an occurrence at the target date already exists
 * (same text + recurrence + vault), we skip creation. This means
 * calling this function many times in quick succession is safe.
 *
 * Important: advances `nextOccurrence` in a loop until we reach a
 * date ≥ today, so a daily item that's 30 days overdue produces a
 * single new occurrence dated tomorrow, not a chain of 30 backfilled
 * items. Bounded to 1000 iterations as a cheap runaway guard.
 */
export function rolloverRecurringActionItems(): void {
	if (!doc) return;
	const today = todayIso();
	const toCreate: Array<{
		memoryObjectId: string | null;
		text: string;
		assignee: string | null;
		dueDate: string;
		confidence: number;
		recurrence: Recurrence;
		sourceId: string;
	}> = [];

	for (const item of Object.values(doc.actionItems ?? {})) {
		if (item.recurrence === 'none') continue;
		if (item.status !== 'open' && item.status !== 'in_progress') continue;
		if (!item.dueDate || item.dueDate >= today) continue;

		// Advance to the first recurrence step that's today or later.
		let nextDue = nextOccurrence(item.dueDate, item.recurrence);
		let guard = 0;
		while (nextDue < today && guard++ < 1000) {
			nextDue = nextOccurrence(nextDue, item.recurrence);
		}

		// Only create a rollover if there isn't already a later
		// occurrence of the same text in the same vault.
		const alreadyHasNext = Object.values(doc.actionItems ?? {}).some(
			(other) =>
				other.vaultId === item.vaultId &&
				other.text === item.text &&
				other.recurrence === item.recurrence &&
				other.dueDate === nextDue
		);
		if (alreadyHasNext) continue;

		toCreate.push({
			memoryObjectId: item.memoryObjectId,
			text: item.text,
			assignee: item.assignee,
			dueDate: nextDue,
			confidence: item.confidence,
			recurrence: item.recurrence,
			sourceId: item.id
		});
	}

	for (const seed of toCreate) {
		addActionItem({
			memoryObjectId: seed.memoryObjectId,
			text: seed.text,
			assignee: seed.assignee,
			dueDate: seed.dueDate,
			confidence: seed.confidence,
			recurrence: seed.recurrence
		});
	}
}

export function deleteActionItem(id: string): void {
	updateDoc((d) => {
		const item = d.actionItems?.[id];
		if (!item) return;
		// A checkbox in a note: its line goes too (kept for undo), or the
		// next reconcile would bring the to-do back.
		if (isNoteTaskId(id) && item.memoryObjectId) {
			const memory = d.memoryObjects[item.memoryObjectId];
			const removed = memory && removeTaskFromBody(memory.id, plainText(memory.bodyMarkdown), id);
			if (memory && removed) {
				removedTaskLines.set(id, { line: removed.line, text: removed.text });
				setMemoryText(d, memory.id, 'bodyMarkdown', removed.body);
				memory.updatedAt = Date.now();
			}
		}
		if (item.memoryObjectId) {
			const memory = d.memoryObjects[item.memoryObjectId];
			if (memory) {
				memory.actionItems = memory.actionItems.filter((x) => x !== id);
			}
		}
		delete d.actionItems![id];
	});
}

/**
 * Restore an action item exactly as it was, preserving its id. Used
 * by the undo stack — a plain addActionItem would generate a new id
 * and break any existing references (e.g. the source memory's
 * actionItems array).
 */
export function restoreActionItem(item: ActionItem): void {
	updateDoc((d) => {
		if (!d.actionItems) d.actionItems = {};
		d.actionItems[item.id] = deepCopy(item);
		// A note checkbox deleted from /actions: put its line back.
		const removed = removedTaskLines.get(item.id);
		if (isNoteTaskId(item.id) && item.memoryObjectId && removed) {
			const memory = d.memoryObjects[item.memoryObjectId];
			const body = memory ? plainText(memory.bodyMarkdown) : '';
			if (memory && !parseNoteTasks(memory.id, body).some((t) => t.id === item.id)) {
				setMemoryText(d, memory.id, 'bodyMarkdown', insertLine(body, removed.line, removed.text));
				memory.updatedAt = Date.now();
			}
			removedTaskLines.delete(item.id);
			return;
		}
		if (item.memoryObjectId) {
			const memory = d.memoryObjects[item.memoryObjectId];
			if (memory && !memory.actionItems.includes(item.id)) {
				memory.actionItems.push(item.id);
			}
		}
	});
}

// ============ Note checkboxes as to-dos ($lib/note-tasks) ============

const isNoteTaskId = (id: string) => id.startsWith('nt-');

// Lines removed by deleting a note to-do, for undo (in memory, like the undo stack).
const removedTaskLines = new Map<string, { line: number; text: string }>();

/** Whether checkboxes in notes become to-dos on this device (Settings → To-dos). */
export function noteTasksEnabled(): boolean {
	try {
		return localStorage.getItem('kurumi-note-tasks') !== 'off';
	} catch {
		return true;
	}
}

export function setNoteTasksEnabled(on: boolean): void {
	try {
		localStorage.setItem('kurumi-note-tasks', on ? 'on' : 'off');
	} catch {
		// Private mode: stays on for this session.
	}
	if (on) {
		reconciledBodies.clear();
		scheduleNoteTaskSync(0);
	}
}

/**
 * Write a change made to a note to-do (on /actions) into its checkbox line,
 * inside the same change. Editing the text gives the task a new id: the item
 * moves to it, so its status and project stay.
 */
function writeBackNoteTask(d: KurumiDocument, item: ActionItem, change: TaskChange): void {
	if (!isNoteTaskId(item.id) || !item.memoryObjectId) return;
	const memory = d.memoryObjects[item.memoryObjectId];
	if (!memory) return;
	const body = plainText(memory.bodyMarkdown);
	const before = parseNoteTasks(memory.id, body).find((t) => t.id === item.id);
	const next = updateTaskInBody(memory.id, body, item.id, change);
	if (!before || next === null || next === body) return;
	setMemoryText(d, memory.id, 'bodyMarkdown', next);
	memory.updatedAt = Date.now();
	const after = parseNoteTasks(memory.id, next).find((t) => t.line === before.line);
	if (after && after.id !== item.id && !d.actionItems![after.id]) {
		const moved = deepCopy({ ...item, id: after.id }) as ActionItem;
		delete d.actionItems![item.id];
		d.actionItems![after.id] = moved;
	}
}

// Body each note had when its to-dos were last reconciled ('' once deleted).
const reconciledBodies = new Map<string, string>();
let noteTaskTimer: ReturnType<typeof setTimeout> | undefined;
let noteTaskSubscribed = false;

function scheduleNoteTaskSync(delay = 800): void {
	clearTimeout(noteTaskTimer);
	noteTaskTimer = setTimeout(reconcileNoteTasks, delay);
}

/** Start keeping note checkboxes and to-dos in step (once, after the database loads). */
export function startNoteTaskSync(): void {
	if (noteTaskSubscribed) return;
	noteTaskSubscribed = true;
	docStore.subscribe((d) => {
		if (d) scheduleNoteTaskSync();
	});
}

/**
 * Make the to-dos match the checkbox lines of every note whose body changed
 * since the last run: new lines become to-dos, changed lines update theirs,
 * and removed lines (or deleted notes) remove theirs. Ids come from the
 * lines, so every device arrives at the same items.
 */
export function reconcileNoteTasks(): void {
	if (!doc || batchDepth > 0 || !noteTasksEnabled()) return;
	const memories = memoriesView();
	const changed: MemoryObject[] = [];
	for (const memory of Object.values(memories)) {
		const body = memory.deletedAt || memory.type === 'canvas' ? '' : (memory.bodyMarkdown ?? '');
		if (reconciledBodies.get(memory.id) === body) continue;
		changed.push(memory);
	}
	const items = Object.values(doc.actionItems ?? {});
	const orphans = items.filter((item) => isNoteTaskId(item.id) && (!item.memoryObjectId || !memories[item.memoryObjectId]));
	if (changed.length === 0 && orphans.length === 0) return;

	type Plan = { memory: MemoryObject; tasks: ParsedTask[]; existing: ActionItem[] };
	const byMemory = new Map<string, ActionItem[]>();
	for (const item of items) {
		if (!isNoteTaskId(item.id) || !item.memoryObjectId) continue;
		const list = byMemory.get(item.memoryObjectId) ?? [];
		list.push(item);
		byMemory.set(item.memoryObjectId, list);
	}
	const plans: Plan[] = [];
	for (const memory of changed) {
		const body = memory.deletedAt || memory.type === 'canvas' ? '' : (memory.bodyMarkdown ?? '');
		const tasks = body.includes('[') ? parseNoteTasks(memory.id, body) : [];
		const existing = byMemory.get(memory.id) ?? [];
		reconciledBodies.set(memory.id, body);
		if (tasks.length || existing.length) plans.push({ memory, tasks, existing });
	}

	// Only touch the document when something differs (no empty changes).
	const differs = (item: ActionItem | undefined, fields: ReturnType<typeof fieldsFromTask>, vaultId: string) =>
		!item ||
		item.text !== fields.text ||
		item.dueDate !== fields.dueDate ||
		item.assignee !== fields.assignee ||
		item.status !== fields.status ||
		item.vaultId !== vaultId;
	const work = plans.filter(({ memory, tasks, existing }) => {
		const ids = new Set(tasks.map((t) => t.id));
		if (existing.some((item) => !ids.has(item.id))) return true;
		return tasks.some((task) => {
			const item = doc.actionItems?.[task.id];
			return differs(item, fieldsFromTask(task, item ?? null), memory.vaultId);
		});
	});
	if (work.length === 0 && orphans.length === 0) return;

	updateDoc((d) => {
		if (!d.actionItems) d.actionItems = {};
		const now = Date.now();
		for (const { memory, tasks, existing } of work) {
			const ids = new Set(tasks.map((t) => t.id));
			for (const item of existing) if (!ids.has(item.id)) delete d.actionItems[item.id];
			for (const task of tasks) {
				const item = d.actionItems[task.id];
				const fields = fieldsFromTask(task, item ? { text: item.text, dueDate: item.dueDate, assignee: item.assignee, status: item.status } : null);
				if (!differs(item, fields, memory.vaultId)) continue;
				if (item) {
					item.text = fields.text;
					item.dueDate = fields.dueDate;
					item.assignee = fields.assignee;
					item.status = fields.status;
					item.vaultId = memory.vaultId;
					item.updatedAt = now;
				} else {
					d.actionItems[task.id] = {
						id: task.id,
						memoryObjectId: memory.id,
						text: fields.text,
						assignee: fields.assignee,
						dueDate: fields.dueDate,
						status: fields.status,
						confidence: 1,
						recurrence: 'none',
						vaultId: memory.vaultId,
						createdAt: now,
						updatedAt: now
					};
				}
			}
		}
		for (const item of orphans) delete d.actionItems[item.id];
	});
}

// ============ Flashcard CRUD + SM-2 ============

// --- Work resources: projects, decisions, questions, meeting series ---------

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const PROJECT_STATUS_ORDER: Record<ProjectStatus, number> = { active: 0, paused: 1, done: 2, archived: 3 };

// Projects in the current vault: active first, then by name.
export const projects: Readable<Project[]> = derived([docStore, currentVaultId], ([$doc, $vaultId]) =>
	Object.values($doc?.projects ?? {})
		.filter((p) => p.vaultId === $vaultId)
		.sort((a, b) => PROJECT_STATUS_ORDER[a.status] - PROJECT_STATUS_ORDER[b.status] || a.name.localeCompare(b.name))
);

// Decisions in the current vault, newest first.
export const decisions: Readable<Decision[]> = derived([docStore, currentVaultId], ([$doc, $vaultId]) =>
	Object.values($doc?.decisions ?? {})
		.filter((d) => d.vaultId === $vaultId)
		.sort((a, b) => b.decidedOn.localeCompare(a.decidedOn) || b.createdAt - a.createdAt)
);

// Questions in the current vault, newest first.
export const questions: Readable<Question[]> = derived([docStore, currentVaultId], ([$doc, $vaultId]) =>
	Object.values($doc?.questions ?? {})
		.filter((q) => q.vaultId === $vaultId)
		.sort((a, b) => b.createdAt - a.createdAt)
);

export const meetingSeries: Readable<MeetingSeries[]> = derived([docStore, currentVaultId], ([$doc, $vaultId]) =>
	Object.values($doc?.meetingSeries ?? {})
		.filter((m) => m.vaultId === $vaultId)
		.sort((a, b) => a.name.localeCompare(b.name))
);

/** The project a note is in (first name on it that is a project), if any. */
export function projectForMemory(memory: MemoryObject | undefined): Project | undefined {
	if (!memory || !doc?.projects) return undefined;
	const all = Object.values(doc.projects).filter((p) => p.vaultId === memory.vaultId);
	for (const name of memory.projects ?? []) {
		const hit = all.find((p) => sameName(p.name, name));
		if (hit) return hit;
	}
	return undefined;
}

/** Whether an action item belongs to a project, directly or via its source note. */
export function actionItemInProject(item: ActionItem, project: Project): boolean {
	if (item.projectId) return item.projectId === project.id;
	const memory = item.memoryObjectId ? memoriesView()[item.memoryObjectId] : undefined;
	return !!memory?.projects?.some((n) => sameName(n, project.name));
}

/**
 * Whether a decision/question belongs to a project: set directly, or (when
 * it has none) through the note it came from, e.g. a meeting that was
 * tagged with the project after the question was logged.
 */
export function recordInProject(rec: { projectId: string | null; memoryId: string | null }, project: Project): boolean {
	if (rec.projectId) return rec.projectId === project.id;
	const memory = rec.memoryId ? memoriesView()[rec.memoryId] : undefined;
	return !!memory?.projects?.some((n) => sameName(n, project.name));
}

export function addProject(name: string, options: Partial<Pick<Project, 'status' | 'owner' | 'dueDate' | 'description'>> = {}): Project {
	const now = Date.now();
	const project: Project = {
		id: generateId(),
		name: name.trim(),
		status: options.status ?? 'active',
		owner: options.owner ?? null,
		dueDate: options.dueDate ?? null,
		description: options.description ?? '',
		vaultId: getCurrentVaultId(),
		createdAt: now,
		updatedAt: now
	};
	updateDoc((d) => {
		if (!d.projects) d.projects = {};
		d.projects[project.id] = project;
	});
	return project;
}

/**
 * Update a project. Renaming also renames it on every note that links to
 * it (notes link by name).
 */
export function updateProject(
	id: string,
	updates: Partial<Pick<Project, 'name' | 'status' | 'owner' | 'dueDate' | 'description'>>
): void {
	updateDoc((d) => {
		const project = d.projects?.[id];
		if (!project) return;
		const oldName = project.name;
		for (const key of ['status', 'owner', 'dueDate', 'description'] as const) {
			if (updates[key] !== undefined) (project as Record<string, unknown>)[key] = updates[key];
		}
		const newName = updates.name?.trim();
		if (newName && newName !== oldName) {
			project.name = newName;
			for (const memory of Object.values(d.memoryObjects)) {
				if (memory.vaultId !== project.vaultId || !memory.projects) continue;
				const i = memory.projects.findIndex((n) => sameName(n, oldName));
				if (i !== -1) memory.projects.splice(i, 1, newName);
			}
		}
		project.updatedAt = Date.now();
	});
}

/** Delete a project. Its notes, to-dos and records stay, just unlinked. */
export function deleteProject(id: string): Project | undefined {
	const project = doc?.projects?.[id];
	if (!project) return undefined;
	const snapshot = deepCopy(project);
	updateDoc((d) => {
		delete d.projects[id];
		for (const item of Object.values(d.actionItems ?? {})) if (item.projectId === id) item.projectId = null;
		for (const rec of Object.values(d.decisions ?? {})) if (rec.projectId === id) rec.projectId = null;
		for (const rec of Object.values(d.questions ?? {})) if (rec.projectId === id) rec.projectId = null;
		for (const rec of Object.values(d.meetingSeries ?? {})) if (rec.projectId === id) rec.projectId = null;
	});
	return snapshot;
}

export function restoreProject(project: Project): void {
	updateDoc((d) => {
		if (!d.projects) d.projects = {};
		d.projects[project.id] = deepCopy(project);
	});
}

/** Link or unlink a note and a project (by name, like extraction does). */
export function setMemoryInProject(memoryId: string, projectName: string, inProject: boolean): void {
	updateDoc((d) => {
		const memory = d.memoryObjects[memoryId];
		if (!memory) return;
		if (!memory.projects) memory.projects = [];
		const i = memory.projects.findIndex((n) => sameName(n, projectName));
		if (inProject && i === -1) memory.projects.push(projectName);
		if (!inProject && i !== -1) memory.projects.splice(i, 1);
		memory.updatedAt = Date.now();
	});
}

export function setActionItemProject(id: string, projectId: string | null): void {
	updateDoc((d) => {
		const item = d.actionItems?.[id];
		if (!item) return;
		item.projectId = projectId;
		item.updatedAt = Date.now();
	});
}

export function addDecision(options: {
	text: string;
	rationale?: string;
	decidedOn?: string;
	decidedBy?: string[];
	memoryId?: string | null;
	projectId?: string | null;
}): Decision {
	const now = Date.now();
	const memory = options.memoryId ? memoriesView()[options.memoryId] : undefined;
	const decision: Decision = {
		id: generateId(),
		text: options.text.trim(),
		rationale: options.rationale ?? '',
		decidedOn: options.decidedOn ?? todayIso(),
		decidedBy: options.decidedBy ?? [],
		memoryId: options.memoryId ?? null,
		projectId: options.projectId !== undefined ? options.projectId : (projectForMemory(memory)?.id ?? null),
		vaultId: memory?.vaultId ?? getCurrentVaultId(),
		createdAt: now,
		updatedAt: now
	};
	updateDoc((d) => {
		if (!d.decisions) d.decisions = {};
		d.decisions[decision.id] = decision;
	});
	return decision;
}

export function updateDecision(
	id: string,
	updates: Partial<Pick<Decision, 'text' | 'rationale' | 'decidedOn' | 'decidedBy' | 'projectId'>>
): void {
	updateDoc((d) => {
		const rec = d.decisions?.[id];
		if (!rec) return;
		for (const [key, value] of Object.entries(updates)) if (value !== undefined) (rec as Record<string, unknown>)[key] = value;
		rec.updatedAt = Date.now();
	});
}

export function addQuestion(options: {
	text: string;
	assignee?: string | null;
	memoryId?: string | null;
	projectId?: string | null;
}): Question {
	const now = Date.now();
	const memory = options.memoryId ? memoriesView()[options.memoryId] : undefined;
	const question: Question = {
		id: generateId(),
		text: options.text.trim(),
		status: 'open',
		assignee: options.assignee ?? null,
		answer: '',
		answerMemoryId: null,
		memoryId: options.memoryId ?? null,
		projectId: options.projectId !== undefined ? options.projectId : (projectForMemory(memory)?.id ?? null),
		vaultId: memory?.vaultId ?? getCurrentVaultId(),
		createdAt: now,
		updatedAt: now,
		resolvedAt: null
	};
	updateDoc((d) => {
		if (!d.questions) d.questions = {};
		d.questions[question.id] = question;
	});
	return question;
}

export function updateQuestion(
	id: string,
	updates: Partial<Pick<Question, 'text' | 'status' | 'assignee' | 'answer' | 'answerMemoryId' | 'projectId'>>
): void {
	updateDoc((d) => {
		const rec = d.questions?.[id];
		if (!rec) return;
		for (const [key, value] of Object.entries(updates)) if (value !== undefined) (rec as Record<string, unknown>)[key] = value;
		if (updates.status) rec.resolvedAt = updates.status === 'open' ? null : Date.now();
		rec.updatedAt = Date.now();
	});
}

type WorkCollection = 'decisions' | 'questions' | 'meetingSeries';

/** Delete a decision/question/series; returns it for undo (restoreRecord). */
export function deleteRecord<T extends Decision | Question | MeetingSeries>(collection: WorkCollection, id: string): T | undefined {
	const rec = (doc?.[collection] as Record<string, T> | undefined)?.[id];
	if (!rec) return undefined;
	const snapshot = deepCopy(rec);
	updateDoc((d) => {
		delete (d[collection] as Record<string, T>)[id];
	});
	return snapshot;
}

export function restoreRecord<T extends Decision | Question | MeetingSeries>(collection: WorkCollection, rec: T): void {
	updateDoc((d) => {
		if (!d[collection]) (d as Record<string, unknown>)[collection] = {};
		(d[collection] as Record<string, T>)[rec.id] = deepCopy(rec);
	});
}

/**
 * Turn a processed meeting's decisions and unresolved questions into log
 * entries (each at most once per note, so re-processing doesn't duplicate).
 */
export function promoteMeetingRecords(memoryId: string): void {
	const memory = memoriesView()[memoryId];
	if (!memory) return;
	const decided = new Set(Object.values(doc!.decisions ?? {}).filter((x) => x.memoryId === memoryId).map((x) => x.text));
	const asked = new Set(Object.values(doc!.questions ?? {}).filter((x) => x.memoryId === memoryId).map((x) => x.text));
	const day = new Date(memory.capturedAt || memory.createdAt).toISOString().slice(0, 10);
	for (const text of memory.decisions ?? []) {
		if (text.trim() && !decided.has(text.trim())) {
			addDecision({ text, memoryId, decidedOn: day, decidedBy: [...(memory.participants ?? [])] });
		}
	}
	for (const text of memory.meetingExtras?.unresolvedQuestions ?? []) {
		if (text.trim() && !asked.has(text.trim())) addQuestion({ text, memoryId });
	}
}

export function addMeetingSeries(options: {
	name: string;
	people?: string[];
	cadence?: MeetingCadence;
	projectId?: string | null;
}): MeetingSeries {
	const now = Date.now();
	const series: MeetingSeries = {
		id: generateId(),
		name: options.name.trim(),
		people: options.people ?? [],
		cadence: options.cadence ?? 'weekly',
		projectId: options.projectId ?? null,
		agenda: [],
		vaultId: getCurrentVaultId(),
		createdAt: now,
		updatedAt: now
	};
	updateDoc((d) => {
		if (!d.meetingSeries) d.meetingSeries = {};
		d.meetingSeries[series.id] = series;
	});
	return series;
}

export function updateMeetingSeries(
	id: string,
	updates: Partial<Pick<MeetingSeries, 'name' | 'people' | 'cadence' | 'projectId'>>
): void {
	updateDoc((d) => {
		const rec = d.meetingSeries?.[id];
		if (!rec) return;
		if (updates.name !== undefined) rec.name = updates.name;
		if (updates.cadence !== undefined) rec.cadence = updates.cadence;
		if (updates.projectId !== undefined) rec.projectId = updates.projectId;
		if (updates.people !== undefined) {
			rec.people.splice(0, rec.people.length);
			for (const p of updates.people) rec.people.push(p);
		}
		rec.updatedAt = Date.now();
	});
}

export function addAgendaItem(seriesId: string, text: string): void {
	updateDoc((d) => {
		const rec = d.meetingSeries?.[seriesId];
		if (!rec || !text.trim()) return;
		const item: AgendaItem = { id: generateId(), text: text.trim(), addedAt: Date.now(), meetingId: null };
		rec.agenda.push(item);
		rec.updatedAt = Date.now();
	});
}

/** Remove an agenda item. Returns what to hand to restoreAgendaItem to put it back, or null. */
export function removeAgendaItem(seriesId: string, itemId: string): { item: AgendaItem; at: number } | null {
	let removed: { item: AgendaItem; at: number } | null = null;
	updateDoc((d) => {
		const rec = d.meetingSeries?.[seriesId];
		if (!rec) return;
		const i = rec.agenda.findIndex((a) => a.id === itemId);
		if (i === -1) return;
		removed = { item: { ...rec.agenda[i] }, at: i };
		rec.agenda.splice(i, 1);
		rec.updatedAt = Date.now();
	});
	return removed;
}

/** Put a removed agenda item back where it was (or at the end, if the agenda got shorter since). */
export function restoreAgendaItem(seriesId: string, removed: { item: AgendaItem; at: number }): void {
	updateDoc((d) => {
		const rec = d.meetingSeries?.[seriesId];
		if (!rec || rec.agenda.some((a) => a.id === removed.item.id)) return;
		rec.agenda.splice(Math.min(removed.at, rec.agenda.length), 0, { ...removed.item });
		rec.updatedAt = Date.now();
	});
}

/**
 * Start the next meeting of a series: a new note with the open agenda,
 * open to-dos with the people in it, and open questions (for them or the
 * series' project). The agenda items are marked as covered by this note.
 */
export function startSeriesMeeting(seriesId: string): MemoryObject | undefined {
	const series = doc?.meetingSeries?.[seriesId];
	if (!series) return undefined;
	const today = todayIso();
	const project = series.projectId ? doc!.projects?.[series.projectId] : undefined;
	const withPeople = (name: string | null) => !!name && series.people.some((p) => sameName(p, name));
	const openAgenda = series.agenda.filter((a) => !a.meetingId);
	const todos = Object.values(doc!.actionItems ?? {}).filter(
		(a) =>
			a.vaultId === series.vaultId &&
			(a.status === 'open' || a.status === 'in_progress') &&
			(withPeople(a.assignee) || (project && actionItemInProject(a, project)))
	);
	const openQuestions = Object.values(doc!.questions ?? {}).filter(
		(q) =>
			q.vaultId === series.vaultId &&
			q.status === 'open' &&
			(withPeople(q.assignee) || (project && recordInProject(q, project)))
	);

	const lines = ['## Agenda', ''];
	// Plain bullets: checkboxes would be to-dos ($lib/note-tasks).
	if (openAgenda.length) for (const a of openAgenda) lines.push(`- ${a.text}`);
	else lines.push('- ');
	if (todos.length) {
		lines.push('', '## Open to-dos', '');
		for (const a of todos) lines.push(`- ${a.text}${a.assignee ? ` (@${a.assignee})` : ''}${a.dueDate ? ` · due ${a.dueDate}` : ''}`);
	}
	if (openQuestions.length) {
		lines.push('', '## Open questions', '');
		for (const q of openQuestions) lines.push(`- ${q.text}${q.assignee ? ` (@${q.assignee})` : ''}`);
	}
	lines.push('', '## Notes', '', '', '## Decisions', '', '', '## Next steps', '');

	const memory = createMemoryObject({
		title: `${series.name} — ${today}`,
		bodyMarkdown: lines.join('\n'),
		folderId: null,
		vaultId: series.vaultId
	});
	memory.seriesId = series.id;
	if (project) memory.projects = [project.name];
	memory.participants = [...series.people];
	updateDoc((d) => {
		d.memoryObjects[memory.id] = toStored(memory, d);
		const rec = d.meetingSeries[seriesId];
		for (const item of rec.agenda) if (!item.meetingId) item.meetingId = memory.id;
		rec.updatedAt = Date.now();
	});
	return memory;
}

/** Meeting notes of a series, newest first. */
export function seriesMeetings(seriesId: string): MemoryObject[] {
	return Object.values(memoriesView())
		.filter((m) => m.seriesId === seriesId && !m.deletedAt)
		.sort((a, b) => b.createdAt - a.createdAt);
}

// ---------------------------------------------------------------------------
// Study: toggles as cards (src/lib/study). The cards' text is read from the
// notes; what is stored is only what is remembered of each, and day totals.
// ---------------------------------------------------------------------------

/** What is remembered of every studied card, by toggle id (all vaults). */
export const studyCards: Readable<Record<string, StudyCardRecord>> = derived(docStore, ($doc) => ($doc?.studyCards ?? {}) as Record<string, StudyCardRecord>);

/** Every day studied, per device. */
export const studyDays: Readable<StudyDayRecord[]> = derived(docStore, ($doc) => Object.values(($doc?.studyDays ?? {}) as Record<string, StudyDayRecord>));

export const studySettings: Readable<StudySettings> = derived(docStore, ($doc) => ({ ...($doc?.studySettings ?? {}) }) as StudySettings);

export function setStudySettings(patch: StudySettings): void {
	updateDoc((d) => {
		if (!d.studySettings) d.studySettings = {};
		for (const [key, value] of Object.entries(patch)) {
			if (value === undefined) delete (d.studySettings as Record<string, unknown>)[key];
			else (d.studySettings as Record<string, unknown>)[key] = value;
		}
	});
}

/**
 * A card was answered: keep its new memory, and add the answer to this
 * device's totals for the day, in one change.
 */
export function saveStudyReview(
	card: { id: string; noteId: string; vaultId: string; memory: Record<string, unknown>; seen: string },
	day: { id: string; date: string; remembered: boolean; learned: boolean; points: number }
): void {
	const now = Date.now();
	updateDoc((d) => {
		if (!d.studyCards) d.studyCards = {};
		const existing = d.studyCards[card.id];
		if (existing) {
			existing.noteId = card.noteId;
			existing.vaultId = card.vaultId;
			existing.memory = card.memory;
			existing.seen = card.seen;
			existing.updatedAt = now;
		} else {
			d.studyCards[card.id] = { ...card, createdAt: now, updatedAt: now };
		}
		if (!d.studyDays) d.studyDays = {};
		const total = d.studyDays[day.id];
		if (total) {
			total.reviews += 1;
			total.remembered += day.remembered ? 1 : 0;
			total.learned += day.learned ? 1 : 0;
			total.points += day.points;
			total.updatedAt = now;
		} else {
			d.studyDays[day.id] = { id: day.id, date: day.date, reviews: 1, remembered: day.remembered ? 1 : 0, learned: day.learned ? 1 : 0, points: day.points, updatedAt: now };
		}
	});
}

/**
 * Change a card's record: switch it off or on, take its text as learned
 * (`seen`), or forget what was learned (`memory: null`). Makes the record
 * if the card was never studied.
 */
export function updateStudyCard(
	card: { id: string; noteId: string; vaultId: string },
	patch: { off?: boolean; seen?: string; memory?: null }
): void {
	const now = Date.now();
	updateDoc((d) => {
		if (!d.studyCards) d.studyCards = {};
		const record = d.studyCards[card.id] ?? (d.studyCards[card.id] = { id: card.id, noteId: card.noteId, vaultId: card.vaultId, seen: patch.seen ?? '', createdAt: now, updatedAt: now });
		if (patch.off !== undefined) {
			if (patch.off) record.off = true;
			else delete record.off;
		}
		if (patch.seen !== undefined) record.seen = patch.seen;
		if (patch.memory === null) delete record.memory;
		record.updatedAt = now;
	});
}

/** Forget cards for good (ones whose toggle is gone). */
export function deleteStudyCards(ids: string[]): void {
	if (ids.length === 0) return;
	updateDoc((d) => {
		for (const id of ids) if (d.studyCards?.[id]) delete d.studyCards[id];
	});
}

// ---------------------------------------------------------------------------
// Practice exams (src/lib/study/exercises.ts): PDFs whose exercises are solved
// and repeated. The file lives in a note as an attachment, so sync, export and
// backups carry it; the records say where the exercises are and how they go.
// ---------------------------------------------------------------------------

export const exams: Readable<Exam[]> = derived([docStore, docCurrentVaultId], ([$doc, $vaultId]) =>
	Object.values(($doc?.exams ?? {}) as Record<string, Exam>)
		.filter((e) => e.vaultId === $vaultId)
		.sort((a, b) => a.createdAt - b.createdAt)
);

export const exercises: Readable<Exercise[]> = derived([docStore, docCurrentVaultId], ([$doc, $vaultId]) =>
	Object.values(($doc?.exercises ?? {}) as Record<string, Exercise>)
		.filter((e) => e.vaultId === $vaultId && !!$doc?.exams?.[e.examId])
		.sort((a, b) => (a.parts[0]?.page ?? 0) - (b.parts[0]?.page ?? 0) || (a.parts[0]?.rect[1] ?? 0) - (b.parts[0]?.rect[1] ?? 0))
);

export function addExam(exam: Pick<Exam, 'ref' | 'name' | 'noteId' | 'pages'>, found: Pick<Exercise, 'label' | 'type' | 'parts'>[] = []): Exam {
	const now = Date.now();
	const vaultId = getCurrentVaultId();
	const record: Exam = { id: generateId(), vaultId, createdAt: now, updatedAt: now, ...exam };
	updateDoc((d) => {
		if (!d.exams) d.exams = {};
		if (!d.exercises) d.exercises = {};
		d.exams[record.id] = deepCopy(record);
		found.forEach((exercise, at) => {
			const id = generateId();
			d.exercises![id] = deepCopy({ id, examId: record.id, vaultId, createdAt: now + at, updatedAt: now, ...exercise });
		});
	});
	return record;
}

export function addExercise(exercise: Pick<Exercise, 'examId' | 'label' | 'type' | 'parts'>): Exercise {
	const now = Date.now();
	const record: Exercise = { id: generateId(), vaultId: getCurrentVaultId(), createdAt: now, updatedAt: now, ...exercise };
	updateDoc((d) => {
		if (!d.exercises) d.exercises = {};
		d.exercises[record.id] = deepCopy(record);
	});
	return record;
}

export function updateExercise(id: string, patch: Partial<Pick<Exercise, 'label' | 'type' | 'parts' | 'off'>> & { solutionRef?: string | null; memory?: null }): void {
	updateDoc((d) => {
		const exercise = d.exercises?.[id];
		if (!exercise) return;
		if (patch.label !== undefined) exercise.label = patch.label;
		if (patch.type !== undefined) exercise.type = patch.type;
		if (patch.parts !== undefined) exercise.parts = deepCopy(patch.parts);
		if (patch.off !== undefined) {
			if (patch.off) exercise.off = true;
			else delete exercise.off;
		}
		if (patch.solutionRef === null) delete exercise.solutionRef;
		else if (patch.solutionRef !== undefined) exercise.solutionRef = patch.solutionRef;
		if (patch.memory === null) delete exercise.memory;
		exercise.updatedAt = Date.now();
	});
}

/** Give every exercise of one type another name (which merges the two when that name is in use). */
export function renameExerciseType(from: string, to: string): void {
	const vaultId = getCurrentVaultId();
	const same = (value: string) => value.trim().toLowerCase() === from.trim().toLowerCase();
	updateDoc((d) => {
		for (const exercise of Object.values(d.exercises ?? {})) {
			if (exercise.vaultId === vaultId && same(String(exercise.type ?? ''))) {
				exercise.type = to.trim();
				exercise.updatedAt = Date.now();
			}
		}
	});
}

export function deleteExercise(id: string): Exercise | null {
	const removed = doc?.exercises?.[id] ? deepCopy(doc.exercises[id]) : null;
	updateDoc((d) => {
		if (d.exercises) delete d.exercises[id];
	});
	return removed;
}

export function restoreExercise(exercise: Exercise): void {
	updateDoc((d) => {
		if (!d.exercises) d.exercises = {};
		d.exercises[exercise.id] = deepCopy(exercise);
	});
}

/** Remove an exam and its exercises. The note with the file stays. Returns what was removed, for undo. */
export function deleteExam(id: string): { exam: Exam; exercises: Exercise[] } | null {
	const exam = doc?.exams?.[id] ? deepCopy(doc.exams[id]) : null;
	if (!exam) return null;
	const own = Object.values(doc?.exercises ?? {})
		.filter((e) => e.examId === id)
		.map((e) => deepCopy(e));
	updateDoc((d) => {
		if (d.exams) delete d.exams[id];
		for (const exercise of own) if (d.exercises) delete d.exercises[exercise.id];
	});
	return { exam, exercises: own };
}

export function restoreExam(removed: { exam: Exam; exercises: Exercise[] }): void {
	updateDoc((d) => {
		if (!d.exams) d.exams = {};
		if (!d.exercises) d.exercises = {};
		d.exams[removed.exam.id] = deepCopy(removed.exam);
		for (const exercise of removed.exercises) d.exercises[exercise.id] = deepCopy(exercise);
	});
}

/** An exercise was solved and judged: keep its new memory and add it to the day's totals, in one change. */
export function saveExerciseReview(id: string, memory: Record<string, unknown>, day: { id: string; date: string; remembered: boolean; learned: boolean; points: number }): void {
	const now = Date.now();
	updateDoc((d) => {
		const exercise = d.exercises?.[id];
		if (!exercise) return;
		exercise.memory = memory;
		exercise.updatedAt = now;
		if (!d.studyDays) d.studyDays = {};
		const total = d.studyDays[day.id];
		if (total) {
			total.reviews += 1;
			total.remembered += day.remembered ? 1 : 0;
			total.learned += day.learned ? 1 : 0;
			total.points += day.points;
			total.updatedAt = now;
		} else {
			d.studyDays[day.id] = { id: day.id, date: day.date, reviews: 1, remembered: day.remembered ? 1 : 0, learned: day.learned ? 1 : 0, points: day.points, updatedAt: now };
		}
	});
}

/** Whether the toggles of a note are studied. Doesn't count as an edit of the note. */
export function setNoteStudyOff(noteId: string, off: boolean): void {
	if (refuseLinked(noteId)) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[noteId];
		if (!memory) return;
		if (off) memory.studyOff = true;
		else delete memory.studyOff;
	});
}

/**
 * Give every toggle in this vault's notes an id (`<details id="…">`), so
 * its card keeps its history when the text changes or the toggle moves.
 * Only the tag changes, and it doesn't count as an edit (no `updatedAt`).
 * `skip`: notes open in an editor right now, which would overwrite it.
 * Returns how many toggles got one.
 */
export function giveTogglesIds(assign: (markdown: string, taken: Set<string>) => { markdown: string; assigned: number }, skip: string[] = []): number {
	if (!doc) return 0;
	const vaultId = getCurrentVaultId();
	const notes = Object.values(memoriesView())
		.filter((m) => m.vaultId === vaultId && !m.deletedAt && /<details/i.test(m.bodyMarkdown ?? ''))
		.sort((a, b) => a.createdAt - b.createdAt);
	const taken = new Set<string>();
	const changes: [string, string][] = [];
	let assigned = 0;
	for (const note of notes) {
		// A skipped note's ids still count as taken.
		const result = assign(note.bodyMarkdown, taken);
		if (result.assigned === 0 || skip.includes(note.id)) continue;
		assigned += result.assigned;
		changes.push([note.id, result.markdown]);
	}
	if (changes.length > 0) {
		updateDoc((d) => {
			for (const [id, markdown] of changes) setMemoryText(d, id, 'bodyMarkdown', markdown);
		});
	}
	return assigned;
}

// Derived store for flashcards in the current vault, sorted by next
// review date ascending so cards due soonest come first.
export const flashcards: Readable<Flashcard[]> = derived(
	[docStore, currentVaultId],
	([$doc, $vaultId]) => {
		if (!$doc || !$doc.flashcards) return [];
		return Object.values($doc.flashcards)
			.filter((c) => c.vaultId === $vaultId)
			.sort((a, b) => a.nextReview.localeCompare(b.nextReview));
	}
);

export function addFlashcard(options: {
	question: string;
	answer: string;
	memoryObjectId?: string | null;
}): Flashcard {
	const now = Date.now();
	const today = todayIso();
	const card: Flashcard = {
		id: generateId(),
		memoryObjectId: options.memoryObjectId ?? null,
		question: options.question,
		answer: options.answer,
		interval: 0,
		ease: 2.5,
		repetitions: 0,
		nextReview: today,
		lastReviewed: null,
		vaultId: getCurrentVaultId(),
		createdAt: now,
		updatedAt: now
	};
	updateDoc((d) => {
		if (!d.flashcards) d.flashcards = {};
		d.flashcards[card.id] = card;
	});
	return card;
}

export function deleteFlashcard(id: string): void {
	updateDoc((d) => {
		if (d.flashcards) delete d.flashcards[id];
	});
}

/**
 * Store a flashcard's review. The page works out the new FSRS memory
 * ($lib/study/scheduler, kept out of this module so the scheduler isn't
 * loaded with the app); the day-based fields the list shows follow from it.
 */
export function saveFlashcardReview(id: string, memory: { due: string; scheduled_days: number; reps: number } & Record<string, unknown>): void {
	const today = todayIso();
	updateDoc((d) => {
		const card = d.flashcards?.[id];
		if (!card) return;
		card.fsrs = JSON.parse(JSON.stringify(memory));
		const due = new Date(memory.due);
		const day = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
		// Due again within today (a card answered "Again"): it stays in today's list.
		card.nextReview = day < today ? today : day;
		card.interval = memory.scheduled_days;
		card.repetitions = memory.reps;
		card.lastReviewed = today;
		card.updatedAt = Date.now();
	});
}

/**
 * The older SM-2 grading, kept for cards and callers from before FSRS.
 * Quality is 0-5:
 *   0 = "Again" (complete blackout)
 *   3 = "Hard" (recalled with difficulty)
 *   4 = "Good" (recalled with some effort)
 *   5 = "Easy" (recalled instantly)
 *
 * Updates the card's interval, ease, repetitions, nextReview, and
 * lastReviewed fields in place.
 */
export function gradeFlashcard(id: string, quality: number): void {
	const today = todayIso();
	updateDoc((d) => {
		const card = d.flashcards?.[id];
		if (!card) return;

		const q = Math.max(0, Math.min(5, Math.round(quality)));

		if (q < 3) {
			// Failed — reset
			card.repetitions = 0;
			card.interval = 0;
		} else {
			card.repetitions++;
			if (card.repetitions === 1) {
				card.interval = 1;
			} else if (card.repetitions === 2) {
				card.interval = 6;
			} else {
				card.interval = Math.round(card.interval * card.ease);
			}
		}

		// Update ease factor (never below 1.3)
		card.ease = Math.max(
			1.3,
			card.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))
		);

		// Schedule next review
		const nextDate = new Date(today + 'T00:00:00');
		nextDate.setDate(nextDate.getDate() + Math.max(1, card.interval));
		const yy = nextDate.getFullYear();
		const mm = String(nextDate.getMonth() + 1).padStart(2, '0');
		const dd = String(nextDate.getDate()).padStart(2, '0');
		card.nextReview = `${yy}-${mm}-${dd}`;
		card.lastReviewed = today;
		card.updatedAt = Date.now();
	});
}

/**
 * Extract Q: / A: pairs from a memory's bodyMarkdown and create
 * flashcards from them. Dedupes by question text against existing
 * cards for the same memory.
 */
export function extractFlashcardsFromMemory(memoryId: string): number {
	if (!doc) return 0;
	const memory = memoriesView()[memoryId];
	if (!memory) return 0;

	const existing = new Set(
		Object.values(doc.flashcards ?? {})
			.filter((c) => c.memoryObjectId === memoryId)
			.map((c) => c.question.trim().toLowerCase())
	);

	// Match Q: ... A: ... blocks (each on their own line)
	const qaRegex = /^Q:\s*(.+?)$\n^A:\s*(.+?)$/gm;
	let match;
	let created = 0;
	while ((match = qaRegex.exec(memory.bodyMarkdown)) !== null) {
		const question = match[1].trim();
		const answer = match[2].trim();
		if (!question || !answer) continue;
		if (existing.has(question.toLowerCase())) continue;
		addFlashcard({ question, answer, memoryObjectId: memoryId });
		existing.add(question.toLowerCase());
		created++;
	}
	return created;
}

// ============ SavedSearch CRUD ============

export function addSavedSearch(name: string, query: string, icon?: string): SavedSearch {
	const saved: SavedSearch = {
		id: generateId(),
		name,
		query,
		icon,
		vaultId: getCurrentVaultId(),
		createdAt: Date.now()
	};
	updateDoc((d) => {
		if (!d.savedSearches) d.savedSearches = {};
		d.savedSearches[saved.id] = saved;
	});
	return saved;
}

export function deleteSavedSearch(id: string): void {
	updateDoc((d) => {
		if (d.savedSearches) delete d.savedSearches[id];
	});
}

// ============ DatabaseView CRUD ============

export function addDatabaseView(options: {
	name: string;
	folderId: string;
	viewType?: DatabaseViewType;
	columns?: DatabaseColumn[];
	properties?: PropertyDefinition[];
}): DatabaseView {
	const now = Date.now();
	// Views of one folder share its properties.
	const properties = options.properties ?? deepCopy(databasePropertiesOf(options.folderId));
	const sibling = Object.values(doc?.databaseViews ?? {}).find((v) => v.folderId === options.folderId && v.templates?.length);
	const view: DatabaseView = {
		id: generateId(),
		name: options.name,
		folderId: options.folderId,
		viewType: options.viewType ?? 'table',
		columns: options.columns ?? [
			{ field: 'title', visible: true },
			...properties.map((p) => ({ field: `prop:${p.key}`, visible: true }))
		],
		properties,
		sortField: 'updatedAt',
		sortDirection: 'desc',
		groupField: null,
		filterQuery: '',
		...(sibling?.templates ? { templates: deepCopy(sibling.templates) } : {}),
		vaultId: getCurrentVaultId(),
		createdAt: now,
		updatedAt: now
	};
	updateDoc((d) => {
		if (!d.databaseViews) d.databaseViews = {};
		d.databaseViews[view.id] = view;
	});
	return view;
}

export function getDatabaseView(id: string): DatabaseView | undefined {
	return doc?.databaseViews?.[id];
}

export function getDatabaseViewsForFolder(folderId: string): DatabaseView[] {
	if (!doc?.databaseViews) return [];
	return Object.values(doc.databaseViews).filter(
		(v) => v.folderId === folderId && v.vaultId === getCurrentVaultId()
	);
}

export function updateDatabaseView(
	id: string,
	updates: Partial<Pick<
		DatabaseView,
		'name' | 'viewType' | 'columns' | 'properties' | 'sortField' |
		'sortDirection' | 'groupField' | 'filterQuery' | 'filters' | 'dateField' | 'endDateField'
	>>
): void {
	updateDoc((d) => {
		const view = d.databaseViews?.[id];
		if (!view) return;
		if (updates.name !== undefined) view.name = updates.name;
		if (updates.viewType !== undefined) view.viewType = updates.viewType;
		if (updates.columns !== undefined) {
			// Automerge requires in-place mutation of arrays
			while (view.columns.length > 0) view.columns.pop();
			for (const col of updates.columns) view.columns.push(col);
		}
		if (updates.properties !== undefined) {
			while (view.properties.length > 0) view.properties.pop();
			for (const prop of updates.properties) view.properties.push(prop);
		}
		if (updates.sortField !== undefined) view.sortField = updates.sortField;
		if (updates.sortDirection !== undefined) view.sortDirection = updates.sortDirection;
		if (updates.groupField !== undefined) view.groupField = updates.groupField;
		if (updates.filterQuery !== undefined) view.filterQuery = updates.filterQuery;
		if (updates.filters !== undefined) view.filters = deepCopy(updates.filters);
		if (updates.dateField !== undefined) view.dateField = updates.dateField;
		if (updates.endDateField !== undefined) view.endDateField = updates.endDateField;
		view.updatedAt = Date.now();
	});
}

/** The property schema of the database in `folderId` (empty if it has no views). */
export function databasePropertiesOf(folderId: string | null | undefined): PropertyDefinition[] {
	if (!folderId || !doc?.databaseViews) return [];
	const views = Object.values(doc.databaseViews)
		.filter((v) => v.folderId === folderId)
		.sort((a, b) => a.createdAt - b.createdAt);
	return views[0]?.properties ? deepCopy(views[0].properties) : [];
}

/** Whether `folderId` is a database (has a view). */
export function isDatabaseFolder(folderId: string | null | undefined): boolean {
	return !!folderId && Object.values(doc?.databaseViews ?? {}).some((v) => v.folderId === folderId);
}

/**
 * Set the property schema of a database: every view of the folder gets it.
 * New properties are added to each view's columns; removed ones drop out.
 */
export function setDatabaseProperties(folderId: string, properties: PropertyDefinition[]): void {
	updateDoc((d) => {
		const keys = new Set(properties.map((p) => p.key));
		for (const view of Object.values(d.databaseViews ?? {})) {
			if (view.folderId !== folderId) continue;
			while (view.properties.length > 0) view.properties.pop();
			for (const prop of properties) view.properties.push(deepCopy(prop));
			for (let i = view.columns.length - 1; i >= 0; i--) {
				const field = view.columns[i].field;
				if (field.startsWith('prop:') && !keys.has(field.slice(5))) view.columns.splice(i, 1);
			}
			for (const prop of properties) {
				if (!view.columns.some((c) => c.field === `prop:${prop.key}`)) {
					view.columns.push({ field: `prop:${prop.key}`, visible: true });
				}
			}
			if (view.groupField?.startsWith('prop:') && !keys.has(view.groupField.slice(5))) view.groupField = null;
			if (view.dateField?.startsWith('prop:') && !keys.has(view.dateField.slice(5))) view.dateField = null;
			if (view.sortField?.startsWith('prop:') && !keys.has(view.sortField.slice(5))) view.sortField = 'updatedAt';
			if (view.filters) {
				for (let i = view.filters.length - 1; i >= 0; i--) {
					const field = view.filters[i].field;
					if (field.startsWith('prop:') && !keys.has(field.slice(5))) view.filters.splice(i, 1);
				}
			}
			view.updatedAt = Date.now();
		}
	});
}

/** A database's row templates (every view of the folder gets them). */
export function setDatabaseTemplates(folderId: string, templates: DatabaseTemplate[]): void {
	updateDoc((d) => {
		for (const view of Object.values(d.databaseViews ?? {})) {
			if (view.folderId !== folderId) continue;
			view.templates = deepCopy(templates);
			view.updatedAt = Date.now();
		}
	});
}

/** A new row from a template ({date} in its title is today's date). */
export function addRowFromTemplate(folderId: string, template: DatabaseTemplate, props: Record<string, unknown> = {}): MemoryObject {
	const title = template.title.replace(/\{date\}/g, todayIso());
	const memory = addDatabaseRow(folderId, title, { ...template.props, ...props });
	if (template.body) updateMemoryObject(memory.id, { bodyMarkdown: template.body.replace(/\{date\}/g, todayIso()) });
	return memoriesView()[memory.id] ?? memory;
}

/** The folder's database view to open: the first one, or a new table named after the folder. */
export function openFolderAsDatabase(folderId: string): DatabaseView {
	const existing = Object.values(doc?.databaseViews ?? {})
		.filter((v) => v.folderId === folderId)
		.sort((a, b) => a.createdAt - b.createdAt)[0];
	if (existing) return existing;
	return addDatabaseView({ name: 'Table', folderId });
}

/** A new row: a note in the database's folder, with some property values. */
export function addDatabaseRow(folderId: string, title = '', props: Record<string, unknown> = {}): MemoryObject {
	const memory = addMemoryObject(title, '', folderId);
	const entries = Object.entries(props).filter(([, v]) => !isEmptyPropValue(v));
	if (entries.length > 0) {
		updateDoc((d) => {
			const m = d.memoryObjects[memory.id];
			if (!m) return;
			if (!m.customProps) m.customProps = {};
			for (const [key, value] of entries) m.customProps[key] = deepCopy(value);
			m.propsChangedAt = Date.now();
		});
	}
	return memoriesView()[memory.id] ?? memory;
}

export function isEmptyPropValue(value: unknown): boolean {
	return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

export function deleteDatabaseView(id: string): void {
	updateDoc((d) => {
		if (d.databaseViews) delete d.databaseViews[id];
	});
}

/** Put back a deleted view (undo). */
export function restoreDatabaseView(view: DatabaseView): void {
	updateDoc((d) => {
		if (!d.databaseViews) d.databaseViews = {};
		d.databaseViews[view.id] = deepCopy(view);
	});
}

// ---- Custom property helpers -----------------------------------------------

/** Set a property value on a note; an empty value removes it. */
export function setMemoryCustomProp(memoryId: string, key: string, value: unknown): void {
	if (refuseLinked(memoryId)) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[memoryId];
		if (!memory) return;
		if (!memory.customProps) memory.customProps = {};
		if (isEmptyPropValue(value)) delete memory.customProps[key];
		else memory.customProps[key] = deepCopy(value);
		const now = Date.now();
		memory.propsChangedAt = now;
		memory.updatedAt = now;
	});
}

export function getMemoryCustomProp(memoryId: string, key: string): unknown {
	return memoriesView()[memoryId]?.customProps?.[key] ?? null;
}

// ============ Workflows ($lib/workflows) ============

export const workflows: Readable<Workflow[]> = derived([docStore, currentVaultId], ([$doc, $vaultId]) =>
	Object.values($doc?.workflows ?? {})
		.filter((w) => w.vaultId === $vaultId)
		.sort((a, b) => a.createdAt - b.createdAt)
);

export function addWorkflow(w: Pick<Workflow, 'name' | 'instructions' | 'schedule' | 'output' | 'notify'>): Workflow {
	const now = Date.now();
	const workflow: Workflow = { id: generateId(), enabled: true, lastRunAt: null, runs: [], vaultId: getCurrentVaultId(), createdAt: now, updatedAt: now, ...deepCopy(w) };
	updateDoc((d) => {
		if (!d.workflows) d.workflows = {};
		d.workflows[workflow.id] = deepCopy(workflow);
	});
	return workflow;
}

export function updateWorkflow(id: string, updates: Partial<Pick<Workflow, 'name' | 'instructions' | 'schedule' | 'output' | 'notify' | 'enabled'>>): void {
	updateDoc((d) => {
		const w = d.workflows?.[id];
		if (!w) return;
		for (const [k, v] of Object.entries(updates)) (w as Record<string, unknown>)[k] = typeof v === 'object' && v ? deepCopy(v) : v;
		w.updatedAt = Date.now();
	});
}

export function deleteWorkflow(id: string): Workflow | null {
	const removed = doc?.workflows?.[id] ? deepCopy(doc.workflows[id]) : null;
	updateDoc((d) => {
		if (d.workflows) delete d.workflows[id];
	});
	return removed;
}

export function restoreWorkflow(w: Workflow): void {
	updateDoc((d) => {
		if (!d.workflows) d.workflows = {};
		d.workflows[w.id] = deepCopy(w);
	});
}

/** Record a run: newest first, ten kept; `lastRunAt` moves the schedule on. */
export function recordWorkflowRun(id: string, run: WorkflowRun): void {
	updateDoc((d) => {
		const w = d.workflows?.[id];
		if (!w) return;
		// Latest wins, whatever order runs arrive in (a sync can merge them late).
		w.lastRunAt = Math.max(w.lastRunAt ?? 0, run.at);
		const at = w.runs.findIndex((r) => r.at < run.at);
		w.runs.splice(at < 0 ? w.runs.length : at, 0, deepCopy(run));
		while (w.runs.length > 10) w.runs.pop();
		w.updatedAt = Date.now();
	});
}

// ============ PDF highlights ============

/** Highlights of every PDF (all vaults: a file can be linked from any). */
export const pdfHighlights: Readable<PdfHighlight[]> = derived(docStore, ($doc) =>
	Object.values($doc?.pdfHighlights ?? {}).sort((a, b) => a.page - b.page || a.rects[0]?.[1] - b.rects[0]?.[1])
);

export function addPdfHighlight(h: Pick<PdfHighlight, 'ref' | 'page' | 'rects' | 'text' | 'color'>): PdfHighlight {
	const now = Date.now();
	const highlight: PdfHighlight = { id: generateId(), comment: '', vaultId: getCurrentVaultId(), createdAt: now, updatedAt: now, ...h };
	updateDoc((d) => {
		if (!d.pdfHighlights) d.pdfHighlights = {};
		d.pdfHighlights[highlight.id] = deepCopy(highlight);
	});
	return highlight;
}

export function updatePdfHighlight(id: string, updates: Partial<Pick<PdfHighlight, 'color' | 'comment'>>): void {
	updateDoc((d) => {
		const h = d.pdfHighlights?.[id];
		if (!h) return;
		if (updates.color !== undefined) h.color = updates.color;
		if (updates.comment !== undefined) h.comment = updates.comment;
		h.updatedAt = Date.now();
	});
}

export function deletePdfHighlight(id: string): PdfHighlight | null {
	const removed = doc?.pdfHighlights?.[id] ? deepCopy(doc.pdfHighlights[id]) : null;
	updateDoc((d) => {
		if (d.pdfHighlights) delete d.pdfHighlights[id];
	});
	return removed;
}

export function restorePdfHighlight(h: PdfHighlight): void {
	updateDoc((d) => {
		if (!d.pdfHighlights) d.pdfHighlights = {};
		d.pdfHighlights[h.id] = deepCopy(h);
	});
}

// ============ ReminderProposal CRUD ============

export function addReminderProposal(options: {
	memoryObjectId: string;
	text: string;
	suggestedDate: string;
	reason?: string | null;
	confidence?: number;
	recurrence?: Recurrence;
}): ReminderProposal {
	const now = Date.now();
	const proposal: ReminderProposal = {
		id: generateId(),
		memoryObjectId: options.memoryObjectId,
		text: options.text,
		suggestedDate: options.suggestedDate,
		reason: options.reason ?? null,
		confidence: options.confidence ?? 0.8,
		recurrence: options.recurrence ?? 'none',
		status: 'pending',
		vaultId: getCurrentVaultId(),
		createdAt: now,
		decidedAt: null,
		actionItemId: null
	};
	updateDoc((d) => {
		if (!d.reminderProposals) d.reminderProposals = {};
		d.reminderProposals[proposal.id] = proposal;
	});
	return proposal;
}

/**
 * Approve a pending proposal: creates an ActionItem linked to the
 * source memory (status 'open', due date = suggestedDate, recurrence
 * carried over from the proposal) and stamps the proposal with the
 * new action item id so re-approval is idempotent.
 *
 * The caller can override the recurrence — useful if the user edited
 * the picker on the /proposals page before clicking Approve.
 */
export function approveReminderProposal(
	id: string,
	recurrenceOverride?: Recurrence
): void {
	if (!doc) return;
	const proposal = doc.reminderProposals?.[id];
	if (!proposal || proposal.status === 'approved') return;

	const recurrence = recurrenceOverride ?? proposal.recurrence ?? 'none';

	const actionItem = addActionItem({
		memoryObjectId: proposal.memoryObjectId,
		text: proposal.text,
		dueDate: proposal.suggestedDate,
		confidence: proposal.confidence,
		recurrence
	});

	updateDoc((d) => {
		const p = d.reminderProposals?.[id];
		if (!p) return;
		p.status = 'approved';
		p.decidedAt = Date.now();
		p.actionItemId = actionItem.id;
	});
}

/**
 * Update the recurrence on a pending proposal. Called from the UI
 * picker so the user can change the recurrence before approving.
 */
export function updateReminderProposalRecurrence(id: string, recurrence: Recurrence): void {
	updateDoc((d) => {
		const p = d.reminderProposals?.[id];
		if (!p) return;
		p.recurrence = recurrence;
	});
}

export function rejectReminderProposal(id: string): void {
	updateDoc((d) => {
		const p = d.reminderProposals?.[id];
		if (!p) return;
		p.status = 'rejected';
		p.decidedAt = Date.now();
	});
}

export function snoozeReminderProposal(id: string, newDate: string): void {
	updateDoc((d) => {
		const p = d.reminderProposals?.[id];
		if (!p) return;
		p.suggestedDate = newDate;
		p.status = 'snoozed';
		p.decidedAt = Date.now();
	});
}

/**
 * Revert a previously decided proposal back to pending. Useful if the
 * user changes their mind, or if the approval created an ActionItem
 * they then deleted and want to re-create.
 */
export function reopenReminderProposal(id: string): void {
	updateDoc((d) => {
		const p = d.reminderProposals?.[id];
		if (!p) return;
		p.status = 'pending';
		p.decidedAt = null;
		p.actionItemId = null;
	});
}

export function deleteReminderProposal(id: string): void {
	updateDoc((d) => {
		if (d.reminderProposals) delete d.reminderProposals[id];
	});
}

/**
 * Restore a reminder proposal exactly as it was, preserving id and
 * any linked actionItemId. Used by undo.
 */
export function restoreReminderProposal(proposal: ReminderProposal): void {
	updateDoc((d) => {
		if (!d.reminderProposals) d.reminderProposals = {};
		d.reminderProposals[proposal.id] = deepCopy(proposal);
	});
}

// ============ DraftProposal CRUD ============

export function addDraftProposal(options: {
	memoryObjectId: string;
	kind: DraftKind;
	target?: string | null;
	subject: string;
	body: string;
	suggestedDate?: string | null;
	suggestedTime?: string | null;
	confidence?: number;
}): DraftProposal {
	const now = Date.now();
	const draft: DraftProposal = {
		id: generateId(),
		memoryObjectId: options.memoryObjectId,
		kind: options.kind,
		target: options.target ?? null,
		subject: options.subject,
		body: options.body,
		suggestedDate: options.suggestedDate ?? null,
		suggestedTime: options.suggestedTime ?? null,
		confidence: options.confidence ?? 0.7,
		status: 'pending',
		vaultId: getCurrentVaultId(),
		createdAt: now,
		decidedAt: null
	};
	updateDoc((d) => {
		if (!d.draftProposals) d.draftProposals = {};
		d.draftProposals[draft.id] = draft;
	});
	return draft;
}

export function markDraftUsed(id: string): void {
	updateDoc((d) => {
		const draft = d.draftProposals?.[id];
		if (!draft) return;
		draft.status = 'used';
		draft.decidedAt = Date.now();
	});
}

export function rejectDraftProposal(id: string): void {
	updateDoc((d) => {
		const draft = d.draftProposals?.[id];
		if (!draft) return;
		draft.status = 'rejected';
		draft.decidedAt = Date.now();
	});
}

export function deleteDraftProposal(id: string): void {
	updateDoc((d) => {
		if (d.draftProposals) delete d.draftProposals[id];
	});
}

/**
 * Restore a draft proposal exactly as it was, preserving id. Used by
 * undo.
 */
export function restoreDraftProposal(draft: DraftProposal): void {
	updateDoc((d) => {
		if (!d.draftProposals) d.draftProposals = {};
		d.draftProposals[draft.id] = deepCopy(draft);
	});
}

/**
 * Stash extracted drafts as pending proposals, dedupe by
 * memoryId + kind + subject so retries don't create duplicates.
 */
function stashDraftProposals(
	memoryId: string,
	drafts: Array<{
		kind: DraftKind;
		target: string | null;
		subject: string;
		body: string;
		suggestedDate: string | null;
		suggestedTime: string | null;
		confidence: number;
	}>
): void {
	if (!doc || drafts.length === 0) return;
	const existing = new Set<string>();
	for (const p of Object.values(doc.draftProposals ?? {})) {
		if (p.memoryObjectId === memoryId) {
			existing.add(`${p.kind}|${p.subject}`);
		}
	}
	for (const d2 of drafts) {
		const key = `${d2.kind}|${d2.subject}`;
		if (existing.has(key)) continue;
		addDraftProposal({
			memoryObjectId: memoryId,
			kind: d2.kind,
			target: d2.target,
			subject: d2.subject,
			body: d2.body,
			suggestedDate: d2.suggestedDate,
			suggestedTime: d2.suggestedTime,
			confidence: d2.confidence
		});
		existing.add(key);
	}
}

/**
 * Promote the draft action items sitting on a meeting's meetingExtras
 * into top-level ActionItem entities. Called after meeting summarization
 * completes. Safe to call repeatedly — drafts already promoted (matched
 * by text) are skipped.
 */
export function promoteDraftActionItems(memoryId: string): void {
	if (!doc) return;
	const memory = memoriesView()[memoryId];
	if (!memory || !memory.meetingExtras) return;
	const existingIds = new Set(memory.actionItems);
	const existingTexts = new Set(
		memory.actionItems
			.map((id) => doc!.actionItems?.[id]?.text)
			.filter((t): t is string => typeof t === 'string')
	);
	const drafts = memory.meetingExtras.actionItems as MeetingActionItemDraft[];
	for (const draft of drafts) {
		if (existingTexts.has(draft.text)) continue;
		const item = addActionItem({
			memoryObjectId: memoryId,
			text: draft.text,
			assignee: draft.assignee,
			dueDate: draft.dueDate
		});
		existingIds.add(item.id);
	}
}

// Get current vault name (for template variables)
export function getCurrentVaultName(): string {
	if (!doc?.vaults) return 'Default';
	const vaultId = getCurrentVaultId();
	return doc.vaults[vaultId]?.name || 'Default';
}

// Apply template variables to content
export function applyTemplateVariables(
	content: string,
	overrides?: Record<string, string>
): string {
	const now = overrides?.date ? new Date(overrides.date + 'T00:00:00') : new Date();
	const variables: Record<string, string> = {
		date: now.toISOString().split('T')[0],
		datetime: now.toISOString(),
		time: now.toTimeString().slice(0, 5),
		year: now.getFullYear().toString(),
		month: now.toLocaleDateString('en-US', { month: 'long' }),
		weekday: now.toLocaleDateString('en-US', { weekday: 'long' }),
		vault: getCurrentVaultName(),
		...overrides
	};

	return content.replace(/\{(\w+)\}/g, (match, key) => variables[key] ?? match);
}

// Check if template content contains a specific variable
export function templateHasVariable(content: string, variable: string): boolean {
	return content.includes(`{${variable}}`);
}

// Add default starter templates
export function addStarterTemplates(): void {
	if (!doc) {
		console.error('Cannot add templates: database not initialized');
		return;
	}

	const vaultId = getCurrentVaultId();
	const now = Date.now();

	updateDoc((d) => {
		if (!d.templates) d.templates = {};

		// Meeting Notes
		const meetingNotesId = generateId();
		d.templates[meetingNotesId] = {
			id: meetingNotesId,
			name: 'Meeting Notes',
			description: 'Template for meeting notes with agenda and to-dos',
			content: `# Meeting: {title}

**Date:** {date}
**Attendees:**

## Agenda
-

## Notes

## To-dos
- [ ] `,
			vaultId,
			created: now,
			modified: now
		};

		// Daily Journal
		const dailyJournalId = generateId();
		d.templates[dailyJournalId] = {
			id: dailyJournalId,
			name: 'Daily Journal',
			description: 'Daily reflection and planning template',
			// No heading of its own: the note's title already says the day.
			content: `## How I'm feeling

## Today's priorities
- [ ]

## Notes

## Gratitude
`,
			vaultId,
			created: now,
			modified: now
		};

		// Project Brief
		const projectBriefId = generateId();
		d.templates[projectBriefId] = {
			id: projectBriefId,
			name: 'Project Brief',
			description: 'Template for project planning and documentation',
			content: `# {title}

## Overview

## Goals

## Timeline

## Resources

## Notes
`,
			vaultId,
			created: now,
			modified: now
		};
	});
}

// ============ Sync Operations ============

// Get the raw Automerge document for sync
export function getDocBinary(): Uint8Array {
	return Automerge.save(doc);
}

/** The document's current heads as one string: equal on two devices exactly when they hold the same changes. */
export function getDocHeads(): string {
	return doc ? [...Automerge.getHeads(doc)].sort().join(',') : '';
}

// Check if local document is essentially empty (no user content)
// What a device that was never used holds: the default vault and the
// starter templates. Anything else is someone's data, and a document
// holding any of it is never replaced wholesale by sync.
const STARTER_KEYS = new Set(['vaults', 'templates']);
function isDocEmpty(d: Automerge.Doc<KurumiDocument>): boolean {
	for (const [key, value] of Object.entries(d)) {
		if (SCALAR_KEYS.has(key) || STARTER_KEYS.has(key)) continue;
		if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0) return false;
	}
	return Object.keys(d.vaults || {}).length <= 1;
}

// Deep copy an object to break Automerge references
function deepCopy<T>(obj: T): T {
	return JSON.parse(JSON.stringify(obj));
}

/** A document as plain JSON: long text fields as strings, no Automerge objects. */
function plainJSON(d: Automerge.Doc<KurumiDocument>): Record<string, unknown> {
	return JSON.parse(JSON.stringify(d));
}

// Top-level fields that aren't collections of records.
const SCALAR_KEYS = new Set(['currentVaultId', 'version', 'syncEncrypted', 'epoch', 'textFormat', 'minAppVersion', 'notes', 'recoveredCollections', 'studySettings']);

/** When a record last changed, from whichever timestamps it has. */
function recordStamp(record: unknown): number {
	const r = record as Record<string, unknown>;
	let stamp = 0;
	for (const key of ['updatedAt', 'modified', 'decidedAt', 'createdAt', 'created', 'capturedAt']) {
		const v = r?.[key];
		if (typeof v === 'number' && v > stamp) stamp = v;
	}
	return stamp;
}

/**
 * Merge other documents into `target` record by record: every collection,
 * union by id, the most recently changed version wins (target keeps ties).
 * Used across history epochs (where a CRDT merge would mix two unrelated
 * histories) and as the fallback when a CRDT merge loses records. Writes
 * go in batches: one huge change can exceed Automerge's limits.
 */
function mergeRecords(target: Automerge.Doc<KurumiDocument>, others: Record<string, unknown>[]): Automerge.Doc<KurumiDocument> {
	const own = plainJSON(target);
	const writes: [string, string, unknown][] = [];
	const chosen = new Map<string, unknown>();
	for (const other of others) {
		for (const [key, collection] of Object.entries(other)) {
			if (SCALAR_KEYS.has(key) || !collection || typeof collection !== 'object' || Array.isArray(collection)) continue;
			const ownCollection = (own[key] ?? {}) as Record<string, unknown>;
			for (const [id, record] of Object.entries(collection as Record<string, unknown>)) {
				const slot = `${key}\u0000${id}`;
				const best = chosen.get(slot) ?? ownCollection[id];
				if (best === undefined || recordStamp(record) > recordStamp(best)) chosen.set(slot, record);
			}
		}
	}
	for (const [slot, record] of chosen) {
		const [key, id] = slot.split('\u0000');
		writes.push([key, id, record]);
	}
	let merged = target;
	for (let i = 0; i < writes.length; i += 500) {
		merged = Automerge.change(merged, (d) => {
			const root = d as unknown as Record<string, Record<string, unknown>>;
			for (const [key, id, record] of writes.slice(i, i + 500)) {
				if (!root[key]) root[key] = {};
				root[key][id] = key === 'memoryObjects' ? toStored(record as MemoryObject, d) : record;
			}
		});
	}
	return merged;
}

/**
 * Bring back records a CRDT merge has hidden.
 *
 * Every top-level collection (`memoryObjects`, `folders`, …) is a map that
 * each device creates for itself: when the document is first made, and
 * when a migration adds a collection. Two devices that each made one and
 * then merge end up with two maps under one name. Automerge keeps both
 * and shows one, the same one on every device; the other side's records
 * are in the document but nobody sees them. That is all of one device's
 * notes when two copies that never synced meet, and whatever went into a
 * new collection before the first sync after an update.
 *
 * So after every merge, and once when a stored document is loaded, the
 * records of every hidden map are merged into the visible one (union by
 * id, the more recently changed version wins). A hidden map is taken in
 * once, noted in `recoveredCollections` by the id of the operation that
 * made it: a record deleted for good afterwards must not come back from
 * it at the next start. `alsoFrom` are documents whose own visible maps
 * may be hidden ones here (the two sides of the merge just done): theirs
 * are taken in regardless, since a device keeps writing to its own map
 * until the merge that hides it.
 *
 * `report`: tell the person (`recoveredRecords`). For this device's stored
 * document only: there, what comes back had been missing. In a merge under
 * way it is just the other side arriving.
 *
 * Returns `d` itself when there was nothing to bring back.
 */
function recoverHiddenRecords(
	d: Automerge.Doc<KurumiDocument>,
	alsoFrom: Automerge.Doc<KurumiDocument>[] = [],
	report = false
): Automerge.Doc<KurumiDocument> {
	const root = d as unknown as Record<string, unknown>;
	const isCollection = (value: unknown): value is Record<string, unknown> =>
		!!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
	const taken = (root.recoveredCollections ?? {}) as Record<string, boolean>;
	const others: Record<string, unknown>[] = [];
	const nowTaken: string[] = [];

	for (const key of Object.keys(root)) {
		if (SCALAR_KEYS.has(key) || !isCollection(root[key])) continue;
		const visible = Automerge.getObjectId(root[key] as object);
		// Hidden maps under this name: every conflicting value but the visible one.
		const conflicts = Automerge.getConflicts(d, key as keyof KurumiDocument) as Record<string, unknown> | undefined;
		for (const [madeBy, value] of Object.entries(conflicts ?? {})) {
			if (madeBy === visible || taken[madeBy] || !isCollection(value)) continue;
			nowTaken.push(madeBy);
			if (Object.keys(value).length > 0) others.push({ [key]: JSON.parse(JSON.stringify(value)) });
		}
		for (const side of alsoFrom) {
			const theirs = (side as unknown as Record<string, unknown>)[key];
			if (!isCollection(theirs) || Automerge.getObjectId(theirs as object) === visible) continue;
			if (Object.keys(theirs).length > 0) others.push({ [key]: JSON.parse(JSON.stringify(theirs)) });
		}
	}
	if (others.length === 0 && nowTaken.length === 0) return d;

	const before = report ? plainJSON(d) : {};
	let result = others.length > 0 ? mergeRecords(d, others) : d;
	if (nowTaken.length > 0) {
		result = Automerge.change(result, (draft) => {
			const draftRoot = draft as unknown as Record<string, Record<string, boolean>>;
			if (!draftRoot.recoveredCollections) draftRoot.recoveredCollections = {};
			for (const madeBy of nowTaken) draftRoot.recoveredCollections[madeBy] = true;
		});
	}

	if (!report) return result;
	// What came back (not what merely got a newer version).
	let notes = 0;
	let other = 0;
	const after = result as unknown as Record<string, Record<string, unknown>>;
	for (const key of Object.keys(after)) {
		if (SCALAR_KEYS.has(key) || !isCollection(after[key])) continue;
		const had = (before[key] ?? {}) as Record<string, unknown>;
		const added = Object.keys(after[key]).filter((id) => !(id in had)).length;
		if (key === 'memoryObjects') notes += added;
		else other += added;
	}
	if (notes + other > 0) {
		console.warn(`Recovered ${notes} note(s) and ${other} other record(s) that a merge had hidden`);
		recoveredRecords.update((sofar) => ({ notes: (sofar?.notes ?? 0) + notes, other: (sofar?.other ?? 0) + other }));
	}
	return result;
}

const LEGACY_EPOCH = { id: 'legacy', createdAt: 0 };
const epochOf = (d: KurumiDocument) => d.epoch ?? LEGACY_EPOCH;
/** Whether `a` is a newer history than `b` (optimized later; ids break ties). */
function newerEpoch(a: KurumiDocument, b: KurumiDocument): boolean {
	const ea = epochOf(a);
	const eb = epochOf(b);
	return ea.createdAt !== eb.createdAt ? ea.createdAt > eb.createdAt : ea.id > eb.id;
}

// Merge with a remote document (for sync)
// Strategy: Always combine all data, use CRDT merge when possible, fall back to manual merge
export async function mergeDoc(remoteBinary: Uint8Array): Promise<void> {
	// Validate binary data
	if (!remoteBinary || remoteBinary.length === 0) {
		console.warn('Received empty remote document, skipping merge');
		return;
	}

	if (remoteBinary.length < 8) {
		console.warn('Remote document too small to be valid, skipping merge');
		return;
	}

	let remoteDoc: Automerge.Doc<KurumiDocument>;

	try {
		remoteDoc = Automerge.load<KurumiDocument>(remoteBinary);
	} catch (loadError) {
		console.error('Failed to load remote document:', loadError);
		console.warn('Remote document corrupted - local data preserved, will push on next sync');
		return;
	}

	if (!remoteDoc || typeof remoteDoc !== 'object') {
		console.warn('Remote document has invalid structure, skipping merge');
		return;
	}

	// Saved by a newer Kurumi in a format this version doesn't know: don't
	// merge it (that could mix formats); ask for an update instead.
	if (!canReadDocument(remoteDoc)) throw new NewerVaultError();

	// Either copy may carry records an earlier merge hid: have them in view
	// before anything below decides what each side holds.
	doc = recoverHiddenRecords(doc, [], true);
	remoteDoc = recoverHiddenRecords(remoteDoc);

	// If local is empty but remote has content, adopt remote
	if (isDocEmpty(doc) && !isDocEmpty(remoteDoc)) {
		console.log('Local empty, adopting remote document');
		doc = Automerge.clone(remoteDoc);
		showVaultOf(doc);
		docStore.set(doc);
		await saveDoc();
		return;
	}

	// If remote is empty but local has content, keep local (will push)
	if (!isDocEmpty(doc) && isDocEmpty(remoteDoc)) {
		console.log('Remote empty, keeping local document');
		return;
	}

	// Different histories (one device optimized the vault): never mix them.
	// The newer history wins; the other one's records are merged into it.
	if (epochOf(doc).id !== epochOf(remoteDoc).id) {
		if (newerEpoch(remoteDoc, doc)) {
			console.log('Remote has a newer history (optimized vault); adopting it');
			doc = mergeRecords(Automerge.clone(remoteDoc), [plainJSON(doc)]);
		} else {
			console.log('Remote has an older history; merging its records into ours');
			doc = mergeRecords(doc, [plainJSON(remoteDoc)]);
		}
		showVaultOf(doc);
		docStore.set(doc);
		await saveDoc();
		return;
	}

	// Try standard Automerge CRDT merge first
	let mergedDoc: Automerge.Doc<KurumiDocument> | null = null;
	try {
		mergedDoc = Automerge.merge(doc, remoteDoc);
	} catch (mergeError) {
		console.warn('Automerge CRDT merge failed, falling back to record merge:', mergeError);
	}

	// Two copies that never synced, or two devices that each added a new
	// collection, merge with one side's collections hidden. Which side is
	// hidden has nothing to do with which holds more, so it can't be told
	// from counts (an earlier check compared them, and lost the smaller
	// side whenever the larger one won): look at the document itself.
	if (!mergedDoc) {
		console.log('Performing a full record merge of local and remote data');
		doc = mergeRecords(doc, [plainJSON(remoteDoc)]);
	} else {
		doc = recoverHiddenRecords(mergedDoc, [doc, remoteDoc]);
	}

	// Stay in the vault this device is showing
	showVaultOf(doc);

	docStore.set(doc);
	await saveDoc();
}

/**
 * Bring back what an earlier copy of the document held and this one no
 * longer does: notes, folders and every other record, by id. Nothing that
 * exists now is changed (the copy is older, so the current version of a
 * record always wins), which also makes it safe with sync: what comes
 * back arrives on the other devices as new records.
 * Used by the snapshots (`snapshots.ts`).
 */
export async function restoreMissingRecords(binary: Uint8Array): Promise<{ notes: number; other: number }> {
	if (!doc) return { notes: 0, other: 0 };
	let earlier = Automerge.load<KurumiDocument>(binary);
	if (!canReadDocument(earlier)) throw new NewerVaultError();
	earlier = recoverHiddenRecords(earlier);
	const had = plainJSON(doc) as Record<string, Record<string, unknown>>;
	doc = mergeRecords(doc, [plainJSON(earlier)]);
	const has = doc as unknown as Record<string, Record<string, unknown>>;
	let notes = 0;
	let other = 0;
	for (const [key, collection] of Object.entries(has)) {
		if (SCALAR_KEYS.has(key) || !collection || typeof collection !== 'object' || Array.isArray(collection)) continue;
		const added = Object.keys(collection).filter((id) => !(id in (had[key] ?? {}))).length;
		if (key === 'memoryObjects') notes += added;
		else other += added;
	}
	docStore.set(doc);
	await saveDoc();
	return { notes, other };
}

/** How many notes the document holds, the trash included (what a snapshot is labelled with). */
export function storedNoteCount(): number {
	return Object.keys(doc?.memoryObjects ?? {}).length;
}

export interface GitImportData {
	memories: MemoryObject[];
	folders: Folder[];
	people: Person[];
	events: Event[];
	actionItems: ActionItem[];
	// The remote's metadata listed per-note extras (image icons, favorites),
	// so a note without an icon there really has none. Repos written by
	// older versions don't, and then local image icons are kept.
	noteExtrasKnown?: boolean;
}

/**
 * Apply entities parsed from a git repo back into the local Automerge document.
 *
 * The object-storage backends sync the whole doc binary (via mergeDoc), but git
 * sync only round-trips a note's markdown-owned fields — title, body, tags.
 * So for a memory that ALREADY exists locally we merge only those three fields
 * (newest-wins by updatedAt) and preserve everything the markdown can't carry:
 * summaries, transcripts, audio/media refs, extracted entities, etc. A blind
 * overwrite would silently wipe them. Genuinely new remote notes are added
 * whole. People / events / action items come from `.kurumi/metadata.json` as
 * complete objects, so they upsert newest-wins.
 *
 * Note: git can't represent a deletion (a removed file just disappears), so
 * this only adds/updates — it never deletes. That matches the existing merge
 * semantics for the other backends.
 */
export function applyGitImport(data: GitImportData): void {
	updateDoc((d) => {
		for (const m of data.memories) {
			const existing = d.memoryObjects[m.id];
			if (!existing) {
				d.memoryObjects[m.id] = toStored(deepCopy(m), d);
				continue;
			}
			if (m.updatedAt > existing.updatedAt) {
				setMemoryText(d, existing.id, 'title', m.title);
				setMemoryText(d, existing.id, 'bodyMarkdown', m.bodyMarkdown);
				// Clear + repopulate so the Automerge array updates in place.
				while (existing.tags.length > 0) existing.tags.pop();
				for (const tag of m.tags) existing.tags.push(tag);
				// Emoji icons travel in frontmatter, image icons in metadata.
				if (m.icon) existing.icon = m.icon;
				else if (existing.icon && (data.noteExtrasKnown || !existing.icon.startsWith('data:'))) {
					delete existing.icon;
				}
				existing.updatedAt = m.updatedAt;
			}
			// Favorites: last star/unstar wins, independent of edits.
			if ((m.favoriteChangedAt ?? 0) > (existing.favoriteChangedAt ?? 0)) {
				if (m.favoritedAt) existing.favoritedAt = m.favoritedAt;
				else delete existing.favoritedAt;
				existing.favoriteChangedAt = m.favoriteChangedAt;
			}
			// Database properties: the side that changed them last wins.
			if ((m.propsChangedAt ?? 0) > (existing.propsChangedAt ?? 0)) {
				existing.customProps = deepCopy(m.customProps ?? {});
				existing.propsChangedAt = m.propsChangedAt;
			}
		}

		for (const f of data.folders) {
			const existing = d.folders[f.id];
			if (!existing) {
				d.folders[f.id] = deepCopy(f);
			} else {
				// Folder timestamps are regenerated on every parse, so only adopt
				// actual structural changes rather than churning `modified`.
				if (existing.name !== f.name) existing.name = f.name;
				if (existing.parentId !== f.parentId) existing.parentId = f.parentId;
			}
		}

		for (const p of data.people) {
			const existing = d.people[p.id];
			if (!existing || p.modified > existing.modified) d.people[p.id] = deepCopy(p);
		}

		for (const e of data.events) {
			const existing = d.events[e.id];
			if (!existing || e.modified > existing.modified) d.events[e.id] = deepCopy(e);
		}

		if (!d.actionItems) d.actionItems = {};
		for (const a of data.actionItems) {
			const existing = d.actionItems[a.id];
			if (!existing || a.updatedAt > existing.updatedAt) d.actionItems[a.id] = deepCopy(a);
		}
	});
}

// Export all memory objects as JSON (for backup) - legacy format
export function exportMemoryObjectsJSON(): string {
	if (!doc) return '[]';
	return JSON.stringify(Object.values(memoriesView()), null, 2);
}

// Full export including vaults, folders, memory objects, people, and events
export interface KurumiExport {
	version: number;
	exportedAt: string;
	vaults: Vault[];
	folders: Folder[];
	memoryObjects: MemoryObject[];
	people: Person[];
	events: Event[];
	// Everything else, so a backup restores the whole database (older
	// backups only had the fields above).
	[collection: string]: unknown;
}

// Collections beyond vaults/folders/notes that a full backup carries, keyed
// by record id on the document.
const BACKUP_COLLECTIONS = [
	'people',
	'events',
	'templates',
	'actionItems',
	'reminderProposals',
	'draftProposals',
	'databaseViews',
	'pdfHighlights',
	'exams',
	'exercises',
	'relations',
	'entities',
	'savedSearches',
	'flashcards',
	'projects',
	'decisions',
	'questions',
	'meetingSeries'
] as const;

export function exportFullJSON(): string {
	if (!doc)
		return JSON.stringify({
			version: 16,
			exportedAt: new Date().toISOString(),
			vaults: [],
			folders: [],
			memoryObjects: [],
			people: [],
			events: []
		});
	const exportData: KurumiExport = {
		version: doc.version || 7,
		exportedAt: new Date().toISOString(),
		vaults: Object.values(doc.vaults || {}),
		folders: Object.values(doc.folders || {}),
		memoryObjects: Object.values(memoriesView()),
		people: Object.values(doc.people || {}),
		events: Object.values(doc.events || {})
	};
	for (const collection of BACKUP_COLLECTIONS) {
		(exportData as Record<string, unknown>)[collection] = Object.values((doc[collection] as Record<string, unknown>) || {});
	}
	return JSON.stringify(exportData, null, 2);
}

// Import types
export interface VaultConflict {
	importedVault: Vault;
	existingVault: Vault;
}

export interface ImportAnalysis {
	hasConflicts: boolean;
	vaultConflicts: VaultConflict[];
	newVaults: Vault[];
	totalFolders: number;
	totalMemoryObjects: number;
}

// Legacy note shape used by old exports/imports (pre-v6).
type LegacyNoteImport = {
	id: string;
	title: string;
	content: string;
	tags?: string[];
	folderId?: string | null;
	vaultId?: string;
	created: number;
	modified: number;
	deletedAt?: number | null;
};

function legacyNoteToMemoryObject(note: LegacyNoteImport, defaultVaultId: string): MemoryObject {
	return {
		id: note.id,
		type: 'note',
		space: 'personal',
		parentBucket: null,
		folderId: note.folderId ?? null,
		title: note.title,
		rawText: '',
		bodyMarkdown: note.content ?? '',
		rawAudioRef: null,
		rawMediaRef: null,
		transcript: null,
		transcriptSegments: [],
		summaryShort: null,
		summaryLong: null,
		createdAt: note.created,
		updatedAt: note.modified,
		capturedAt: note.created,
		sourceDevice: null,
		sourceContext: null,
		language: null,
		tags: Array.isArray(note.tags) ? [...note.tags] : [],
		controlledLabels: [],
		participants: [],
		entities: [],
		projects: [],
		topics: [],
		dates: [],
		actionItems: [],
		decisions: [],
		relatedMemoryIds: [],
		visibilityScope: 'personal',
		processingState: 'ready',
		processingError: null,
		confidenceScores: {},
		embeddingRef: null,
		meetingExtras: null,
		customProps: {},
		vaultId: note.vaultId ?? defaultVaultId,
		deletedAt: note.deletedAt ?? null
	};
}

// Parse an import JSON blob into vaults/folders/memoryObjects regardless of
// whether it's a legacy (notes) or current (memoryObjects) export shape.
function parseImportPayload(
	data: unknown,
	defaultVaultId: string
): { vaults: Vault[]; folders: Folder[]; memoryObjects: MemoryObject[] } | null {
	let vaults: Vault[] = [];
	let folders: Folder[] = [];
	let memories: MemoryObject[] = [];

	if (Array.isArray(data)) {
		// Legacy: bare array of notes
		memories = (data as LegacyNoteImport[]).map((n) => legacyNoteToMemoryObject(n, defaultVaultId));
	} else if (data && typeof data === 'object') {
		const payload = data as {
			vaults?: Vault[];
			folders?: Folder[];
			memoryObjects?: MemoryObject[];
			notes?: LegacyNoteImport[];
		};
		if (payload.memoryObjects) {
			vaults = payload.vaults ?? [];
			folders = payload.folders ?? [];
			memories = payload.memoryObjects;
		} else if (payload.notes) {
			vaults = payload.vaults ?? [];
			folders = payload.folders ?? [];
			memories = payload.notes.map((n) => legacyNoteToMemoryObject(n, defaultVaultId));
		} else {
			return null;
		}
	} else {
		return null;
	}

	return { vaults, folders, memoryObjects: memories };
}

export function analyzeImport(jsonString: string): ImportAnalysis | { error: string } {
	if (!doc) return { error: tr('Database not initialized') };

	try {
		const data = JSON.parse(jsonString);
		const parsed = parseImportPayload(data, shownVaultId || DEFAULT_VAULT_ID);
		if (!parsed) return { error: tr('Invalid import format') };

		// Check for vault conflicts
		const vaultConflicts: VaultConflict[] = [];
		const newVaults: Vault[] = [];

		for (const importedVault of parsed.vaults) {
			const existingVault = doc.vaults?.[importedVault.id];
			if (existingVault) {
				vaultConflicts.push({ importedVault, existingVault });
			} else {
				newVaults.push(importedVault);
			}
		}

		return {
			hasConflicts: vaultConflicts.length > 0,
			vaultConflicts,
			newVaults,
			totalFolders: parsed.folders.length,
			totalMemoryObjects: parsed.memoryObjects.length
		};
	} catch {
		return { error: tr('Invalid JSON format') };
	}
}

export type ConflictResolution = 'overwrite' | 'duplicate' | 'skip';

export interface ImportOptions {
	conflictResolution: ConflictResolution;
}

export async function importJSON(
	jsonString: string,
	options: ImportOptions
): Promise<{
	success: boolean;
	error?: string;
	imported?: { vaults: number; folders: number; memoryObjects: number };
}> {
	if (!doc) return { success: false, error: tr('Database not initialized') };

	try {
		const data = JSON.parse(jsonString);
		const parsed = parseImportPayload(data, shownVaultId || DEFAULT_VAULT_ID);
		if (!parsed) return { success: false, error: tr('Invalid import format') };

		const { vaults, folders, memoryObjects: memories } = parsed;

		// Track ID mappings for duplicated vaults
		const vaultIdMap = new Map<string, string>();
		let importedVaults = 0;
		let importedFolders = 0;
		let importedMemories = 0;

		doc = Automerge.change(doc, (d) => {
			// Import vaults
			for (const vault of vaults) {
				const existingVault = d.vaults?.[vault.id];

				if (existingVault) {
					if (options.conflictResolution === 'overwrite') {
						d.vaults[vault.id] = vault;
						importedVaults++;
					} else if (options.conflictResolution === 'duplicate') {
						const newId = generateId();
						vaultIdMap.set(vault.id, newId);
						d.vaults[newId] = { ...vault, id: newId, name: `${vault.name} (imported)` };
						importedVaults++;
					}
					// 'skip' does nothing
				} else {
					d.vaults[vault.id] = vault;
					importedVaults++;
				}
			}

			// Import folders (with remapped vault IDs if duplicated)
			for (const folder of folders) {
				const targetVaultId = vaultIdMap.get(folder.vaultId) || folder.vaultId;

				// Check if folder already exists
				if (d.folders[folder.id]) {
					if (options.conflictResolution === 'overwrite') {
						d.folders[folder.id] = { ...folder, vaultId: targetVaultId };
						importedFolders++;
					} else if (options.conflictResolution === 'duplicate') {
						const newId = generateId();
						d.folders[newId] = { ...folder, id: newId, vaultId: targetVaultId };
						importedFolders++;
					}
				} else {
					d.folders[folder.id] = { ...folder, vaultId: targetVaultId };
					importedFolders++;
				}
			}

			// Import memory objects (with remapped vault IDs if duplicated)
			for (const memory of memories) {
				const targetVaultId =
					vaultIdMap.get(memory.vaultId) || memory.vaultId || shownVaultId;

				// Check if memory already exists
				if (d.memoryObjects[memory.id]) {
					if (options.conflictResolution === 'overwrite') {
						d.memoryObjects[memory.id] = toStored({ ...memory, vaultId: targetVaultId }, d);
						importedMemories++;
					} else if (options.conflictResolution === 'duplicate') {
						const newId = generateId();
						d.memoryObjects[newId] = toStored({ ...memory, id: newId, vaultId: targetVaultId }, d);
						importedMemories++;
					}
				} else {
					d.memoryObjects[memory.id] = toStored({ ...memory, vaultId: targetVaultId }, d);
					importedMemories++;
				}
			}

			// Everything else (to-dos, projects, decisions, …). Records are keyed
			// by id; an existing one is replaced only when overwriting. With
			// 'duplicate', existing records are kept as they are: copying them
			// would break the ids notes, to-dos and decisions use to refer to
			// each other.
			for (const collection of BACKUP_COLLECTIONS) {
				const records = (data as Record<string, unknown>)[collection];
				if (!Array.isArray(records)) continue;
				const target = ((d as Record<string, unknown>)[collection] ??= {}) as Record<string, Record<string, unknown>>;
				for (const record of records as Record<string, unknown>[]) {
					if (!record || typeof record.id !== 'string') continue;
					if (target[record.id] && options.conflictResolution !== 'overwrite') continue;
					const vaultId = typeof record.vaultId === 'string' ? vaultIdMap.get(record.vaultId) || record.vaultId : record.vaultId;
					target[record.id] = deepCopy({ ...record, ...(vaultId !== undefined ? { vaultId } : {}) });
				}
			}
		});

		docStore.set(doc);
		await saveDoc();

		return {
			success: true,
			imported: {
				vaults: importedVaults,
				folders: importedFolders,
				memoryObjects: importedMemories
			}
		};
	} catch (e) {
		return {
			success: false,
			error: tr('Import failed: {reason}', { reason: e instanceof Error ? e.message : tr('Unknown error') })
		};
	}
}

// ============ Content Extraction ============

// The titles this content links to: [[Title]], [[Title|alias]] and
// [[Title#Heading]] all count as Title (see $lib/wikilinks). Also reads
// Milkdown's escaped form \[\[Title]], which older notes may hold.
export function extractWikilinks(content: string): string[] {
	return extractLinkTargets(content);
}

// Extract hashtags from content
export function extractTags(content: string): string[] {
	// Match #tag but not inside code blocks or URLs
	const regex = /(?:^|\s)#([a-zA-Z][a-zA-Z0-9_-]*)/g;
	const tags = new Set<string>();
	let match;
	while ((match = regex.exec(content)) !== null) {
		tags.add(match[1].toLowerCase());
	}
	return Array.from(tags);
}

// A note's tags: the #tags in its text, and for a note of a linked folder
// the ones from its frontmatter (`type/project`; see $lib/linked/backend).
function noteTags(memory: MemoryObject): string[] {
	const tags = extractTags(memory.bodyMarkdown);
	if (!isLinkedNoteId(memory.id)) return tags;
	return [...new Set([...tags, ...memory.tags])];
}

// Get all unique tags across memories in current vault
export function getAllTags(): { tag: string; count: number }[] {
	if (!doc) return [];
	const tagCounts = new Map<string, number>();

	for (const memory of currentVaultNotes()) {
		for (const tag of noteTags(memory)) {
			tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
		}
	}

	return Array.from(tagCounts.entries())
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => b.count - a.count);
}

// Get memories with a specific tag in current vault
export function getMemoryObjectsByTag(tag: string): MemoryObject[] {
	if (!doc) return [];
	const lowerTag = tag.toLowerCase();

	return currentVaultNotes().filter((memory) => noteTags(memory).includes(lowerTag));
}

export interface TagRenameSnapshot {
	kind: 'tag';
	memories: MemoryFieldSnapshot[];
}

/**
 * Rename every occurrence of #oldTag in memory bodies (and in the
 * memory.tags arrays) to #newTag across the current vault. Bumps
 * updatedAt so the next sync picks up the change. Returns a snapshot
 * the caller can pass to restoreFromTagRenameSnapshot to undo.
 *
 * Both inputs are normalized to lowercase; the regex requires a
 * word-boundary-style lookahead so "#projects" doesn't become
 * "#projectsnew" when renaming "projects" → "projectsnew".
 */
export function renameTag(oldTag: string, newTag: string): TagRenameSnapshot | null {
	if (!doc) return null;
	const vaultId = getCurrentVaultId();
	const from = oldTag.toLowerCase();
	const to = newTag.toLowerCase();
	if (from === to || !from || !to) return null;

	// Require word-boundary after the tag so #proj doesn't match inside
	// #projects. Tags allow letters/digits/underscore/hyphen. Whatever its
	// capitals (#Falcon and #falcon are one tag everywhere else), it is found.
	const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const scanRegex = new RegExp(`(^|\\s)#${escaped}(?![a-zA-Z0-9_-])`, 'gi');

	// First pass: snapshot touched memories BEFORE mutating.
	const snapshot: TagRenameSnapshot = { kind: 'tag', memories: [] };
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		const bodyHasTag = scanRegex.test(memory.bodyMarkdown);
		scanRegex.lastIndex = 0;
		const tagsIndex = memory.tags.findIndex((t) => t.toLowerCase() === from);
		if (!bodyHasTag && tagsIndex < 0) continue;
		snapshot.memories.push({
			memoryId: memory.id,
			bodyMarkdown: bodyHasTag ? memory.bodyMarkdown : undefined,
			tags: tagsIndex >= 0 ? [...memory.tags] : undefined
		});
	}

	if (snapshot.memories.length === 0) return null;

	const regex = new RegExp(`(^|\\s)#${escaped}(?![a-zA-Z0-9_-])`, 'gi');
	updateDoc((d) => {
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.vaultId !== vaultId) continue;
			if (!regex.test(plainText(memory.bodyMarkdown))) {
				regex.lastIndex = 0;
				// Could still have the tag in the legacy array without the
				// markdown body — handle that below.
			} else {
				regex.lastIndex = 0;
				setMemoryText(d, memory.id, 'bodyMarkdown', plainText(memory.bodyMarkdown).replace(regex, `$1#${to}`));
				memory.updatedAt = Date.now();
			}

			const tagIndex = memory.tags.findIndex((t) => t.toLowerCase() === from);
			if (tagIndex >= 0) {
				memory.tags[tagIndex] = to;
				memory.updatedAt = Date.now();
			}
		}
	});
	return snapshot;
}

/**
 * Take a tag off every note: the `#` goes and the word stays, so no
 * sentence loses a word. Undone with `restoreFromTagRenameSnapshot`.
 */
export function removeTag(tag: string): TagRenameSnapshot | null {
	if (!doc) return null;
	const vaultId = getCurrentVaultId();
	const from = tag.toLowerCase().replace(/^#/, '');
	if (!from) return null;
	const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = () => new RegExp(`(^|\\s)#(${escaped})(?![a-zA-Z0-9_-])`, 'gi');
	const snapshot: TagRenameSnapshot = { kind: 'tag', memories: [] };
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		const inBody = pattern().test(memory.bodyMarkdown);
		const inTags = memory.tags.some((t) => t.toLowerCase() === from);
		if (!inBody && !inTags) continue;
		snapshot.memories.push({ memoryId: memory.id, bodyMarkdown: inBody ? memory.bodyMarkdown : undefined, tags: inTags ? [...memory.tags] : undefined });
	}
	if (snapshot.memories.length === 0) return null;
	updateDoc((d) => {
		for (const entry of snapshot.memories) {
			const memory = d.memoryObjects[entry.memoryId];
			if (!memory) continue;
			if (entry.bodyMarkdown !== undefined) setMemoryText(d, memory.id, 'bodyMarkdown', plainText(memory.bodyMarkdown).replace(pattern(), '$1$2'));
			const at = memory.tags.findIndex((t) => t.toLowerCase() === from);
			if (at >= 0) memory.tags.splice(at, 1);
			memory.updatedAt = Date.now();
		}
	});
	return snapshot;
}

/** A tag as it is written after the #: letters, digits, - and _, starting with a letter; null if nothing is left. */
export function tagName(typed: string): string | null {
	const name = typed
		.trim()
		.replace(/^#+/, '')
		.toLowerCase()
		.replace(/\s+/g, '-')
		.replace(/[^a-z0-9_-]/g, '')
		.replace(/^[^a-z]+/, '');
	return name || null;
}

/** The text of a note with `#tag` added: on its last line when that is a line of tags, else on a line of its own. */
export function withTag(body: string, tag: string): string {
	const text = body.replace(/\s+$/, '');
	if (!text) return `#${tag}\n`;
	const lastLine = text.slice(text.lastIndexOf('\n') + 1);
	const tagsOnly = /^(#[a-zA-Z][a-zA-Z0-9_-]*\s*)+$/.test(lastLine);
	return `${text}${tagsOnly ? ' ' : '\n\n'}#${tag}\n`;
}

/**
 * Tag several notes at once (the tree's selection): `#tag` is written
 * into each one that doesn't have it. Canvases are left alone (their body
 * is not text). Returns what to undo with restoreFromTagRenameSnapshot,
 * or null when nothing changed.
 */
export function addTagToNotes(ids: string[], typed: string): TagRenameSnapshot | null {
	const tag = tagName(typed);
	if (!doc || !tag) return null;
	const snapshot: TagRenameSnapshot = { kind: 'tag', memories: [] };
	const view = memoriesView();
	for (const id of ids) {
		const memory = view[id];
		if (!memory || memory.deletedAt || memory.type === 'canvas') continue;
		if (extractTags(memory.bodyMarkdown).includes(tag)) continue;
		snapshot.memories.push({ memoryId: id, bodyMarkdown: memory.bodyMarkdown });
	}
	if (snapshot.memories.length === 0) return null;
	updateDoc((d) => {
		for (const entry of snapshot.memories) {
			const memory = d.memoryObjects[entry.memoryId];
			if (!memory) continue;
			setMemoryText(d, memory.id, 'bodyMarkdown', withTag(plainText(memory.bodyMarkdown), tag));
			memory.updatedAt = Date.now();
		}
	});
	return snapshot;
}

/**
 * Merge one tag into another. Identical to renameTag today — kept as
 * a separate entry point so future work (e.g. keeping the source as
 * an alias) has an obvious hook.
 */
export function mergeTags(sourceTag: string, targetTag: string): TagRenameSnapshot | null {
	return renameTag(sourceTag, targetTag);
}

/**
 * Revert a tag rename/merge by restoring every captured memory's
 * bodyMarkdown and tags array.
 */
export function restoreFromTagRenameSnapshot(snapshot: TagRenameSnapshot): void {
	updateDoc((d) => {
		for (const m of snapshot.memories) {
			const memory = d.memoryObjects[m.memoryId];
			if (!memory) continue;
			if (m.bodyMarkdown !== undefined) {
				setMemoryText(d, memory.id, 'bodyMarkdown', m.bodyMarkdown);
			}
			if (m.tags !== undefined) {
				memory.tags.splice(0, memory.tags.length);
				for (const t of m.tags) memory.tags.push(t);
			}
			memory.updatedAt = Date.now();
		}
	});
}

/**
 * Propose tag-merge candidates using the same heuristic as
 * proposePersonMerges: exact dupes, prefix matches, letters-only
 * normalized matches. Returns pairs with the lower-count tag as the
 * merge source.
 */
export function proposeTagMerges(): Array<{ source: string; target: string; score: number }> {
	const tags = getAllTags();
	const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
	const proposals: Array<{ source: string; target: string; score: number }> = [];

	for (let i = 0; i < tags.length; i++) {
		for (let j = i + 1; j < tags.length; j++) {
			const a = tags[i];
			const b = tags[j];

			if (a.tag === b.tag) continue; // getAllTags already dedupes; defensive

			// Normalized match — covers "side_project" vs "side-project", etc.
			if (norm(a.tag) === norm(b.tag)) {
				const source = a.count <= b.count ? a : b;
				const target = a.count <= b.count ? b : a;
				proposals.push({ source: source.tag, target: target.tag, score: 3 });
				continue;
			}

			// Prefix match — "proj" vs "project"
			if (
				(a.tag.length > 3 || b.tag.length > 3) &&
				(a.tag.startsWith(b.tag) || b.tag.startsWith(a.tag))
			) {
				// Prefer the longer tag as target (more specific)
				const source = a.tag.length < b.tag.length ? a : b;
				const target = a.tag.length < b.tag.length ? b : a;
				proposals.push({ source: source.tag, target: target.tag, score: 1 });
			}
		}
	}

	return proposals.sort((a, b) => b.score - a.score);
}

/**
 * Return tags that appear in exactly one memory. These are candidates
 * for cleanup — often accidental single-use labels.
 */
export function getLowValueTags(): Array<{ tag: string; count: number }> {
	return getAllTags().filter((t) => t.count <= 1);
}

// Extract people mentions from content (@Full Name)
export function extractPeople(content: string): string[] {
	const regex = /@([A-Z][a-zA-Z]+(?: [A-Z][a-zA-Z]+)*)/g;
	const people = new Set<string>();
	let match;
	while ((match = regex.exec(content)) !== null) {
		people.add(match[1]);
	}
	return Array.from(people);
}

// Get all unique people across memories in current vault. Combines two
// sources: @-mentions in markdown bodies (via extractPeople regex) AND
// LLM-extracted entities stored in memory.participants. Counts are summed
// case-insensitively.
export function getAllPeople(): { name: string; count: number }[] {
	if (!doc) return [];
	const peopleCounts = new Map<string, { name: string; count: number }>();

	const bump = (rawName: string) => {
		const key = rawName.toLowerCase();
		const existing = peopleCounts.get(key);
		if (existing) {
			existing.count++;
		} else {
			peopleCounts.set(key, { name: rawName, count: 1 });
		}
	};

	for (const memory of currentVaultNotes()) {
		// @-mentions in markdown
		for (const person of extractPeople(memory.bodyMarkdown)) {
			bump(person);
		}
		// LLM-extracted participants from transcripts
		for (const person of memory.participants ?? []) {
			bump(person);
		}
	}

	return Array.from(peopleCounts.values()).sort((a, b) => b.count - a.count);
}

// Get memories mentioning a specific person in current vault. Matches both
// @-mentions in bodyMarkdown and entities in memory.participants.
export function getMemoryObjectsByPerson(name: string): MemoryObject[] {
	if (!doc) return [];
	const target = name.toLowerCase();

	return currentVaultNotes().filter((memory) => {
		const fromMarkdown = extractPeople(memory.bodyMarkdown).some(
			(p) => p.toLowerCase() === target
		);
		if (fromMarkdown) return true;
		return (memory.participants ?? []).some((p) => p.toLowerCase() === target);
	});
}

// Get all unique extracted topics across memories in current vault.
export function getAllExtractedTopics(): { name: string; count: number }[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const counts = new Map<string, { name: string; count: number }>();

	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		for (const topic of memory.topics ?? []) {
			const key = topic.toLowerCase();
			const existing = counts.get(key);
			if (existing) {
				existing.count++;
			} else {
				counts.set(key, { name: topic, count: 1 });
			}
		}
	}

	return Array.from(counts.values()).sort((a, b) => b.count - a.count);
}

export function getMemoryObjectsByTopic(topic: string): MemoryObject[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const target = topic.toLowerCase();

	return Object.values(memoriesView()).filter((memory) => {
		if (memory.vaultId !== vaultId) return false;
		return (memory.topics ?? []).some((t) => t.toLowerCase() === target);
	});
}

/** Names kept as lists on a note. */
export type NameField = 'topics' | 'projects' | 'organizations';
const NAME_FIELDS: NameField[] = ['topics', 'projects', 'organizations'];

export interface StringArrayRenameSnapshot {
	kind: NameField;
	memories: MemoryFieldSnapshot[];
}

/**
 * Rename every occurrence of `oldTopic` in memory.topics arrays across
 * the current vault. Case-insensitive source match. If the target
 * already exists on a memory that also has the source, the source is
 * removed (dedupe). Returns a snapshot that can undo the change.
 */
export function renameTopic(
	oldTopic: string,
	newTopic: string
): StringArrayRenameSnapshot | null {
	return renameStringInArrays('topics', oldTopic, newTopic);
}

export function mergeTopics(
	sourceTopic: string,
	targetTopic: string
): StringArrayRenameSnapshot | null {
	return renameTopic(sourceTopic, targetTopic);
}

/**
 * Generic rename-across-memory-arrays helper used by topic/project/
 * (and in principle any other bare-string array on MemoryObject).
 * Mutates the array in place via Automerge, dedupes against the
 * target, and bumps updatedAt for touched memories. Returns a
 * snapshot so the caller can undo.
 */
function renameStringInArrays(
	field: NameField,
	from: string,
	to: string,
	/** `to` is ignored and the name is taken off every note. */
	remove = false
): StringArrayRenameSnapshot | null {
	if (!doc) return null;
	const vaultId = getCurrentVaultId();
	const fromLower = from.toLowerCase().trim();
	const toTrimmed = to.trim();
	const toLower = toTrimmed.toLowerCase();
	if (!fromLower || (!remove && (!toLower || fromLower === toLower))) return null;

	const snapshot: StringArrayRenameSnapshot = { kind: field, memories: [] };
	// First pass: capture the pre-change arrays of every memory we'll touch.
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		const arr = memory[field] as string[] | undefined;
		if (!Array.isArray(arr)) continue;
		if (!arr.some((v) => v.toLowerCase() === fromLower)) continue;
		snapshot.memories.push({ memoryId: memory.id, [field]: [...arr] });
	}

	if (snapshot.memories.length === 0) return null;

	updateDoc((d) => {
		if (field !== 'projects') renameEntityRecord(d, field === 'organizations' ? 'organization' : 'topic', from, remove ? null : toTrimmed, vaultId);
		for (const memory of Object.values(d.memoryObjects)) {
			if (memory.vaultId !== vaultId) continue;
			const arr = memory[field];
			if (!Array.isArray(arr)) continue;
			const fromIndex = arr.findIndex((v) => v.toLowerCase() === fromLower);
			if (fromIndex < 0) continue;

			const hasTarget = !remove && arr.some((v) => v.toLowerCase() === toLower);
			if (remove || hasTarget) {
				// Taken off, or the target is already there → drop the source entry.
				arr.splice(fromIndex, 1);
			} else {
				arr[fromIndex] = toTrimmed;
			}

			memory.updatedAt = Date.now();
		}
	});
	return snapshot;
}

/** Take a topic, project name or organisation off every note in the vault. */
export function removeName(field: NameField, name: string): StringArrayRenameSnapshot | null {
	return renameStringInArrays(field, name, '', true);
}

export function renameOrganization(from: string, to: string): StringArrayRenameSnapshot | null {
	return renameStringInArrays('organizations', from, to);
}

/**
 * A topic that is really a company: moved to the organisations of every
 * note that has it. (Recordings used to file both under topics.)
 */
export function topicIsOrganization(name: string): StringArrayRenameSnapshot | null {
	if (!doc) return null;
	const vaultId = getCurrentVaultId();
	const lower = name.toLowerCase().trim();
	const snapshot: StringArrayRenameSnapshot = { kind: 'topics', memories: [] };
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId || !(memory.topics ?? []).some((v) => v.toLowerCase() === lower)) continue;
		snapshot.memories.push({ memoryId: memory.id, topics: [...memory.topics], organizations: [...(memory.organizations ?? [])] });
	}
	if (snapshot.memories.length === 0) return null;
	updateDoc((d) => {
		for (const entry of snapshot.memories) {
			const memory = d.memoryObjects[entry.memoryId];
			if (!memory) continue;
			const at = memory.topics.findIndex((v) => v.toLowerCase() === lower);
			if (at < 0) continue;
			const [moved] = memory.topics.splice(at, 1);
			if (!memory.organizations) memory.organizations = [];
			mergeIntoArray(memory.organizations, [moved]);
			memory.updatedAt = Date.now();
		}
	});
	return snapshot;
}

/** Put a name on a note, or take it off (topics and organisations by hand). */
export function setMemoryName(memoryId: string, field: NameField, name: string, on: boolean): void {
	if (refuseLinked(memoryId)) return;
	const clean = name.trim();
	if (!clean) return;
	updateDoc((d) => {
		const memory = d.memoryObjects[memoryId];
		if (!memory) return;
		if (!memory[field]) memory[field] = [];
		const arr = memory[field]!;
		const at = arr.findIndex((v) => v.toLowerCase() === clean.toLowerCase());
		if (on && at < 0) arr.push(clean);
		else if (!on && at >= 0) arr.splice(at, 1);
		else return;
		memory.updatedAt = Date.now();
	});
}

export function getAllOrganizations(): { name: string; count: number }[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const counts = new Map<string, { name: string; count: number }>();
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId || memory.deletedAt) continue;
		for (const name of memory.organizations ?? []) {
			const known = counts.get(name.toLowerCase());
			if (known) known.count++;
			else counts.set(name.toLowerCase(), { name, count: 1 });
		}
	}
	return [...counts.values()].sort((a, b) => b.count - a.count);
}

export function getMemoryObjectsByOrganization(name: string): MemoryObject[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const lower = name.toLowerCase();
	return Object.values(memoriesView())
		.filter((m) => m.vaultId === vaultId && !m.deletedAt && (m.organizations ?? []).some((v) => v.toLowerCase() === lower))
		.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Revert a topic/project rename by restoring every captured array.
 */
export function restoreFromStringArrayRenameSnapshot(
	snapshot: StringArrayRenameSnapshot
): void {
	updateDoc((d) => {
		for (const m of snapshot.memories) {
			const memory = d.memoryObjects[m.memoryId];
			if (!memory) continue;
			// Whichever lists the change touched go back to what they were.
			for (const field of NAME_FIELDS) {
				const source = m[field];
				if (!source) continue;
				if (!memory[field]) memory[field] = [];
				const arr = memory[field]!;
				arr.splice(0, arr.length);
				for (const v of source) arr.push(v);
			}
			memory.updatedAt = Date.now();
		}
	});
}

/**
 * Propose topic merges using the same heuristic as
 * proposeTagMerges / proposePersonMerges.
 */
export function proposeTopicMerges(): Array<{
	source: string;
	target: string;
	score: number;
}> {
	return proposeStringMerges(getAllExtractedTopics());
}

export function proposeProjectMerges(): Array<{
	source: string;
	target: string;
	score: number;
}> {
	return proposeStringMerges(getAllExtractedProjects());
}

function proposeStringMerges(
	entries: { name: string; count: number }[]
): Array<{ source: string; target: string; score: number }> {
	const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
	const proposals: Array<{ source: string; target: string; score: number }> = [];

	for (let i = 0; i < entries.length; i++) {
		for (let j = i + 1; j < entries.length; j++) {
			const a = entries[i];
			const b = entries[j];
			const aLower = a.name.toLowerCase();
			const bLower = b.name.toLowerCase();

			if (aLower === bLower) continue;

			if (norm(a.name) === norm(b.name)) {
				const source = a.count <= b.count ? a : b;
				const target = a.count <= b.count ? b : a;
				proposals.push({ source: source.name, target: target.name, score: 3 });
				continue;
			}

			if (
				(a.name.length > 3 || b.name.length > 3) &&
				(aLower.startsWith(bLower + ' ') || bLower.startsWith(aLower + ' '))
			) {
				const source = a.name.length < b.name.length ? a : b;
				const target = a.name.length < b.name.length ? b : a;
				proposals.push({ source: source.name, target: target.name, score: 1 });
			}
		}
	}

	return proposals.sort((a, b) => b.score - a.score);
}

// Get all unique extracted projects across memories in current vault.
export function getAllExtractedProjects(): { name: string; count: number }[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const counts = new Map<string, { name: string; count: number }>();

	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		for (const project of memory.projects ?? []) {
			const key = project.toLowerCase();
			const existing = counts.get(key);
			if (existing) {
				existing.count++;
			} else {
				counts.set(key, { name: project, count: 1 });
			}
		}
	}

	return Array.from(counts.values()).sort((a, b) => b.count - a.count);
}

export function getMemoryObjectsByProject(project: string): MemoryObject[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const target = project.toLowerCase();

	return Object.values(memoriesView()).filter((memory) => {
		if (memory.vaultId !== vaultId) return false;
		return (memory.projects ?? []).some((p) => p.toLowerCase() === target);
	});
}

export function renameProject(
	oldProject: string,
	newProject: string
): StringArrayRenameSnapshot | null {
	return renameStringInArrays('projects', oldProject, newProject);
}

export function mergeProjects(
	sourceProject: string,
	targetProject: string
): StringArrayRenameSnapshot | null {
	return renameProject(sourceProject, targetProject);
}

// Extract dates from content (//YYYY-MM-DD)
//
// The negative lookbehind `(?<!:)` excludes URL schemes: "https://"
// has a colon right before the //, so `https://2026-04-09/...` does
// not produce a phantom date reference. The editor autocomplete uses
// a stricter rule (must be at the start of a word) for the popup
// trigger; here we only need to block the URL-scheme case.
export function extractDates(content: string): string[] {
	const regex = /(?<!:)\/\/(\d{4}-\d{2}-\d{2})/g;
	const dates = new Set<string>();
	let match;
	while ((match = regex.exec(content)) !== null) {
		dates.add(match[1]);
	}
	return Array.from(dates);
}

// Get all unique dates across memories in current vault
export function getAllDates(): { date: string; count: number }[] {
	if (!doc) return [];
	const dateCounts = new Map<string, number>();

	for (const memory of currentVaultNotes()) {
		const dates = extractDates(memory.bodyMarkdown);
		for (const date of dates) {
			dateCounts.set(date, (dateCounts.get(date) || 0) + 1);
		}
	}

	return Array.from(dateCounts.entries())
		.map(([date, count]) => ({ date, count }))
		.sort((a, b) => b.date.localeCompare(a.date)); // Sort by date descending
}

// Get memories with a specific date in current vault
export function getMemoryObjectsByDate(date: string): MemoryObject[] {
	if (!doc) return [];

	return currentVaultNotes().filter((memory) => {
		const dates = extractDates(memory.bodyMarkdown);
		return dates.includes(date);
	});
}

// Extract URLs from content
export function extractUrls(content: string): string[] {
	// Match http:// and https:// URLs, stopping at whitespace, quotes, or markdown syntax
	const regex = /https?:\/\/[^\s\])"'<>]+/g;
	const urls = new Set<string>();
	let match;
	while ((match = regex.exec(content)) !== null) {
		// Clean up trailing punctuation that's likely not part of the URL
		let url = match[0].replace(/[.,;:!?)]+$/, '');
		urls.add(url);
	}
	return Array.from(urls);
}

// Get domain from URL for display
export function getUrlDomain(url: string): string {
	try {
		const parsed = new URL(url);
		return parsed.hostname.replace(/^www\./, '');
	} catch {
		return url;
	}
}

// Get all unique URLs across memories in current vault
export function getAllLinks(): { url: string; domain: string; count: number }[] {
	if (!doc) return [];
	const urlCounts = new Map<string, number>();

	for (const memory of currentVaultNotes()) {
		const urls = extractUrls(memory.bodyMarkdown);
		for (const url of urls) {
			urlCounts.set(url, (urlCounts.get(url) || 0) + 1);
		}
	}

	return Array.from(urlCounts.entries())
		.map(([url, count]) => ({ url, domain: getUrlDomain(url), count }))
		.sort((a, b) => b.count - a.count);
}

// Get memories containing a specific URL in current vault
export function getMemoryObjectsByLink(url: string): MemoryObject[] {
	if (!doc) return [];

	return currentVaultNotes().filter((memory) => {
		const urls = extractUrls(memory.bodyMarkdown);
		return urls.includes(url);
	});
}

// The link resolver of a vault ($lib/linked/links, title mode), kept until
// the document changes. `trim` ignores spaces around titles.
let vaultLinksDoc: unknown = null;
const vaultLinksCache = new Map<string, LinkResolver<MemoryObject>>();
function vaultLinks(vaultId: string, trim = false): LinkResolver<MemoryObject> {
	if (vaultLinksDoc !== doc) {
		vaultLinksDoc = doc;
		vaultLinksCache.clear();
	}
	const cacheKey = `${trim ? 'trim' : 'raw'}:${vaultId}`;
	let links = vaultLinksCache.get(cacheKey);
	if (!links) {
		links = buildLinkIndex(Object.values(memoriesView()).filter((memory) => memory.vaultId === vaultId), { trim });
		vaultLinksCache.set(cacheKey, links);
	}
	return links;
}

// Find memories that link to a given memory (in current vault)
export function findBacklinks(memoryId: string): MemoryObject[] {
	if (isLinkedNoteId(memoryId)) return linkedLinks()?.backlinks(memoryId) ?? [];
	if (!doc) return [];
	const target = memoriesView()[memoryId];
	if (!target) return [];

	return vaultLinks(target.vaultId).backlinks(memoryId);
}

// Find the memory a [[link]] to `title` points at in the current vault: by
// title, case-insensitive; in a linked folder by its link key, then its fallbacks
export function findMemoryObjectByTitle(title: string): MemoryObject | undefined {
	const linked = linkedLinks();
	if (linked) return linked.resolve(title);
	if (!doc) return undefined;
	return vaultLinks(getCurrentVaultId()).resolve(title);
}

// Build a regex matching `term` as a whole word, case-insensitively.
function wholeWordRegex(term: string): RegExp {
	const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	// `term` may contain spaces, so we bound on non-word chars rather than \b.
	return new RegExp(`(^|[^\\p{L}\\p{N}_])(${escaped})([^\\p{L}\\p{N}_]|$)`, 'iu');
}

// Strip wikilink syntax (both raw `[[..]]` and Milkdown's escaped form) so a
// title that only appears *inside a link* isn't counted as a plain mention.
function stripWikilinks(content: string): string {
	return content.replace(/\\?\[\\?\[[^\]]+\]\]/g, ' ');
}

/**
 * Notes that mention this note's title as plain text but don't link to it —
 * Obsidian-style "unlinked mentions". Complements findBacklinks: anything that
 * already links is excluded. Titles shorter than 3 chars are skipped to avoid
 * noise. Soft-deleted notes are ignored.
 */
export function findUnlinkedMentions(memoryId: string): MemoryObject[] {
	if (isLinkedNoteId(memoryId)) {
		const note = linkedNote(memoryId);
		const noteTitle = (note?.title ?? '').trim();
		if (noteTitle.length < 3) return [];
		const linking = new Set(findBacklinks(memoryId).map((memory) => memory.id));
		const mention = wholeWordRegex(noteTitle);
		return linkedNotes().filter((memory) => memory.id !== memoryId && !linking.has(memory.id) && mention.test(stripWikilinks(memory.bodyMarkdown ?? '')));
	}
	if (!doc) return [];
	const target = memoriesView()[memoryId];
	if (!target) return [];

	const title = (target.title ?? '').trim();
	if (title.length < 3) return [];
	const vaultId = target.vaultId;
	const linking = new Set(vaultLinks(vaultId, true).backlinks(memoryId).map((memory) => memory.id));
	const mentionRe = wholeWordRegex(title);

	return Object.values(memoriesView()).filter((memory) => {
		if (memory.id === memoryId) return false;
		if (memory.vaultId !== vaultId) return false;
		if (memory.deletedAt) return false;
		// Already links to the target → it's a backlink, not an unlinked mention.
		if (linking.has(memory.id)) return false;
		return mentionRe.test(stripWikilinks(memory.bodyMarkdown ?? ''));
	});
}

/**
 * Turn the first plain-text mention of `targetTitle` in note `sourceId` into a
 * `[[wikilink]]`. Returns true if a mention was found and linked. Used by the
 * "Link" action next to an unlinked mention.
 */
export function linkUnlinkedMention(sourceId: string, targetTitle: string): boolean {
	if (isLinkedNoteId(sourceId) && !linkedWritable()) {
		showNotice(tr(READ_ONLY_NOTE));
		return false;
	}
	const memory = getMemoryObject(sourceId);
	if (!memory) return false;
	const re = wholeWordRegex(targetTitle);
	const body = memory.bodyMarkdown ?? '';
	const match = re.exec(body);
	if (!match) return false;
	// match[1] is the leading boundary char; the term itself starts after it.
	const termStart = match.index + match[1].length;
	const term = match[2];
	const newBody = body.slice(0, termStart) + `[[${term}]]` + body.slice(termStart + term.length);
	updateMemoryObject(sourceId, { bodyMarkdown: newBody });
	return true;
}

// ============ Version History ============

export interface MemoryVersion {
	// Position in the Automerge change history (ascending = older).
	index: number;
	// Change timestamp, normalized to ms since epoch.
	time: number;
	hash: string;
	title: string;
	bodyMarkdown: string;
	tags: string[];
	updatedAt: number;
}

// Automerge records change time in seconds; older/newer builds vary. Normalize
// anything that looks like seconds (< ~year 2286 in ms) up to milliseconds.
function normalizeChangeTime(time: number): number {
	if (!time) return 0;
	return time < 1e12 ? time * 1000 : time;
}

/**
 * Reconstruct the edit history of a single note from the Automerge change log.
 * Walks every committed change, materializing the note at each point, and keeps
 * only the states where its title / body / tags actually changed (deduped),
 * newest first. Returns [] if the note has no history.
 *
 * Cost note: Automerge.getHistory materializes a snapshot per change, so this
 * is O(changes × doc size). It's invoked on demand (opening the history panel),
 * not on every render, which is fine for a personal-scale vault.
 */
export function getMemoryHistory(id: string): MemoryVersion[] {
	if (!doc) return [];
	const history = Automerge.getHistory(doc);
	const versions: MemoryVersion[] = [];
	let lastSignature: string | null = null;

	history.forEach((state, index) => {
		const snapshot = state.snapshot as KurumiDocument;
		const stored = snapshot.memoryObjects?.[id];
		if (!stored) return;
		const mem = readMemory(stored);
		const tags = [...(mem.tags ?? [])];
		const signature = `${mem.title} ${mem.bodyMarkdown} ${tags.join(',')}`;
		if (signature === lastSignature) return; // unchanged at this point
		lastSignature = signature;
		versions.push({
			index,
			time: normalizeChangeTime(state.change.time),
			hash: state.change.hash ?? '',
			title: mem.title,
			bodyMarkdown: mem.bodyMarkdown,
			tags,
			updatedAt: mem.updatedAt
		});
	});

	return versions.reverse(); // newest first
}

/**
 * Restore a note's title / body / tags to a prior version. Applied as a normal
 * forward edit, so the restore is itself captured in history (and is undoable).
 */
export function restoreMemoryVersion(
	id: string,
	version: { title: string; bodyMarkdown: string; tags: string[] }
): void {
	updateMemoryObject(id, {
		title: version.title,
		bodyMarkdown: version.bodyMarkdown,
		tags: version.tags
	});
}

// ============ Reference Types ============

export interface PersonWithMetadata {
	name: string;
	count: number;
	person: Person | null; // The Person object if exists
	mentioningMemories: MemoryObject[];
}

export interface DateWithEvents {
	date: string;
	events: Event[]; // Event objects for this date
	mentioningMemories: MemoryObject[];
	todos?: ActionItem[]; // Open to-dos due that day (see $lib/agenda)
	meetings?: MeetingSeries[]; // Recurring meetings expected that day
}

/**
 * Get all people with their metadata from Person objects. Combines:
 *   1. @-mentions in memory.bodyMarkdown (typed notes)
 *   2. LLM-extracted entities in memory.participants (voice memos / meetings)
 *   3. Person records in doc.people
 *
 * Names are deduped case-insensitively but the display form preserves the
 * casing of whichever source named the person first.
 */
export function getAllPeopleWithMetadata(): PersonWithMetadata[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	// Key by lowercased name so "alice" and "Alice" don't double-count.
	const peopleMap = new Map<string, PersonWithMetadata>();

	const addMention = (rawName: string, memory: MemoryObject) => {
		const key = rawName.toLowerCase();
		let entry = peopleMap.get(key);
		if (!entry) {
			entry = {
				name: rawName,
				count: 0,
				person: null,
				mentioningMemories: []
			};
			peopleMap.set(key, entry);
		}
		entry.count++;
		// Avoid double-counting the same memory (markdown + extracted both
		// referencing the same person should only show one mentioning memory).
		if (!entry.mentioningMemories.some((m) => m.id === memory.id)) {
			entry.mentioningMemories.push(memory);
		}
	};

	// First pass: collect mentions from both regex and extracted entities
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		for (const name of extractPeople(memory.bodyMarkdown)) {
			addMention(name, memory);
		}
		for (const name of memory.participants ?? []) {
			addMention(name, memory);
		}
	}

	// Second pass: link Person objects (vault contacts)
	if (doc.people) {
		for (const personObj of Object.values(doc.people)) {
			if (personObj.vaultId !== vaultId) continue;
			const key = personObj.name.toLowerCase();
			const existing = peopleMap.get(key);
			if (existing) {
				existing.person = personObj;
			} else {
				peopleMap.set(key, {
					name: personObj.name,
					count: 0,
					person: personObj,
					mentioningMemories: []
				});
			}
		}
	}

	return Array.from(peopleMap.values()).sort((a, b) => b.count - a.count);
}

/**
 * Get all dates with their events
 */
export function getAllDatesWithEvents(): DateWithEvents[] {
	if (!doc) return [];
	const vaultId = getCurrentVaultId();
	const datesMap = new Map<string, DateWithEvents>();

	// First pass: collect all date mentions from memories
	for (const memory of Object.values(memoriesView())) {
		if (memory.vaultId !== vaultId) continue;
		const dates = extractDates(memory.bodyMarkdown);

		for (const date of dates) {
			if (!datesMap.has(date)) {
				datesMap.set(date, {
					date,
					events: [],
					mentioningMemories: []
				});
			}
			const dateInfo = datesMap.get(date)!;
			dateInfo.mentioningMemories.push(memory);
		}
	}

	// Second pass: link Event objects
	if (doc.events) {
		for (const event of Object.values(doc.events)) {
			if (event.vaultId !== vaultId) continue;

			if (datesMap.has(event.date)) {
				datesMap.get(event.date)!.events.push(event);
			} else {
				// Event exists but date has no mentions
				datesMap.set(event.date, {
					date: event.date,
					events: [event],
					mentioningMemories: []
				});
			}
		}
	}

	return Array.from(datesMap.values()).sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Group dates by relative time periods for agenda view
 */
export function groupDatesByPeriod(dates: DateWithEvents[]): {
	overdue: DateWithEvents[];
	today: DateWithEvents[];
	tomorrow: DateWithEvents[];
	thisWeek: DateWithEvents[];
	nextWeek: DateWithEvents[];
	thisMonth: DateWithEvents[];
	later: DateWithEvents[];
} {
	const today = new Date();
	today.setHours(0, 0, 0, 0);

	const tomorrow = new Date(today);
	tomorrow.setDate(tomorrow.getDate() + 1);

	const endOfWeek = new Date(today);
	endOfWeek.setDate(endOfWeek.getDate() + (7 - endOfWeek.getDay()));

	const endOfNextWeek = new Date(endOfWeek);
	endOfNextWeek.setDate(endOfNextWeek.getDate() + 7);

	const endOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0);

	const groups = {
		overdue: [] as DateWithEvents[],
		today: [] as DateWithEvents[],
		tomorrow: [] as DateWithEvents[],
		thisWeek: [] as DateWithEvents[],
		nextWeek: [] as DateWithEvents[],
		thisMonth: [] as DateWithEvents[],
		later: [] as DateWithEvents[]
	};

	for (const dateInfo of dates) {
		const date = new Date(dateInfo.date + 'T00:00:00');

		if (date < today) {
			groups.overdue.push(dateInfo);
		} else if (date.getTime() === today.getTime()) {
			groups.today.push(dateInfo);
		} else if (date.getTime() === tomorrow.getTime()) {
			groups.tomorrow.push(dateInfo);
		} else if (date <= endOfWeek) {
			groups.thisWeek.push(dateInfo);
		} else if (date <= endOfNextWeek) {
			groups.nextWeek.push(dateInfo);
		} else if (date <= endOfMonth) {
			groups.thisMonth.push(dateInfo);
		} else {
			groups.later.push(dateInfo);
		}
	}

	// Sort each group chronologically
	for (const group of Object.values(groups)) {
		group.sort((a, b) => a.date.localeCompare(b.date));
	}

	// Except overdue: reverse (most recent first)
	groups.overdue.reverse();

	return groups;
}
