<script lang="ts">
	/**
	 * Home page: says when these notes exist only in this browser, where
	 * clearing its data erases them (`$lib/storage-risk`).
	 */
	import { onMount } from 'svelte';
	import { ShieldAlert, X } from 'lucide-svelte';
	import { allMemoryObjects, vaults } from '$lib/db';
	import { EXAMPLE_VAULT_NAME } from '$lib/example-vault';
	import { t } from '$lib/i18n';
	import { storageInfo } from '$lib/pwa';
	import { lastBackupAt, storageRisk } from '$lib/storage-risk';
	import { isSyncConfigured } from '$lib/sync';
	import { isInstalled, isIOS, pairingApplied } from '$lib/sync/devices';

	const DISMISSED_KEY = 'kurumi-storage-notice-dismissed';

	let persisted = $state<boolean | null>(null);
	let dismissedAt = $state<number | null>(null);
	let ready = $state(false);

	onMount(async () => {
		try {
			const stored = Number(localStorage.getItem(DISMISSED_KEY));
			dismissedAt = stored > 0 ? stored : null;
		} catch {
			// No storage to ask: treat as never dismissed.
		}
		persisted = (await storageInfo()).persisted;
		ready = true;
	});

	let exampleIds = $derived(new Set($vaults.filter((v) => v.name === EXAMPLE_VAULT_NAME).map((v) => v.id)));
	let own = $derived($allMemoryObjects.filter((m) => !m.deletedAt && !exampleIds.has(m.vaultId)).length);
	let risk = $derived.by(() => {
		void $pairingApplied; // a device paired just now syncs from here on
		if (!ready) return 'none';
		return storageRisk({ notes: own, syncConfigured: isSyncConfigured(), installed: isInstalled(), persisted, dismissedAt, lastBackupAt: lastBackupAt(), now: Date.now() });
	});

	function dismiss() {
		dismissedAt = Date.now();
		try {
			localStorage.setItem(DISMISSED_KEY, String(dismissedAt));
		} catch {
			// It stays away for this visit at least.
		}
	}
</script>

{#if risk === 'only-copy'}
	<section class="storage-notice" aria-label={$t('Where your notes are kept')} data-testid="storage-notice">
		<ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
		<div class="min-w-0 flex-1">
			<p class="text-sm text-[var(--color-text)]">
				{$t.n(own, 'Your {n} note is kept only in this browser.', 'Your {n} notes are kept only in this browser.')}
			</p>
			<p class="mt-0.5 text-[0.8125rem] text-[var(--color-text-muted)]">
				{$t('Clearing the browser’s data erases them, and some browsers do that by themselves. A second copy takes two minutes.')}
			</p>
			<div class="mt-2 flex flex-wrap gap-2">
				<a class="k-btn k-btn-sm k-btn-primary no-underline" href="/settings/sync">{$t('Set up sync')}</a>
				<a class="k-btn k-btn-sm no-underline" href="/settings/data">{$t('Save a backup file')}</a>
				<a class="k-btn k-btn-sm k-btn-ghost no-underline" href="/help?guide=safe">
					{isIOS() ? $t('Add Kurumi to the Home Screen') : $t('Install Kurumi as an app')}
				</a>
			</div>
		</div>
		<button class="k-btn k-btn-ghost k-btn-sm" onclick={dismiss} aria-label={$t('Not now')} title={$t('Not now')}>
			<X class="h-4 w-4" />
		</button>
	</section>
{:else if risk === 'one-device'}
	<section class="storage-notice" aria-label={$t('Where your notes are kept')} data-testid="storage-notice" data-risk="one-device">
		<ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
		<div class="min-w-0 flex-1">
			<p class="text-sm text-[var(--color-text)]">
				{$t.n(own, 'Your {n} note is on this device only.', 'Your {n} notes are on this device only.')}
			</p>
			<p class="mt-0.5 text-[0.8125rem] text-[var(--color-text-muted)]">
				{$t('If the device is lost or breaks, they go with it. Sync keeps a second copy by itself; a backup file now and then is the least.')}
			</p>
			<div class="mt-2 flex flex-wrap gap-2">
				<a class="k-btn k-btn-sm k-btn-primary no-underline" href="/settings/sync">{$t('Set up sync')}</a>
				<a class="k-btn k-btn-sm no-underline" href="/settings/data">{$t('Save a backup file')}</a>
			</div>
		</div>
		<button class="k-btn k-btn-ghost k-btn-sm" onclick={dismiss} aria-label={$t('Not now')} title={$t('Not now')}>
			<X class="h-4 w-4" />
		</button>
	</section>
{/if}

<style>
	.storage-notice {
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		padding: 0.875rem 1rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-bg-secondary);
	}
</style>
