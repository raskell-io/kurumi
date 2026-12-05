<script lang="ts">
	/**
	 * Study: every toggle in the vault is a card (its title the question,
	 * its content the answer), sorted into decks by folder, note and heading,
	 * scheduled by FSRS. Nothing to set up: open the page and press Study.
	 * See $lib/study.
	 */
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { ChevronRight, EyeOff, Flame, GraduationCap, RotateCcw, Settings2, Target, X } from 'lucide-svelte';
	import MarkdownRenderer from '$lib/components/MarkdownRenderer.svelte';
	import { currentVaultId, deleteStudyCards, saveStudyReview, setNoteStudyOff, setStudySettings, updateStudyCard } from '$lib/db';
	import { t, msg } from '$lib/i18n';
	import { splitNoteId } from '$lib/stores/workspace';
	import { choices, deviceId, prepareToggles, studyIndex, studyStanding, today } from '$lib/study';
	import { buildDecks, deckPath, findDeck, type Card, type Deck } from '$lib/study/decks';
	import { POINTS, POINTS_NEW } from '$lib/study/game';
	import { GRADES, grade, isNew, newMemory, preview, type Grade } from '$lib/study/scheduler';
	import { afterAnswer, buildQueue } from '$lib/study/session';
	import { backOf, signature } from '$lib/study/toggles';
	import { titleText } from '$lib/editor/toggle-markdown';

	// The clock the counts are taken at: moved on when something is answered and once a minute.
	let now = $state(new Date());
	onMount(() => {
		const timer = setInterval(() => !session && (now = new Date()), 60_000);
		return () => clearInterval(timer);
	});

	// Toggles get their ids the first time this page sees them (not the note open beside it:
	// its editor would write the old text back).
	let prepared = -1;
	$effect(() => {
		const waiting = $studyIndex.withoutId;
		if (waiting === 0 || waiting === prepared) return;
		prepared = waiting;
		prepareToggles($splitNoteId ? [$splitNoteId] : []);
	});

	let decks = $derived(buildDecks($studyIndex.cards, now));
	let byId = $derived(new Map($studyIndex.cards.map((c) => [c.id, c])));
	let newAllowed = $derived(Math.max(0, $choices.newPerDay - $studyStanding.today.learned));
	const waitingIn = (deck: Deck) => deck.due + Math.min(deck.fresh, newAllowed);
	let changed = $derived($studyIndex.cards.filter((c) => c.changed));
	// No toggles at all. Not when everything is merely switched off or empty: those lists must stay reachable.
	let nothingYet = $derived(
		decks.total === 0 &&
			$studyIndex.withoutId === 0 &&
			$studyIndex.off.length + $studyIndex.notesOff.length + $studyIndex.empty.length + $studyIndex.archived.length === 0
	);

	// Which decks are open. Folders start open, notes closed.
	let opened = $state(new Set<string>());
	let closed = $state(new Set<string>());
	const isOpen = (deck: Deck) => (deck.kind === 'folder' ? !closed.has(deck.key) : opened.has(deck.key));
	function toggleDeck(deck: Deck) {
		const set = new Set(deck.kind === 'folder' ? closed : opened);
		if (set.has(deck.key)) set.delete(deck.key);
		else set.add(deck.key);
		if (deck.kind === 'folder') closed = set;
		else opened = set;
	}

	// Arriving from a note ("Study this note"): start on its cards, or show its deck when nothing is waiting.
	let wanted = $state($page.url.searchParams.get('deck'));
	$effect(() => {
		if (!wanted || session || decks.total === 0 || $studyIndex.withoutId > 0) return;
		const key = wanted;
		wanted = null;
		const deck = findDeck(decks, key);
		if (!deck) return;
		if (waitingIn(deck) > 0) start(deck);
		else opened = new Set([...opened, key]);
	});

	// A question with a formula, code or emphasis in it is drawn, not spelled out.
	const hasMarkup = (title: string) => /[$`*_=~\[]/.test(title);

	// ------------------------------------------------------------ a session

	interface Session {
		path: string[];
		queue: string[];
		/** Cards in it at the start, for the progress bar. */
		planned: number;
		answered: number;
		remembered: number;
		points: number;
		finished: boolean;
	}
	let session = $state<Session | null>(null);
	let revealed = $state(false);
	let typed = $state('');
	let answerField = $state<HTMLTextAreaElement>();

	let current = $derived<Card | null>(session && !session.finished ? (byId.get(session.queue[0]) ?? null) : null);
	let next = $derived(current && revealed ? preview(current.memory ?? newMemory(now), now, $choices.retention) : null);

	function start(deck: Deck) {
		now = new Date();
		const queue = buildQueue(deck.cards, now, newAllowed);
		if (queue.length === 0) return;
		session = { path: deckPath(decks, deck.key), queue, planned: queue.length, answered: 0, remembered: 0, points: 0, finished: false };
		revealed = false;
		typed = '';
	}

	// A card that left the notes while it was queued is skipped.
	$effect(() => {
		if (!session || session.finished) return;
		const live = session.queue.filter((id) => byId.has(id));
		if (live.length !== session.queue.length) session.queue = live;
		if (live.length === 0) session.finished = true;
	});

	function reveal() {
		if (current) revealed = true;
	}

	function answer(given: Grade) {
		if (!session || !current || !revealed) return;
		const at = new Date();
		const fresh = isNew(current.memory);
		const after = grade(current.memory ?? newMemory(at), given, at, $choices.retention);
		const points = POINTS[given] + (fresh ? POINTS_NEW : 0);
		saveStudyReview(
			{ id: current.id, noteId: current.noteId, vaultId: $currentVaultId, memory: after, seen: signature(current) },
			{ id: `${today(at)}:${deviceId()}`, date: today(at), remembered: given !== 'again', learned: fresh, points }
		);
		const queue = afterAnswer(session.queue, new Date(after.due), at);
		session = {
			...session,
			queue,
			planned: Math.max(session.planned, session.answered + 1 + queue.length),
			answered: session.answered + 1,
			remembered: session.remembered + (given !== 'again' ? 1 : 0),
			points: session.points + points,
			finished: queue.length === 0
		};
		now = at;
		revealed = false;
		typed = '';
		if ($choices.typing) requestAnimationFrame(() => answerField?.focus());
	}

	function switchOff(card: Card) {
		updateStudyCard({ id: card.id, noteId: card.noteId, vaultId: $currentVaultId }, { off: true });
		revealed = false;
		typed = '';
	}

	function leave() {
		session = null;
		now = new Date();
	}

	function onKeydown(e: KeyboardEvent) {
		if (!session || e.metaKey || e.ctrlKey || e.altKey) {
			// In the answer field, ⌘/Ctrl+Enter shows the answer.
			if (session && current && !revealed && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
				e.preventDefault();
				reveal();
			}
			return;
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			return leave();
		}
		if (session.finished) return;
		const typing = (e.target as HTMLElement | null)?.closest?.('textarea, input, select');
		if (!revealed) {
			if (!typing && (e.key === ' ' || e.key === 'Enter')) {
				e.preventDefault();
				reveal();
			}
			return;
		}
		const at = ['1', '2', '3', '4'].indexOf(e.key);
		if (at >= 0) {
			e.preventDefault();
			answer(GRADES[at]);
		} else if (!typing && (e.key === ' ' || e.key === 'Enter')) {
			// Space again is the usual answer: "good".
			e.preventDefault();
			answer('good');
		}
	}

	/** "10 min", "3 d": how long until a card comes back. */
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

	const GRADE_NAMES: Record<Grade, string> = { again: msg('Again'), hard: msg('Hard'), good: msg('Good'), easy: msg('Easy') };
	const percent = (share: number) => Math.round(share * 100);

	let showOptions = $state(false);
	let level = $derived($studyStanding.level);
</script>

<svelte:window onkeydown={onKeydown} />
<svelte:head><title>{$t('Study')} · Kurumi</title></svelte:head>

<div class="k-page" data-testid="study-page">
	{#if session}
		<!-- ------------------------------------------------ studying -->
		<div class="session" data-testid="study-session">
			<header class="flex items-center gap-3">
				<button class="k-btn k-btn-ghost k-btn-sm" onclick={leave} title={$t('Stop (Esc)')} aria-label={$t('Stop studying')}><X class="h-4 w-4" /></button>
				<div class="bar" role="progressbar" aria-label={$t('Progress')} aria-valuemin="0" aria-valuemax={session.planned} aria-valuenow={session.answered}>
					<span style="width: {session.planned ? (session.answered / session.planned) * 100 : 0}%"></span>
				</div>
				<span class="text-xs tabular-nums text-[var(--color-text-muted)]">{session.finished ? session.answered : session.queue.length}</span>
			</header>

			{#if session.finished}
				<section class="done" data-testid="study-summary">
					<GraduationCap class="h-8 w-8 text-[var(--color-accent)]" />
					<h1 class="text-xl font-semibold text-[var(--color-text)]">
						{$studyStanding.goalReached ? $t('Done, and today’s goal is reached') : $t('Done for now')}
					</h1>
					<p class="text-sm text-[var(--color-text-muted)]">
						{$t.n(session.answered, '{n} card answered', '{n} cards answered')} ·
						{$t('{percent}% remembered', { percent: session.answered ? percent(session.remembered / session.answered) : 0 })} ·
						{$t('+{points} points', { points: session.points })}
					</p>
					{#if $studyStanding.streak > 1}
						<p class="flex items-center gap-1.5 text-sm text-[var(--color-text)]"><Flame class="h-4 w-4 text-[#e8590c]" />{$t.n($studyStanding.streak, '{n} day in a row', '{n} days in a row')}</p>
					{/if}
					<div class="mt-2 flex flex-wrap justify-center gap-2">
						<button class="k-btn k-btn-primary" onclick={leave}>{$t('Back to the decks')}</button>
					</div>
				</section>
			{:else if current}
				<p class="path">{[...current.folders.map((f) => f.name), current.noteTitle || $t('Untitled'), ...current.section].join(' › ')}</p>
				<article class="card">
					<h1 class="front" data-testid="study-front">
						{#if hasMarkup(current.title)}
							<MarkdownRenderer content={current.title} noteId={current.noteId} />
						{:else}
							{current.title || $t('Untitled')}
						{/if}
					</h1>
					{#if !revealed}
						{#if $choices.typing}
							<!-- svelte-ignore a11y_autofocus -->
							<textarea bind:this={answerField} bind:value={typed} class="k-input" rows="3" placeholder={$t('Your answer, from memory (optional)')} aria-label={$t('Your answer')} autofocus></textarea>
						{:else}
							<p class="think">{$t('Say the answer to yourself, then look.')}</p>
						{/if}
						<button class="k-btn k-btn-primary reveal" onclick={reveal}>
							{$t('Show answer')}
							<span class="k-kbd">{$choices.typing ? '⌘↵' : $t('Space')}</span>
						</button>
					{:else}
						{#if typed.trim()}
							<div class="mine">
								<div class="label">{$t('Your answer')}</div>
								<p>{typed}</p>
							</div>
						{/if}
						<div class="back" data-testid="study-back">
							<MarkdownRenderer content={backOf(current)} noteId={current.noteId} />
						</div>
					{/if}
				</article>

				{#if revealed && next}
					<p class="ask">{$t('How well did you know it?')}</p>
					<div class="grades" role="group" aria-label={$t('How well did you know it?')}>
						{#each GRADES as given, at (given)}
							<button class="grade grade-{given}" onclick={() => answer(given)} data-grade={given}>
								<span class="name">{$t(GRADE_NAMES[given])}</span>
								<span class="when">{wait(next[given])}</span>
								<span class="k-kbd">{at + 1}</span>
							</button>
						{/each}
					</div>
				{/if}

				<footer class="aside">
					<a href="/memory/{current.noteId}" class="k-btn k-btn-ghost k-btn-sm no-underline">{$t('Open the note')}</a>
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => switchOff(current!)}><EyeOff class="h-3.5 w-3.5" />{$t('Don’t study this card')}</button>
				</footer>
			{/if}
		</div>
	{:else}
		<!-- ------------------------------------------------ the decks -->
		<header class="k-page-header !items-start">
			<div class="min-w-0 flex-1">
				<h1 class="k-page-title">{$t('Study')}</h1>
				<p class="mt-1 text-sm text-[var(--color-text-muted)]">
					{$t('Every toggle in your notes is a card: its title is the question, what is inside is the answer.')}
				</p>
			</div>
			<a href="/study/exercises" class="k-btn k-btn-sm shrink-0 no-underline" data-open-exercises title={$t('Exercises from your exam PDFs, the most important type first')}>{$t('Practice exams')}</a>
			<button class="k-btn k-btn-ghost k-btn-sm shrink-0" onclick={() => (showOptions = !showOptions)} aria-expanded={showOptions} aria-label={$t('Study options')} title={$t('Study options')}>
				<Settings2 class="h-4 w-4" />
			</button>
		</header>

		{#if showOptions}
			<section class="options" aria-label={$t('Study options')}>
				<label>
					<span>{$t('Remember this much when a card comes back')}</span>
					<span class="flex items-center gap-2">
						<input type="range" min="70" max="97" step="1" value={percent($choices.retention)} onchange={(e) => setStudySettings({ retention: Number(e.currentTarget.value) / 100 })} />
						<span class="w-10 text-right tabular-nums">{percent($choices.retention)}%</span>
					</span>
				</label>
				<p class="hint">{$t('Higher means cards come back sooner and more often. 90% suits most people.')}</p>
				<label>
					<span>{$t('New cards a day')}</span>
					<input class="k-input num" type="number" min="0" max="500" value={$choices.newPerDay} onchange={(e) => setStudySettings({ newPerDay: Math.max(0, Math.round(Number(e.currentTarget.value) || 0)) })} />
				</label>
				<label>
					<span>{$t('Daily goal, in cards')}</span>
					<input class="k-input num" type="number" min="1" max="1000" value={$choices.dailyGoal} onchange={(e) => setStudySettings({ dailyGoal: Math.max(1, Math.round(Number(e.currentTarget.value) || 1)) })} />
				</label>
				<label>
					<span>{$t('Type my answer before I see the card’s')}</span>
					<input type="checkbox" class="k-switch" checked={$choices.typing} onchange={(e) => setStudySettings({ typing: e.currentTarget.checked })} />
				</label>
				<p class="how">
					{@html $t.html('Cards are scheduled by <a href="{url}" target="_blank" rel="noopener noreferrer">FSRS</a> (version 6), the open algorithm that models how well each card is remembered.', { url: 'https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm' })}
				</p>
			</section>
		{/if}

		{#if nothingYet}
			<section class="none">
				<GraduationCap class="h-8 w-8 text-[var(--color-text-faint)]" />
				<p class="text-[var(--color-text)]">{$t('No cards yet.')}</p>
				<p class="max-w-md text-sm text-[var(--color-text-muted)]">
					{@html $t.html('In any note, type <code>/toggle</code>. Write the question as its title and the answer inside. It shows up here by itself, sorted by the note’s folder and headings.')}
				</p>
			</section>
		{:else}
			<section class="standing" aria-label={$t('Where you stand')}>
				<div class="stat" title={$t.n($studyStanding.bestStreak, 'Longest so far: {n} day', 'Longest so far: {n} days')}>
					<Flame class="h-4 w-4 {$studyStanding.streak > 0 ? 'text-[#e8590c]' : 'text-[var(--color-text-faint)]'}" />
					<span class="value" data-testid="study-streak">{$studyStanding.streak}</span>
					<span class="what">{$t.n($studyStanding.streak, 'day in a row', 'days in a row')}</span>
				</div>
				<div class="stat">
					<Target class="h-4 w-4 {$studyStanding.goalReached ? 'text-[#40a02b]' : 'text-[var(--color-text-faint)]'}" />
					<span class="value" data-testid="study-today">{$studyStanding.today.reviews}</span>
					<span class="what">{$t('of {goal} today', { goal: $studyStanding.goal })}</span>
				</div>
				<div class="stat grow">
					<span class="value">{$t('Level {level}', { level: level.level })}</span>
					<div class="bar" role="progressbar" aria-label={$t('Points to the next level')} aria-valuemin="0" aria-valuemax={level.needed} aria-valuenow={level.into}>
						<span style="width: {(level.into / level.needed) * 100}%"></span>
					</div>
					<span class="what tabular-nums">{level.into} / {level.needed}</span>
				</div>
			</section>

			<button class="k-btn k-btn-primary study-all" onclick={() => start(decks)} disabled={waitingIn(decks) === 0} data-testid="study-start">
				{#if waitingIn(decks) > 0}
					{$t.n(waitingIn(decks), 'Study {n} card', 'Study {n} cards')}
				{:else}
					{$t('Nothing to study right now')}
				{/if}
			</button>
			{#if waitingIn(decks) === 0 && decks.total > 0}
				<p class="mt-2 text-center text-sm text-[var(--color-text-muted)]">
					{decks.fresh > 0 ? $t('Today’s new cards are done. More come tomorrow, or raise the number in the options.') : $t('Everything is fresh in memory. Cards come back when they are about to fade.')}
				</p>
			{/if}

			<div class="decks" role="tree" aria-label={$t('Decks')}>
				<div class="deck head" aria-hidden="true">
					<span class="grow"></span>
					<span class="num">{$t('Due')}</span>
					<span class="num">{$t('New')}</span>
					<span class="num total">{$t('Cards')}</span>
					<span class="mastery">{$t('Mastery')}</span>
					<span class="go"></span>
				</div>
				{#each decks.children as deck (deck.key)}
					{@render row(deck, 0)}
				{/each}
			</div>

			{#if changed.length > 0}
				<section class="look">
					<h2>{$t('Changed since you learned them')}</h2>
					<p class="hint">{$t('These cards say something different now. Keep what you know of them, or start them over.')}</p>
					<ul>
						{#each changed as card (card.id)}
							<li>
								<span class="min-w-0 flex-1 truncate">{titleText(card.title, $t('(picture)')) || $t('Untitled')}</span>
								<button class="k-btn k-btn-sm" onclick={() => updateStudyCard({ id: card.id, noteId: card.noteId, vaultId: $currentVaultId }, { seen: signature(card) })}>{$t('Keep')}</button>
								<button class="k-btn k-btn-sm" onclick={() => updateStudyCard({ id: card.id, noteId: card.noteId, vaultId: $currentVaultId }, { seen: signature(card), memory: null })}><RotateCcw class="h-3.5 w-3.5" />{$t('Start over')}</button>
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			{#if $studyIndex.off.length + $studyIndex.notesOff.length > 0}
				<details class="look">
					<summary>{$t.n($studyIndex.off.length + $studyIndex.notesOff.length, '{n} switched off', '{n} switched off')}</summary>
					<ul>
						{#each $studyIndex.notesOff as note (note.noteId)}
							<li>
								<span class="min-w-0 flex-1 truncate">{note.noteTitle || $t('Untitled')} · {$t.n(note.toggles, '{n} toggle', '{n} toggles')}</span>
								<button class="k-btn k-btn-sm" onclick={() => setNoteStudyOff(note.noteId, false)}>{$t('Study again')}</button>
							</li>
						{/each}
						{#each $studyIndex.off as card (card.id)}
							<li>
								<span class="min-w-0 flex-1 truncate">{titleText(card.title, $t('(picture)')) || $t('Untitled')}</span>
								<button class="k-btn k-btn-sm" onclick={() => updateStudyCard({ id: card.id, noteId: card.noteId, vaultId: $currentVaultId }, { off: false })}>{$t('Study again')}</button>
							</li>
						{/each}
					</ul>
				</details>
			{/if}

			{#if $studyIndex.empty.length > 0}
				<details class="look">
					<summary>{$t.n($studyIndex.empty.length, '{n} empty toggle, left out', '{n} empty toggles, left out')}</summary>
					<ul>
						{#each $studyIndex.empty as item, at (at)}
							<li><a href="/memory/{item.noteId}" class="min-w-0 flex-1 truncate">{item.noteTitle || $t('Untitled')} › {titleText(item.title, $t('(picture)')) || $t('Untitled')}</a></li>
						{/each}
					</ul>
				</details>
			{/if}

			{#if $studyIndex.archived.length > 0}
				<details class="look">
					<summary>{$t.n($studyIndex.archived.length, '{n} card whose toggle is gone', '{n} cards whose toggle is gone')}</summary>
					<p class="hint">{$t('What you learned is kept: if the toggle comes back (an undo, a restored note), so does its card.')}</p>
					<button class="k-btn k-btn-sm" onclick={() => deleteStudyCards($studyIndex.archived.map((r) => r.id))}>{$t('Forget them for good')}</button>
				</details>
			{/if}
		{/if}
	{/if}
</div>

{#snippet row(deck: Deck, depth: number)}
	{@const open = isOpen(deck)}
	{@const waiting = waitingIn(deck)}
	<div class="deck" role="treeitem" aria-selected="false" aria-expanded={deck.children.length ? open : undefined} data-deck={deck.name}>
		<button class="name grow" style="padding-left: {depth * 1.125}rem" onclick={() => deck.children.length && toggleDeck(deck)}>
			<ChevronRight class="chevron h-3.5 w-3.5 {open ? 'open' : ''} {deck.children.length ? '' : 'invisible'}" />
			<span class="truncate" class:font-medium={deck.kind === 'folder'}>{deck.name || $t('Untitled')}</span>
		</button>
		<span class="num" class:due={deck.due > 0}>{deck.due || ''}</span>
		<span class="num" class:fresh={deck.fresh > 0}>{deck.fresh || ''}</span>
		<span class="num total">{deck.total}</span>
		<span class="mastery" title={$t('{percent}% would be remembered right now', { percent: percent(deck.mastery) })}>
			<span class="bar"><span style="width: {percent(deck.mastery)}%"></span></span>
			<span class="tabular-nums">{percent(deck.mastery)}%</span>
		</span>
		<span class="go">
			{#if deck.kind === 'note'}
				<button class="k-icon-btn !h-6 !w-6 quiet" onclick={() => setNoteStudyOff(deck.key.slice(2), true)} title={$t('Don’t study this note')} aria-label={$t('Don’t study this note')}><EyeOff class="h-3.5 w-3.5" /></button>
			{/if}
			<button class="k-btn k-btn-sm" onclick={() => start(deck)} disabled={waiting === 0} aria-label={$t('Study {name}', { name: deck.name })}>{$t('Study')}</button>
		</span>
	</div>
	{#if open}
		{#each deck.children as sub (sub.key)}
			{@render row(sub, depth + 1)}
		{/each}
	{/if}
{/snippet}

<style>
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

	/* Where you stand */
	.standing {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1.5rem;
		margin-bottom: 1rem;
		padding: 0.75rem 1rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.stat {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.stat.grow {
		flex: 1;
		min-width: 12rem;
	}

	.stat .value {
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		color: var(--color-text);
	}

	.study-all {
		width: 100%;
		height: 2.75rem;
		font-size: 0.9375rem;
	}

	/* The decks */
	.decks {
		margin-top: 1.5rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.deck {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.25rem 0.5rem 0.25rem 0.75rem;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.deck + .deck {
		border-top: 1px solid var(--color-border);
	}

	.deck.head {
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
		min-height: 2rem;
		text-align: left;
	}

	.name :global(.chevron) {
		flex-shrink: 0;
		color: var(--color-text-faint);
		transition: transform 120ms var(--ease-out);
	}

	.name :global(.chevron.open) {
		transform: rotate(90deg);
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

	.deck.head .mastery {
		font-size: inherit;
		color: inherit;
	}

	.go {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.25rem;
		width: 5.75rem;
	}

	.quiet {
		opacity: 0;
	}

	.deck:hover .quiet,
	.quiet:focus-visible {
		opacity: 1;
	}

	@media (hover: none) {
		.quiet {
			opacity: 1;
		}
	}

	/* A phone: the name, what is waiting, and the button. The rest is a tap away on a wider screen. */
	@media (max-width: 640px) {
		.mastery,
		.num.total,
		.quiet {
			display: none;
		}

		.num {
			width: 2.25rem;
		}

		.go {
			width: auto;
		}

		.deck.head .go {
			width: 3.75rem;
		}
	}

	/* Things to look at, options, nothing yet */
	.look {
		margin-top: 1.5rem;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.look h2,
	.look summary {
		font-weight: 500;
		cursor: default;
	}

	.look summary {
		cursor: pointer;
		color: var(--color-text-muted);
	}

	.look ul {
		display: grid;
		margin: 0.5rem 0 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.look li {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.375rem 0.75rem;
	}

	.look li + li {
		border-top: 1px solid var(--color-border);
	}

	.hint {
		margin: 0.25rem 0 0.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.options .how {
		grid-column: 1 / -1;
		margin: 0;
		font-size: 0.8125rem;
		color: var(--color-text-faint);
	}

	.options {
		display: grid;
		gap: 0.5rem;
		margin-bottom: 1rem;
		padding: 0.875rem 1rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.options label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.options .num {
		width: 5rem;
		height: 2rem;
		color: var(--color-text);
	}

	.none {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		padding: 3rem 1rem;
		text-align: center;
	}

	/* Studying */
	.session {
		display: grid;
		gap: 1rem;
		max-width: 40rem;
		margin: 0 auto;
	}

	.path {
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.card {
		display: grid;
		gap: 1rem;
		padding: 1.5rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-bg);
		box-shadow: var(--shadow-sm);
	}

	.front {
		font-size: 1.375rem;
		font-weight: 600;
		line-height: 1.3;
		color: var(--color-text);
	}

	.front :global(.markdown-content img) {
		display: block;
		max-width: 100%;
		max-height: 60vh;
		margin-top: 0.75rem;
		border-radius: var(--radius-md);
	}

	.front :global(.markdown-content),
	.front :global(.markdown-content p) {
		margin: 0;
		font: inherit;
		color: inherit;
	}

	.think {
		font-size: 0.875rem;
		color: var(--color-text-muted);
	}

	.reveal {
		justify-self: start;
	}

	.mine {
		padding: 0.625rem 0.75rem;
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
		font-size: 0.875rem;
		white-space: pre-wrap;
		color: var(--color-text);
	}

	.label {
		margin-bottom: 0.125rem;
		font-size: 0.6875rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-faint);
	}

	.back {
		padding-top: 1rem;
		border-top: 1px solid var(--color-border);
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
