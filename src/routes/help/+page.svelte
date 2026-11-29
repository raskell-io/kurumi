<script lang="ts">
	/**
	 * Guide: the first steps and the two-minute how-tos (`$lib/guide`), with
	 * links to the full guides in docs/. Opening it counts as nothing; it's
	 * simply always here (sidebar footer, ⌘K "Help").
	 */
	import { ArrowUpRight, ChevronRight, Compass } from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import FirstSteps from '$lib/components/FirstSteps.svelte';
	import { vaults, setCurrentVault } from '$lib/db';
	import { createExampleVault, EXAMPLE_VAULT_NAME } from '$lib/example-vault';
	import { GUIDES, manualUrl } from '$lib/guide';
	import { t } from '$lib/i18n';
	import { reportDialog } from '$lib/diagnostics';
	import { runGuideAction } from '$lib/guide-actions';

	const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
	// /help?guide=devices opens that one
	const opened = $page.url.searchParams.get('guide');

	function exploreExample() {
		const existing = $vaults.find((v) => v.name === EXAMPLE_VAULT_NAME);
		if (existing) {
			setCurrentVault(existing.id);
			goto('/');
		} else goto(`/memory/${createExampleVault()}`);
	}
</script>

<svelte:head><title>{$t('Guide')} · Kurumi</title></svelte:head>

<div class="k-page" data-testid="help-page">
	<header class="k-page-header">
		<div>
			<h1 class="k-page-title">{$t('Guide')}</h1>
			<p class="mt-1 text-sm text-[var(--color-text-muted)]">
				{$t('Kurumi is a place to put a thought down fast and find it again later. Start with the first steps; open a how-to when you want to know more.')}
			</p>
		</div>
	</header>

	<FirstSteps />

	<h2 class="mb-2 mt-8 text-sm font-semibold text-[var(--color-text)]">{$t('How do I…')}</h2>
	<div class="guides">
		{#each GUIDES as guide (guide.id)}
			<details open={guide.id === opened} data-guide={guide.id}>
				<summary>
					<ChevronRight class="chevron h-4 w-4 shrink-0" />
					<span class="min-w-0 flex-1">
						<span class="guide-title">{$t(guide.title)}</span>
						<span class="guide-summary">{$t(guide.summary)}</span>
					</span>
				</summary>
				<div class="guide-body">
					<ol>
						{#each guide.steps as step}<li>{$t(step, { mod })}</li>{/each}
					</ol>
					<div class="flex flex-wrap items-center gap-2">
						{#each guide.actions as item, i (item.action)}
							<button class="k-btn k-btn-sm {i === 0 ? 'k-btn-primary' : ''}" onclick={() => runGuideAction(item.action)}>{$t(item.label)}</button>
						{/each}
						<a class="k-btn k-btn-ghost k-btn-sm no-underline" href={manualUrl(guide.doc)} target="_blank" rel="noopener noreferrer">
							{$t('Full guide (in English)')} <ArrowUpRight class="h-3.5 w-3.5" />
						</a>
					</div>
				</div>
			</details>
		{/each}
	</div>

	<div class="mt-8 flex flex-wrap items-center gap-2 text-sm text-[var(--color-text-muted)]">
		<button class="k-btn" onclick={exploreExample}><Compass class="h-4 w-4" />{$t('Explore the example vault')}</button>
		<a class="k-btn k-btn-ghost no-underline" href="/settings/shortcuts">{$t('Keyboard shortcuts')}</a>
		<button class="k-btn k-btn-ghost" onclick={() => reportDialog.set(true)}>{$t('Report a problem')}</button>
		<a class="k-btn k-btn-ghost no-underline" href={manualUrl('troubleshooting.md')} target="_blank" rel="noopener noreferrer">
			{$t('Troubleshooting (in English)')} <ArrowUpRight class="h-3.5 w-3.5" />
		</a>
	</div>
</div>

<style>
	.guides {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	details + details {
		border-top: 1px solid var(--color-border);
	}

	summary {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		padding: 0.75rem 1rem;
		cursor: pointer;
		list-style: none;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	summary :global(.chevron) {
		color: var(--color-text-faint);
		transition: transform 120ms var(--ease-out);
	}

	details[open] summary :global(.chevron) {
		transform: rotate(90deg);
	}

	.guide-title {
		display: block;
		font-size: 0.9375rem;
		font-weight: 500;
		color: var(--color-text);
	}

	.guide-summary {
		display: block;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.guide-body {
		display: grid;
		gap: 0.875rem;
		padding: 0 1rem 1rem 2.625rem;
	}

	.guide-body ol {
		display: grid;
		gap: 0.375rem;
		margin: 0;
		padding-left: 1.125rem;
		list-style: decimal;
		font-size: 0.875rem;
		line-height: 1.5;
		color: var(--color-text);
	}

	.guide-body li::marker {
		color: var(--color-text-faint);
	}
</style>
