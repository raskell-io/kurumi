<script lang="ts">
	import { Search } from 'lucide-svelte';
	import { matchesText } from '$lib/references';
	// Finding someone in a long list.
	let query = $state('');
	import { dialog } from '$lib/actions/overlay';
	import KeyHints from '$lib/components/ui/KeyHints.svelte';
	import { fadeOut } from '$lib/motion';
	import {
		people,
		mergePeople,
		restoreFromPeopleMergeSnapshot,
		proposePersonMerges,
		deletePerson,
		restorePerson,
		getMemoryObjectsByPerson,
		getAllPeople,
		addPerson,
		memoryObjects,
		type Person
	} from '$lib/db';
	import { pushUndo } from '$lib/stores/undo';
	import { goto } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { t } from '$lib/i18n';
	import { Users, GitMerge, ArrowRight, Trash2, X, UserPlus } from 'lucide-svelte';

	const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

	// Recompute proposals whenever people change.
	let proposals = $derived.by(() => {
		// Reference $people to subscribe.
		void $people;
		return proposePersonMerges();
	});

	// People @mentioned in notes (or extracted from recordings) who don't
	// have a saved entry yet. Shown below the saved list with a one-click
	// Save, so nobody you've written about is missing from this page.
	let unsaved = $derived.by(() => {
		void $memoryObjects;
		const saved = new Set($people.map((p) => p.name.toLowerCase()));
		return getAllPeople()
			.filter((p) => !saved.has(p.name.toLowerCase()))
			.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
	});

	function saveAll() {
		const names = unsaved.map((p) => p.name);
		const created = names.map((name) => addPerson(name));
		pushUndo({
			label: $t.n(created.length, 'Saved {n} person', 'Saved {n} people'),
			undo: () => created.forEach((person) => deletePerson(person.id))
		});
	}

	function savePerson(name: string) {
		const person = addPerson(name);
		pushUndo({ label: $t('Saved {name}', { name }), undo: () => deletePerson(person.id) });
	}

	let mergeSource = $state<Person | null>(null);
	let mergeTarget = $state<Person | null>(null);
	let confirmingMerge = $state(false);
	let mergeButton = $state<HTMLButtonElement | null>(null);

	async function startMerge(source: Person, target: Person) {
		mergeSource = source;
		mergeTarget = target;
		confirmingMerge = true;
		await tick();
		mergeButton?.focus();
	}

	function cancelMerge() {
		mergeSource = null;
		mergeTarget = null;
		confirmingMerge = false;
	}

	function confirmMerge() {
		if (!mergeSource || !mergeTarget) return;
		const sourceName = mergeSource.name;
		const targetName = mergeTarget.name;
		const snapshot = mergePeople(mergeSource.id, mergeTarget.id);
		if (snapshot) {
			pushUndo({
				label: $t('Merged {source} → {target}', { source: sourceName, target: targetName }),
				undo: () => restoreFromPeopleMergeSnapshot(snapshot)
			});
		}
		cancelMerge();
	}

	// Deleting is undoable (Cmd+Z / undo toast), so no confirm prompt.
	// References in notes are preserved as plain text.
	function handleDelete(person: Person) {
		const snapshot: Person = { ...person };
		deletePerson(person.id);
		pushUndo({
			label: $t('Deleted {name}', { name: person.name }),
			undo: () => restorePerson(snapshot)
		});
	}

	function refCount(person: Person): number {
		return getMemoryObjectsByPerson(person.name).length;
	}

	// Keyboard navigation: j/k moves focus, Enter jumps to the person
	// read filter, d deletes, Escape unfocuses. No rename here because
	// the people page doesn't have inline rename (people are edited
	// via the memory @mention flow).
	let focusIndex = $state(-1);

	$effect(() => {
		if (focusIndex < 0) return;
		document
			.querySelector(`[data-row-index="${focusIndex}"]`)
			?.scrollIntoView({ block: 'nearest' });
	});

	function handlePageKeydown(e: KeyboardEvent) {
		if (confirmingMerge) {
			if (e.key === 'Escape') {
				e.preventDefault();
				cancelMerge();
			}
			return;
		}
		const target = e.target as HTMLElement | null;
		if (!target) return;
		if (
			target.tagName === 'INPUT' ||
			target.tagName === 'TEXTAREA' ||
			target.isContentEditable
		) {
			return;
		}
		// Leave global shortcuts (Cmd+K, Cmd+D, ...) alone.
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if ($people.length === 0) return;

		switch (e.key) {
			case 'j':
			case 'ArrowDown':
				e.preventDefault();
				focusIndex = Math.min($people.length - 1, focusIndex < 0 ? 0 : focusIndex + 1);
				break;
			case 'k':
			case 'ArrowUp':
				e.preventDefault();
				focusIndex = Math.max(0, focusIndex < 0 ? 0 : focusIndex - 1);
				break;
			case 'Enter': {
				// A focused button/link handles its own Enter.
				if (target.tagName === 'BUTTON' || target.tagName === 'A') break;
				const person = $people[focusIndex];
				if (person) goto(`/people/${encodeURIComponent(person.name)}`);
				break;
			}
			case 'Delete':
			case 'd':
			case 'D': {
				e.preventDefault();
				const person = $people[focusIndex];
				if (person) {
					const lastIndex = $people.length - 2;
					handleDelete(person);
					focusIndex = Math.min(focusIndex, lastIndex);
				}
				break;
			}
			case 'Escape':
				if (focusIndex >= 0) focusIndex = -1;
				break;
		}
	}

	onMount(() => {
		window.addEventListener('keydown', handlePageKeydown);
		return () => window.removeEventListener('keydown', handlePageKeydown);
	});
</script>

<svelte:head>
	<title>{$t('People')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('People')}</h1>
			<p class="k-page-subtitle">
				{#if $people.length === 0}
					{$t.n(unsaved.length, '{n} person mentioned in your notes', '{n} people mentioned in your notes')}
				{:else if unsaved.length === 0}
					{$t.n($people.length, '{n} person', '{n} people')}
				{:else}
					{$t('{saved} saved · {more} more mentioned', { saved: $people.length, more: unsaved.length })}
				{/if}
			</p>
		</div>
		<a href="/people/chart" class="k-btn k-btn-sm shrink-0 no-underline" data-open-chart>{$t('Org chart')}</a>
		{#if $people.length > 0}
			<KeyHints>
				<span><kbd class="k-kbd">j</kbd> <kbd class="k-kbd">k</kbd> {$t('next, previous')}</span>
				<span><kbd class="k-kbd">↵</kbd> {$t('open')}</span>
				<span><kbd class="k-kbd">d</kbd> {$t('delete')}</span>
			</KeyHints>
		{/if}
	</header>

	{#if proposals.length > 0}
		<section class="mb-6">
			<h2 class="k-section-title !mt-0">
				<GitMerge class="h-3.5 w-3.5" />
				{$t('Possible duplicates')}
				<span class="k-badge">{proposals.length}</span>
			</h2>
			<ul class="merge-group">
				{#each proposals as { source, target } (source.id + target.id)}
					<li class="k-row">
						<span class="min-w-0 truncate">{source.name}</span>
						<ArrowRight class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
						<span class="min-w-0 flex-1 truncate font-medium">{target.name}</span>
						<button class="k-btn k-btn-primary k-btn-sm" onclick={() => startMerge(source, target)}>
							{$t('Merge')}
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if $people.length === 0 && unsaved.length === 0}
		<div class="k-empty">
			<Users />
			<p class="k-empty-title">{$t('No people yet')}</p>
			<p>{$t("Type @ and a name in any note — they'll appear here.")}</p>
		</div>
	{:else if $people.length > 0}
		{#if $people.length + unsaved.length > 7}
			<label class="people-search">
				<Search class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
				<input type="search" bind:value={query} placeholder={$t('Search name, role, company …')} aria-label={$t('Search people')} data-filter-text />
			</label>
		{/if}
		<section>
			{#if proposals.length > 0}
				<h2 class="k-section-title">{$t('All people')}</h2>
			{/if}
			<ul>
				{#each $people as person, i (person.id)}
					{@const refs = refCount(person)}
					<li class="k-row group" class:focused={focusIndex === i} data-row-index={i} hidden={!matchesText(query, person.name, person.title, person.company, person.email)}>
						<a href="/people/{encodeURIComponent(person.name)}" class="flex min-w-0 flex-1 items-baseline gap-2">
							<span class="truncate">{person.name}</span>
							{#if person.title || person.company}
								<span class="truncate text-xs text-[var(--color-text-faint)]">
									{person.title ?? ''}{person.title && person.company ? ' @ ' : ''}{person.company ?? ''}
								</span>
							{/if}
						</a>
						<span class="k-badge" title={$t.n(refs, '{n} reference', '{n} references')}>{refs}</span>
						<button
							class="k-icon-btn row-action hover:!text-[var(--color-danger)]"
							onclick={() => handleDelete(person)}
							aria-label={$t('Delete {name}', { name: person.name })}
							title={$t('Delete')}
						>
							<Trash2 class="h-4 w-4" />
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if unsaved.length > 0}
		<section>
			<h2 class="k-section-title" class:!mt-0={$people.length === 0 && proposals.length === 0}>
				<span class="flex-1">{$t('Mentioned in notes')}</span>
				{#if unsaved.length > 1}
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={saveAll}>{$t('Save all')}</button>
				{/if}
			</h2>
			<ul>
				{#each unsaved as mention (mention.name)}
					<li class="k-row group" hidden={!matchesText(query, mention.name)}>
						<a href="/people/{encodeURIComponent(mention.name)}" class="min-w-0 flex-1 truncate">
							{mention.name}
						</a>
						<span class="k-badge" title={$t.n(mention.count, '{n} mention', '{n} mentions')}>{mention.count}</span>
						<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => savePerson(mention.name)} title={$t('Save as a person to add details and merge duplicates')}>
							<UserPlus class="h-3.5 w-3.5" />
							{$t('Save')}
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>

{#if confirmingMerge && mergeSource && mergeTarget}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="k-dialog-backdrop" out:fadeOut|global onclick={cancelMerge}>
		<div
			class="k-dialog"
			use:dialog={{ onClose: cancelMerge }}
			role="dialog"
			aria-modal="true"
			aria-labelledby="merge-title"
			tabindex="-1"
			onclick={(e) => e.stopPropagation()}
		>
			<div class="flex items-center justify-between px-5 pt-4">
				<h3 id="merge-title" class="text-[0.9375rem] font-semibold text-[var(--color-text)]">{$t('Merge people')}</h3>
				<button class="k-icon-btn" onclick={cancelMerge} aria-label={$t('Close')}>
					<X class="h-4 w-4" />
				</button>
			</div>
			<div class="space-y-3 px-5 py-3 text-sm leading-relaxed text-[var(--color-text-muted)]">
				<div class="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-bg-secondary)] px-3 py-2.5 text-[var(--color-text)]">
					<span class="font-medium">{mergeSource.name}</span>
					<span class="k-badge">{$t('{n} refs', { n: refCount(mergeSource) })}</span>
					<ArrowRight class="h-3.5 w-3.5 text-[var(--color-text-faint)]" />
					<span class="font-medium">{mergeTarget.name}</span>
					<span class="k-badge">{$t('{n} refs', { n: refCount(mergeTarget) })}</span>
				</div>
				<p>
					{@html $t.html('Every <code>@{source}</code> mention becomes <code>@{target}</code> across notes, to-dos and participant lists, and the {source} entry is removed. You can undo this right after with {modKey}Z.', { source: mergeSource.name, target: mergeTarget.name, modKey })}
				</p>
			</div>
			<div class="flex justify-end gap-2 px-5 pt-1 pb-4">
				<button class="k-btn k-btn-ghost" onclick={cancelMerge}>{$t('Cancel')}</button>
				<button class="k-btn k-btn-primary" bind:this={mergeButton} onclick={confirmMerge}>
					<GitMerge class="h-4 w-4" />
					{$t('Merge')}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	/* Merge suggestions sit in one quiet tinted group above the list */
	.merge-group {
		padding: 0.25rem;
		border-radius: var(--radius-lg);
		background: var(--color-bg-secondary);
	}

	/* Row actions appear on hover/focus (always visible on touch) */
	/* The delete action shows over the row's end on hover, so counts sit at
	   the page's edge like the heading (always shown on touch). */
	li.k-row {
		position: relative;
	}

	.row-action {
		position: absolute;
		right: 0.375rem;
		background: color-mix(in srgb, var(--color-text) 6%, var(--color-bg));
		opacity: 0;
	}

	.k-row:hover .row-action,
	.k-row.focused .row-action,
	.row-action:focus-visible {
		opacity: 1;
	}

	@media (hover: none) {
		.row-action {
			position: static;
			opacity: 1;
		}
	}

	p :global(code) {
		padding: 0.0625rem 0.3125rem;
		border-radius: var(--radius-sm);
		background: var(--color-hover);
		font-family: var(--font-mono);
		font-size: 0.8125rem;
		color: var(--color-text);
	}

	.people-search {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		height: 2rem;
		margin-bottom: 0.75rem;
		padding: 0 0.625rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.people-search:focus-within {
		border-color: var(--color-accent);
	}

	.people-search input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: 0;
		background: transparent;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	li[hidden] {
		display: none;
	}
</style>
