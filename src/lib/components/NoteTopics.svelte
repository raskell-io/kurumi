<script lang="ts">
	// The topics (and organisations) a note is about, as chips: found when a
	// recording is processed, or added and removed here by hand.
	import { t } from '$lib/i18n';
	import { getAllExtractedTopics, setMemoryName, type MemoryObject } from '$lib/db';
	import { autofocus } from '$lib/actions/autofocus';
	import { Hash, Building2, X, Plus } from 'lucide-svelte';

	let { memory, adding = $bindable(false), editable = true }: { memory: MemoryObject; adding?: boolean; editable?: boolean } = $props();

	let value = $state('');
	let known = $derived(adding ? getAllExtractedTopics().map((x) => x.name).filter((n) => !(memory.topics ?? []).some((v) => v.toLowerCase() === n.toLowerCase())) : []);

	function add() {
		const name = value.trim().replace(/^#/, '');
		if (name) setMemoryName(memory.id, 'topics', name, true);
		value = '';
	}
</script>

{#each memory.topics ?? [] as topic (topic)}
	<span class="chip" data-topic={topic}>
		<Hash class="h-3 w-3" />
		<a href="/read/topic/{encodeURIComponent(topic)}">{topic}</a>
		{#if editable}
			<button onclick={() => setMemoryName(memory.id, 'topics', topic, false)} aria-label={$t('Remove topic {name}', { name: topic })} title={$t('Remove')}><X class="h-3 w-3" /></button>
		{/if}
	</span>
{/each}
{#each memory.organizations ?? [] as org (org)}
	<span class="chip" data-organization={org}>
		<Building2 class="h-3 w-3" />
		<span>{org}</span>
		{#if editable}
			<button onclick={() => setMemoryName(memory.id, 'organizations', org, false)} aria-label={$t('Remove organization {name}', { name: org })} title={$t('Remove')}><X class="h-3 w-3" /></button>
		{/if}
	</span>
{/each}
{#if adding && editable}
	<form class="chip adding" onsubmit={(e) => { e.preventDefault(); add(); }}>
		<Plus class="h-3 w-3" />
		<input
			bind:value
			use:autofocus
			list="note-topic-names"
			placeholder={$t('Topic')}
			aria-label={$t('Add a topic')}
			onkeydown={(e) => e.key === 'Escape' && (e.stopPropagation(), (adding = false))}
			onblur={() => { add(); adding = false; }}
		/>
		<datalist id="note-topic-names">
			{#each known as name (name)}<option value={name}></option>{/each}
		</datalist>
	</form>
{/if}

<style>
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.25rem 0.625rem;
		border-radius: 999px;
		background: var(--color-bg-secondary);
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.chip a {
		color: inherit;
		text-decoration: none;
	}

	.chip a:hover {
		color: var(--color-text);
	}

	.chip button {
		display: inline-flex;
		margin-right: -0.25rem;
		border-radius: 999px;
		opacity: 0.5;
	}

	.chip button:hover {
		opacity: 1;
	}

	.adding input {
		width: 8rem;
		border: 0;
		outline: 0;
		background: transparent;
		font: inherit;
		color: var(--color-text);
	}
</style>
