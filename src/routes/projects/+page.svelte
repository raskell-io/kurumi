<script lang="ts">
	import {
		projects,
		memoryObjects,
		actionItems,
		questions,
		decisions,
		addProject,
		actionItemInProject,
		recordInProject,
		todayIso,
		type Project,
		type ProjectStatus
	} from '$lib/db';
	import { dueInfo } from '$lib/utils/due';
	import { autofocus } from '$lib/actions/autofocus';
	import MetaLine from '$lib/components/ui/MetaLine.svelte';
	import { goto } from '$app/navigation';
	import { t, msg } from '$lib/i18n';
	import { FolderKanban, Plus, Sparkles, X } from 'lucide-svelte';

	type Tab = 'active' | 'done' | 'archived';
	const TABS: { value: Tab; label: string; statuses: ProjectStatus[] }[] = [
		{ value: 'active', label: msg('Active'), statuses: ['active', 'paused'] },
		{ value: 'done', label: msg('Done'), statuses: ['done'] },
		{ value: 'archived', label: msg('Archived'), statuses: ['archived'] }
	];
	let tab = $state<Tab>('active');
	const today = todayIso();

	let shown = $derived($projects.filter((p) => TABS.find((tb) => tb.value === tab)!.statuses.includes(p.status)));
	let counts = $derived(
		Object.fromEntries(TABS.map((tb) => [tb.value, $projects.filter((p) => tb.statuses.includes(p.status)).length])) as Record<Tab, number>
	);

	const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

	function stats(project: Project) {
		return {
			todos: $actionItems.filter((a) => (a.status === 'open' || a.status === 'in_progress') && actionItemInProject(a, project)).length,
			notes: $memoryObjects.filter((m) => m.projects?.some((n) => sameName(n, project.name))).length,
			questions: $questions.filter((q) => q.status === 'open' && recordInProject(q, project)).length,
			decisions: $decisions.filter((d) => recordInProject(d, project)).length
		};
	}

	// Project names on notes (typed or found by meeting extraction) that
	// aren't projects yet: offered, never created automatically.
	const HIDDEN_KEY = 'kurumi-hidden-project-suggestions';
	let hidden = $state<string[]>(
		(() => {
			try {
				return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
			} catch {
				return [];
			}
		})()
	);
	let suggestions = $derived.by(() => {
		const counts = new Map<string, { name: string; count: number }>();
		for (const m of $memoryObjects) {
			for (const name of m.projects ?? []) {
				const key = name.trim().toLowerCase();
				if (!key || $projects.some((p) => sameName(p.name, name)) || hidden.includes(key)) continue;
				counts.set(key, { name: name.trim(), count: (counts.get(key)?.count ?? 0) + 1 });
			}
		}
		return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 8);
	});

	function hide(name: string) {
		hidden = [...hidden, name.trim().toLowerCase()];
		try {
			localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden));
		} catch {
			// Not persisted; fine.
		}
	}

	// "New project" opens a one-line form in place (there already while there are none).
	let creating = $state(false);
	let newName = $state('');
	let showForm = $derived(creating || $projects.length === 0);

	function create(name: string) {
		const existing = $projects.find((p) => sameName(p.name, name));
		goto(`/projects/${(existing ?? addProject(name)).id}`);
	}
</script>

<svelte:head>
	<title>{$t('Projects')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('Projects')}</h1>
			<p class="k-page-subtitle">{$t('Notes, to-dos, decisions, questions and meetings, per project.')}</p>
		</div>
		{#if !showForm}
			<button class="k-btn k-btn-primary shrink-0" onclick={() => (creating = true)}>
				<Plus class="h-4 w-4" />
				{$t('New project')}
			</button>
		{/if}
	</header>

	{#if showForm}
		<form
			class="k-card mb-4 flex flex-wrap items-center gap-2 p-3"
			onsubmit={(e) => {
				e.preventDefault();
				if (newName.trim()) create(newName.trim());
			}}
		>
			<input class="k-input min-w-48 flex-1" bind:value={newName} placeholder={$t('Project name')} aria-label={$t('New project name')} use:autofocus onkeydown={(e) => e.key === 'Escape' && $projects.length > 0 && (creating = false)} />
			{#if $projects.length > 0}
				<button type="button" class="k-btn k-btn-ghost" onclick={() => (creating = false)}>{$t('Cancel')}</button>
			{/if}
			<button class="k-btn k-btn-primary" disabled={!newName.trim()}>{$t('Create')}</button>
		</form>
	{/if}

	{#if $projects.length > 0}
		<div class="k-segmented mb-3" role="group" aria-label={$t('Project status')}>
			{#each TABS as tb (tb.value)}
				<button class="inline-flex items-center gap-1.5" aria-pressed={tab === tb.value} onclick={() => (tab = tb.value)}>
					{$t(tb.label)}
					<span class="text-xs tabular-nums text-[var(--color-text-faint)]">{counts[tb.value]}</span>
				</button>
			{/each}
		</div>
	{/if}

	{#if shown.length > 0}
		<ul class="grid gap-2">
			{#each shown as project (project.id)}
				{@const s = stats(project)}
				{@const due = project.dueDate ? dueInfo(project.dueDate, project.status === 'active', today) : null}
				<li>
					<a href="/projects/{project.id}" class="project-card k-card">
						<div class="flex items-center gap-2">
							<FolderKanban class="h-4 w-4 shrink-0 text-[var(--color-accent)]" />
							<span class="min-w-0 flex-1 truncate font-medium">{project.name}</span>
							{#if project.status === 'paused'}<span class="k-badge k-badge-warn">{$t('Paused')}</span>{/if}
							{#if due}
								<span class="k-badge" class:k-badge-danger={due.tone === 'danger'} class:k-badge-warn={due.tone === 'warn'}>{$t('Due {when}', { when: due.label })}</span>
							{/if}
						</div>
						<MetaLine class="mt-1 text-xs text-[var(--color-text-muted)]">
							{#if project.owner}<span>{project.owner}</span>{/if}
							<span>{$t.n(s.todos, '{n} open to-do', '{n} open to-dos')}</span>
							<span>{$t.n(s.notes, '{n} note', '{n} notes')}</span>
							{#if s.questions}<span>{$t.n(s.questions, '{n} open question', '{n} open questions')}</span>{/if}
							{#if s.decisions}<span>{$t.n(s.decisions, '{n} decision', '{n} decisions')}</span>{/if}
						</MetaLine>
					</a>
				</li>
			{/each}
		</ul>
	{:else if $projects.length > 0}
		<div class="k-empty"><FolderKanban /><p class="k-empty-title">{$t('Nothing here')}</p></div>
	{:else}
		<div class="k-empty">
			<FolderKanban />
			<p class="k-empty-title">{$t('No projects yet')}</p>
			<p>{$t('Name one above, or start from a name your notes already use.')}</p>
		</div>
	{/if}

	{#if suggestions.length > 0}
		<h2 class="k-section-title"><Sparkles class="h-3.5 w-3.5" /> {$t('From your notes')}</h2>
		<ul class="grid gap-1">
			{#each suggestions as s (s.name)}
				<li class="k-row">
					<span class="min-w-0 flex-1 truncate">{s.name}</span>
					<span class="shrink-0 text-xs text-[var(--color-text-faint)]">{$t.n(s.count, '{n} note', '{n} notes')}</span>
					<button class="k-btn k-btn-sm" onclick={() => create(s.name)}>{$t('Make project')}</button>
					<button class="k-icon-btn" onclick={() => hide(s.name)} title={$t("Don't suggest")} aria-label={$t("Don't suggest {name}", { name: s.name })}>
						<X class="h-3.5 w-3.5" />
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.project-card {
		display: block;
		padding: 0.75rem 1rem;
		font-size: 0.9375rem;
		color: var(--color-text);
		text-decoration: none;
		transition: border-color var(--motion-fast) var(--ease-enter);
	}

	.project-card:hover {
		border-color: var(--color-accent);
	}
</style>
