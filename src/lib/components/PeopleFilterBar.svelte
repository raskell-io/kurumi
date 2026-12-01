<script lang="ts">
	/**
	 * Finding someone in a long list: a search field, and facets for
	 * their company, whether they have a profile, and their place in the
	 * org chart. Used by References → People and the People page; the
	 * filtering itself is `filterPeople` in $lib/references.
	 */
	import { Search, X } from 'lucide-svelte';
	import { t } from '$lib/i18n';
	import { NO_COMPANY, NO_FILTER, companiesOf, isFiltered, type ListedPerson, type PeopleFilter } from '$lib/references';

	let { people, filter = $bindable(), shown, chart = false }: { people: ListedPerson[]; filter: PeopleFilter; shown: number; chart?: boolean } = $props();

	let companies = $derived(companiesOf(people));
	let withoutCompany = $derived(people.filter((p) => !p.person?.company?.trim()).length);
</script>

<div class="filter" data-testid="people-filter">
	<label class="search">
		<Search class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
		<input type="search" bind:value={filter.text} placeholder={$t('Search name, role, company …')} aria-label={$t('Search people')} data-filter-text />
	</label>
	{#if companies.length > 0}
		<select class="k-input" bind:value={filter.company} aria-label={$t('Company')} data-filter-company>
			<option value="">{$t('Every company')}</option>
			{#each companies as company (company.name)}
				<option value={company.name}>{company.name} ({company.people})</option>
			{/each}
			{#if withoutCompany > 0}<option value={NO_COMPANY}>{$t('No company')} ({withoutCompany})</option>{/if}
		</select>
	{/if}
	<select class="k-input" bind:value={filter.kind} aria-label={$t('Profile')} data-filter-kind>
		<option value="all">{$t('With or without a profile')}</option>
		<option value="saved">{$t('With a profile')}</option>
		<option value="mentioned">{$t('Only mentioned in notes')}</option>
	</select>
	{#if chart}
		<select class="k-input" bind:value={filter.chart} aria-label={$t('Org chart')} data-filter-chart>
			<option value="all">{$t('In the org chart or not')}</option>
			<option value="placed">{$t('In the org chart')}</option>
			<option value="unplaced">{$t('Not in the org chart')}</option>
		</select>
	{/if}
	<select class="k-input" bind:value={filter.sort} aria-label={$t('Sort')} data-filter-sort>
		<option value="notes">{$t('Most notes first')}</option>
		<option value="name">{$t('By name')}</option>
	</select>
	{#if isFiltered(filter)}
		<span class="count" data-filter-count>{$t('{shown} of {total}', { shown, total: people.length })}</span>
		<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => (filter = { ...NO_FILTER, sort: filter.sort })} data-filter-clear><X class="h-3.5 w-3.5" />{$t('Clear')}</button>
	{/if}
</div>

<style>
	.filter {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		margin-bottom: 0.75rem;
	}

	.search {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.375rem;
		min-width: 12rem;
		height: 2rem;
		padding: 0 0.625rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
	}

	.search:focus-within {
		border-color: var(--color-accent);
	}

	.search input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: 0;
		background: transparent;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.filter .k-input {
		width: auto;
		max-width: 14rem;
		height: 2rem;
		font-size: 0.8125rem;
	}

	.count {
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
	}
</style>
