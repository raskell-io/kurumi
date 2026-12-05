<script lang="ts">
	/**
	 * Dictating into a note (/transcribe): a small recorder over the
	 * editor that starts at once. Stopping turns what was said into text,
	 * with the speech-to-text set up in Settings (on the device, or a
	 * remote one), and hands it to the editor to put at the cursor. The
	 * recording itself isn't kept: for that there are voice memos.
	 */
	import { Loader2, X } from 'lucide-svelte';
	import VoiceRecorder from './VoiceRecorder.svelte';
	import { inferenceRouter, localModelStatus } from '$lib/inference';
	import { t } from '$lib/i18n';

	let { onText, onClose }: { onText: (text: string) => void; onClose: () => void } = $props();

	let phase = $state<'recording' | 'transcribing' | 'failed'>('recording');
	// The on-device model, while it is still coming in (the first time).
	let loading = $derived(Object.entries($localModelStatus).find(([key, status]) => key.startsWith('transcribe:') && status.state === 'loading')?.[1]);
	let problem = $state('');

	async function transcribe(result: { blob: Blob; mimeType: string }) {
		const provider = inferenceRouter.findProvider((cap) => cap.supportsTranscribe);
		if (!provider) {
			phase = 'failed';
			problem = $t('Speech to text isn’t set up yet. Turn it on in Settings → Local AI, or add a key under AI assistant.');
			return;
		}
		phase = 'transcribing';
		try {
			const done = await provider.transcribe({ audio: result.blob, mimeType: result.mimeType });
			const text = done.ok ? (done.value?.text ?? '').trim() : '';
			if (!done.ok) throw new Error(done.error || 'failed');
			if (text) onText(text);
			onClose();
		} catch (err) {
			phase = 'failed';
			problem = $t('That couldn’t be turned into text: {reason}', { reason: err instanceof Error ? err.message : String(err) });
		}
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && phase !== 'transcribing') {
			e.preventDefault();
			e.stopPropagation();
			onClose();
		}
	}
</script>

<svelte:window onkeydowncapture={onKeydown} />

<div class="dictation" role="dialog" aria-label={$t('Transcribe')} data-testid="inline-dictation" data-phase={phase}>
	<header>
		<span>{phase === 'transcribing' ? $t('Turning it into text…') : $t('Speak. Stop when you are done: the text goes where the cursor is.')}</span>
		{#if phase !== 'transcribing'}
			<button class="k-icon-btn" onclick={onClose} aria-label={$t('Close')} title={$t('Close (Esc)')}><X class="h-4 w-4" /></button>
		{/if}
	</header>
	{#if phase === 'recording'}
		<VoiceRecorder autoStart onComplete={transcribe} onCancel={onClose} />
	{:else if phase === 'transcribing'}
		<p class="busy">
			<Loader2 class="h-4 w-4 animate-spin" />
			{#if loading?.state === 'loading' && loading.phase !== 'preparing'}
				{$t('Downloading the speech model: {n}%', { n: Math.round(loading.progress) })}
			{:else if loading?.state === 'loading'}
				{$t('Setting the model up…')}
			{:else}
				{$t('This can take a moment on the device’s own model.')}
			{/if}
		</p>
		{#if loading?.state === 'loading' && loading.stalled}
			<p class="failed">{$t('Nothing has arrived for a while.')} <a href="/settings/local-ai" onclick={onClose}>{$t('Open settings')}</a></p>
		{/if}
	{:else}
		<p class="failed">{problem}</p>
		<div class="flex justify-end gap-2">
			<a href="/settings/local-ai" class="k-btn k-btn-sm no-underline" onclick={onClose}>{$t('Open settings')}</a>
			<button class="k-btn k-btn-primary k-btn-sm" onclick={() => (phase = 'recording')}>{$t('Try again')}</button>
		</div>
	{/if}
</div>

<style>
	.dictation {
		position: fixed;
		left: 50%;
		bottom: 1.5rem;
		z-index: 60;
		display: grid;
		gap: 0.625rem;
		width: min(28rem, calc(100vw - 2rem));
		padding: 0.75rem 0.875rem 0.875rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-bg);
		box-shadow: var(--shadow-lg, 0 12px 40px rgb(0 0 0 / 0.25));
		transform: translateX(-50%);
	}

	header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.busy,
	.failed {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.failed {
		color: var(--color-danger);
	}
</style>
