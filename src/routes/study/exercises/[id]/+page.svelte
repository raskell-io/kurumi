<script lang="ts">
	/**
	 * One practice exam: its pages, with the exercises marked on them.
	 * Drag over a page to mark one, pull a mark's upper or lower edge to
	 * fit it, pick one to name it, say what type it is and add a photo of
	 * its solution. See $lib/study/exercises.
	 */
	import { page } from '$app/stores';
	import { Camera, Check, CopyPlus, ScanSearch, SquareDashedMousePointer, Trash2 } from 'lucide-svelte';
	import { addExercise, deleteExercise, exams, exercises, restoreExercise, updateExercise } from '$lib/db';
	import type { Exercise, ExercisePart } from '$lib/db/types';
	import { t } from '$lib/i18n';
	import { MissingFileError, drawRegion, pdfDocument, pdfLines } from '$lib/pdf';
	import { showNotice } from '$lib/stores/notice';
	import { pushUndo } from '$lib/stores/undo';
	import { attachSolution } from '$lib/study/exams';
	import { proposeExercises } from '$lib/study/exercises';

	let exam = $derived($exams.find((e) => e.id === $page.params.id) ?? null);
	let own = $derived(exam ? $exercises.filter((e) => e.examId === exam.id) : []);
	let knownTypes = $derived([...new Set($exercises.map((e) => e.type).filter(Boolean))].sort((a, b) => a.localeCompare(b)));

	let sizes = $state<{ width: number; height: number }[]>([]);
	let problem = $state<'missing' | 'unreadable' | null>(null);
	let loadedFor: string | null = null;

	$effect(() => {
		const ref = exam?.ref;
		if (!ref || ref === loadedFor) return;
		loadedFor = ref;
		sizes = [];
		problem = null;
		void (async () => {
			try {
				const doc = await pdfDocument(ref);
				const all: { width: number; height: number }[] = [];
				for (let n = 1; n <= doc.numPages; n++) {
					const v = (await doc.getPage(n)).getViewport({ scale: 1 });
					all.push({ width: v.width, height: v.height });
				}
				if (loadedFor === ref) sizes = all;
			} catch (err) {
				problem = err instanceof MissingFileError ? 'missing' : 'unreadable';
			}
		})();
	});

	/** Draw a page when it comes near the screen. */
	function drawWhenSeen(el: HTMLElement, n: number) {
		let done = false;
		const io = new IntersectionObserver(
			(entries) => {
				if (done || !exam || !entries.some((e) => e.isIntersecting)) return;
				done = true;
				void pdfDocument(exam.ref)
					.then((doc) => drawRegion(doc, { page: n, rect: [0, 0, 1, 1] }, el.clientWidth))
					.then((canvas) => el.prepend(canvas))
					.catch(() => (done = false));
			},
			{ rootMargin: '800px 0px' }
		);
		io.observe(el);
		return { destroy: () => io.disconnect() };
	}

	// ------------------------------------------------------------ marking

	// With a mouse, dragging always marks. A finger scrolls, so marking is switched on for it.
	let marking = $state(typeof window !== 'undefined' && !window.matchMedia('(pointer: coarse)').matches);
	let selectedId = $state<string | null>(null);
	let selected = $derived(own.find((e) => e.id === selectedId) ?? null);
	/** The next mark is one more part of the selected exercise (it goes on over the page). */
	let continuing = $state(false);

	type Rect = [number, number, number, number];
	let draft = $state<{ page: number; rect: Rect } | null>(null);
	const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
	const at = (e: PointerEvent, el: HTMLElement) => {
		const box = el.getBoundingClientRect();
		return { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height };
	};

	function nextLabel(): string {
		const numbers = own.map((e) => parseInt(e.label, 10)).filter((n) => Number.isFinite(n));
		return String((numbers.length ? Math.max(...numbers) : 0) + 1);
	}

	function startDraft(e: PointerEvent, n: number) {
		// A press on a mark picks it. A drag marks, also when it begins on a mark (a part of a longer exercise).
		const pressed = (e.target as HTMLElement).closest<HTMLElement>('.mark')?.dataset.id ?? null;
		if (!marking || e.button !== 0) {
			if (pressed) selectedId = pressed;
			return;
		}
		const el = e.currentTarget as HTMLElement;
		const from = at(e, el);
		el.setPointerCapture(e.pointerId);
		draft = { page: n, rect: [from.x, from.y, 0, 0] };
		const move = (ev: PointerEvent) => {
			const to = at(ev, el);
			draft = { page: n, rect: [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.abs(to.x - from.x), Math.abs(to.y - from.y)] };
		};
		const up = () => {
			el.removeEventListener('pointermove', move);
			el.removeEventListener('pointerup', up);
			el.removeEventListener('pointercancel', up);
			const made = draft;
			draft = null;
			if (!made || !exam || made.rect[2] < 0.03 || made.rect[3] < 0.015) {
				if (made && made.rect[2] < 0.01 && made.rect[3] < 0.01) selectedId = pressed;
				return;
			}
			const part: ExercisePart = { page: n, rect: made.rect.map(round) as Rect };
			if (continuing && selected) {
				updateExercise(selected.id, { parts: [...selected.parts, part] });
				continuing = false;
			} else {
				selectedId = addExercise({ examId: exam.id, label: nextLabel(), type: '', parts: [part] }).id;
			}
		};
		el.addEventListener('pointermove', move);
		el.addEventListener('pointerup', up);
		el.addEventListener('pointercancel', up);
	}

	/** Pull the upper or lower edge of a mark. */
	function pullEdge(e: PointerEvent, exercise: Exercise, index: number, edge: 'top' | 'bottom') {
		e.preventDefault();
		e.stopPropagation();
		const handle = e.currentTarget as HTMLElement;
		const pageEl = handle.closest<HTMLElement>('.sheet')!;
		handle.setPointerCapture(e.pointerId);
		const [x, y, w, h] = exercise.parts[index].rect;
		let now: Rect = [x, y, w, h];
		const mark = handle.closest<HTMLElement>('.mark')!;
		const move = (ev: PointerEvent) => {
			const to = at(ev, pageEl).y;
			now = edge === 'top' ? [x, Math.min(to, y + h - 0.02), w, y + h - Math.min(to, y + h - 0.02)] : [x, y, w, Math.max(0.02, to - y)];
			mark.style.top = `${now[1] * 100}%`;
			mark.style.height = `${now[3] * 100}%`;
		};
		const up = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', up);
			handle.removeEventListener('pointercancel', up);
			const parts = exercise.parts.map((p, i) => (i === index ? { page: p.page, rect: now.map(round) as Rect } : { page: p.page, rect: [...p.rect] as Rect }));
			updateExercise(exercise.id, { parts });
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', up);
		handle.addEventListener('pointercancel', up);
	}

	function remove(exercise: Exercise) {
		const removed = deleteExercise(exercise.id);
		if (selectedId === exercise.id) selectedId = null;
		if (removed) pushUndo({ label: $t('Removed exercise {label}', { label: exercise.label }), undo: () => restoreExercise(removed) });
	}

	// ------------------------------------------------------------ finding them

	let finding = $state(false);
	async function find() {
		if (!exam || finding) return;
		finding = true;
		try {
			const found = proposeExercises(await pdfLines(await pdfDocument(exam.ref))).filter((p) => p.parts.length > 0);
			for (const proposal of found) addExercise({ examId: exam.id, ...proposal });
			showNotice(found.length ? $t.n(found.length, 'Found {n} exercise. Check them on the exam’s page.', 'Found {n} exercises. Check them on the exam’s page.') : $t('No numbered exercises found. Mark them on the exam’s page.'));
		} finally {
			finding = false;
		}
	}

	function onePerPage() {
		if (!exam) return;
		sizes.forEach((_, i) => addExercise({ examId: exam!.id, label: String(i + 1), type: '', parts: [{ page: i + 1, rect: [0.03, 0.03, 0.94, 0.94] }] }));
	}

	let solutionInput = $state<HTMLInputElement>();
	async function addSolution(files: FileList | null) {
		const file = files?.[0];
		if (file && selected && exam) await attachSolution(selected, exam, file);
	}

	function onKeydown(e: KeyboardEvent) {
		if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
		if (e.key === 'Escape' && (selectedId || continuing)) {
			e.preventDefault();
			continuing = false;
			selectedId = null;
		} else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
			e.preventDefault();
			remove(selected);
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />
<svelte:head><title>{exam?.name ?? $t('Practice exams')} · Kurumi</title></svelte:head>

<div class="k-page" data-testid="exam-page">
	{#if !exam}
		<p class="crumb"><a href="/study">{$t('Study')}</a> › <a href="/study/exercises">{$t('Practice exams')}</a></p>
		<p class="mt-6 text-sm text-[var(--color-text-muted)]">{$t('This exam isn’t here any more.')}</p>
	{:else}
		<header class="k-page-header !items-start">
			<div class="min-w-0 flex-1">
				<p class="crumb"><a href="/study">{$t('Study')}</a> › <a href="/study/exercises">{$t('Practice exams')}</a> ›</p>
				<h1 class="k-page-title truncate">{exam.name.replace(/\.pdf$/i, '')}</h1>
				<p class="mt-1 text-sm text-[var(--color-text-muted)]">
					{$t('Drag over a page to mark an exercise. Pull a mark’s upper or lower edge to fit it; pick it to name it and say what type it is.')}
				</p>
			</div>
			<a href="/memory/{exam.noteId}" class="k-btn k-btn-ghost k-btn-sm shrink-0 no-underline">{$t('Open the note')}</a>
		</header>

		<div class="tools">
			<button class="k-btn k-btn-sm" class:is-on={marking} onclick={() => (marking = !marking)} aria-pressed={marking} data-marking>
				<SquareDashedMousePointer class="h-3.5 w-3.5" />{$t('Mark exercises')}
			</button>
			{#if own.length === 0 && sizes.length > 0}
				<button class="k-btn k-btn-sm" onclick={find} disabled={finding} data-find-exercises><ScanSearch class="h-3.5 w-3.5" />{$t('Find by numbering')}</button>
				<button class="k-btn k-btn-sm" onclick={onePerPage} data-one-per-page>{$t('One exercise per page')}</button>
			{/if}
			<span class="flex-1"></span>
			<span class="text-xs text-[var(--color-text-muted)]" data-testid="exam-count">{$t.n(own.length, '{n} exercise', '{n} exercises')}</span>
		</div>

		<datalist id="exercise-types">
			{#each knownTypes as type (type)}<option value={type}></option>{/each}
		</datalist>

		{#if selected}
			<section class="panel" aria-label={$t('Exercise {label}', { label: selected.label })} data-testid="exercise-panel">
				<label>
					<span>{$t('Number')}</span>
					<input class="k-input short" value={selected.label} onchange={(e) => updateExercise(selected!.id, { label: e.currentTarget.value.trim() })} data-exercise-label />
				</label>
				<label class="grow">
					<span>{$t('Type')}</span>
					<input
						class="k-input"
						list="exercise-types"
						value={selected.type}
						placeholder={$t('What kind of exercise? “Integrals”, “Thermodynamics” …')}
						onchange={(e) => updateExercise(selected!.id, { type: e.currentTarget.value.trim() })}
						data-exercise-type
					/>
				</label>
				<div class="actions">
					<input bind:this={solutionInput} type="file" accept="image/*" class="hidden" onchange={(e) => { void addSolution(e.currentTarget.files); e.currentTarget.value = ''; }} />
					<button class="k-btn k-btn-sm" onclick={() => solutionInput?.click()}>
						{#if selected.solutionRef}<Check class="h-3.5 w-3.5 text-[#40a02b]" />{$t('Replace the solution’s photo')}{:else}<Camera class="h-3.5 w-3.5" />{$t('Add a photo of the solution')}{/if}
					</button>
					<button class="k-btn k-btn-sm" class:is-on={continuing} onclick={() => (continuing = !continuing)} aria-pressed={continuing} title={$t('For an exercise that goes on over the page: the next mark you draw is added to this one.')}>
						<CopyPlus class="h-3.5 w-3.5" />{continuing ? $t('Now mark the rest of it') : $t('It goes on elsewhere')}
					</button>
					<button class="k-btn k-btn-sm hover:!text-[var(--color-danger)]" onclick={() => remove(selected!)} data-exercise-delete><Trash2 class="h-3.5 w-3.5" />{$t('Remove')}</button>
				</div>
			</section>
		{/if}

		{#if problem === 'missing'}
			<p class="message">{$t('This file isn’t on this device yet. Sync to fetch it.')}</p>
		{:else if problem === 'unreadable'}
			<p class="message">{$t('Couldn’t open this PDF.')}</p>
		{:else if sizes.length === 0}
			<p class="message">{$t('Opening…')}</p>
		{:else}
			<div class="sheets">
				{#each sizes as size, i (i)}
					{@const n = i + 1}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div class="sheet" class:marking data-page={n} style="aspect-ratio: {size.width} / {size.height}" use:drawWhenSeen={n} onpointerdown={(e) => startDraft(e, n)}>
						{#each own as exercise (exercise.id)}
							{#each exercise.parts as part, index (index)}
								{#if part.page === n}
									<div
										class="mark"
										class:selected={exercise.id === selectedId}
										class:untyped={!exercise.type}
										role="button"
										tabindex="0"
										data-mark={exercise.label}
										data-id={exercise.id}
										style="left: {part.rect[0] * 100}%; top: {part.rect[1] * 100}%; width: {part.rect[2] * 100}%; height: {part.rect[3] * 100}%"
										onkeydown={(e) => e.key === 'Enter' && (selectedId = exercise.id)}
									>
										<span class="tag">{exercise.label}{exercise.type ? ` · ${exercise.type}` : ''}{index > 0 ? ' …' : ''}</span>
										<span class="edge top" onpointerdown={(e) => pullEdge(e, exercise, index, 'top')}></span>
										<span class="edge bottom" onpointerdown={(e) => pullEdge(e, exercise, index, 'bottom')}></span>
									</div>
								{/if}
							{/each}
						{/each}
						{#if draft && draft.page === n}
							<div class="mark draft" style="left: {draft.rect[0] * 100}%; top: {draft.rect[1] * 100}%; width: {draft.rect[2] * 100}%; height: {draft.rect[3] * 100}%"></div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	{/if}
</div>

<style>
	.crumb {
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.crumb a {
		color: inherit;
	}

	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		margin-bottom: 0.75rem;
	}

	.is-on {
		border-color: var(--color-accent);
		color: var(--color-accent);
	}

	.panel {
		position: sticky;
		top: 0.5rem;
		z-index: 5;
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 0.5rem 0.75rem;
		margin-bottom: 0.75rem;
		padding: 0.625rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-bg);
		box-shadow: var(--shadow-md);
	}

	.panel label {
		display: grid;
		gap: 0.125rem;
		font-size: 0.6875rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-faint);
	}

	.panel .grow {
		flex: 1;
		min-width: 12rem;
	}

	.panel .k-input {
		height: 2rem;
	}

	.panel .short {
		width: 4.5rem;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
	}

	.message {
		padding: 3rem 1rem;
		text-align: center;
		font-size: 0.875rem;
		color: var(--color-text-muted);
	}

	.sheets {
		display: grid;
		gap: 0.75rem;
	}

	.sheet {
		position: relative;
		width: 100%;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: #fff;
		user-select: none;
	}

	.sheet.marking {
		cursor: crosshair;
		touch-action: none;
	}

	.sheet :global(canvas) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}

	.mark {
		position: absolute;
		border: 1.5px solid rgb(30 102 245 / 0.8);
		border-radius: 3px;
		background: rgb(30 102 245 / 0.07);
		cursor: pointer;
	}

	.mark.untyped {
		border-color: rgb(223 142 29 / 0.9);
		background: rgb(223 142 29 / 0.08);
	}

	.mark.selected {
		border-width: 2.5px;
		background: rgb(30 102 245 / 0.14);
	}

	.mark.draft {
		border-style: dashed;
		pointer-events: none;
	}

	.tag {
		position: absolute;
		top: 0;
		right: 0;
		max-width: 80%;
		overflow: hidden;
		padding: 0.0625rem 0.375rem;
		border-bottom-left-radius: 3px;
		background: rgb(30 102 245 / 0.9);
		font-size: 0.6875rem;
		font-weight: 500;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: #fff;
	}

	.untyped .tag {
		background: rgb(190 115 10 / 0.95);
	}

	.edge {
		position: absolute;
		left: 0;
		right: 0;
		height: 10px;
		cursor: ns-resize;
		touch-action: none;
	}

	.edge.top {
		top: -5px;
	}

	.edge.bottom {
		bottom: -5px;
	}
</style>
