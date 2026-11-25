<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { meetingSeries, projects, memoryObjects, addMeetingSeries, todayIso, type MeetingCadence } from '$lib/db';
	import { CADENCE_LABELS, meetingsOf, nextMeetingDate } from '$lib/meetings';
	import { dueInfo } from '$lib/utils/due';
	import { formatDay } from '$lib/dates/format';
	import { autofocus } from '$lib/actions/autofocus';
	import MetaLine from '$lib/components/ui/MetaLine.svelte';
	import { t } from '$lib/i18n';
	import { CalendarClock, Plus, Users } from 'lucide-svelte';

	const today = todayIso();

	// New series form (project preselected when coming from a project page)
	let name = $state('');
	let people = $state('');
	let cadence = $state<MeetingCadence>('weekly');
	let projectId = $state($page.url.searchParams.get('project') ?? '');
	// The form opens from "New meeting"; it is simply there while there are
	// none yet, or when a project page sent us here to make one.
	let creating = $state(!!$page.url.searchParams.get('project'));
	let showForm = $derived(creating || $meetingSeries.length === 0);

	function create(e: SubmitEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		const series = addMeetingSeries({
			name,
			people: people.split(',').map((p) => p.trim()).filter(Boolean),
			cadence,
			projectId: projectId || null
		});
		goto(`/meetings/${series.id}`);
	}
</script>

<svelte:head>
	<title>{$t('Meetings')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('Meetings')}</h1>
			<p class="k-page-subtitle">{$t('Recurring 1:1s, stand-ups and syncs, each with a running agenda for next time.')}</p>
		</div>
		{#if !showForm}
			<button class="k-btn k-btn-primary shrink-0" onclick={() => (creating = true)}>
				<Plus class="h-4 w-4" />
				{$t('New meeting')}
			</button>
		{/if}
	</header>

	{#if showForm}
	<form class="k-card mb-5 grid gap-2 p-3" onsubmit={create}>
		<input class="k-input" bind:value={name} placeholder={$t('Meeting name, e.g. 1:1 with Sam')} aria-label={$t('Meeting name')} use:autofocus onkeydown={(e) => e.key === 'Escape' && $meetingSeries.length > 0 && (creating = false)} />
		<input class="k-input" bind:value={people} placeholder={$t('People, comma separated')} aria-label={$t('People')} />
		<div class="flex flex-wrap items-center gap-2">
			<select class="k-input !w-auto" bind:value={cadence} aria-label={$t('How often')}>
				{#each Object.entries(CADENCE_LABELS) as [value, label] (value)}<option {value}>{$t(label)}</option>{/each}
			</select>
			<select class="k-input !w-auto" bind:value={projectId} aria-label={$t('Project')}>
				<option value="">{$t('No project')}</option>
				{#each $projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
			<span class="ml-auto flex gap-1.5">
				{#if $meetingSeries.length > 0}
					<button type="button" class="k-btn k-btn-ghost" onclick={() => (creating = false)}>{$t('Cancel')}</button>
				{/if}
				<button class="k-btn k-btn-primary" disabled={!name.trim()}>{$t('Create')}</button>
			</span>
		</div>
	</form>
	{/if}

	{#if $meetingSeries.length === 0}
		<div class="k-empty">
			<CalendarClock />
			<p class="k-empty-title">{$t('No recurring meetings yet')}</p>
			<p>{$t('Create one above. Add things to discuss whenever they come up, then start the meeting from its page.')}</p>
		</div>
	{:else}
		<ul class="grid gap-2">
			{#each $meetingSeries as series (series.id)}
				{@const last = meetingsOf(series.id, $memoryObjects)[0]}
				{@const next = nextMeetingDate(series.cadence, last)}
				{@const due = next ? dueInfo(next, true, today) : null}
				{@const agenda = series.agenda.filter((a) => !a.meetingId).length}
				<li>
					<a href="/meetings/{series.id}" class="series-card k-card">
						<div class="flex items-center gap-2">
							<CalendarClock class="h-4 w-4 shrink-0 text-[var(--color-accent)]" />
							<span class="min-w-0 flex-1 truncate font-medium">{series.name}</span>
							{#if due}<span class="k-badge" class:k-badge-danger={due.tone === 'danger'} class:k-badge-warn={due.tone === 'warn'}>{$t('Next {when}', { when: due.label })}</span>{/if}
						</div>
						<MetaLine class="mt-1 text-xs text-[var(--color-text-muted)]">
							{#if series.people.length}<span><Users class="h-3 w-3" />{series.people.join(', ')}</span>{/if}
							<span>{$t(CADENCE_LABELS[series.cadence])}</span>
							<span>{$t('{n} on the agenda', { n: agenda })}</span>
							{#if last}<span>{$t('Last {when}', { when: formatDay(last.createdAt) })}</span>{/if}
						</MetaLine>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.series-card {
		display: block;
		padding: 0.75rem 1rem;
		font-size: 0.9375rem;
		color: var(--color-text);
		text-decoration: none;
	}

	.series-card:hover {
		border-color: var(--color-accent);
	}
</style>
