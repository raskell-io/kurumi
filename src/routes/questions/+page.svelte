<script lang="ts">
	import {
		questions,
		projects,
		memoryObjects,
		addQuestion,
		updateQuestion,
		deleteRecord,
		restoreRecord,
		recordInProject,
		type Question,
		type QuestionStatus
	} from '$lib/db';
	import { pushUndo } from '$lib/stores/undo';
	import { autofocus } from '$lib/actions/autofocus';
	import MetaLine from '$lib/components/ui/MetaLine.svelte';
	import { t, msg } from '$lib/i18n';
	import { HelpCircle, CheckCircle2, CircleSlash, Plus, RotateCcw, Trash2, UserRound } from 'lucide-svelte';

	// Open questions until they're answered (or dropped). Meetings add their
	// unresolved questions here automatically.
	const TABS: { value: QuestionStatus; label: string }[] = [
		{ value: 'open', label: msg('Open') },
		{ value: 'answered', label: msg('Answered') },
		{ value: 'dropped', label: msg('Dropped') }
	];
	let tab = $state<QuestionStatus>('open');
	let projectFilter = $state('');

	let shown = $derived($questions.filter((q) => q.status === tab && (!projectFilter || inFilteredProject(q))));
	let counts = $derived(Object.fromEntries(TABS.map((tb) => [tb.value, $questions.filter((q) => q.status === tb.value).length])) as Record<QuestionStatus, number>);

	function inFilteredProject(rec: { projectId: string | null; memoryId: string | null }) {
		const project = $projects.find((p) => p.id === projectFilter);
		return !!project && recordInProject(rec, project);
	}
	// Project shown on a row: its own, or the one of the note it came from.
	let projectOf = (rec: { projectId: string | null; memoryId: string | null }) =>
		rec.projectId ? $projects.find((p) => p.id === rec.projectId) : $projects.find((p) => recordInProject(rec, p));

	let noteTitle = (id: string | null) => (id ? $memoryObjects.find((m) => m.id === id)?.title || $t('Untitled') : undefined);

	// New question
	let text = $state('');
	let assignee = $state('');
	let newProject = $state('');
	// The form opens from "New question" (and is there while there are none).
	let creating = $state(false);
	let showForm = $derived(creating || $questions.length === 0);

	function ask(e: SubmitEvent) {
		e.preventDefault();
		if (!text.trim()) return;
		addQuestion({ text, assignee: assignee.trim() || null, projectId: newProject || null });
		text = assignee = '';
		creating = false;
	}

	// Answering / assigning inline
	let answering = $state<string | null>(null);
	let answerText = $state('');
	let assigning = $state<string | null>(null);
	let assignText = $state('');

	function answer(id: string) {
		updateQuestion(id, { status: 'answered', answer: answerText.trim() });
		answering = null;
	}

	function setStatus(q: Question, status: QuestionStatus) {
		const previous = q.status;
		updateQuestion(q.id, { status });
		if (status !== 'open') pushUndo({ label: status === 'dropped' ? $t('Dropped question') : $t('Answered question'), undo: () => updateQuestion(q.id, { status: previous }) });
	}

	function remove(q: Question) {
		const snapshot = deleteRecord<Question>('questions', q.id);
		if (snapshot) pushUndo({ label: $t('Deleted question'), undo: () => restoreRecord('questions', snapshot) });
	}
</script>

<svelte:head>
	<title>{$t('Questions')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('Questions')}</h1>
			<p class="k-page-subtitle">{$t('Questions to get answered. Meetings add their unresolved ones here automatically.')}</p>
		</div>
		{#if !showForm}
			<button class="k-btn k-btn-primary shrink-0" onclick={() => (creating = true)}>
				<Plus class="h-4 w-4" />
				{$t('New question')}
			</button>
		{/if}
	</header>

	{#if showForm}
	<form class="k-card mb-5 grid gap-2 p-3" onsubmit={ask}>
		<input class="k-input" bind:value={text} placeholder={$t('What needs answering?')} aria-label={$t('Question')} use:autofocus onkeydown={(e) => e.key === 'Escape' && $questions.length > 0 && (creating = false)} />
		<div class="flex flex-wrap items-center gap-2">
			<input class="k-input !w-44" bind:value={assignee} placeholder={$t('Who should answer?')} aria-label={$t('Who should answer')} />
			<select class="k-input !w-auto" bind:value={newProject} aria-label={$t('Project')}>
				<option value="">{$t('No project')}</option>
				{#each $projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
			<span class="ml-auto flex gap-1.5">
				{#if $questions.length > 0}
					<button type="button" class="k-btn k-btn-ghost" onclick={() => (creating = false)}>{$t('Cancel')}</button>
				{/if}
				<button class="k-btn k-btn-primary" disabled={!text.trim()}>{$t('Add question')}</button>
			</span>
		</div>
	</form>
	{/if}

	<div class="mb-3 flex flex-wrap items-center gap-2">
		<div class="k-segmented" role="group" aria-label={$t('Status')}>
			{#each TABS as tb (tb.value)}
				<button class="inline-flex items-center gap-1.5" aria-pressed={tab === tb.value} onclick={() => (tab = tb.value)}>
					{$t(tb.label)}<span class="text-xs tabular-nums text-[var(--color-text-faint)]">{counts[tb.value]}</span>
				</button>
			{/each}
		</div>
		{#if $projects.length}
			<select class="k-input !h-8 !w-auto !py-0" bind:value={projectFilter} aria-label={$t('Filter by project')}>
				<option value="">{$t('All projects')}</option>
				{#each $projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
		{/if}
	</div>

	{#if shown.length === 0}
		<div class="k-empty">
			<HelpCircle />
			<p class="k-empty-title">{tab === 'open' ? $t('No open questions') : $t('Nothing here')}</p>
			{#if tab === 'open' && !showForm}
				<p>{$t('Anything you need to find out? Note it here, or in a meeting: unresolved questions land here.')}</p>
				<button class="k-btn mt-2" onclick={() => (creating = true)}><Plus class="h-4 w-4" /> {$t('New question')}</button>
			{/if}
		</div>
	{:else}
		<ul>
			{#each shown as q (q.id)}
				<li class="k-row group q-row !items-start">
					{#if q.status === 'answered'}<CheckCircle2 class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]" />{:else}<HelpCircle class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-text-faint)]" />{/if}
					<div class="min-w-0 flex-1">
						<p class:line-through={q.status === 'dropped'}>{q.text}</p>
						{#if q.status === 'answered' && q.answer}<p class="text-[0.8125rem] text-[var(--color-text-muted)]">→ {q.answer}</p>{/if}
						{#if answering === q.id}
							<form class="mt-1.5 flex gap-1.5" onsubmit={(e) => { e.preventDefault(); answer(q.id); }}>
								<input class="k-input !h-8" bind:value={answerText} placeholder={$t('The answer (optional)')} aria-label={$t('Answer')} />
								<button class="k-btn k-btn-primary">{$t('Save')}</button>
								<button type="button" class="k-btn k-btn-ghost" onclick={() => (answering = null)}>{$t('Cancel')}</button>
							</form>
						{/if}
						{#if assigning === q.id}
							<form class="mt-1.5 flex gap-1.5" onsubmit={(e) => { e.preventDefault(); updateQuestion(q.id, { assignee: assignText.trim() || null }); assigning = null; }}>
								<input class="k-input !h-8" bind:value={assignText} placeholder={$t('Name')} aria-label={$t('Who should answer')} />
								<button class="k-btn k-btn-primary">{$t('Save')}</button>
							</form>
						{/if}
						<MetaLine class="mt-0.5 text-xs text-[var(--color-text-faint)]">
							{#if q.assignee}<span><UserRound class="h-3 w-3" />{q.assignee}</span>{/if}
							{#if projectOf(q)}<a href="/projects/{projectOf(q)!.id}">{projectOf(q)!.name}</a>{/if}
							{#if noteTitle(q.memoryId)}<a href="/memory/{q.memoryId}">{$t('from {title}', { title: noteTitle(q.memoryId) ?? '' })}</a>{/if}
						</MetaLine>
					</div>
					<span class="row-actions flex shrink-0 gap-0.5">
						{#if q.status === 'open'}
							<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => { answering = q.id; answerText = ''; }}>{$t('Answer')}</button>
							<button class="k-icon-btn" onclick={() => { assigning = q.id; assignText = q.assignee ?? ''; }} title={$t('Assign')} aria-label={$t('Assign question')}><UserRound class="h-3.5 w-3.5" /></button>
							<button class="k-icon-btn" onclick={() => setStatus(q, 'dropped')} title={$t('Drop')} aria-label={$t('Drop question')}><CircleSlash class="h-3.5 w-3.5" /></button>
						{:else}
							<button class="k-icon-btn" onclick={() => updateQuestion(q.id, { status: 'open' })} title={$t('Reopen')} aria-label={$t('Reopen question')}><RotateCcw class="h-3.5 w-3.5" /></button>
						{/if}
						<button class="k-icon-btn danger" onclick={() => remove(q)} title={$t('Delete')} aria-label={$t('Delete question')}><Trash2 class="h-3.5 w-3.5" /></button>
					</span>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.row-actions {
		opacity: 0;
	}

	.group:hover .row-actions,
	.row-actions:focus-within {
		opacity: 1;
	}

	@media (hover: none) {
		.row-actions {
			opacity: 1;
		}
	}

	/* Phones: the actions go under the question, so its text gets the width */
	@media (max-width: 639px) {
		.q-row {
			flex-wrap: wrap;
		}

		.q-row .row-actions {
			width: 100%;
			justify-content: flex-end;
		}
	}
</style>
