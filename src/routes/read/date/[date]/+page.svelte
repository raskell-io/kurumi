<script lang="ts">
	import { formatDayLong } from '$lib/dates/format';
	import { page } from '$app/stores';
	import { t } from '$lib/i18n';
	import { getMemoryObjectsByDate } from '$lib/db';
	import ReadNav from '$lib/components/ReadNav.svelte';
	import NoteCard from '$lib/components/NoteCard.svelte';
	import { Calendar } from 'lucide-svelte';

	let dateStr = $derived($page.params.date ?? '');
	let memories = $derived(getMemoryObjectsByDate(dateStr));

	let breadcrumbs = $derived([{ label: formatDate(dateStr), href: `/read/date/${dateStr}` }]);

	function formatDate(date: string): string {
		try {
			const d = new Date(date + 'T00:00:00');
			return formatDayLong(d);
		} catch {
			return date;
		}
	}

	function getRelativeDate(date: string): string {
		const today = new Date();
		today.setHours(0, 0, 0, 0);
		const d = new Date(date + 'T00:00:00');
		const diffDays = Math.floor((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

		if (diffDays === 0) return $t('Today');
		if (diffDays === 1) return $t('Tomorrow');
		if (diffDays === -1) return $t('Yesterday');
		if (diffDays > 1 && diffDays <= 7) return $t.n(diffDays, 'In {n} day', 'In {n} days');
		if (diffDays < -1 && diffDays >= -7) return $t.n(Math.abs(diffDays), '{n} day ago', '{n} days ago');
		return '';
	}
</script>

<svelte:head>
	<title>{formatDate(dateStr)} - Kurumi</title>
</svelte:head>

<ReadNav {breadcrumbs} />

<div class="k-page k-page-reading">
	<header class="k-page-header">
		<div class="min-w-0">
			<p class="eyebrow">
				<Calendar class="h-3.5 w-3.5 text-[var(--color-ref-date)]" />
				{$t('Date')}
				{#if getRelativeDate(dateStr)}
					<span aria-hidden="true">·</span>
					<span class="text-[var(--color-ref-date)]">{getRelativeDate(dateStr)}</span>
				{/if}
			</p>
			<h1 class="k-page-title">{formatDate(dateStr)}</h1>
			<p class="k-page-subtitle">
				{$t.n(memories.length, '{n} note referencing this date', '{n} notes referencing this date')}
			</p>
		</div>
	</header>

	{#if memories.length > 0}
		<div class="note-list">
			{#each memories as memory (memory.id)}
				<NoteCard {memory} />
			{/each}
		</div>
	{:else}
		<div class="k-empty">
			<Calendar />
			<p class="k-empty-title">{$t('Nothing on this date')}</p>
			<p>{$t('Reference it as //{date} in a note and it will show up here.', { date: dateStr })}</p>
			<a href="/read" class="k-btn mt-2">{$t('All notes')}</a>
		</div>
	{/if}
</div>

<style>
	.eyebrow {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		margin-bottom: 0.375rem;
		font-size: 0.75rem;
		font-weight: 500;
		color: var(--color-text-faint);
	}

	/* Bleed into the gutter so entry text aligns with the title */
	.note-list {
		display: flex;
		flex-direction: column;
		margin: 0 -0.75rem;
	}
</style>
