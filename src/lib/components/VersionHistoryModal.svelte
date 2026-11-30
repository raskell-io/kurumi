<script lang="ts">
	import { dialog } from '$lib/actions/overlay';
	import { fadeOut } from '$lib/motion';
	/**
	 * Per-note version history, reconstructed from the Automerge change log.
	 * Lists every point where the note's title/body/tags changed; selecting one
	 * previews it and offers a Restore (applied as a normal forward edit).
	 */
	import { getMemoryHistory, getMemoryObject, restoreMemoryVersion, type MemoryVersion } from '$lib/db';
	import { pushUndo } from '$lib/stores/undo';
	import { X, RotateCcw, Code, GitCompare } from 'lucide-svelte';
	import { diffLines, diffStat } from '$lib/agent/notes';
	import { formatMoment } from '$lib/dates/format';
	import MarkdownRenderer from './MarkdownRenderer.svelte';
	import { onMount } from 'svelte';
	import { t } from '$lib/i18n';

	interface Props {
		memoryId: string;
		onClose?: () => void;
		onRestored?: () => void;
	}
	let { memoryId, onClose, onRestored }: Props = $props();

	// Snapshot the note's history when the modal opens. memoryId is stable for
	// the modal's lifetime, so deriving just avoids the "initial value" warning.
	let versions = $derived<MemoryVersion[]>(getMemoryHistory(memoryId));
	let selectedIndex = $state(0);
	let selected = $derived<MemoryVersion | null>(versions[selectedIndex] ?? null);
	let listRef: HTMLUListElement | undefined = $state();

	function focusEntry(i: number) {
		const el = listRef?.querySelector<HTMLButtonElement>(`[data-index="${i}"]`);
		el?.focus();
		el?.scrollIntoView({ block: 'nearest' });
	}

	function select(i: number) {
		if (versions.length === 0) return;
		selectedIndex = Math.max(0, Math.min(versions.length - 1, i));
		focusEntry(selectedIndex);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			onClose?.();
		} else if (e.key === 'ArrowDown' || e.key === 'j') {
			e.preventDefault();
			select(selectedIndex + 1);
		} else if (e.key === 'ArrowUp' || e.key === 'k') {
			e.preventDefault();
			select(selectedIndex - 1);
		}
	}

	// Land keyboard focus on the version list so arrows work immediately
	onMount(() => focusEntry(0));

	// When, as people say it: "Today 10:47", "Yesterday 18:02", "Nov 12, 10:47".
	const when = (ts: number) => (ts ? formatMoment(ts) : $t('Unknown time'));
	// Two versions in one minute are told apart by their seconds.
	const labels = $derived(
		versions.map((v, i) => {
			const label = when(v.time);
			const same = (j: number) => versions[j] && v.time && when(versions[j].time) === label;
			return same(i - 1) || same(i + 1) ? formatMoment(v.time, { seconds: true }) : label;
		})
	);

	// A version's title is worth showing only where it isn't the note's title now.
	const currentTitle = $derived(versions[0]?.title ?? '');

	// The preview reads like Read mode; the Markdown is one click away.
	let showSource = $state(false);
	// What has changed in the note since the version being looked at (the newest is first in the list).
	let showChanges = $state(false);
	let changes = $derived(showChanges && selected && versions[0] && selected !== versions[0] ? diffLines(selected.bodyMarkdown ?? '', versions[0].bodyMarkdown ?? '', 2) : []);
	let changeCount = $derived(diffStat(changes));

	function doRestore() {
		if (!selected) return;
		const now = getMemoryObject(memoryId);
		const replaced = now ? { title: now.title, bodyMarkdown: now.bodyMarkdown, tags: [...(now.tags ?? [])] } : null;
		const restored = when(selected.time);
		if (replaced) pushUndo({ label: $t('Restored the version from {when}', { when: restored }), undo: () => restoreMemoryVersion(memoryId, replaced) });
		restoreMemoryVersion(memoryId, {
			title: selected.title,
			bodyMarkdown: selected.bodyMarkdown,
			tags: selected.tags
		});
		onRestored?.();
		onClose?.();
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class="k-dialog-backdrop history-backdrop" out:fadeOut|global
	onclick={() => onClose?.()}
	role="dialog"
	aria-modal="true"
	aria-labelledby="version-history-title"
	tabindex="-1"
>
	<div class="k-dialog modal" use:dialog={{ onClose: () => onClose?.(), escape: false }} onclick={(e) => e.stopPropagation()} role="document">
		<div class="header">
			<h2 id="version-history-title">{$t('Version history')}</h2>
			<button type="button" class="k-icon-btn" onclick={() => onClose?.()} aria-label={$t('Close')}>
				<X class="h-4 w-4" />
			</button>
		</div>

		{#if versions.length === 0}
			<div class="empty">{$t('No edit history recorded for this note yet.')}</div>
		{:else}
			<div class="layout">
				<ul class="list" bind:this={listRef} aria-label={$t('Versions')}>
					{#each versions as version, i (version.hash || version.index)}
						<li>
							<button
								type="button"
								class="k-row entry"
								class:focused={i === selectedIndex}
								data-index={i}
								aria-current={i === selectedIndex}
								onclick={() => (selectedIndex = i)}
							>
								<span class="entry-title">
									{labels[i]}
									{#if i === 0}<span class="k-badge k-badge-accent">{$t('Current')}</span>{/if}
								</span>
								{#if version.title !== currentTitle}
									<span class="entry-time">{$t('Titled “{title}”', { title: version.title || $t('Untitled') })}</span>
								{/if}
							</button>
						</li>
					{/each}
				</ul>

				<div class="preview">
					{#if selected}
						<div class="preview-head">
							<div class="min-w-0">
								<div class="preview-title">{selected.title || $t('Untitled')}</div>
								<div class="preview-meta">
									{labels[selectedIndex]}
									{#each selected.tags as tag}<span class="tag">#{tag}</span>{/each}
								</div>
							</div>
							<button
								type="button"
								class="k-btn k-btn-ghost source-toggle"
								aria-pressed={showChanges}
								onclick={() => (showChanges = !showChanges)}
								title={$t('Show what has changed since this version')}
								data-show-changes
							>
								<GitCompare class="h-3.5 w-3.5" /> {$t('Changes since')}
							</button>
							<button
								type="button"
								class="k-btn k-btn-ghost source-toggle"
								aria-pressed={showSource}
								onclick={() => (showSource = !showSource)}
								title={showSource ? $t('Show it as in Read mode') : $t('Show the Markdown')}
							>
								<Code class="h-3.5 w-3.5" /> Markdown
							</button>
						</div>
						{#if showChanges}
							{#if selected === versions[0]}
								<p class="body-empty">{$t('This is the note as it is now.')}</p>
							{:else if changes.length === 0}
								<p class="body-empty">{$t('The text is the same now as it was then.')}</p>
							{:else}
								<p class="change-summary">{$t('Since then: {added} lines added, {removed} removed. Restoring takes the note back.', { added: changeCount.added, removed: changeCount.removed })}</p>
								<pre class="body changes" data-version-changes>{#each changes as line}<span class={line.kind}>{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '} {line.text}
</span>{/each}</pre>
							{/if}
						{:else if !selected.bodyMarkdown?.trim()}
							<p class="body-empty">{$t('Empty')}</p>
						{:else if showSource}
							<pre class="body">{selected.bodyMarkdown}</pre>
						{:else}
							<!-- A preview: nothing in it is a way out of the dialog -->
							<div class="body rendered" inert>
								{#key selected.hash || selected.index}
									<MarkdownRenderer content={selected.bodyMarkdown} />
								{/key}
							</div>
						{/if}
					{/if}
				</div>
			</div>
		{/if}

		<div class="footer">
			<span class="hint">
				{#if versions.length > 0 && selectedIndex === 0}
					{$t('This is the current version')}
				{:else if versions.length > 0}
					{$t('Restoring adds a new edit — nothing is lost')}
				{/if}
			</span>
			<div class="actions">
				<button type="button" class="k-btn k-btn-ghost" onclick={() => onClose?.()}>{$t('Close')}</button>
				{#if versions.length > 0}
					<button
						type="button"
						class="k-btn k-btn-primary"
						onclick={doRestore}
						disabled={selectedIndex === 0}
					>
						<RotateCcw class="h-3.5 w-3.5" /> {$t('Restore')}
					</button>
				{/if}
			</div>
		</div>
	</div>
</div>

<style>
	.history-backdrop {
		z-index: 200;
	}

	@media (min-width: 768px) {
		.history-backdrop {
			align-items: center;
			padding-top: 1rem;
		}
	}

	.modal {
		display: flex;
		flex-direction: column;
		max-width: 56rem;
		max-height: 88vh;
		overflow: hidden;
	}

	.header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		padding: 0.75rem 0.75rem 0.75rem 1rem;
		border-bottom: 1px solid var(--color-border);
	}

	.header h2 {
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--color-text);
	}

	.empty {
		padding: 2.5rem 1.25rem;
		text-align: center;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}

	.layout {
		display: grid;
		grid-template-columns: 15rem 1fr;
		flex: 1;
		min-height: 20rem;
		overflow: hidden;
	}

	.list {
		list-style: none;
		margin: 0;
		padding: 0.375rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		border-right: 1px solid var(--color-border);
	}

	.entry {
		flex-direction: column;
		align-items: stretch;
		gap: 0.0625rem;
		width: 100%;
		text-align: left;
	}

	.entry:focus-visible {
		outline: none;
	}

	.entry-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.8125rem;
	}

	.entry-time {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.entry-title .k-badge {
		margin-left: 0.375rem;
		height: 1rem;
		font-size: 0.625rem;
	}

	.preview {
		display: flex;
		flex-direction: column;
		min-width: 0;
		padding: 1rem 1.25rem;
		overflow: hidden;
	}

	.preview-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
	}

	.source-toggle {
		flex-shrink: 0;
		font-size: 0.75rem;
	}

	.source-toggle[aria-pressed='true'] {
		background: var(--color-active, var(--color-hover));
		color: var(--color-text);
	}

	.body-empty {
		font-size: 0.875rem;
		font-style: italic;
		color: var(--color-text-faint);
	}

	.body.rendered {
		font-family: inherit;
		font-size: 0.9375rem;
		white-space: normal;
	}

	.preview-title {
		font-size: 1rem;
		font-weight: 600;
		color: var(--color-text);
	}

	.preview-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.5rem;
		margin: 0.125rem 0 0.75rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.tag {
		color: var(--color-ref-tag, var(--color-accent));
	}

	.change-summary {
		margin: 0;
		padding: 0.5rem 1rem 0;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.changes span {
		display: block;
	}

	.changes .add {
		background: color-mix(in srgb, #40a02b 12%, transparent);
		color: #2f8a1f;
	}

	.changes .remove {
		background: color-mix(in srgb, #d20f39 10%, transparent);
		color: #d20f39;
	}

	.body {
		flex: 1;
		margin: 0;
		overflow: auto;
		color: var(--color-text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.8125rem;
		line-height: 1.6;
		white-space: pre-wrap;
		word-wrap: break-word;
	}

	.footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.625rem 0.75rem 0.625rem 1rem;
		border-top: 1px solid var(--color-border);
	}

	.hint {
		min-width: 0;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.actions {
		display: flex;
		flex-shrink: 0;
		gap: 0.5rem;
	}

	@media (max-width: 640px) {
		.layout {
			grid-template-columns: 1fr;
			grid-template-rows: auto 1fr;
		}

		.list {
			max-height: 28vh;
			border-right: none;
			border-bottom: 1px solid var(--color-border);
		}

		.hint {
			display: none;
		}
	}
</style>
