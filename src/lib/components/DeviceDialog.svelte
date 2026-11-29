<script lang="ts">
	/**
	 * Two ends of pairing devices (`$lib/sync/pairing`, `devices`):
	 *
	 * - `add`, on a device that syncs: its setup as a QR code and a link.
	 * - `connect`, on the new device: scan that code with the camera or paste
	 *   the link, then the first sync, asking for the passphrase if the
	 *   synced copy is encrypted. Links opened from outside arrive here too
	 *   (`pendingPairing`).
	 *
	 * Scanning inside the app matters on iPhone and iPad: the Home Screen app
	 * keeps its own data, so a link opened in Safari sets up Safari, not it.
	 */
	import { manualUrl } from '$lib/guide';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { Camera, Check, Copy, Loader2, Share2, Smartphone, X } from 'lucide-svelte';
	import { portal } from '$lib/actions/portal';
	import { t } from '$lib/i18n';
	import { allMemoryObjects, syncEncrypted } from '$lib/db';
	import { drawQr, readQrFromVideo, type QrDrawing } from '$lib/qr';
	import { getSyncMethod } from '$lib/sync';
	import { enableEncryption, unlockSync } from '$lib/sync/crypto';
	import {
		appOrigin,
		connectDevice,
		firstSync,
		isInstalled,
		isIOS,
		linkForNewDevice,
		pairingNeedsConfirmation,
		pendingPairing,
		type ConnectResult
	} from '$lib/sync/devices';
	import { parsePairingInput, pairingTarget, type Pairing } from '$lib/sync/pairing';

	let { mode, onClose }: { mode: 'add' | 'connect'; onClose: () => void } = $props();

	// ------------------------------------------------------------ add

	// The layout remounts the dialog when the mode changes, so reading it once is right.
	// Made when the dialog opens: with a Kurumi server, a key of the new device's own.
	let link = $state<string | null>(null);
	let preparing = $state(untrack(() => mode) === 'add');
	const appAddress = appOrigin().replace(/^https?:\/\//, '');
	const localOnly = getSyncMethod() === 'local-fs';
	const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
	let qr = $state<QrDrawing | null>(null);
	let copied = $state(false);

	async function copyLink() {
		if (!link) return;
		await navigator.clipboard.writeText(link);
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}

	function shareLink() {
		if (link) navigator.share({ title: 'Kurumi sync', url: link }).catch(() => {});
	}

	// ------------------------------------------------------------ connect

	type Step = 'scan' | 'confirm' | 'connecting' | 'locked' | 'done' | 'failed';
	let step = $state<Step>('scan');
	let pairing = $state<Pairing | null>(null);
	let target = $derived(pairing ? pairingTarget(pairing) : '');
	let failure = $state<string | null>(null);
	let pasted = $state('');
	let pasteError = $state<string | null>(null);
	let passphrase = $state('');
	let passphraseError = $state<string | null>(null);
	let noteCount = $derived($allMemoryObjects.filter((m) => !m.deletedAt).length);

	// Camera
	let video = $state<HTMLVideoElement>();
	let camera = $state<'off' | 'starting' | 'on' | 'blocked' | 'missing'>('off');
	let scanHint = $state<string | null>(null);
	let stream: MediaStream | null = null;
	let scanTimer: ReturnType<typeof setTimeout> | null = null;
	let closed = false;
	const scratch = typeof document !== 'undefined' ? document.createElement('canvas') : null;

	async function startCamera() {
		if (!navigator.mediaDevices?.getUserMedia) {
			camera = 'missing';
			return;
		}
		camera = 'starting';
		try {
			stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
			if (closed || step !== 'scan' || !video) return stopCamera();
			video.srcObject = stream;
			await video.play();
			camera = 'on';
			scan();
		} catch {
			stopCamera();
			camera = 'blocked';
		}
	}

	function stopCamera() {
		if (scanTimer) clearTimeout(scanTimer);
		scanTimer = null;
		for (const track of stream?.getTracks() ?? []) track.stop();
		stream = null;
		if (camera === 'on' || camera === 'starting') camera = 'off';
	}

	function scan() {
		scanTimer = setTimeout(async () => {
			if (!stream || !video || !scratch) return;
			const text = await readQrFromVideo(video, scratch).catch(() => null);
			if (!stream) return;
			const found = text ? parsePairingInput(text) : null;
			if (found) return use(found);
			if (text) scanHint = $t("That code isn't from Kurumi. Scan the one under Add a device.");
			scan();
		}, 200);
	}

	function usePasted(e: Event) {
		e.preventDefault();
		const found = parsePairingInput(pasted);
		if (found) use(found);
		else pasteError = $t("That isn't a pairing link. Copy it again from the device that already syncs.");
	}

	function use(found: Pairing) {
		stopCamera();
		pairing = found;
		if (pairingNeedsConfirmation(found)) step = 'confirm';
		else connect();
	}

	async function connect() {
		if (!pairing) return;
		step = 'connecting';
		settle(await connectDevice(pairing));
	}

	function settle(result: ConnectResult) {
		if (result.success) step = 'done';
		else if (result.locked) {
			// Asked for the first time, or the passphrase just tried was wrong.
			passphraseError = step === 'locked' ? (result.error ?? null) : null;
			step = 'locked';
		} else {
			failure = result.error ?? $t('Sync failed');
			step = 'failed';
		}
	}

	let unlocking = $state(false);
	async function unlock(e: Event) {
		e.preventDefault();
		unlocking = true;
		passphraseError = null;
		try {
			// As in Settings → Sync: a device whose own copy isn't marked
			// encrypted yet turns it on, and adopts the synced copy's key.
			if ($syncEncrypted) unlockSync(passphrase);
			else await enableEncryption(passphrase);
			passphrase = '';
			settle(await firstSync());
		} catch (err) {
			passphraseError = err instanceof Error ? err.message : String(err);
		} finally {
			unlocking = false;
		}
	}

	function restart() {
		pairing = null;
		failure = null;
		pasted = '';
		step = 'scan';
	}

	function finish() {
		onClose();
		goto('/');
	}

	onMount(() => {
		if (mode === 'add') {
			void linkForNewDevice().then(async (made) => {
				link = made;
				preparing = false;
				if (made) qr = await drawQr(made);
			});
			return;
		}
		// A link opened from outside the app.
		const opened = $pendingPairing;
		pendingPairing.set(null);
		if (opened) use(opened);
		// On a phone the camera is the point; a laptop gets asked first.
		else if (window.matchMedia('(pointer: coarse)').matches) startCamera();
	});

	onDestroy(() => {
		closed = true;
		stopCamera();
	});

	function onKeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || step === 'connecting') return;
		e.preventDefault();
		onClose();
	}
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div use:portal class="k-dialog-backdrop" onclick={() => step !== 'connecting' && onClose()} role="presentation">
	<div
		class="k-dialog device-dialog grid gap-4 p-5"
		role="dialog"
		aria-modal="true"
		tabindex="-1"
		aria-label={mode === 'add' ? $t('Add a device') : $t('Connect to another device')}
		onclick={(e) => e.stopPropagation()}
	>
		<header class="flex items-center gap-2">
			<Smartphone class="h-4 w-4 text-[var(--color-text-muted)]" />
			<h2 class="flex-1 text-base font-semibold text-[var(--color-text)]">
				{mode === 'add' ? $t('Add a device') : $t('Connect to another device')}
			</h2>
			{#if step !== 'connecting'}
				<button class="k-btn k-btn-ghost k-btn-sm" onclick={onClose} aria-label={$t('Close')}><X class="h-4 w-4" /></button>
			{/if}
		</header>

		{#if mode === 'add'}
			{#if link}
				<div class="qr" aria-hidden="true">
					{#if qr}
						<!-- Always dark on white, with the quiet zone scanners need, whatever the theme. -->
						<svg viewBox="-4 -4 {qr.size + 8} {qr.size + 8}" shape-rendering="crispEdges" data-testid="pairing-qr">
							<rect x="-4" y="-4" width={qr.size + 8} height={qr.size + 8} fill="#fff" />
							<path d={qr.path} fill="#000" />
						</svg>
					{/if}
				</div>
				<ol class="steps">
					<li>{@html $t.html('On the other device, open <strong>{appAddress}</strong>. On a phone, add it to the Home Screen and open it from there.', { appAddress })}</li>
					<li>{@html $t.html('Choose <strong>Connect to another device</strong>: on the welcome screen, or in Settings → Sync.')}</li>
					<li>{$t('Scan this code.')}</li>
				</ol>
				{#if $syncEncrypted}
					<p class="text-xs text-[var(--color-text-muted)]">
						{$t("Your notes are encrypted: the other device will also ask for your sync passphrase. It isn't in the code.")}
					</p>
				{/if}
				<div class="grid gap-1.5">
					<p class="text-xs text-[var(--color-text-muted)]">
						{$t('Or send yourself the link and open it there. The code and the link work like a key to your notes: keep them to yourself.')}
					</p>
					<div class="flex gap-1.5">
						<input class="k-input !h-8 min-w-0 font-mono !text-xs" readonly value={link} aria-label={$t('Pairing link')} onfocus={(e) => e.currentTarget.select()} />
						<button class="k-btn k-btn-sm shrink-0" onclick={copyLink}>
							{#if copied}<Check class="h-3.5 w-3.5" />{$t('Copied')}{:else}<Copy class="h-3.5 w-3.5" />{$t('Copy')}{/if}
						</button>
						{#if canShare}
							<button class="k-btn k-btn-sm shrink-0" onclick={shareLink} aria-label={$t('Share link')}><Share2 class="h-3.5 w-3.5" /></button>
						{/if}
					</div>
				</div>
			{:else if preparing}
				<p class="flex items-center gap-2 text-sm text-[var(--color-text-muted)]" role="status"><Loader2 class="h-4 w-4 animate-spin" />{$t('Preparing a code for the new device…')}</p>
			{:else}
				<p class="text-sm text-[var(--color-text-muted)]">
					{#if localOnly}
						{@html $t.html("This device syncs with a folder on this computer, which a phone can't reach. To use Kurumi on your phone too, switch to the <strong>Kurumi server</strong> (free, about two minutes) or another online method; the folder can stay on as an extra copy.")}
					{:else}
						{@html $t.html("This device doesn't sync yet. Set that up first, then come back here for the code your other devices scan. The <strong>Kurumi server</strong> is the quickest: free, about two minutes.")}
					{/if}
				</p>
				<div class="flex justify-end">
					<a class="k-btn k-btn-primary" href="/settings/sync" onclick={onClose}>{$t('Set up sync')}</a>
				</div>
			{/if}
		{:else if step === 'scan'}
			<p class="text-sm text-[var(--color-text-muted)]">
				{@html $t.html('On a device that already syncs, open Settings → Sync → <strong>Add a device</strong>, and scan the code it shows.')}
			</p>
			<!-- svelte-ignore a11y_media_has_caption -->
			<div class="viewfinder" class:live={camera === 'on'}>
				<video bind:this={video} playsinline muted></video>
				{#if camera !== 'on'}
					<div class="viewfinder-idle">
						{#if camera === 'starting'}
							<Loader2 class="h-5 w-5 animate-spin" />
						{:else if camera === 'blocked'}
							<p>{$t("Kurumi can't use the camera. Allow it in the browser's site settings, or paste the link below.")}</p>
							<button class="k-btn k-btn-sm" onclick={startCamera}>{$t('Try again')}</button>
						{:else if camera === 'missing'}
							<p>{$t('No camera here. Paste the link below.')}</p>
						{:else}
							<button class="k-btn" onclick={startCamera}><Camera class="h-4 w-4" />{$t('Scan with the camera')}</button>
						{/if}
					</div>
				{/if}
			</div>
			{#if scanHint && camera === 'on'}
				<p class="text-xs text-[var(--color-text-muted)]" role="status">{scanHint}</p>
			{/if}
			<form class="grid gap-1.5" onsubmit={usePasted}>
				<label for="pairing-paste" class="text-xs text-[var(--color-text-muted)]">{$t('Or paste the link from that device')}</label>
				<div class="flex gap-1.5">
					<input
						id="pairing-paste"
						class="k-input min-w-0 font-mono !text-xs"
						bind:value={pasted}
						oninput={() => (pasteError = null)}
						placeholder="https://…/#/settings/sync?pair=…"
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
					/>
					<button class="k-btn k-btn-primary shrink-0" disabled={!pasted.trim()}>{$t('Connect')}</button>
				</div>
				{#if pasteError}<p class="text-xs text-[var(--color-danger)]" role="alert">{pasteError}</p>{/if}
			</form>
			<p class="text-xs text-[var(--color-text-muted)]">
				{@html $t.html('No device left that syncs? A recovery link works here too. Without one: <a href="{url}" target="_blank" rel="noopener noreferrer">how to get back in</a>.', { url: manualUrl('sync-server.md#no-device-left-that-syncs') })}
			</p>
		{:else if step === 'confirm'}
			<p class="text-sm text-[var(--color-text)]">{@html $t.html('Sync this device with <strong class="break-all">{target}</strong>?', { target })}</p>
			<p class="text-sm text-[var(--color-text-muted)]">
				{$t('The notes on this device are sent there and merged with what it holds. Only continue if this code or link came from your own device.')}
			</p>
			<div class="flex justify-end gap-2">
				<button class="k-btn" onclick={onClose}>{$t('Cancel')}</button>
				<button class="k-btn k-btn-primary" onclick={connect}>{$t('Sync with it')}</button>
			</div>
		{:else if step === 'connecting'}
			<p class="flex items-center gap-2 text-sm text-[var(--color-text-muted)]" role="status">
				<Loader2 class="h-4 w-4 shrink-0 animate-spin" />
				<span class="min-w-0 break-all">{$t('Fetching your notes from {target}…', { target })}</span>
			</p>
		{:else if step === 'locked'}
			<p class="text-sm text-[var(--color-text-muted)]">
				{$t('Your notes are encrypted. Enter the sync passphrase you chose on your other device.')}
			</p>
			<form class="grid gap-2" onsubmit={unlock}>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					class="k-input"
					type="password"
					bind:value={passphrase}
					placeholder={$t('Passphrase')}
					aria-label={$t('Sync passphrase')}
					autocomplete="current-password"
					autofocus
				/>
				{#if passphraseError}<p class="text-xs text-[var(--color-danger)]" role="alert">{passphraseError}</p>{/if}
				<div class="flex justify-end">
					<button class="k-btn k-btn-primary" disabled={unlocking || passphrase.length < 8}>
						{#if unlocking}<Loader2 class="h-4 w-4 animate-spin" />{/if}
						{$t('Unlock')}
					</button>
				</div>
			</form>
		{:else if step === 'done'}
			<p class="flex items-start gap-2 text-sm text-[var(--color-text)]" role="status">
				<span class="k-badge k-badge-success mt-0.5 shrink-0"><Check class="h-3 w-3" />{$t('Connected')}</span>
				<span class="min-w-0">
					{@html $t.html('This device now syncs with <span class="break-all">{target}</span>.', { target })}
					{$t.n(noteCount, '{n} note is here.', '{n} notes are here.')}
				</span>
			</p>
			<p class="text-sm text-[var(--color-text-muted)]">
				{$t('From now on Kurumi syncs by itself: when you open it, a moment after you write, and when you put it away.')}
			</p>
			{#if !isInstalled() && isIOS()}
				<p class="text-xs text-[var(--color-text-muted)]">
					{$t('On iPhone and iPad, Kurumi on the Home Screen keeps its own notes, apart from this browser. If you add it there (Share → Add to Home Screen), open it and connect it the same way.')}
				</p>
			{:else if !isInstalled()}
				<p class="text-xs text-[var(--color-text-muted)]">
					{$t("Tip: install Kurumi from the browser's menu (Install app / Add to Home Screen) to open it like any app.")}
				</p>
			{/if}
			<div class="flex justify-end">
				<button class="k-btn k-btn-primary" onclick={finish}>{$t('Open my notes')}</button>
			</div>
		{:else}
			<p class="text-sm text-[var(--color-danger)]" role="alert">{failure}</p>
			<p class="text-sm text-[var(--color-text-muted)]">
				{@html $t.html('This device is set up for <span class="break-all">{target}</span> and will try again by itself. If the code was an old one, scan a fresh one.', { target })}
			</p>
			<div class="flex justify-end gap-2">
				<button class="k-btn" onclick={restart}>{$t('Scan again')}</button>
				<button class="k-btn k-btn-primary" onclick={connect}>{$t('Try again')}</button>
			</div>
		{/if}
	</div>
</div>

<style>
	.device-dialog {
		max-width: 24rem;
	}

	.qr {
		width: min(100%, 15rem);
		aspect-ratio: 1;
		margin: 0 auto;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 0.5rem);
		background: #fff;
	}

	.qr svg {
		display: block;
		width: 100%;
		height: 100%;
	}

	.steps {
		display: grid;
		gap: 0.375rem;
		margin: 0;
		padding-left: 1.25rem;
		list-style: decimal;
		font-size: 0.875rem;
		color: var(--color-text-muted);
	}

	.steps :global(strong) {
		color: var(--color-text);
		font-weight: 500;
	}

	.viewfinder {
		position: relative;
		aspect-ratio: 4 / 3;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 0.5rem);
		background: var(--color-bg-secondary);
	}

	.viewfinder video {
		width: 100%;
		height: 100%;
		object-fit: cover;
		visibility: hidden;
	}

	.viewfinder.live video {
		visibility: visible;
	}

	.viewfinder-idle {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.625rem;
		padding: 1rem;
		text-align: center;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}
</style>
