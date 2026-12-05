/**
 * First-time guidance: the "first steps" checklist (home page and /help)
 * and the short how-tos on /help. The full guides stay in docs/; these are
 * the two-minute versions, each ending in a button that does the thing.
 *
 * Steps tick themselves off from what's in the vault. The two that leave
 * no trace there (searching, opening the guide) are remembered per device.
 */

import { writable } from 'svelte/store';
import { msg } from '$lib/i18n';
import type { MemoryObject } from '$lib/db/types';
import { wikilinksToText } from '$lib/wikilinks';

/** The website: what Kurumi is, and the manual (the guides in docs/ as pages; scripts/site.mjs). */
export const SITE_URL = 'https://kurumi.raskell.io';

/** A guide in the manual, from its file in docs/: `manualUrl('sync.md#pick-a-method')`. */
export function manualUrl(doc: string): string {
	const [file, anchor] = doc.split('#');
	return `${SITE_URL}/manual/${file.replace(/\.md$/, '')}${anchor ? `#${anchor}` : ''}`;
}

/** What a step or guide's button does; the components map these to the app. */
export type GuideAction = 'new-note' | 'voice' | 'meeting' | 'search' | 'daily' | 'add-device' | 'connect-device' | 'export' | 'ai' | 'study' | 'org-chart' | 'sync';

export type StepId = 'note' | 'link' | 'tag' | 'voice' | 'search' | 'devices';

export interface FirstStep {
	id: StepId;
	title: string;
	how: string;
	action: GuideAction;
	actionLabel: string;
}

export const FIRST_STEPS: FirstStep[] = [
	{ id: 'note', title: msg('Write your first note'), how: msg('Give it a title and start typing. It saves by itself.'), action: 'new-note', actionLabel: msg('New note') },
	{ id: 'link', title: msg('Link two notes'), how: msg('In a note, type [[ and pick another note. Links are how Kurumi connects your thinking.'), action: 'new-note', actionLabel: msg('Try it') },
	{ id: 'tag', title: msg('Add a #tag or an @person'), how: msg('Type #idea or @Sam anywhere in a note. Both become things you can browse later.'), action: 'new-note', actionLabel: msg('Try it') },
	{ id: 'voice', title: msg('Capture a thought by voice'), how: msg('Record a voice memo; Kurumi writes it down and gives it a title.'), action: 'voice', actionLabel: msg('Record') },
	{ id: 'search', title: msg('Find something again'), how: msg('Search everything, jump to any note or run any command from one box.'), action: 'search', actionLabel: msg('Search') },
	{ id: 'devices', title: msg('Use it on your phone too'), how: msg('Set up sync once, then your phone scans a code and has your notes.'), action: 'add-device', actionLabel: msg('Add a device') }
];

/** What the checklist looks at. */
export interface StepFacts {
	/** Notes outside the example vault. */
	notes: Pick<MemoryObject, 'type' | 'bodyMarkdown' | 'tags' | 'participants' | 'deletedAt'>[];
	syncConfigured: boolean;
	/** Steps remembered on this device (`stepsMarked`). */
	marked: readonly string[];
}

export function completedSteps(facts: StepFacts): Set<StepId> {
	const notes = facts.notes.filter((n) => !n.deletedAt);
	const done = new Set<StepId>();
	if (notes.length > 0) done.add('note');
	// A link is whatever the app treats as one (`wikilinksToText` rewrites exactly those).
	if (notes.some((n) => !!n.bodyMarkdown && wikilinksToText(n.bodyMarkdown) !== n.bodyMarkdown)) done.add('link');
	if (notes.some((n) => (n.tags?.length ?? 0) > 0 || (n.participants?.length ?? 0) > 0 || /(^|\s)@\w/.test(n.bodyMarkdown ?? ''))) done.add('tag');
	if (notes.some((n) => n.type === 'voice-memo' || n.type === 'meeting')) done.add('voice');
	if (facts.syncConfigured) done.add('devices');
	for (const id of facts.marked) if (FIRST_STEPS.some((s) => s.id === id)) done.add(id as StepId);
	return done;
}

// ------------------------------------------------------------ per device

const MARKED_KEY = 'kurumi-first-steps';
const DISMISSED_KEY = 'kurumi-first-steps-dismissed';

function read<T>(key: string, fallback: T): T {
	try {
		const raw = localStorage.getItem(key);
		return raw ? (JSON.parse(raw) as T) : fallback;
	} catch {
		return fallback;
	}
}

function write(key: string, value: unknown): void {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Not remembered; the checklist just stays as it is.
	}
}

export const stepsMarked = writable<string[]>(typeof localStorage === 'undefined' ? [] : read(MARKED_KEY, []));
export const stepsDismissed = writable<boolean>(typeof localStorage === 'undefined' ? false : read(DISMISSED_KEY, false));

/** Remember a step that leaves no trace in the vault. */
export function markStep(id: StepId): void {
	stepsMarked.update((marked) => {
		if (marked.includes(id)) return marked;
		const next = [...marked, id];
		write(MARKED_KEY, next);
		return next;
	});
}

export function dismissSteps(dismissed = true): void {
	stepsDismissed.set(dismissed);
	write(DISMISSED_KEY, dismissed);
}

// ------------------------------------------------------------ how-tos

export interface Guide {
	id: string;
	title: string;
	summary: string;
	steps: string[];
	actions: { action: GuideAction; label: string }[];
	/** File in docs/ with the full guide. */
	doc: string;
}

/** Texts are English, marked for translation; '{mod}' in a step is ⌘ or Ctrl+, put in where it is shown. */
export const GUIDES: Guide[] = [
		{
			id: 'write',
			title: msg('Write a note'),
			summary: msg('The editor, in five keys.'),
			steps: [
				msg('Press {mod}N (or the pencil at the top) for a new note. Type a title, then the text. There is no save button.'),
				msg('Type / on an empty line for headings, lists, checkboxes, tables, code, diagrams and more.'),
				msg('Type [[ to link to another note. If it does not exist yet, the link creates it.'),
				msg('Type #tag to tag the note and @Name to mention a person.'),
				msg('Type //2026-12-24 for a date that shows up in your calendar.')
			],
			actions: [{ action: 'new-note', label: msg('New note') }],
			doc: 'editor.md'
		},
		{
			id: 'capture',
			title: msg('Capture a thought fast'),
			summary: msg('For when you have ten seconds.'),
			steps: [
				msg('On the home screen, type into “Capture a thought…” and press Enter. It is saved as a note; sort it later.'),
				msg('Or press Voice memo and talk. Kurumi transcribes it and gives it a title.'),
				msg('{mod}D opens today\'s daily note: one page per day for whatever comes up.'),
				msg('On a phone with Kurumi installed, share text, links or photos to Kurumi from any app (Android), or use the Home Screen icon.')
			],
			actions: [
				{ action: 'voice', label: msg('Record a voice memo') },
				{ action: 'daily', label: "Today's note" }
			],
			doc: 'capture.md'
		},
		{
			id: 'devices',
			title: msg('Phone and laptop together'),
			summary: msg('Write on one, read on the other. About two minutes, once.'),
			steps: [
				msg('On your computer: Settings → Sync. Pick a method; the Kurumi server is the easiest (free, on your own Cloudflare account).'),
				msg('On your phone: open Kurumi in the browser and add it to the Home Screen (Share → Add to Home Screen on iPhone, menu → Install app on Android). Open it from there.'),
				msg('On the computer: Settings → Sync → Add a device. It shows a code.'),
				msg('On the phone: Connect to another device (on the welcome screen or in Settings → Sync), and scan the code.'),
				msg('That is all. From then on both sync by themselves: when you open Kurumi, a moment after you write, and when you put it away.')
			],
			actions: [
				{ action: 'add-device', label: msg('Add a device') },
				{ action: 'connect-device', label: msg('Connect this device') }
			],
			doc: 'sync.md'
		},
		{
			id: 'find',
			title: msg('Find things again'),
			summary: msg('Search, ask, or follow the links.'),
			steps: [
				msg('{mod}K searches every note, and also runs commands: type “new”, “export”, “settings”…'),
				msg('Ask Kurumi (home screen) answers a question from your notes and shows which notes it used.'),
				msg('References lists every tag, person, date and link. A person or tag opens everything that mentions it.'),
				msg('The graph shows how notes link to each other; Read mode shows them like a blog.')
			],
			actions: [{ action: 'search', label: msg('Open search') }],
			doc: 'organize-and-recall.md'
		},
		{
			id: 'study',
			title: msg('Learn what is in your notes'),
			summary: msg('Toggles become cards. A few minutes a day.'),
			steps: [
				msg('In a note, type /toggle. The title is the question, what you put inside is the answer.'),
				msg('Open Study in the sidebar. Every toggle is there as a card, sorted by folder, note and heading.'),
				msg('Press Study. Say the answer to yourself, show it, and tell Kurumi how well you knew it.'),
				msg('Cards you know come back later and later; ones you forget come back soon. Nothing leaves your device.')
			],
			actions: [{ action: 'study', label: msg('Open Study') }],
			doc: 'study.md'
		},
		{
			id: 'cards-from-ai',
			title: msg('Let an assistant write your cards'),
			summary: msg('Paste what Claude or ChatGPT answers; every card arrives as a toggle.'),
			steps: [
				msg('Give a chat assistant your text and ask for study cards, each as two lines: "Q: question" and "A: answer".'),
				msg('Copy its answer and paste it into a note. Every pair becomes a toggle, and every toggle is a card in Study.'),
				msg('Toggles written as <details> are read too, however the assistant laid them out. The guide has a prompt to copy.'),
				msg('To put a picture into a question, paste it while the cursor is in the toggle’s title.')
			],
			actions: [{ action: 'study', label: msg('Open Study') }],
			doc: 'study.md'
		},
		{
			id: 'practice-exams',
			title: msg('Practise with old exams'),
			summary: msg('Exam PDFs become exercises, the most important kind first.'),
			steps: [
				msg('Open Study, then Practice exams, and add the PDFs of old or mock exams.'),
				msg('Kurumi marks the exercises it finds by their numbering. On an exam’s page, fix a mark by pulling its edge, or drag over the page to mark one yourself.'),
				msg('Say what type each exercise is. The type that comes up in most exams is served first.'),
				msg('Solve an exercise on paper, then say how it went. What you couldn’t solve comes back soon, the rest before you forget how.')
			],
			actions: [{ action: 'study', label: msg('Open Study') }],
			doc: 'study.md'
		},
		{
			id: 'org-chart',
			title: msg('Who reports to whom'),
			summary: msg('Connect people, organizations and projects; get an org chart and a network.'),
			steps: [
				msg('Open a person, an organization or a project and choose Add under Connections.'),
				msg('Say how they relate: reports to, works at, customer of, depends on, or a word of your own.'),
				msg('Open Org chart from People to see the reporting lines as a tree, and the Network tab for every connection as a graph.'),
				msg('Context pack, beside Add, gathers everything the vault says about that person or project into one text to read or hand to an AI.')
			],
			actions: [{ action: 'org-chart', label: msg('Open the org chart') }],
			doc: 'organize-and-recall.md'
		},
		{
			id: 'mcp',
			title: msg('Let your AI agents use your notes'),
			summary: msg('Claude Code, Claude Desktop or Cursor can search and read the vault.'),
			steps: [
				msg('Sync the vault to a folder on this computer (Settings, Sync, Local folder).'),
				msg('Add Kurumi’s MCP server to your agent, pointing at that folder. The guide has the line for each client.'),
				msg('The agent can now search your notes, read them, and get everything about a person or a project in one call.'),
				msg('What it suggests about how things relate waits on their pages for your Confirm. It can add notes; it changes nothing else.')
			],
			actions: [{ action: 'sync', label: msg('Open sync settings') }],
			doc: 'ai.md'
		},
		{
			id: 'meetings',
			title: msg('Meetings and to-dos'),
			summary: msg('Record once, get the summary and the follow-ups.'),
			steps: [
				msg('Press Meeting on the home screen and record (microphone, a browser tab, or both).'),
				msg('When you stop, Kurumi writes the transcript, a summary, decisions and open questions.'),
				msg('Things people agreed to do become To-dos. Reminders and email drafts wait under Proposals and Drafts for your OK: nothing is sent or scheduled by itself.'),
				'Checkboxes you type in any note (- [ ]) show up under To-dos as well.'
			],
			actions: [{ action: 'meeting', label: msg('Record a meeting') }],
			doc: 'work.md'
		},
		{
			id: 'safe',
			title: msg('Where your notes live'),
			summary: msg('On your device. Here is how to keep them safe.'),
			steps: [
				msg('Notes are stored in this browser on this device, and work offline. There is no Kurumi account and no Kurumi cloud.'),
				msg('Clearing the browser’s site data removes them, and some browsers do that by themselves: DuckDuckGo’s fire button, private windows, Safari for sites left unopened for a week. Add Kurumi to the Home Screen, and sync to storage you own or export a backup now and then.'),
				msg('Settings → Data exports everything as plain Markdown or as one backup file, and imports from Notion, Obsidian and others.'),
				msg('With sync on, you can add a passphrase so the synced copy is encrypted before it leaves the device.')
			],
			actions: [{ action: 'export', label: msg('Backup and export') }],
			doc: 'privacy-security.md'
		},
		{
			id: 'ai',
			title: msg('AI, if you want it'),
			summary: msg('Everything above works without it.'),
			steps: [
				msg('Transcription, summaries and search by meaning can run on your device: Settings → Local AI downloads the models once.'),
				msg('For better quality, add an API key under Settings → AI assistant. Then only what a task needs is sent to that provider.'),
				msg('Kurumi proposes; you approve. It never sends an email or changes a calendar on its own.')
			],
			actions: [{ action: 'ai', label: msg('AI settings') }],
			doc: 'ai.md'
		}
	];
