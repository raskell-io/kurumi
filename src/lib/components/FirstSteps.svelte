<script lang="ts">
	/**
	 * The first-steps checklist (`$lib/guide`): six things worth doing once,
	 * each with a button that starts it, ticking themselves off as they're
	 * done. On the home page it can be put away; /help always shows it.
	 */
	import { Check, X } from 'lucide-svelte';
	import { allMemoryObjects, currentVaultId, vaults } from '$lib/db';
	import { EXAMPLE_VAULT_NAME } from '$lib/example-vault';
	import { FIRST_STEPS, completedSteps, dismissSteps, stepsDismissed, stepsMarked } from '$lib/guide';
	import { runGuideAction } from '$lib/guide-actions';
	import { t, msg } from '$lib/i18n';
	import { isSyncConfigured } from '$lib/sync';
	import { pairingApplied } from '$lib/sync/devices';

	const NEWCOMER_NOTES = 25;

	/** On the home page: can be dismissed, and goes away once everything is done. */
	let { dismissible = false }: { dismissible?: boolean } = $props();

	// The example vault's notes are Kurumi's, not the person's.
	let exampleIds = $derived(new Set($vaults.filter((v) => v.name === EXAMPLE_VAULT_NAME).map((v) => v.id)));
	let own = $derived($allMemoryObjects.filter((m) => !exampleIds.has(m.vaultId)));
	let done = $derived.by(() => {
		void $pairingApplied; // sync settings aren't reactive by themselves
		return completedSteps({
			notes: own,
			syncConfigured: isSyncConfigured(),
			marked: $stepsMarked
		});
	});
	// On a phone the other device is the computer, and the phone is the one that scans.
	const onPhone = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
	const steps = FIRST_STEPS.map((step) =>
		step.id === 'devices' && onPhone
			? {
					...step,
					title: msg('Use it on your computer too'),
					how: msg('Already use Kurumi there? Scan its code and your notes are here. If not, set up sync there first.'),
					action: 'connect-device' as const,
					actionLabel: msg('Connect')
				}
			: step
	);
	let next = $derived(FIRST_STEPS.find((s) => !done.has(s.id))?.id ?? null);
	let allDone = $derived(done.size === FIRST_STEPS.length);
	// On the home page it's for newcomers: not for someone with a vault full
	// of notes who never recorded a memo, and not over the example vault.
	let visible = $derived(
		!dismissible || (!$stepsDismissed && !allDone && own.length < NEWCOMER_NOTES && !exampleIds.has($currentVaultId))
	);
</script>

{#if visible}
	<section class="first-steps" aria-labelledby="first-steps-title" data-testid="first-steps">
		<header class="flex items-center gap-3">
			<div class="min-w-0 flex-1">
				<h2 id="first-steps-title" class="text-sm font-semibold text-[var(--color-text)]">
					{allDone ? $t('You know your way around') : $t('First steps')}
				</h2>
				<p class="text-xs text-[var(--color-text-muted)]">
					{$t('{done} of {total} done', { done: done.size, total: FIRST_STEPS.length })}{#if dismissible}{' · '}<a href="/help">{$t('See the guide')}</a>{/if}
				</p>
			</div>
			<div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax={FIRST_STEPS.length} aria-valuenow={done.size} aria-label={$t('First steps done')}>
				<span style="width: {(done.size / FIRST_STEPS.length) * 100}%"></span>
			</div>
			{#if dismissible}
				<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => dismissSteps()} aria-label={$t('Hide first steps')} title={$t('Hide (still in the Guide)')}>
					<X class="h-4 w-4" />
				</button>
			{/if}
		</header>
		<ol>
			{#each steps as step (step.id)}
				{@const isDone = done.has(step.id)}
				<li class:done={isDone} class:next={step.id === next} data-step={step.id} data-done={isDone}>
					<span class="tick" aria-hidden="true">{#if isDone}<Check class="h-3 w-3" />{/if}</span>
					<div class="min-w-0 flex-1">
						<div class="title">{$t(step.title)}<span class="sr-only">{isDone ? ` ${$t('(done)')}` : ''}</span></div>
						{#if !isDone}<p class="how">{$t(step.how)}</p>{/if}
					</div>
					{#if !isDone}
						<button class="k-btn k-btn-sm shrink-0 {step.id === next ? 'k-btn-primary' : ''}" onclick={() => runGuideAction(step.action)}>
							{$t(step.actionLabel)}
						</button>
					{/if}
				</li>
			{/each}
		</ol>
	</section>
{/if}

<style>
	.first-steps {
		display: grid;
		gap: 0.75rem;
		padding: 1rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-bg);
	}

	.meter {
		width: 4.5rem;
		height: 0.375rem;
		overflow: hidden;
		border-radius: 999px;
		background: var(--color-bg-secondary);
	}

	.meter span {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: var(--color-accent);
		transition: width 200ms var(--ease-out);
	}

	ol {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 0;
	}

	li + li {
		border-top: 1px solid var(--color-border);
	}

	.tick {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		width: 1.125rem;
		height: 1.125rem;
		border: 1.5px solid var(--color-border);
		border-radius: 999px;
		color: #fff;
	}

	li.next .tick {
		border-color: var(--color-accent);
	}

	li.done .tick {
		border-color: #40a02b;
		background: #40a02b;
	}

	.title {
		font-size: 0.875rem;
		font-weight: 500;
		color: var(--color-text);
	}

	li.done .title {
		font-weight: 400;
		color: var(--color-text-muted);
	}

	.how {
		margin-top: 0.125rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}
</style>
