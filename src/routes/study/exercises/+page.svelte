<script lang="ts">
	/**
	 * Practice exams: exercises to solve, the most important type first.
	 * Add exam PDFs; their exercises are found by their numbering (and
	 * corrected on the exam's page), sorted by how often their type comes
	 * up, solved on paper, judged by yourself and brought back by FSRS.
	 * See $lib/study/exercises.
	 */
	import { onMount } from 'svelte';
	import { Camera, FileText, GraduationCap, Pencil, Plus, Trash2, X } from 'lucide-svelte';
	import ExercisePicture from '$lib/components/ExercisePicture.svelte';
	import { currentVaultCaps, deleteExam, exams, exercises, renameExerciseType, restoreExam, saveExerciseReview, updateExercise } from '$lib/db';
	import { getBlob } from '$lib/db/blob-store';
	import type { Exam, Exercise } from '$lib/db/types';
	import { t, msg } from '$lib/i18n';
	import { showNotice } from '$lib/stores/notice';
	import { pushUndo } from '$lib/stores/undo';
	import { choices, deviceId, today } from '$lib/study';
	import { addExamFiles, attachSolution, isPdf } from '$lib/study/exams';
	import { exerciseName, exerciseQueue, standings, type TypeStanding } from '$lib/study/exercises';
	import { POINTS, POINTS_NEW } from '$lib/study/game';
	import { GRADES, grade, isNew, newMemory, preview, type Grade, type Memory } from '$lib/study/scheduler';
	import { afterAnswer } from '$lib/study/session';

	let now = $state(new Date());
	onMount(() => {
		const timer = setInterval(() => !session && (now = new Date()), 60_000);
		return () => clearInterval(timer);
	});

	let types = $derived(standings($exercises, now));
	let byId = $derived(new Map($exercises.map((e) => [e.id, e])));
	let examById = $derived(new Map($exams.map((e) => [e.id, e])));
	let waiting = $derived(exerciseQueue($exercises, now).length);
	let live = $derived($exercises.filter((e) => !e.off));
	const countIn = (exam: Exam) => $exercises.filter((e) => e.examId === exam.id).length;
	const percent = (share: number) => Math.round(share * 100);

	// ------------------------------------------------------------ adding exams

	let picker = $state<HTMLInputElement>();
	let adding = $state(false);
	let over = $state(false);

	async function add(files: File[]) {
		const pdfs = files.filter(isPdf);
		if (pdfs.length === 0 || adding) return;
		adding = true;
		try {
			const added = await addExamFiles(pdfs);
			const failed = added.filter((a) => !a.exam);
			const found = added.reduce((sum, a) => sum + a.found, 0);
			if (failed.length > 0) showNotice($t('Couldn’t read “{name}” as a PDF.', { name: failed[0].name }));
			else if (found > 0) showNotice($t.n(found, 'Found {n} exercise. Check them on the exam’s page.', 'Found {n} exercises. Check them on the exam’s page.'));
			else showNotice($t('No numbered exercises found. Mark them on the exam’s page.'));
		} finally {
			adding = false;
		}
	}

	function removeExam(exam: Exam) {
		const removed = deleteExam(exam.id);
		if (removed) pushUndo({ label: $t('Removed “{name}”', { name: exam.name }), undo: () => restoreExam(removed) });
	}

	// ------------------------------------------------------------ types

	let renaming = $state<string | null>(null);
	let newName = $state('');
	function rename(from: string) {
		const to = newName.trim();
		renaming = null;
		if (to && to !== from) renameExerciseType(from, to);
	}

	function matters(group: TypeStanding): string {
		if ($exams.length > 1) return $t('in {n} of {total} exams', { n: group.exams, total: new Set(live.map((e) => e.examId)).size });
		return $t.n(group.exercises.length, '{n} exercise', '{n} exercises');
	}

	// ------------------------------------------------------------ a session

	interface Session {
		queue: string[];
		planned: number;
		answered: number;
		solved: number;
		points: number;
		finished: boolean;
	}
	let session = $state<Session | null>(null);
	let judging = $state(false);
	let solutionUrl = $state<string | null>(null);
	let solutionInput = $state<HTMLInputElement>();

	let current = $derived<Exercise | null>(session && !session.finished ? (byId.get(session.queue[0]) ?? null) : null);
	let currentExam = $derived(current ? (examById.get(current.examId) ?? null) : null);
	let next = $derived(current && judging ? preview((current.memory as Memory | undefined) ?? newMemory(now), now, $choices.retention) : null);

	function start(type?: string) {
		now = new Date();
		const queue = exerciseQueue($exercises, now, type);
		if (queue.length === 0) return;
		session = { queue, planned: queue.length, answered: 0, solved: 0, points: 0, finished: false };
		judging = false;
	}

	// An exercise removed while it was queued is skipped.
	$effect(() => {
		if (!session || session.finished) return;
		const left = session.queue.filter((id) => byId.has(id) && !byId.get(id)!.off);
		if (left.length !== session.queue.length) session.queue = left;
		if (left.length === 0) session.finished = true;
	});

	// The solution's picture, read when it is time to look at it.
	$effect(() => {
		const ref = judging ? current?.solutionRef : undefined;
		if (!ref) return void (solutionUrl = null);
		let url: string | null = null;
		let cancelled = false;
		void getBlob(ref).then((stored) => {
			if (cancelled || !stored) return;
			url = URL.createObjectURL(stored.blob);
			solutionUrl = url;
		});
		return () => {
			cancelled = true;
			if (url) URL.revokeObjectURL(url);
			solutionUrl = null;
		};
	});

	function answer(given: Grade) {
		if (!session || !current || !judging) return;
		const at = new Date();
		const memory = current.memory as Memory | undefined;
		const fresh = isNew(memory);
		const after = grade(memory ?? newMemory(at), given, at, $choices.retention);
		const points = POINTS[given] + (fresh ? POINTS_NEW : 0);
		saveExerciseReview(current.id, after, { id: `${today(at)}:${deviceId()}`, date: today(at), remembered: given !== 'again', learned: fresh, points });
		const queue = afterAnswer(session.queue, new Date(after.due), at);
		session = {
			queue,
			planned: Math.max(session.planned, session.answered + 1 + queue.length),
			answered: session.answered + 1,
			solved: session.solved + (given !== 'again' ? 1 : 0),
			points: session.points + points,
			finished: queue.length === 0
		};
		now = at;
		judging = false;
	}

	async function addSolution(files: FileList | null) {
		const file = files?.[0];
		if (!file || !current || !currentExam) return;
		await attachSolution(current, currentExam, file);
	}

	function leave() {
		session = null;
		now = new Date();
	}

	function onKeydown(e: KeyboardEvent) {
		if (!session || e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			return leave();
		}
		if (session.finished || (e.target as HTMLElement | null)?.closest?.('textarea, input, select')) return;
		if (!judging) {
			if (e.key === ' ' || e.key === 'Enter') {
				e.preventDefault();
				judging = true;
			}
			return;
		}
		const at = ['1', '2', '3', '4'].indexOf(e.key);
		if (at >= 0) {
			e.preventDefault();
			answer(GRADES[at]);
		}
	}

	function wait(until: Date): string {
		const minutes = Math.max(1, Math.round((until.getTime() - now.getTime()) / 60_000));
		if (minutes < 60) return $t('{n} min', { n: minutes });
		const hours = Math.round(minutes / 60);
		if (hours < 24) return $t('{n} h', { n: hours });
		const days = Math.round(hours / 24);
		if (days < 31) return $t('{n} d', { n: days });
		if (days < 365) return $t('{n} mo', { n: Math.round(days / 30) });
		return $t('{n} y', { n: Math.round(days / 365) });
	}

	const GRADE_NAMES: Record<Grade, string> = { again: msg('Not solved'), hard: msg('With effort'), good: msg('Solved'), easy: msg('Easily') };
</script>

<svelte:window onkeydown={onKeydown} />
<svelte:head><title>{$t('Practice exams')} · Kurumi</title></svelte:head>

<div class="k-page" data-testid="exercises-page">
	{#if session}
		<div class="session" data-testid="exercise-session">
			<header class="flex items-center gap-3">
				<button class="k-btn k-btn-ghost k-btn-sm" onclick={leave} title={$t('Stop (Esc)')} aria-label={$t('Stop studying')}><X class="h-4 w-4" /></button>
				<div class="bar" role="progressbar" aria-label={$t('Progress')} aria-valuemin="0" aria-valuemax={session.planned} aria-valuenow={session.answered}>
					<span style="width: {session.planned ? (session.answered / session.planned) * 100 : 0}%"></span>
				</div>
				<span class="text-xs tabular-nums text-[var(--color-text-muted)]">{session.finished ? session.answered : session.queue.length}</span>
			</header>

			{#if session.finished}
				<section class="done" data-testid="exercise-summary">
					<GraduationCap class="h-8 w-8 text-[var(--color-accent)]" />
					<h1 class="text-xl font-semibold text-[var(--color-text)]">{$t('Done for now')}</h1>
					<p class="text-sm text-[var(--color-text-muted)]">
						{$t.n(session.answered, '{n} exercise worked through', '{n} exercises worked through')} ·
						{$t('{percent}% solved', { percent: session.answered ? percent(session.solved / session.answered) : 0 })} ·
						{$t('+{points} points', { points: session.points })}
					</p>
					<button class="k-btn k-btn-primary mt-2" onclick={leave}>{$t('Back to the exams')}</button>
				</section>
			{:else if current && currentExam}
				<p class="path" data-testid="exercise-name">{[current.type || $t('Not sorted yet'), exerciseName(current, currentExam.name)].join(' › ')}</p>
				{#key current.id}
					<ExercisePicture fileRef={currentExam.ref} parts={current.parts} />
				{/key}

				{#if !judging}
					<p class="think">{$t('Solve it on paper. When you are done, or stuck, go on.')}</p>
					<button class="k-btn k-btn-primary reveal" onclick={() => (judging = true)} data-exercise-done>
						{current.solutionRef ? $t('Show solution') : $t('I’m done')}
						<span class="k-kbd">{$t('Space')}</span>
					</button>
				{:else}
					{#if current.solutionRef}
						<div class="solution" data-testid="exercise-solution">
							<div class="label">{$t('Solution')}</div>
							{#if solutionUrl}
								<img src={solutionUrl} alt={$t('Solution')} />
							{:else}
								<p class="think">{$t('This file isn’t on this device yet. Sync to fetch it.')}</p>
							{/if}
						</div>
					{/if}
					<p class="ask">{$t('How did it go?')}</p>
					<div class="grades" role="group" aria-label={$t('How did it go?')}>
						{#each GRADES as given, at (given)}
							<button class="grade grade-{given}" onclick={() => answer(given)} data-grade={given}>
								<span class="name">{$t(GRADE_NAMES[given])}</span>
								{#if next}<span class="when">{wait(next[given])}</span>{/if}
								<span class="k-kbd">{at + 1}</span>
							</button>
						{/each}
					</div>
				{/if}

				<footer class="aside">
					<input bind:this={solutionInput} type="file" accept="image/*" class="hidden" onchange={(e) => { void addSolution(e.currentTarget.files); e.currentTarget.value = ''; }} data-solution-file />
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => solutionInput?.click()}>
						<Camera class="h-3.5 w-3.5" />{current.solutionRef ? $t('Replace the solution’s photo') : $t('Add a photo of the solution')}
					</button>
					<a href="/study/exercises/{currentExam.id}" class="k-btn k-btn-ghost k-btn-sm no-underline">{$t('Open the exam')}</a>
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => { updateExercise(current!.id, { off: true }); judging = false; }}>{$t('Leave this one out')}</button>
				</footer>
			{/if}
		</div>
	{:else}
		<header class="k-page-header !items-start">
			<div class="min-w-0 flex-1">
				<p class="crumb"><a href="/study">{$t('Study')}</a> ›</p>
				<h1 class="k-page-title">{$t('Practice exams')}</h1>
				<p class="mt-1 text-sm text-[var(--color-text-muted)]">
					{$t('Exercises from your exams, the kind that comes up most first. Solve them on paper, say how it went, and they come back before you forget how.')}
				</p>
			</div>
			{#if $currentVaultCaps.records}
				<input bind:this={picker} type="file" accept="application/pdf,.pdf" multiple class="hidden" onchange={(e) => { void add([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ''; }} data-exam-files />
				<button class="k-btn k-btn-primary k-btn-sm shrink-0" onclick={() => picker?.click()} disabled={adding}><Plus class="h-4 w-4" />{adding ? $t('Reading…') : $t('Add exams')}</button>
			{/if}
		</header>

		{#if !$currentVaultCaps.records}
			<section class="none"><p class="text-sm text-[var(--color-text-muted)]">{$t('Practice exams are kept in Kurumi vaults, not in a linked folder.')}</p></section>
		{:else if $exams.length === 0}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<section
				class="none drop"
				class:over
				ondragover={(e) => { e.preventDefault(); over = true; }}
				ondragleave={() => (over = false)}
				ondrop={(e) => { e.preventDefault(); over = false; void add([...(e.dataTransfer?.files ?? [])]); }}
			>
				<FileText class="h-8 w-8 text-[var(--color-text-faint)]" />
				<p class="text-[var(--color-text)]">{$t('No exams yet.')}</p>
				<p class="max-w-md text-sm text-[var(--color-text-muted)]">
					{$t('Add the PDFs of old or mock exams, several at once if you like, or drop them here. Kurumi marks the exercises it finds by their numbering; you check them, and say what kind each one is.')}
				</p>
			</section>
		{:else}
			<button class="k-btn k-btn-primary solve-all" onclick={() => start()} disabled={waiting === 0} data-testid="exercises-start">
				{#if waiting > 0}
					{$t.n(waiting, 'Solve {n} exercise', 'Solve {n} exercises')}
				{:else if live.length === 0}
					{$t('No exercises marked yet')}
				{:else}
					{$t('Nothing to solve right now')}
				{/if}
			</button>
			{#if waiting === 0 && live.length > 0}
				<p class="mt-2 text-center text-sm text-[var(--color-text-muted)]">{$t('You have worked through all of them. They come back when it is time to solve them again.')}</p>
			{/if}

			{#if types.length > 0}
				<div class="types" role="table" aria-label={$t('Exercise types')}>
					<div class="row head" aria-hidden="true">
						<span class="grow">{$t('Type, most important first')}</span>
						<span class="num">{$t('Due')}</span>
						<span class="num">{$t('New')}</span>
						<span class="mastery">{$t('Mastery')}</span>
						<span class="go"></span>
					</div>
					{#each types as group (group.type)}
						<div class="row" role="row" data-type={group.type}>
							<span class="grow name">
								{#if renaming === group.type}
									<!-- svelte-ignore a11y_autofocus -->
									<input
										class="k-input h-7"
										bind:value={newName}
										autofocus
										aria-label={$t('Name of the type')}
										onkeydown={(e) => { if (e.key === 'Enter') rename(group.type); else if (e.key === 'Escape') { e.stopPropagation(); renaming = null; } }}
										onblur={() => rename(group.type)}
									/>
								{:else}
									<span class="truncate" class:unsorted={!group.type}>{group.type || $t('Not sorted yet')}</span>
									{#if group.type}
										<button class="k-icon-btn !h-6 !w-6 quiet" onclick={() => { renaming = group.type; newName = group.type; }} title={$t('Rename')} aria-label={$t('Rename {name}', { name: group.type })}><Pencil class="h-3.5 w-3.5" /></button>
									{/if}
									<span class="matters">{matters(group)}</span>
								{/if}
							</span>
							<span class="num" class:due={group.due > 0}>{group.due || ''}</span>
							<span class="num" class:fresh={group.fresh > 0}>{group.fresh || ''}</span>
							<span class="mastery" title={$t('{percent}% would be solved right now', { percent: percent(group.mastery) })}>
								<span class="bar"><span style="width: {percent(group.mastery)}%"></span></span>
								<span class="tabular-nums">{percent(group.mastery)}%</span>
							</span>
							<span class="go">
								<button class="k-btn k-btn-sm" onclick={() => start(group.type)} disabled={group.due + group.fresh === 0} aria-label={$t('Solve {name}', { name: group.type || $t('Not sorted yet') })}>{$t('Solve')}</button>
							</span>
						</div>
					{/each}
				</div>
			{/if}

			<h2 class="section">{$t('Exams')}</h2>
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<ul
				class="exams"
				class:over
				ondragover={(e) => { e.preventDefault(); over = true; }}
				ondragleave={() => (over = false)}
				ondrop={(e) => { e.preventDefault(); over = false; void add([...(e.dataTransfer?.files ?? [])]); }}
			>
				{#each $exams as exam (exam.id)}
					<li data-exam={exam.name}>
						<FileText class="h-4 w-4 shrink-0 text-[var(--color-text-faint)]" />
						<a href="/study/exercises/{exam.id}" class="min-w-0 flex-1 truncate">{exam.name.replace(/\.pdf$/i, '')}</a>
						<span class="count" class:none-yet={countIn(exam) === 0}>
							{countIn(exam) === 0 ? $t('no exercises marked') : $t.n(countIn(exam), '{n} exercise', '{n} exercises')}
						</span>
						<a href="/study/exercises/{exam.id}" class="k-btn k-btn-sm no-underline">{$t('Exercises')}</a>
						<button class="k-icon-btn !h-7 !w-7 hover:!text-[var(--color-danger)]" onclick={() => removeExam(exam)} title={$t('Remove')} aria-label={$t('Remove {name}', { name: exam.name })}><Trash2 class="h-3.5 w-3.5" /></button>
					</li>
				{/each}
			</ul>
			<p class="hint">{$t('Each exam’s file is in the folder “Practice exams” in your notes. Removing an exam here keeps the file.')}</p>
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

	.bar {
		display: block;
		flex: 1;
		height: 0.375rem;
		min-width: 2.5rem;
		overflow: hidden;
		border-radius: 999px;
		background: var(--color-bg-secondary);
	}

	.bar span {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: var(--color-accent);
		transition: width 200ms var(--ease-out);
	}

	.solve-all {
		width: 100%;
		height: 2.75rem;
		font-size: 0.9375rem;
	}

	.types,
	.exams {
		margin: 1.5rem 0 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.exams {
		margin-top: 0.5rem;
	}

	.exams.over,
	.drop.over {
		border-color: var(--color-accent);
		background: var(--color-bg-secondary);
	}

	.row,
	.exams li {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.5rem;
		padding: 0.25rem 0.5rem 0.25rem 0.75rem;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.row + .row,
	.exams li + li {
		border-top: 1px solid var(--color-border);
	}

	.row.head {
		min-height: 0;
		padding-top: 0.375rem;
		padding-bottom: 0.375rem;
		font-size: 0.6875rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-faint);
	}

	.grow {
		flex: 1;
		min-width: 0;
	}

	.name {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}

	.unsorted {
		color: var(--color-text-muted);
		font-style: italic;
	}

	.matters {
		margin-left: auto;
		padding-right: 0.5rem;
	}

	.matters,
	.count {
		flex-shrink: 0;
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.count.none-yet {
		color: var(--color-accent);
	}

	.num {
		width: 2.75rem;
		text-align: right;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
	}

	.num.due {
		font-weight: 600;
		color: var(--color-accent);
	}

	.num.fresh {
		color: #40a02b;
	}

	.mastery {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		width: 6.5rem;
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.row.head .mastery {
		font-size: inherit;
		color: inherit;
	}

	.go {
		display: flex;
		justify-content: flex-end;
		width: 4.5rem;
	}

	.quiet {
		opacity: 0;
	}

	.row:hover .quiet,
	.quiet:focus-visible {
		opacity: 1;
	}

	@media (hover: none) {
		.quiet {
			opacity: 1;
		}
	}

	@media (max-width: 640px) {
		.mastery,
		.matters,
		.count {
			display: none;
		}

		.num {
			width: 2.25rem;
		}
	}

	.section {
		margin-top: 2rem;
		font-size: 0.875rem;
		font-weight: 500;
		color: var(--color-text);
	}

	.hint {
		margin-top: 0.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.none {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		padding: 3rem 1rem;
		text-align: center;
	}

	.drop {
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-lg);
	}

	/* Solving */
	.session {
		display: grid;
		gap: 1rem;
		max-width: 52rem;
		margin: 0 auto;
	}

	.path {
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.think {
		font-size: 0.875rem;
		color: var(--color-text-muted);
	}

	.reveal {
		justify-self: start;
	}

	.label {
		margin-bottom: 0.25rem;
		font-size: 0.6875rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-faint);
	}

	.solution img {
		display: block;
		max-width: 100%;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.ask {
		margin-bottom: -0.5rem;
		text-align: center;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.grades {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 0.5rem;
	}

	.grade {
		display: grid;
		justify-items: center;
		gap: 0.125rem;
		padding: 0.5rem 0.25rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
	}

	.grade:hover {
		background: var(--color-bg-secondary);
	}

	.grade .name {
		display: block;
		font-size: 0.875rem;
		font-weight: 500;
	}

	.grade .when {
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.grade-again {
		border-bottom: 2px solid #d20f39;
	}

	.grade-hard {
		border-bottom: 2px solid #df8e1d;
	}

	.grade-good {
		border-bottom: 2px solid #40a02b;
	}

	.grade-easy {
		border-bottom: 2px solid var(--color-accent);
	}

	.aside {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.25rem;
	}

	.done {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		padding: 3rem 1rem;
		text-align: center;
	}
</style>
