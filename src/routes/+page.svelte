<script lang="ts">
	import { SITE_URL } from '$lib/guide';
	import { importShared } from '$lib/incoming';
import { t, msg } from '$lib/i18n';
	import { takeAll, type SharedPayload } from '$lib/pwa';
	import {
		memoryObjects,
		addMemoryObject,
		actionItems,
		reminderProposals,
		updateActionItemStatus,
		updateMemoryObject,
		completeRecurring,
		questions,
		meetingSeries,
		todayIso,
		vaults,
		setCurrentVault,
		noteTasksEnabled,
		canCreateNotes,
		currentVaultCaps,
		type ActionItem
	} from '$lib/db';
	import { createExampleVault, EXAMPLE_VAULT_NAME } from '$lib/example-vault';
	import { pushUndo } from '$lib/stores/undo';
	import { dueInfo } from '$lib/utils/due';
	import { formatDayLong, formatRelative } from '$lib/dates/format';
	import DoneToggle from '$lib/components/ui/DoneToggle.svelte';
	import DueChip from '$lib/components/ui/DueChip.svelte';
	import { openNoteTasks, checkTaskInBody, sortOpenActionItems, type NoteTask } from '$lib/todos';
	import { myNames, isWaitingFor } from '$lib/work';
	import { meetingsOf, nextMeetingDate } from '$lib/meetings';
	import { askKurumi, isAskKurumiResult, type AskKurumiResult } from '$lib/ask';
	import { parseVoiceCommand } from '$lib/voice-commands';
	import { parseSearchQuery, hasAnyFilter } from '$lib/search';
	import { isAIConfigured } from '$lib/ai';
	import { generateDailyDigest, detectPatterns, type DetectedPattern } from '$lib/digest';
	import { inferenceRouter, localInferenceSettings } from '$lib/inference';
	import { startPushToTalk, speak, stopSpeaking, type RecorderHandle } from '$lib/voice';
	import type { MemoryObject } from '$lib/db/types';
	import MarkdownRenderer from '$lib/components/MarkdownRenderer.svelte';
	import RealtimeSessionPanel from '$lib/components/RealtimeSessionPanel.svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { onMount, onDestroy } from 'svelte';
	import {
		Plus,
		FileText,
		Sparkles,
		Send,
		AlertCircle,
		RotateCcw,
		Mic,
		Volume2,
		VolumeX,
		Bell,
		Radio,
		Users,
		CalendarDays,
		ArrowRight,
		ListTodo,
		NotebookText,
		UserRoundCheck,
		HelpCircle,
		CalendarClock,
		Compass,
		Cpu,
		KeyRound,
		Smartphone,
		LifeBuoy
	} from 'lucide-svelte';
	import FirstSteps from '$lib/components/FirstSteps.svelte';
	import StorageNotice from '$lib/components/StorageNotice.svelte';
	import { isSyncConfigured } from '$lib/sync';
	import { deviceDialog } from '$lib/sync/devices';
	import {
		showNewNoteSnackbar,
		triggerVoiceAssistant,
		triggerVoiceCapture,
		triggerMeetingCapture
	} from '$lib/stores/snackbar';

	type Turn = {
		question: string;
		result: AskKurumiResult;
	};

	// Newcomers: a separate, ready-made vault that shows what Kurumi does.
	// If it exists already, switch to it instead of making another.
	function exploreExample() {
		const existing = $vaults.find((v) => v.name === EXAMPLE_VAULT_NAME);
		if (existing) {
			setCurrentVault(existing.id);
			return;
		}
		goto(`/memory/${createExampleVault()}`);
	}

	function handleNewNote() {
		if (!canCreateNotes()) return;
		const memory = addMemoryObject();
		goto(`/memory/${memory.id}`);
		showNewNoteSnackbar.set(true);
	}

	// Arrivals from outside: the share sheet (POST shares are stashed by
	// the service worker and land on ?share=incoming; old GET shares carry
	// share_* params) and the app icon shortcuts (?new=note|voice).
	onMount(() => {
		const params = $page.url.searchParams;
		const newKind = params.get('new');
		// Replace the shortcut URL, so Back doesn't create another note.
		if (newKind === 'note') return void goto(canCreateNotes() ? `/memory/${addMemoryObject().id}` : '/', { replaceState: true });
		if (newKind === 'voice') {
			goto('/', { replaceState: true });
			triggerVoiceCapture.set(true);
			return;
		}
		const open = (ids: string[]) => goto(ids.length ? `/memory/${ids[0]}` : '/', { replaceState: true });
		if (params.get('share') === 'incoming') {
			takeAll<SharedPayload>('shared').then(async (payloads) => {
				const ids: string[] = [];
				for (const p of payloads) ids.push(...(await importShared(p)));
				open(ids);
			});
			return;
		}
		const shared = { title: params.get('share_title') ?? '', text: params.get('share_text') ?? '', url: params.get('share_url') ?? '' };
		if (shared.title || shared.text || shared.url) importShared(shared).then(open);
	});

	// Get 5 most recently edited memories
	let recentMemories = $derived(
		[...$memoryObjects].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5)
	);

	// --- Quick capture ----------------------------------------------------
	// Type a thought and press Enter to save it as a note without leaving
	// the page; ⌘/Ctrl+Enter saves and opens it.
	let captureText = $state('');
	let captured = $state<{ id: string; title: string } | null>(null);
	let capturedTimer: ReturnType<typeof setTimeout> | undefined;

	function saveCapture(open: boolean) {
		const text = captureText.trim();
		if (!text) {
			if (open) handleNewNote();
			return;
		}
		// Title: the first line, cut at a word near 80 characters. The full
		// text goes in the body when it's longer than that.
		if (!canCreateNotes()) return;
		const firstLine = text.split('\n')[0];
		const title = firstLine.length <= 80 ? firstLine : firstLine.slice(0, 80).replace(/\s+\S*$/, '') + '…';
		const memory = addMemoryObject(title, text === title ? '' : text, null);
		captureText = '';
		if (open) {
			goto(`/memory/${memory.id}`);
			return;
		}
		captured = { id: memory.id, title };
		clearTimeout(capturedTimer);
		capturedTimer = setTimeout(() => (captured = null), 6000);
	}

	// --- To do ----------------------------------------------------------------
	// Open action items in the order they need attention, plus unchecked
	// `- [ ]` items written in notes.
	const today = todayIso();
	// Your own to-dos; what others owe you is the "waiting for" line below.
	let openItems = $derived(sortOpenActionItems($actionItems.filter((a) => !isWaitingFor(a, $myNames)), today));
	let waitingCount = $derived($actionItems.filter((a) => isWaitingFor(a, $myNames)).length);
	let openQuestionCount = $derived($questions.filter((q) => q.status === 'open').length);
	// The recurring meeting due soonest (today or overdue first).
	let nextMeeting = $derived.by(() => {
		const upcoming = $meetingSeries
			.map((s) => ({ series: s, date: nextMeetingDate(s.cadence, meetingsOf(s.id, $memoryObjects)[0]) }))
			.filter((x): x is { series: (typeof $meetingSeries)[number]; date: string } => !!x.date)
			.sort((a, b) => a.date.localeCompare(b.date));
		return upcoming[0] ?? null;
	});
	let overdueCount = $derived(openItems.filter((a) => a.dueDate && a.dueDate < today).length);
	let dueTodayCount = $derived(openItems.filter((a) => a.dueDate === today).length);
	let inProgressCount = $derived(openItems.filter((a) => a.status === 'in_progress').length);
	// Checkboxes in notes are to-dos themselves (note-tasks.ts) unless that's off on this device.
	const noteTasksAreTodos = noteTasksEnabled();
	let noteTasks = $derived(noteTasksAreTodos ? [] : openNoteTasks($memoryObjects));
	let noteTitles = $derived(new Map($memoryObjects.map((m) => [m.id, m.title || $t('Untitled')])));
	// Show up to 5 action items (7 when note tasks are among them) and fill the card to 7 rows with note tasks.
	let shownItems = $derived(openItems.slice(0, noteTasksAreTodos ? 7 : 5));
	let shownNoteTasks = $derived(noteTasks.slice(0, Math.max(0, 7 - shownItems.length)));
	let moreItems = $derived(openItems.length - shownItems.length);
	let moreTasks = $derived(noteTasks.length - shownNoteTasks.length);
	let todoSummary = $derived(
		[
			overdueCount && $t('{n} overdue', { n: overdueCount }),
			dueTodayCount && $t('{n} due today', { n: dueTodayCount }),
			inProgressCount && $t('{n} in progress', { n: inProgressCount })
		]
			.filter(Boolean)
			.join(' · ')
	);

	// Same completion as the Actions page: recurring items roll over to
	// their next occurrence. Undoable.
	function completeItem(item: ActionItem) {
		const previous = item.status;
		if (item.recurrence !== 'none') completeRecurring(item.id);
		else updateActionItemStatus(item.id, 'done');
		pushUndo({ label: $t('Completed “{text}”', { text: item.text }), undo: () => updateActionItemStatus(item.id, previous) });
	}

	function completeNoteTask(task: NoteTask) {
		const memory = $memoryObjects.find((m) => m.id === task.memoryId);
		if (!memory) return;
		const before = memory.bodyMarkdown;
		const after = checkTaskInBody(before, task.line, task.text);
		if (after === null) return;
		updateMemoryObject(memory.id, { bodyMarkdown: after });
		pushUndo({
			label: $t('Checked “{text}”', { text: task.text }),
			undo: () => updateMemoryObject(memory.id, { bodyMarkdown: before })
		});
	}

	let pendingProposalsCount = $derived(
		$reminderProposals.filter((p) => p.status === 'pending').length
	);

	// Daily digest + pattern detection
	let generatingDigest = $state(false);
	let patterns = $derived.by(() => {
		void $memoryObjects;
		return detectPatterns();
	});

	async function handleGenerateDigest() {
		if (generatingDigest) return;
		generatingDigest = true;
		try {
			const id = await generateDailyDigest();
			if (id) goto(`/memory/${id}`);
		} catch (err) {
			askError = err instanceof Error ? err.message : $t('Digest generation failed');
		} finally {
			generatingDigest = false;
		}
	}

	// Ask Kurumi state
	let aiAvailable = $state(false);
	$effect(() => {
		// Read at mount; isAIConfigured reads localStorage which isn't reactive,
		// so we just check once. The user re-checking after configuring is a
		// reload anyway since localStorage changes don't propagate.
		aiAvailable = isAIConfigured();
	});

	// Ask works with a remote model (an API key) or, once it is turned on in
	// Settings → Local AI, with a text model on this device.
	let askAvailable = $derived(
		aiAvailable || ($localInferenceSettings.enabled && $localInferenceSettings.textModelEnabled)
	);

	let question = $state('');
	// Parse the in-flight question so we can render filter chips under
	// the input as the user types. Gives immediate feedback that
	// `tag:work` etc. is being recognized.
	let parsedQuestion = $derived(parseSearchQuery(question));
	let hasActiveFilters = $derived(hasAnyFilter(parsedQuestion.filters));
	let asking = $state(false);
	let askError = $state<string | null>(null);
	// Conversation history for the current Ask thread. Each turn keeps the
	// raw question and the full result (so we can re-render citations).
	let turns = $state<Turn[]>([]);

	// Voice assistant mode
	// - voiceMode on: TTS plays answers automatically, and the question
	//   input shows a push-to-talk mic button
	// - voiceMode off: text-only (existing behavior)
	let voiceMode = $state(false);
	let recording = $state(false);
	let transcribing = $state(false);
	let speaking = $state(false);
	let recorderHandle: RecorderHandle | null = null;

	// Realtime voice session (OpenAI Realtime API via WebRTC).
	// Separate from voiceMode — that's push-to-talk → transcribe →
	// answer → TTS; Realtime is a continuous two-way voice session
	// with the model calling search_memory as a tool.
	let showRealtimePanel = $state(false);

	let ttsAvailable = $derived(
		inferenceRouter.findProvider((c) => c.supportsTts) !== null
	);
	let transcribeAvailable = $derived(
		inferenceRouter.findProvider((c) => c.supportsTranscribe) !== null
	);

	async function handleVoiceToggle() {
		if (!voiceMode) {
			voiceMode = true;
		} else {
			voiceMode = false;
			stopSpeaking();
			speaking = false;
		}
	}

	async function handleStartRecording() {
		if (recording || asking || transcribing) return;
		askError = null;
		try {
			recorderHandle = await startPushToTalk();
			recording = true;
		} catch (err) {
			askError = err instanceof Error ? err.message : $t('Microphone unavailable');
		}
	}

	async function handleStopRecording() {
		if (!recorderHandle || !recording) return;
		recording = false;
		transcribing = true;
		try {
			const blob = await recorderHandle.stop();
			recorderHandle = null;
			const provider = inferenceRouter.findProvider((c) => c.supportsTranscribe);
			if (!provider) throw new Error($t('No transcription provider configured'));
			const result = await provider.transcribe({
				audio: blob,
				mimeType: blob.type || 'audio/webm'
			});
			if (!result.ok || !result.value) {
				throw new Error(result.error || $t('Transcription failed'));
			}
			question = result.value.text.trim();
			transcribing = false;
			if (question) {
				await handleAsk();
			}
		} catch (err) {
			askError = err instanceof Error ? err.message : $t('Voice capture failed');
			transcribing = false;
			recorderHandle = null;
		}
	}

	/** Remove inline [n] citation markers before speaking the answer aloud. */
	function stripCitations(text: string): string {
		return text.replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim();
	}

	async function handleSpeak(text: string) {
		if (!ttsAvailable || speaking) return;
		speaking = true;
		try {
			await speak(stripCitations(text));
		} catch (err) {
			askError = err instanceof Error ? err.message : 'TTS playback failed';
		} finally {
			speaking = false;
		}
	}

	function handleStopSpeaking() {
		stopSpeaking();
		speaking = false;
	}

	onDestroy(() => {
		stopSpeaking();
		if (recorderHandle) {
			void recorderHandle.stop();
		}
	});

	// Cmd+Shift+V global hotkey: alternate start / stop-and-submit. The
	// layout increments the counter; we react to the change (skipping the
	// initial value of 0) and flip recording state accordingly. Auto-
	// enables voice mode on first use so the user hears the answer.
	let lastVoiceSignal = $state(0);
	$effect(() => {
		const signal = $triggerVoiceAssistant;
		if (signal === 0 || signal === lastVoiceSignal) return;
		lastVoiceSignal = signal;
		if (!aiAvailable || !transcribeAvailable) return;
		if (!voiceMode) voiceMode = true;
		if (recording) {
			void handleStopRecording();
		} else if (!asking && !transcribing) {
			void handleStartRecording();
		}
	});

	async function handleAsk() {
		const trimmed = question.trim();
		if (!trimmed || asking) return;

		// Try voice commands first (only meaningful in voice mode,
		// but also works for typed commands).
		const voiceCmd = parseVoiceCommand(trimmed);
		if (voiceCmd) {
			question = '';
			if (voiceMode && ttsAvailable) {
				void handleSpeak(voiceCmd.response);
			}
			if (voiceCmd.navigateTo) {
				goto(voiceCmd.navigateTo);
			}
			return;
		}

		asking = true;
		askError = null;
		try {
			// Pass prior turns so the model can resolve follow-up references.
			const priorTurns = turns.map((t) => ({
				question: t.question,
				answer: t.result.answer
			}));
			const result = await askKurumi(trimmed, priorTurns);
			if (isAskKurumiResult(result)) {
				turns = [...turns, { question: trimmed, result }];
				question = '';
				// In voice mode, auto-play the answer so the user can keep
				// their hands off the keyboard.
				if (voiceMode && ttsAvailable) {
					void handleSpeak(result.answer);
				}
			} else {
				askError = result.error;
			}
		} catch (err) {
			askError = err instanceof Error ? err.message : $t('Failed to ask Kurumi');
		} finally {
			asking = false;
		}
	}

	function handleAskKeydown(e: KeyboardEvent) {
		// Cmd/Ctrl+Enter submits even from a textarea-like flow
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			handleAsk();
		}
	}

	function clearConversation() {
		turns = [];
		askError = null;
		question = '';
	}

	function memoryPreview(text: string | null, max = 120): string {
		if (!text) return '';
		const cleaned = text.replace(/\s+/g, ' ').trim();
		return cleaned.length > max ? cleaned.slice(0, max) + '…' : cleaned;
	}

	function escapeAttr(s: string): string {
		return s.replace(
			/[&<>"']/g,
			(c) =>
				({
					'&': '&amp;',
					'<': '&lt;',
					'>': '&gt;',
					'"': '&quot;',
					"'": '&#39;'
				})[c] ?? c
		);
	}

	/**
	 * Replace inline [n] markers in the LLM answer with clickable HTML
	 * superscripts that link to the matching candidate memory. Marked
	 * passes inline HTML through, so the resulting markdown still renders
	 * normally.
	 */
	function renderInlineCitations(answerText: string, candidates: MemoryObject[]): string {
		return answerText.replace(/\[(\d+)\]/g, (match, numStr) => {
			const n = parseInt(numStr, 10);
			const memory = candidates[n - 1];
			if (!memory) return match;
			const title = escapeAttr(memory.title || $t('Untitled'));
			return `<sup><a href="/memory/${memory.id}" class="ask-citation" title="${title}">[${n}]</a></sup>`;
		});
	}

	const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

	const tips = [
		{ icon: '[[', text: msg('Link notes by typing [[ and a title') },
		{ icon: '#', text: msg('Add #tags and @people as you write') },
		{ icon: '/', text: msg('Type / in a note for blocks and commands') },
		{ icon: `${modKey}K`, text: msg('Search and jump anywhere') }
	];

	const greeting = (() => {
		const hour = new Date().getHours();
		if (hour < 5) return msg('Good evening');
		if (hour < 12) return msg('Good morning');
		if (hour < 18) return msg('Good afternoon');
		return msg('Good evening');
	})();
	const todayLabel = formatDayLong(new Date());
</script>

<div class="mx-auto max-w-[var(--note-width)] px-5 py-8 md:px-8 md:py-16" data-testid="home-page">
	{#if $memoryObjects.length === 0}
		<!-- Empty-vault welcome state -->
		<div class="flex flex-col items-center pt-[8vh] text-center">
			<img src="/icon-512.avif" alt="" class="mb-6 h-16 w-16 rounded-2xl" />
			<h1 class="mb-2 text-2xl font-semibold tracking-tight text-[var(--color-text)] md:text-3xl">{$t('Welcome to Kurumi')}</h1>
			<p class="mb-8 text-[var(--color-text-muted)]">{$t('A quiet place to offload a thought — and find it again.')}</p>

			<button type="button" onclick={handleNewNote} class="k-btn k-btn-primary">
				<Plus class="h-4 w-4" />
				{$t('Create your first note')}
				<span class="desktop-only ml-1 text-xs opacity-70">{modKey}N</span>
			</button>
			<button type="button" onclick={exploreExample} class="k-btn k-btn-ghost mt-3">
				<Compass class="h-4 w-4" />
				{$t('Or explore an example first')}
			</button>
			{#if !isSyncConfigured()}
				<button type="button" onclick={() => deviceDialog.set('connect')} class="k-btn k-btn-ghost mt-1">
					<Smartphone class="h-4 w-4" />
					{$t('Already use Kurumi? Connect this device')}
				</button>
			{/if}

			<a href="/help" class="k-btn k-btn-ghost mt-1 no-underline">
				<LifeBuoy class="h-4 w-4" />
				{$t('New here? The two-minute guide')}
			</a>
			<a href="{SITE_URL}/welcome" target="_blank" rel="noopener" class="mt-3 text-sm text-[var(--color-text-faint)] hover:text-[var(--color-text)]">
				{$t('What is Kurumi?')}
			</a>

			<ul class="mx-auto mt-12 w-full max-w-sm divide-y divide-[var(--color-border)] rounded-xl border border-[var(--color-border)] text-left">
				{#each tips as tip}
					<li class="flex items-center gap-3 px-4 py-3">
						<span class="k-kbd min-w-8 justify-center !text-xs !text-[var(--color-text-muted)]">{tip.icon}</span>
						<span class="text-sm text-[var(--color-text-muted)]">{$t(tip.text)}</span>
					</li>
				{/each}
			</ul>
		</div>
	{:else}
		<header class="mb-8">
			<p class="text-sm text-[var(--color-text-faint)]">{todayLabel}</p>
			<h1 class="mt-1 text-2xl font-semibold tracking-tight text-[var(--color-text)] md:text-[1.75rem]">{$t(greeting)}</h1>
		</header>

		<!-- Capture: quick thought, new note, voice, meeting, today -->
		<section class="capture mb-6" class:hidden={!$currentVaultCaps.createNotes} aria-label={$t('Capture')}>
			<div class="capture-box">
				<input
					bind:value={captureText}
					onkeydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							saveCapture(e.metaKey || e.ctrlKey);
						}
					}}
					type="text"
					class="capture-input"
					placeholder={$t('Capture a thought…')}
					aria-label={$t('Capture a thought')}
				/>
				{#if captureText.trim()}
					<span class="hidden shrink-0 text-xs text-[var(--color-text-faint)] sm:inline">{$t('↵ save · {key}↵ open', { key: modKey })}</span>
				{/if}
			</div>
			{#if captured}
				<p class="mt-2 flex items-center gap-2 text-xs text-[var(--color-text-muted)]" role="status">
					<span class="k-badge k-badge-success">{$t('Saved')}</span>
					<span class="truncate">{captured.title}</span>
					<a href="/memory/{captured.id}" class="shrink-0 text-[var(--color-accent)]">{$t('Open')}</a>
				</p>
			{/if}
			<div class="capture-actions">
				<button type="button" onclick={handleNewNote} class="capture-primary">
					<Plus class="h-5 w-5" />
					<span class="flex-1 text-left">{$t('New note')}</span>
					<span class="desktop-only text-xs opacity-70">{modKey}N</span>
				</button>
				<button type="button" onclick={() => triggerVoiceCapture.set(true)} class="capture-secondary">
					<Mic class="h-4 w-4" /> {$t('Voice memo')}
				</button>
				<button type="button" onclick={() => triggerMeetingCapture.set(true)} class="capture-secondary">
					<Users class="h-4 w-4" /> {$t('Meeting')}
				</button>
				<a href="/daily" class="capture-secondary">
					<CalendarDays class="h-4 w-4" /> {$t("Today's note")}
				</a>
			</div>
		</section>

		<!-- These notes exist only here, where they are easily erased: say so -->
		<div class="mb-6 empty:hidden"><StorageNotice /></div>

		<!-- Newcomers: what to try, until it's done or put away -->
		<div class="mb-6"><FirstSteps dismissible /></div>

		<!-- To do: open action items and unchecked tasks in notes -->
		{#if openItems.length > 0 || noteTasks.length > 0}
			<section class="todo mb-6" aria-labelledby="todo-title">
				<div class="mb-1 flex items-center justify-between gap-3">
					<h2 id="todo-title" class="!m-0 flex items-center gap-2 text-sm font-semibold text-[var(--color-text)]">
						<ListTodo class="h-4 w-4 text-[var(--color-accent)]" />
						{$t('To-dos')}
						<span class="rounded-full bg-[var(--color-bg)] px-2 text-xs font-normal tabular-nums text-[var(--color-text-muted)]">
							{openItems.length + noteTasks.length}
						</span>
					</h2>
					<a href="/actions" class="inline-flex shrink-0 items-center text-xs text-[var(--color-text-muted)] hover:text-[var(--color-accent)]">
						{$t('All to-dos →')}
					</a>
				</div>
				{#if todoSummary}
					<p class="mb-2 text-xs" class:text-[var(--color-danger)]={overdueCount > 0} class:text-[var(--color-text-muted)]={overdueCount === 0}>
						{todoSummary}
					</p>
				{/if}
				<ul class="space-y-0.5">
					{#each shownItems as item (item.id)}
						<li class="todo-row">
							<DoneToggle class="todo-check" onclick={() => completeItem(item)} label={$t('Mark “{text}” done', { text: item.text })} />
							<span class="min-w-0 flex-1 truncate text-[var(--color-text)]">{item.text}</span>
							{#if item.id.startsWith('nt-') && item.memoryObjectId && noteTitles.has(item.memoryObjectId)}
								{@const noteTitle = noteTitles.get(item.memoryObjectId)}
								<a href="/memory/{item.memoryObjectId}" class="todo-source" title={$t('Open “{title}”', { title: noteTitle ?? '' })}>
									<NotebookText class="h-3 w-3" /><span class="truncate">{noteTitle}</span>
								</a>
							{/if}
							{#if item.status === 'in_progress'}
								<span class="shrink-0 text-xs text-[var(--color-accent)]">{$t('In progress')}</span>
							{/if}
							{#if item.dueDate}
								<DueChip date={item.dueDate} {today} />
							{/if}
						</li>
					{/each}
					{#each shownNoteTasks as task (task.memoryId + ':' + task.line)}
						<li class="todo-row">
							<DoneToggle class="todo-check" onclick={() => completeNoteTask(task)} label={$t('Check “{text}”', { text: task.text })} />
							<span class="min-w-0 flex-1 truncate text-[var(--color-text)]">{task.text}</span>
							<a href="/memory/{task.memoryId}" class="todo-source" title={$t('Open “{title}”', { title: task.noteTitle })}>
								<NotebookText class="h-3 w-3" /><span class="truncate">{task.noteTitle}</span>
							</a>
						</li>
					{/each}
				</ul>
				{#if moreItems > 0 || moreTasks > 0}
					<p class="mt-2 text-xs text-[var(--color-text-faint)]">
						{#if moreItems > 0}<a href="/actions" class="hover:text-[var(--color-accent)]">{$t.n(moreItems, '{n} more to-do', '{n} more to-dos')}</a>{/if}
						{#if moreItems > 0 && moreTasks > 0} · {/if}
						{#if moreTasks > 0}{$t('{n} more in your notes', { n: moreTasks })}{/if}
					</p>
				{/if}
			</section>
		{/if}

		<!-- Others' to-dos, open questions, the next recurring meeting -->
		{#if waitingCount > 0 || openQuestionCount > 0 || nextMeeting}
			<div class="work-strip mb-6">
				{#if waitingCount > 0}
					<a href="/actions?filter=waiting"><UserRoundCheck class="h-3.5 w-3.5" /> {$t('Waiting for · {n}', { n: waitingCount })}</a>
				{/if}
				{#if openQuestionCount > 0}
					<a href="/questions"><HelpCircle class="h-3.5 w-3.5" /> {$t('Open questions · {n}', { n: openQuestionCount })}</a>
				{/if}
				{#if nextMeeting}
					{@const due = dueInfo(nextMeeting.date, true, today)}
					<a href="/meetings/{nextMeeting.series.id}" class:due-now={due.tone !== ''}>
						<CalendarClock class="h-3.5 w-3.5" /> {nextMeeting.series.name} · {due.label}
					</a>
				{/if}
			</div>
		{/if}

		{#if pendingProposalsCount > 0}
			<a
				href="/proposals"
				class="mb-6 flex items-center gap-3 rounded-xl border border-yellow-500/30 bg-yellow-500/5 p-3 text-sm text-[var(--color-text)] transition-colors hover:border-yellow-500/50"
			>
				<Bell class="h-4 w-4 text-[var(--color-warn)]" />
				<span class="flex-1">
					{$t.n(pendingProposalsCount, '{n} suggested reminder to review', '{n} suggested reminders to review')}
				</span>
				<span class="text-xs text-[var(--color-text-muted)]">{$t('Review →')}</span>
			</a>
		{/if}

		<!-- Patterns + daily digest -->
		{#if patterns.length > 0 || aiAvailable}
			<div class="mb-6 space-y-2">
				{#if patterns.length > 0}
					{#each patterns.slice(0, 3) as pattern}
						<a
							href={pattern.actionHref}
							class="flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-sm text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)]"
						>
							<Sparkles class="h-4 w-4 text-[var(--color-accent)] shrink-0" />
							<span class="flex-1">{pattern.message}</span>
							<span class="text-xs text-[var(--color-text-muted)]">{pattern.actionLabel} →</span>
						</a>
					{/each}
				{/if}
				{#if aiAvailable}
					<button
						onclick={handleGenerateDigest}
						disabled={generatingDigest}
						class="flex w-full items-center gap-3 rounded-xl border border-dashed border-[var(--color-border)] p-3 text-sm text-[var(--color-text-muted)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-text)] disabled:opacity-50"
					>
						{#if generatingDigest}
							<div class="h-4 w-4 animate-spin rounded-full border-2 border-[var(--color-accent)] border-t-transparent"></div>
							{$t('Generating daily digest...')}
						{:else}
							<Sparkles class="h-4 w-4" />
							{$t('Generate daily digest')}
						{/if}
					</button>
				{/if}
			</div>
		{/if}

		<!-- Ask Kurumi (or fallback if no AI key) + recent activity -->
		<div class="mb-8">
			<div class="mb-3 flex items-center justify-between gap-2">
				<div class="flex items-center gap-2">
					<Sparkles class="h-4 w-4 text-[var(--color-accent)]" />
					<h2 class="text-sm font-semibold text-[var(--color-text)]">{$t('Ask Kurumi')}</h2>
				</div>
				<div class="flex items-center gap-1.5">
					{#if aiAvailable}
						<button
							type="button"
							onclick={() => (showRealtimePanel = true)}
							class="voice-toggle flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-xs text-[var(--color-text-muted)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
							title={$t('Open realtime voice session')}
						>
							<Radio class="h-3.5 w-3.5" />
							{$t('Realtime')}
						</button>
					{/if}
					{#if aiAvailable && (ttsAvailable || transcribeAvailable)}
						<button
							type="button"
							onclick={handleVoiceToggle}
							class="voice-toggle flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors"
							class:voice-toggle-on={voiceMode}
							title={voiceMode ? $t('Disable voice mode') : $t('Enable voice mode (push-to-talk + spoken answers)')}
						>
							<Mic class="h-3.5 w-3.5" />
							{voiceMode ? $t('Voice on') : $t('Voice off')}
						</button>
					{/if}
				</div>
			</div>

			{#if askAvailable}
				<form
					onsubmit={(e) => {
						e.preventDefault();
						handleAsk();
					}}
					class="relative"
				>
					<input
						type="text"
						bind:value={question}
						onkeydown={handleAskKeydown}
						placeholder={recording
							? $t('Listening…')
							: transcribing
							? $t('Transcribing…')
							: turns.length > 0
							? $t('Follow up on this conversation…')
							: $t('Ask anything · try tag:work or person:alice')}
						disabled={asking || recording || transcribing}
						class="ask-input w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-4 py-3.5 pr-24 text-[0.9375rem] text-[var(--color-text)] placeholder-[var(--color-text-faint)] shadow-[var(--shadow-sm)] outline-none disabled:opacity-50"
					/>
					<div class="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
						{#if voiceMode && transcribeAvailable}
							<!-- Push-to-talk: press and hold -->
							<button
								type="button"
								disabled={asking || transcribing}
								onpointerdown={handleStartRecording}
								onpointerup={handleStopRecording}
								onpointerleave={() => recording && handleStopRecording()}
								class="flex h-9 w-9 items-center justify-center rounded-lg transition-all disabled:opacity-50"
								class:bg-red-500={recording}
								class:text-white={recording}
								class:animate-pulse={recording}
								class:bg-[var(--color-border)]={!recording}
								class:text-[var(--color-text)]={!recording}
								aria-label={recording ? $t('Release to send') : $t('Hold to talk')}
								title={$t('Hold to talk')}
							>
								<Mic class="h-4 w-4" />
							</button>
						{/if}
						<button
							type="submit"
							disabled={!question.trim() || asking || recording || transcribing}
							class="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--color-accent)] text-[var(--color-on-accent)] transition-all hover:bg-[var(--color-accent-hover)] disabled:bg-transparent disabled:text-[var(--color-text-faint)]"
							aria-label={$t('Ask')}
						>
							{#if asking}
								<div class="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"></div>
							{:else}
								<Send class="h-4 w-4" />
							{/if}
						</button>
					</div>
				</form>

				{#if hasActiveFilters}
					<div class="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
						<span class="text-[var(--color-text-muted)]">{$t('Filters:')}</span>
						{#each parsedQuestion.filters.tag as tag}
							<span class="filter-chip">#{tag}</span>
						{/each}
						{#each parsedQuestion.filters.person as person}
							<span class="filter-chip">@{person}</span>
						{/each}
						{#each parsedQuestion.filters.folder as folder}
							<span class="filter-chip">folder: {folder}</span>
						{/each}
						{#each parsedQuestion.filters.type as type}
							<span class="filter-chip">type: {type}</span>
						{/each}
						{#each parsedQuestion.filters.has as cap}
							<span class="filter-chip">has: {cap}</span>
						{/each}
						{#if parsedQuestion.filters.after}
							<span class="filter-chip">after {parsedQuestion.filters.after}</span>
						{/if}
						{#if parsedQuestion.filters.before}
							<span class="filter-chip">before {parsedQuestion.filters.before}</span>
						{/if}
					</div>
				{/if}

				{#if asking}
					<div class="mt-4 flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 text-sm text-[var(--color-text-muted)]">
						<div class="h-4 w-4 animate-spin rounded-full border-2 border-[var(--color-accent)] border-t-transparent"></div>
						{$t('Searching your notes and thinking…')}
					</div>
				{/if}

				{#if askError}
					<div class="mt-4 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-500">
						<AlertCircle class="mt-0.5 h-4 w-4 shrink-0" />
						<div>{askError}</div>
					</div>
				{/if}

				{#if turns.length > 0}
					<div class="mt-4 space-y-6">
						{#each turns as turn, idx (idx)}
							<div class="space-y-3">
								<!-- Question bubble -->
								<div class="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-4 py-3 text-sm text-[var(--color-text)]">
									<div class="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
										{$t('You asked')}
									</div>
									{turn.question}
								</div>

								<!-- Answer card -->
								<div class="rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5 p-4">
									<div class="markdown-content text-sm text-[var(--color-text)]">
										<MarkdownRenderer
											content={renderInlineCitations(turn.result.answer, turn.result.candidates)}
										/>
									</div>
									<div class="mt-3 flex items-center justify-between gap-2 text-xs text-[var(--color-text-muted)]">
										<span>
											{$t.n(turn.result.candidates.length, '{n} note searched · {cited} cited', '{n} notes searched · {cited} cited', { cited: turn.result.citations.length })}
										</span>
										{#if ttsAvailable}
											{#if speaking && idx === turns.length - 1}
												<button
													type="button"
													onclick={handleStopSpeaking}
													class="flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 hover:bg-[var(--color-bg-secondary)]"
													title={$t('Stop playback')}
												>
													<VolumeX class="h-3 w-3" />
													{$t('Stop')}
												</button>
											{:else}
												<button
													type="button"
													onclick={() => handleSpeak(turn.result.answer)}
													disabled={speaking}
													class="flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 hover:bg-[var(--color-bg-secondary)] disabled:opacity-50"
													title={$t('Speak answer')}
												>
													<Volume2 class="h-3 w-3" />
													{$t('Speak')}
												</button>
											{/if}
										{/if}
									</div>
								</div>

								<!-- Source cards (collapsible-ish) -->
								{#if turn.result.citations.length > 0}
									<div>
										<p class="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
											{$t('Sources')}
										</p>
										<div class="space-y-2">
											{#each turn.result.citations as memory (memory.id)}
												<a
													href="/memory/{memory.id}"
													class="block rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 transition-colors hover:border-[var(--color-accent)]"
												>
													<div class="font-medium text-[var(--color-text)]">
														{memory.title || $t('Untitled')}
													</div>
													<div class="mt-1 truncate text-sm text-[var(--color-text-muted)]">
														{memoryPreview(
															memory.summaryShort ?? memory.transcript ?? memory.bodyMarkdown
														)}
													</div>
												</a>
											{/each}
										</div>
									</div>
								{/if}
							</div>
						{/each}

						<div class="flex justify-end">
							<button
								type="button"
								onclick={clearConversation}
								class="inline-flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-1.5 text-xs text-[var(--color-text-muted)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
							>
								<RotateCcw class="h-3 w-3" />
								{$t('Clear conversation')}
							</button>
						</div>
					</div>
				{/if}
			{:else}
				<!-- No model yet: say what Ask does, then the two ways to turn it on,
				     the one that keeps everything on this device first. -->
				<div class="ask-intro">
					<p class="text-sm text-[var(--color-text)]">
						{$t('Ask a question in your own words and get an answer from your notes, with links to the notes it used.')}
					</p>
					<p class="mt-1 text-xs text-[var(--color-text-muted)]">
						{$t('It needs an AI model: one that runs on this device, or an AI service you have an account with.')}
					</p>
					<div class="mt-3 flex flex-wrap gap-2">
						<a href="/settings/local-ai" class="k-btn">
							<Cpu class="h-4 w-4" />
							{$t('Use a model on this device')}
						</a>
						<a href="/settings/ai" class="k-btn k-btn-ghost">
							<KeyRound class="h-4 w-4" />
							{$t('Connect an AI service')}
						</a>
					</div>
				</div>
			{/if}
		</div>

		<!-- Recent captures -->
		{#if recentMemories.length > 0}
			<section>
				<div class="mb-1 flex items-center justify-between px-2">
					<h2 class="text-xs font-semibold text-[var(--color-text-faint)]">{$t('Recent')}</h2>
				</div>
				<ul>
					{#each recentMemories as memory (memory.id)}
						<li>
							<a
								href="/memory/{memory.id}"
								class="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-[var(--color-hover)]"
							>
								<FileText class="h-4 w-4 shrink-0 text-[var(--color-text-faint)]" />
								<span class="min-w-0 flex-1 truncate text-sm text-[var(--color-text)]">
									{memory.title || $t('Untitled')}
								</span>
								<span class="flex shrink-0 items-center gap-1 text-xs tabular-nums text-[var(--color-text-faint)]">
									{formatRelative(memory.updatedAt)}
								</span>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	{/if}
</div>

{#if showRealtimePanel}
	<RealtimeSessionPanel onClose={() => (showRealtimePanel = false)} />
{/if}

<style>
	:global(.markdown-content sup .ask-citation) {
		display: inline-block;
		min-width: 1.25em;
		padding: 0 0.25em;
		margin: 0 0.05em;
		border-radius: 4px;
		background: color-mix(in srgb, var(--color-accent) 18%, transparent);
		color: var(--color-accent);
		font-size: 0.75em;
		font-weight: 600;
		text-align: center;
		text-decoration: none;
		transition: background var(--motion-fast) var(--ease-enter);
	}
	:global(.markdown-content sup .ask-citation:hover) {
		background: color-mix(in srgb, var(--color-accent) 35%, transparent);
		text-decoration: none;
	}

	/* Capture card */
	.capture {
		padding: 0.875rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg, 12px);
		background: var(--color-bg-secondary);
	}

	.capture-box {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 8px);
		background: var(--color-bg);
	}

	.capture-box:focus-within {
		border-color: color-mix(in srgb, var(--color-accent) 60%, var(--color-border));
		box-shadow: 0 0 0 3px var(--color-accent-soft);
	}

	.capture-input,
	.capture-input:focus,
	.capture-input:focus-visible {
		min-width: 0;
		flex: 1;
		height: 2.75rem;
		border: none !important;
		background: transparent;
		color: var(--color-text);
		font-size: 0.9375rem;
		outline: none !important;
		box-shadow: none !important;
	}

	.capture-input::placeholder {
		color: var(--color-text-faint);
	}

	/* Phone: New note full width, the three others in one row below.
	   Wider: one row, New note taking the slack. */
	.capture-actions {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.5rem;
		margin-top: 0.75rem;
	}

	@media (min-width: 640px) {
		.capture-actions {
			display: flex;
		}
	}

	.capture-primary {
		display: flex;
		grid-column: 1 / -1;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		padding: 0 1rem;
		border-radius: var(--radius-md, 8px);
		background: var(--color-accent);
		color: var(--color-on-accent);
		font-size: 0.9375rem;
		font-weight: 500;
		box-shadow: var(--shadow-sm, none);
	}

	.capture-primary:hover {
		background: var(--color-accent-hover, var(--color-accent));
	}

	.capture-primary:active {
		background: var(--color-accent-press, var(--color-accent));
	}

	.capture-secondary:active {
		background: var(--color-press);
	}

	/* Wider than a phone: the page's own surface instead of a box in a box,
	   and a primary button of ordinary size (a phone keeps the full-width one). */
	@media (min-width: 640px) {
		.capture {
			padding: 0;
			border: 0;
			background: transparent;
		}

		.capture-primary {
			flex: 0 0 auto;
			min-height: 2rem;
			padding: 0 0.75rem;
			gap: 0.375rem;
			font-size: 0.8125rem;
			box-shadow: var(--shadow-sm, none);
		}

		.capture-primary :global(svg) {
			width: 1rem;
			height: 1rem;
		}
	}

	.capture-secondary {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		min-height: 3.5rem;
		padding: 0.375rem 0.5rem;
		white-space: nowrap;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 8px);
		background: var(--color-bg);
		color: var(--color-text-muted);
		font-size: 0.8125rem;
		text-decoration: none;
	}

	@media (min-width: 640px) {
		.capture-secondary {
			flex: 0 0 auto;
			flex-direction: row;
			gap: 0.375rem;
			min-height: 2rem;
			padding: 0 0.75rem;
			border-color: transparent;
			background: transparent;
		}
	}

	.capture-secondary:hover {
		background: var(--color-hover);
		color: var(--color-text);
	}

	/* To do card */
	/* A tint, no outline: one border fewer on the page. */
	.todo {
		padding: 0.875rem 1rem;
		border-radius: var(--radius-lg, 12px);
		background: color-mix(in srgb, var(--color-accent) 6%, transparent);
	}

	.todo-row {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2rem;
		font-size: 0.875rem;
	}

	.todo-source {
		display: inline-flex;
		max-width: 10rem;
		flex-shrink: 0;
		align-items: center;
		gap: 0.25rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
		text-decoration: none;
	}

	.todo-source:hover {
		color: var(--color-accent);
	}

	.work-strip {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: -0.75rem;
	}

	.work-strip a {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 2rem;
		padding: 0 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: 999px;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
		text-decoration: none;
	}

	.work-strip a:hover {
		border-color: var(--color-accent);
		color: var(--color-text);
	}

	.work-strip a.due-now {
		border-color: color-mix(in srgb, var(--color-accent) 50%, var(--color-border));
		color: var(--color-text);
	}

	.ask-intro {
		padding: 1rem;
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-lg, 12px);
	}

	.ask-input:focus {
		border-color: color-mix(in srgb, var(--color-accent) 60%, var(--color-border));
		box-shadow: 0 0 0 3px var(--color-accent-soft);
	}

	.voice-toggle {
		border-color: var(--color-border);
		color: var(--color-text-muted);
	}

	.voice-toggle-on {
		border-color: var(--color-accent);
		color: var(--color-accent);
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
	}

	.filter-chip {
		display: inline-flex;
		align-items: center;
		padding: 0.125rem 0.5rem;
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		color: var(--color-accent);
		border-radius: 999px;
		font-family: ui-monospace, monospace;
		font-size: 0.6875rem;
	}
</style>
