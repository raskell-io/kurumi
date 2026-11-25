<script lang="ts">
	import Graph from '$lib/components/Graph.svelte';
	import { memoryObjects, extractWikilinks, vaultLinkResolver, type MemoryObject } from '$lib/db';
	import { t } from '$lib/i18n';
	import { Link2 } from 'lucide-svelte';

	// Store subscription for Svelte 5 runes mode
	let memoriesData = $state<MemoryObject[]>([]);

	$effect(() => {
		const unsub = memoryObjects.subscribe((m) => {
			memoriesData = m;
		});
		return unsub;
	});

	// Count total links across all memories
	let linkCount = $derived.by(() => {
		const links = vaultLinkResolver(memoriesData);
		let count = 0;
		for (const memory of memoriesData) {
			const wikilinks = extractWikilinks(memory.bodyMarkdown);
			for (const link of wikilinks) {
				if (links.resolve(link)) {
					count++;
				}
			}
		}
		return count;
	});
</script>

<svelte:head>
	<title>{$t('Graph - Kurumi')}</title>
</svelte:head>

<div class="relative h-full bg-[var(--color-bg)]">
	{#if memoriesData.length === 0}
		<div class="k-empty h-full justify-center">
			<Link2 />
			<p class="k-empty-title">{$t('No notes yet')}</p>
			<p>{$t('Create notes and link them with [[wikilinks]] to see how they connect.')}</p>
		</div>
	{:else}
		<Graph />

		<!-- Floating title + stats (doesn't block canvas interaction) -->
		<div class="pointer-events-none absolute top-3 left-4 z-10 md:left-5">
			<h1 class="text-sm font-semibold text-[var(--color-text)]">{$t('Graph')}</h1>
			<p class="text-xs tabular-nums text-[var(--color-text-faint)]">
				{$t.n(memoriesData.length, '{n} note', '{n} notes')} · {$t.n(linkCount, '{n} link', '{n} links')}
			</p>
		</div>

		<div class="k-hints pointer-events-none absolute bottom-3 left-4 z-10 !mt-0 md:left-5">
			<span>{$t('Click a node to preview')}</span>
			<span><kbd class="k-kbd">/</kbd> {$t('search')}</span>
			<span>{$t('Scroll to zoom · drag to pan')}</span>
		</div>
	{/if}
</div>
