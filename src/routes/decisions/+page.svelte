<script lang="ts">
	import {
		decisions,
		projects,
		memoryObjects,
		addDecision,
		updateDecision,
		deleteRecord,
		restoreRecord,
		recordInProject,
		todayIso,
		type Decision
	} from '$lib/db';
	import { pushUndo } from '$lib/stores/undo';
	import { formatDay, formatMonth } from '$lib/dates/format';
	import { autofocus } from '$lib/actions/autofocus';
	import MetaLine from '$lib/components/ui/MetaLine.svelte';
	import { t } from '$lib/i18n';
	import { Gavel, Pencil, Plus, Trash2, Search } from 'lucide-svelte';

	// The decision log: what was decided, when, by whom, and where.
	let projectFilter = $state('');
	let query = $state('');

	let shown = $derived(
		$decisions.filter(
			(d) =>
				(!projectFilter || inFilteredProject(d)) &&
				(!query.trim() || `${d.text} ${d.rationale} ${d.decidedBy.join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()))
		)
	);
	// Grouped by month, newest first.
	let months = $derived.by(() => {
		const groups = new Map<string, Decision[]>();
		for (const d of shown) {
			const key = d.decidedOn.slice(0, 7);
			groups.set(key, [...(groups.get(key) ?? []), d]);
		}
		return [...groups.entries()].map(([key, items]) => ({
			label: formatMonth(`${key}-01`),
			items
		}));
	});

	function inFilteredProject(rec: { projectId: string | null; memoryId: string | null }) {
		const project = $projects.find((p) => p.id === projectFilter);
		return !!project && recordInProject(rec, project);
	}
	// Project shown on a row: its own, or the one of the note it came from.
	let projectOf = (rec: { projectId: string | null; memoryId: string | null }) =>
		rec.projectId ? $projects.find((p) => p.id === rec.projectId) : $projects.find((p) => recordInProject(rec, p));

	let noteTitle = (id: string | null) => (id ? $memoryObjects.find((m) => m.id === id)?.title || $t('Untitled') : undefined);

	// New decision form
	let text = $state('');
	let rationale = $state('');
	let decidedOn = $state(todayIso());
	let newProject = $state('');
	// The form opens from "New decision" (and is there while the log is empty).
	let creating = $state(false);
	let showForm = $derived(creating || $decisions.length === 0);

	function log(e: SubmitEvent) {
		e.preventDefault();
		if (!text.trim()) return;
		addDecision({ text, rationale: rationale.trim(), decidedOn, projectId: newProject || null });
		text = rationale = '';
		creating = false;
	}

	// Inline edit
	let editing = $state<string | null>(null);
	let editText = $state('');
	let editRationale = $state('');

	function startEdit(d: Decision) {
		editing = d.id;
		editText = d.text;
		editRationale = d.rationale;
	}

	function saveEdit(id: string) {
		if (editText.trim()) updateDecision(id, { text: editText.trim(), rationale: editRationale.trim() });
		editing = null;
	}

	function remove(d: Decision) {
		const snapshot = deleteRecord<Decision>('decisions', d.id);
		if (snapshot) pushUndo({ label: $t('Deleted decision'), undo: () => restoreRecord('decisions', snapshot) });
	}
</script>

<svelte:head>
	<title>{$t('Decisions')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('Decisions')}</h1>
			<p class="k-page-subtitle">{$t('What was decided, when and why. Meetings add theirs here automatically.')}</p>
		</div>
		{#if !showForm}
			<button class="k-btn k-btn-primary shrink-0" onclick={() => (creating = true)}>
				<Plus class="h-4 w-4" />
				{$t('New decision')}
			</button>
		{/if}
	</header>

	{#if showForm}
	<form class="k-card mb-5 grid gap-2 p-3" onsubmit={log}>
		<input class="k-input" bind:value={text} placeholder={$t('What was decided?')} aria-label={$t('Decision')} use:autofocus onkeydown={(e) => e.key === 'Escape' && $decisions.length > 0 && (creating = false)} />
		<input class="k-input" bind:value={rationale} placeholder={$t('Why? (optional)')} aria-label={$t('Rationale')} />
		<div class="flex flex-wrap items-center gap-2">
			<input type="date" class="k-input !w-auto" bind:value={decidedOn} aria-label={$t('Decided on')} />
			<select class="k-input !w-auto" bind:value={newProject} aria-label={$t('Project')}>
				<option value="">{$t('No project')}</option>
				{#each $projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
			<span class="ml-auto flex gap-1.5">
				{#if $decisions.length > 0}
					<button type="button" class="k-btn k-btn-ghost" onclick={() => (creating = false)}>{$t('Cancel')}</button>
				{/if}
				<button class="k-btn k-btn-primary" disabled={!text.trim()}>{$t('Log decision')}</button>
			</span>
		</div>
	</form>
	{/if}

	{#if $decisions.length > 0}
		<div class="mb-2 flex flex-wrap items-center gap-2">
			<label class="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-[var(--color-border)] px-2.5">
				<Search class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
				<input class="search" bind:value={query} placeholder={$t('Search decisions')} aria-label={$t('Search decisions')} />
			</label>
			{#if $projects.length}
				<select class="k-input !h-8 !w-auto !py-0" bind:value={projectFilter} aria-label={$t('Filter by project')}>
					<option value="">{$t('All projects')}</option>
					{#each $projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select>
			{/if}
		</div>
	{/if}

	{#each months as month (month.label)}
		<h2 class="k-section-title">{month.label}</h2>
		<ul>
			{#each month.items as d (d.id)}
				<li class="k-row group !items-start">
					<Gavel class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]" />
					<div class="min-w-0 flex-1">
						{#if editing === d.id}
							<form class="grid gap-1.5" onsubmit={(e) => { e.preventDefault(); saveEdit(d.id); }}>
								<input class="k-input !h-8" bind:value={editText} aria-label={$t('Decision')} />
								<input class="k-input !h-8" bind:value={editRationale} placeholder={$t('Why?')} aria-label={$t('Rationale')} />
								<div class="flex gap-1.5">
									<button class="k-btn k-btn-primary">{$t('Save')}</button>
									<button type="button" class="k-btn k-btn-ghost" onclick={() => (editing = null)}>{$t('Cancel')}</button>
								</div>
							</form>
						{:else}
							<p>{d.text}</p>
							{#if d.rationale}<p class="text-[0.8125rem] text-[var(--color-text-muted)]">{d.rationale}</p>{/if}
							<MetaLine class="mt-0.5 text-xs text-[var(--color-text-faint)]">
								<span>{formatDay(d.decidedOn)}</span>
								{#if d.decidedBy.length}<span>{d.decidedBy.join(', ')}</span>{/if}
								{#if projectOf(d)}<a href="/projects/{projectOf(d)!.id}">{projectOf(d)!.name}</a>{/if}
								{#if noteTitle(d.memoryId)}<a href="/memory/{d.memoryId}">{$t('from {title}', { title: noteTitle(d.memoryId) ?? '' })}</a>{/if}
							</MetaLine>
						{/if}
					</div>
					{#if editing !== d.id}
						<span class="row-actions flex gap-0.5">
							<button class="k-icon-btn" onclick={() => startEdit(d)} aria-label={$t('Edit decision')}><Pencil class="h-3.5 w-3.5" /></button>
							<button class="k-icon-btn danger" onclick={() => remove(d)} aria-label={$t('Delete decision')}><Trash2 class="h-3.5 w-3.5" /></button>
						</span>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		{#if $decisions.length === 0}
			<div class="k-empty">
				<Gavel />
				<p class="k-empty-title">{$t('No decisions yet')}</p>
				<p>{$t('Log one above, or record a meeting: its decisions land here.')}</p>
			</div>
		{:else}
			<div class="k-empty"><p class="k-empty-title">{$t('No matches')}</p></div>
		{/if}
	{/each}
</div>

<style>
	.search,
	.search:focus {
		min-width: 0;
		flex: 1;
		height: 2rem;
		border: none !important;
		background: transparent;
		font-size: 0.875rem;
		color: var(--color-text);
		outline: none !important;
		box-shadow: none !important;
	}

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
</style>
