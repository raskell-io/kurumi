<script lang="ts">
	import { markdownExcerpt } from '$lib/utils/excerpt';
	import {
		entities,
		people,
		relations,
		getAllTags,
		getAllLinks,
		getAllPeopleWithMetadata,
		getAllDatesWithEvents,
		getMemoryObjectsByTag,
		getMemoryObjectsByLink,
		getAllExtractedTopics,
		getAllExtractedProjects,
		getMemoryObjectsByTopic,
		getMemoryObjectsByProject,
		renameTag,
		mergeTags,
		restoreFromTagRenameSnapshot,
		renameTopic,
		mergeTopics,
		renameProject,
		mergeProjects,
		restoreFromStringArrayRenameSnapshot,
		renameOrganization,
		getAllOrganizations,
		getMemoryObjectsByOrganization,
		removeName,
		removeTag,
		topicIsOrganization,
		extractWikilinks,
		vaultLinkResolver,
		addMemoryObject,
		mergePeople,
		restoreFromPeopleMergeSnapshot,
		addPerson,
		deletePerson,
		addEvent,
		deleteEvent,
		todayIso,
		currentVaultCaps,
		people as peopleStore,
		events as eventsStore,
		actionItems,
		meetingSeries,
		memoryObjects
	} from '$lib/db';
	import { withWork } from '$lib/agenda';
	import { get } from 'svelte/store';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { t, msg } from '$lib/i18n';
	import { ArrowUpRight, Search, Tag, User, Calendar, Link, ChevronRight, ExternalLink, Globe, Hash, FolderKanban, Pencil, GitMerge, Plus, Check, X, Building2, Paperclip, FileQuestion, Trash2, Image as ImageIcon, FileText, AudioLines, FilePlus } from 'lucide-svelte';
	import { filesIn, filterPeople, lastFilters, matchesText, unwrittenLinks, type FileKind, type PeopleFilter } from '$lib/references';
	import PeopleFilterBar from '$lib/components/PeopleFilterBar.svelte';
	import { orgChart } from '$lib/people-links';
	import { openAttachment } from '$lib/attachments';
	import { pushUndo } from '$lib/stores/undo';
	import { autofocus } from '$lib/actions/autofocus';
	import AgendaView from '$lib/components/AgendaView.svelte';
	import ExportMenu from '$lib/components/ExportMenu.svelte';

	type TabType = 'tags' | 'people' | 'topics' | 'projects' | 'organizations' | 'dates' | 'links' | 'files' | 'unwritten';

	// Get initial values from URL params
	// ...or the tab last looked at while the app is open: coming back from a page finds the list one left.
	let initialTab = ($page.url.searchParams.get('tab') as TabType) || (lastFilters.tab as TabType | undefined) || 'tags';
	let initialItem = $page.url.searchParams.get('item');

	const tabs: { id: TabType; label: string; icon: typeof Tag }[] = [
		{ id: 'tags', label: msg('Tags'), icon: Tag },
		{ id: 'people', label: msg('People'), icon: User },
		{ id: 'topics', label: msg('Topics'), icon: Hash },
		{ id: 'projects', label: msg('Projects'), icon: FolderKanban },
		{ id: 'organizations', label: msg('Organizations'), icon: Building2 },
		{ id: 'dates', label: msg('Dates'), icon: Calendar },
		{ id: 'links', label: msg('Web links'), icon: Link },
		{ id: 'files', label: msg('Files'), icon: Paperclip },
		{ id: 'unwritten', label: msg('Unwritten'), icon: FileQuestion }
	];

	// Old person links (?tab=people&item=…) now go to the person page.
	if (initialTab === 'people' && initialItem) {
		goto(`/people/${encodeURIComponent(initialItem)}`, { replaceState: true });
	}

	let activeTab = $state<TabType>(initialTab);
	let expandedItem = $state<string | null>(initialItem);

	// Subscribe to stores to trigger reactivity
	let peopleData = $state(get(peopleStore));
	let eventsData = $state(get(eventsStore));
	$effect(() => {
		const unsubPeople = peopleStore.subscribe((p) => (peopleData = p));
		const unsubEvents = eventsStore.subscribe((e) => (eventsData = e));
		return () => {
			unsubPeople();
			unsubEvents();
		};
	});

	// Get all data with metadata - depends on store subscriptions for reactivity
	let allTags = $derived.by(() => {
		void $memoryObjects;
		return getAllTags();
	});
	// Topics and projects named on notes (typed as chips, or found when a recording was processed)
	// ...and the ones that have a record without a note naming them (made by connecting something to them).
	const withRecords = (named: { name: string; count: number }[], type: 'organization' | 'topic') => {
		const known = new Set(named.map((n) => n.name.toLowerCase()));
		return [...named, ...$entities.filter((e) => e.type === type && !known.has(e.name.toLowerCase())).map((e) => ({ name: e.name, count: 0 }))];
	};
	let allTopics = $derived.by(() => {
		void $memoryObjects;
		return withRecords(getAllExtractedTopics(), 'topic');
	});
	let allProjects = $derived.by(() => {
		void $memoryObjects;
		return getAllExtractedProjects();
	});
	let allOrganizations = $derived.by(() => {
		void $memoryObjects;
		return withRecords(getAllOrganizations(), 'organization');
	});
	// Files the notes hold, and links to notes nobody has written yet
	let allFiles = $derived(filesIn($memoryObjects));
	let allUnwritten = $derived.by(() => {
		const resolver = vaultLinkResolver($memoryObjects);
		return unwrittenLinks($memoryObjects, extractWikilinks, (target) => !!resolver.resolve(target));
	});
	const FILE_KINDS: { kind: FileKind; label: string; icon: typeof FileText }[] = [
		{ kind: 'pdf', label: msg('PDFs'), icon: FileText },
		{ kind: 'file', label: msg('Attachments'), icon: Paperclip },
		{ kind: 'audio', label: msg('Recordings'), icon: AudioLines },
		{ kind: 'image', label: msg('Images'), icon: ImageIcon }
	];

	function writeNote(target: string) {
		const note = addMemoryObject(target, '');
		if (note) goto(`/memory/${note.id}`);
	}
	let allPeople = $derived.by(() => {
		void peopleData; // Dependency trigger
		return getAllPeopleWithMetadata();
	});
	// Finding one in a long list: text for every kind of name, facets for people.
	let nameQuery = $state('');
	// Kept for the visit: following a name and coming back finds the list as it was left.
	let peopleFilter = $state<PeopleFilter>({ ...lastFilters.people });
	$effect(() => {
		lastFilters.people = { ...peopleFilter };
	});
	let placedPeople = $derived.by(() => {
		const chart = orgChart($people, $relations);
		const unplaced = new Set(chart.unplaced.map((p) => p.id));
		return new Set($people.filter((p) => !unplaced.has(p.id)).map((p) => p.name.toLowerCase()));
	});
	let shownPeople = $derived(filterPeople(allPeople, peopleFilter, placedPeople));
	// //dates and events from notes (what the calendar export contains)...
	let noteDates = $derived.by(() => {
		void eventsData; // Dependency trigger
		void $memoryObjects;
		return getAllDatesWithEvents();
	});
	// ...plus to-dos due and meetings coming up, for the agenda
	let allDates = $derived(withWork(noteDates, $actionItems, $meetingSeries, $memoryObjects));
	let allLinks = $derived(getAllLinks());

	// Group links by domain for categorized display
	let linksByDomain = $derived.by(() => {
		const grouped = new Map<string, { url: string; domain: string; count: number }[]>();
		for (const link of allLinks) {
			const existing = grouped.get(link.domain) || [];
			existing.push(link);
			grouped.set(link.domain, existing);
		}
		// Sort domains by total link count
		return Array.from(grouped.entries())
			.map(([domain, links]) => ({
				domain,
				links,
				totalCount: links.reduce((sum, l) => sum + l.count, 0)
			}))
			.sort((a, b) => b.totalCount - a.totalCount);
	});

	// Track expanded domains
	let expandedDomains = $state<Set<string>>(new Set());

	function toggleDomain(domain: string) {
		const newSet = new Set(expandedDomains);
		if (newSet.has(domain)) {
			newSet.delete(domain);
		} else {
			newSet.add(domain);
		}
		expandedDomains = newSet;
	}

	// Get memories for expanded item (tags and links only)
	let expandedMemories = $derived.by(() => {
		if (!expandedItem) return [];
		switch (activeTab) {
			case 'tags':
				return getMemoryObjectsByTag(expandedItem);
			case 'topics':
				return getMemoryObjectsByTopic(expandedItem);
			case 'projects':
				return getMemoryObjectsByProject(expandedItem);
			case 'organizations':
				return getMemoryObjectsByOrganization(expandedItem);
			case 'links':
				return getMemoryObjectsByLink(expandedItem);
			default:
				return [];
		}
	});

	function tabCount(tab: TabType): number {
		switch (tab) {
			case 'tags':
				return allTags.length;
			case 'people':
				return allPeople.length;
			case 'topics':
				return allTopics.length;
			case 'projects':
				return allProjects.length;
			case 'organizations':
				return allOrganizations.length;
			case 'files':
				return allFiles.length;
			case 'unwritten':
				return allUnwritten.length;
			case 'dates':
				return allDates.length;
			case 'links':
				return allLinks.length;
		}
	}

	function selectTab(tab: TabType) {
		nameQuery = '';
		lastFilters.tab = tab;
		activeTab = tab;
		expandedItem = null;
	}

	function toggleExpand(item: string) {
		expandedItem = expandedItem === item ? null : item;
	}

	function openMemory(memoryId: string) {
		goto(`/memory/${memoryId}`);
	}

	// ------------------------------------------------------------ tidying up, in place
	//
	// Rename one, or merge it into another: every note that uses it follows, and
	// one Undo (⌘Z) takes it back. Not in a read-only vault.

	type Named = 'tags' | 'topics' | 'projects' | 'organizations';
	let canCurate = $derived($currentVaultCaps.records && $currentVaultCaps.editNotes);
	let edit = $state<{ kind: Named | 'people'; name: string; mode: 'rename' | 'merge'; value: string } | null>(null);

	const sigil = (kind: Named | 'people') => (kind === 'tags' ? '#' : kind === 'people' ? '@' : '');
	const namesOf = (kind: Named | 'people'): string[] =>
		kind === 'tags'
			? allTags.map((x) => x.tag)
			: kind === 'topics'
				? allTopics.map((x) => x.name)
				: kind === 'projects'
					? allProjects.map((x) => x.name)
					: kind === 'organizations'
						? allOrganizations.map((x) => x.name)
						: allPeople.map((x) => x.name);

	function startEdit(kind: Named | 'people', name: string, mode: 'rename' | 'merge') {
		edit = edit?.kind === kind && edit.name === name && edit.mode === mode ? null : { kind, name, mode, value: mode === 'rename' ? name : '' };
	}

	/** What a merge could go into: the others of its kind, those matching what was typed first. */
	let mergeTargets = $derived.by(() => {
		if (!edit || edit.mode !== 'merge') return [];
		const typed = edit.value.trim().toLowerCase();
		const current = edit;
		return namesOf(current.kind)
			.filter((name) => name.toLowerCase() !== current.name.toLowerCase() && (!typed || name.toLowerCase().includes(typed)))
			.slice(0, 8);
	});

	function renameOrMerge(kind: Named, from: string, to: string, merged: boolean) {
		const label = merged ? $t('Merged {source} → {target}', { source: sigil(kind) + from, target: sigil(kind) + to }) : $t('Renamed {from} → {to}', { from: sigil(kind) + from, to: sigil(kind) + to });
		if (kind === 'tags') {
			const snapshot = merged ? mergeTags(from, to) : renameTag(from, to);
			if (snapshot) pushUndo({ label, undo: () => restoreFromTagRenameSnapshot(snapshot) });
		} else {
			const snapshot =
				kind === 'topics' ? (merged ? mergeTopics(from, to) : renameTopic(from, to)) : kind === 'organizations' ? renameOrganization(from, to) : merged ? mergeProjects(from, to) : renameProject(from, to);
			if (snapshot) pushUndo({ label, undo: () => restoreFromStringArrayRenameSnapshot(snapshot) });
		}
		if (expandedItem === from) expandedItem = to;
	}

	/** Off every note. A tag's word stays in the text, without its #. */
	function removeEverywhere(kind: Named, name: string) {
		const label = $t('Removed {name} from your notes', { name: sigil(kind) + name });
		if (kind === 'tags') {
			const snapshot = removeTag(name);
			if (snapshot) pushUndo({ label, undo: () => restoreFromTagRenameSnapshot(snapshot) });
		} else {
			const snapshot = removeName(kind, name);
			if (snapshot) pushUndo({ label, undo: () => restoreFromStringArrayRenameSnapshot(snapshot) });
		}
		if (expandedItem === name) expandedItem = null;
		edit = null;
	}

	/** A topic that is a company goes to Organizations. */
	function toOrganization(name: string) {
		const snapshot = topicIsOrganization(name);
		if (snapshot) pushUndo({ label: $t('{name} is an organization now', { name }), undo: () => restoreFromStringArrayRenameSnapshot(snapshot) });
	}

	function saveRename() {
		if (!edit || edit.mode !== 'rename' || edit.kind === 'people') return;
		const { kind, name } = edit;
		// A tag is one word: what can't be in one is dropped, as when typing it in a note.
		const to = kind === 'tags' ? edit.value.trim().replace(/^#/, '').toLowerCase().replace(/[^\p{L}\p{N}_/-]/gu, '') : edit.value.trim();
		edit = null;
		if (!to || to === name) return;
		// Renaming onto one that exists is a merge, and says so.
		const exists = namesOf(kind).some((n) => n.toLowerCase() === to.toLowerCase());
		renameOrMerge(kind, name, to, exists);
	}

	function mergeInto(target: string) {
		if (!edit || edit.mode !== 'merge') return;
		const { kind, name } = edit;
		edit = null;
		if (kind !== 'people') return renameOrMerge(kind, name, target, true);
		// People merge as contacts: one mentioned but never saved becomes one first.
		const person = (n: string) => allPeople.find((p) => p.name === n)?.person ?? addPerson(n);
		const snapshot = mergePeople(person(name).id, person(target).id);
		if (snapshot) pushUndo({ label: $t('Merged {source} → {target}', { source: `@${name}`, target: `@${target}` }), undo: () => restoreFromPeopleMergeSnapshot(snapshot) });
	}

	function editKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.stopPropagation();
			edit = null;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (edit?.mode === 'rename') saveRename();
			else if (mergeTargets.length > 0) mergeInto(mergeTargets[0]);
		}
	}

	// Adding what no note mentions yet: a person, an event.
	let adding = $state<'person' | 'event' | null>(null);
	let newName = $state('');
	let newDate = $state(todayIso());

	function addNew() {
		const name = newName.trim().replace(/^@/, '');
		if (!name) return;
		if (adding === 'person') {
			if (!allPeople.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
				const person = addPerson(name);
				pushUndo({ label: $t('Added {name}', { name: `@${name}` }), undo: () => deletePerson(person.id) });
			}
		} else if (adding === 'event' && /^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
			const event = addEvent(newDate, { title: name });
			pushUndo({ label: $t('Added {name}', { name }), undo: () => deleteEvent(event.id) });
		}
		newName = '';
		adding = null;
	}

</script>

<svelte:head>
	<title>{$t('References')} - Kurumi</title>
</svelte:head>

<div class="k-page">
	<header class="k-page-header">
		<div class="min-w-0">
			<h1 class="k-page-title">{$t('References')}</h1>
			<p class="k-page-subtitle">{$t('What your notes refer to: browse it, and rename or merge it in place')}</p>
		</div>
	</header>

	<div class="toolbar">
		<div class="k-segmented tabs" role="group" aria-label={$t('Reference type')}>
			{#each tabs as tab (tab.id)}
				<button aria-pressed={activeTab === tab.id} onclick={() => selectTab(tab.id)}>
					<tab.icon class="h-3.5 w-3.5" />
					{$t(tab.label)}
					<span class="tab-count">{tabCount(tab.id)}</span>
				</button>
			{/each}
		</div>

		<!-- Manage + export -->
		<div class="tab-actions">
			{#if activeTab === 'tags'}
				<a href="/tags" class="k-btn k-btn-ghost k-btn-sm">{$t('Manage')}</a>
				<ExportMenu type="tags" tags={allTags} />
			{:else if activeTab === 'people'}
				{#if canCurate}
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => ((adding = adding === 'person' ? null : 'person'), (newName = ''))} aria-expanded={adding === 'person'} data-add="person"><Plus class="h-3.5 w-3.5" />{$t('Add person')}</button>
				{/if}
				<a href="/people/chart" class="k-btn k-btn-ghost k-btn-sm">{$t('Org chart')}</a>
				<a href="/people" class="k-btn k-btn-ghost k-btn-sm">{$t('Manage')}</a>
				<ExportMenu type="people" people={allPeople} />
			{:else if activeTab === 'topics' || activeTab === 'projects'}
				<a href="/topics" class="k-btn k-btn-ghost k-btn-sm">{$t('Manage')}</a>
			{:else if activeTab === 'dates'}
				{#if canCurate}
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => ((adding = adding === 'event' ? null : 'event'), (newName = ''))} aria-expanded={adding === 'event'} data-add="event"><Plus class="h-3.5 w-3.5" />{$t('Add event')}</button>
				{/if}
				<ExportMenu type="dates" dates={noteDates} />
			{:else if activeTab === 'links'}
				<ExportMenu type="links" links={allLinks} />
			{/if}
		</div>
	</div>

	<div class="content">
		{#if adding && ((adding === 'person' && activeTab === 'people') || (adding === 'event' && activeTab === 'dates'))}
			<form class="add-form" onsubmit={(e) => { e.preventDefault(); addNew(); }}>
				{#if adding === 'event'}
					<input type="date" class="k-input date" bind:value={newDate} aria-label={$t('Date')} />
				{/if}
				<input
					class="k-input"
					bind:value={newName}
					use:autofocus
					placeholder={adding === 'person' ? $t('Full name') : $t('What is happening')}
					aria-label={adding === 'person' ? $t('Full name') : $t('What is happening')}
					onkeydown={(e) => e.key === 'Escape' && (adding = null)}
				/>
				<button type="submit" class="k-btn k-btn-primary k-btn-sm" disabled={!newName.trim()}>{$t('Add')}</button>
				<button type="button" class="k-btn k-btn-ghost k-btn-sm" onclick={() => (adding = null)}>{$t('Cancel')}</button>
			</form>
		{/if}

		<!-- Tags, topics and projects: names on notes, tidied the same way -->
		{#if activeTab === 'tags' || activeTab === 'topics' || activeTab === 'projects' || activeTab === 'organizations'}
			{@const kind = activeTab}
			{@const every = kind === 'tags' ? allTags.map((x) => ({ name: x.tag, count: x.count })) : kind === 'topics' ? allTopics : kind === 'organizations' ? allOrganizations : allProjects}
			{@const items = every.filter((x) => matchesText(nameQuery, x.name))}
			{#if every.length > 7}
				<label class="name-search">
					<Search class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)]" />
					<input type="search" bind:value={nameQuery} placeholder={$t('Search this list …')} aria-label={$t('Search this list')} data-filter-names />
					{#if nameQuery.trim()}<span class="found">{$t('{shown} of {total}', { shown: items.length, total: every.length })}</span>{/if}
				</label>
			{/if}
			{#if every.length > 0 && items.length === 0}
				<p class="no-match">{$t('Nothing here matches “{query}”.', { query: nameQuery.trim() })}</p>
			{:else if items.length === 0}
				<div class="k-empty">
					{#if kind === 'tags'}
						<Tag />
						<p class="k-empty-title">{$t('No tags yet')}</p>
						<p>{$t('Use #tag in your notes to create tags.')}</p>
					{:else if kind === 'topics'}
						<Hash />
						<p class="k-empty-title">{$t('No topics yet')}</p>
						<p>{$t('Topics are found when a recording or meeting is processed.')}</p>
					{:else if kind === 'organizations'}
						<Building2 />
						<p class="k-empty-title">{$t('No organizations yet')}</p>
						<p>{$t('Companies named in recordings land here. A topic that is really a company can be moved over from Topics.')}</p>
					{:else}
						<FolderKanban />
						<p class="k-empty-title">{$t('No projects yet')}</p>
						<p>{$t('Add a project to a note with the chips under its title.')}</p>
					{/if}
				</div>
			{:else}
				<ul class="items-list">
					{#each items as item (item.name)}
						{@const isOpen = expandedItem === item.name}
						{@const editing = edit?.kind === kind && edit.name === item.name ? edit : null}
						<li data-ref={item.name}>
							<div class="k-row ref-row" class:open={isOpen}>
								{#if editing?.mode === 'rename'}
									<span class="rename">
										{#if kind === 'tags'}<span class="tag-hash">#</span>{/if}
										<input class="k-input" bind:value={editing.value} use:autofocus={{ select: true }} onkeydown={editKeydown} aria-label={$t('New name')} />
										<button class="k-icon-btn" onclick={saveRename} aria-label={$t('Save')} title={$t('Save')}><Check class="h-3.5 w-3.5" /></button>
										<button class="k-icon-btn" onclick={() => (edit = null)} aria-label={$t('Cancel')} title={$t('Cancel')}><X class="h-3.5 w-3.5" /></button>
									</span>
								{:else}
									<button class="ref-toggle" onclick={() => toggleExpand(item.name)} aria-expanded={isOpen}>
										<ChevronRight class="chevron h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)] {isOpen ? 'expanded' : ''}" />
										<span class="item-name">{#if kind === 'tags'}<span class="tag-hash">#</span>{/if}{item.name}</span>
										<span class="item-count">{$t.n(item.count, '{n} note', '{n} notes')}</span>
									</button>
									{#if kind === 'organizations' || kind === 'topics'}
										<a class="k-icon-btn" href="/{kind}/{encodeURIComponent(item.name)}" aria-label={$t('Open the page of {name}', { name: item.name })} title={$t('Open its page')} data-action="open"><ArrowUpRight class="h-3.5 w-3.5" /></a>
									{/if}
									{#if canCurate}
										<span class="row-actions">
											<button class="k-icon-btn" onclick={() => startEdit(kind, item.name, 'rename')} aria-label={$t('Rename')} title={$t('Rename')} data-action="rename"><Pencil class="h-3.5 w-3.5" /></button>
											{#if items.length > 1}
												<button class="k-icon-btn" onclick={() => startEdit(kind, item.name, 'merge')} aria-pressed={editing?.mode === 'merge'} aria-label={$t('Merge into another')} title={$t('Merge into another')} data-action="merge"><GitMerge class="h-3.5 w-3.5" /></button>
											{/if}
											{#if kind === 'topics'}
												<button class="k-icon-btn" onclick={() => toOrganization(item.name)} aria-label={$t('This is an organization')} title={$t('This is an organization')} data-action="organization"><Building2 class="h-3.5 w-3.5" /></button>
											{/if}
											<button class="k-icon-btn" onclick={() => removeEverywhere(kind, item.name)} aria-label={$t('Remove from all notes')} title={kind === 'tags' ? $t('Remove from all notes (the word stays, without its #)') : $t('Remove from all notes')} data-action="remove"><Trash2 class="h-3.5 w-3.5" /></button>
										</span>
									{/if}
								{/if}
							</div>
							{#if editing?.mode === 'merge'}
								{@render mergePicker(sigil(kind))}
							{/if}
							{#if isOpen}
								<ul class="notes-list">
									{#each expandedMemories as memory (memory.id)}
										<li>
											<button class="k-row note-item" onclick={() => openMemory(memory.id)}>
												<span class="note-title">{memory.title || $t('Untitled')}</span>
												<span class="note-preview">{markdownExcerpt(memory.bodyMarkdown, 100)}</span>
											</button>
										</li>
									{/each}
								</ul>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}

			<!-- Files: what the notes hold, by kind; the name opens the file, the note names open the note -->
		{:else if activeTab === 'files'}
			{#if allFiles.length === 0}
				<div class="k-empty">
					<Paperclip />
					<p class="k-empty-title">{$t('No files yet')}</p>
					<p>{$t('Paste or drop a file, an image or a recording into a note and it is listed here.')}</p>
				</div>
			{:else}
				{#each FILE_KINDS as group (group.kind)}
					{@const files = allFiles.filter((f) => f.kind === group.kind)}
					{#if files.length > 0}
						<h2 class="group-title"><group.icon class="h-3.5 w-3.5" />{$t(group.label)} <span class="item-count">{files.length}</span></h2>
						<ul class="items-list">
							{#each files as file (file.ref)}
								<li data-file={file.name}>
									<div class="k-row ref-row">
										<button class="ref-toggle" onclick={() => (file.kind === 'pdf' || file.kind === 'file' ? openAttachment(file.ref, file.name) : openMemory(file.notes[0].id))}>
											<span class="item-name">{file.name || $t('Untitled')}</span>
										</button>
										<span class="in-notes">
											{#each file.notes.slice(0, 3) as note (note.id)}
												<a href="/memory/{note.id}">{note.title || $t('Untitled')}</a>
											{/each}
											{#if file.notes.length > 3}<span>+{file.notes.length - 3}</span>{/if}
										</span>
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				{/each}
			{/if}

			<!-- Unwritten: [[links]] to notes that don't exist yet -->
		{:else if activeTab === 'unwritten'}
			{#if allUnwritten.length === 0}
				<div class="k-empty">
					<FileQuestion />
					<p class="k-empty-title">{$t('Every link leads somewhere')}</p>
					<p>{$t('A [[link]] to a note you haven’t written yet shows up here, ready to be written.')}</p>
				</div>
			{:else}
				<ul class="items-list">
					{#each allUnwritten as link (link.target)}
						<li data-unwritten={link.target}>
							<div class="k-row ref-row">
								<span class="ref-toggle">
									<span class="item-name">{link.target}</span>
								</span>
								<span class="in-notes">
									{#each link.notes.slice(0, 3) as note (note.id)}
										<a href="/memory/{note.id}">{note.title || $t('Untitled')}</a>
									{/each}
									{#if link.notes.length > 3}<span>+{link.notes.length - 3}</span>{/if}
								</span>
								{#if $currentVaultCaps.createNotes}
									<button class="k-btn k-btn-sm" onclick={() => writeNote(link.target)} data-action="write"><FilePlus class="h-3.5 w-3.5" />{$t('Write it')}</button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			{/if}

			<!-- People Tab: each row opens the person page -->
		{:else if activeTab === 'people'}
			{#if allPeople.length === 0}
				<div class="k-empty">
					<User />
					<p class="k-empty-title">{$t('No people yet')}</p>
					<p>{$t('Use @Full Name in your notes to mention people.')}</p>
				</div>
			{:else}
				{#if allPeople.length > 7}
					<PeopleFilterBar people={allPeople} bind:filter={peopleFilter} shown={shownPeople.length} chart={placedPeople.size > 0} />
				{/if}
				{#if shownPeople.length === 0}
					<p class="no-match">{$t('Nobody fits. Clear the filter to see everyone.')}</p>
				{/if}
				<ul class="items-list">
					{#each shownPeople as person (person.name)}
						{@const merging = edit?.kind === 'people' && edit.name === person.name}
						<li data-ref={person.name}>
							<div class="k-row ref-row">
								<a class="ref-toggle" href="/people/{encodeURIComponent(person.name)}">
									<User class="h-4 w-4 shrink-0 text-[var(--color-ref-person)]" />
									<span class="item-name">@{person.name}</span>
									<span class="quick-info">{[person.person?.title, person.person?.company].filter(Boolean).join(' · ') || (person.person?.email ?? '')}</span>
									<span class="item-count">{$t.n(person.count, '{n} note', '{n} notes')}</span>
								</a>
								{#if canCurate && allPeople.length > 1}
									<span class="row-actions">
										<button class="k-icon-btn" onclick={() => startEdit('people', person.name, 'merge')} aria-pressed={merging} aria-label={$t('Merge into another')} title={$t('Merge into another')} data-action="merge"><GitMerge class="h-3.5 w-3.5" /></button>
									</span>
								{/if}
							</div>
							{#if merging}
								{@render mergePicker('@')}
							{/if}
						</li>
					{/each}
				</ul>
			{/if}

			<!-- Dates Tab - Using AgendaView -->
		{:else if activeTab === 'dates'}
			<AgendaView dates={allDates} />

			<!-- Links Tab -->
		{:else if activeTab === 'links'}
			{#if allLinks.length === 0}
				<div class="k-empty">
					<Link />
					<p class="k-empty-title">{$t('No web links yet')}</p>
					<p>{$t('Web addresses in your notes are listed here. Links between notes are under each note, and in the graph.')}</p>
				</div>
			{:else}
				<ul class="items-list">
					{#each linksByDomain as domainGroup (domainGroup.domain)}
						{@const domainOpen = expandedDomains.has(domainGroup.domain)}
						<li>
							<button class="k-row item-header" class:open={domainOpen} onclick={() => toggleDomain(domainGroup.domain)} aria-expanded={domainOpen}>
								<ChevronRight class="chevron h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)] {domainOpen ? 'expanded' : ''}" />
								<Globe class="h-4 w-4 shrink-0 text-[var(--color-text-faint)]" />
								<span class="item-name">{domainGroup.domain}</span>
								<span class="item-count">{$t.n(domainGroup.links.length, '{n} link', '{n} links')}</span>
							</button>
							{#if domainOpen}
								<ul class="nested">
									{#each domainGroup.links as link (link.url)}
										{@const linkOpen = expandedItem === link.url}
										<li>
											<!-- Toggle and external link are siblings: no <a> inside <button> -->
											<div class="k-row link-row" class:open={linkOpen}>
												<button class="link-toggle" onclick={() => toggleExpand(link.url)} aria-expanded={linkOpen}>
													<ChevronRight class="chevron h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)] {linkOpen ? 'expanded' : ''}" />
													<span class="link-url-text">{link.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</span>
													<span class="item-count">{link.count}</span>
												</button>
												<a
													href={link.url}
													target="_blank"
													rel="noopener noreferrer"
													class="k-icon-btn external-link"
													title={$t('Open link')}
													aria-label={$t('Open link')}
												>
													<ExternalLink class="h-3.5 w-3.5" />
												</a>
											</div>
											{#if linkOpen}
												<ul class="notes-list">
													{#each expandedMemories as memory (memory.id)}
														<li>
															<button class="k-row note-item" onclick={() => openMemory(memory.id)}>
																<span class="note-title">{memory.title || $t('Untitled')}</span>
																<span class="note-preview">{markdownExcerpt(memory.bodyMarkdown, 100)}</span>
															</button>
														</li>
													{/each}
												</ul>
											{/if}
										</li>
									{/each}
								</ul>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		{/if}
	</div>
</div>

{#snippet mergePicker(mark: string)}
	{#if edit}
		<div class="merge">
			<label>
				<span>{$t('Merge {name} into', { name: mark + edit.name })}</span>
				<input class="k-input" bind:value={edit.value} use:autofocus onkeydown={editKeydown} placeholder={$t('Type to find')} aria-label={$t('Merge into')} />
			</label>
			<div class="merge-targets">
				{#each mergeTargets as target (target)}
					<button class="k-chip" onclick={() => mergeInto(target)} data-merge-target={target}>{mark}{target}</button>
				{:else}
					<span class="none">{$t('Nothing matches.')}</span>
				{/each}
			</div>
			<p>{$t('Every note that uses it follows. Undo takes it back.')}</p>
		</div>
	{/if}
{/snippet}

<style>
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 1.25rem;
	}

	.tabs {
		max-width: 100%;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.tabs::-webkit-scrollbar {
		display: none;
	}

	.tabs > button {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.375rem;
		white-space: nowrap;
	}

	.tab-count {
		font-size: 0.6875rem;
		color: var(--color-text-faint);
		font-variant-numeric: tabular-nums;
	}

	.tab-actions {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.25rem;
		margin-left: auto;
	}

	.tab-actions a {
		text-decoration: none;
	}

	.content {
		min-height: 400px;
	}

	/* Rows bleed into the gutter so text aligns with the page title */
	.items-list {
		margin: 0 -0.625rem;
		padding: 0;
		list-style: none;
	}

	.item-header {
		width: 100%;
		text-align: left;
	}

	.tabs {
		flex-wrap: wrap;
	}

	.group-title {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		margin: 1rem 0 0.25rem;
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-muted);
	}

	.in-notes {
		display: flex;
		flex-shrink: 1;
		gap: 0.5rem;
		min-width: 0;
		overflow: hidden;
		font-size: 0.75rem;
		white-space: nowrap;
		color: var(--color-text-faint);
	}

	.in-notes a {
		overflow: hidden;
		max-width: 10rem;
		text-overflow: ellipsis;
		color: var(--color-text-muted);
		text-decoration: none;
	}

	.in-notes a:hover {
		color: var(--color-text);
		text-decoration: underline;
	}

	/* A row with its actions beside it: the name opens it, the buttons tidy it */
	.ref-row {
		gap: 0.25rem;
		padding-top: 0;
		padding-bottom: 0;
	}

	.ref-toggle {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		min-height: 2rem;
		color: inherit;
		text-align: left;
		text-decoration: none;
	}

	.row-actions {
		display: flex;
		flex-shrink: 0;
		opacity: 0;
	}

	.ref-row:hover .row-actions,
	.ref-row:focus-within .row-actions,
	.row-actions:has([aria-pressed='true']) {
		opacity: 1;
	}

	@media (hover: none) {
		.row-actions {
			opacity: 1;
		}
	}

	.rename {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.25rem;
		padding: 0.125rem 0 0.125rem 1.375rem;
	}

	.rename .k-input,
	.merge .k-input,
	.add-form .k-input {
		height: 1.875rem;
		font-size: 0.875rem;
	}

	.rename .k-input {
		flex: 1;
		min-width: 0;
	}

	.merge {
		display: grid;
		gap: 0.375rem;
		margin: 0.125rem 0 0.5rem 1.375rem;
		padding: 0.5rem 0.625rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.merge label {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		color: var(--color-text);
	}

	.merge label .k-input {
		flex: 1;
		min-width: 8rem;
	}

	.merge-targets {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}

	.merge p {
		margin: 0;
		font-size: 0.75rem;
	}

	.name-search {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		height: 2rem;
		margin-bottom: 0.75rem;
		padding: 0 0.625rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.name-search:focus-within {
		border-color: var(--color-accent);
	}

	.name-search input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: 0;
		background: transparent;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.name-search .found,
	.no-match {
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.no-match {
		padding: 0.5rem 0.25rem;
	}

	.add-form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		margin-bottom: 0.75rem;
	}

	.add-form .k-input {
		flex: 1;
		min-width: 10rem;
	}

	.add-form .k-input.date {
		flex: 0 0 auto;
		min-width: 0;
	}

	.ref-row.open,
	.item-header.open,
	.link-row.open {
		background: var(--color-hover);
	}

	.item-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		font-weight: 500;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.tag-hash {
		margin-right: 0.0625rem;
		color: var(--color-ref-tag);
	}

	.quick-info {
		flex-shrink: 1;
		min-width: 0;
		max-width: 40%;
		overflow: hidden;
		font-size: 0.75rem;
		color: var(--color-text-faint);
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.item-count {
		flex-shrink: 0;
		font-size: 0.75rem;
		color: var(--color-text-faint);
		font-variant-numeric: tabular-nums;
	}

	/* Second level (links within a domain, notes within an item) */
	.nested,
	.notes-list {
		margin: 0.125rem 0 0.5rem 1.375rem;
		padding: 0 0 0 0.375rem;
		border-left: 1px solid var(--color-border);
		list-style: none;
	}

	.note-item {
		width: 100%;
		text-align: left;
	}

	.note-title {
		flex-shrink: 0;
		max-width: 55%;
		overflow: hidden;
		font-weight: 500;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.note-preview {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		font-size: 0.75rem;
		color: var(--color-text-faint);
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.link-row {
		gap: 0.25rem;
		padding-right: 0.25rem;
	}

	.link-toggle {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.625rem;
		min-width: 0;
		text-align: left;
	}

	.link-url-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.external-link {
		color: var(--color-text-faint);
	}

	@media (max-width: 640px) {
		.toolbar {
			flex-direction: column;
			align-items: stretch;
		}

		.tab-actions {
			margin-left: 0;
			justify-content: flex-end;
		}

		.note-preview {
			display: none;
		}

		.note-title {
			flex: 1;
			max-width: none;
		}
	}
</style>
