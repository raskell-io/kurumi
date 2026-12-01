<script lang="ts">
	/**
	 * The page of an organisation or a topic: what it is, how it relates
	 * to people, projects and other organisations, and the notes about
	 * it. The name comes from the notes; the record (description, site,
	 * relations) is made the first time something is written here.
	 */
	import { Building2, ExternalLink, Hash, NotebookText } from 'lucide-svelte';
	import Connections from '$lib/components/Connections.svelte';
	import NoteCard from '$lib/components/NoteCard.svelte';
	import { autogrow } from '$lib/actions/autogrow';
	import { currentVaultCaps, ensureEntity, entities, memoryObjects, updateEntity } from '$lib/db';
	import { t } from '$lib/i18n';

	let { type, name }: { type: 'organization' | 'topic'; name: string } = $props();

	const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
	let record = $derived($entities.find((e) => e.type === type && same(e.name, name)) ?? null);
	let field = $derived(type === 'organization' ? ('organizations' as const) : ('topics' as const));
	let notes = $derived($memoryObjects.filter((m) => (m[field] ?? []).some((n) => same(n, name))).sort((a, b) => b.updatedAt - a.updatedAt));
	// The name as the notes or the record write it, not as the address has it.
	let shown = $derived(record?.name ?? notes.flatMap((m) => m[field] ?? []).find((n) => same(n, name)) ?? name);

	const save = (patch: { description?: string; website?: string }) => updateEntity((record ?? ensureEntity(type, shown)).id, patch);
	const link = (site: string) => (/^https?:\/\//i.test(site) ? site : `https://${site}`);
</script>

<svelte:head><title>{shown} · Kurumi</title></svelte:head>

<div class="k-page" data-testid="entity-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<p class="eyebrow">
				{#if type === 'organization'}<Building2 class="h-3.5 w-3.5" />{:else}<Hash class="h-3.5 w-3.5" />{/if}
				<a href="/references?tab={field}">{type === 'organization' ? $t('Organizations') : $t('Topics')}</a>
			</p>
			<h1 class="k-page-title break-words">{shown}</h1>
			<p class="k-page-subtitle">{$t.n(notes.length, '{n} note about it', '{n} notes about it')}</p>
		</div>
	</header>

	{#if $currentVaultCaps.records}
		<section class="about">
			<textarea
				class="k-input"
				rows="2"
				use:autogrow
				value={record?.description ?? ''}
				placeholder={type === 'organization' ? $t('What is this organization to you? A customer, a supplier, where someone works …') : $t('What is this topic about?')}
				aria-label={$t('Description')}
				onchange={(e) => save({ description: e.currentTarget.value.trim() })}
				data-entity-description
			></textarea>
			{#if type === 'organization'}
				<div class="site">
					<input class="k-input" type="text" inputmode="url" value={record?.website ?? ''} placeholder={$t('Website')} aria-label={$t('Website')} onchange={(e) => save({ website: e.currentTarget.value.trim() })} />
					{#if record?.website}
						<a href={link(record.website)} target="_blank" rel="noopener noreferrer" class="k-icon-btn" aria-label={$t('Open the website')} title={$t('Open the website')}><ExternalLink class="h-4 w-4" /></a>
					{/if}
				</div>
			{/if}
		</section>

		<Connections {type} name={shown} />
	{/if}

	<h2 class="k-section-title"><NotebookText class="h-3.5 w-3.5" /> {$t('Notes')} <span class="font-normal tabular-nums">{notes.length}</span></h2>
	{#if notes.length > 0}
		<div class="note-list">
			{#each notes as memory (memory.id)}
				<NoteCard {memory} />
			{/each}
		</div>
	{:else}
		<p class="text-sm text-[var(--color-text-muted)]">{$t('No notes are about {name} yet.', { name: shown })}</p>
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

	.eyebrow a {
		color: inherit;
		text-decoration: none;
	}

	.eyebrow a:hover {
		color: var(--color-text);
	}

	.about {
		display: grid;
		gap: 0.375rem;
		margin-bottom: 1.5rem;
	}

	.site {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	.site .k-input {
		max-width: 22rem;
		height: 2rem;
	}

	.note-list {
		display: flex;
		flex-direction: column;
		margin: 0 -0.75rem;
	}
</style>
