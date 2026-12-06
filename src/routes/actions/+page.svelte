<script lang="ts">
	import { autofocus } from '$lib/actions/autofocus';
	import {
		actionItems,
		memoryObjects,
		projects,
		addActionItem,
		updateActionItem,
		updateActionItemStatus,
		deleteActionItem,
		restoreActionItem,
		completeRecurring,
		todayIso,
		type ActionItem,
		type ActionItemStatus,
		type Recurrence
	} from '$lib/db';
	import { pushUndo } from '$lib/stores/undo';
	import { dueInfo as dueLabel } from '$lib/utils/due';
	import ActionBoard from '$lib/components/ActionBoard.svelte';
	import DoneToggle from '$lib/components/ui/DoneToggle.svelte';
	import DueChip from '$lib/components/ui/DueChip.svelte';
	import KeyHints from '$lib/components/ui/KeyHints.svelte';
	import { myNames, isWaitingFor, waitingByPerson } from '$lib/work';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import {
		ArrowUpRight,
		Check,
		CircleCheck,
		CircleSlash,
		Pencil,
		Play,
		Plus,
		Repeat,
		RotateCcw,
		Square,
		SquareCheck,
		Trash2,
		X,
		List,
		Columns3,
		MoreHorizontal
	} from 'lucide-svelte';
	import { menu } from '$lib/actions/overlay';
	import { popOut } from '$lib/motion';
	import { onMount } from 'svelte';
	import { t, msg } from '$lib/i18n';

	const RECURRENCE_OPTIONS: Array<{ value: Recurrence; label: string }> = [
		{ value: 'none', label: msg('One-off') },
		{ value: 'daily', label: msg('Daily') },
		{ value: 'weekly', label: msg('Weekly') },
		{ value: 'monthly', label: msg('Monthly') },
		{ value: 'yearly', label: msg('Yearly') }
	];
	const RECURRENCE_BADGE: Record<Exclude<Recurrence, 'none'>, { text: string; title: string }> = {
		daily: { text: msg('daily'), title: msg('Repeats daily') },
		weekly: { text: msg('weekly'), title: msg('Repeats weekly') },
		monthly: { text: msg('monthly'), title: msg('Repeats monthly') },
		yearly: { text: msg('yearly'), title: msg('Repeats yearly') }
	};

	// Filter tabs. "Active" (open + in progress) is the default so the
	// list reads as a to-do list; finished work is one click away.
	// Active: your open items. Waiting for: open items assigned to others
	// (see $lib/work), grouped by person.
	type Filter = 'active' | 'waiting' | 'closed' | 'all';
	const FILTERS: Array<{ value: Filter; label: string }> = [
		{ value: 'active', label: msg('Active') },
		{ value: 'waiting', label: msg('Waiting for') },
		{ value: 'closed', label: msg('Completed') },
		{ value: 'all', label: msg('All') }
	];
	let filter = $state<Filter>(
		(['active', 'waiting', 'closed', 'all'] as const).find((f) => f === $page.url.searchParams.get('filter')) ?? 'active'
	);

	function setFilter(next: Filter) {
		if (filter === next) return;
		filter = next;
		// Selection and cursor refer to rows that may no longer be visible.
		clearSelection();
		focusIndex = -1;
	}

	// List or board (Kanban) layout, remembered per device.
	const VIEW_KEY = 'kurumi-actions-view';
	let view = $state<'list' | 'board'>('list');
	onMount(() => {
		try {
			if (localStorage.getItem(VIEW_KEY) === 'board') view = 'board';
		} catch {
			// Storage unavailable: default to the list.
		}
	});
	function setView(next: 'list' | 'board') {
		view = next;
		clearSelection();
		try {
			localStorage.setItem(VIEW_KEY, next);
		} catch {
			// Not persisted; fine.
		}
	}

	// Project / assignee filters. Projects come from the source note.
	let projectFilter = $state('');
	let assigneeFilter = $state('');
	let memoryById = $derived(new Map($memoryObjects.map((m) => [m.id, m])));
	// Projects an item is in: set directly, or through its source note.
	function itemProjects(item: ActionItem): string[] {
		const direct = item.projectId ? $projects.find((p) => p.id === item.projectId)?.name : undefined;
		if (direct) return [direct];
		return item.memoryObjectId ? (memoryById.get(item.memoryObjectId)?.projects ?? []) : [];
	}
	let projectOptions = $derived(
		[...new Set($actionItems.flatMap((i) => itemProjects(i)))].sort((a, b) => a.localeCompare(b))
	);
	let assigneeOptions = $derived(
		[...new Set($actionItems.flatMap((i) => (i.assignee ? [i.assignee] : [])))].sort((a, b) =>
			a.localeCompare(b)
		)
	);
	let visibleItems = $derived(
		$actionItems.filter(
			(i) =>
				(!projectFilter || itemProjects(i).includes(projectFilter)) &&
				(!assigneeFilter || i.assignee === assigneeFilter)
		)
	);

	type Group = { key: string; label: string; status: ActionItemStatus; items: ActionItem[] };

	let groups = $derived.by<Group[]>(() => {
		const open: ActionItem[] = [];
		const inProgress: ActionItem[] = [];
		const done: ActionItem[] = [];
		const cancelled: ActionItem[] = [];
		if (filter === 'waiting') {
			return waitingByPerson(visibleItems, $myNames).map((g) => ({
				key: `person:${g.person}`,
				label: g.person,
				status: 'open' as const,
				items: g.items
			}));
		}
		for (const item of visibleItems) {
			// Active is your own work; others' open items are under Waiting for.
			if (filter === 'active' && isWaitingFor(item, $myNames)) continue;
			if (item.status === 'open') open.push(item);
			else if (item.status === 'in_progress') inProgress.push(item);
			else if (item.status === 'done') done.push(item);
			else cancelled.push(item);
		}
		const all: Group[] = [
			{ key: 'open', label: $t('Open'), status: 'open', items: open },
			{ key: 'in_progress', label: $t('In progress'), status: 'in_progress', items: inProgress },
			{ key: 'done', label: $t('Done'), status: 'done', items: done },
			{ key: 'cancelled', label: $t('Canceled'), status: 'cancelled', items: cancelled }
		];
		if (filter === 'active') return all.slice(0, 2);
		if (filter === 'closed') return all.slice(2);
		return all;
	});

	let totalOpen = $derived($actionItems.filter((i) => i.status === 'open').length);
	let totalInProgress = $derived($actionItems.filter((i) => i.status === 'in_progress').length);
	let totalClosed = $derived($actionItems.length - totalOpen - totalInProgress);
	let totalWaiting = $derived($actionItems.filter((i) => isWaitingFor(i, $myNames)).length);
	let filterCounts = $derived<Record<Filter, number>>({
		active: totalOpen + totalInProgress - totalWaiting,
		waiting: totalWaiting,
		closed: totalClosed,
		all: $actionItems.length
	});

	function isActive(item: ActionItem): boolean {
		return item.status === 'open' || item.status === 'in_progress';
	}

	// Flat ordered list matching the rendered groups, used by bulk and
	// keyboard navigation so "next item" is deterministic.
	let flatOrder = $derived(groups.flatMap((g) => g.items));

	// Selection set for bulk operations. Holds action item ids.
	let selected = $state<Set<string>>(new Set());
	let selectionSize = $derived(selected.size);

	function isSelected(id: string): boolean {
		return selected.has(id);
	}

	// Phones: a row's actions behind one button (four icons took a line of their own).
	let actionsFor = $state<string | null>(null);

	function toggleSelected(id: string) {
		const next = new Set(selected);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		selected = next;
	}

	function clearSelection() {
		selected = new Set();
	}

	function selectAll() {
		selected = new Set(flatOrder.map((i) => i.id));
	}

	// Keyboard focus — index into flatOrder. -1 means nothing focused.
	let focusIndex = $state(-1);
	let focusedId = $derived<string | null>(
		focusIndex >= 0 && focusIndex < flatOrder.length ? flatOrder[focusIndex].id : null
	);

	// Keep the keyboard cursor visible while moving through long lists.
	$effect(() => {
		if (!focusedId) return;
		document
			.querySelector(`[data-row-id="${CSS.escape(focusedId)}"]`)
			?.scrollIntoView({ block: 'nearest' });
	});

	// Look up the source memory's title for display.
	function memoryTitle(id: string): string {
		return $memoryObjects.find((m) => m.id === id)?.title || $t('Untitled');
	}

	// Human due-date label + tone. Only active items get overdue/today
	// colouring; a finished item's due date is just history.
	const today = todayIso();

	function dueInfo(iso: string, active: boolean) {
		return dueLabel(iso, active, today);
	}

	// --- Status transitions with undo -------------------------------------

	function changeStatus(item: ActionItem, next: ActionItemStatus, label: string) {
		const previousStatus = item.status;
		updateActionItemStatus(item.id, next);
		pushUndo({
			label,
			undo: () => updateActionItemStatus(item.id, previousStatus)
		});
	}

	function toggleDone(item: ActionItem) {
		if (item.status === 'done') {
			changeStatus(item, 'open', $t('Reopened to-do'));
		} else if (item.recurrence !== 'none') {
			// Recurring: mark this occurrence done AND spawn the next one.
			// Undo is best-effort — we restore the original status but
			// leave the new occurrence in place (deleting it could lose
			// user edits if they modified it already).
			const previousStatus = item.status;
			completeRecurring(item.id);
			pushUndo({
				label: $t('Completed recurring item'),
				undo: () => updateActionItemStatus(item.id, previousStatus)
			});
		} else {
			changeStatus(item, 'done', $t('Marked done'));
		}
	}

	// Board drag/arrow moves. Done goes through toggleDone so recurring
	// items spawn their next occurrence.
	function moveTo(item: ActionItem, status: ActionItemStatus) {
		if (status === 'done') toggleDone(item);
		else if (status === 'in_progress') startProgress(item);
		else reopenItem(item);
	}

	function startProgress(item: ActionItem) {
		changeStatus(item, 'in_progress', $t('Marked in progress'));
	}

	function cancelItem(item: ActionItem) {
		changeStatus(item, 'cancelled', $t('Canceled to-do'));
	}

	function reopenItem(item: ActionItem) {
		changeStatus(item, 'open', $t('Reopened to-do'));
	}

	function remove(item: ActionItem) {
		// Capture full state before deleting so undo can restore it
		// with the same id and cross-references.
		const snapshot: ActionItem = { ...item };
		deleteActionItem(item.id);
		pushUndo({
			label: $t('Deleted "{text}"', { text: `${item.text.slice(0, 40)}${item.text.length > 40 ? '…' : ''}` }),
			undo: () => restoreActionItem(snapshot)
		});
	}

	// --- Bulk operations --------------------------------------------------

	function bulkMarkDone() {
		const targets = flatOrder.filter((i) => selected.has(i.id));
		if (targets.length === 0) return;
		const snapshots = targets.map((i) => ({ id: i.id, status: i.status }));
		for (const target of targets) {
			updateActionItemStatus(target.id, 'done');
		}
		pushUndo({
			label: $t('Marked {n} done', { n: targets.length }),
			undo: () => {
				for (const s of snapshots) updateActionItemStatus(s.id, s.status);
			}
		});
		clearSelection();
	}

	function bulkCancel() {
		const targets = flatOrder.filter((i) => selected.has(i.id));
		if (targets.length === 0) return;
		const snapshots = targets.map((i) => ({ id: i.id, status: i.status }));
		for (const target of targets) {
			updateActionItemStatus(target.id, 'cancelled');
		}
		pushUndo({
			label: $t.n(targets.length, 'Canceled {n} items', 'Canceled {n} items'),
			undo: () => {
				for (const s of snapshots) updateActionItemStatus(s.id, s.status);
			}
		});
		clearSelection();
	}

	function bulkDelete() {
		const targets = flatOrder.filter((i) => selected.has(i.id));
		if (targets.length === 0) return;
		const snapshots = targets.map((i) => ({ ...i }));
		for (const target of targets) {
			deleteActionItem(target.id);
		}
		pushUndo({
			label: $t.n(targets.length, 'Deleted {n} items', 'Deleted {n} items'),
			undo: () => {
				for (const snap of snapshots) restoreActionItem(snap);
			}
		});
		clearSelection();
	}

	// --- Keyboard navigation ---------------------------------------------
	//
	// Standard j/k (or arrow) moves focus, Space toggles selection, Enter
	// opens the source memory, e edits, x marks done, Delete deletes.
	// Handlers no-op when typing in form controls (edit form, create
	// form) and when a modifier is held, so global shortcuts like Cmd+D
	// or Cmd+K don't also act on the focused row.

	function handlePageKeydown(e: KeyboardEvent) {
		const target = e.target as HTMLElement | null;
		if (!target) return;
		if (
			target.tagName === 'INPUT' ||
			target.tagName === 'TEXTAREA' ||
			target.tagName === 'SELECT' ||
			target.isContentEditable
		) {
			return;
		}
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		// Let a focused button/link handle its own activation keys.
		if ((e.key === 'Enter' || e.key === ' ') && target.closest('button, a')) return;
		if (view === 'board' || flatOrder.length === 0) return;

		switch (e.key) {
			case 'j':
			case 'ArrowDown':
				e.preventDefault();
				focusIndex = Math.min(flatOrder.length - 1, focusIndex < 0 ? 0 : focusIndex + 1);
				break;
			case 'k':
			case 'ArrowUp':
				e.preventDefault();
				focusIndex = Math.max(0, focusIndex < 0 ? 0 : focusIndex - 1);
				break;
			case ' ': {
				e.preventDefault();
				if (focusedId) toggleSelected(focusedId);
				break;
			}
			case 'Enter': {
				if (!focusedId) return;
				const current = flatOrder[focusIndex];
				if (current?.memoryObjectId) {
					e.preventDefault();
					goto(`/memory/${current.memoryObjectId}`);
				}
				break;
			}
			case 'x':
			case 'X': {
				e.preventDefault();
				const current = flatOrder[focusIndex];
				if (current) toggleDone(current);
				break;
			}
			case 'e':
			case 'E': {
				e.preventDefault();
				const current = flatOrder[focusIndex];
				if (current) startEdit(current);
				break;
			}
			case 'Delete':
			case 'd':
			case 'D': {
				e.preventDefault();
				const current = flatOrder[focusIndex];
				if (current) {
					remove(current);
					focusIndex = Math.min(focusIndex, flatOrder.length - 2);
				}
				break;
			}
			case 'Escape': {
				if (selectionSize > 0) {
					e.preventDefault();
					clearSelection();
				} else if (focusIndex >= 0) {
					focusIndex = -1;
				}
				break;
			}
		}
	}

	onMount(() => {
		window.addEventListener('keydown', handlePageKeydown);
		return () => window.removeEventListener('keydown', handlePageKeydown);
	});

	// ---- Inline edit state ----
	// A single editingId at a time keeps the UI simple and avoids having
	// to manage N edit buffers. When editing, local state is bufferred
	// until the user saves or cancels.
	let editingId = $state<string | null>(null);
	let editText = $state('');
	let editAssignee = $state('');
	let editDueDate = $state('');
	let editRecurrence = $state<Recurrence>('none');

	function startEdit(item: ActionItem) {
		editingId = item.id;
		editText = item.text;
		editAssignee = item.assignee ?? '';
		editDueDate = item.dueDate ?? '';
		editRecurrence = item.recurrence ?? 'none';
	}

	function cancelEdit() {
		editingId = null;
		editText = '';
		editAssignee = '';
		editDueDate = '';
		editRecurrence = 'none';
	}

	function saveEdit() {
		if (!editingId) return;
		const trimmedText = editText.trim();
		if (!trimmedText) {
			// Empty text == delete (undoable, like any other delete)
			const item = $actionItems.find((i) => i.id === editingId);
			if (item) remove(item);
		} else {
			updateActionItem(editingId, {
				text: trimmedText,
				assignee: editAssignee.trim() || null,
				dueDate: editDueDate.trim() || null,
				recurrence: editRecurrence
			});
		}
		cancelEdit();
	}

	function handleEditKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			saveEdit();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			cancelEdit();
		}
	}

	// ---- Create form state ----
	let showCreate = $state(false);
	let newText = $state('');
	let newAssignee = $state('');
	let newDueDate = $state('');
	let newRecurrence = $state<Recurrence>('none');

	let createInput: HTMLInputElement | undefined = $state();

	function openCreate() {
		showCreate = true;
		newText = '';
		newAssignee = '';
		newDueDate = '';
		newRecurrence = 'none';
	}

	function cancelCreate() {
		showCreate = false;
		newText = '';
		newAssignee = '';
		newDueDate = '';
		newRecurrence = 'none';
	}

	function submitCreate() {
		const trimmed = newText.trim();
		if (!trimmed) return;
		addActionItem({
			text: trimmed,
			assignee: newAssignee.trim() || null,
			dueDate: newDueDate.trim() || null,
			recurrence: newRecurrence
		});
		// Stay in the form for rapid capture: clear the text (keep assignee,
		// due date and recurrence for a batch) and refocus. Escape finishes.
		newText = '';
		createInput?.focus();
	}

	function handleCreateKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			submitCreate();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			cancelCreate();
		}
	}
</script>

<svelte:head>
	<title>{$t('To-dos')} - Kurumi</title>
</svelte:head>

<div class="k-page" class:board-page={view === 'board'}>
	<header class="k-page-header k-page-narrow">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('To-dos')}</h1>
			<p class="k-page-subtitle">
				{$t('{n} open', { n: totalOpen })}
				{#if totalInProgress > 0}· {$t('{n} in progress', { n: totalInProgress })}{/if}
				{#if totalClosed > 0}· {$t('{n} completed', { n: totalClosed })}{/if}
			</p>
		</div>
		<div class="flex shrink-0 items-center gap-1">
			{#if view === 'list' && $actionItems.length > 0}
				<KeyHints>
					<span><kbd class="k-kbd">j</kbd> <kbd class="k-kbd">k</kbd> {$t('next, previous')}</span>
					<span><kbd class="k-kbd">Space</kbd> {$t('select')}</span>
					<span><kbd class="k-kbd">x</kbd> {$t('mark done')}</span>
					<span><kbd class="k-kbd">e</kbd> {$t('edit')}</span>
					<span><kbd class="k-kbd">d</kbd> {$t('delete')}</span>
					<span><kbd class="k-kbd">↵</kbd> {$t('open the note it came from')}</span>
				</KeyHints>
			{/if}
			<!-- While the form is open its own Cancel and Create stand in for this. -->
			{#if !showCreate}
				<button class="k-btn k-btn-primary" onclick={openCreate}>
					<Plus class="h-4 w-4" />
					{$t('New to-do')}
				</button>
			{/if}
		</div>
	</header>

	{#if $actionItems.length > 0}
		<div class="k-page-narrow mb-4 flex flex-wrap items-center gap-2">
			<div class="k-segmented" role="group" aria-label={$t('Layout')}>
				<button class="inline-flex items-center gap-1.5" onclick={() => setView('list')} aria-pressed={view === 'list'}>
					<List class="h-3.5 w-3.5" /> {$t('List')}
				</button>
				<button class="inline-flex items-center gap-1.5" onclick={() => setView('board')} aria-pressed={view === 'board'}>
					<Columns3 class="h-3.5 w-3.5" /> {$t('Board')}
				</button>
			</div>
			{#if view === 'list'}
				<div class="k-segmented" role="group" aria-label={$t('Filter')}>
					{#each FILTERS as f (f.value)}
						<button
							class="inline-flex items-center gap-1.5"
							onclick={() => setFilter(f.value)}
							aria-pressed={filter === f.value}
						>
							{$t(f.label)}
							<span class="text-xs tabular-nums text-[var(--color-text-faint)]">{filterCounts[f.value]}</span>
						</button>
					{/each}
				</div>
			{/if}
			{#if projectOptions.length > 0}
				<select class="k-input !h-8 !w-auto !py-0 text-sm" bind:value={projectFilter} aria-label={$t('Filter by project')}>
					<option value="">{$t('All projects')}</option>
					{#each projectOptions as project (project)}<option value={project}>{project}</option>{/each}
				</select>
			{/if}
			{#if assigneeOptions.length > 0}
				<select class="k-input !h-8 !w-auto !py-0 text-sm" bind:value={assigneeFilter} aria-label={$t('Filter by assignee')}>
					<option value="">{$t('Anyone')}</option>
					{#each assigneeOptions as person (person)}<option value={person}>{person}</option>{/each}
				</select>
			{/if}
		</div>
	{/if}

	{#if selectionSize > 0}
		<div class="k-bulk-bar" role="toolbar" aria-label={$t('Bulk actions')}>
			<span class="px-2 text-xs font-medium tabular-nums text-[var(--color-text)]">
				{$t('{n} selected', { n: selectionSize })}
			</span>
			<button class="k-btn k-btn-ghost k-btn-sm" onclick={bulkMarkDone}>
				<Check class="h-3.5 w-3.5" />
				{$t('Mark done')}
			</button>
			<button class="k-btn k-btn-ghost k-btn-sm" onclick={bulkCancel}>
				<CircleSlash class="h-3.5 w-3.5" />
				{$t('Cancel')}
			</button>
			<button class="k-btn k-btn-ghost k-btn-danger k-btn-sm" onclick={bulkDelete}>
				<Trash2 class="h-3.5 w-3.5" />
				{$t('Delete')}
			</button>
			<span class="ml-auto flex items-center gap-1">
				<button
					class="k-btn k-btn-ghost k-btn-sm"
					onclick={selectAll}
					disabled={selectionSize === flatOrder.length}
				>
					{$t('Select all')}
				</button>
				<button class="k-icon-btn" onclick={clearSelection} title={$t('Clear selection (Esc)')} aria-label={$t('Clear selection')}>
					<X class="h-4 w-4" />
				</button>
			</span>
		</div>
	{/if}

	{#if showCreate}
		<div class="k-card mb-4 p-2 shadow-[var(--shadow-sm)]">
						<input
				type="text"
				bind:this={createInput}
				bind:value={newText}
				placeholder={$t('What needs to be done?')}
				onkeydown={handleCreateKeydown}
				class="k-input border-transparent shadow-none focus:border-transparent focus:shadow-none"
				aria-label={$t('To-do')}
				use:autofocus
			/>
			<div class="form-row create-row">
				<input
					type="text"
					bind:value={newAssignee}
					placeholder={$t('Assignee')}
					onkeydown={handleCreateKeydown}
					class="k-input h-8"
					aria-label={$t('Assignee')}
				/>
				<input
					type="date"
					bind:value={newDueDate}
					onkeydown={handleCreateKeydown}
					class="k-input h-8"
					aria-label={$t('Due date')}
				/>
				<select bind:value={newRecurrence} onkeydown={handleCreateKeydown} class="k-input h-8" aria-label={$t('Repeat')}>
					{#each RECURRENCE_OPTIONS as opt (opt.value)}
						<option value={opt.value}>{$t(opt.label)}</option>
					{/each}
				</select>
				<span class="form-buttons">
					<button class="k-btn k-btn-ghost" onclick={cancelCreate}>{$t('Cancel')}</button>
					<button class="k-btn k-btn-primary" onclick={submitCreate} disabled={!newText.trim()}>
						{$t('Create')}
					</button>
				</span>
			</div>
		</div>
	{/if}

	{#if $actionItems.length === 0 && !showCreate}
		<div class="k-empty">
			<CircleCheck />
			<p class="k-empty-title">{$t('No to-dos yet')}</p>
			<p>{$t('To-dos are extracted from meetings, or you can add your own.')}</p>
			<button class="k-btn mt-2" onclick={openCreate}>
				<Plus class="h-4 w-4" />
				{$t('New to-do')}
			</button>
		</div>
	{:else if view === 'board'}
		<ActionBoard
			items={visibleItems}
			{memoryTitle}
			onMove={moveTo}
			onOpenSource={(id) => goto(`/memory/${id}`)}
		/>
	{:else if flatOrder.length === 0 && $actionItems.length > 0}
		<div class="k-empty">
			<CircleCheck />
			<p class="k-empty-title">{filter === 'active' ? $t('All caught up') : $t('Nothing here')}</p>
			<p>
				{filter === 'active'
					? $t('Every to-do is done, canceled, or with someone else.')
					: filter === 'waiting'
						? $t('Open items assigned to other people show up here. Set your own name in Settings → Profile.')
						: $t('Completed and canceled items will show up here.')}
			</p>
		</div>
	{:else}
		{#each groups as group (group.key)}
			{#if group.items.length > 0}
				<section>
					<h2 class="k-section-title">
						{group.label}
						<span class="tabular-nums font-normal">{group.items.length}</span>
					</h2>
					<ul class="items" class:has-selection={selectionSize > 0}>
						{#each group.items as item (item.id)}
							<li
								class="k-row item"
								class:closed={!isActive(item)}
								class:done={item.status === 'done'}
								class:editing={editingId === item.id}
								class:focused={focusedId === item.id}
								class:selected={isSelected(item.id)}
								data-row-id={item.id}
							>
								<button
									class="select-box"
									onclick={() => toggleSelected(item.id)}
									aria-label={isSelected(item.id) ? $t('Deselect') : $t('Select')}
									aria-pressed={isSelected(item.id)}
								>
									{#if isSelected(item.id)}
										<SquareCheck class="h-4 w-4" />
									{:else}
										<Square class="h-4 w-4" />
									{/if}
								</button>
								<span class="status">
									<DoneToggle
										status={item.status}
										onclick={() => toggleDone(item)}
										title={item.status === 'done' ? $t('Mark as open') : $t('Mark as done (x)')}
										label={item.status === 'done' ? $t('Mark as open') : $t('Mark as done')}
									/>
								</span>

								{#if editingId === item.id}
									<div class="edit-form">
																				<input
											type="text"
											bind:value={editText}
											onkeydown={handleEditKeydown}
											class="k-input h-8"
											aria-label={$t('To-do')}
											use:autofocus
										/>
										<div class="form-row">
											<input
												type="text"
												bind:value={editAssignee}
												placeholder={$t('Assignee')}
												onkeydown={handleEditKeydown}
												class="k-input h-8"
												aria-label={$t('Assignee')}
											/>
											<input
												type="date"
												bind:value={editDueDate}
												onkeydown={handleEditKeydown}
												class="k-input h-8"
												aria-label={$t('Due date')}
											/>
											<select bind:value={editRecurrence} onkeydown={handleEditKeydown} class="k-input h-8" aria-label={$t('Repeat')}>
												{#each RECURRENCE_OPTIONS as opt (opt.value)}
													<option value={opt.value}>{$t(opt.label)}</option>
												{/each}
											</select>
											<span class="form-buttons">
												<button class="k-btn k-btn-ghost" onclick={cancelEdit}>{$t('Cancel')}</button>
												<button class="k-btn k-btn-primary" onclick={saveEdit}>{$t('Save')}</button>
											</span>
										</div>
									</div>
								{:else}
									<div class="body">
										<p class="text">{item.text}</p>
										{#if item.assignee || item.memoryObjectId}
											<div class="meta">
												{#if item.assignee}
													<span class="assignee">@{item.assignee}</span>
												{/if}
												{#if item.memoryObjectId}
													<a class="source" href="/memory/{item.memoryObjectId}">
														<ArrowUpRight class="h-3 w-3 shrink-0" />
														<span class="truncate">{memoryTitle(item.memoryObjectId)}</span>
													</a>
												{/if}
											</div>
										{/if}
									</div>

									<div class="badges">
										{#if item.recurrence && item.recurrence !== 'none'}
											<span class="k-badge capitalize" title={$t(RECURRENCE_BADGE[item.recurrence].title)}>
												<Repeat class="h-3 w-3" />
												{$t(RECURRENCE_BADGE[item.recurrence].text)}
											</span>
										{/if}
										{#if item.dueDate}
											<DueChip date={item.dueDate} active={isActive(item)} {today} />
										{/if}
									</div>

									<div class="row-actions">
										<button class="k-icon-btn" onclick={() => startEdit(item)} title={$t('Edit (e)')} aria-label={$t('Edit')}>
											<Pencil class="h-4 w-4" />
										</button>
										{#if item.status === 'open'}
											<button class="k-icon-btn" onclick={() => startProgress(item)} title={$t('Start')} aria-label={$t('Mark in progress')}>
												<Play class="h-4 w-4" />
											</button>
										{/if}
										{#if item.status === 'cancelled'}
											<button class="k-icon-btn" onclick={() => reopenItem(item)} title={$t('Reopen')} aria-label={$t('Reopen')}>
												<RotateCcw class="h-4 w-4" />
											</button>
										{:else if item.status !== 'done'}
											<button class="k-icon-btn" onclick={() => cancelItem(item)} title={$t('Cancel')} aria-label={$t('Cancel')}>
												<CircleSlash class="h-4 w-4" />
											</button>
										{/if}
										<button class="k-icon-btn danger" onclick={() => remove(item)} title={$t('Delete (d)')} aria-label={$t('Delete')}>
											<Trash2 class="h-4 w-4" />
										</button>
									</div>
									<div class="row-more relative">
										<button
											class="k-icon-btn"
											onclick={() => (actionsFor = actionsFor === item.id ? null : item.id)}
											aria-label={$t('Actions for {name}', { name: item.text })}
											aria-haspopup="menu"
											aria-expanded={actionsFor === item.id}
										>
											<MoreHorizontal class="h-4 w-4" />
										</button>
										{#if actionsFor === item.id}
											<div
												class="k-menu absolute right-0 top-full z-30 mt-1 w-48"
												style="--pop-origin: top right"
												role="menu"
												aria-label={$t('To-do actions')}
												use:menu={{ onClose: () => (actionsFor = null) }}
												out:popOut
											>
												<button class="k-menu-item" role="menuitem" onclick={() => { actionsFor = null; startEdit(item); }}><Pencil class="h-4 w-4" /> {$t('Edit')}</button>
												{#if item.status === 'open'}
													<button class="k-menu-item" role="menuitem" onclick={() => { actionsFor = null; startProgress(item); }}><Play class="h-4 w-4" /> {$t('Mark in progress')}</button>
												{/if}
												{#if item.status === 'cancelled'}
													<button class="k-menu-item" role="menuitem" onclick={() => { actionsFor = null; reopenItem(item); }}><RotateCcw class="h-4 w-4" /> {$t('Reopen')}</button>
												{:else if item.status !== 'done'}
													<button class="k-menu-item" role="menuitem" onclick={() => { actionsFor = null; cancelItem(item); }}><CircleSlash class="h-4 w-4" /> {$t('Cancel')}</button>
												{/if}
												<button class="k-menu-item" role="menuitem" onclick={() => { actionsFor = null; toggleSelected(item.id); }}>
													<SquareCheck class="h-4 w-4" /> {isSelected(item.id) ? $t('Deselect') : $t('Select')}
												</button>
												<div class="k-menu-sep"></div>
												<button class="k-menu-item danger" role="menuitem" onclick={() => { actionsFor = null; remove(item); }}><Trash2 class="h-4 w-4" /> {$t('Delete')}</button>
											</div>
										{/if}
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		{/each}
	{/if}
</div>

<style>
	/* The board needs more room than the list's reading width. */
	.board-page {
		max-width: max(var(--page-width), 76rem);
	}

	.items {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.item {
		align-items: flex-start;
		gap: 0.5rem;
		padding-top: 0.4375rem;
		padding-bottom: 0.4375rem;
		/* Keep the cursor clear of the sticky bulk bar when scrolling */
		scroll-margin: 4rem 0 1rem;
	}

	.item.editing {
		background: var(--color-hover);
	}

	/* Leading controls: selection checkbox (revealed on hover / when a
	   selection exists) and the status circle that toggles done. */
	.select-box,
	.status {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.25rem;
		height: 1.375rem;
		flex-shrink: 0;
		color: var(--color-text-faint);
	}

	.select-box {
		margin-left: -0.25rem;
		opacity: 0;
	}

	.select-box:hover {
		color: var(--color-accent);
	}

	.item:hover .select-box,
	.item.focused .select-box,
	.item.selected .select-box,
	.has-selection .select-box,
	.select-box:focus-visible {
		opacity: 1;
	}

	.item.selected .select-box {
		color: var(--color-accent);
	}

	.body {
		flex: 1;
		min-width: 0;
		padding-top: 0.0625rem;
	}

	.text {
		line-height: 1.4;
		overflow-wrap: anywhere;
	}

	.item.closed .text {
		color: var(--color-text-muted);
	}

	.item.done .text {
		text-decoration: line-through;
		text-decoration-color: var(--color-text-faint);
	}

	.meta {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		min-width: 0;
		margin-top: 0.125rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.assignee {
		flex-shrink: 0;
		color: var(--color-text-muted);
	}

	.source {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		min-width: 0;
		color: inherit;
		text-decoration: none;
	}

	.source:hover {
		color: var(--color-accent);
	}

	.badges {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		flex-shrink: 0;
		padding-top: 0.0625rem;
	}

	/* Row actions appear on hover / keyboard focus, over the row's end, so
	   the row and its due date use the page's full width; always on touch. */
	.item {
		position: relative;
	}

	.row-actions {
		position: absolute;
		top: 0.25rem;
		right: 0.375rem;
		display: flex;
		align-items: center;
		gap: 0.125rem;
		padding-left: 1.5rem;
		border-radius: var(--radius-md);
		background: linear-gradient(to right, transparent, var(--row-surface) 1.25rem);
		--row-surface: color-mix(in srgb, var(--color-text) 6%, var(--color-bg));
		opacity: 0;
		pointer-events: none;
	}

	.item.selected .row-actions {
		--row-surface: color-mix(in srgb, var(--color-accent) 14%, var(--color-bg));
	}

	.item:hover .row-actions,
	.item.focused .row-actions,
	.row-actions:focus-within {
		opacity: 1;
		pointer-events: auto;
	}

	.row-actions .danger:hover {
		color: var(--color-danger);
	}

	/* Inline create / edit forms */
	.edit-form {
		display: flex;
		flex: 1;
		min-width: 0;
		flex-direction: column;
		gap: 0.375rem;
	}

	.form-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}

	/* The create form: a clear gap under the to-do field, so its focus ring
	   never runs into the row of fields below. */
	.create-row {
		margin-top: 0.5rem;
		padding: 0 0.25rem 0.25rem;
	}

	.form-row > .k-input {
		flex: 1 1 8rem;
		width: auto;
		min-width: 0;
	}

	.form-buttons {
		display: flex;
		gap: 0.25rem;
		margin-left: auto;
	}

	@media (hover: none) {
		.select-box,
		.row-actions {
			opacity: 1;
		}

		.row-actions {
			position: static;
			padding-left: 0;
			background: none;
			pointer-events: auto;
		}
	}

	.row-more {
		display: none;
	}

	/* Phones: one control in front (the circle; the selection box only while
	   selecting), the text, and one line under it with the due date and the
	   source note; the actions behind one button. Three to-dos used to fill
	   the screen. */
	@media (max-width: 639px) {
		.item:not(.editing) {
			display: grid;
			grid-template-columns: auto auto minmax(0, 1fr) auto;
			grid-template-areas:
				'status text text more'
				'. badges meta more';
			align-items: center;
			column-gap: 0.5rem;
			row-gap: 0.125rem;
		}

		.item:not(.editing) .body {
			display: contents;
		}

		.item:not(.editing) .status { grid-area: status; }
		.item:not(.editing) .text { grid-area: text; }
		.item:not(.editing) .meta { grid-area: meta; margin-top: 0; }
		.item:not(.editing) .badges { grid-area: badges; justify-self: start; }
		.item:not(.editing) .row-more { grid-area: more; display: block; }

		.item:not(.editing) .row-actions {
			display: none;
		}

		.items:not(.has-selection) .item:not(.editing) .select-box {
			display: none;
		}

		.items.has-selection .item:not(.editing) {
			grid-template-columns: auto auto auto minmax(0, 1fr) auto;
			grid-template-areas:
				'select status text text more'
				'. . badges meta more';
		}

		.item:not(.editing) .select-box { grid-area: select; }

		.item.editing {
			flex-wrap: wrap;
		}
	}
</style>
