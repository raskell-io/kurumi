<script lang="ts">
	/**
	 * Report a problem: a few words from the person plus what Kurumi can
	 * tell about itself (`$lib/diagnostics`), to copy into a message or
	 * open as an issue. Nothing is sent from here.
	 */
	import { onMount } from 'svelte';
	import { Check, Copy, ExternalLink, X } from 'lucide-svelte';
	import { portal } from '$lib/actions/portal';
	import { collectReport, issueLink, reportDialog, reportText, type Report } from '$lib/diagnostics';
	import { t } from '$lib/i18n';

	let what = $state('');
	let report = $state<Report | null>(null);
	let copied = $state(false);
	let field = $state<HTMLTextAreaElement>();

	let text = $derived(report ? reportText(report, what) : '');
	// Shown under the person's own words: everything after the separator.
	let details = $derived(text.slice(text.indexOf('---') + 4));

	onMount(async () => {
		report = await collectReport();
		field?.focus();
	});

	const close = () => reportDialog.set(false);

	async function copy() {
		await navigator.clipboard.writeText(text);
		copied = true;
		setTimeout(() => (copied = false), 1800);
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		close();
	}
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div use:portal class="k-dialog-backdrop" onclick={close} role="presentation">
	<div class="k-dialog report grid gap-3 p-5" role="dialog" aria-modal="true" aria-label={$t('Report a problem')} tabindex="-1" onclick={(e) => e.stopPropagation()}>
		<header class="flex items-center gap-2">
			<h2 class="flex-1 text-base font-semibold text-[var(--color-text)]">{$t('Report a problem')}</h2>
			<button class="k-btn k-btn-ghost k-btn-sm" onclick={close} aria-label={$t('Close')}><X class="h-4 w-4" /></button>
		</header>
		<label class="grid gap-1.5">
			<span class="text-sm text-[var(--color-text-muted)]">{$t('What happened, and what did you expect? Any language is fine.')}</span>
			<textarea bind:this={field} bind:value={what} class="k-input" rows="4" placeholder={$t('I pressed … and then …')}></textarea>
		</label>
		<div class="grid gap-1.5">
			<span class="text-xs text-[var(--color-text-muted)]">
				{$t('This goes with it, so nobody has to ask. It contains no notes, titles, passwords or addresses of your storage.')}
			</span>
			<pre class="details" data-testid="report-details">{details}</pre>
		</div>
		<div class="flex flex-wrap items-center justify-end gap-2">
			<button class="k-btn" onclick={copy} disabled={!report}>
				{#if copied}<Check class="h-4 w-4" />{$t('Copied')}{:else}<Copy class="h-4 w-4" />{$t('Copy the report')}{/if}
			</button>
			<a class="k-btn k-btn-primary no-underline" href={issueLink(text)} target="_blank" rel="noopener noreferrer">
				<ExternalLink class="h-4 w-4" />
				{$t('Open an issue on GitHub')}
			</a>
		</div>
		<p class="text-xs text-[var(--color-text-faint)]">
			{$t('Copy it to send it to whoever gave you Kurumi, or open an issue (needs a GitHub account; issues are public).')}
		</p>
	</div>
</div>

<style>
	.report {
		max-width: 34rem;
	}

	.details {
		max-height: 11rem;
		margin: 0;
		overflow: auto;
		padding: 0.625rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
		font-size: 0.6875rem;
		line-height: 1.5;
		white-space: pre-wrap;
		word-break: break-word;
		color: var(--color-text-muted);
	}
</style>
