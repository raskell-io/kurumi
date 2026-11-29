<script lang="ts">
	/**
	 * Settings → Sync: the devices that may sync with the Kurumi server,
	 * and removing one (a lost phone). Shows nothing for other sync methods
	 * or a server from before devices had tokens of their own.
	 */
	import { onMount } from 'svelte';
	import { Check, Copy, KeyRound, Laptop, Trash2 } from 'lucide-svelte';
	import { formatDay } from '$lib/dates/format';
	import { t } from '$lib/i18n';
	import { getSyncMethod, syncState } from '$lib/sync';
	import { deviceDialog, pairingApplied, recoveryLink, RECOVERY_NAME } from '$lib/sync/devices';
	import { listServerDevices, removeServerDevice, type ServerDevices } from '$lib/sync/server-devices';

	let known = $state<ServerDevices | null>(null);
	let confirming = $state<string | null>(null);
	let busy = $state(false);
	let failure = $state<string | null>(null);

	async function refresh() {
		known = getSyncMethod() === 'r2' ? await listServerDevices() : null;
	}
	onMount(refresh);
	// A device paired just now, this one newly paired, or the Add a device
	// dialog closed (another device may have joined meanwhile): look again.
	$effect(() => {
		if ($pairingApplied > 0) void refresh();
	});
	$effect(() => {
		if ($deviceDialog === null) void refresh();
	});
	// Set up by hand, or connected again: the list is there once a sync went through.
	$effect(() => {
		if ($syncState.lastSyncedAt) void refresh();
	});

	// A way back in for the day no device is left: a link kept somewhere safe,
	// or a key the owner set on the server itself.
	let recovery = $state<string | null>(null);
	let creating = $state(false);
	let copied = $state(false);
	const isRecovery = (name: string) => name === RECOVERY_NAME;
	let saved = $derived(known?.devices.find((d) => isRecovery(d.name)) ?? null);
	let realDevices = $derived(known?.devices.filter((d) => !isRecovery(d.name)).length ?? 0);
	// One device, nothing kept aside: losing it means a trip to the server's own settings.
	let exposed = $derived(!!known && !saved && !known.secret && !known.legacy && realDevices <= 1);

	async function createRecovery() {
		creating = true;
		failure = null;
		recovery = await recoveryLink();
		if (!recovery) failure = $t('The link could not be made. Try again when you are online.');
		creating = false;
		await refresh();
	}
	async function copyRecovery() {
		if (!recovery) return;
		try {
			await navigator.clipboard.writeText(recovery);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			// The field is selectable: copy by hand.
		}
	}

	async function remove(id: string) {
		busy = true;
		failure = null;
		const result = await removeServerDevice(id);
		if (!result.removed) {
			// The one refusal worth explaining: the last device that can sync.
			failure = result.error?.includes('last device') ? $t('This is the last device that can sync. Add another one first.') : $t('The device could not be removed. Try again when you are online.');
		}
		confirming = null;
		busy = false;
		await refresh();
	}
</script>

<!-- Back from another tab or app: the list may have changed on another device. -->
<svelte:window onfocus={() => void refresh()} />

{#if known && (known.devices.length > 0 || known.legacy)}
	<div class="set-block" data-testid="device-list">
		<div>
			<div class="set-row-label">{$t('Devices that sync')}</div>
			<p class="set-row-help">
				{$t('Each device has a key of its own. Remove one that is lost or no longer yours: it can no longer sync, and the others are untouched. Notes already on it stay on it.')}
			</p>
		</div>
		<ul class="devices">
			{#each known.devices as device (device.id)}
				<li>
					{#if isRecovery(device.name)}
						<KeyRound class="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
					{:else}
						<Laptop class="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
					{/if}
					<div class="min-w-0 flex-1">
						<div class="truncate text-sm text-[var(--color-text)]">
							{device.name === 'First device' ? $t('First device') : device.name === 'New device' ? $t('New device') : isRecovery(device.name) ? $t('Recovery link') : device.name}
							{#if device.current}<span class="k-badge k-badge-success ml-1">{$t('This device')}</span>{/if}
						</div>
						<div class="text-xs text-[var(--color-text-muted)]">{$t('Added {date}', { date: formatDay(device.addedAt) })}</div>
					</div>
					{#if confirming === device.id}
						<span class="text-xs text-[var(--color-text-muted)]">
							{device.current ? $t('This device will stop syncing. Remove it?') : $t('Remove it?')}
						</span>
						<button class="k-btn k-btn-sm k-btn-danger" onclick={() => remove(device.id)} disabled={busy}>{$t('Remove')}</button>
						<button class="k-btn k-btn-sm" onclick={() => (confirming = null)}>{$t('Cancel')}</button>
					{:else}
						<button class="k-icon-btn" onclick={() => (confirming = device.id)} title={$t('Remove this device')} aria-label={$t('Remove {name}', { name: device.name })}>
							<Trash2 class="h-3.5 w-3.5" />
						</button>
					{/if}
				</li>
			{/each}
			{#if known.legacy}
				<li>
					<Laptop class="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
					<div class="min-w-0 flex-1">
						<div class="text-sm text-[var(--color-text)]">
							{$t('Devices connected earlier')}
							{#if known.currentIsLegacy}<span class="k-badge k-badge-success ml-1">{$t('This device')}</span>{/if}
						</div>
						<div class="text-xs text-[var(--color-text-muted)]">
							{$t('They share one key, so they can only be removed together. Connect them again afterwards with Add a device.')}
						</div>
					</div>
					{#if confirming === 'legacy'}
						<span class="text-xs text-[var(--color-text-muted)]">
							{known.currentIsLegacy ? $t('This device will stop syncing too. Remove them?') : $t('Remove them?')}
						</span>
						<button class="k-btn k-btn-sm k-btn-danger" onclick={() => remove('legacy')} disabled={busy}>{$t('Remove')}</button>
						<button class="k-btn k-btn-sm" onclick={() => (confirming = null)}>{$t('Cancel')}</button>
					{:else}
						<button class="k-icon-btn" onclick={() => (confirming = 'legacy')} title={$t('Remove these devices')} aria-label={$t('Remove these devices')}>
							<Trash2 class="h-3.5 w-3.5" />
						</button>
					{/if}
				</li>
			{/if}
		</ul>
		{#if failure}<p class="text-sm text-[var(--color-danger)]" role="alert">{failure}</p>{/if}

		<div class="way-back" class:exposed data-testid="way-back-in">
			<div class="set-row-label">{$t('A way back in')}</div>
			<p class="set-row-help">
				{#if exposed}
					{$t('Only this device can let another one in. If it is lost or reset, your notes stay on the server but no device can reach them. A recovery link can: make one and keep it in a password manager.')}
				{:else if known.secret && !saved}
					{$t('This server has a key of its own (SYNC_TOKEN), which lets you back in from the server\'s page if every device is gone. A recovery link does the same without it.')}
				{:else}
					{$t('If every device is lost or reset, a recovery link connects a new one. Keep it in a password manager and treat it like a password.')}
				{/if}
			</p>
			{#if recovery}
				<div class="flex gap-1.5">
					<input class="k-input min-w-0 font-mono !text-xs" readonly value={recovery} aria-label={$t('Recovery link')} data-recovery-link onfocus={(e) => e.currentTarget.select()} />
					<button class="k-btn shrink-0" onclick={copyRecovery}>
						{#if copied}<Check class="h-4 w-4" />{$t('Copied')}{:else}<Copy class="h-4 w-4" />{$t('Copy')}{/if}
					</button>
				</div>
				<p class="set-row-help">{$t('Save it now: it is not shown again. If you use sync encryption, a new device also asks for your passphrase, which is not in the link.')}</p>
			{:else}
				<div>
					<button class="k-btn" class:k-btn-primary={exposed} onclick={createRecovery} disabled={creating} data-create-recovery>
						<KeyRound class="h-4 w-4" />
						{saved ? $t('Make a new recovery link') : $t('Make a recovery link')}
					</button>
				</div>
				{#if saved}<p class="set-row-help">{$t('You made one on {date}. Lost it? Remove it above and make a new one.', { date: formatDay(saved.addedAt) })}</p>{/if}
			{/if}
		</div>
	</div>
{/if}

<style>
	.devices {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.devices li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.625rem;
		padding: 0.5rem 0.75rem;
	}

	.way-back {
		display: grid;
		gap: 0.5rem;
	}

	.way-back.exposed {
		padding: 0.75rem;
		border: 1px solid color-mix(in srgb, var(--color-warn) 45%, var(--color-border));
		border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-warn) 7%, transparent);
	}

	.devices li + li {
		border-top: 1px solid var(--color-border);
	}
</style>
