<script lang="ts">
	/**
	 * Settings → Data: the snapshots kept on this device (`$lib/db/snapshots`)
	 * and bringing back what one of them has and the vault no longer does.
	 */
	import { onMount } from 'svelte';
	import { RotateCcw, Trash2, Camera } from 'lucide-svelte';
	import { formatDayTime } from '$lib/dates/format';
	import { deleteSnapshot, listSnapshots, restoreFromSnapshot, takeSnapshot, type Snapshot } from '$lib/db/snapshots';
	import { t } from '$lib/i18n';

	let snapshots = $state<Snapshot[]>([]);
	let busy = $state<string | null>(null);
	let result = $state<string | null>(null);
	let failure = $state<string | null>(null);
	let confirming = $state<string | null>(null);

	const megabytes = (bytes: number) => (bytes < 1024 * 1024 ? '< 1 MB' : `${(bytes / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`);

	async function refresh() {
		snapshots = await listSnapshots();
	}
	onMount(refresh);

	async function snapshotNow() {
		busy = 'new';
		result = failure = null;
		try {
			const taken = await takeSnapshot('manual');
			result = taken ? $t('Snapshot taken.') : $t('There are no notes to take a snapshot of yet.');
			await refresh();
		} catch (err) {
			failure = err instanceof Error ? err.message : String(err);
		} finally {
			busy = null;
		}
	}

	async function restore(snapshot: Snapshot) {
		busy = snapshot.id;
		confirming = null;
		result = failure = null;
		try {
			const back = await restoreFromSnapshot(snapshot.id);
			if (back.notes + back.other === 0) result = $t('Nothing was missing: everything in that snapshot is still here.');
			else if (back.notes === 0) result = $t('Brought back what was missing. No notes were among it.');
			else result = $t.n(back.notes, 'Brought back {n} note.', 'Brought back {n} notes.');
		} catch (err) {
			failure = err instanceof Error ? err.message : String(err);
		} finally {
			busy = null;
		}
	}

	// Deleting a copy can't be undone, so it asks first, like bringing one back does.
	let removing = $state<string | null>(null);
	async function remove(snapshot: Snapshot) {
		removing = null;
		busy = snapshot.id;
		await deleteSnapshot(snapshot.id);
		await refresh();
		busy = null;
	}
</script>

<div class="set-block" data-testid="snapshots">
	<div class="flex items-start gap-3">
		<div class="min-w-0 flex-1">
			<div class="set-row-label">{$t('Snapshots')}</div>
			<p class="set-row-help">
				{$t('Kurumi keeps a copy of everything once a day, for a week, on this device. If notes go missing, bring them back from here. Nothing you have now is changed.')}
			</p>
			<p class="set-row-help">
				{$t('Snapshots live in this browser like your notes do. They do not protect against losing the device or clearing its data: for that, use sync or a backup.')}
			</p>
		</div>
		<button class="k-btn shrink-0" onclick={snapshotNow} disabled={busy !== null}>
			<Camera class="h-4 w-4" />
			{$t('Take one now')}
		</button>
	</div>

	{#if snapshots.length === 0}
		<p class="set-row-help">{$t('No snapshots yet. The first one is taken shortly after Kurumi opens, once there are notes.')}</p>
	{:else}
		<ul class="snapshots">
			{#each snapshots as snapshot (snapshot.id)}
				<li>
					<div class="min-w-0 flex-1">
						<div class="text-sm text-[var(--color-text)]">{formatDayTime(snapshot.at)}</div>
						<div class="text-xs text-[var(--color-text-muted)]">
							{$t.n(snapshot.notes, '{n} note', '{n} notes')} · {megabytes(snapshot.bytes)} ·
							{#if snapshot.kind === 'daily'}{$t('daily')}{:else if snapshot.kind === 'manual'}{$t('taken by you')}{:else}{$t('before connecting a device')}{/if}
						</div>
					</div>
					{#if removing === snapshot.id}
						<span class="text-xs text-[var(--color-text-muted)]">{$t('Delete this copy? It can\'t be brought back.')}</span>
						<button class="k-btn k-btn-sm k-btn-danger" onclick={() => remove(snapshot)}>{$t('Delete')}</button>
						<button class="k-btn k-btn-sm" onclick={() => (removing = null)}>{$t('Cancel')}</button>
					{:else if confirming === snapshot.id}
						<span class="text-xs text-[var(--color-text-muted)]">{$t('Bring back what is missing since then?')}</span>
						<button class="k-btn k-btn-sm k-btn-primary" onclick={() => restore(snapshot)}>{$t('Bring back')}</button>
						<button class="k-btn k-btn-sm" onclick={() => (confirming = null)}>{$t('Cancel')}</button>
					{:else}
						<button class="k-btn k-btn-sm" onclick={() => (confirming = snapshot.id)} disabled={busy !== null}>
							<RotateCcw class="h-3.5 w-3.5" />
							{$t('Bring back missing notes')}
						</button>
						<button class="k-icon-btn" onclick={() => (removing = snapshot.id)} disabled={busy !== null} title={$t('Delete this snapshot')} aria-label={$t('Delete this snapshot')}>
							<Trash2 class="h-3.5 w-3.5" />
						</button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if result}<p class="text-sm text-[var(--color-text)]" role="status">{result}</p>{/if}
	{#if failure}<p class="text-sm text-[var(--color-danger)]" role="alert">{failure}</p>{/if}
</div>

<style>
	.snapshots {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.snapshots li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding: 0.5rem 0.75rem;
	}

	.snapshots li + li {
		border-top: 1px solid var(--color-border);
	}
</style>
