<script lang="ts">
	/**
	 * Crop an image: drag the frame or its handles, then Crop. Hands back
	 * the cut-out as a PNG blob (or null when cancelled). Opened from the
	 * editor's image tools (`$lib/editor/imageTools.ts`).
	 */
	import { onMount } from 'svelte';
	import { portal } from '$lib/actions/portal';
	import { t } from '$lib/i18n';

	let { src, onDone }: { src: string; onDone: (blob: Blob | null) => void } = $props();

	// The frame, as fractions of the image.
	let frame = $state({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
	let image = $state<HTMLImageElement>();
	let loaded = $state(false);
	let working = $state(false);
	let error = $state<string | null>(null);
	const MIN = 0.04;

	type Grip = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
	let drag: { grip: Grip; startX: number; startY: number; from: typeof frame } | null = null;

	function startDrag(e: PointerEvent, grip: Grip) {
		e.preventDefault();
		e.stopPropagation();
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { grip, startX: e.clientX, startY: e.clientY, from: { ...frame } };
	}

	function moveDrag(e: PointerEvent) {
		if (!drag || !image) return;
		const rect = image.getBoundingClientRect();
		const dx = (e.clientX - drag.startX) / rect.width;
		const dy = (e.clientY - drag.startY) / rect.height;
		const f = drag.from;
		let { x, y, w, h } = f;
		if (drag.grip === 'move') {
			x = Math.min(1 - w, Math.max(0, f.x + dx));
			y = Math.min(1 - h, Math.max(0, f.y + dy));
		} else {
			if (drag.grip.includes('w')) {
				x = Math.min(f.x + f.w - MIN, Math.max(0, f.x + dx));
				w = f.x + f.w - x;
			}
			if (drag.grip.includes('e')) w = Math.min(1 - f.x, Math.max(MIN, f.w + dx));
			if (drag.grip.includes('n')) {
				y = Math.min(f.y + f.h - MIN, Math.max(0, f.y + dy));
				h = f.y + f.h - y;
			}
			if (drag.grip.includes('s')) h = Math.min(1 - f.y, Math.max(MIN, f.h + dy));
		}
		frame = { x, y, w, h };
	}

	function endDrag() {
		drag = null;
	}

	// Arrow keys nudge the frame; with Shift they resize it.
	function nudge(e: KeyboardEvent) {
		const step = 0.01;
		const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
		if (!d) return;
		e.preventDefault();
		if (e.shiftKey) {
			frame = {
				...frame,
				w: Math.min(1 - frame.x, Math.max(MIN, frame.w + d[0])),
				h: Math.min(1 - frame.y, Math.max(MIN, frame.h + d[1]))
			};
		} else {
			frame = {
				...frame,
				x: Math.min(1 - frame.w, Math.max(0, frame.x + d[0])),
				y: Math.min(1 - frame.h, Math.max(0, frame.y + d[1]))
			};
		}
	}

	async function crop() {
		if (!image || working) return;
		working = true;
		error = null;
		try {
			const width = Math.max(1, Math.round(image.naturalWidth * frame.w));
			const height = Math.max(1, Math.round(image.naturalHeight * frame.h));
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('no canvas');
			ctx.drawImage(image, image.naturalWidth * frame.x, image.naturalHeight * frame.y, image.naturalWidth * frame.w, image.naturalHeight * frame.h, 0, 0, width, height);
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
			if (!blob) throw new Error('no image');
			onDone(blob);
		} catch {
			// A picture from another website can be shown but not read back.
			error = $t("This picture can't be cropped here. Save it and add it to the note as a file first.");
			working = false;
		}
	}

	let size = $derived(image && loaded ? `${Math.round(image.naturalWidth * frame.w)} × ${Math.round(image.naturalHeight * frame.h)}` : '');

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			onDone(null);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			crop();
		}
	}

	let frameEl = $state<HTMLElement>();
	onMount(() => frameEl?.focus());
</script>

<svelte:window onkeydowncapture={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div use:portal class="k-dialog-backdrop cropper-backdrop" onclick={() => onDone(null)} role="presentation">
	<div class="k-dialog cropper grid gap-3 p-4" role="dialog" aria-modal="true" aria-label={$t('Crop image')} tabindex="-1" onclick={(e) => e.stopPropagation()}>
		<div class="flex items-center gap-2">
			<h2 class="flex-1 text-base font-semibold text-[var(--color-text)]">{$t('Crop image')}</h2>
			<span class="text-xs text-[var(--color-text-faint)]">{size}</span>
		</div>
		<div class="stage">
			<div class="canvas">
				<img bind:this={image} {src} alt="" draggable="false" onload={() => (loaded = true)} />
				{#if loaded}
					<!-- What is cut away, dimmed: four bands around the frame -->
					<div class="shade" style="left:0;top:0;right:0;height:{frame.y * 100}%"></div>
					<div class="shade" style="left:0;bottom:0;right:0;height:{(1 - frame.y - frame.h) * 100}%"></div>
					<div class="shade" style="left:0;top:{frame.y * 100}%;width:{frame.x * 100}%;height:{frame.h * 100}%"></div>
					<div class="shade" style="right:0;top:{frame.y * 100}%;width:{(1 - frame.x - frame.w) * 100}%;height:{frame.h * 100}%"></div>
					<!-- The frame is the control: focusable, dragged, moved with the arrow keys. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
					<div
						bind:this={frameEl}
						class="frame"
						data-testid="crop-frame"
						style="left:{frame.x * 100}%;top:{frame.y * 100}%;width:{frame.w * 100}%;height:{frame.h * 100}%"
						role="group"
						aria-label={$t('Crop frame: arrow keys move it, Shift and arrow keys resize it')}
						tabindex="0"
						onkeydown={nudge}
						onpointerdown={(e) => startDrag(e, 'move')}
						onpointermove={moveDrag}
						onpointerup={endDrag}
						onpointercancel={endDrag}
					>
						{#each ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const as grip (grip)}
							<span
								class="grip grip-{grip}"
								data-grip={grip}
								onpointerdown={(e) => startDrag(e, grip)}
								onpointermove={moveDrag}
								onpointerup={endDrag}
								onpointercancel={endDrag}
							></span>
						{/each}
					</div>
				{/if}
			</div>
		</div>
		{#if error}<p class="text-xs text-[var(--color-danger)]" role="alert">{error}</p>{/if}
		<div class="flex items-center gap-2">
			<p class="min-w-0 flex-1 text-xs text-[var(--color-text-muted)]">{$t('Drag the frame or its edges. Undo in the note brings the whole picture back.')}</p>
			<button class="k-btn" onclick={() => onDone(null)}>{$t('Cancel')}</button>
			<button class="k-btn k-btn-primary" onclick={crop} disabled={!loaded || working}>{$t('Crop')}</button>
		</div>
	</div>
</div>

<style>
	.cropper-backdrop {
		z-index: 110;
		align-items: center;
		padding-top: 1rem;
	}

	.cropper {
		width: auto;
		max-width: min(94vw, 60rem);
		max-height: 94vh;
	}

	.stage {
		display: flex;
		justify-content: center;
	}

	.canvas {
		position: relative;
		display: inline-block;
		line-height: 0;
		touch-action: none;
		user-select: none;
	}

	.canvas img {
		display: block;
		max-width: min(88vw, 56rem);
		max-height: 68vh;
		border-radius: 0;
		margin: 0;
	}

	.shade {
		position: absolute;
		background: rgb(0 0 0 / 0.55);
		pointer-events: none;
	}

	.frame {
		position: absolute;
		box-sizing: border-box;
		border: 1.5px solid #fff;
		box-shadow: 0 0 0 1px rgb(0 0 0 / 0.5);
		cursor: move;
		touch-action: none;
	}

	.frame:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.grip {
		position: absolute;
		width: 1.25rem;
		height: 1.25rem;
		touch-action: none;
	}

	/* The visible square, smaller than what can be grabbed */
	.grip::after {
		content: '';
		position: absolute;
		inset: 0.3125rem;
		border: 1.5px solid rgb(0 0 0 / 0.6);
		border-radius: 2px;
		background: #fff;
	}

	.grip-n { top: -0.625rem; left: calc(50% - 0.625rem); cursor: ns-resize; }
	.grip-s { bottom: -0.625rem; left: calc(50% - 0.625rem); cursor: ns-resize; }
	.grip-e { right: -0.625rem; top: calc(50% - 0.625rem); cursor: ew-resize; }
	.grip-w { left: -0.625rem; top: calc(50% - 0.625rem); cursor: ew-resize; }
	.grip-ne { top: -0.625rem; right: -0.625rem; cursor: nesw-resize; }
	.grip-nw { top: -0.625rem; left: -0.625rem; cursor: nwse-resize; }
	.grip-se { bottom: -0.625rem; right: -0.625rem; cursor: nwse-resize; }
	.grip-sw { bottom: -0.625rem; left: -0.625rem; cursor: nesw-resize; }
</style>
