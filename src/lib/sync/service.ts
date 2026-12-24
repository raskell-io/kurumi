// Sync only ever sees the document: the `doc…` stores never contain a linked
// folder ($lib/linked), whichever vault is current on this device.
import {
	getDocBinary,
	mergeDoc,
	docMemoryObjects as memoryObjects,
	docFolders as folders,
	docVaults as vaults,
	docCurrentVaultId as currentVaultId,
	docPeople as people,
	docEvents as events,
	docActionItems as actionItems
} from '$lib/db';
import { msg, tr } from '$lib/i18n';
import { setSyncing, setSyncSuccess, setSyncError, syncState } from './status';
import { openFromSync, sealForSync, encryptingTransport, SyncLockedError, WrongPassphraseError, isLockMessage } from './crypto';

/** Encryption and version problems read as themselves, not as a failed transfer. */
function lockMessage(err: unknown): string | null {
	if (err instanceof SyncLockedError || err instanceof WrongPassphraseError || err instanceof NewerVaultError) return err.message;
	// Whole sentences for the person, shown (and translated) as they are.
	return err instanceof Error && (err.message === KEY_REFUSED || err.message === NOT_A_SYNC_SERVER) ? err.message : null;
}
import { get, derived, type Readable } from 'svelte/store';
// isomorphic-git is loaded on first use (`gitService`), not with the app.
import { isGitSyncConfigured, gitSyncState } from '$lib/git/status';
const gitService = () => import('$lib/git/service');
import {
	getS3Config,
	isS3Configured,
	s3Pull,
	s3Push,
	s3Test
} from './s3';
import {
	getWebDAVConfig,
	isWebDAVConfigured,
	webdavPull,
	webdavPush,
	webdavTest
} from './webdav';
import {
	hasLocalFSHandle,
	isLocalFSConfiguredSync,
	localFSPull,
	localFSPush,
	localFSPushMarkdown,
	localFSImportBlobs,
	localFSTest,
	localFSPushAllVaults,
	isLocalFSAllVaults,
	localFSReadIncoming,
	localFSRemoveIncoming,
	localFSReadTree,
	localFSReadMetadata,
	localFSManagedPaths,
	localFSVaultFolders,
	localFSRemoveImported,
	localFSExactFileExists,
	localFSHasUnread,
	localFSListing,
	listingSignature,
	type DiskMarkdownFile,
	type DiskTree,
	type MetadataFile,
	type WriteSession
} from './local-fs';
import { hashText, loadBaseText, loadFolderState, saveFolderState, type FolderState } from './folder-state';
import { mergeText } from './text-merge';
import { showNotice } from '$lib/stores/notice';
import {
	getMemoryObject,
	updateMemoryObject,
	deleteMemoryObject,
	deleteRecords,
	setMemoryIcon,
	subscribeDocChanges,
	getDocHeads,
	applyGitImport,
	applyWorkImport,
	getVaultContents,
	getVaultWorkRecords,
	addFolder,
	addVault,
	addImportedMemoryObject,
	batchUpdates,
	NewerVaultError
} from '$lib/db';
import { parseMarkdownFile, parseFrontMatter, parseMetadata, noteToMarkdownFile, noteFilePaths, type GitMetadata } from '$lib/git/convert';
import { readMetadataRecords, pickExternalChanges, hasRecords } from './metadata-import';
import { generateSlug, vaultDirNames } from '$lib/utils/markdown-export';
import {
	getAzureBlobConfig,
	isAzureBlobConfigured,
	azureBlobPull,
	azureBlobPush,
	azureBlobTest,
	azureGetObject,
	azurePutObject
} from './azure-blob';
import { s3GetObject, s3PutObject } from './s3';
import { webdavGetObject, webdavPutObject } from './webdav';
import {
	syncBlobObjects,
	gatherBlobPayloads,
	collectBlobRefs,
	type ObjectTransport
} from './blobs';
import type { MemoryObject, Folder, Person, Event, ActionItem } from '$lib/db/types';

import { storedSyncServer } from './server-address';

const SYNC_METHOD_KEY = 'kurumi-sync-method';
const MIRROR_METHODS_KEY = 'kurumi-sync-mirrors';
const MIN_SYNC_INTERVAL_MS = 10000;

export type SyncMethod = 'r2' | 'git' | 's3' | 'webdav' | 'local-fs' | 'azure-blob' | null;

interface SyncConfig {
	url: string;
	token: string;
}

/**
 * Get the current sync method
 */
const ALL_SYNC_METHODS: SyncMethod[] = ['r2', 'git', 's3', 'webdav', 'local-fs', 'azure-blob'];

export function getSyncMethod(): SyncMethod {
	if (typeof localStorage === 'undefined') return null;
	const method = localStorage.getItem(SYNC_METHOD_KEY);
	if (method && ALL_SYNC_METHODS.includes(method as SyncMethod)) return method as SyncMethod;
	// Auto-detect from configured providers
	if (getSyncConfig()) return 'r2';
	if (isGitSyncConfigured()) return 'git';
	if (isS3Configured()) return 's3';
	if (isWebDAVConfigured()) return 'webdav';
	if (isAzureBlobConfigured()) return 'azure-blob';
	return null;
}

/**
 * Mirror methods: other sync targets that receive a copy of the
 * primary's state after every successful sync. Stored as a JSON
 * array in localStorage.
 */
export function getMirrorMethods(): SyncMethod[] {
	if (typeof localStorage === 'undefined') return [];
	try {
		const raw = localStorage.getItem(MIRROR_METHODS_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed)
			? parsed.filter((m: unknown) => ALL_SYNC_METHODS.includes(m as SyncMethod))
			: [];
	} catch {
		return [];
	}
}

export function setMirrorMethods(methods: SyncMethod[]): void {
	if (typeof localStorage === 'undefined') return;
	localStorage.setItem(MIRROR_METHODS_KEY, JSON.stringify(methods));
}

/**
 * Set the sync method
 */
export function setSyncMethod(method: SyncMethod): void {
	if (typeof localStorage === 'undefined') return;
	if (method) {
		localStorage.setItem(SYNC_METHOD_KEY, method);
	} else {
		localStorage.removeItem(SYNC_METHOD_KEY);
	}
}

function getSyncConfig(): SyncConfig | null {
	return storedSyncServer();
}

export function isR2SyncConfigured(): boolean {
	const config = getSyncConfig();
	return config !== null && config.url.length > 0 && config.token.length > 0;
}

export function isMethodConfigured(method: SyncMethod): boolean {
	switch (method) {
		case 'r2': return isR2SyncConfigured();
		case 'git': return isGitSyncConfigured();
		case 's3': return isS3Configured();
		case 'webdav': return isWebDAVConfigured();
		case 'local-fs': return isLocalFSConfiguredSync();
		case 'azure-blob': return isAzureBlobConfigured();
		default: return false;
	}
}

export function isSyncConfigured(): boolean {
	const method = getSyncMethod();
	if (method) return isMethodConfigured(method);
	return isR2SyncConfigured() || isGitSyncConfigured() || isS3Configured() ||
		isWebDAVConfigured() || isAzureBlobConfigured();
}

export async function testS3Connection(): Promise<{ success: boolean; error?: string }> {
	const config = getS3Config();
	if (!config) return { success: false, error: msg('S3 not configured') };
	return s3Test(config);
}

export async function testWebDAVConnection(): Promise<{ success: boolean; error?: string }> {
	const config = getWebDAVConfig();
	if (!config) return { success: false, error: msg('WebDAV not configured') };
	return webdavTest(config);
}

export async function testLocalFSConnection(): Promise<{ success: boolean; error?: string; folder?: string }> {
	return localFSTest();
}

export async function testAzureBlobConnection(): Promise<{ success: boolean; error?: string }> {
	const config = getAzureBlobConfig();
	if (!config) return { success: false, error: msg('Azure Blob not configured') };
	return azureBlobTest(config);
}

const NOT_A_SYNC_SERVER = msg('This address is a web page, not a sync server. A Kurumi server address ends in /sync.');
/** The server knows no such key: this device was removed, or the key was mistyped. */
export const KEY_REFUSED = msg('The server does not accept this device\'s key. It was removed from the devices that sync, or the key was mistyped. Connect this device again.');

export async function testConnection(): Promise<{ success: boolean; error?: string }> {
	const config = getSyncConfig();
	if (!config) {
		return { success: false, error: msg('Sync not configured') };
	}

	try {
		const response = await fetch(config.url, {
			method: 'GET',
			headers: {
				Authorization: `Bearer ${config.token}`
			}
		});

		// A web page answers anyone: the server's own page, or some other site.
		if (response.ok && (response.headers.get('Content-Type') ?? '').includes('text/html')) {
			return { success: false, error: NOT_A_SYNC_SERVER };
		}

		if (response.ok || response.status === 404) {
			// 404 is OK - means no remote doc yet
			return { success: true };
		}

		if (response.status === 401 || response.status === 403) {
			return { success: false, error: msg('The server does not accept this token. Check it for a typo, and that it is the one saved on the server.') };
		}

		return { success: false, error: `Server returned ${response.status}` };
	} catch (err) {
		const message = err instanceof Error ? err.message : msg('Network error');
		return { success: false, error: message };
	}
}

async function pullRemote(config: SyncConfig): Promise<Uint8Array | null> {
	const response = await fetch(config.url, {
		method: 'GET',
		headers: {
			Authorization: `Bearer ${config.token}`
		}
	});

	if (response.status === 404) {
		// No remote document yet
		return null;
	}

	if (response.status === 401 || response.status === 403) throw new Error(KEY_REFUSED);
	if (!response.ok) {
		throw new Error(`Pull failed: ${response.status}`);
	}
	// The server's own page (an address saved without /sync), not the notes.
	if ((response.headers.get('Content-Type') ?? '').includes('text/html')) throw new Error(NOT_A_SYNC_SERVER);

	const arrayBuffer = await response.arrayBuffer();
	return new Uint8Array(arrayBuffer);
}

async function pushToRemote(config: SyncConfig, binary: Uint8Array): Promise<void> {
	// Create a clean ArrayBuffer copy for fetch body
	const buffer = new ArrayBuffer(binary.length);
	new Uint8Array(buffer).set(binary);

	const response = await fetch(config.url, {
		method: 'PUT',
		headers: {
			Authorization: `Bearer ${config.token}`,
			'Content-Type': 'application/octet-stream'
		},
		body: buffer
	});

	if (response.status === 401 || response.status === 403) throw new Error(KEY_REFUSED);
	// Something answered that takes no notes: another site, or the server's address without /sync.
	if (response.status === 404 || response.status === 405) throw new Error(NOT_A_SYNC_SERVER);
	if (!response.ok) {
		throw new Error(`Push failed: ${response.status}`);
	}
}

/**
 * Memories belonging to the active vault — the scope for blob sync.
 */
function vaultMemories(): MemoryObject[] {
	const vaultId = get(currentVaultId);
	return get(memoryObjects).filter((m) => m.vaultId === vaultId);
}

/** R2 worker object GET by key (used for blob sync). */
async function r2GetObject(config: SyncConfig, key: string): Promise<Uint8Array | null> {
	const url = `${config.url}${config.url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
	const response = await fetch(url, { headers: { Authorization: `Bearer ${config.token}` } });
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`R2 GET failed: ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}

/** R2 worker object PUT by key (used for blob sync). */
async function r2PutObject(
	config: SyncConfig,
	key: string,
	data: Uint8Array,
	contentType: string
): Promise<void> {
	const buffer = new ArrayBuffer(data.length);
	new Uint8Array(buffer).set(data);
	const url = `${config.url}${config.url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
	const response = await fetch(url, {
		method: 'PUT',
		headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': contentType },
		body: buffer
	});
	if (!response.ok) throw new Error(`R2 PUT failed: ${response.status}`);
}

/**
 * Round-trip blobs for the active vault through an object transport. Always
 * best-effort: blob sync failures are logged but never fail the doc sync.
 */
async function syncBlobsBestEffort(transport: ObjectTransport): Promise<void> {
	try {
		await syncBlobObjects(encryptingTransport(transport), get(currentVaultId), vaultMemories());
	} catch (err) {
		console.warn('Blob sync failed (notes still synced):', err);
	}
}

/**
 * R2 sync implementation
 */
async function syncR2(): Promise<{ success: boolean; error?: string }> {
	const config = getSyncConfig();
	if (!config) {
		return { success: false, error: msg('R2 sync not configured') };
	}

	setSyncing();

	try {
		// Step 1: Pull remote document
		let remoteBinary: Uint8Array | null;
		try {
			remoteBinary = await pullRemote(config);
			if (remoteBinary) remoteBinary = await openFromSync(remoteBinary);
		} catch (pullErr) {
			const message = lockMessage(pullErr) ?? `Pull failed: ${pullErr instanceof Error ? pullErr.message : 'Failed to pull'}`;
			setSyncError(message);
			return { success: false, error: message };
		}

		// Step 2: Merge if remote exists
		if (remoteBinary !== null) {
			try {
				await mergeDoc(remoteBinary);
			} catch (mergeErr) {
				console.error('Sync merge error:', mergeErr);
				const message = lockMessage(mergeErr) ?? `Merge failed: ${mergeErr instanceof Error ? mergeErr.message : 'Merge failed'}`;
				setSyncError(message);
				return { success: false, error: message };
			}
		}

		// Step 3: Get merged local state and push
		try {
			const localBinary = binaryToPush();
			await pushToRemote(config, await sealForSync(localBinary));
		} catch (pushErr) {
			const message = lockMessage(pushErr) ?? `Push failed: ${pushErr instanceof Error ? pushErr.message : 'Failed to push'}`;
			setSyncError(message);
			return { success: false, error: message };
		}

		// Step 4: round-trip referenced blobs (images/audio).
		await syncBlobsBestEffort({
			get: (key) => r2GetObject(config, key),
			put: (key, data, ct) => r2PutObject(config, key, data, ct)
		});

		setSyncSuccess();
		return { success: true };
	} catch (err) {
		const message = err instanceof Error ? err.message : msg('Sync failed');
		console.error('Sync error:', err);
		setSyncError(message);
		return { success: false, error: message };
	}
}

/**
 * S3 sync implementation — same pull/merge/push pattern as R2 but
 * uses the S3 client with AWS SigV4 signing.
 */
async function syncS3(): Promise<{ success: boolean; error?: string }> {
	const config = getS3Config();
	if (!config) {
		return { success: false, error: msg('S3 sync not configured') };
	}

	const vaultId = get(currentVaultId);
	setSyncing();

	try {
		// Pull
		let remoteBinary: Uint8Array | null;
		try {
			remoteBinary = await s3Pull(config, vaultId);
			if (remoteBinary) remoteBinary = await openFromSync(remoteBinary);
		} catch (pullErr) {
			const message = lockMessage(pullErr) ?? `S3 pull failed: ${pullErr instanceof Error ? pullErr.message : 'Failed to pull'}`;
			setSyncError(message);
			return { success: false, error: message };
		}

		// Merge
		if (remoteBinary !== null) {
			try {
				await mergeDoc(remoteBinary);
			} catch (mergeErr) {
				const message = lockMessage(mergeErr) ?? `S3 merge failed: ${mergeErr instanceof Error ? mergeErr.message : 'Merge failed'}`;
				setSyncError(message);
				return { success: false, error: message };
			}
		}

		// Push
		try {
			const localBinary = binaryToPush();
			await s3Push(config, vaultId, await sealForSync(localBinary));
		} catch (pushErr) {
			const message = pushErr instanceof Error ? pushErr.message : msg('Failed to push');
			setSyncError(`S3 push failed: ${message}`);
			return { success: false, error: `S3 push failed: ${message}` };
		}

		await syncBlobsBestEffort({
			get: (key) => s3GetObject(config, key),
			put: (key, data, ct) => s3PutObject(config, key, data, ct)
		});

		setSyncSuccess();
		return { success: true };
	} catch (err) {
		const message = err instanceof Error ? err.message : msg('S3 sync failed');
		setSyncError(message);
		return { success: false, error: message };
	}
}

/**
 * WebDAV sync implementation
 */
async function syncWebDAV(): Promise<{ success: boolean; error?: string }> {
	const config = getWebDAVConfig();
	if (!config) return { success: false, error: msg('WebDAV not configured') };
	const vaultId = get(currentVaultId);
	setSyncing();
	try {
		const remoteBinary = await webdavPull(config, vaultId);
		if (remoteBinary) await mergeDoc(await openFromSync(remoteBinary));
		const localBinary = binaryToPush();
		await webdavPush(config, vaultId, await sealForSync(localBinary));
		await syncBlobsBestEffort({
			get: (key) => webdavGetObject(config, key),
			put: (key, data, ct) => webdavPutObject(config, key, data, ct)
		});
		setSyncSuccess();
		return { success: true };
	} catch (err) {
		const failure = err instanceof Error ? err.message : msg('WebDAV sync failed');
		setSyncError(failure);
		return { success: false, error: failure };
	}
}

/**
 * Normalize a markdown body for comparison: unify newlines, trim trailing
 * whitespace per line, collapse blank runs. Mirrors git sync's canonical
 * comparison so the export round-trip doesn't read as an edit.
 */
function canonicalBody(body: string): string {
	return (body ?? '')
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((line) => line.replace(/\s+$/, ''))
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function tagsEqual(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const sortedB = [...b].sort();
	return [...a].sort().every((tag, i) => tag === sortedB[i]);
}

// Did this file change from outside since we wrote it? Without a record of
// that (first sync after picking a folder), its date decides.
function changedOnDisk(file: DiskMarkdownFile, state: FolderState, lastSyncedAt: number | null): boolean {
	const base = state.files[file.path.toLowerCase()];
	return base !== undefined
		? hashText(file.content) !== base
		: lastSyncedAt == null || file.lastModified > lastSyncedAt;
}

// No record of our last write (cleared browser data, a new device): did this
// file's copy of the note predate the note's latest edit? Then both changed,
// and a stale file can't simply replace newer text.
function writtenBefore(modified: unknown, updatedAt: number): boolean {
	const written = typeof modified === 'string' ? Date.parse(modified) : NaN;
	return !Number.isNaN(written) && written < updatedAt;
}

/**
 * Apply edits made to the .md files on disk: body, tags, title (`name`), emoji
 * icon, and `deleted: true` (to the Trash). The note is the one named by the
 * frontmatter `id`, or for a file without one (an agent rewriting the whole
 * file), the note Kurumi last wrote to that path. An empty file is ignored:
 * more likely a write in progress than a wish to erase the note.
 *
 * A file is edited if it differs from what we last wrote there, and the note
 * changed in the app if it differs from that too. If both happened, the two
 * are merged where they touch different lines; otherwise the app's note stays
 * and the file's version becomes a note of its own. Neither side is lost. `vaultId` limits the import to one vault;
 * null (all-vaults layout) accepts notes from any vault.
 */
async function importLocalFSEdits(
	files: DiskMarkdownFile[],
	vaultId: string | null,
	lastSyncedAt: number | null,
	session: WriteSession,
	managed: Map<string, string>
): Promise<void> {
	const { state, consumed } = session;
	for (const file of files) {
		const content = file.content.replace(/\r\n?/g, '\n');
		if (!content.trim()) continue;
		const { frontMatter } = parseFrontMatter(content);
		const ownId = typeof frontMatter.id === 'string' && frontMatter.id ? frontMatter.id : null;
		const lowered = file.path.toLowerCase();
		const id = ownId ?? managed.get(lowered);
		if (!id) continue;

		const existing = getMemoryObject(id);
		if (!existing || existing.deletedAt) continue; // importNewLocalFiles' case
		if (vaultId !== null && existing.vaultId !== vaultId) continue;
		if (!changedOnDisk(file, state, lastSyncedAt)) continue; // what differs, if anything, is newer in the app
		consumed.add(lowered);

		if (frontMatter.deleted === true || frontMatter.deleted === 'true') {
			deleteMemoryObject(existing.id);
			continue;
		}

		const parsed = parseMarkdownFile(file.path, content);
		// No id: not our frontmatter, so what it leaves out says nothing.
		const tags = ownId || Array.isArray(frontMatter.tags) ? parsed.tags : existing.tags;
		const bodyChanged = canonicalBody(parsed.content) !== canonicalBody(existing.bodyMarkdown);
		const named = typeof frontMatter.name === 'string' && frontMatter.name.trim() ? parsed.title : existing.title;
		const base = state.files[lowered];
		const docChanged =
			base !== undefined
				? hashText(noteToMarkdownFile(existing, []).content) !== base
				: writtenBefore(frontMatter.modified, existing.updatedAt);

		let body = parsed.content;
		let finalTags = tags;
		let finalTitle = named;
		if (docChanged && bodyChanged) {
			// Both edited. Different parts merge; the same lines can't, and then
			// the app's note stays and the file's text becomes a note of its own.
			const baseText = await loadBaseText(lowered);
			const baseFile = baseText === undefined ? null : parseFrontMatter(baseText.replace(/\r\n?/g, '\n'));
			const merged = baseFile ? mergeText(baseFile.body, existing.bodyMarkdown, parsed.content) : null;
			if (merged === null) {
				addImportedMemoryObject({
					title: `${existing.title || 'Untitled'} (edit from folder)`,
					bodyMarkdown: parsed.content,
					tags,
					folderId: existing.folderId,
					vaultId: existing.vaultId,
					createdAt: Date.now(),
					updatedAt: Date.now()
				});
				continue;
			}
			body = merged;
			// The file's title and tags only if it really changed them.
			const baseTags = Array.isArray(baseFile!.frontMatter.tags) ? baseFile!.frontMatter.tags.map(String) : [];
			if (tagsEqual(tags, baseTags)) finalTags = existing.tags;
			if (baseFile!.frontMatter.name === frontMatter.name) finalTitle = existing.title;
		}

		if (canonicalBody(body) !== canonicalBody(existing.bodyMarkdown) || !tagsEqual(finalTags, existing.tags) || finalTitle !== existing.title) {
			updateMemoryObject(existing.id, { bodyMarkdown: body, tags: [...finalTags], title: finalTitle });
		}
		if (ownId) {
			const emoji = existing.icon?.startsWith('data:') ? existing.icon : (parsed.icon ?? null);
			if (emoji !== (existing.icon ?? null)) setMemoryIcon(existing.id, emoji);
		}
	}
}

/**
 * Bring in notes and folders that were added to the folder from outside
 * Kurumi (a file manager, Obsidian, `git pull` by the local agent, …).
 *
 * - A markdown file Kurumi doesn't know (not one it wrote, no known id)
 *   becomes a note: title from frontmatter `name`/`title` or the file
 *   name, tags from frontmatter, folder from its directory.
 * - Directories become folders (matched by name, or by the slug Kurumi
 *   itself writes, so its own folders aren't duplicated); empty ones too.
 * - In the all-vaults layout, a new top-level directory becomes a vault.
 *
 * Returns the imported files so the caller can remove them once the note
 * has been written under Kurumi's own path for it (see syncLocalFS).
 */
async function importNewLocalFiles(
	{ files, emptyDirs }: DiskTree,
	allVaults: boolean,
	currentVaultId: string,
	session: WriteSession,
	lastSyncedAt: number | null
): Promise<{ path: string; memoryId: string }[]> {
	// Case-insensitive: on macOS a file Kurumi wrote as "work/a.md" may be
	// listed under the name the user first gave it ("Work/A.md").
	const managedPaths = await localFSManagedPaths();
	const managed = new Set([...managedPaths.keys()].map((p) => p.toLowerCase()));
	const managedLowered = new Map([...managedPaths].map(([path, noteId]) => [path.toLowerCase(), noteId]));
	const onDisk = new Set(files.map((f) => f.path.toLowerCase()));

	// Top-level directory → vault (all-vaults layout).
	const dirToVault = new Map<string, string>();
	if (allVaults) {
		const known = get(vaults);
		const names = vaultDirNames(known);
		for (const v of known) {
			dirToVault.set(v.name.toLowerCase(), v.id);
			dirToVault.set(names.get(v.id)!.toLowerCase(), v.id);
		}
		for (const [id, dir] of Object.entries(await localFSVaultFolders())) dirToVault.set(dir.toLowerCase(), id);
	}

	const locate = (path: string, isDir: boolean): { vaultId: string; dirs: string[] } => {
		const parts = path.split('/');
		const dirs = isDir ? parts : parts.slice(0, -1);
		if (!allVaults || dirs.length === 0) return { vaultId: currentVaultId, dirs };
		let vaultId = dirToVault.get(dirs[0].toLowerCase());
		if (!vaultId) {
			vaultId = addVault(dirs[0]).id;
			dirToVault.set(dirs[0].toLowerCase(), vaultId);
		}
		return { vaultId, dirs: dirs.slice(1) };
	};

	const ensureFolder = (vaultId: string, dirs: string[]): string | null => {
		let parentId: string | null = null;
		for (const name of dirs) {
			const key = name.toLowerCase();
			const existing = getVaultContents(vaultId).folders.find(
				(f) => f.parentId === parentId && (f.name.toLowerCase() === key || generateSlug(f.name) === key)
			);
			parentId = (existing ?? addFolder(name, parentId, vaultId)).id;
		}
		return parentId;
	};

	for (const dir of emptyDirs) {
		const { vaultId, dirs } = locate(dir, true);
		ensureFolder(vaultId, dirs);
	}

	const imported: { path: string; memoryId: string }[] = [];
	// One store refresh and save for everything found (see batchUpdates).
	batchUpdates(() => {
		for (const file of files) {
			const lowered = file.path.toLowerCase();
			const content = file.content.replace(/\r\n?/g, '\n');
			const { frontMatter, body } = parseFrontMatter(content);
			let id = typeof frontMatter.id === 'string' && frontMatter.id ? frontMatter.id : undefined;
			const changed = changedOnDisk(file, session.state, lastSyncedAt);
			// Handled as an edit: on its way to the Trash, not a new note.
			if (frontMatter.deleted === true || frontMatter.deleted === 'true') continue;
			const isGone = (noteId: string | undefined) => {
				const note = noteId ? getMemoryObject(noteId) : undefined;
				return !note || !!note.deletedAt;
			};
			if (managed.has(lowered)) {
				// A path Kurumi wrote. Still a new note if something else was
				// put there: another id, or text after its note went to the Trash.
				if (!changed || !content.trim()) continue;
				const owner = managedLowered.get(lowered);
				if (!(id ? isGone(id) : isGone(owner))) continue;
			}
			// An edit of a note in the Trash can't apply to it, but mustn't vanish.
			if (id && changed && getMemoryObject(id)?.deletedAt) id = undefined;
			const { vaultId, dirs } = locate(file.path, false);
			// Without an id, the same title and text in this vault is that note
			// again (a restored backup, a copy): nothing to add.
			if (!id && changed) {
				const named = [frontMatter.name, frontMatter.title].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
				const title = named?.trim() ?? file.path.split('/').pop()!.replace(/\.(md|markdown)$/i, '');
				const match = getVaultContents(vaultId).memories.find(
					(m) => m.title.toLowerCase() === title.toLowerCase().replace(/-/g, ' ') && canonicalBody(m.bodyMarkdown) === canonicalBody(body)
				);
				if (match) {
					session.consumed.add(lowered);
					imported.push({ path: file.path, memoryId: match.id });
					continue;
				}
			}
			const known = id ? getMemoryObject(id) : undefined;
			if (known) {
				// Edits are handled separately. A known note here and not at the
				// path we wrote it to has been moved.
				const previous = [...managedPaths].find(([, noteId]) => noteId === id)?.[0];
				if (!known.deletedAt && known.vaultId === vaultId && previous && !onDisk.has(previous.toLowerCase())) {
					updateMemoryObject(known.id, { folderId: ensureFolder(vaultId, dirs) });
					imported.push({ path: file.path, memoryId: known.id });
					session.consumed.add(lowered);
				}
				continue;
			}
			session.consumed.add(lowered);

			const fileName = file.path.split('/').pop()!.replace(/\.(md|markdown)$/i, '');
			const named = [frontMatter.name, frontMatter.title].find((v) => typeof v === 'string' && v.trim());
			const created = typeof frontMatter.created === 'string' ? Date.parse(frontMatter.created) : NaN;
			const tags = Array.isArray(frontMatter.tags) ? frontMatter.tags.map(String) : [];
			const memory = addImportedMemoryObject({
				id,
				title: (named as string | undefined)?.trim() || fileName,
				bodyMarkdown: body,
				tags,
				folderId: ensureFolder(vaultId, dirs),
				vaultId,
				createdAt: Number.isNaN(created) ? file.lastModified : created,
				updatedAt: file.lastModified
			});
			imported.push({ path: file.path, memoryId: memory.id });
		}
	});
	return imported;
}

/**
 * Records added to or edited in `.kurumi/metadata.json` from outside Kurumi
 * (see agent-guide.md). Must run before the mirror is rewritten.
 */
async function importMetadataRecords(files: MetadataFile[], lastSyncedAt: number | null, state: FolderState): Promise<void> {
	for (const { metadata, path } of files) {
		const vaultId = metadata?.vault?.id;
		if (!metadata || !vaultId || !get(vaults).some((v) => v.id === vaultId)) continue;
		const contents = getVaultContents(vaultId);
		const baseText = await loadBaseText(path.toLowerCase());
		const baseMetadata = baseText ? parseMetadata(baseText) : null;
		const { changes, deletions } = pickExternalChanges(
			readMetadataRecords(metadata, vaultId),
			// Through the same reader, so both sides compare field for field.
			readMetadataRecords(
				{
					...metadata,
					people: contents.people,
					events: contents.events,
					actionItems: contents.actionItems,
					work: getVaultWorkRecords(vaultId)
				} as unknown as GitMetadata,
				vaultId
			),
			state.records[vaultId],
			lastSyncedAt,
			baseMetadata ? readMetadataRecords(baseMetadata, vaultId) : undefined
		);
		if (deletions.length > 0) {
			deleteRecords(deletions);
		}
		if (!hasRecords(changes)) continue;
		batchUpdates(() => {
			applyGitImport({
				memories: [],
				folders: [],
				people: changes.people,
				events: changes.events,
				actionItems: changes.actionItems
			});
			applyWorkImport(changes.work);
		});
	}
}

/** The vaults the folder mirror writes: the document's current one, or all of the document's. */
export function mirroredVaultIds(allVaults: boolean): string[] {
	return allVaults ? get(vaults).map((v) => v.id) : [get(currentVaultId)];
}

// After the mirror has been written, drop each imported file whose note
// now lives under a different (Kurumi-named) path, so it isn't imported
// twice. Only when both exist as separate files: on a case-insensitive
// disk a path differing only in case is the very same file.
async function removeImportedOriginals(
	imported: { path: string; memoryId: string }[],
	allVaults: boolean
): Promise<void> {
	const dirNames = vaultDirNames(get(vaults));
	const mirrored = mirroredVaultIds(allVaults);
	// Where each note in the mirror now lives, and the paths that are taken.
	const canonicalOf = new Map<string, string>();
	for (const vaultId of mirrored) {
		const { memories, folders } = getVaultContents(vaultId);
		const prefix = allVaults ? `${dirNames.get(vaultId)}/` : '';
		for (const [id, path] of noteFilePaths(memories, folders)) canonicalOf.set(id, prefix + path);
	}
	const taken = new Set([...canonicalOf.values()].map((p) => p.toLowerCase()));

	const remove: string[] = [];
	for (const { path, memoryId } of imported) {
		const memory = getMemoryObject(memoryId);
		if (!memory) continue;
		// Taken in for a vault that isn't the one being mirrored: it's safe in
		// the database, and left here it would be imported again.
		const canonical = canonicalOf.get(memoryId);
		if (!canonical) {
			remove.push(path);
			continue;
		}
		if (canonical === path || taken.has(path.toLowerCase())) continue; // another note's file now
		if ((await localFSExactFileExists(canonical)) && (await localFSExactFileExists(path))) remove.push(path);
	}
	await localFSRemoveImported(remove);
}

/**
 * Local filesystem sync implementation
 */
let localFSRun: Promise<unknown> | null = null;

// One at a time, and a call during a run gets a run of its own afterwards,
// so it sees everything that was in the folder when it was made.
async function syncLocalFS(): Promise<{ success: boolean; error?: string }> {
	while (localFSRun) await localFSRun.catch(() => {});
	const run = runLocalFSSync();
	localFSRun = run;
	try {
		return await run;
	} finally {
		localFSRun = null;
	}
}

let reportedBadMetadata = '';

async function runLocalFSSync(): Promise<{ success: boolean; error?: string }> {
	setSyncing();
	try {
		const remoteBinary = await localFSPull();
		if (remoteBinary) await mergeDoc(remoteBinary);
		for (const incoming of await localFSReadIncoming()) {
			await mergeDoc(incoming.data);
			await localFSRemoveIncoming(incoming.name);
		}

		// Import blob bytes (images/audio) written into the folder by another
		// device before we overwrite/append on push.
		try {
			await localFSImportBlobs();
		} catch (blobErr) {
			console.warn('Local FS blob import failed:', blobErr);
		}

		const vaultId = get(currentVaultId);
		const allVaults = isLocalFSAllVaults();

		// Everything is read once, here. What differs from this by the time
		// we write changed mid-sync and is left for the next one.
		const session: WriteSession = {
			expected: new Map(),
			state: await loadFolderState(),
			skipped: false,
			failed: [],
			consumed: new Set(),
			rescued: []
		};
		const lastSyncedAt = get(syncState).lastSyncedAt;
		const before = await localFSListing();
		const tree = await localFSReadTree();
		for (const file of tree.files) session.expected.set(file.path.toLowerCase(), hashText(file.content));
		const metadataFiles = await localFSReadMetadata();
		for (const file of metadataFiles) {
			if (file.metadata) {
				session.expected.set(file.path.toLowerCase(), hashText(file.text));
				session.consumed.add(file.path.toLowerCase());
			} else {
				// Not valid JSON, maybe half written: never overwritten, so a
				// hand edit in it can still be finished or fixed.
				const fingerprint = hashText(file.text);
				if (reportedBadMetadata !== fingerprint) {
					reportedBadMetadata = fingerprint;
					showNotice(tr("{path} isn't valid JSON. Kurumi leaves it alone until it's fixed.", { path: file.path }));
				}
			}
		}

		// Without metadata we don't know which file belongs to which note, so
		// the folder is left exactly as it is until it can be read again.
		const metadataReadable = metadataFiles.every((file) => file.metadata);
		if (!metadataReadable) session.skipped = true;
		const managed = new Map(
			[...(await localFSManagedPaths())].map(([path, id]) => [path.toLowerCase(), id])
		);
		// In the single-vault layout the folder holds the vault it says it does,
		// which may no longer be the selected one.
		const folderVaultId = metadataFiles[0]?.metadata?.vault?.id;
		const folderVault = folderVaultId && get(vaults).some((v) => v.id === folderVaultId) ? folderVaultId : vaultId;

		// Pull in edits made directly to the .md files on disk.
		try {
			await importLocalFSEdits(tree.files, allVaults ? null : folderVault, lastSyncedAt, session, managed);
		} catch (importErr) {
			console.warn('Local FS markdown import failed:', importErr);
		}

		// New files and folders added to the folder from outside Kurumi.
		let imported: { path: string; memoryId: string }[] = [];
		try {
			if (metadataReadable) imported = await importNewLocalFiles(tree, allVaults, folderVault, session, lastSyncedAt);
		} catch (importErr) {
			console.warn('Local FS new-file import failed:', importErr);
		}

		// Records (to-dos, people, projects, …) added to metadata.json.
		try {
			await importMetadataRecords(metadataFiles, lastSyncedAt, session.state);
		} catch (importErr) {
			console.warn('Local FS metadata import failed:', importErr);
		}

		// The database file may have been replaced since we read it (the sync
		// agent merging a pull): merge that in rather than overwrite it.
		const latestBinary = await localFSPull();
		if (latestBinary && remoteBinary && !sameBytes(latestBinary, remoteBinary)) await mergeDoc(latestBinary);
		const localBinary = binaryToPush();
		// A locked database file mustn't keep the notes and metadata from being written.
		try {
			await localFSPush(localBinary);
		} catch (err) {
			console.warn('Could not write kurumi-sync.bin:', err);
			session.failed.push('kurumi-sync.bin');
		}

		// Also write a human-readable markdown mirror (one .md per note,
		// mirroring the folder tree) of the current vault, or of every vault
		// in its own subfolder. The binary above stays the source of truth
		// for pull/merge.
		const vault = get(vaults).find((v) => v.id === vaultId);
		if (!metadataReadable) {
			// See above: wait for the file to be fixed.
		} else if (allVaults) {
			const mirrors = await Promise.all(
				get(vaults).map(async (v) => {
					const contents = getVaultContents(v.id);
					const blobs = await gatherBlobPayloads(collectBlobRefs(contents.memories));
					return { vault: v, ...contents, blobs, work: getVaultWorkRecords(v.id) };
				})
			);
			await localFSPushAllVaults(mirrors, session);
		} else if (vault) {
			const vaultMems = get(memoryObjects).filter((m) => m.vaultId === vaultId);
			const blobs = await gatherBlobPayloads(collectBlobRefs(vaultMems));
			await localFSPushMarkdown(
				vaultMems,
				get(folders).filter((f) => f.vaultId === vaultId),
				vault,
				get(people).filter((p) => p.vaultId === vaultId),
				get(events).filter((e) => e.vaultId === vaultId),
				get(actionItems).filter((a) => a.vaultId === vaultId),
				blobs,
				getVaultWorkRecords(vaultId),
				session
			);
		}

		try {
			await removeImportedOriginals(imported, allVaults);
		} catch (cleanupErr) {
			console.warn('Local FS cleanup of imported files failed:', cleanupErr);
		}

		if (session.rescued.length > 0) {
			showNotice(tr('Kept a copy of {n} changed file(s) in .kurumi/rescued', { n: session.rescued.length }));
		}

		// Something left for the next run: no signature makes the watch start it.
		// That includes files added or edited since we read the folder, which a
		// signature would otherwise pass off as synced.
		const after = await localFSListing();
		if (before && after && !session.skipped) session.skipped = await localFSHasUnread(before, after, session);
		session.state.signature = session.skipped || !after ? null : listingSignature(after);
		await saveFolderState(session.state);

		if (session.failed.length > 0) {
			const named = session.failed.slice(0, 3).join(', ');
			const failure =
				session.failed.length > 3
					? tr("Everything else is synced, but these couldn't be written: {named} and {more} more", { named, more: session.failed.length - 3 })
					: tr("Everything else is synced, but these couldn't be written: {named}", { named });
			setSyncError(failure);
			return { success: false, error: failure };
		}

		setSyncSuccess();
		return { success: true };
	} catch (err) {
		const failure = err instanceof Error ? err.message : msg('Local FS sync failed');
		setSyncError(failure);
		return { success: false, error: failure };
	}
}

/**
 * Azure Blob sync implementation
 */
async function syncAzureBlob(): Promise<{ success: boolean; error?: string }> {
	const config = getAzureBlobConfig();
	if (!config) return { success: false, error: msg('Azure Blob not configured') };
	const vaultId = get(currentVaultId);
	setSyncing();
	try {
		const remoteBinary = await azureBlobPull(config, vaultId);
		if (remoteBinary) await mergeDoc(await openFromSync(remoteBinary));
		const localBinary = binaryToPush();
		await azureBlobPush(config, vaultId, await sealForSync(localBinary));
		await syncBlobsBestEffort({
			get: (key) => azureGetObject(config, key),
			put: (key, data, ct) => azurePutObject(config, key, data, ct)
		});
		setSyncSuccess();
		return { success: true };
	} catch (err) {
		const failure = err instanceof Error ? err.message : msg('Azure Blob sync failed');
		setSyncError(failure);
		return { success: false, error: failure };
	}
}

/**
 * Push the current doc binary to a specific method. Used by the
 * mirror system to replicate to non-primary targets.
 */
async function pushToMethod(method: SyncMethod, binary: Uint8Array): Promise<void> {
	const vaultId = get(currentVaultId);
	switch (method) {
		case 'r2': {
			const config = getSyncConfig();
			if (config) await pushToRemote(config, await sealForSync(binary));
			break;
		}
		case 's3': {
			const config = getS3Config();
			if (config) await s3Push(config, vaultId, await sealForSync(binary));
			break;
		}
		case 'webdav': {
			const config = getWebDAVConfig();
			if (config) await webdavPush(config, vaultId, await sealForSync(binary));
			break;
		}
		case 'local-fs': {
			await localFSPush(binary);
			break;
		}
		case 'azure-blob': {
			const config = getAzureBlobConfig();
			if (config) await azureBlobPush(config, vaultId, await sealForSync(binary));
			break;
		}
		// Git mirrors are not supported — git sync has its own round-trip
		// format (markdown files) that can't be driven by a binary push.
		case 'git':
		default:
			break;
	}
}

/**
 * After a successful primary sync, push the merged state to all
 * configured mirrors. Mirrors are best-effort: individual failures
 * are logged but don't fail the overall sync.
 */
async function pushToMirrors(): Promise<void> {
	const mirrors = getMirrorMethods();
	if (mirrors.length === 0) return;

	const primary = getSyncMethod();
	const binary = getDocBinary();

	for (const mirror of mirrors) {
		if (mirror === primary || !mirror) continue;
		try {
			await pushToMethod(mirror, binary);
		} catch (err) {
			console.warn(`Mirror push to ${mirror} failed:`, err);
		}
	}
}

/**
 * Git sync implementation
 */
async function syncGitMethod(): Promise<{ success: boolean; error?: string }> {
	if (!isGitSyncConfigured()) {
		return { success: false, error: msg('Git sync not configured') };
	}

	try {
		const currentVault = get(vaults).find((v) => v.id === get(currentVaultId));
		if (!currentVault) {
			return { success: false, error: msg('No vault selected') };
		}

		const localMemories = get(memoryObjects).filter((m) => m.vaultId === currentVault.id);
		const localFolders = get(folders).filter((f) => f.vaultId === currentVault.id);
		const localPeople = get(people).filter((p) => p.vaultId === currentVault.id);
		const localEvents = get(events).filter((e) => e.vaultId === currentVault.id);
		const localActionItems = get(actionItems).filter(
			(a) => a.vaultId === currentVault.id
		);

		// Import callback — invoked by syncGit with the merged (local ⊕ remote)
		// entity lists when the pull brought in remote changes. Persist them
		// into the Automerge store so notes created/edited on another device
		// actually show up here (previously this was a no-op placeholder, so
		// git pulls never imported remote changes).
		const onImport = async (
			importedMemories: MemoryObject[],
			importedFolders: Folder[],
			importedPeople: Person[],
			importedEvents: Event[],
			importedActionItems: ActionItem[],
			noteExtrasKnown: boolean
		) => {
			applyGitImport({
				memories: importedMemories,
				folders: importedFolders,
				people: importedPeople,
				events: importedEvents,
				actionItems: importedActionItems,
				noteExtrasKnown
			});
		};

		const lastSyncedAt = get(gitSyncState).lastSyncedAt;
		const { syncGit } = await gitService();
		await syncGit(
			localMemories,
			localFolders,
			currentVault,
			localPeople,
			localEvents,
			localActionItems,
			lastSyncedAt,
			onImport
		);
		return { success: true };
	} catch (err) {
		const message = err instanceof Error ? err.message : msg('Git sync failed');
		// Conflicts aren't really errors — they need user input. The
		// git service already transitioned gitSyncState to 'conflict',
		// so we just report the pause without flagging an error.
		if (message.includes('conflict')) {
			console.log('Git sync paused for conflict resolution');
			return { success: false, error: message };
		}
		console.error('Git sync error:', err);
		return { success: false, error: message };
	}
}

// ---------------------------------------------------------------------------
// What has been synced, and a cheap way to see that another device synced
// ---------------------------------------------------------------------------

/** Heads of the document as last pushed by a successful sync; null before the first one. */
let syncedHeads: string | null = null;
/** Heads of the document handed to the running sync's push. */
let pushedHeads: string | null = null;
let runningSync: Promise<unknown> | null = null;

/** The document to push; remembers what it contains (edits made after it aren't synced yet). */
function binaryToPush(): Uint8Array {
	pushedHeads = getDocHeads();
	return getDocBinary();
}

/** Are there changes on this device that no successful sync has sent yet? */
export function hasUnsyncedChanges(): boolean {
	return syncedHeads === null || getDocHeads() !== syncedHeads;
}

/**
 * The head marker: a few bytes beside the synced copy saying which changes
 * it holds. Devices read it every few seconds while open (`watchRemote`),
 * and only run a full sync (which downloads the whole copy) when it moved.
 * It goes through the same object API as files, so servers deployed before
 * it existed carry it too, and it's sealed like them when encryption is on.
 * A device on an older Kurumi doesn't write it; its changes arrive with the
 * next regular sync instead.
 */
const REMOTE_HEAD_KEY = 'kurumi-sync-remote-head';
/** The marker as last read, until a sync has taken that state in. */
let seenRemoteHead: string | null = null;
/** A marker whose sync can't succeed without the person (locked, newer version): don't retry it every few seconds. */
let failedRemoteHead: string | null = null;

/** Where this device's sync keeps small objects beside the notes (the head marker; the check's test write), or null for git and the local folder. */
export function syncObjects(): { transport: ObjectTransport; key: string } | null {
	return headMarker();
}

function headMarker(): { transport: ObjectTransport; key: string } | null {
	const vaultId = get(currentVaultId);
	switch (getSyncMethod()) {
		case 'r2': {
			const config = getSyncConfig();
			return config && {
				key: 'kurumi-sync/head',
				transport: { get: (key) => r2GetObject(config, key), put: (key, data, ct) => r2PutObject(config, key, data, ct) }
			};
		}
		case 's3': {
			const config = getS3Config();
			return config && {
				key: `kurumi-sync/${vaultId}.head`,
				transport: { get: (key) => s3GetObject(config, key), put: (key, data, ct) => s3PutObject(config, key, data, ct) }
			};
		}
		case 'webdav': {
			const config = getWebDAVConfig();
			return config && {
				key: `kurumi-sync/${vaultId}.head`,
				transport: { get: (key) => webdavGetObject(config, key), put: (key, data, ct) => webdavPutObject(config, key, data, ct) }
			};
		}
		case 'azure-blob': {
			const config = getAzureBlobConfig();
			return config && {
				key: `kurumi-sync/${vaultId}.head`,
				transport: { get: (key) => azureGetObject(config, key), put: (key, data, ct) => azurePutObject(config, key, data, ct) }
			};
		}
		default:
			return null; // git and the local folder have no object store
	}
}

/** Tell other devices what the synced copy now holds (after a successful sync). */
async function publishHead(): Promise<void> {
	const marker = headMarker();
	if (!marker || syncedHeads === null) return;
	// It says so already: we wrote it, or the sync brought us to exactly what we read.
	const says = seenRemoteHead ?? localStorage.getItem(REMOTE_HEAD_KEY);
	seenRemoteHead = null;
	if (says !== syncedHeads) {
		await encryptingTransport(marker.transport).put(marker.key, new TextEncoder().encode(syncedHeads), 'text/plain');
	}
	localStorage.setItem(REMOTE_HEAD_KEY, syncedHeads);
}

/**
 * Has another device synced since this one last looked? Costs one small
 * request. False when unknown (no marker yet, offline, an error).
 */
export async function remoteChanged(): Promise<boolean> {
	const marker = headMarker();
	if (!marker) return false;
	try {
		// Throws while this device can't open the synced copy: unknown, so false.
		const bytes = await encryptingTransport(marker.transport).get(marker.key);
		if (!bytes) return false;
		const head = new TextDecoder().decode(bytes);
		if (head === localStorage.getItem(REMOTE_HEAD_KEY) || head === failedRemoteHead) return false;
		seenRemoteHead = head;
		return true;
	} catch {
		return false;
	}
}

/**
 * Main sync function - delegates to R2 or Git based on config
 */
export function sync(): Promise<{ success: boolean; error?: string }> {
	const run = runSync();
	runningSync = run;
	const done = () => {
		if (runningSync === run) runningSync = null;
	};
	run.then(done, done);
	return run;
}

async function runSync(): Promise<{ success: boolean; error?: string }> {
	const method = getSyncMethod();
	// Methods that don't push the database (git) have sent what was there at the start.
	pushedHeads = getDocHeads();

	let result: { success: boolean; error?: string };

	switch (method) {
		case 'git':
			result = await syncGitMethod();
			break;
		case 's3':
			result = await syncS3();
			break;
		case 'webdav':
			result = await syncWebDAV();
			break;
		case 'local-fs':
			result = await syncLocalFS();
			break;
		case 'azure-blob':
			result = await syncAzureBlob();
			break;
		case 'r2':
		default:
			result = await syncR2();
			break;
	}

	// After a successful primary sync, push the merged state to all
	// configured mirror methods. This is best-effort — mirror failures
	// don't affect the primary result.
	if (!result.success) {
		// Anything else (a network or server hiccup) is tried again at the next look.
		const needsPerson = isLockMessage(result.error) || result.error === new NewerVaultError().message;
		failedRemoteHead = needsPerson ? seenRemoteHead : null;
		seenRemoteHead = null;
	}
	if (result.success) {
		failedRemoteHead = null;
		syncedHeads = pushedHeads;
		try {
			await publishHead();
		} catch (err) {
			console.warn('Could not write the sync head marker:', err);
		}
		try {
			await pushToMirrors();
		} catch (err) {
			console.warn('Mirror push encountered errors:', err);
		}
	}

	return result;
}

// ---------------------------------------------------------------------------
// Unified status indicator
// ---------------------------------------------------------------------------

export type IndicatorStatus = 'idle' | 'syncing' | 'success' | 'error' | 'conflict';

export interface SyncIndicator {
	status: IndicatorStatus;
	error: string | null;
	lastSyncedAt: number | null;
	conflictCount: number;
}

/**
 * A single status the UI can render regardless of backend. The git backend
 * tracks its own richer state machine (`gitSyncState`); every other backend
 * uses `syncState`. This derived store folds whichever one is active — keyed
 * off the configured sync method — into one shape, so a single sync sign and
 * force-sync button work for all backends.
 */
export const syncIndicator: Readable<SyncIndicator> = derived(
	[gitSyncState, syncState],
	([$git, $generic]) => {
		if (getSyncMethod() === 'git') {
			const s = $git.status;
			const status: IndicatorStatus =
				s === 'conflict'
					? 'conflict'
					: s === 'error'
						? 'error'
						: s === 'success'
							? 'success'
							: s === 'idle'
								? 'idle'
								: 'syncing'; // cloning / pulling / pushing / syncing
			return {
				status,
				error: $git.error,
				lastSyncedAt: $git.lastSyncedAt,
				conflictCount: $git.conflicts.length
			};
		}
		return {
			status: $generic.status as IndicatorStatus,
			error: $generic.error,
			lastSyncedAt: $generic.lastSyncedAt,
			conflictCount: 0
		};
	}
);

// ---------------------------------------------------------------------------
// Debounced auto-sync after edits
// ---------------------------------------------------------------------------

const AUTO_SYNC_DEBOUNCE_MS = 2000;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let autoSyncStarted = false;
let autoSyncUnsub: (() => void) | null = null;

/**
 * Sync a few seconds after the user stops editing. Subscribes to the memory
 * store and debounces; the actual sync still goes through `shouldSync()`, so
 * it respects the min-interval guard and won't fire while a sync is running
 * or when sync isn't configured. The first (initial-load) emission is skipped.
 */
export function setupAutoSync(): void {
	if (autoSyncStarted) return;
	autoSyncStarted = true;
	let first = true;
	const schedule = (delay: number) => {
		if (autoSyncTimer) clearTimeout(autoSyncTimer);
		autoSyncTimer = setTimeout(() => {
			autoSyncTimer = null;
			// The change came in with a sync (another device's edit): nothing to send.
			if (!hasUnsyncedChanges()) return;
			if (shouldSync()) sync().catch(console.error);
			// Too soon after the last sync: try again, or this edit would wait
			// for the next one to go out.
			else if (isSyncConfigured()) schedule(MIN_SYNC_INTERVAL_MS);
		}, delay);
	};
	// Any change, not only to notes: to-dos and projects have to go out too.
	autoSyncUnsub = subscribeDocChanges(() => schedule(AUTO_SYNC_DEBOUNCE_MS));
	scheduleFolderWatch(FOLDER_WATCH_MS);
}

// ---------------------------------------------------------------------------
// Watching the local folder, so outside changes arrive without a click
// ---------------------------------------------------------------------------

const FOLDER_WATCH_MS = 5000;
let folderWatchTimer: ReturnType<typeof setTimeout> | null = null;
let settlingSignature: string | null = null;

function scheduleFolderWatch(delay: number): void {
	folderWatchTimer = setTimeout(async () => {
		const started = Date.now();
		try {
			await checkFolderForChanges();
		} catch (err) {
			console.warn('Watching the local folder failed:', err);
		}
		// Very large folders: spend at most about 5% of the time looking.
		if (autoSyncStarted) scheduleFolderWatch(Math.max(FOLDER_WATCH_MS, (Date.now() - started) * 20));
	}, delay);
}

async function checkFolderForChanges(): Promise<void> {
	if (getSyncMethod() !== 'local-fs' || localFSRun) return;
	const listing = await localFSListing(); // null without permission: that needs a click
	if (listing === null) return;
	const signature = listingSignature(listing);
	if (signature === (await loadFolderState()).signature) {
		settlingSignature = null;
		return;
	}
	// Still being written to? Wait until it looks the same twice.
	if (signature !== settlingSignature) {
		settlingSignature = signature;
		return;
	}
	settlingSignature = null;
	if (shouldSync()) await sync();
}

export function teardownAutoSync(): void {
	if (autoSyncTimer) {
		clearTimeout(autoSyncTimer);
		autoSyncTimer = null;
	}
	if (autoSyncUnsub) {
		autoSyncUnsub();
		autoSyncUnsub = null;
	}
	if (folderWatchTimer) {
		clearTimeout(folderWatchTimer);
		folderWatchTimer = null;
	}
	autoSyncStarted = false;
}

// Visibility change sync
let visibilityListenerAdded = false;

/** Every method but the local folder needs the network. */
export function syncNeedsNetwork(): boolean {
	return getSyncMethod() !== 'local-fs';
}

function shouldSync(): boolean {
	if (!isSyncConfigured()) return false;
	// Offline: wait for the 'online' event instead of failing.
	if (syncNeedsNetwork() && typeof navigator !== 'undefined' && !navigator.onLine) return false;

	const method = getSyncMethod();

	// Check status based on sync method
	if (method === 'git') {
		const gitState = get(gitSyncState);
		if (['cloning', 'pulling', 'pushing', 'syncing'].includes(gitState.status)) return false;
		if (gitState.lastSyncedAt) {
			const timeSinceLastSync = Date.now() - gitState.lastSyncedAt;
			if (timeSinceLastSync < MIN_SYNC_INTERVAL_MS) return false;
		}
	} else {
		const state = get(syncState);
		if (state.status === 'syncing') return false;
		if (state.lastSyncedAt) {
			const timeSinceLastSync = Date.now() - state.lastSyncedAt;
			if (timeSinceLastSync < MIN_SYNC_INTERVAL_MS) return false;
		}
	}

	return true;
}

function handleVisibilityChange(): void {
	if (document.visibilityState === 'visible') {
		if (shouldSync()) sync().catch(console.error);
		watchRemote();
	} else {
		stopWatchingRemote();
		flushSync();
	}
}

/**
 * Leaving the app (a phone going back to its home screen, a tab closing):
 * send what isn't synced yet now, not after the usual pause. A thought
 * typed and put away would otherwise stay on this device until next time.
 * The system may still cut it short; the sync at the next start covers that.
 */
function flushSync(): void {
	if (!isSyncConfigured() || getSyncMethod() === 'local-fs') return;
	if (typeof navigator !== 'undefined' && !navigator.onLine) return;
	// After the editors' own save-on-hide, which listens later than we do.
	setTimeout(async () => {
		if (!hasUnsyncedChanges()) return;
		if (autoSyncTimer) {
			clearTimeout(autoSyncTimer);
			autoSyncTimer = null;
		}
		// A sync already under way may have read the document before the last edit.
		await runningSync?.catch(() => {});
		if (hasUnsyncedChanges()) sync().catch(console.error);
	}, 0);
}

// While the app is open and visible: look for other devices' changes.
const REMOTE_WATCH_MS = 20000;
let remoteWatchTimer: ReturnType<typeof setInterval> | null = null;

function watchRemote(): void {
	if (remoteWatchTimer || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
	remoteWatchTimer = setInterval(async () => {
		if (!isSyncConfigured() || !navigator.onLine || runningSync) return;
		// Waiting for the passphrase: reading the marker would use up the one being typed.
		const state = get(syncState);
		if (state.status === 'error' && isLockMessage(state.error)) return;
		if ((await remoteChanged()) && !runningSync) sync().catch(console.error);
	}, REMOTE_WATCH_MS);
}

function stopWatchingRemote(): void {
	if (remoteWatchTimer) clearInterval(remoteWatchTimer);
	remoteWatchTimer = null;
}

// Back online: push what was edited offline.
function handleOnline(): void {
	if (shouldSync()) sync().catch(console.error);
	// Synced moments before going offline: try again once the guard allows.
	else if (isSyncConfigured()) setTimeout(() => shouldSync() && sync().catch(console.error), MIN_SYNC_INTERVAL_MS);
}

export function setupVisibilitySync(): void {
	if (typeof document === 'undefined') return;
	if (visibilityListenerAdded) return;

	document.addEventListener('visibilitychange', handleVisibilityChange);
	window.addEventListener('pagehide', flushSync);
	window.addEventListener('online', handleOnline);
	visibilityListenerAdded = true;
	// Opening the app: fetch what other devices wrote. (The local folder has
	// its own watch, and may need a click before it can be read.)
	if (document.visibilityState === 'visible') {
		if (getSyncMethod() !== 'local-fs' && shouldSync()) sync().catch(console.error);
		watchRemote();
	}
}

export function teardownVisibilitySync(): void {
	if (typeof document === 'undefined') return;
	if (!visibilityListenerAdded) return;

	document.removeEventListener('visibilitychange', handleVisibilityChange);
	window.removeEventListener('pagehide', flushSync);
	window.removeEventListener('online', handleOnline);
	stopWatchingRemote();
	visibilityListenerAdded = false;
}
