<script lang="ts">
	/**
	 * An exercise as it is printed: the regions of its exam's pages, drawn
	 * one under the other. See $lib/pdf and $lib/study/exercises.
	 */
	import type { ExercisePart } from '$lib/db/types';
	import { t } from '$lib/i18n';
	import { MissingFileError, drawRegion, pdfDocument } from '$lib/pdf';

	let { fileRef, parts }: { fileRef: string; parts: ExercisePart[] } = $props();

	let holder = $state<HTMLDivElement>();
	let problem = $state<'missing' | 'unreadable' | null>(null);
	let drawn = $state(false);

	$effect(() => {
		const el = holder;
		const ref = fileRef;
		const wanted = JSON.parse(JSON.stringify(parts)) as ExercisePart[];
		if (!el) return;
		let cancelled = false;
		problem = null;
		drawn = false;
		void (async () => {
			try {
				const doc = await pdfDocument(ref);
				const width = Math.max(320, el.clientWidth);
				const canvases: HTMLCanvasElement[] = [];
				for (const part of wanted) canvases.push(await drawRegion(doc, part, width));
				if (cancelled) return;
				el.replaceChildren(...canvases);
				drawn = true;
			} catch (err) {
				if (!cancelled) problem = err instanceof MissingFileError ? 'missing' : 'unreadable';
			}
		})();
		return () => {
			cancelled = true;
		};
	});
</script>

<div class="picture" data-exercise-picture data-drawn={drawn}>
	<div bind:this={holder} class="parts"></div>
	{#if problem === 'missing'}
		<p class="note">{$t('This file isn’t on this device yet. Sync to fetch it.')}</p>
	{:else if problem === 'unreadable'}
		<p class="note">{$t('Couldn’t open this PDF.')}</p>
	{:else if !drawn}
		<p class="note">{$t('Opening…')}</p>
	{/if}
</div>

<style>
	.picture {
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		/* A page is paper: white in either theme, so it reads as printed. */
		background: #fff;
	}

	.parts :global(canvas) {
		display: block;
	}

	.parts :global(canvas + canvas) {
		border-top: 1px dashed #c8c8c8;
	}

	.note {
		padding: 1.5rem 1rem;
		text-align: center;
		font-size: 0.875rem;
		color: #666;
	}
</style>
