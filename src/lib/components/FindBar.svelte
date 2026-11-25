<script lang="ts">
	import type { EditorView } from '@milkdown/kit/prose/view';
	import { onMount, onDestroy, untrack } from 'svelte';
	import { memoryObjects, updateMemoryObject, currentVaultCaps } from '$lib/db';
	import { get } from 'svelte/store';
	import { pushUndo } from '$lib/stores/undo';
	import { autofocus } from '$lib/actions/autofocus';
	import {
		setFindQuery,
		clearFind,
		getFindState,
		stepMatch,
		replaceCurrent,
		replaceAll,
		focusCurrentMatch,
		escapeRegExp
	} from '$lib/editor/findReplace';
	import { t } from '$lib/i18n';
	import { ChevronUp, ChevronDown, X, Replace, CaseSensitive, SlidersHorizontal } from 'lucide-svelte';

	// Find (Cmd+F) / find & replace (Cmd+Option+F) bar for the open note,
	// plus "replace in all notes" across the current vault.
	interface Props {
		view: EditorView;
		noteId?: string;
		showReplace: boolean;
		onClose: () => void;
	}

	let { view, noteId, showReplace = $bindable(), onClose }: Props = $props();

	// Seed with the selected text when the bar opens.
	let query = $state(
		untrack(() => {
			const { empty, from, to } = view.state.selection;
			return empty ? '' : view.state.doc.textBetween(from, to, ' ');
		})
	);
	let replacement = $state('');
	let caseSensitive = $state(false);
	let showOptions = $state(false);
	let tick = $state(0); // bumped after editor changes so counts re-read
	let input: HTMLInputElement | undefined = $state();
	let confirmAll = $state(false);
	let notice = $state<string | null>(null);

	let find = $derived.by(() => {
		void tick;
		return getFindState(view);
	});

	// The same text in other notes of this vault (stored markdown).
	let otherNotes = $derived.by(() => {
		if (!query) return [];
		const re = new RegExp(escapeRegExp(query), caseSensitive ? 'g' : 'gi');
		return $memoryObjects
			.filter((m) => m.id !== noteId)
			.map((m) => ({ memory: m, count: (m.bodyMarkdown.match(re) ?? []).length }))
			.filter((x) => x.count > 0);
	});
	let otherCount = $derived(otherNotes.reduce((n, x) => n + x.count, 0));

	$effect(() => {
		setFindQuery(view, query, caseSensitive);
		untrack(() => {
			tick++;
			confirmAll = false;
		});
	});

	// Typing in the note moves matches; re-read the count.
	onMount(() => {
		const refresh = () => tick++;
		view.dom.addEventListener('input', refresh);
		return () => view.dom.removeEventListener('input', refresh);
	});

	onDestroy(() => clearFind(view));

	// Sit just below the note header (whose height depends on the tab bar).
	function belowHeader(node: HTMLElement) {
		const header = document.querySelector('.note-header');
		const bottom = header?.getBoundingClientRect().bottom;
		if (bottom) node.style.top = `${Math.round(bottom) + 8}px`;
	}

	export function focusInput() {
		input?.focus();
		input?.select();
	}

	function close() {
		focusCurrentMatch(view);
		onClose();
	}

	function step(delta: 1 | -1) {
		stepMatch(view, delta);
		tick++;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
		} else if (e.key === 'Enter' && e.target === input) {
			e.preventDefault();
			step(e.shiftKey ? -1 : 1);
		}
	}

	function doReplace() {
		replaceCurrent(view, replacement);
		tick++;
	}

	function doReplaceAll() {
		const n = replaceAll(view, replacement);
		tick++;
		notice = n ? $t('Replaced {n} in this note', { n }) : null;
	}

	function doReplaceInAllNotes() {
		// Not across a linked folder: that would rewrite many of its files at once.
		if (get(currentVaultCaps).kind === 'linked') {
			notice = $t('Replacing in all notes is not available in a linked folder');
			return;
		}
		const previous = otherNotes.map(({ memory }) => ({ id: memory.id, body: memory.bodyMarkdown }));
		const total = otherCount; // read before the updates below empty it
		const re = new RegExp(escapeRegExp(query), caseSensitive ? 'g' : 'gi');
		for (const { memory } of otherNotes) {
			updateMemoryObject(memory.id, { bodyMarkdown: memory.bodyMarkdown.replace(re, () => replacement) });
		}
		const inThisNote = replaceAll(view, replacement);
		tick++;
		confirmAll = false;
		notice = $t('Replaced {count} in {notes} notes', { count: total + inThisNote, notes: previous.length + (inThisNote ? 1 : 0) });
		pushUndo({
			label: $t('Replaced “{query}” in {count} other notes', { query, count: previous.length }),
			undo: () => {
				for (const p of previous) updateMemoryObject(p.id, { bodyMarkdown: p.body });
			}
		});
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div use:belowHeader class="find-bar k-menu" onkeydown={handleKeydown} role="search" aria-label={$t('Find in note')}>
	<div class="flex items-center gap-1">
		<!-- Phones: match case and replace sit behind one button, so the field keeps its width. -->
		<button
			class="k-icon-btn find-narrow !h-7 !w-7"
			class:active={showOptions || showReplace || caseSensitive}
			onclick={() => (showOptions = !showOptions)}
			aria-label={$t('Find options')}
			aria-expanded={showOptions}
		>
			<SlidersHorizontal class="h-3.5 w-3.5" />
		</button>
		<button
			class="k-icon-btn find-wide !h-7 !w-7"
			class:active={showReplace}
			onclick={() => (showReplace = !showReplace)}
			title={$t('Toggle replace (⌥⌘F)')}
			aria-label={$t('Toggle replace')}
			aria-pressed={showReplace}
		>
			<Replace class="h-3.5 w-3.5" />
		</button>
		<input
			bind:this={input}
			bind:value={query}
			use:autofocus={{ select: true }}
			type="text"
			placeholder={$t('Find in note')}
			aria-label={$t('Find')}
			class="find-input"
		/>
		<span class:find-count-empty={!query} class="find-count shrink-0 text-right text-xs tabular-nums text-[var(--color-text-faint)]">
			{#if query}{find.matches.length ? $t('{current} of {total}', { current: find.current + 1, total: find.matches.length }) : $t('No results')}{/if}
		</span>
		<button
			class="k-icon-btn find-wide !h-7 !w-7"
			class:active={caseSensitive}
			onclick={() => (caseSensitive = !caseSensitive)}
			title={$t('Match case')}
			aria-label={$t('Match case')}
			aria-pressed={caseSensitive}
		>
			<CaseSensitive class="h-4 w-4" />
		</button>
		<button class="k-icon-btn !h-7 !w-7" onclick={() => step(-1)} title={$t('Previous (⇧↵)')} aria-label={$t('Previous match')}>
			<ChevronUp class="h-4 w-4" />
		</button>
		<button class="k-icon-btn !h-7 !w-7" onclick={() => step(1)} title={$t('Next (↵)')} aria-label={$t('Next match')}>
			<ChevronDown class="h-4 w-4" />
		</button>
		<button class="k-icon-btn !h-7 !w-7" onclick={close} title={$t('Close (Esc)')} aria-label={$t('Close find')}>
			<X class="h-4 w-4" />
		</button>
	</div>

	{#if showOptions}
		<div class="find-narrow mt-1 flex items-center gap-1">
			<button class="k-btn k-btn-sm" class:active={caseSensitive} aria-pressed={caseSensitive} onclick={() => (caseSensitive = !caseSensitive)}>
				<CaseSensitive class="h-4 w-4" /> {$t('Match case')}
			</button>
			<button class="k-btn k-btn-sm" class:active={showReplace} aria-pressed={showReplace} onclick={() => (showReplace = !showReplace)}>
				<Replace class="h-3.5 w-3.5" /> {$t('Replace')}
			</button>
		</div>
	{/if}

	{#if showReplace}
		<div class="find-replace mt-1 flex items-center gap-1 pl-8">
			<input
				bind:value={replacement}
				type="text"
				placeholder={$t('Replace with')}
				aria-label={$t('Replace with')}
				class="find-input"
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						if (e.metaKey || e.ctrlKey) doReplaceAll();
						else doReplace();
					}
				}}
			/>
			<button class="k-btn k-btn-sm" onclick={doReplace} disabled={!find.matches.length}>{$t('Replace')}</button>
			<button class="k-btn k-btn-sm" onclick={doReplaceAll} disabled={!find.matches.length}>{$t('All')}</button>
		</div>
		{#if otherCount > 0}
			<div class="mt-1.5 flex items-center justify-between gap-2 pl-8 text-xs text-[var(--color-text-muted)]">
				{#if confirmAll}
					<span>{$t('Replace in {count} notes?', { count: otherNotes.length + (find.matches.length ? 1 : 0) })}</span>
					<span class="flex gap-1">
						<button class="k-btn k-btn-sm k-btn-ghost" onclick={() => (confirmAll = false)}>{$t('Cancel')}</button>
						<button class="k-btn k-btn-sm k-btn-primary" onclick={doReplaceInAllNotes}>{$t('Replace all')}</button>
					</span>
				{:else}
					<span>{$t.n(otherNotes.length, '{count} more in {n} other note', '{count} more in {n} other notes', { count: otherCount })}</span>
					<button class="k-btn k-btn-sm k-btn-ghost" onclick={() => (confirmAll = true)}>{$t('Replace in all notes…')}</button>
				{/if}
			</div>
		{/if}
	{/if}
	{#if notice}
		<p class="mt-1 pl-8 text-xs text-[var(--color-text-faint)]" role="status">{notice}</p>
	{/if}
</div>

<style>
	.find-bar {
		position: fixed;
		top: 3.25rem;
		right: 1rem;
		z-index: 40;
		width: min(28rem, calc(100vw - 2rem));
		padding: 0.375rem;
	}

	.find-input,
	.find-input:focus,
	.find-input:focus-visible {
		min-width: 0;
		flex: 1;
		height: 1.75rem;
		padding: 0 0.5rem;
		border: 1px solid var(--color-border) !important;
		border-radius: var(--radius-sm, 6px);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: 0.8125rem;
		outline: none !important;
		box-shadow: none !important;
	}

	.find-input:focus {
		border-color: var(--color-accent) !important;
	}

	.active {
		background: var(--color-active);
		color: var(--color-accent);
	}

	.find-count {
		min-width: 4rem;
	}

	.find-count-empty {
		min-width: 0;
	}

	.find-narrow {
		display: none;
	}

	/* A phone: the field gets the room (it was 36 px wide between five buttons). */
	@media (max-width: 640px) {
		.find-wide {
			display: none;
		}

		.find-narrow {
			display: flex;
		}

		.find-count {
			min-width: 0;
		}

		.find-replace {
			padding-left: 0;
		}
	}
</style>
