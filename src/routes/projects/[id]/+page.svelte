<script lang="ts">
	import NotFound from '$lib/components/NotFound.svelte';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import {
		projects,
		memoryObjects,
		actionItems,
		questions,
		decisions,
		meetingSeries,
		updateProject,
		deleteProject,
		restoreProject,
		actionItemInProject,
		recordInProject,
		addActionItem,
		updateActionItemStatus,
		completeRecurring,
		addQuestion,
		updateQuestion,
		addDecision,
		addMemoryObject,
		setMemoryInProject,
		todayIso,
		type ActionItem,
		type ProjectStatus
	} from '$lib/db';
	import { pushUndo } from '$lib/stores/undo';
	import { formatDay } from '$lib/dates/format';
	import { autogrow } from '$lib/actions/autogrow';
	import DoneToggle from '$lib/components/ui/DoneToggle.svelte';
	import DueChip from '$lib/components/ui/DueChip.svelte';
	import MetaLine from '$lib/components/ui/MetaLine.svelte';
	import { sortOpenActionItems } from '$lib/todos';
	import { myNames, isWaitingFor } from '$lib/work';
	import QuickAdd from '$lib/components/QuickAdd.svelte';
	import Connections from '$lib/components/Connections.svelte';
	import NoteIcon from '$lib/components/NoteIcon.svelte';
	import { t, msg } from '$lib/i18n';
	import { ChevronLeft, Check, Trash2, Users, Plus, HelpCircle, Gavel, ListTodo, NotebookText, CalendarClock } from 'lucide-svelte';

	const STATUSES: { value: ProjectStatus; label: string }[] = [
		{ value: 'active', label: msg('Active') },
		{ value: 'paused', label: msg('Paused') },
		{ value: 'done', label: msg('Done') },
		{ value: 'archived', label: msg('Archived') }
	];
	const today = todayIso();
	const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

	let project = $derived($projects.find((p) => p.id === $page.params.id));

	let todos = $derived(project ? sortOpenActionItems($actionItems.filter((a) => actionItemInProject(a, project!)), today) : []);
	let openQuestions = $derived(project ? $questions.filter((q) => q.status === 'open' && recordInProject(q, project!)) : []);
	let resolvedQuestions = $derived(project ? $questions.filter((q) => q.status !== 'open' && recordInProject(q, project!)) : []);
	let projectDecisions = $derived(project ? $decisions.filter((d) => recordInProject(d, project!)) : []);
	let series = $derived(project ? $meetingSeries.filter((m) => m.projectId === project!.id) : []);
	let notes = $derived(
		project
			? $memoryObjects.filter((m) => m.projects?.some((n) => sameName(n, project!.name))).sort((a, b) => b.updatedAt - a.updatedAt)
			: []
	);
	let noteTitle = (id: string | null) => (id ? $memoryObjects.find((m) => m.id === id)?.title || $t('Untitled') : null);

	let answering = $state<string | null>(null);
	let answerText = $state('');

	function complete(item: ActionItem) {
		const previous = item.status;
		if (item.recurrence !== 'none') completeRecurring(item.id);
		else updateActionItemStatus(item.id, 'done');
		pushUndo({ label: $t('Completed “{text}”', { text: item.text }), undo: () => updateActionItemStatus(item.id, previous) });
	}

	function saveAnswer(id: string) {
		updateQuestion(id, { status: 'answered', answer: answerText.trim() });
		answering = null;
		answerText = '';
	}

	function newNote() {
		if (!project) return;
		const memory = addMemoryObject(undefined, undefined, null);
		setMemoryInProject(memory.id, project.name, true);
		goto(`/memory/${memory.id}`);
	}

	function remove() {
		if (!project) return;
		const snapshot = deleteProject(project.id);
		if (snapshot) pushUndo({ label: $t('Deleted project “{name}”', { name: snapshot.name }), undo: () => restoreProject(snapshot) });
		goto('/projects');
	}

	// Inline edits save on change; the name only when non-empty.
	function rename(value: string) {
		if (project && value.trim() && value.trim() !== project.name) updateProject(project.id, { name: value.trim() });
	}
</script>

<svelte:head>
	<title>{project?.name ?? $t('Project')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<a href="/projects" class="mb-3 inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] no-underline hover:text-[var(--color-text)]">
		<ChevronLeft class="h-4 w-4" /> {$t('Projects')}
	</a>

	{#if !project}
		<NotFound title={msg('Project not found')} detail={msg('It may have been deleted, or it is in another vault.')} />
	{:else}
		<h1 class="sr-only">{project.name}</h1>
		<input
			class="project-title"
			value={project.name}
			aria-label={$t('Project name')}
			onchange={(e) => rename((e.currentTarget as HTMLInputElement).value)}
			onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
		/>

		<div class="project-props">
			<label>
				<span>{$t('Status')}</span>
				<select class="k-input !h-8 !py-0" value={project.status} onchange={(e) => updateProject(project!.id, { status: (e.currentTarget as HTMLSelectElement).value as ProjectStatus })}>
					{#each STATUSES as s (s.value)}<option value={s.value}>{$t(s.label)}</option>{/each}
				</select>
			</label>
			<label>
				<span>{$t('Owner')}</span>
				<input class="k-input !h-8" placeholder={$t('Nobody yet')} value={project.owner ?? ''} onchange={(e) => updateProject(project!.id, { owner: (e.currentTarget as HTMLInputElement).value.trim() || null })} />
			</label>
			<label>
				<span>{$t('Due')}</span>
				<input type="date" class="k-input !h-8" value={project.dueDate ?? ''} onchange={(e) => updateProject(project!.id, { dueDate: (e.currentTarget as HTMLInputElement).value || null })} />
			</label>
		</div>

		<textarea
			class="project-description k-autogrow"
			rows="2"
			use:autogrow={project.description}
			placeholder={$t('What is this project about? Goal, scope, links…')}
			value={project.description}
			onchange={(e) => updateProject(project!.id, { description: (e.currentTarget as HTMLTextAreaElement).value })}
		></textarea>

		<div class="mt-5">{#key project.id}<Connections type="project" name={project.name} />{/key}</div>

		<!-- To-dos -->
		<h2 class="k-section-title"><ListTodo class="h-3.5 w-3.5" /> {$t('To-dos')} <span class="font-normal tabular-nums">{todos.length}</span></h2>
		<div class="k-card p-1">
			{#each todos as item (item.id)}
				<div class="k-row">
					<DoneToggle onclick={() => complete(item)} label={$t('Mark “{text}” done', { text: item.text })} />
					<span class="min-w-0 flex-1 truncate">{item.text}</span>
					{#if isWaitingFor(item, $myNames)}<span class="k-badge" title={$t('Waiting for {name}', { name: item.assignee ?? '' })}>{$t('Waiting · {name}', { name: item.assignee ?? '' })}</span>{:else if item.assignee}<span class="k-badge">{item.assignee}</span>{/if}
					{#if item.dueDate}<DueChip date={item.dueDate} {today} />{/if}
				</div>
			{/each}
			<QuickAdd placeholder={$t('Add a to-do (assign with “@Name”)…')} onAdd={(text) => {
				const at = text.match(/\s@([\w.-]+(?:\s[\w.-]+)?)$/);
				addActionItem({ text: at ? text.slice(0, at.index).trim() : text, assignee: at?.[1] ?? null, projectId: project!.id });
			}} />
		</div>

		<!-- Open questions -->
		<h2 class="k-section-title"><HelpCircle class="h-3.5 w-3.5" /> {$t('Open questions')} <span class="font-normal tabular-nums">{openQuestions.length}</span></h2>
		<div class="k-card p-1">
			{#each openQuestions as q (q.id)}
				<div class="k-row !items-start">
					<HelpCircle class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-text-faint)]" />
					<div class="min-w-0 flex-1">
						<p>{q.text}</p>
						{#if answering === q.id}
							<form class="mt-1.5 flex gap-1.5" onsubmit={(e) => { e.preventDefault(); saveAnswer(q.id); }}>
								<input class="k-input !h-8" bind:value={answerText} placeholder={$t('The answer…')} aria-label={$t('Answer')} />
								<button class="k-btn k-btn-primary">{$t('Save')}</button>
							</form>
						{/if}
						{#if q.memoryId}<a href="/memory/{q.memoryId}" class="text-xs text-[var(--color-text-faint)]">{$t('from {title}', { title: noteTitle(q.memoryId) ?? '' })}</a>{/if}
					</div>
					{#if answering !== q.id}
						<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => { answering = q.id; answerText = ''; }}>{$t('Answer')}</button>
					{/if}
				</div>
			{/each}
			<QuickAdd placeholder={$t('Add an open question…')} onAdd={(text) => addQuestion({ text, projectId: project!.id })} />
			{#if resolvedQuestions.length}
				<a href="/questions" class="block px-3 py-1.5 text-xs text-[var(--color-text-faint)]">{$t('{n} answered or dropped →', { n: resolvedQuestions.length })}</a>
			{/if}
		</div>

		<!-- Decisions -->
		<h2 class="k-section-title"><Gavel class="h-3.5 w-3.5" /> {$t('Decisions')} <span class="font-normal tabular-nums">{projectDecisions.length}</span></h2>
		<div class="k-card p-1">
			{#each projectDecisions as d (d.id)}
				<div class="k-row !items-start">
					<Check class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]" />
					<div class="min-w-0 flex-1">
						<p>{d.text}</p>
						<MetaLine class="text-xs text-[var(--color-text-faint)]">
							<span>{formatDay(d.decidedOn)}</span>
							{#if d.decidedBy.length}<span>{d.decidedBy.join(', ')}</span>{/if}
							{#if d.memoryId}<a href="/memory/{d.memoryId}">{noteTitle(d.memoryId)}</a>{/if}
						</MetaLine>
					</div>
				</div>
			{/each}
			<QuickAdd placeholder={$t('Log a decision…')} onAdd={(text) => addDecision({ text, projectId: project!.id })} />
		</div>

		<!-- Meetings -->
		<h2 class="k-section-title"><Users class="h-3.5 w-3.5" /> {$t('Meetings')}</h2>
		<div class="k-card p-1">
			{#each series as m (m.id)}
				<a href="/meetings/{m.id}" class="k-row">
					<CalendarClock class="h-4 w-4 shrink-0 text-[var(--color-text-faint)]" />
					<span class="min-w-0 flex-1 truncate">{m.name}</span>
					<span class="text-xs text-[var(--color-text-faint)]">{$t('{n} on the agenda', { n: m.agenda.filter((a) => !a.meetingId).length })}</span>
				</a>
			{/each}
			<a href="/meetings?project={project.id}" class="k-row text-[var(--color-text-muted)]"><Plus class="h-4 w-4" /> {$t('New recurring meeting')}</a>
		</div>

		<!-- Notes -->
		<h2 class="k-section-title"><NotebookText class="h-3.5 w-3.5" /> {$t('Notes')} <span class="font-normal tabular-nums">{notes.length}</span></h2>
		<div class="k-card p-1">
			{#each notes.slice(0, 30) as note (note.id)}
				<a href="/memory/{note.id}" class="k-row">
					<NoteIcon icon={note.icon} class="h-4 w-4 text-[var(--color-text-faint)]" />
					<span class="min-w-0 flex-1 truncate">{note.title || $t('Untitled')}</span>
					<span class="text-xs text-[var(--color-text-faint)]">{formatDay(note.updatedAt)}</span>
				</a>
			{/each}
			<button class="k-row w-full text-left text-[var(--color-text-muted)]" onclick={newNote}><Plus class="h-4 w-4" /> {$t('New note in this project')}</button>
			<p class="px-3 pb-2 text-xs text-[var(--color-text-faint)]">{$t('Add an existing note from its page: the project chip under the title.')}</p>
		</div>

		<div class="mt-10 border-t border-[var(--color-border)] pt-4">
			<button class="k-btn k-btn-ghost k-btn-sm !text-[var(--color-danger)]" onclick={remove}>
				<Trash2 class="h-3.5 w-3.5" /> {$t('Delete project')}
			</button>
			<span class="ml-2 text-xs text-[var(--color-text-faint)]">{$t('Its notes, to-dos, decisions and questions are kept.')}</span>
		</div>
	{/if}
</div>

<style>
	.project-title,
	.project-title:focus,
	.project-title:focus-visible {
		width: 100%;
		border: none !important;
		background: transparent;
		color: var(--color-text);
		font-size: 1.75rem;
		font-weight: 700;
		letter-spacing: -0.015em;
		outline: none !important;
		box-shadow: none !important;
	}

	.project-props {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem 1.25rem;
		margin: 0.75rem 0;
	}

	.project-props label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.project-props label :global(.k-input) {
		width: auto;
		min-width: 8rem;
	}

	.project-description {
		width: 100%;
		min-height: 2.75rem;
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		background: transparent;
		padding: 0.375rem 0.5rem;
		margin-left: -0.5rem;
		font-size: 0.9375rem;
		line-height: 1.5;
		color: var(--color-text);
	}

	.project-description:hover,
	.project-description:focus {
		border-color: var(--color-border);
		outline: none;
	}

</style>
