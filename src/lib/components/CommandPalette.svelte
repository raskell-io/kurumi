<script lang="ts">
	import { markdownExcerpt, notePreview } from '$lib/utils/excerpt';
	import { wikilinkLabel } from '$lib/wikilinks';
	import { createExampleVault, createHomeExampleVault, EXAMPLE_VAULT_NAME, HOME_EXAMPLE_VAULT_NAME } from '$lib/example-vault';
	import { generateWeeklyReview } from '$lib/weekly-review';
	import { livingQueryFor } from '$lib/living-notes';
	import { pluginCommands, runPluginCommand } from '$lib/plugins/host';
	import { search } from '$lib/search';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		addMemoryObject,
		addMeetingMemo,
		folders,
		memoryObjects,
		vaults,
		currentVaultId,
		setCurrentVault,
		addVault,
		transcribeMemoryAudio,
		todayIso,
		addFolder,
		openFolderAsDatabase,
		getMemoryObject,
		setLivingNote,
		addCanvas,
		currentVaultCaps,
		docVaults
	} from '$lib/db';
	import { storeBlob } from '$lib/db/blob-store';
	import { getIconById } from '$lib/icons/vault-icons';
	import { syncState } from '$lib/sync/status';
	import { exportVaultAsMarkdown, type MarkdownExportFormat } from '$lib/utils/markdown-export';
	import {
		triggerVoiceCapture,
		triggerMeetingCapture,
		triggerUploadRecording
	} from '$lib/stores/snackbar';
	import { Search, Cloud, CloudOff, Download } from 'lucide-svelte';
	import { deviceDialog } from '$lib/sync/devices';
	import { reportDialog } from '$lib/diagnostics';
	import { markStep } from '$lib/guide';

	// First steps: "find something again" is done by having been here.
	markStep('search');
	import { recentNoteIds, pinnedTabIds, togglePinTab } from '$lib/stores/workspace';
	import NoteIcon from './NoteIcon.svelte';
	import { labsEnabled, LAB_PAGES } from '$lib/stores/labs';
	import { t, msg } from '$lib/i18n';

	interface Props {
		onClose: () => void;
		onShowTemplatePicker?: () => void;
	}

	let { onClose, onShowTemplatePicker }: Props = $props();

	let showCreateVaultModal = $state(false);
	let newVaultName = $state('');

	async function handleMarkdownExport(format: MarkdownExportFormat) {
		// A vault of the document; a linked folder is Markdown files already.
		const vault = $docVaults.find((v) => v.id === $currentVaultId);
		if (!vault) return;

		const vaultMemories = $memoryObjects.filter((m) => m.vaultId === vault.id);
		const vaultFolders = $folders.filter((f) => f.vaultId === vault.id);

		await exportVaultAsMarkdown(vaultMemories, vaultFolders, vault, { format });
		onClose();
	}

	interface Command {
		id: string;
		type: 'action' | 'note' | 'folder' | 'vault';
		title: string;
		description?: string;
		icon?: string;
		vaultIconId?: string; // For vault items, the icon ID from the vault icons library
		vaultIconImage?: string; // For vault items with an uploaded logo
		noteIcon?: string; // For notes with a page icon (emoji or image)
		action: () => void;
	}

	// Not offered in a linked folder ($lib/linked): creating notes, the
	// document's records and tools, and exporting what is already files.
	const NOT_IN_LINKED = new Set([
		'new-note', 'new-voice-memo', 'new-meeting', 'upload-recording', 'new-canvas', 'new-database', 'new-from-template',
		'weekly-review', 'daily-note', 'actions', 'proposals', 'drafts', 'review', 'tags-manage', 'topics-manage',
		'projects', 'meetings', 'decisions', 'questions', 'people', 'templates',
		'export-vanilla', 'export-hugo', 'export-zola'
	]);

	const actions: Command[] = [
		{
			id: 'new-note',
			type: 'action',
			title: msg('New note'),
			description: msg('Create a new note'),
			icon: 'plus',
			action: () => {
				const memory = addMemoryObject();
				goto(`/memory/${memory.id}`);
				onClose();
			}
		},
		{
			id: 'link-folder',
			type: 'action',
			title: msg('Link a folder as a vault'),
			description: msg('Show a folder of Markdown notes as a vault, read where it is (desktop app)'),
			icon: 'vault',
			action: () => {
				onClose();
				// The vault menu owns the dialog (VaultSelector).
				window.dispatchEvent(new Event('kurumi-link-folder'));
			}
		},
		{
			id: 'new-voice-memo',
			type: 'action',
			title: msg('Record voice memo'),
			description: msg('Capture a quick audio note'),
			icon: 'plus',
			action: () => {
				onClose();
				triggerVoiceCapture.set(true);
			}
		},
		{
			id: 'new-meeting',
			type: 'action',
			title: msg('Record meeting'),
			description: msg('Long-form recording with structured summary'),
			icon: 'plus',
			action: () => {
				onClose();
				triggerMeetingCapture.set(true);
			}
		},
		{
			id: 'upload-recording',
			type: 'action',
			title: msg('Upload audio/video file'),
			description: msg('Import an existing recording for transcription'),
			icon: 'plus',
			action: () => {
				onClose();
				triggerUploadRecording.set(true);
			}
		},
		{
			id: 'new-canvas',
			type: 'action',
			title: msg('New canvas'),
			description: msg('Cards, notes and links on a board, with connections'),
			icon: 'plus',
			action: () => {
				onClose();
				goto(`/canvas/${addCanvas().id}`);
			}
		},
		{
			id: 'new-database',
			type: 'action',
			title: msg('New database'),
			description: msg('A table, board, gallery or calendar of notes with properties'),
			icon: 'folder',
			action: () => {
				onClose();
				const folder = addFolder('New database');
				goto(`/database/${openFolderAsDatabase(folder.id).id}`);
			}
		},
		{
			id: 'highlights',
			type: 'action',
			title: msg('Study highlights'),
			description: msg('Every highlighted passage across your notes and PDFs, in one place'),
			icon: 'read',
			action: () => {
				onClose();
				goto('/read/highlights');
			}
		},
		{
			id: 'weekly-review',
			type: 'action',
			title: msg('Write weekly review'),
			description: msg("A note looking back at last week and ahead at this one"),
			icon: 'sparkles',
			action: async () => {
				onClose();
				const id = await generateWeeklyReview();
				if (id) goto(`/memory/${id}`);
			}
		},
		{
			id: 'help',
			type: 'action',
			title: msg('Help: guide and first steps'),
			description: msg('Short how-tos for writing, capturing, phone and laptop, finding things'),
			icon: 'read',
			action: () => {
				onClose();
				goto('/help');
			}
		},
		{
			id: 'study',
			type: 'action',
			title: msg('Study'),
			description: msg('Learn the toggles in your notes as cards, a few minutes a day'),
			icon: 'sparkles',
			action: () => {
				onClose();
				goto('/study');
			}
		},
		{
			id: 'org-chart',
			type: 'action',
			title: msg('Org chart'),
			description: msg('Who reports to whom, and how people are connected'),
			icon: 'sparkles',
			action: () => {
				onClose();
				goto('/people/chart');
			}
		},
		{
			id: 'practice-exams',
			type: 'action',
			title: msg('Practice exams'),
			description: msg('Exercises from your exam PDFs, the most important type first'),
			icon: 'sparkles',
			action: () => {
				onClose();
				goto('/study/exercises');
			}
		},
		{
			id: 'report-problem',
			type: 'action',
			title: msg('Report a problem'),
			description: msg('Describe what went wrong; Kurumi adds its version, your browser and the last errors'),
			icon: 'settings',
			action: () => {
				onClose();
				reportDialog.set(true);
			}
		},
		{
			id: 'add-device',
			type: 'action',
			title: msg('Add a device'),
			description: msg('Show the code your phone or another computer scans to sync with this one'),
			icon: 'settings',
			action: () => {
				onClose();
				deviceDialog.set('add');
			}
		},
		{
			id: 'connect-device',
			type: 'action',
			title: msg('Connect to another device'),
			description: msg('Scan the code from a device that already syncs'),
			icon: 'settings',
			action: () => {
				onClose();
				deviceDialog.set('connect');
			}
		},
		{
			id: 'example-vault',
			type: 'action',
			title: msg('Explore example vault'),
			description: msg('A small work project showing what Kurumi does (separate vault)'),
			icon: 'folder',
			action: () => {
				onClose();
				const existing = $vaults.find((v) => v.name === EXAMPLE_VAULT_NAME);
				if (existing) setCurrentVault(existing.id);
				else goto(`/memory/${createExampleVault()}`);
			}
		},
		{
			id: 'example-vault-home',
			type: 'action',
			title: msg('Explore home example vault'),
			description: msg('A trip, the household and a book: Kurumi outside work (separate vault)'),
			icon: 'folder',
			action: () => {
				onClose();
				const existing = $vaults.find((v) => v.name === HOME_EXAMPLE_VAULT_NAME);
				if (existing) setCurrentVault(existing.id);
				else goto(`/memory/${createHomeExampleVault()}`);
			}
		},
		{
			id: 'graph',
			type: 'action',
			title: msg('Open graph'),
			description: msg('View knowledge graph'),
			icon: 'graph',
			action: () => {
				goto('/graph');
				onClose();
			}
		},
		{
			id: 'references',
			type: 'action',
			title: msg('References'),
			description: msg('Browse tags, people, and dates'),
			icon: 'references',
			action: () => {
				goto('/references');
				onClose();
			}
		},
		{
			id: 'read',
			type: 'action',
			title: msg('Read mode'),
			description: msg('View notes as a blog'),
			icon: 'read',
			action: () => {
				goto('/read');
				onClose();
			}
		},
		{
			id: 'settings',
			type: 'action',
			title: msg('Settings'),
			description: msg('Open settings'),
			icon: 'settings',
			action: () => {
				goto('/settings');
				onClose();
			}
		},
		{
			id: 'home',
			type: 'action',
			title: msg('Home'),
			description: msg('Return to home page'),
			icon: 'home',
			action: () => {
				goto('/');
				onClose();
			}
		},
		{
			id: 'ask-kurumi',
			type: 'action',
			title: msg('Ask Kurumi'),
			description: msg('Ask a question, answered from your notes'),
			icon: 'sparkles',
			action: () => {
				goto('/');
				onClose();
			}
		},
		{
			id: 'daily-note',
			type: 'action',
			title: msg("Today's daily note"),
			description: msg('Open or create the daily note for today'),
			icon: 'calendar',
			action: () => {
				goto(`/daily/${todayIso()}`);
				onClose();
			}
		},
		{
			id: 'actions',
			type: 'action',
			title: msg('To-dos'),
			description: msg('Open the tasks extracted from meetings'),
			icon: 'check',
			action: () => {
				goto('/actions');
				onClose();
			}
		},
		{
			id: 'proposals',
			type: 'action',
			title: msg('Suggested reminders'),
			description: msg('Review time-anchored nudges Kurumi extracted'),
			icon: 'bell',
			action: () => {
				goto('/proposals');
				onClose();
			}
		},
		{
			id: 'drafts',
			type: 'action',
			title: msg('Drafts'),
			description: msg('Review email and calendar drafts from your notes'),
			icon: 'mail',
			action: () => {
				goto('/drafts');
				onClose();
			}
		},
		{
			id: 'review',
			type: 'action',
			title: msg('Weekly review'),
			description: msg('Stats and summary for this week'),
			icon: 'calendar',
			action: () => {
				goto('/review');
				onClose();
			}
		},
		{
			id: 'tags-manage',
			type: 'action',
			title: msg('Manage tags'),
			description: msg('Merge duplicates and rename tags'),
			icon: 'hash',
			action: () => {
				goto('/tags');
				onClose();
			}
		},
		{
			id: 'topics-manage',
			type: 'action',
			title: msg('Topics and project names'),
			description: msg('Merge and rename extracted topics'),
			icon: 'hash',
			action: () => {
				goto('/topics');
				onClose();
			}
		},
		{
			id: 'projects',
			type: 'action',
			title: msg('Projects'),
			description: msg('Notes, to-dos, decisions and questions per project'),
			icon: 'references',
			action: () => {
				goto('/projects');
				onClose();
			}
		},
		{
			id: 'meetings',
			type: 'action',
			title: msg('Meetings'),
			description: msg('1:1s and syncs with a running agenda'),
			icon: 'references',
			action: () => {
				goto('/meetings');
				onClose();
			}
		},
		{
			id: 'decisions',
			type: 'action',
			title: msg('Decisions'),
			description: msg('What was decided, when and why'),
			icon: 'references',
			action: () => {
				goto('/decisions');
				onClose();
			}
		},
		{
			id: 'questions',
			type: 'action',
			title: msg('Questions'),
			description: msg('Questions waiting for an answer'),
			icon: 'references',
			action: () => {
				goto('/questions');
				onClose();
			}
		},
		{
			id: 'people',
			type: 'action',
			title: msg('People'),
			description: msg('Manage and merge duplicate people'),
			icon: 'users',
			action: () => {
				goto('/people');
				onClose();
			}
		},
		{
			id: 'export-vanilla',
			type: 'action',
			title: msg('Export as Markdown'),
			description: msg('Export vault as plain markdown files'),
			icon: 'download',
			action: () => handleMarkdownExport('vanilla')
		},
		{
			id: 'export-hugo',
			type: 'action',
			title: msg('Export as Hugo-flavored Markdown'),
			description: msg('Export vault with Hugo front matter'),
			icon: 'download',
			action: () => handleMarkdownExport('hugo')
		},
		{
			id: 'export-zola',
			type: 'action',
			title: msg('Export as Zola-flavored Markdown'),
			description: msg('Export vault with Zola front matter'),
			icon: 'download',
			action: () => handleMarkdownExport('zola')
		},
		{
			id: 'new-from-template',
			type: 'action',
			title: msg('New from template'),
			description: msg('Create a note from a template'),
			icon: 'template',
			action: () => {
				onClose();
				onShowTemplatePicker?.();
			}
		},
		{
			id: 'templates',
			type: 'action',
			title: msg('Manage templates'),
			description: msg('Create and edit note templates'),
			icon: 'template',
			action: () => {
				goto('/templates');
				onClose();
			}
		}
	];

	let query = $state('');
	let results = $state<Command[]>([]);
	let selectedIndex = $state(0);
	let inputRef: HTMLInputElement;

	// Strip HTML tags and clean up content for preview
	function stripHtml(html: string): string {
		return html
			.replace(/<[^>]*>/g, ' ')      // Remove HTML tags
			.replace(/\[\[([^[\]\n]+?)\]\]/g, (_, inner: string) => wikilinkLabel(inner))  // [[link]] / [[link|text]] → what it shows
			.replace(/&nbsp;/g, ' ')       // Replace &nbsp;
			.replace(/&amp;/g, '&')        // Replace &amp;
			.replace(/&lt;/g, '<')         // Replace &lt;
			.replace(/&gt;/g, '>')         // Replace &gt;
			.replace(/#{1,6}\s*/g, '')     // Remove markdown headings
			.replace(/\*\*([^*]+)\*\*/g, '$1')  // Remove bold markers
			.replace(/\*([^*]+)\*/g, '$1')      // Remove italic markers
			.replace(/`([^`]+)`/g, '$1')        // Remove inline code markers
			.replace(/\s+/g, ' ')          // Collapse whitespace
			.trim();
	}

	$effect(() => {
		const q = query.toLowerCase().trim();

		if (!q) {
			// Quick-switcher view: notes opened recently on this device, then
			// recently edited ones to fill the list (actions only with > prefix).
			// The note you're on is left out, so Enter jumps to the previous one.
			const currentId = $page.url.pathname.match(/^\/memory\/([^/]+)/)?.[1];
			const byId = new Map($memoryObjects.map((m) => [m.id, m]));
			const opened = $recentNoteIds.flatMap((id) => (id === currentId ? [] : (byId.get(id) ?? [])));
			const openedIds = new Set(opened.map((m) => m.id));
			const edited = $memoryObjects
				.filter((m) => !openedIds.has(m.id) && m.id !== currentId)
				.sort((a, b) => b.updatedAt - a.updatedAt);

			results = [...opened, ...edited].slice(0, 12).map((m) => ({
				id: m.id,
				type: 'note' as const,
				title: m.title || $t('Untitled'),
				icon: 'note',
				noteIcon: m.icon,
				description: openedIds.has(m.id) ? $t('Recently opened') : notePreview(m, 60),
				action: () => {
					goto(`/memory/${m.id}`);
					onClose();
				}
			}));
		} else if (q.startsWith('>')) {
			// Action mode - only show actions (plus Labs pages when enabled)
			const actionQuery = q.slice(1).trim();
			const labActions: Command[] = $labsEnabled
				? LAB_PAGES.map((p) => ({
						id: `labs:${p.href}`,
						type: 'action' as const,
						title: $t(p.label),
						description: $t('Labs · {description}', { description: $t(p.description) }),
						icon: 'sparkles',
						action: () => {
							goto(p.href);
							onClose();
						}
					}))
				: [];
			// On a note: pin / unpin it as a tab (workspace.ts).
			const noteId = $page.url.pathname.match(/^\/memory\/([^/]+)/)?.[1];
			const noteActions: Command[] = noteId
				? [
						{
							id: 'living-note',
							type: 'action' as const,
							title: getMemoryObject(noteId)?.living ? $t('Stop this living note') : $t('Make this a living note'),
							description: $t('Kurumi keeps it up to date as notes on its topic change (needs an AI provider)'),
							icon: 'sparkles',
							action: () => {
								const note = getMemoryObject(noteId);
								if (note) setLivingNote(noteId, note.living ? null : { query: livingQueryFor(note) });
								onClose();
							}
						},
						{
							id: 'pin-tab',
							type: 'action' as const,
							title: $pinnedTabIds.includes(noteId) ? $t('Unpin this note') : $t('Pin this note as a tab'),
							description: $t('Pinned tabs stay on the left of the tab bar, across restarts'),
							icon: 'note',
							action: () => {
								togglePinTab(noteId);
								onClose();
							}
						}
					]
				: [];
			const pluginActions: Command[] = $pluginCommands.map((c) => ({
				id: `plugin:${c.pluginId}:${c.id}`,
				type: 'action' as const,
				title: c.title,
				description: $t('Plugin · {name}', { name: c.pluginName }),
				icon: 'sparkles',
				action: () => {
					onClose();
					runPluginCommand(c);
				}
			}));
			const linked = !$currentVaultCaps.records;
			results = [
				...noteActions.filter((a) => !linked || a.id !== 'living-note'),
				...pluginActions,
				// A new note, where the linked folder's settings allow editing.
				...actions
					.filter((a) => !linked || !NOT_IN_LINKED.has(a.id) || (a.id === 'new-note' && $currentVaultCaps.createNotes))
					.map((a) => ({ ...a, title: $t(a.title), description: a.description ? $t(a.description) : undefined })),
				...(linked ? [] : labActions)
			].filter(
				(a) =>
					a.title.toLowerCase().includes(actionQuery) ||
					a.description?.toLowerCase().includes(actionQuery)
			);
		} else {
			// Search notes, folders, and vaults (actions only with > prefix)
			const noteResults = search(q);

			// Search folders by name
			const matchingFolders = $folders.filter((f) =>
				f.name.toLowerCase().includes(q)
			);

			// Search vaults by name (exclude current vault)
			const matchingVaults = $vaults.filter(
				(v) => v.id !== $currentVaultId && v.name.toLowerCase().includes(q)
			);

			const vaultCommands: Command[] = matchingVaults.slice(0, 3).map((v) => ({
				id: v.id,
				type: 'vault',
				title: v.name,
				icon: 'vault',
				vaultIconId: v.icon,
				vaultIconImage: v.iconImage,
				description: $t('Switch to vault'),
				action: () => {
					setCurrentVault(v.id);
					goto('/');
					onClose();
				}
			}));

			const folderCommands: Command[] = matchingFolders.slice(0, 5).map((f) => ({
				id: f.id,
				type: 'folder',
				title: f.name,
				icon: 'folder',
				action: () => {
					goto(`/read/folder/${f.id}`);
					onClose();
				}
			}));

			const iconById = new Map($memoryObjects.map((m) => [m.id, m.icon]));
			const noteCommands: Command[] = noteResults.slice(0, 10).map((r) => ({
				id: r.id,
				type: 'note',
				title: r.title,
				icon: 'note',
				noteIcon: iconById.get(r.id),
				description: markdownExcerpt(stripHtml(r.content), 60),
				action: () => {
					goto(`/memory/${r.id}`);
					onClose();
				}
			}));

			results = [...vaultCommands, ...folderCommands, ...noteCommands];
		}

		selectedIndex = 0;
	});

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			onClose();
		} else if (e.key === 'ArrowDown') {
			e.preventDefault();
			selectedIndex = Math.min(selectedIndex + 1, results.length - 1);
			revealSelected();
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			selectedIndex = Math.max(selectedIndex - 1, 0);
			revealSelected();
		} else if (e.key === 'Enter' && results.length > 0) {
			e.preventDefault();
			results[selectedIndex].action();
		}
	}

	let listRef: HTMLUListElement | undefined = $state();

	// Keep the keyboard selection in view while arrowing through long lists.
	function revealSelected() {
		requestAnimationFrame(() => {
			listRef?.children[selectedIndex]?.scrollIntoView({ block: 'nearest' });
		});
	}

	const typeLabels: Record<string, string> = {
		action: msg('Action'),
		folder: msg('Folder'),
		vault: msg('Vault')
	};

	function getIcon(icon?: string) {
		switch (icon) {
			case 'plus':
				return 'M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z';
			case 'graph':
				return 'M17.707 9.293a1 1 0 010 1.414l-7 7a1 1 0 01-1.414 0l-7-7A.997.997 0 012 10V5a3 3 0 013-3h5c.256 0 .512.098.707.293l7 7zM5 6a1 1 0 100-2 1 1 0 000 2z';
			case 'settings':
				return 'M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z';
			case 'home':
				return 'M10.707 2.293a1 1 0 00-1.414 0l-7 7a1 1 0 001.414 1.414L4 10.414V17a1 1 0 001 1h2a1 1 0 001-1v-2a1 1 0 011-1h2a1 1 0 011 1v2a1 1 0 001 1h2a1 1 0 001-1v-6.586l.293.293a1 1 0 001.414-1.414l-7-7z';
			case 'references':
				return 'M9 4.804A7.968 7.968 0 005.5 4c-1.255 0-2.443.29-3.5.804v10A7.969 7.969 0 015.5 14c1.669 0 3.218.51 4.5 1.385A7.962 7.962 0 0114.5 14c1.255 0 2.443.29 3.5.804v-10A7.968 7.968 0 0014.5 4c-1.255 0-2.443.29-3.5.804V12a1 1 0 11-2 0V4.804z';
			case 'folder':
				return 'M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z';
			case 'note':
				return 'M4 4a2 2 0 012-2h4.586A2 2 0 0112 2.586L15.414 6A2 2 0 0116 7.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4z';
			case 'read':
				return 'M10 12a2 2 0 100-4 2 2 0 000 4z M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z';
			case 'vault':
				return 'M4 3a2 2 0 100 4h12a2 2 0 100-4H4zM3 8h14v7a2 2 0 01-2 2H5a2 2 0 01-2-2V8zm5 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z';
			case 'download':
				return 'M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z';
			case 'sparkles':
				return 'M5 2a1 1 0 011 1v1h1a1 1 0 010 2H6v1a1 1 0 01-2 0V6H3a1 1 0 010-2h1V3a1 1 0 011-1zm0 10a1 1 0 011 1v1h1a1 1 0 110 2H6v1a1 1 0 11-2 0v-1H3a1 1 0 110-2h1v-1a1 1 0 011-1zm7-10a1 1 0 01.967.744L14.146 7.2 17.5 9.134a1 1 0 010 1.732l-3.354 1.935-1.18 4.455a1 1 0 01-1.933 0L9.854 12.8 6.5 10.866a1 1 0 010-1.732l3.354-1.935 1.18-4.455A1 1 0 0112 2z';
			case 'calendar':
				return 'M6 2a1 1 0 00-1 1v1H4a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V6a2 2 0 00-2-2h-1V3a1 1 0 10-2 0v1H7V3a1 1 0 00-1-1zm0 5a1 1 0 000 2h8a1 1 0 100-2H6z';
			case 'check':
				return 'M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z';
			case 'users':
				return 'M9 6a3 3 0 11-6 0 3 3 0 016 0zM17 6a3 3 0 11-6 0 3 3 0 016 0zM12.93 17c.046-.327.07-.66.07-1a6.97 6.97 0 00-1.5-4.33A5 5 0 0119 16v1h-6.07zM6 11a5 5 0 015 5v1H1v-1a5 5 0 015-5z';
			case 'bell':
				return 'M10 2a6 6 0 00-6 6v3.586l-.707.707A1 1 0 004 14h12a1 1 0 00.707-1.707L16 11.586V8a6 6 0 00-6-6zM10 18a3 3 0 01-3-3h6a3 3 0 01-3 3z';
			case 'hash':
				return 'M9.243 3.03a1 1 0 01.727 1.213L9.53 6h2.94l.56-2.243a1 1 0 111.94.486L14.53 6H17a1 1 0 110 2h-2.97l-1 4H15a1 1 0 110 2h-2.47l-.56 2.242a1 1 0 11-1.94-.485L10.47 14H7.53l-.56 2.242a1 1 0 11-1.94-.485L5.47 14H3a1 1 0 110-2h2.97l1-4H5a1 1 0 110-2h2.47l.56-2.243a1 1 0 011.213-.727zM9.03 8l-1 4h2.94l1-4H9.03z';
			case 'mail':
				return 'M2.003 5.884L10 9.882l7.997-3.998A2 2 0 0016 4H4a2 2 0 00-1.997 1.884zM18 8.118l-8 4-8-4V14a2 2 0 002 2h12a2 2 0 002-2V8.118z';
			default:
				return 'M9 2a1 1 0 000 2h2a1 1 0 100-2H9z M4 5a2 2 0 012-2 3 3 0 003 3h2a3 3 0 003-3 2 2 0 012 2v11a2 2 0 01-2 2H6a2 2 0 01-2-2V5zm3 4a1 1 0 000 2h.01a1 1 0 100-2H7zm3 0a1 1 0 000 2h3a1 1 0 100-2h-3zm-3 4a1 1 0 100 2h.01a1 1 0 100-2H7zm3 0a1 1 0 100 2h3a1 1 0 100-2h-3z';
		}
	}

	// Helper to get icon path, preferring vault icon if available
	function getItemIconPath(item: Command): string {
		if (item.vaultIconId) {
			const vaultIcon = getIconById(item.vaultIconId);
			if (vaultIcon) return vaultIcon.path;
		}
		return getIcon(item.icon);
	}

	$effect(() => {
		inputRef?.focus();
	});

	// While the palette is open its input holds the focus, unless the user
	// moves it to another control in the palette. If the focus ends up on
	// <body> instead (something blurred the input; a click on an empty spot),
	// take it back, so typing and Enter still reach the palette. Nothing is
	// held once the palette is closed: this goes with it.
	function keepFocus() {
		setTimeout(() => {
			const active = document.activeElement;
			if (inputRef?.isConnected && (!active || active === document.body)) inputRef.focus();
		});
	}
</script>

<!-- Arrives with a short fade; leaves at once. A fade out kept the closed
     palette in the page for a moment, and one reopened in that moment came
     back without its focus (⌘O, Enter, ⌘O). -->
<div
	class="animate-backdrop fixed inset-0 z-50 flex items-stretch justify-center bg-black/30 p-0 backdrop-blur-[1px] md:items-start md:p-4 md:pt-[12vh]"
	onclick={onClose}
	onkeydown={handleKeydown}
	onfocusout={keepFocus}
	role="dialog"
	aria-modal="true"
	aria-label={$t('Command palette')}
	tabindex="-1"
>
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		style="--pop-origin: top center"
		class="animate-modal flex h-full w-full max-w-none flex-col overflow-hidden rounded-none bg-[var(--color-bg)] shadow-[var(--shadow-lg)] md:h-auto md:max-w-[40rem] md:rounded-xl md:border md:border-[var(--color-border)]"
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => e.stopPropagation()}
		role="search"
	>
		<!-- Input -->
		<div class="flex items-center gap-3 border-b border-[var(--color-border)] px-4 safe-top">
			<Search class="h-[1.125rem] w-[1.125rem] shrink-0 text-[var(--color-text-faint)]" />
			<div class="relative flex-1">
				<input
					bind:this={inputRef}
					bind:value={query}
					type="text"
					class="command-input h-14 w-full bg-transparent text-base text-[var(--color-text)]"
					aria-label={$t('Search notes or run an action')}
					role="combobox"
					aria-expanded={results.length > 0}
					aria-controls="command-results"
					aria-autocomplete="list"
					aria-activedescendant={results.length > 0 ? `command-option-${selectedIndex}` : undefined}
					onkeydown={handleKeydown}
				/>
				{#if !query}
					<div class="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-nowrap text-base text-[var(--color-text-faint)]">
						{@html $t.html('Search notes, or type <span>&gt;</span> for actions').replace('<span>', '<span class="k-kbd mx-1.5 !text-xs">')}
					</div>
				{/if}
			</div>
			<button
				type="button"
				onclick={onClose}
				class="shrink-0 text-sm text-[var(--color-accent)] md:hidden"
			>
				{$t('Cancel')}
			</button>
		</div>

		<!-- Results -->
		<div class="flex-1 overflow-y-auto overscroll-contain md:max-h-[min(60vh,28rem)] md:flex-none">
			{#if results.length === 0}
				<div class="px-4 py-10 text-center text-sm text-[var(--color-text-muted)]">
					{$t('No matches for “{query}”', { query })}
				</div>
			{:else}
				<!-- The field drives the list (aria-activedescendant): options hold no buttons of their own. -->
				<ul class="p-1.5" bind:this={listRef} role="listbox" id="command-results" aria-label={query.startsWith('>') ? $t('Actions') : $t('Results')}>
					{#each results as item, i}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<li
							role="option"
							id="command-option-{i}"
							aria-selected={i === selectedIndex}
							onclick={(e) => { e.preventDefault(); e.stopPropagation(); item.action(); }}
							onmousemove={() => { if (selectedIndex !== i) selectedIndex = i; }}
						>
							<div
								class="flex w-full cursor-pointer items-center gap-3 rounded-[var(--radius-md)] px-2.5 py-2 text-left"
								class:bg-[var(--color-hover)]={i === selectedIndex}
							>
								<div
									class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--color-border)]"
									class:text-[var(--color-accent)]={item.type === 'action'}
									class:text-[var(--color-text-muted)]={item.type !== 'action'}
								>
									{#if item.vaultIconImage}
										<img src={item.vaultIconImage} alt="" class="h-3.5 w-3.5 rounded-[2px] object-cover" />
									{:else if item.noteIcon}
										<NoteIcon icon={item.noteIcon} class="h-4 w-4 text-sm" />
									{:else}
										<svg
											xmlns="http://www.w3.org/2000/svg"
											class="h-3.5 w-3.5"
											viewBox="0 0 20 20"
											fill="currentColor"
											aria-hidden="true"
										>
											<path fill-rule="evenodd" d={getItemIconPath(item)} clip-rule="evenodd" />
										</svg>
									{/if}
								</div>
								<div class="min-w-0 flex-1">
									<div class="truncate text-sm font-medium text-[var(--color-text)]">
										{item.title}
									</div>
									{#if item.description}
										<div class="truncate text-xs text-[var(--color-text-faint)]">
											{item.description}
										</div>
									{/if}
								</div>
								{#if i === selectedIndex}
									<span class="k-kbd hidden shrink-0 md:inline-flex">↵</span>
								{:else if typeLabels[item.type]}
									<span class="shrink-0 text-xs text-[var(--color-text-faint)]">{$t(typeLabels[item.type])}</span>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</div>

		<!-- Footer -->
		<div
			class="flex items-center justify-between border-t border-[var(--color-border)] px-4 pt-2 text-xs text-[var(--color-text-faint)]"
			style="padding-bottom: max(0.5rem, env(safe-area-inset-bottom, 0px));"
		>
			<div class="flex items-center gap-4">
				<span class="hidden items-center gap-1.5 md:flex"><span class="k-kbd">↑</span><span class="k-kbd">↓</span> {$t('navigate')}</span>
				<span class="hidden items-center gap-1.5 md:flex"><span class="k-kbd">↵</span> {$t('open')}</span>
				<span class="hidden items-center gap-1.5 md:flex"><span class="k-kbd">esc</span> {$t('close')}</span>
			</div>
			<span class="flex items-center gap-1.5">
				{#if $syncState.lastSyncedAt}
					<Cloud class="h-3.5 w-3.5" />
					<span>{$t('Synced {date}', { date: new Date($syncState.lastSyncedAt).toLocaleDateString() })}</span>
				{:else}
					<CloudOff class="h-3.5 w-3.5" />
					<span>{$t('Not synced')}</span>
				{/if}
			</span>
		</div>
	</div>
</div>

<style>
	.command-input {
		border: none !important;
		outline: none !important;
		box-shadow: none !important;
	}

	.command-input:focus,
	.command-input:focus-visible {
		border: none !important;
		outline: none !important;
		box-shadow: none !important;
	}
</style>
