<script lang="ts">
	/**
	 * Settings → Sync: "Check sync" runs the sync step by step
	 * ($lib/sync/doctor) and shows which step fails and what to do, in
	 * place of one error for everything.
	 */
	import { Check, CircleDashed, Stethoscope, X } from 'lucide-svelte';
	import { t } from '$lib/i18n';
	import { checkSync, type CheckStep } from '$lib/sync/doctor';

	let steps = $state<CheckStep[] | null>(null);
	let running = $state(false);
	let failed = $derived(steps?.find((s) => s.status === 'fail') ?? null);

	async function run() {
		running = true;
		steps = [];
		try {
			steps = await checkSync((soFar) => (steps = soFar));
		} finally {
			running = false;
		}
	}
</script>

<div class="set-block" data-testid="sync-check">
	<div class="flex flex-wrap items-start gap-3">
		<div class="min-w-0 flex-1">
			<div class="set-row-label">{$t('Check sync')}</div>
			<p class="set-row-help">{$t('Something not arriving? This tries each part of the sync in turn and says which one fails.')}</p>
		</div>
		<button class="k-btn" onclick={run} disabled={running} data-check-sync>
			<Stethoscope class="h-4 w-4" />
			{running ? $t('Checking…') : steps ? $t('Check again') : $t('Check sync')}
		</button>
	</div>
	{#if steps && steps.length}
		<ol class="steps" aria-live="polite">
			{#each steps as step (step.id)}
				<li class={step.status} data-step={step.id} data-status={step.status}>
					<span class="mark" aria-hidden="true">
						{#if step.status === 'ok'}<Check class="h-3.5 w-3.5" />{:else if step.status === 'fail'}<X class="h-3.5 w-3.5" />{:else}<CircleDashed class="h-3.5 w-3.5" />{/if}
					</span>
					<div class="min-w-0 flex-1">
						<div class="what">
							{$t(step.label)}
							{#if step.status === 'skipped'}<span class="aside">{$t('not tried')}</span>{/if}
						</div>
						{#if step.note}<div class="note">{step.note}</div>{/if}
						{#if step.detail}<div class="detail">{$t('Technical detail: {detail}', { detail: step.detail })}</div>{/if}
					</div>
				</li>
			{/each}
		</ol>
		{#if !running}
			<p class="verdict" class:bad={!!failed} role="status" data-verdict={failed ? 'fail' : 'ok'}>
				{failed ? $t('Sync stops at: {step}', { step: $t(failed.label) }) : $t('Everything works. Your notes are in step.')}
			</p>
		{/if}
	{/if}
</div>

<style>
	.steps {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.steps li {
		display: flex;
		gap: 0.625rem;
		padding: 0.5rem 0.75rem;
		font-size: 0.875rem;
	}

	.steps li + li {
		border-top: 1px solid var(--color-border);
	}

	.mark {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.25rem;
		height: 1.25rem;
		margin-top: 0.0625rem;
		border-radius: 50%;
		color: var(--color-text-faint);
	}

	.ok .mark {
		color: var(--color-success);
		background: color-mix(in srgb, var(--color-success) 14%, transparent);
	}

	.fail .mark {
		color: var(--color-danger);
		background: color-mix(in srgb, var(--color-danger) 14%, transparent);
	}

	.what {
		color: var(--color-text);
	}

	.skipped .what {
		color: var(--color-text-faint);
	}

	.aside {
		margin-left: 0.375rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.note {
		margin-top: 0.125rem;
		color: var(--color-text-muted);
	}

	.fail .note {
		color: var(--color-danger);
	}

	.detail {
		margin-top: 0.125rem;
		font-family: var(--font-mono);
		font-size: 0.75rem;
		color: var(--color-text-faint);
		overflow-wrap: anywhere;
	}

	.verdict {
		font-size: 0.875rem;
		color: var(--color-success);
	}

	.verdict.bad {
		color: var(--color-danger);
	}
</style>
