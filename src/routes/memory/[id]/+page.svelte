<script lang="ts">
	import NoteOutline from '$lib/components/NoteOutline.svelte';
	import { outlineShown } from '$lib/stores/outline';
	import { ListTree } from 'lucide-svelte';
	import { notePreview } from '$lib/utils/excerpt';
	import NotFound from '$lib/components/NotFound.svelte';
	import { page } from '$app/stores';
	import { t } from '$lib/i18n';
	import { goto, beforeNavigate } from '$app/navigation';
	import {
		updateMemoryObject,
		deleteMemoryObject,
		findBacklinks,
		vaultLinkResolver,
		findUnlinkedMentions,
		linkUnlinkedMention,
		memoryObjects,
		addMemoryObject,
		folders,
		retryMemoryProcessing,
		extractRemindersFromMemory,
		restoreMemoryObject,
		permanentlyDeleteMemoryObject,
		setMemoryIcon,
		setMemoryFavorite,
		getMemoryObject,
		currentVaultCaps
	} from '$lib/db';
	import {
		discardLinkedNote,
		isLinkedDraft,
		isLinkedNoteId,
		linkedGoneNote,
		linkedNoteInfo,
		linkedRevision,
		linkedSaveIssues,
		linkedTitleEditable,
		recreateLinkedNote,
		revealLinkedFile,
		resolveLinkedIssue,
		saveLinkedNote
	} from '$lib/linked/backend';
	import { writeBack, type EditBase } from '$lib/linked/write-back';
	import { isTauri } from '$lib/desktop';
	import LinkedConflictDialog from '$lib/components/LinkedConflictDialog.svelte';
	import { NO_NEW_NOTES } from '$lib/linked/capabilities';
	import { showNotice } from '$lib/stores/notice';
	import { pushUndo } from '$lib/stores/undo';
	import { noteBarSlot, openInSplit } from '$lib/stores/workspace';
	import { dock } from '$lib/actions/dock';
	import { menu } from '$lib/actions/overlay';
	import { autogrow } from '$lib/actions/autogrow';
	import { oneLine, singleLine } from '$lib/actions/single-line';
	import { popOut } from '$lib/motion';
	import { get } from 'svelte/store';
	import Editor from '$lib/components/Editor.svelte';
	import { stashEdit } from '$lib/unsaved';
	import InlineTemplateChooser from '$lib/components/InlineTemplateChooser.svelte';
	import LinkPreview from '$lib/components/LinkPreview.svelte';
	import NoteIcon from '$lib/components/NoteIcon.svelte';
	import IconPicker from '$lib/components/IconPicker.svelte';
	import NoteProjects from '$lib/components/NoteProjects.svelte';
	import NoteTopics from '$lib/components/NoteTopics.svelte';
	import { relatedByStructure } from '$lib/related';
	import { extractWikilinks as wikilinkTargets, extractTags, extractPeople } from '$lib/db';
	import NoteProperties from '$lib/components/NoteProperties.svelte';
	import LivingNoteBar from '$lib/components/LivingNoteBar.svelte';
	import { setPendingAnchor, takePendingAnchor, scrollToAnchor, type NoteAnchor } from '$lib/stores/anchor';
	import NoteRecordDialog, { type RecordKind } from '$lib/components/NoteRecordDialog.svelte';
	import { untrack, tick } from 'svelte';
	import { downloadSingleMemory, type MarkdownExportFormat } from '$lib/utils/markdown-export';
	import { publishMemoryAsHtml, copyMemoryAsHtml, shareMemory } from '$lib/utils/publish';
	import { getBlob } from '$lib/db/blob-store';
	import { findSemanticBacklinks } from '$lib/digest';
	import { isSemanticSearchReady } from '$lib/embeddings';
	import { linkSuggestionsEnabled } from '$lib/editor/linkSuggest';
	import type { MemoryObject } from '$lib/db/types';
	import {
		Trash2,
		Download,
		ChevronDown,
		Mic,
		RefreshCw,
		Users,
		CheckSquare,
		Lightbulb,
		HelpCircle,
		ArrowRight,
		Bell,
		ImagePlus,
		Camera,
		History,
		Link2,
		MoreHorizontal,
		FileText,
		ChevronRight,
		Sparkles,
		Share2,
		Copy,
		FileCode,
		X,
		Menu,
		Search,
		Star,
		Smile,
		FolderKanban,
		Hash,
		GraduationCap,
		Gavel,
		ListChecks,
		AlertTriangle,
		FolderOpen,
		ArrowLeft
	} from 'lucide-svelte';
	import { triggerSearch } from '$lib/stores/snackbar';
	import CameraCapture from '$lib/components/CameraCapture.svelte';
	import VersionHistoryModal from '$lib/components/VersionHistoryModal.svelte';
	import { processAndStoreImage } from '$lib/utils/image';

	let title = $state('');
	let content = $state('');
	let backlinks = $state<ReturnType<typeof findBacklinks>>([]);
	let unlinkedMentions = $state<ReturnType<typeof findUnlinkedMentions>>([]);
	let showHistory = $state(false);
	// `alike`: how close in meaning (0 to 1), only for notes the embeddings found. `score` of the others is a
	// count of what they share, on no fixed scale.
	let relatedNotes = $state<Array<{ memory: MemoryObject; score: number; shared?: string[]; alike?: number }>>([]);
	// Related by what notes share (people, projects, topics, tags, links): there at once, with no model.
	// Notes that link here are left out: they are listed just above.
	// #tags and @people are written in the text; read once per version of a note.
	const facetCache = new WeakMap<MemoryObject, MemoryObject>();
	function withWrittenRefs(note: MemoryObject): MemoryObject {
		let known = facetCache.get(note);
		if (!known) {
			const body = note.bodyMarkdown ?? '';
			known = { ...note, tags: [...new Set([...(note.tags ?? []), ...extractTags(body)])], participants: [...new Set([...(note.participants ?? []), ...extractPeople(body)])] };
			facetCache.set(note, known);
		}
		return known;
	}
	function relatedBySharing(id: string) {
		const all = get(memoryObjects).map(withWrittenRefs);
		const note = all.find((m) => m.id === id);
		return note ? relatedByStructure(note, all, wikilinkTargets, { limit: 5, exclude: new Set(findBacklinks(id).map((m) => m.id)) }) : [];
	}
	// Notes found by meaning come first; the rest keep their place after them.
	function withSemantic(found: Array<{ memory: MemoryObject; score: number }>, id: string) {
		const shared = relatedBySharing(id);
		const hint = new Map(shared.map((r) => [r.memory.id, r.shared]));
		return [...found.map((r) => ({ ...r, alike: r.score, shared: hint.get(r.memory.id) })), ...shared.filter((r) => !found.some((f) => f.memory.id === r.memory.id))].slice(0, 6);
	}
	let loadingRelated = $state(false);

	// "Looks like a duplicate of …": a related note that's nearly the same
	// (embedding similarity), shown above the editor while writing. Dismissed
	// per note on this device.
	const DUPLICATE_SIMILARITY = 0.9;
	let dismissedDuplicates = $state<string[]>([]);
	let relatedTimer: ReturnType<typeof setTimeout> | undefined;
	const duplicateKey = (id: string) => `kurumi-dup-dismissed:${id}`;
	function loadDismissedDuplicates(id: string) {
		try {
			dismissedDuplicates = JSON.parse(localStorage.getItem(duplicateKey(id)) ?? '[]');
		} catch {
			dismissedDuplicates = [];
		}
	}
	function dismissDuplicate(noteId: string, otherId: string) {
		dismissedDuplicates = [...dismissedDuplicates, otherId];
		try {
			localStorage.setItem(duplicateKey(noteId), JSON.stringify(dismissedDuplicates));
		} catch {
			// Shown again next time.
		}
	}
	let possibleDuplicate = $derived(
		linkSuggestionsEnabled() && content.trim().length >= 80
			? (relatedNotes.find((r) => (r.alike ?? 0) >= DUPLICATE_SIMILARITY && !r.memory.deletedAt && !dismissedDuplicates.includes(r.memory.id)) ?? null)
			: null
	);
	// Re-check while writing, once the embedding model is loaded (never starts a download).
	function scheduleRelatedRefresh(id: string) {
		clearTimeout(relatedTimer);
		if (!linkSuggestionsEnabled() || !isSemanticSearchReady()) return;
		relatedTimer = setTimeout(() => {
			findSemanticBacklinks(id, 5)
				.then((results) => {
					if (memory?.id === id) relatedNotes = withSemantic(results, id);
				})
				.catch(() => {});
		}, 6000);
	}
	$effect(() => () => clearTimeout(relatedTimer));
	let showMoreMenu = $state(false);
	let showExport = $state(false);
	// Something to go back to in this window (the browser's own history).
	const canGoBack = typeof history !== 'undefined' && history.length > 1;
	let moreMenuButton: HTMLButtonElement | undefined = $state();
	let iconPickerAnchor = $state<{ left: number; top: number; bottom: number } | null>(null);
	let projectPicker = $state<DOMRect | null>(null);
	let addingTopic = $state(false);
	let recordKind = $state<RecordKind | null>(null);

	function openIconPicker(e: MouseEvent) {
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		iconPickerAnchor = { left: rect.left, top: rect.top, bottom: rect.bottom };
	}
	let titleInput: HTMLTextAreaElement | undefined = $state();
	let scrollArea: HTMLDivElement | undefined = $state();
	// The outline shows on windows wide enough for it beside the note (NoteOutline).
	let outlineFits = $state(false);
	$effect(() => {
		const query = window.matchMedia('(min-width: 1280px)');
		outlineFits = query.matches;
		const change = () => (outlineFits = query.matches);
		query.addEventListener('change', change);
		return () => query.removeEventListener('change', change);
	});
	// The controls are shown in the top bar while there is one (wide window, not focus mode).
	let docked = $derived(!!$noteBarSlot);

	// Ticks every 30s so the "Edited …" label stays fresh.
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});
	let initializedForId = $state('');
	// Bump to force Milkdown editor re-mount when content is appended
	// programmatically (audio embeds, etc). Milkdown doesn't re-parse
	// markdown from external content changes, so we destroy + re-create.
	let editorRevision = $state(0);

	// Inline template chooser: visible when the note body is empty and
	// the user hasn't dismissed it (by typing). Auto-hides on first
	// content change so it never blocks the writing flow.
	let showTemplateChooser = $state(false);
	let templateChooserDismissed = $state(false);

	// Show the chooser when a fresh empty note is opened.
	$effect(() => {
		const id = $page.params.id;
		if (id && id !== initializedForId) {
			// Will be set in the init effect below; reset the dismissed flag
			// so a new navigation to a different empty note shows it again.
			templateChooserDismissed = false;
		}
	});

	// shouldShowChooser is computed below after `memory` is declared.

	function handleTemplateSelect(body: string, templateTitle: string) {
		// If the user hasn't customized the title (still "Untitled"),
		// use the template's title. Otherwise keep theirs.
		const titleIsDefault = !title || title === 'Untitled';
		if (titleIsDefault) {
			title = templateTitle;
			if (memory) {
				updateMemoryObject(memory.id, { title: templateTitle });
			}
		}

		// Fill the body
		content = body;
		if (memory) {
			updateMemoryObject(memory.id, { bodyMarkdown: body });
		}
		templateChooserDismissed = true;
	}

	function handleTemplateDismiss() {
		templateChooserDismissed = true;
	}
	let extractingReminders = $state(false);
	let extractionResult = $state<string | null>(null);
	let showCameraCapture = $state(false);
	let imageInputRef: HTMLInputElement | undefined = $state();

	// Inline audio recording state
	let isRecording = $state(false);
	let recordingType = $state<'voice' | 'meeting'>('voice');
	let mediaRecorder: MediaRecorder | null = null;
	let audioChunks: Blob[] = [];
	let recordingStartTime = $state<number>(0);

	async function startInlineRecording(type: 'voice' | 'meeting') {
		if (isRecording) return;
		recordingType = type;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
				? 'audio/webm;codecs=opus'
				: 'audio/webm';
			mediaRecorder = new MediaRecorder(stream, { mimeType });
			audioChunks = [];
			mediaRecorder.ondataavailable = (e) => {
				if (e.data.size > 0) audioChunks.push(e.data);
			};
			mediaRecorder.onstop = async () => {
				for (const track of stream.getTracks()) track.stop();
				const audioBlob = new Blob(audioChunks, { type: mimeType });
				await handleRecordingComplete(audioBlob);
			};
			mediaRecorder.start();
			recordingStartTime = Date.now();
			isRecording = true;
		} catch (err) {
			console.error('Recording failed:', err);
		}
	}

	function stopInlineRecording() {
		if (mediaRecorder && mediaRecorder.state !== 'inactive') {
			mediaRecorder.stop();
		}
		isRecording = false;
	}

	async function handleRecordingComplete(audioBlob: Blob) {
		const { storeBlob } = await import('$lib/db/blob-store');
		const audioRef = await storeBlob(audioBlob, audioBlob.type || 'audio/webm');

		// Format timestamp
		const now = new Date();
		const timeStr = now.toLocaleString('en-US', {
			month: 'short', day: 'numeric', year: 'numeric',
			hour: 'numeric', minute: '2-digit'
		});
		const icon = recordingType === 'meeting' ? '👥' : '🎙';
		const label = recordingType === 'meeting' ? 'Meeting recording' : 'Voice memo';

		// Build the embed markdown.
		// Use image syntax ![audio:label](blobRef) so Milkdown parses it
		// as a native image node. The Editor's MutationObserver swaps
		// <img> elements whose alt starts with "audio:" into real <audio>
		// players after render.
		const embed = [
			'',
			`#### ${icon} ${label} — ${timeStr}`,
			'',
			`![audio:${label}](${audioRef})`,
			'> **Transcript:** *Processing...*',
			''
		].join('\n');

		// Append to the note body, save, and re-render the editor
		content = (content || '') + embed;
		if (memory) {
			updateMemoryObject(memory.id, { bodyMarkdown: content });
		}
		// Bump revision to force Milkdown re-mount so the new markdown
		// is parsed properly (headings, HTML audio, blockquotes etc.)
		editorRevision++;

		// Kick off transcription in the background
		void transcribeAndInsert(audioRef, audioBlob);
	}

	async function transcribeAndInsert(audioRef: string, audioBlob: Blob) {
		try {
			const { inferenceRouter } = await import('$lib/inference');
			const provider = inferenceRouter.findProvider((c) => c.supportsTranscribe);
			if (!provider) return;

			const result = await provider.transcribe({
				audio: audioBlob,
				mimeType: audioBlob.type || 'audio/webm'
			});
			if (!result.ok || !result.value?.text) return;

			const transcript = result.value.text.trim();

			// Replace the "Processing..." placeholder with the actual transcript
			if (memory) {
				const currentBody = memory.bodyMarkdown || '';
				const updated = currentBody.replace(
					'> **Transcript:** *Processing...*',
					`> **Transcript:**\n> ${transcript.replace(/\n/g, '\n> ')}`
				);
				if (updated !== currentBody) {
					content = updated;
					updateMemoryObject(memory.id, { bodyMarkdown: updated });
					editorRevision++;
				}
			}
		} catch (err) {
			console.error('Transcription failed:', err);
		}
	}

	function handleImageUpload() {
		imageInputRef?.click();
	}

	/**
	 * Insert text into the Milkdown editor via a custom event.
	 * The Editor component listens for 'kurumi-insert-text' and
	 * inserts at the cursor position.
	 */
	function insertIntoEditor(text: string) {
		window.dispatchEvent(
			new CustomEvent('kurumi-insert-text', { detail: text })
		);
	}

	async function handleImageFileSelect(e: Event) {
		const input = e.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		try {
			const result = await processAndStoreImage(file, file.name.replace(/\.[^.]+$/, ''));
			insertIntoEditor('\n' + result.markdown + '\n');
		} catch (err) {
			console.error('Image upload failed:', err);
		}
		if (imageInputRef) imageInputRef.value = '';
	}

	function handleCameraCapture(markdown: string) {
		insertIntoEditor('\n' + markdown + '\n');
		showCameraCapture = false;
	}

	// Refresh the editor + link panels after restoring an old version. The
	// id-change effect won't re-run (same note), so reset content explicitly
	// and bump the revision to force the Milkdown editor to re-parse.
	function handleVersionRestored() {
		const id = $page.params.id;
		if (!id) return;
		const restored = get(memoryObjects).find((m) => m.id === id);
		if (!restored) return;
		title = restored.title;
		content = restored.bodyMarkdown;
		syncedMemoryTitle = restored.title;
		editorRevision += 1;
		backlinks = findBacklinks(id);
		unlinkedMentions = findUnlinkedMentions(id);
	}

	// Promote an unlinked mention into a real [[wikilink]] in the other note.
	function handleLinkMention(sourceId: string) {
		if (!memory) return;
		if (linkUnlinkedMention(sourceId, memory.title)) {
			backlinks = findBacklinks(memory.id);
			unlinkedMentions = findUnlinkedMentions(memory.id);
		}
	}

	async function handleExtractReminders() {
		if (!memory || extractingReminders) return;
		extractingReminders = true;
		extractionResult = null;
		try {
			const { reminders, drafts } = await extractRemindersFromMemory(memory.id);
			if (reminders === -1 && drafts === -1) {
				extractionResult = $t('Extraction unavailable — provider not configured');
			} else {
				const parts: string[] = [];
				if (reminders > 0)
					parts.push($t.n(reminders, '{n} reminder', '{n} reminders'));
				if (drafts > 0) parts.push($t.n(drafts, '{n} draft', '{n} drafts'));
				if (parts.length === 0) {
					extractionResult = $t('No new proposals found');
				} else if (parts.length === 1) {
					extractionResult = $t('{items} added for review', { items: parts[0] });
				} else {
					extractionResult = $t('{reminders} + {drafts} added for review', { reminders: parts[0], drafts: parts[1] });
				}
			}
		} catch (err) {
			extractionResult = err instanceof Error ? err.message : $t('Extraction failed');
		} finally {
			extractingReminders = false;
		}
	}
	// Last memory.title we synced into the local `title` state. Used to
	// detect external title changes (e.g. LLM auto-rename) so we can pick
	// them up without clobbering live user typing.
	let syncedMemoryTitle = $state('');

	// Audio playback for voice memos
	let audioUrl = $state<string | null>(null);
	let loadedAudioRef = $state<string | null>(null);

	// Debounce timer for auto-save. The pending payload captures the target
	// memory id + values at schedule time so a save can never be misdirected
	// to (or clobbered by) a different note if the user switches mid-debounce.
	let saveTimeout: ReturnType<typeof setTimeout>;
	// True once the user has changed this note's title or body since it was
	// opened. Saves on navigation only run when set, so an editor that failed
	// to render (and reports an empty document) can never overwrite a note.
	let hasLocalEdits = false;

	// A note that was created moments before it was opened (Cmd+N, "New
	// note"). If it's still untitled and empty when the user leaves, it's
	// discarded instead of littering the tree — like Notion's blank pages.
	let freshNoteId: string | null = null;

	function discardIfUntouched(id: string) {
		// A blank new note of a linked folder has no file until it is changed:
		// left as it was made, it is simply dropped (no file is ever deleted).
		if (isLinkedNoteId(id)) {
			if (isLinkedDraft(id)) discardLinkedNote(id);
			return;
		}
		if (freshNoteId !== id) return;
		freshNoteId = null;
		const note = get(memoryObjects).find((m) => m.id === id);
		if (note && note.type === 'note' && isDefaultTitle(note.title) && !note.bodyMarkdown.trim()) {
			permanentlyDeleteMemoryObject(id);
		}
	}
	let pendingSave: { id: string; title: string; content: string } | null = null;

	// Bound Editor instance — lets us read the live document synchronously,
	// bypassing Milkdown's internal 200ms change debounce. Critical for not
	// losing the last keystrokes when switching notes quickly.
	let editorRef: { getCurrentMarkdown: () => string | null } | undefined = $state();

	// Reactive memory object — stays in sync with the store so async updates
	// (transcription, sync) propagate to the UI without a manual refresh.
	// A linked note whose file was deleted outside Kurumi while it is open
	// here: it stays on screen, with what was typed, until the user saves it
	// as a new file or lets it go.
	let goneNote = $derived.by(() => {
		void $linkedRevision;
		const id = $page.params.id;
		return id && isLinkedNoteId(id) ? linkedGoneNote(id) : undefined;
	});
	let memory = $derived($memoryObjects.find((m) => m.id === $page.params.id) ?? goneNote);
	let fileGone = $derived(!!memory && memory === goneNote);

	function saveGoneAsNewFile() {
		if (!memory) return;
		const live = editorRef?.getCurrentMarkdown() ?? content;
		// What the editor holds, as file text; else what was held for it or what it had.
		const body = fileBody(memory.id, live) ?? undefined;
		if (body !== undefined) shownBody = body;
		recreateLinkedNote(memory.id, body);
	}

	function discardGone() {
		if (!memory) return;
		hasLocalEdits = false;
		discardLinkedNote(memory.id);
		goto('/');
	}

	// A note of a linked folder ($lib/linked) is a file: its text is saved
	// to that file (below), and what belongs to the document (icon,
	// favourite, projects, records, history, trash) isn't offered.
	let linked = $derived(!!memory && isLinkedNoteId(memory.id));
	// Unless its vault's settings allow editing, it is read-only.
	let readOnly = $derived(linked && !$currentVaultCaps.editNotes);
	let linkedInfo = $derived(memory && linked ? linkedNoteInfo(memory.id) : undefined);
	// Files aren't renamed: the title can change only where it is a frontmatter field.
	let titleLocked = $derived(!!memory && linked && !linkedTitleEditable(memory.id));
	// A save that waits for the user (the file changed on the same lines, was deleted, or the write failed).
	let saveIssue = $derived(memory && linked ? $linkedSaveIssues.get(memory.id) : undefined);
	let showConflict = $state(false);

	// Saving a linked note. The editor re-serialises the whole text, so what
	// is written is the file's own text with only the user's changes applied
	// (linked/write-back.ts), worked out against what the editor made of the
	// untouched note when it opened it.
	let editBase: (EditBase & { id: string }) | null = null;
	// The file text the editor's content stands for: what was loaded, then what was last handed over to save.
	let shownBody = '';

	function handleEditorReady(normalized: string, original: string, noteId?: string) {
		if (!noteId || !isLinkedNoteId(noteId)) return;
		// Only a note shown as it is in its file can be saved back onto it.
		editBase = original === getMemoryObject(noteId)?.bodyMarkdown ? { id: noteId, original, normalized } : null;
		if (editBase) shownBody = original;
	}

	/** The text a linked note's file should get for what the editor holds, or null if that can't be known. */
	function fileBody(id: string, serialized: string): string | null {
		return editBase && editBase.id === id ? writeBack(editBase, serialized) : null;
	}

	/** Save a note's title and the editor's text. */
	function saveNote(id: string, noteTitle: string, serialized: string) {
		if (!isLinkedNoteId(id)) return updateMemoryObject(id, { title: noteTitle, bodyMarkdown: serialized });
		const body = fileBody(id, serialized);
		if (body === null) return;
		// Based on what this editor last stood for, so a change made in the
		// file since is merged in rather than overwritten.
		saveLinkedNote(id, { title: noteTitle, bodyMarkdown: body, basedOn: shownBody });
		shownBody = body;
	}

	// A canvas opens on its board, not in the editor (links, tabs, search all land here).
	$effect(() => {
		if (memory?.type === 'canvas') goto(`/canvas/${memory.id}`, { replaceState: true });
	});

	// Opened from a link to a heading or block: scroll to it once it's drawn.
	$effect(() => {
		const id = memory?.id;
		if (!id) return;
		const anchor = untrack(() => takePendingAnchor(id));
		if (anchor) void scrollToAnchor(() => document.querySelector(`[data-note-id="${id}"]`), anchor);
	});

	// Rough word count for the header (ignores markdown punctuation).
	let wordCount = $derived(
		content.replace(/[#>*_`~\[\]()!|-]+/g, ' ').split(/\s+/).filter(Boolean).length
	);

	// Folder path for the header breadcrumb.
	let folderPath = $derived.by(() => {
		const path: Array<{ id: string; name: string }> = [];
		let folderId = memory?.folderId ?? null;
		while (folderId) {
			const folder = $folders.find((f) => f.id === folderId);
			if (!folder) break;
			path.unshift({ id: folder.id, name: folder.name });
			folderId = folder.parentId;
		}
		return path;
	});

	// Derived: show template chooser when body is empty AND not dismissed.
	let shouldShowChooser = $derived(
		!linked &&
		!templateChooserDismissed &&
		!content.trim() &&
		memory?.type === 'note'
	);

	// Initialize the editor fields once per memory id change. Subsequent store
	// updates do NOT clobber title/content (otherwise typing would be lost).
	$effect(() => {
		const id = $page.params.id;
		if (memory && id && id !== initializedForId) {
			untrack(() => {
				// Persist any debounced edit from the previous note before its
				// state is overwritten, otherwise the pending edit is lost.
				flushPendingSave();
				if (initializedForId) discardIfUntouched(initializedForId);
				hasLocalEdits = false;
				freshNoteId =
					memory!.type === 'note' &&
					Date.now() - memory!.createdAt < 5000 &&
					isDefaultTitle(memory!.title) &&
					!memory!.bodyMarkdown.trim()
						? id
						: null;
				title = memory!.title;
				content = memory!.bodyMarkdown;
				shownBody = content;
				editBase = null;
				showConflict = false;
				backlinks = findBacklinks(id);
				unlinkedMentions = findUnlinkedMentions(id);
				relatedNotes = relatedBySharing(id);
				loadingRelated = true;
				loadDismissedDuplicates(id);
				findSemanticBacklinks(id, 5).then((results) => {
					if (results.length > 0) relatedNotes = withSemantic(results, id);
					loadingRelated = false;
				}).catch(() => { loadingRelated = false; });
				initializedForId = id;
				syncedMemoryTitle = memory!.title;
				// A brand-new note: put the cursor in the title, ready to type.
				if (isDefaultTitle(memory!.title) && !memory!.bodyMarkdown.trim()) {
					tick().then(() => titleInput?.focus());
				}
			});
		}
	});

	// React to external title changes (e.g. LLM auto-rename after summarization).
	// Only adopt the new title if the user hasn't typed since the last sync —
	// detected by `title` still matching the previously synced value.
	$effect(() => {
		if (!memory) return;
		const externalTitle = memory.title;
		if (externalTitle !== syncedMemoryTitle) {
			untrack(() => {
				if (title === syncedMemoryTitle) {
					title = externalTitle;
				}
				syncedMemoryTitle = externalTitle;
			});
		}
	});

	// Load audio when the memory's audio ref changes (covers id change and the
	// rare case of an audio ref being attached after the page loads).
	$effect(() => {
		const ref = memory?.rawAudioRef ?? null;
		if (ref !== loadedAudioRef) {
			untrack(() => {
				loadAudioForRef(ref);
				loadedAudioRef = ref;
			});
		}
	});

	async function loadAudioForRef(ref: string | null) {
		// Revoke any previous audio URL
		if (audioUrl) {
			URL.revokeObjectURL(audioUrl);
			audioUrl = null;
		}
		if (!ref) return;
		const stored = await getBlob(ref);
		if (!stored) return;
		audioUrl = URL.createObjectURL(stored.blob);
	}

	// Cleanup the object URL when the component is destroyed, and flush any
	// debounced edit so navigating away (not just between notes) never drops it.
	$effect(() => {
		return () => {
			flushPendingSave();
			if (initializedForId) discardIfUntouched(initializedForId);
			if (audioUrl) URL.revokeObjectURL(audioUrl);
		};
	});

	// Auto-retry processing for voice memos / meetings stuck in 'pending'
	// (e.g. created with an older app version, or crashed mid-pipeline).
	// Fires once per page visit per memory.
	let autoRetriedForId = $state('');
	$effect(() => {
		if (!memory) return;
		if (memory.id === autoRetriedForId) return;
		const isStuck =
			(memory.type === 'voice-memo' || memory.type === 'meeting') &&
			memory.processingState === 'pending' &&
			memory.rawAudioRef !== null &&
			!memory.transcript;
		if (isStuck) {
			untrack(() => {
				autoRetriedForId = memory!.id;
				void retryMemoryProcessing(memory!.id);
			});
		}
	});

	let retrying = $state(false);
	async function handleRetryProcessing() {
		if (!memory || retrying) return;
		retrying = true;
		try {
			await retryMemoryProcessing(memory.id);
		} finally {
			retrying = false;
		}
	}

	function isDefaultTitle(value: string): boolean {
		return !value || value === 'Untitled';
	}

	function handleTitleChange(e: Event) {
		if (readOnly || titleLocked) return;
		const target = e.target as HTMLTextAreaElement;
		// Keep the stored default so links, sync and exports still have a name;
		// the input shows an empty field with an "Untitled" placeholder instead.
		// One line, whatever got in (single-line.ts keeps line breaks out of the field).
		if (/[\r\n]/.test(target.value)) target.value = oneLine(target.value);
		title = target.value || 'Untitled';
		hasLocalEdits = true;
		debouncedSave();
	}

	// Pick up body changes made elsewhere while this note is open (sync
	// pulls, "replace in all notes", the split pane). Skipped while an edit
	// of ours is unsaved or the user is mid-typing (Milkdown reports changes
	// 200ms late), so typing is never overwritten.
	let lastKeyAt = 0;
	$effect(() => {
		const body = memory?.bodyMarkdown;
		if (body === undefined) return;
		// A linked note: the file changed outside Kurumi. Asked again once
		// typing has paused, and not while a save waits for the user.
		void externalRetry;
		const waiting = !!saveIssue;
		untrack(() => {
			if (!memory || memory.id !== initializedForId) return;
			if (linked) {
				if (waiting || body === shownBody) return;
				if (pendingSave || Date.now() - lastKeyAt < 1500) {
					clearTimeout(externalTimer);
					externalTimer = setTimeout(() => externalRetry++, 1600);
					return;
				}
				shownBody = body;
				editBase = null;
				hasLocalEdits = false;
			} else if (pendingSave || body === content || Date.now() - lastKeyAt < 1500) return;
			content = body;
			editorRevision++;
		});
	});
	let externalRetry = $state(0);
	let externalTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => () => clearTimeout(externalTimer));

	function handleContentChange(markdown: string, changedId?: string) {
		// Milkdown debounces this callback 200ms, so it can arrive after the
		// user switched notes. Drop updates tagged for a different note,
		// otherwise the previous note's text would overwrite the current one.
		if (changedId && memory && changedId !== memory.id) return;
		if (readOnly) return;
		if (markdown === content) return;
		content = markdown;
		hasLocalEdits = true;
		// Auto-dismiss the template chooser as soon as the user types
		// anything into the body — writing should never be blocked.
		if (markdown.trim() && !templateChooserDismissed) {
			templateChooserDismissed = true;
		}
		debouncedSave();
		if (memory) scheduleRelatedRefresh(memory.id);
	}

	function debouncedSave() {
		if (!memory || readOnly) return;
		// Capture the target id + values now; the timer must not read the
		// reactive `memory`/`content` later, since navigation may have swapped
		// them to a different note by the time it fires.
		pendingSave = { id: memory.id, title, content };
		clearTimeout(saveTimeout);
		saveTimeout = setTimeout(flushPendingSave, 300);
	}

	// Persist any pending save immediately. Called before switching notes and
	// on teardown so debounced edits are never dropped.
	function flushPendingSave() {
		clearTimeout(saveTimeout);
		if (pendingSave) {
			saveNote(pendingSave.id, pendingSave.title, pendingSave.content);
			pendingSave = null;
		}
	}

	// Save the live editor content to the current note right now. Reads the
	// document directly from Milkdown (skipping its 200ms change debounce), so
	// even the most recent keystrokes are persisted before we leave the note.
	function saveLiveContent() {
		clearTimeout(saveTimeout);
		pendingSave = null;
		if (!memory || !hasLocalEdits || readOnly) return;
		const live = editorRef?.getCurrentMarkdown();
		const body = live ?? content;
		content = body;
		saveNote(memory.id, title, body);
	}

	// Flush before any client-side navigation. beforeNavigate fires while we're
	// still on the current note (before $page updates), so `memory` and the
	// bound editor still point at the note being left.
	beforeNavigate(() => {
		saveLiveContent();
	});

	// Full page loads skip beforeNavigate (reload, a file or share opening in
	// this window, closing the tab): save the live content then too.
	// The editor reports changes 200ms late, so also note typing as it
	// happens; otherwise a reload right after a keystroke skips the save.
	$effect(() => {
		const save = () => {
			saveLiveContent();
			if (!memory || !hasLocalEdits || readOnly) return;
			if (!linked) return stashEdit(memory.id, title, content);
			// A linked note: the text for its file, and the file it was made for.
			const body = fileBody(memory.id, content);
			if (body !== null) stashEdit(memory.id, title, body, linkedNoteInfo(memory.id)?.baseHash);
		};
		const typed = (e: Event) => {
			if ((e.target as HTMLElement | null)?.closest?.('main .ProseMirror')) hasLocalEdits = true;
		};
		// A phone puts the app in the background (and may end it there)
		// without a pagehide: save then too, so sync can send it right away.
		const hidden = () => document.visibilityState === 'hidden' && save();
		window.addEventListener('pagehide', save);
		document.addEventListener('visibilitychange', hidden);
		window.addEventListener('input', typed, true);
		return () => {
			window.removeEventListener('pagehide', save);
			document.removeEventListener('visibilitychange', hidden);
			window.removeEventListener('input', typed, true);
		};
	});

	// Deleting is a soft delete into Trash, so skip the confirmation and offer
	// undo instead (Cmd+Z or the toast).
	function handleDelete() {
		if (!memory) return;
		const { id } = memory;
		const name = memory.title || $t('Untitled');
		showMoreMenu = false;
		deleteMemoryObject(id);
		pushUndo({
			label: $t('Moved "{name}" to trash', { name }),
			undo: () => {
				restoreMemoryObject(id);
				goto(`/memory/${id}`);
			}
		});
		goto('/');
	}

	// Alt+click (or "Open to the side" in the preview) opens the link in
	// the split pane instead.
	function handleWikilinkClick(linkTitle: string, event?: MouseEvent | { altKey: boolean }, anchor?: NoteAnchor) {
		const links = vaultLinkResolver(get(memoryObjects));
		// [[#Heading]], or a link to a part of this very note: just scroll there.
		if (anchor && memory && (!linkTitle || links.isLinkTo(linkTitle, memory))) {
			const id = memory.id;
			void scrollToAnchor(() => document.querySelector(`[data-note-id="${id}"]`), anchor, 500);
			return;
		}
		// Find memory by title (case-insensitive)
		const target = links.resolve(linkTitle);
		if (target && anchor) setPendingAnchor(target.id, anchor);

		// A link to a note that doesn't exist creates it, where notes can be created.
		if (!target && !$currentVaultCaps.createNotes) {
			showNotice($t(NO_NEW_NOTES));
			return;
		}

		if (event?.altKey) {
			const id = target ? target.id : addMemoryObject(linkTitle, '').id;
			if (id !== memory?.id) openInSplit(id);
			return;
		}

		if (target) {
			// Navigate to existing memory
			goto(`/memory/${target.id}`);
		} else {
			// Create new memory with this title
			const created = addMemoryObject(linkTitle, '');
			goto(`/memory/${created.id}`);
		}
	}

	function formatEdited(timestamp: number, reference: number): string {
		const seconds = Math.max(0, Math.round((reference - timestamp) / 1000));
		if (seconds < 45) return $t('Edited just now');
		const minutes = Math.round(seconds / 60);
		if (minutes < 60) return $t('Edited {minutes}m ago', { minutes });
		const hours = Math.round(minutes / 60);
		if (hours < 24) return $t('Edited {hours}h ago', { hours });
		const date = new Date(timestamp);
		const sameYear = date.getFullYear() === new Date(reference).getFullYear();
		return $t('Edited {date}', { date: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' }) });
	}

	function formatDate(timestamp: number): string {
		const date = new Date(timestamp);
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		const hours = String(date.getHours()).padStart(2, '0');
		const minutes = String(date.getMinutes()).padStart(2, '0');
		return `${year}-${month}-${day} ${hours}:${minutes}`;
	}

	function handleTitleKeydown(e: KeyboardEvent) {
		// ↓ on a title that wraps moves down a line first; from its last line
		// (the end of the text), into the note.
		const field = e.currentTarget as HTMLTextAreaElement;
		const rows = field.scrollHeight / (parseFloat(getComputedStyle(field).lineHeight) || field.scrollHeight);
		const atEnd = field.selectionStart === field.value.length && field.selectionEnd === field.value.length;
		if (e.key === 'ArrowDown' && rows >= 1.5 && !atEnd) return;
		if ((e.key === 'Enter' && !e.isComposing) || e.key === 'ArrowDown') {
			e.preventDefault();
			// Focus the editor
			const editor = document.querySelector('.ProseMirror') as HTMLElement;
			if (editor) {
				editor.focus();
			}
		}
	}

	function handleExport(format: MarkdownExportFormat) {
		if (!memory) return;
		const all = get(memoryObjects);
		const allFolders = get(folders);
		downloadSingleMemory(memory, all, allFolders, { format, links: vaultLinkResolver(all) });
		showMoreMenu = false;
	}
</script>

<svelte:head>
	<title>{memory && !isDefaultTitle(title) ? title : $t('Untitled')} - Kurumi</title>
</svelte:head>

{#if memory}
	<div class="relative flex h-full flex-col">
		<!-- The note's own top row. On a wide window it holds nothing: the
		     controls sit in the top bar beside the tabs (docked, below), and
		     the row is not shown. On phones and in focus mode, where there is
		     no top bar, it is the note's header as before. -->
		<div class="note-top flex min-h-11 shrink-0 items-center gap-1 border-b border-[var(--color-border)] px-2 safe-top md:border-b-0 md:px-4 md:pt-0" class:note-top-docked={docked}>
			<!-- Mobile: this bar replaces the global top bar -->
			<button
				onclick={() => window.dispatchEvent(new Event('kurumi-open-sidebar'))}
				class="rounded-lg p-2 text-[var(--color-text-muted)] hover:bg-[var(--color-hover)] md:hidden"
				aria-label={$t('Open sidebar')}
			>
				<Menu class="h-5 w-5" />
			</button>
			<!-- Phones have no tabs: a way back to the note before. -->
			{#if canGoBack}
				<button
					onclick={() => history.back()}
					class="-ml-1 rounded-lg p-2 text-[var(--color-text-muted)] hover:bg-[var(--color-hover)] md:hidden"
					aria-label={$t('Back')}
				>
					<ArrowLeft class="h-5 w-5" />
				</button>
			{/if}
			<span class="min-w-0 flex-1 truncate text-sm font-medium text-[var(--color-text)] md:hidden">
				{isDefaultTitle(title) ? $t('Untitled') : title}
			</span>
			<span class="hidden flex-1 md:block"></span>

			<!-- Location, freshness, actions: one cluster, docked in the top bar when there is one. -->
			<div class="note-header flex min-w-0 items-center gap-1" use:dock={$noteBarSlot}>
			<!-- Where the note is, quietly: its folder (the whole path on hover; the
			     tab carries the title). A linked note shows its file name instead:
			     that isn't the title. -->
			{#if linkedInfo}
				<span class="note-path hidden max-w-48 truncate px-1 text-xs text-[var(--color-text-faint)] md:inline" title={linkedInfo.relPath}>{linkedInfo.relPath.slice(linkedInfo.relPath.lastIndexOf('/') + 1)}</span>
			{:else if folderPath.length > 0}
				<a
					href="/read/folder/{folderPath[folderPath.length - 1].id}"
					class="note-path hidden max-w-40 truncate rounded px-1 py-0.5 text-xs text-[var(--color-text-faint)] no-underline hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] md:inline"
					title={folderPath.map((f) => f.name).join(' / ')}
					aria-label={$t('Folder: {path}', { path: folderPath.map((f) => f.name).join(' / ') })}
				>{folderPath[folderPath.length - 1].name}</a>
			{/if}

			{#if linked}
				<span
					class="k-chip shrink-0"
					data-testid="linked-chip"
					title={readOnly ? $t("This note is a file in a linked folder. Kurumi shows it and doesn't change it.") : $t('This note is a file in a linked folder. Edits are saved to the file.')}
				>
					<Link2 class="h-3 w-3" /> {readOnly ? $t('Linked folder · Read-only') : $t('Linked folder')}
				</span>
			{/if}

			{#if isRecording}
				<button
					onclick={stopInlineRecording}
					class="recording-pill inline-flex items-center gap-1.5 rounded-full bg-red-500/10 px-2.5 py-1 text-xs font-medium text-red-500 hover:bg-red-500/20"
					title={$t('Stop recording')}
				>
					<span class="h-1.5 w-1.5 rounded-full bg-red-500"></span>
					{recordingType === 'meeting' ? $t('Recording meeting · Stop') : $t('Recording memo · Stop')}
				</button>
			{/if}

			<!-- Always in place, empty for an empty note: the first word typed must not
			     change the width beside the tabs (it narrowed them all). -->
			<span class="note-words hidden shrink-0 px-1 text-xs tabular-nums text-[var(--color-text-faint)] lg:inline" aria-hidden={wordCount === 0 ? 'true' : undefined}>
				{wordCount > 0 ? $t.n(wordCount, '{n} word', '{n} words') : ''}
			</span>
			<span class="note-edited hidden shrink-0 px-1 text-xs tabular-nums text-[var(--color-text-faint)] sm:inline" title={$t('Last modified {date}', { date: formatDate(memory.updatedAt) })}>
				{formatEdited(memory.updatedAt, now)}
			</span>

			<button onclick={() => triggerSearch.set(true)} class="k-icon-btn md:hidden" aria-label={$t('Search')}>
				<Search class="h-4 w-4" />
			</button>
			{#if !linked}
			<button
				onclick={() => setMemoryFavorite(memory!.id, !memory!.favoritedAt)}
				class="k-icon-btn"
				class:favorite-on={!!memory.favoritedAt}
				title={memory.favoritedAt ? $t('Remove from favorites') : $t('Add to favorites')}
				aria-label={memory.favoritedAt ? $t('Remove from favorites') : $t('Add to favorites')}
				aria-pressed={!!memory.favoritedAt}
			>
				<Star class="h-4 w-4" fill={memory.favoritedAt ? 'currentColor' : 'none'} />
			</button>
			<button onclick={() => (showHistory = true)} class="k-icon-btn" title={$t('Version history')} aria-label={$t('Version history')}>
				<History class="h-4 w-4" />
			</button>
			{/if}

			<div class="relative">
				<button
					bind:this={moreMenuButton}
					onclick={() => { showMoreMenu = !showMoreMenu; showExport = false; }}
					class="k-icon-btn"
					class:bg-[var(--color-hover)]={showMoreMenu}
					title={$t('More actions')}
					aria-label={$t('More actions')}
					aria-haspopup="menu"
					aria-expanded={showMoreMenu}
				>
					<MoreHorizontal class="h-4 w-4" />
				</button>

				{#if showMoreMenu}
					<!-- Fits the window and scrolls (a phone is 844 px tall: it used to run
					     off the bottom). Favourite and history aren't repeated here: their
					     buttons are beside this one. -->
					<div
						class="k-menu note-menu absolute right-0 top-full z-50 mt-1 w-60"
						style="--pop-origin: top right"
						role="menu"
						aria-label={$t('Note actions')}
						use:menu={{ onClose: () => (showMoreMenu = false), inside: [moreMenuButton] }}
						out:popOut
					>
						{#if !linked}
						<div class="k-menu-label">{$t('Insert')}</div>
						<button class="k-menu-item" role="menuitem" onclick={() => { showMoreMenu = false; handleImageUpload(); }}>
							<ImagePlus class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Image')}
						</button>
						<button class="k-menu-item" role="menuitem" onclick={() => { showMoreMenu = false; showCameraCapture = true; }}>
							<Camera class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Photo')}
						</button>
						<button class="k-menu-item" role="menuitem" disabled={isRecording} onclick={() => { showMoreMenu = false; startInlineRecording('voice'); }}>
							<Mic class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Voice memo')}
						</button>
						<button class="k-menu-item" role="menuitem" disabled={isRecording} onclick={() => { showMoreMenu = false; startInlineRecording('meeting'); }}>
							<Users class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Meeting recording')}
						</button>
						<div class="k-menu-sep"></div>
						<button class="k-menu-item" role="menuitem" disabled={extractingReminders} onclick={() => { showMoreMenu = false; handleExtractReminders(); }}>
							<Bell class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Find reminders & drafts')}
						</button>
						<button class="k-menu-item" role="menuitem" onclick={() => { showMoreMenu = false; recordKind = 'decision'; }}>
							<Gavel class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Log a decision…')}
						</button>
						<button class="k-menu-item" role="menuitem" onclick={() => { showMoreMenu = false; recordKind = 'question'; }}>
							<HelpCircle class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Add an open question…')}
						</button>
						<button class="k-menu-item" role="menuitem" onclick={() => { showMoreMenu = false; recordKind = 'agenda'; }}>
							<ListChecks class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Add to a meeting agenda…')}
						</button>
						{/if}
						{#if outlineFits}
						<button class="k-menu-item" role="menuitemcheckbox" aria-checked={$outlineShown} onclick={() => { showMoreMenu = false; outlineShown.update((on) => !on); }}>
							<ListTree class="h-4 w-4 text-[var(--color-text-muted)]" /> {$outlineShown ? $t('Hide outline') : $t('Show outline')}
						</button>
						{/if}
						{#if !linked || outlineFits}
						<div class="k-menu-sep"></div>
						{/if}
						<button class="k-menu-item" role="menuitem" onclick={() => { if (memory) copyMemoryAsHtml(memory); showMoreMenu = false; }}>
							<Copy class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Copy as rich text')}
						</button>
						<button class="k-menu-item" role="menuitem" onclick={() => { if (memory) shareMemory(memory); showMoreMenu = false; }}>
							<Share2 class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Share…')}
						</button>
						<!-- The four file formats behind one entry. -->
						<button
							class="k-menu-item"
							role="menuitem"
							aria-haspopup="true"
							aria-expanded={showExport}
							onclick={() => {
								showExport = !showExport;
								if (showExport) tick().then(() => document.querySelector<HTMLElement>('.note-menu [data-export]')?.focus());
							}}
						>
							<Download class="h-4 w-4 text-[var(--color-text-muted)]" />
							<span class="flex-1">{$t('Export…')}</span>
							<ChevronRight class="h-3.5 w-3.5 k-chevron text-[var(--color-text-faint)] {showExport ? 'rotate-90' : ''}" />
						</button>
						{#if showExport}
							<div class="note-menu-sub" role="group" aria-label={$t('Export as')}>
								<button class="k-menu-item" role="menuitem" data-export onclick={() => handleExport('vanilla')}>
									<FileText class="h-4 w-4 text-[var(--color-text-muted)]" /> Markdown
								</button>
								<button class="k-menu-item" role="menuitem" onclick={() => handleExport('hugo')}>
									<FileCode class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Markdown for Hugo')}
								</button>
								<button class="k-menu-item" role="menuitem" onclick={() => handleExport('zola')}>
									<FileCode class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Markdown for Zola')}
								</button>
								<button class="k-menu-item" role="menuitem" onclick={() => { if (memory) publishMemoryAsHtml(memory); showMoreMenu = false; }}>
									<FileText class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('HTML file')}
								</button>
							</div>
						{/if}
						{#if linked && !fileGone && isTauri()}
						<div class="k-menu-sep"></div>
						<button class="k-menu-item" role="menuitem" onclick={() => { showMoreMenu = false; if (memory) void revealLinkedFile(memory.id); }}>
							<FolderOpen class="h-4 w-4 text-[var(--color-text-muted)]" /> {$t('Reveal in file manager')}
						</button>
						{/if}
						{#if !linked}
						<div class="k-menu-sep"></div>
						<button class="k-menu-item danger" role="menuitem" onclick={handleDelete}>
							<Trash2 class="h-4 w-4" /> {$t('Move to trash')}
						</button>
						{/if}
					</div>
				{/if}
			</div>
			</div>
		</div>

		{#if fileGone}
			<div class="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-4 py-2 text-sm text-[var(--color-text)]" role="alert" data-testid="linked-file-gone">
				<AlertTriangle class="h-4 w-4 shrink-0 text-[var(--color-danger)]" />
				<span class="min-w-0 flex-1">{$t('This file was deleted outside Kurumi. What you see here is no longer saved anywhere.')}</span>
				{#if !readOnly}
					<button class="k-btn k-btn-primary k-btn-sm" onclick={saveGoneAsNewFile}>{$t('Save as new file')}</button>
				{/if}
				<button class="k-btn k-btn-ghost k-btn-sm" onclick={discardGone}>{$t('Discard')}</button>
			</div>
		{:else if saveIssue}
			<!-- Nothing is written to the file until this is settled -->
			<div class="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-4 py-2 text-sm text-[var(--color-text)]" role="alert" data-testid="linked-save-issue">
				<AlertTriangle class="h-4 w-4 shrink-0 text-[var(--color-danger)]" />
				<span class="min-w-0 flex-1">{$t('{message} Saving this note is paused.', { message: $t(saveIssue.message) })}</span>
				{#if saveIssue.kind === 'conflict'}
					<button class="k-btn k-btn-primary k-btn-sm" onclick={() => (showConflict = true)}>{$t('Resolve…')}</button>
				{:else}
					<button class="k-btn k-btn-primary k-btn-sm" onclick={() => resolveLinkedIssue(memory!.id, 'mine')}>{saveIssue.kind === 'deleted' ? $t('Save as new file') : $t('Try again')}</button>
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => resolveLinkedIssue(memory!.id, 'theirs')}>{$t('Discard my changes')}</button>
				{/if}
			</div>
		{/if}

		{#if extractingReminders || extractionResult}
			<div class="animate-dropdown absolute right-4 top-12 z-30 flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-xs text-[var(--color-text)] shadow-[var(--shadow-md)]" role="status">
				{#if extractingReminders}
					<RefreshCw class="h-3.5 w-3.5 animate-spin text-[var(--color-accent)]" />
					{$t('Looking for reminders and drafts…')}
				{:else}
					<Bell class="h-3.5 w-3.5 text-[var(--color-accent)]" />
					{extractionResult}
					<button
						onclick={() => (extractionResult = null)}
						class="ml-1 rounded p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
						aria-label={$t('Dismiss')}
					><X class="h-3 w-3" /></button>
				{/if}
			</div>
		{/if}

		{#if $outlineShown}
			<NoteOutline {scrollArea} />
		{/if}

		<!-- Editor -->
		<div
			bind:this={scrollArea}
			onkeydowncapture={() => (lastKeyAt = Date.now())}
			class="flex-1 overflow-y-auto overscroll-contain px-5 pb-6 md:px-12"
		>
			<div class="mx-auto flex min-h-full max-w-[var(--note-width)] flex-col pt-6 md:pt-12">
				<!-- Hover-revealed insert bar (always shown on touch devices) -->
				<div class="group/title">
					{#if memory.icon}
						<button
							onclick={openIconPicker}
							class="page-icon -ml-1 mb-2 flex h-[4.5rem] w-[4.5rem] items-center justify-center rounded-lg"
							title={$t('Change icon')}
							aria-label={$t('Change icon')}
						>
							<NoteIcon icon={memory.icon} class="h-16 w-16 text-[3.5rem]" />
						</button>
					{/if}
					<div class="insert-bar -ml-1.5 mb-1 flex items-center gap-0.5" class:hidden={linked}>
						{#if !memory.icon}
							<button onclick={openIconPicker} class="insert-btn" title={$t('Add icon')}>
								<Smile class="h-3.5 w-3.5" /> {$t('Icon')}
							</button>
						{/if}
						<button onclick={(e) => (projectPicker = (e.currentTarget as HTMLElement).getBoundingClientRect())} class="insert-btn" title={$t('Add to a project')}>
							<FolderKanban class="h-3.5 w-3.5" /> {$t('Project')}
						</button>
						<button onclick={() => (addingTopic = true)} class="insert-btn" title={$t('Add a topic')} data-add-topic>
							<Hash class="h-3.5 w-3.5" /> {$t('Topic')}
						</button>
						{#if /<details/i.test(content)}
							<a href="/study?deck=n:{memory.id}" class="insert-btn no-underline" title={$t('Study the toggles in this note as cards')} data-study-note>
								<GraduationCap class="h-3.5 w-3.5" /> {$t('Study')}
							</a>
						{/if}
						<button onclick={handleImageUpload} class="insert-btn" title={$t('Insert image')}>
							<ImagePlus class="h-3.5 w-3.5" /> {$t('Image')}
						</button>
						<button onclick={() => (showCameraCapture = true)} class="insert-btn" title={$t('Take photo')}>
							<Camera class="h-3.5 w-3.5" /> {$t('Photo')}
						</button>
						{#if !isRecording}
							<button onclick={() => startInlineRecording('voice')} class="insert-btn" title={$t('Record voice memo')}>
								<Mic class="h-3.5 w-3.5" /> {$t('Voice')}
							</button>
							<button onclick={() => startInlineRecording('meeting')} class="insert-btn" title={$t('Record meeting')}>
								<Users class="h-3.5 w-3.5" /> {$t('Meeting')}
							</button>
						{/if}
						<span class="ml-1 hidden text-xs text-[var(--color-text-faint)] md:inline">{$t('Type / in the editor for more')}</span>
					</div>

					<!-- Title. The page's heading for screen readers is the title as text. -->
					<h1 class="sr-only">{isDefaultTitle(title) ? $t('Untitled') : title}</h1>
					<!-- A textarea, so a long title wraps instead of being cut off; it
					     holds one line (use:singleLine) and grows with it (use:autogrow). -->
					<textarea
						bind:this={titleInput}
						rows="1"
						value={isDefaultTitle(title) ? '' : title}
						use:singleLine
						use:autogrow={title}
						oninput={handleTitleChange}
						onkeydown={handleTitleKeydown}
						placeholder={$t('Untitled')}
						disabled={readOnly || titleLocked}
						title={titleLocked && !readOnly ? $t("This note's title comes from its heading or filename: change it there") : undefined}
						aria-label={$t('Note title')}
						data-note-title
						class="title-input k-autogrow mb-3 w-full bg-transparent font-bold text-[var(--color-text)] md:mb-5"
						style="font-family: var(--font-editor);"
					></textarea>
					{#if linkedInfo}
						<!-- Properties from the file: its frontmatter, shown and never changed -->
						{#if Object.keys(linkedInfo.frontmatter).length > 0}
							<dl class="linked-props" aria-label={$t('Properties from the file')}>
								{#each Object.entries(linkedInfo.frontmatter) as [field, value] (field)}
									<dt>{field}</dt>
									<dd>{Array.isArray(value) ? value.join(', ') : value}</dd>
								{/each}
							</dl>
						{/if}
					{:else}
						<NoteProjects {memory} bind:picker={projectPicker} />
						<!-- Topics and organisations: found in recordings, or added by hand; on every kind of note -->
						{#if (memory.topics?.length ?? 0) > 0 || (memory.organizations?.length ?? 0) > 0 || addingTopic}
							<div class="mb-3 flex flex-wrap items-center gap-1.5">
								<NoteTopics {memory} bind:adding={addingTopic} editable={!linked} />
							</div>
						{/if}
						<NoteProperties {memory} />
					{/if}
				</div>

				<!-- Audio playback for voice memos and meetings -->
				{#if memory.type === 'voice-memo' || memory.type === 'meeting'}
					<div class="mb-4 flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 md:mb-6">
						{#if memory.type === 'meeting'}
							<Users class="h-5 w-5 shrink-0 text-[var(--color-accent)]" />
						{:else}
							<Mic class="h-5 w-5 shrink-0 text-[var(--color-accent)]" />
						{/if}
						{#if audioUrl}
							<audio controls src={audioUrl} class="w-full">
								{$t('Your browser does not support audio playback.')}
							</audio>
						{:else}
							<span class="text-sm text-[var(--color-text-muted)]">{$t('Audio unavailable')}</span>
						{/if}
					</div>

					<!-- Processing state -->
					{#if memory.processingState === 'transcribing'}
						<div class="mb-4 flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-sm text-[var(--color-text-muted)] md:mb-6">
							<div class="h-4 w-4 animate-spin rounded-full border-2 border-[var(--color-accent)] border-t-transparent"></div>
							{$t('Transcribing…')}
						</div>
					{:else if memory.processingState === 'summarizing'}
						<div class="mb-4 flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-sm text-[var(--color-text-muted)] md:mb-6">
							<div class="h-4 w-4 animate-spin rounded-full border-2 border-[var(--color-accent)] border-t-transparent"></div>
							{$t('Summarizing…')}
						</div>
					{:else if memory.processingState === 'pending' && audioUrl}
						<div class="mb-4 flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-sm md:mb-6">
							<div class="text-[var(--color-text-muted)]">
								{$t("This recording hasn't been transcribed yet.")}
							</div>
							<button
								type="button"
								onclick={handleRetryProcessing}
								disabled={retrying}
								class="flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-1.5 text-xs text-[var(--color-text)] hover:bg-[var(--color-hover)] disabled:opacity-50"
							>
								<RefreshCw class="h-3 w-3 {retrying ? 'animate-spin' : ''}" />
								{$t('Transcribe')}
							</button>
						</div>
					{:else if memory.processingState === 'failed'}
						<div class="mb-4 flex items-start justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500 md:mb-6">
							<div>
								{memory.processingError ? $t('Processing failed: {error}', { error: memory.processingError }) : $t('Processing failed')}
							</div>
							<button
								type="button"
								onclick={handleRetryProcessing}
								disabled={retrying}
								class="flex shrink-0 items-center gap-2 rounded-lg border border-red-500/30 bg-[var(--color-bg)] px-3 py-1.5 text-xs text-[var(--color-text)] hover:bg-red-500/10 disabled:opacity-50"
							>
								<RefreshCw class="h-3 w-3 {retrying ? 'animate-spin' : ''}" />
								{$t('Retry')}
							</button>
						</div>
					{/if}

					<!-- Summary (renders separately so it shows alongside any in-flight state) -->
					{#if memory.summaryShort}
						<div class="mb-4 rounded-lg border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5 p-3 text-sm text-[var(--color-text)] md:mb-6">
							<div class="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-accent)]">
								{$t('Summary')}
							</div>
							<div class="whitespace-pre-wrap">{memory.summaryShort}</div>
						</div>
					{/if}

					<!-- People + Topics (extracted entities, applies to voice memos AND meetings) -->
					{#if memory.participants.length > 0}
						<div class="mb-4 flex flex-wrap items-center gap-2 md:mb-6">
							{#each memory.participants as person}
								<a
									href="/people/{encodeURIComponent(person)}"
									class="inline-flex items-center gap-1 rounded-full bg-[var(--color-bg-secondary)] px-3 py-1 text-xs text-[var(--color-text)] hover:bg-[var(--color-hover)]"
								>
									<span class="text-[var(--color-text-muted)]">@</span>{person}
								</a>
							{/each}
						</div>
					{/if}

					<!-- Meeting structured output -->
					{#if memory.type === 'meeting' && memory.meetingExtras}
						{@const extras = memory.meetingExtras}

						{#if extras.actionItems.length > 0}
							<div class="mb-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 md:mb-6">
								<div class="mb-2 flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
									<span class="flex items-center gap-2">
										<CheckSquare class="h-3 w-3" />
										{$t('To-dos')}
									</span>
									<a href="/actions" class="text-[var(--color-accent)] hover:underline normal-case tracking-normal">
										{$t('View dashboard →')}
									</a>
								</div>
								<ul class="space-y-1 text-sm text-[var(--color-text)]">
									{#each extras.actionItems as item}
										<li class="flex items-start gap-2">
											<span class="mt-1 h-1 w-1 shrink-0 rounded-full bg-[var(--color-accent)]"></span>
											<div>
												<span>{item.text}</span>
												{#if item.assignee}
													<span class="ml-1 text-[var(--color-text-muted)]">— {item.assignee}</span>
												{/if}
												{#if item.dueDate}
													<span class="ml-1 text-[var(--color-text-muted)]">({item.dueDate})</span>
												{/if}
											</div>
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if memory.decisions.length > 0}
							<div class="mb-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 md:mb-6">
								<div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
									<Lightbulb class="h-3 w-3" />
									{$t('Decisions')}
								</div>
								<ul class="space-y-1 text-sm text-[var(--color-text)]">
									{#each memory.decisions as decision}
										<li class="flex items-start gap-2">
											<span class="mt-1 h-1 w-1 shrink-0 rounded-full bg-[var(--color-accent)]"></span>
											<span>{decision}</span>
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if extras.unresolvedQuestions.length > 0}
							<div class="mb-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 md:mb-6">
								<div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
									<HelpCircle class="h-3 w-3" />
									{$t('Open questions')}
								</div>
								<ul class="space-y-1 text-sm text-[var(--color-text)]">
									{#each extras.unresolvedQuestions as q}
										<li class="flex items-start gap-2">
											<span class="mt-1 h-1 w-1 shrink-0 rounded-full bg-[var(--color-accent)]"></span>
											<span>{q}</span>
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if extras.followUpSuggestions.length > 0}
							<div class="mb-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 md:mb-6">
								<div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
									<ArrowRight class="h-3 w-3" />
									{$t('Follow-ups')}
								</div>
								<ul class="space-y-1 text-sm text-[var(--color-text)]">
									{#each extras.followUpSuggestions as f}
										<li class="flex items-start gap-2">
											<span class="mt-1 h-1 w-1 shrink-0 rounded-full bg-[var(--color-accent)]"></span>
											<span>{f}</span>
										</li>
									{/each}
								</ul>
							</div>
						{/if}
					{/if}

					<!-- Transcript -->
					{#if memory.transcript}
						<details class="mb-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] md:mb-6">
							<summary class="cursor-pointer px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
								{$t('Transcript')}
							</summary>
							<div class="whitespace-pre-wrap px-3 pb-3 text-sm text-[var(--color-text)]">
								{memory.transcript}
							</div>
						</details>
					{/if}
				{/if}

				{#if memory.living}
					<LivingNoteBar
						{memory}
						onrewritten={() => {
							const fresh = getMemoryObject(memory!.id);
							if (fresh) content = fresh.bodyMarkdown;
							editorRevision++;
						}}
					/>
				{/if}

				{#if possibleDuplicate}
					{@const other = possibleDuplicate.memory}
					<div class="duplicate-hint" role="status">
						<Copy class="h-4 w-4 shrink-0 text-[var(--color-accent)]" />
						<span class="min-w-0 flex-1">
							{$t('This looks a lot like')}
							<a href="/memory/{other.id}" class="font-medium text-[var(--color-text)] hover:text-[var(--color-accent)]">“{other.title || $t('Untitled')}”</a>
							<span class="text-[var(--color-text-faint)]">{$t('({percent}% similar)', { percent: Math.round((possibleDuplicate.alike ?? 0) * 100) })}</span>
						</span>
						<button type="button" class="k-btn k-btn-ghost k-btn-sm" onclick={() => openInSplit(other.id)}>{$t('Compare')}</button>
						<button
							type="button"
							class="k-btn k-btn-ghost k-btn-sm"
							aria-label={$t('Dismiss')}
							title={$t('Not a duplicate')}
							onclick={() => memory && dismissDuplicate(memory.id, other.id)}
						>
							<X class="h-3.5 w-3.5" />
						</button>
					</div>
				{/if}

				<!-- Inline template chooser (shows when body is empty, vanishes on typing) -->
				{#if shouldShowChooser}
					<InlineTemplateChooser
						onSelect={handleTemplateSelect}
						onDismiss={handleTemplateDismiss}
					/>
				{/if}

				<!-- Milkdown Editor -->
				{#key `${memory.id}-${editorRevision}`}
					<!-- The keyed editor mounts before the init effect copies the new
					     note's body into `content`, so read straight from the note
					     until that has happened; otherwise the previous note's body
					     would load (and then save) into this one. -->
					<Editor
						bind:this={editorRef}
						content={initializedForId === memory.id ? content : memory.bodyMarkdown}
						noteId={memory.id}
						readonly={readOnly}
						files={!linked}
						onready={handleEditorReady}
						onchange={handleContentChange}
						onWikilinkClick={handleWikilinkClick}
						placeholder={readOnly
							? ''
							: shouldShowChooser
							? $t('Start typing, or pick a template…')
							: $t('Start writing… Type [[ to link a note, / for commands')}
						currentFolderId={memory.folderId}
					/>
				{/key}


				{#if backlinks.length > 0 || unlinkedMentions.length > 0 || relatedNotes.length > 0}
					<div class="mt-8 space-y-1 border-t border-[var(--color-border)] pt-4">
						<!-- Backlinks -->
						{#if backlinks.length > 0}
							<details class="link-section" open>
								<summary>
									<ChevronRight class="chev h-3.5 w-3.5" />
									{$t('Linked from')}
									<span class="count">{backlinks.length}</span>
								</summary>
								<div class="pb-2">
									{#each backlinks as backlink (backlink.id)}
										<a href="/memory/{backlink.id}" class="link-row">
											<FileText class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
											<span class="shrink-0 font-medium text-[var(--color-text)]">{backlink.title || $t('Untitled')}</span>
											<span class="min-w-0 truncate text-[var(--color-text-faint)]">{notePreview(backlink, 120)}</span>
										</a>
									{/each}
								</div>
							</details>
						{/if}

						<!-- Unlinked mentions: notes that name this one without linking -->
						{#if unlinkedMentions.length > 0}
							<details class="link-section">
								<summary>
									<ChevronRight class="chev h-3.5 w-3.5" />
									{$t('Unlinked mentions')}
									<span class="count">{unlinkedMentions.length}</span>
								</summary>
								<div class="pb-2">
									{#each unlinkedMentions as mention (mention.id)}
										<div class="link-row group/mention">
											<FileText class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
											<a href="/memory/{mention.id}" class="flex min-w-0 flex-1 items-center gap-2">
												<span class="shrink-0 font-medium text-[var(--color-text)]">{mention.title || $t('Untitled')}</span>
												<span class="min-w-0 truncate text-[var(--color-text-faint)]">{notePreview(mention, 120)}</span>
											</a>
											<button
												hidden={readOnly}
												onclick={() => handleLinkMention(mention.id)}
												class="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-[var(--color-text-muted)] opacity-0 hover:bg-[var(--color-active)] hover:text-[var(--color-text)] focus:opacity-100 group-hover/mention:opacity-100"
												title={$t('Insert a [[wikilink]] to this note')}
											>
												<Link2 class="h-3 w-3" />
												{$t('Link')}
											</button>
										</div>
									{/each}
								</div>
							</details>
						{/if}

						<!-- Related notes (semantic) -->
						{#if relatedNotes.length > 0}
							<details class="link-section" open>
								<summary>
									<ChevronRight class="chev h-3.5 w-3.5" />
									{$t('Related')}
									<span class="count">{relatedNotes.length}</span>
								</summary>
								<div class="pb-2">
									{#each relatedNotes as { memory: related, shared } (related.id)}
										<a href="/memory/{related.id}" class="link-row" data-related={related.title} title={shared?.length ? $t('In common: {what}', { what: shared.join(', ') }) : undefined}>
											<Sparkles class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
											<span class="shrink-0 font-medium text-[var(--color-text)]">{related.title || $t('Untitled')}</span>
											<span class="min-w-0 flex-1 truncate text-[var(--color-text-faint)]">{shared?.length ? shared.join(' · ') : notePreview(related, 120)}</span>
										</a>
									{/each}
								</div>
							</details>
						{/if}
					</div>
				{/if}

				<!-- Bottom safe area spacer -->
				<div class="h-16 safe-bottom"></div>
			</div>
		</div>
	</div>

	<LinkPreview
		container={scrollArea}
		onOpen={handleWikilinkClick}
		onOpenSide={(linkTitle) => handleWikilinkClick(linkTitle, { altKey: true })}
	/>

	{#if recordKind && memory}
		<NoteRecordDialog
			{memory}
			kind={recordKind}
			onDone={(message) => {
				recordKind = null;
				if (message) extractionResult = message;
			}}
		/>
	{/if}

	{#if iconPickerAnchor && memory}
		<IconPicker
			anchor={iconPickerAnchor}
			hasIcon={!!memory.icon}
			onSelect={(icon) => setMemoryIcon(memory!.id, icon)}
			onRemove={() => setMemoryIcon(memory!.id, null)}
			onClose={() => (iconPickerAnchor = null)}
		/>
	{/if}

	<!-- Version History Modal -->
	{#if showHistory && memory}
		<VersionHistoryModal
			memoryId={memory.id}
			onClose={() => (showHistory = false)}
			onRestored={handleVersionRestored}
		/>
	{/if}

	<!-- Hidden image file input -->
	<input
		bind:this={imageInputRef}
		type="file"
		accept="image/*"
		onchange={handleImageFileSelect}
		class="hidden"
	/>

	<!-- Camera capture modal -->
	{#if showCameraCapture}
		<CameraCapture
			onCapture={handleCameraCapture}
			onClose={() => (showCameraCapture = false)}
		/>
	{/if}
{:else}
	<NotFound title={$t('Note not found')} detail={$t('It may have been deleted, or it is in another vault.')} />
{/if}

{#if showConflict && memory && saveIssue?.kind === 'conflict'}
	<LinkedConflictDialog noteId={memory.id} title={memory.title || $t('Untitled')} issue={saveIssue} onclose={() => (showConflict = false)} />
{/if}

<style>
	.page-icon:hover {
		background: var(--color-hover);
	}

	.linked-props {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: 0.125rem 1rem;
		margin-bottom: 1rem;
		font-size: 0.8125rem;
	}
	.linked-props dt {
		color: var(--color-text-faint);
	}
	.linked-props dd {
		overflow-wrap: anywhere;
		color: var(--color-text-muted);
	}

	.favorite-on {
		color: #d99a16;
	}

	/* Smaller on a phone. A long title wraps onto more lines. */
	.title-input {
		display: block;
		padding: 0;
		border: none !important;
		outline: none !important;
		box-shadow: none !important;
		-webkit-appearance: none;
		appearance: none;
		font-size: 1.625rem !important;
		overflow-wrap: break-word;
		line-height: 1.2;
		letter-spacing: -0.015em;
	}

	/* Read-only (a linked folder's note): the title reads as text, not as a greyed-out field */
	.title-input:disabled {
		opacity: 1;
		-webkit-text-fill-color: currentColor;
	}

	.title-input::placeholder {
		color: var(--color-text-faint);
		opacity: 0.7;
	}

	.title-input:focus,
	.title-input:focus-visible {
		border: none !important;
		outline: none !important;
		box-shadow: none !important;
	}

	@media (min-width: 768px) {
		.title-input {
			font-size: 2.375rem !important;
		}
	}

	/* Insert bar: quiet until you hover the title area (always on touch) */
	.insert-bar {
		min-height: 1.75rem;
	}

	@media (hover: hover) {
		.insert-bar {
			opacity: 0;
			transition: opacity var(--motion-fast) var(--ease-enter);
		}

		:global(.group\/title:hover) .insert-bar,
		.insert-bar:focus-within {
			opacity: 1;
		}
	}

	.insert-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.3125rem;
		padding: 0.1875rem 0.4375rem;
		border-radius: var(--radius-sm);
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.insert-btn:hover {
		background: var(--color-hover);
		color: var(--color-text-muted);
	}

	.note-top {
		background: var(--color-bg);
	}

	/* The note menu fits under its button and scrolls if the window is short. */
	.note-menu {
		max-height: calc(100dvh - 3.5rem - env(safe-area-inset-bottom, 0px));
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.note-menu-sub {
		padding-left: 1rem;
	}

	/* The controls are in the top bar: the row has nothing left to show. */
	.note-top-docked {
		display: none;
	}

	/* In the top bar the widths that change while you work are reserved, so
	   the tabs beside them never shift: the count as it grows, "Edited just
	   now" turning into "Edited 3m ago". Text is set against the icons. */
	:global(.note-bar-slot) .note-words {
		min-width: 5.25rem;
		text-align: right;
	}

	:global(.note-bar-slot) .note-edited {
		min-width: 7.75rem;
		text-align: right;
	}

	/* A narrow bar: the folder goes first, then the count, then "Edited …"; the icons stay. */
	:global(.bar-no-path) .note-path,
	:global(.bar-no-words) .note-words,
	:global(.bar-no-edited) .note-edited {
		display: none;
	}

	.recording-pill span {
		animation: rec-pulse 1.2s ease-in-out infinite;
	}

	@keyframes rec-pulse {
		50% { opacity: 0.3; }
	}

	/* Linked / unlinked / related sections */
	.link-section summary {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.375rem 0.25rem;
		margin: 0 -0.25rem;
		border-radius: var(--radius-sm);
		font-size: 0.8125rem;
		font-weight: 500;
		color: var(--color-text-muted);
		cursor: pointer;
		list-style: none;
		user-select: none;
	}

	.link-section summary::-webkit-details-marker {
		display: none;
	}

	.link-section summary:hover {
		background: var(--color-hover);
		color: var(--color-text);
	}

	.link-section summary :global(.chev) {
		color: var(--color-text-faint);
		transition: transform var(--motion-fast) var(--ease-enter);
	}

	.link-section[open] summary :global(.chev) {
		transform: rotate(90deg);
	}

	.link-section .count {
		font-size: 0.75rem;
		font-weight: 400;
		color: var(--color-text-faint);
		font-variant-numeric: tabular-nums;
	}

	.link-row {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2rem;
		padding: 0 0.5rem 0 1.375rem;
		margin: 0 -0.25rem;
		border-radius: var(--radius-sm);
		font-size: 0.8125rem;
		text-decoration: none;
	}

	.link-row:hover {
		background: var(--color-hover);
	}
	.duplicate-hint {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0 0 1rem;
		padding: 0.5rem 0.5rem 0.5rem 0.75rem;
		border: 1px solid color-mix(in srgb, var(--color-accent) 30%, var(--color-border));
		border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-accent) 6%, var(--color-bg));
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}
</style>
