# Kurumi (クルミ)

*Walnut in Japanese — because it looks like a brain.*

A local-first, browser-based **personal memory assistant**. Kurumi
started as a notes PWA and has grown into a durable second brain that
captures typed notes, voice memos, meetings, and structured knowledge,
then helps you recall and act on them. Works offline, syncs via your
own git repo, and routes inference between on-device models and remote
APIs.

## Vision

Kurumi is meant to be the fastest place to offload a thought, and the
best place to recall one later. Everything it does is in service of
that loop:

- **Capture first** — typed notes, voice memos, meetings, file uploads.
- **Process quietly** — transcribe, summarize, extract entities,
  propose reminders and drafts.
- **Surface at the right time** — dashboards, daily notes, due-today
  lists, proposals for review, browser notifications.
- **Your data, your control** — everything stored locally in
  IndexedDB, synced through your own git remote, exportable as plain
  markdown at any time.

## Core principles

1. **Capture first, chat second.** Friction to save a thought should
   be near zero.
2. **Local-first, not local-only.** Everything works offline; remote
   is the fallback.
3. **Human-in-the-loop by default.** The assistant proposes, the user
   approves.
4. **Graph-native memory model, tree-assisted navigation.** Folders
   for browsing, links + entities for truth.
5. **Policy-routed inference.** Tasks pick local vs. remote based on
   capability and user preference, not hardcoded.
6. **Plain text at heart.** Markdown bodies, YAML frontmatter,
   exportable. No vendor lock-in.

## Tech stack

| Layer | Technology | Why |
|-------|------------|-----|
| Framework | SvelteKit 2 + Svelte 5 runes | Small bundles, excellent DX |
| Styling | Tailwind CSS 4 + CSS variables | Utility-first + themeable |
| Data | Automerge CRDTs | Conflict-free local storage |
| Storage | IndexedDB (idb-keyval + raw IDB for blobs) | Fast local persistence |
| Editor | Milkdown | Markdown WYSIWYG |
| Search | MiniSearch (keyword) + local embeddings (semantic) | Hybrid recall |
| Graph | force-graph | WebGL connection viz |
| PWA | @vite-pwa/sveltekit | Offline + installable |
| Sync | isomorphic-git → GitHub / Codeberg / GitLab | User-owned remote |
| Local inference | transformers.js (Whisper, SmolLM2, Qwen, Llama 3.2, MMS TTS, all-MiniLM-L6 / multilingual-e5-small) | On-device ML |
| Remote inference | OpenAI (transcribe, chat, TTS) | High-quality fallback |
| Deploy | Cloudflare Pages / GitHub Pages | Static host |

## Architecture

```
┌────────────────────────────────────────────┐
│               Kurumi UI                    │
│       (SvelteKit + Svelte 5 runes)         │
├────────────────────────────────────────────┤
│             $lib/stores                    │
│   memory · inference router · undo ·       │
│   notifications · snackbar · ask           │
├────────────────────────────────────────────┤
│         Automerge Document (v17)           │
│  memoryObjects · folders · vaults ·        │
│  people · events · templates ·             │
│  actionItems · reminderProposals ·         │
│  draftProposals · projects · decisions ·   │
│  questions · meetingSeries · …             │
├────────────────────────────────────────────┤
│   IndexedDB (doc binary + blob store +     │
│   embeddings cache + model cache)          │
├────────────────────────────────────────────┤
│   Git sync via isomorphic-git (markdown    │
│   round-trip + .kurumi/metadata.json)      │
└────────────────────────────────────────────┘
```

## Data model

Everything lives on one Automerge document. The current schema version
is **17** (incremented by migrations in `src/lib/db/store.ts`).

Persistence (`saveDoc` in `store.ts`): a full snapshot under
`kurumi-doc` plus incremental change chunks under `kurumi-doc-changes`
(`Automerge.saveSince` against explicitly tracked heads; never
`saveIncremental`, which sync's `Automerge.save` calls would reset).
Saves are coalesced; chunks fold into a snapshot when idle or past 200.
A doc that doesn't descend from the persisted heads (restore, adopt
remote, reset) always gets a fresh snapshot, so old data can't merge
back in on load. Unreadable stored data is kept under
`kurumi-doc-unreadable-*` instead of being overwritten.
Loaded chunks are compacted 3s after start too (`scheduleCompaction`),
not only after an edit, so capture-and-close use doesn't pile them up.

**Writing note text:** always through `setMemoryText(d, id, field,
value)` (Automerge `updateText`, a diff), never `memory.bodyMarkdown =
…`. Strings are collaborative text in Automerge 3; assigning one stores
a full new copy, so with autosave the history (and load time) grew with
every pause in typing. The e2e scenario "autosaves store the edit, not a
copy of the note" guards this (~1.5 MB vs ~50 KB for 300 saves).

**Bulk changes** (imports, generated vaults): wrap them in
`batchUpdates(() => …)`: one store refresh and one save instead of one
per item. Code inside reads the document directly; derived stores
update at the end.

**Optimized vaults (Phase 2):** Settings → Offline & storage → Optimize
vault (`optimizeVault`) rebuilds the document as a fresh history
(`doc.epoch`) with long text fields (`bodyMarkdown`, `transcript`,
`summaryLong`, `rawText`) as Automerge `ImmutableString`s
(`doc.textFormat = 'plain'`, `doc.minAppVersion = PLAIN_FORMAT_SINCE`).
Measured at 10k notes: database load 11.9 s → 0.9 s. The old database is
kept under `kurumi-doc-before-optimize` (`undoOptimizeVault`, which keeps
edits made since). Rules for code in `store.ts`:
- Read memories outside change callbacks through `memoriesView()` /
  `memoriesOf(doc)` (plain JS strings, cached per memory object), never
  `doc.memoryObjects` directly: ImmutableStrings come back as objects.
- Inside change callbacks wrap text before string methods:
  `plainText(memory.bodyMarkdown)`.
- Write memories with `toStored(memory, d)`, text fields with
  `setMemoryText` / `storedText(d, …)`.
- Other modules only see memories through store exports, which are
  already plain.
Sync across histories (`mergeDoc`): same epoch → CRDT merge; different →
the newer epoch wins and the other side's records are merged in by
`mergeRecords` (every collection, union by id, newest timestamp wins).
Same epoch but the copies never synced with each other (or two devices
each added a new collection in a migration): every top-level collection
is a map each device made for itself, so the CRDT merge keeps both maps
and shows one, and the other side's records are in the document unseen.
`recoverHiddenRecords` (after every merge, and once at load for documents
damaged before 0.9.1) merges every hidden map's records into the visible
one, found through `Automerge.getConflicts` on the root and noted in
`doc.recoveredCollections` so a record deleted for good doesn't return.
**Never decide by counting records which side a merge kept:** up to 0.9.0
a check compared note counts and silently lost the smaller side whenever
the larger one won (about half of such merges). `isDocEmpty` (a document
sync may replace wholesale) means nothing but the default vault and
templates. Which vault a device shows is per device (`showVaultOf`,
localStorage `kurumi-current-vault`), not the synced `doc.currentVaultId`:
following that made a device jump into the vault another one had open. A
document with `minAppVersion` newer than this app is refused
(`NewerVaultError`; on load the layout asks to reload). The local agent
needs no change: its merge driver already refuses unrelated histories and
parks them for `mergeDoc`.
Text format load cost: ~0.65 s per million characters; plain: a fraction.

**MemoryObject** is the unified capture shape — text notes, voice
memos, meetings, files, references all use it, distinguished by `type`.
Key fields: `id`, `type`, `title`, `bodyMarkdown`, `rawAudioRef`,
`transcript`, `summaryShort`, `summaryLong`, `tags`, `participants`,
`projects`, `topics`, `actionItems`, `meetingExtras`, `folderId`,
`createdAt`, `updatedAt`, `deletedAt`, `vaultId`.

**Top-level collections** on `KurumiDocument`:

- `memoryObjects` — all captures
- `folders` — nested navigation tree
- `vaults` — multi-vault support
- `people` — first-class @mention entities with merge workflow
- `events` — `//YYYY-MM-DD` references
- `templates` — parameterized note templates
- `actionItems` — shown as **To-dos** everywhere in the UI (code keeps `ActionItem`, the route stays `/actions`). Promoted from meeting drafts or manually created; have status (open/in_progress/done/cancelled) and dueDate
- `reminderProposals` — time-anchored nudges extracted from memories, awaiting user review (pending/approved/rejected/snoozed); approval creates an ActionItem
- `draftProposals` — email and calendar-event drafts extracted from memories (pending/used/rejected), user copies them into their real client
- `projects` — first-class projects (status, owner, due, description). Notes link by **name** (`MemoryObject.projects`, also filled by extraction); action items by `projectId` or via their source note; decisions/questions by `projectId` or source note (`recordInProject`). Note project names that aren't projects are only *suggested* on /projects
- `decisions` — decision log; meeting summaries' `decisions` are promoted automatically (`promoteMeetingRecords`)
- `questions` — open questions (open/answered/dropped); meetings' `unresolvedQuestions` are promoted automatically
- `meetingSeries` — recurring meetings with a running agenda; `startSeriesMeeting` creates a note (`seriesId`) from the open agenda + open to-dos/questions for its people/project

"Waiting for" (`src/lib/work.ts`): open action items assigned to someone
other than you (your names: Settings → Profile, per device).

## Capture pipeline

1. User creates a memory (type note / voice-memo / meeting)
2. For audio memories: `transcribeMemoryAudio` runs
   - **transcribe** (Whisper local first, OpenAI fallback)
   - Parallel: **summarize** / **generateTitle** / **extractEntities**
     / **summarizeMeeting** / **proposeReminders** / **proposeDrafts**
3. Results stashed: summary/title on the memory, extracted entities
   merged into `participants`/`projects`/`topics`, action item drafts
   promoted to persistent `ActionItem` entities, reminder + draft
   proposals added to their respective queues for user review.
4. Embedding refreshed so semantic search picks up the new content.

For plain text notes, the Bell button on the memory detail page runs
the reminder + draft extraction manually.

## Inference layer

`src/lib/inference/` holds the provider abstraction. Providers
implement a shared interface (`summarize`, `summarizeMeeting`,
`transcribe`, `extractEntities`, `proposeReminders`, `proposeDrafts`,
`tts`, `answerWithContext`, ...) and advertise capabilities via
`ProviderCapabilities`.

Registered providers in order:
1. `WhisperLocalProvider` — transcribe via transformers.js Whisper
2. `TextLocalProvider` — text generation via SmolLM2 / Qwen / Llama
3. `OpenAIProvider` — remote fallback: transcribe, chat, TTS, JSON-mode
   extraction (reminders, drafts, meetings)
4. `TtsLocalProvider` — on-device TTS via MMS, registered AFTER
   OpenAI so remote TTS (higher quality) wins when available

The router picks the first provider whose capabilities match the task;
`voice.ts` speak() iterates providers so TTS gracefully falls back from
OpenAI to MMS when the API key is missing.

## Key features

### Capture
- Typed notes (Milkdown editor, auto-save, wikilinks, tags, @people,
  `//YYYY-MM-DD` events, templates)
- Editor extras (`src/lib/editor/`): block handle with drag + Turn
  into / Duplicate / Delete (`blockHandle.ts`, `blocks.ts`; slash
  commands build real nodes through `blocks.ts` too), find & replace
  incl. across notes (`findReplace.ts`, `FindBar.svelte`), live
  `![[embeds]]` (`noteEmbed.ts`), paste a URL onto selected text to
  link it (`pasteLink.ts`), clickable GFM task checkboxes
  (`taskToggle.ts`), mobile formatting toolbar (`MobileToolbar.svelte`)
- Mermaid: ```mermaid blocks render as diagrams in the editor
  (`editor/mermaid.ts`, a code_block node view; source shown while the cursor
  is in it) and the reader, both through `$lib/mermaid.ts` (strict security,
  colours and font from the theme)
- Math: `$…$` / `$$…$$` are real editor nodes (`editor/math.ts`; KaTeX via
  `$lib/math.ts`, loaded on first use, `trust: false`). As plain text the
  serializer would escape LaTeX (`x_1` → `x\_1`). The remark side
  (`editor/math-markdown.ts`, tested without a DOM) applies Pandoc's dollar
  rule, so `$5 and $10` stays text, and doesn't escape `$` in text. The reader
  uses the same rule, outside code
- Wikilinks: `[[Title|alias]]`, `[[Title#Heading]]`, `[[Title#^blockid]]`,
  `[[Title\|alias]]` in tables. Parse them with `$lib/wikilinks` (`parseWikilink`,
  `wikilinkLabel`), never a bare `/\[\[(.+)\]\]/`: links resolve by `target`
  only (`extractWikilinks` returns targets). The editor hides `Title|` unless the
  cursor is in the link. Block ids are ` ^id` at a line's end (`editor/blockRef.ts`
  marks them; the block menu adds one). Sections and blocks: `markdownSection`,
  `markdownBlock`; synced embeds edit through `editablePart`/`replacePart`
  (block ids kept). Following a heading/block link: `setPendingAnchor` then the
  note/read page calls `scrollToAnchor` (`stores/anchor.ts`, an overlay flash:
  ProseMirror redraws its own elements)
- Columns: `::::columns` / `:::column` container directives (`editor/columns.ts`,
  markdown side `columns-markdown.ts`). Only the container construct of
  micromark-extension-directive is on: inline `:name` would change ordinary text.
  Other containers stay raw (html node). Read mode: `renderColumns` in MarkdownRenderer
- Callouts (`> [!type] Title`, `$lib/callouts`, `editor/callout.ts`), `==highlights==`
  (`editor/highlightText.ts`), link brackets and `//dates` (wikilink.ts, datePeople.ts)
  are drawn by decorations only: the document and the Markdown don't change. Toggles
  (`<details>`) are a real node (`editor/toggle.ts`; leave with Shift+Enter or
  ⌘/Ctrl+Enter, or Enter on a second empty last line) whose remark side
  (`toggle-markdown.ts`, tested without a DOM) keeps the tags as written and writes
  back the same paragraphs Milkdown read, so linked folders see no change. Dates for
  people: `$lib/dates/format` (the one date helper; Intl, the user's locale)
- Leaving a block (`editor/leaveBlock.ts`): ⌘/Ctrl+Enter continues below the
  outermost code block, quote, list or columns (toggles, tables and formula
  blocks answer that key themselves); ↓ on the last line of the note's last
  block, a click below it, and Enter on an empty last line of the last column
  do the same. The line is made only when asked for, never on load: opening a
  note must not change it (`trailing.ts` only acts after an edit)
- Toggles from elsewhere (`editor/paste-toggles.ts`, pure): pasted `<details>`
  in any layout (one line, indented, inside a ```html block) and lists of
  "Q: … A: …" pairs (strict: at least two, nothing else in the text) become
  toggles; `<details>` elements in copied HTML are lifted out before the
  HTML → Markdown step and put back as tags, like formulas. The MCP server's
  `add_cards` writes the same shape (`toggleMarkdown`)
- A picture in a toggle's title: the title is text only (`[^<\n]*` between
  the summary tags), so it is written there as `![alt](blob:<id>)`
  (`titleImage` in `toggle-markdown.ts`); pasting or dropping an image with
  the cursor in a title inserts that text (`insertImageNode` in Editor.svelte).
  Drawn by decorations in `toggle.ts` (source hidden unless the cursor is in
  the title, a preview widget after it), by Study's question, and by
  `titleImagesToHtml` in MarkdownRenderer. `titleText` gives a title as words
- `/transcribe` (`InlineDictation.svelte`): the slash command dispatches
  `kurumi-dictate` on the editor's own DOM, the Editor opens a recorder that
  starts at once (`VoiceRecorder` `autoStart`), and the text from
  `provider.transcribe` goes in at the cursor. The recording isn't kept
- Toggle headings: `editor/headingFold.ts`, folds per device in localStorage
  (`kurumi-folds:<noteId>`), never in the markdown
- Vim mode: `editor/vim.ts` (opt-in, `kurumi-vim`). The layout's Escape handler
  skips `defaultPrevented` keys, or vim's Escape would blur the editor
- Lists: Milkdown passes `spread` as strings; Editor.svelte adds a remark-stringify
  `join` rule that reads them (before it every edited list was saved loose)
- Live queries (```kurumi) render live in the editor too (`editor/queryBlock.svelte.ts`,
  through mermaid.ts, which owns the code_block node view: only one plugin can).
  `from:`, `where:` (`parseCondition`/`meetsCondition`), `show:`, property sort/group
- Editor fonts (`$lib/editor-fonts.ts`, `kurumi-editor-font`, class `font-<id>`):
  Quattro and Geist ship with the shell; Newsreader and Atkinson Hyperlegible
  Next live in `static/fonts/optional/`, are excluded from the precache
  (`globIgnores`) and kept in the `kurumi-fonts` cache once chosen
  (`keepEditorFont`). Each face sets `--font-editor-scale` and
  `--line-height-editor` in app.css. A new face needs its licence in
  `static/fonts/licenses/` and a line in `static/fonts/README.md`
- Appearance (per device, applied before first paint in `app.html`): colour
  theme (`palette-*`, `$lib/themes.ts`; theme selectors use `:root:where(…)` so a
  CSS snippet's plain `:root` wins), CSS snippet (`kurumi-custom-css`, a <style>
  after the app's, moved last again by the layout), accent
  colour (`accent-*` classes set `--accent-light/dark`), content width
  (`note-width-*` sets two measures: `--note-width` for what is read and
  written, i.e. notes, Read mode and the daily note (`.k-page-reading`),
  46rem by default; `--page-width` for every other `.k-page` and the home
  page, 60rem by default, since lists are scanned and stood as a thin
  column at the reading width; grids use at least 76rem)
- Editor plugins register their UI callbacks per editor container
  (`editor/registry.ts`), so two editors can be open at once
- Images in the editor (`editor/imageTools.ts`): pointing at one shows a
  resize handle and Crop. The width lives in the alt text, Obsidian's way
  (`![name|320](…)`, `$lib/image-size.ts`), shown by a node decoration in
  the editor and by MarkdownRenderer in Read mode; strip it with
  `parseImageAlt` wherever alt text is shown. Crop (`ImageCropper.svelte`)
  stores a new file and repoints the node; the old file stays, so undo
  works. The hover tools are mouse only; the viewer opened by a click or
  tap offers Crop too when the opener passes one (`openImageFromContainer`'s
  `crop`, from the editor only: Read mode changes nothing). A `title`
  that only repeats the alt text is blanked, or it shows as a tooltip
  over the picture
- Tables: the bundled nord theme stripes odd columns, darkly when the
  *system* is dark; Editor.svelte overrides that with four-class selectors
- Split view: a second note beside the main one (`SplitPane.svelte`,
  `splitNoteId` in `stores/workspace.ts`); Alt+click a tree row or
  `[[link]]`. Both panes reload when a note changes elsewhere, unless
  the user is mid-edit
- Files: pasting or dropping a file (`editor/fileDrop.ts`) inserts
  images inline, audio as a player (`![audio:…](blob:…)`), anything else
  as an attachment link `[name.pdf](blob:<id>)` (`src/lib/attachments.ts`)
  that renders as a chip and opens in a tab or downloads. Typing at a
  chip's edge stays plain text. Blob sync carries attachments like images
- Voice memos with pause/resume, waveform, mic + tab audio
- Meeting mode: long-form recording with structured summary
- Upload existing audio/video for transcription
- Daily notes (`/daily`, `Cmd+D`) — auto-create from Daily Journal
  template, anchored to the requested ISO date

### Recall & Navigation
- Full-text search via MiniSearch (`Cmd+K`)
- Semantic search via local embeddings (MiniLM or multilingual-e5)
- Ask Kurumi (`/`) — hybrid keyword + semantic retrieval with inline
  `[n]` citations, multi-turn conversation, voice mode
- Person page (`/people/{name}`) — contact profile (edit, vCard),
  waiting-for, open questions, recurring meetings and mentioning notes.
  @mentions, References → People and the People list all open it
- The graph (`src/lib/graph/`, docs/organize-and-recall.md "Connections"):
  `model.ts` (types + the vocabulary `KINDS`: ~17 stored kinds with wording
  from both ends and the types they fit, plus derived kinds), `build.ts`
  (`buildGraph(GraphInput)`: stored relations + what notes and records
  already say, read not stored: links, @mentions, a note's projects/topics/
  organisations, a decision's note, a person's company, a project's owner),
  `pack.ts` (`contextPack`: one cited Markdown text about a thing, for people
  and for agents). **That folder is plain erasable TypeScript with relative
  `.ts` imports and no Svelte or `$lib`**: `agent/kurumi-mcp.mjs` imports it
  in Node as it is. Texts there are marked with a local no-op `msg`.
  - Stored: `doc.relations` (`Relation`: `from`/`to` = `{type, id}` of two
    records, `kind`, `label` for `other`, `source` user|agent|extracted|import,
    `by`, `sourceMemoryId`, `status` confirmed|proposed) and `doc.entities`
    (organisations and topics with a page: description, website). Both travel
    in `metadata.json`'s `work` section and in backups. People, organisations,
    topics and projects are keyed by **name** in the graph (that is how notes
    refer to them), relations point at record **ids**: `refFor(type, name)`
    makes the missing person/entity record. A relation whose end is gone is
    ignored, not deleted, so an undo brings it back
  - Rules in the store: one confirmed `reports-to` per person (`addRelation`
    / `confirmRelation` return what they replaced, for undo via
    `restoreRelations`); the same relation said twice, either way round, is
    one; **a proposed relation counts for nothing** (not in the org chart, the
    network or `linksOf` unless asked) until confirmed. Anything an agent
    writes is `proposed`: the assistant's `propose_relation`, the MCP tool, and
    `metadata-import` (default status `proposed`, unknown kind → `other` with
    the kind as label). `mergePeople` and renaming an organisation/topic in
    References (`renameEntityRecord`) repoint relations
  - Extraction (`graph/extract.ts`: the prompt and `readRelations`; optional
    provider method `proposeRelations`, in the OpenAI and OpenAI-compatible
    providers): `proposeRelationsFor(memoryId, text)` runs with the capture
    pipeline and the bell on a note, stores `source: 'extracted'`, `status:
    'proposed'`, the note as `sourceMemoryId`. `ProposedConnections.svelte`
    lists every proposal (on `/proposals` and `/people/chart`); the sidebar
    count adds them to the reminder proposals
  - UI: `Connections.svelte` (any named type: groups, proposals with Confirm /
    Dismiss, provenance in the chip's title, the context pack dialog), on the
    person and project pages and on `EntityPage.svelte` (`/organizations/[name]`,
    `/topics/[name]`). `stores/graph.ts` builds the vault's graph while
    something looks at it. `people-links.ts` (pure) is the people side: org
    chart as a tree, reporting line, `wouldLoop`, `togetherIn` (people sharing
    ≥ 2 notes). `/people/chart`: org chart (CSS tree) + network (force-graph). The
    chart is edited on its page: a "who reports to whom" form, drag a card
    onto another (HTML drag events; a field to drop on for "nobody"), + and ×
    on a card. All through `addRelation`/`removeRelation` with undo
  - MCP server (`agent/kurumi-mcp.mjs`, docs/ai.md; tested by `mcp.test.ts`
    as a child process over stdio): reads the synced folder at each call;
    tools `search`, `about`, `read_note`, `list`, `neighbours`, `guide`,
    `propose_relation`, `add_note`; `--read-only`. No dependencies, the
    protocol is written out. **A change to the folder format or to
    `GraphInput` has to keep `load()` there in step**
- Related notes (`$lib/related.ts`, pure): what notes share (people,
  projects, topics, organisations, tags, link targets), rarer things
  weighing more; shown at once under a note, semantic hits first when the
  embedding model is loaded. Tags and people are read from the text
  (`extractTags`, `extractPeople`), not from stored arrays
- References (`/references`) — also Organizations (`MemoryObject.organizations`,
  `NameField`), Files and Unwritten links (`$lib/references.ts`, pure);
  remove from all notes (`removeName`, `removeTag`: the word stays);
  topics by hand on a note (`NoteTopics.svelte`, `setMemoryName`). Tidied in place: rename and merge on each
  tag / topic / project row, merge on people, *Add person*, *Add event*
  (each one undo; gated on `currentVaultCaps`). Renaming onto an existing
  name is a merge. `renameTag` matches any capitalisation. Tags, people,
  topics, projects, links, and a dates agenda
  of `//dates`, events, open to-dos by due date and the next expected
  date of each recurring meeting
- Read mode (`/read`) — blog-style browsing with folder / tag / date
  / person / topic filter routes
- Graph view (`/graph`) — force-directed memory link visualization
- Weekly review (`/review`) — stats, AI summary, overdue + pending
- Folder tree with unlimited nesting, drag-drop, swipe-delete
- Quick switcher (`Cmd+O` / `Cmd+P`, or `Cmd+K` with an empty query) —
  notes recently opened on this device first (`recentNoteIds` in
  `stores/workspace.ts`), excluding the current note
- Favorites — `favoritedAt` on the memory (synced, doesn't bump
  `updatedAt`); sidebar section, header star, tree row menu
- Notes tree: ⌘/Ctrl+click and Shift+click pick several notes
  (`picked` in FolderTree.svelte; the row menu's *Select* on touch); the
  bar moves them to a folder, tags them (`addTagToNotes`: `#tag` written
  into each body, since a note's tags are read from its text) or trashes
  them (also Delete), each with one undo. Notes only, and
  not in a linked folder
- Vaults: `order` (set by `moveVault`: drag a row in the vault menu, or
  Move up / Move down in Edit vault); unordered ones follow by age.
  `deleteVault` takes the vault's trash and other records with it and
  refuses while notes or folders are in use (`vaultContents` says how
  many). The first vault can be deleted: never assume `DEFAULT_VAULT_ID`
  exists
- Page icons — `icon` on the memory (emoji, or uploaded image as a data
  URL); `IconPicker` / `NoteIcon` components; shown in tree, tabs,
  favorites, switcher, breadcrumb and `[[link]]` hover preview. Emoji
  icons round-trip through git frontmatter (`icon:`), images don't

### Process & Act (Phase 9 controlled action layer)
- **To-dos** (`/actions`, `Cmd+Shift+A`) — promoted from meeting
  drafts or manually created. Inline edit, bulk select, mark done /
  in_progress / cancelled / delete. Due-today list on home page.
- **Reminder proposals** (`/proposals`) — time-anchored follow-ups
  extracted from memories. Approve → creates ActionItem with dueDate.
  Reject / snooze / reopen / delete. Audit log semantics.
- **Draft proposals** (`/drafts`) — email + calendar-event drafts
  extracted from memories. Copy-to-clipboard; no email/calendar API
  integration by design.
- **Browser notifications** — optional; fires for due to-dos every 60s
  while the app is open (with Mark done / Snooze 1h buttons through the
  service worker). Clicking jumps to `/actions`.

### Ontology maintenance (roadmap §6.6)
- **People merge** (`/people`) — detect duplicates, merge rewrites
  `@mentions` across all memory bodies + participant lists + action
  item assignees.
- **Tag normalization** (`/tags`) — merge dupes, rename, flag
  low-value tags (used once).
- **Topic / project merge** (`/topics`) — same dedupe workflow for the
  bare-string entity types.

### Sync
- Local folder sync (`src/lib/sync/local-fs.ts`): writes `kurumi-sync.bin`
  plus a markdown mirror of the current vault, or with "Write all vaults"
  one self-contained subfolder per vault (`.kurumi/vaults.json` maps vault
  id → folder; renamed/removed vaults' folders are pruned).
  Reading back (`syncLocalFS` in `sync/service.ts`): body/tag edits of
  known notes (by frontmatter id), and new `.md` files / directories
  added from outside (`importNewLocalFiles`): files become notes, dirs
  folders (matched by name or slug), new top-level dirs vaults in the
  all-vaults layout. After the mirror is written, imported originals are
  removed if their canonical path is a different file (exact-name check;
  case-insensitive disks make `A.md`/`a.md` one file).
- Coding agents: `.claude/CLAUDE.md` at the top of the folder points Claude Code
  at the guide (`sync/claude-instructions.ts`; adds to a user's file, never
  replaces it; `@` imports are relative to that file). `.kurumi/AGENTS.md` is
  written beside every `metadata.json` from `sync/agent-guide.md`. **Change that guide when the on-disk format or
  what's read back changes**; a unit test runs its JSON examples through the
  importer. Records in `metadata.json` are read back by
  `sync/metadata-import.ts` as a three-way merge against what this device last
  wrote (`sync/folder-state.ts`), by content, not clocks. Writes are guarded
  (`WriteSession`): a file that changed since the sync read it is left for the
  next run, unchanged files aren't rewritten, and one file that can't be written
  doesn't stop the rest. **The sync never deletes a file:** `removeFileByPath`
  and friends move it to `.kurumi/archive/` (named by content, removed only once
  the copy is written). Both-sides edits merge (`sync/text-merge.ts` for bodies,
  `mergeFields` for records); only same-line clashes become a copy. Outside
  changes nothing took in are copied to
  `.kurumi/rescued/` before being replaced (`rescueIfUnread`). Note paths come
  from `noteFilePaths`, never `noteToMarkdownFile` alone: same-titled notes get
  separate files. While open the app watches the folder every 5 s.
  Removing a file or record never deletes (an unmounted disk mustn't); `deleted:
  true` does.
- Pasted formulas (`editor/paste-math.ts`, pure): a rendered formula that
  carries its TeX (KaTeX, MathML: ChatGPT, Claude) is lifted out before the
  HTML becomes Markdown and put back as `$…$` / a `$$` block; in plain text
  `\( … \)` and `\[ … \]` become the same, outside code
- Pasting (`editor/pasteMarkdown.ts`): structured HTML (chat output, web,
  Google Docs) → cleaned → markdown via hast-util-to-mdast → editor
  parser; unstructured HTML (editors) uses the text/plain markdown; VS
  Code code (non-markdown) stays a Milkdown code block.
- Local git agent (`agent/kurumi-agent.mjs`, plain Node, run outside the
  browser): commits that folder and pulls/pushes with the system git. A
  git merge driver CRDT-merges `kurumi-sync.bin`; regenerated files keep
  the local side. Databases with unrelated history are parked as
  `kurumi-sync.incoming-*.bin`, which the app merges via `mergeDoc` and
  deletes.
- Kurumi sync server (`worker/`, method id `r2`, shown as "Kurumi
  server"): Cloudflare Worker + R2. `GET /` is a setup page; `POST
  /claim` works once (token stored as a SHA-256 hash under
  `kurumi-config/`, out of reach of `?key=`); `SYNC_TOKEN` secret still
  accepted. Deploy button: `deploy.workers.cloudflare.com/?url=…/tree/main/worker`.
  Pairing (`sync/pairing.ts` is the format, `sync/devices.ts` uses it,
  `DeviceDialog.svelte` is both ends): `/#/settings/sync?pair=<base64url>`,
  `{url, token}` for the Kurumi server or `{m, c}` for git/S3/WebDAV/Azure
  (never the local folder, never the passphrase). *Add a device* shows it
  as a QR code (`$lib/qr.ts`) and a link; *Connect to another device*
  (welcome screen, Settings → Sync, ⌘K) scans or takes a pasted link. It
  has to work from inside the app: an iOS Home Screen app doesn't share
  storage with Safari, so a link opened there pairs the wrong place. A
  device with notes or a sync of its own asks before using a pairing
  (`pairingNeedsConfirmation`): a link must not be able to send someone's
  notes elsewhere just by being opened.
  Worker tests: `worker/src/index.test.ts` (run by `npm test`); the e2e
  scenario runs the real worker in Node behind an in-memory bucket
- Self-hosted Kurumi server (`server/`, docs/self-hosting.md): the worker's
  own code (`worker/src/index.ts`, imported as TypeScript, Node 22.18+)
  behind `server/kurumi-server.mjs`, which adds the HTTP listener and a
  folder for a bucket (`fileBucket`: one file per object, written to a
  `.part` file then renamed). So the worker may use only `get`/`put` of
  the bucket and nothing Cloudflare-only. `SETUP_CODE` (always set there)
  makes `/claim` need the link printed at start. Pairing links must carry
  the public https address: `PUBLIC_URL`, else `X-Forwarded-Proto/Host`.
  `Dockerfile` (built from the repo root), `compose.yml` + `Caddyfile` for
  https. Tests: `server/kurumi-server.test.mjs` (real HTTP, temp folder).
  `.github/workflows/server-image.yml` builds the image and starts it on
  changes to `server/` or `worker/src/`; a `v*` tag publishes it to
  `ghcr.io/raskell-io/kurumi-server` (x86 + ARM)
- End-to-end encryption (`src/lib/sync/crypto.ts`), optional: R2/S3/
  WebDAV/Azure documents and blobs are sealed ("KRMENC01" | salt | iv |
  AES-256-GCM, PBKDF2-SHA-256 600k). On/off is `doc.syncEncrypted` (synced,
  so every device follows it; a per-device flag made devices re-seal each
  other's readable uploads); keys stay per device in IndexedDB. Not per
  vault: the sync file holds all vaults. Turning on derives a fresh salt
  and key (so a new passphrase really replaces the old); devices converge
  on the salt of the copy they open. A typed passphrase is tried first and
  its key stored only once it opens the copy (a typo can't lock a device
  out); a stored key for that salt is the fallback. Turning off keeps keys
  so the sealed copy can still be read once. Git and the local folder (the
  agent merges its binary) are never sealed
- Git sync: clones to IndexedDB, writes memories as markdown files +
  `.kurumi/metadata.json`, pulls/pushes via isomorphic-git through a
  CORS proxy, detects real conflicts (both sides changed since last
  sync with non-whitespace-equivalent content) and shows a
  side-by-side resolution modal.

### Voice assistant
- Push-to-talk via `Cmd+Shift+V` from anywhere
- Microphone → transcribe → ask → TTS playback
- Voice toggle on home page for hands-free mode
- Inline speak button on every answer

### Languages (`src/lib/i18n/`, docs/translations.md)
- English is written in the code; `locales/<code>.json` (de, fr, es, ja,
  ko, zh) map the English text to theirs, loaded when chosen (Settings →
  Appearance, per device, default: the device's language). **Every text a
  person reads goes through `$t('…')` (Svelte), `tr('…')` (modules, at the
  time it's needed) or `msg('…')` (constants, translated where shown).**
  Whole sentences with `{placeholders}`, counts through `.n`, inline
  markup through `.html` + `{@html}`. Never translate what is stored
  (titles, default names), compared in code (`isLockMessage`, status
  ids), written to files, or sent to models
- The catalog is read off the source (`i18n/extract.ts`); `npm test`
  fails when a language lacks a text, keeps a stale one, or lost a
  placeholder or tag. `npm run i18n` (`scripts/i18n.mjs`): `todo <code>`,
  `merge <code> <file>`, `prune`. A change of English wording needs its
  six translations in the same commit
- Changing the language reloads the page: some text is made once
- Browser tests run in English and select by English `aria-label`s; app
  code must not (use a `data-` attribute)

### Study (`src/lib/study/`, `/study`, docs/study.md)
- Every toggle (`<details>`) in the current vault's notes is a card: title
  = front, content = back. Nothing is set up and no inference is used:
  `scheduler.ts` wraps ts-fsrs (FSRS; the 5.x line, since 6 needs Node 24
  and CI installs with `engine-strict` on Node 22), the rest is counting
- `toggles.ts` (pure, line-based, skips fenced code) reads them, nested
  ones included. A card is tied to its toggle by `<details id="kt-…">`,
  written only by `giveTogglesIds` when the Study page sees toggles
  without one (never by the editor, which keeps the tags byte for byte;
  the note open in the split pane is skipped). No `updatedAt` bump
- Card text is never stored: `studyIndex` derives the cards from the
  notes (parse cached per note body). `doc.studyCards[toggleId]` holds the
  FSRS memory and `seen`, a fingerprint of the card's words (to flag a
  rewritten card), `doc.studyDays['<date>:<device>']` the day's totals
  per device (summed, so devices never overwrite each other),
  `doc.studySettings` the options. All three are made on first use, with
  no schema version bump
- Decks are computed (`decks.ts`): folder › note › H1 › H2. A record
  whose toggle is in no note is "archived" by not being found, not by a
  write. `session.ts` builds the queue (due first by lowest recall,
  interleaved across notes, new cards up to the day's allowance) and
  puts a card back a few cards on if it is due again within 20 minutes
- `game.ts`: points, levels, streak, daily goal. No nagging, by design
- Practice exams (`/study/exercises`, `/study/exercises/[id]`,
  `study/exercises.ts` pure, `study/exams.ts`, `$lib/pdf.ts`,
  `ExercisePicture.svelte`): an exam is a PDF attached to a note in the
  folder "Practice exams" (so blob sync, export and backups carry it; a
  solution's photo is added to that note for the same reason) plus a
  record in `doc.exams`; an exercise (`doc.exercises`) is one or more
  regions of its pages (`parts`, shares of the page), a `type`, and FSRS
  `memory`. Shown as a picture of the region, never as extracted text.
  `proposeExercises` reads the split off the numbering; importance of a
  type = share of exams it comes up in (`standings`); `exerciseQueue`
  serves due before new, one of each type in turn. No inference.
  **pdf.js 5.4 keeps the page count of the last opened document in a
  static (`PagesMapper`), so only one document may be open at a time**:
  `pdfDocument` closes the previous one, and the viewer calls
  `forgetOpenPdf` when it opens its own
- Not in linked folders. The older Flashcards lab (hand- or AI-written
  pairs) is separate; it is scheduled by FSRS too (`Flashcard.fsrs`), and a
  card last scheduled by SM-2 converts at its next review (`fromSm2`)

### Agent (`src/lib/agent.ts`, `src/lib/agent/`, `AgentPane.svelte`, docs/ai.md)
- Providers (`agent/providers/`): Claude through `@anthropic-ai/sdk` (dynamic
  import, `dangerouslyAllowBrowser`: the key is the user's own, on their
  device), OpenAI and any OpenAI-compatible address (`openai.ts`, plain
  fetch; "Your own model", `kurumi-agent-custom`). All speak one
  `TranscriptItem[]`; a provider turns it into its wire format
- **The transcript is append-only and the system prompt and tools are fixed
  per conversation** (`session.system`, `session.transcript`). Never put a
  date or anything per-message into the system prompt, never rebuild earlier
  turns: it breaks prompt caching, and Claude rejects replayed reasoning
  blocks whose history changed. What changes goes into the user message as a
  `<kurumi-context>` block (`agent/context.ts`: vault map with the first
  message, then only a newly opened note). The one rewrite is `compact`
  (long conversations), which also drops every provider-native turn. Cutting
  the conversation back (editing an earlier message) resets the transcript
- Claude requests: no `thinking`, `temperature` or forced `tool_choice`
  (rejected on current models); `output_config.effort`; `fallbacks: "default"`
  where supported; `eager_input_streaming` on tools, so **arguments are
  checked against the tool's schema before anything runs**
  (`agent/validate.ts`); a reply that was cut off or declined never has its
  tool calls run
- Notes are read with `read_note` (whole, by section, or in pieces) and
  changed with `edit_note` (`agent/notes.ts`: exact passage that occurs once,
  one section, append/prepend). A change is applied at once, kept on the tool
  call as `change` (before/after) for the diff card, pushed to the global
  undo stack, and undone only if the note still reads as the agent left it.
  Write tools are refused in linked folders (`WRITE_TOOLS`)
- A model service's refusal goes through `providerProblem(status, body)`
  (`agent/providers/types.ts`): wrong key, unknown model, no credit, too
  many requests, too long, service down; anything else keeps the status and
  the start of the reply
- A new tool: a spec in `TOOLS`, a case in `executeTool`, a status label,
  an icon and past-tense label in the pane, and `WRITE_TOOLS` if it writes.
  Workflows get `WORKFLOW_TOOLS` (reading and proposing only)
- Talking on a phone (`isMobile` in the pane, `agent/speech.ts`): one large
  button; `pressEnd` decides send / cancel / hands-free from how long and how
  far the press went. `primeSpeech()` (voice.ts) must be called inside the
  press: phones only let a page play sound a tap started, and the reply
  comes seconds later, so the one shared player is started silently then.
  `forSpeech` turns a reply into words. The phone top bar has the button
  that opens the pane (`data-open-agent`)
- Reorganising: `move_notes` applies up to `MOVE_WITHOUT_ASKING` notes at once;
  more become a `MovePlan` on the tool call (`plan`, status pending) that the
  person applies or skips from its card (`applyMovePlan` / `undoMovePlan`).
  `set_properties` fills database values by property label
- The selected passage (`stores/note-selection.ts`, watched by the layout
  because opening the pane moves the browser's selection) goes into the
  context block of the next message. `answerFromNotes` answers Ask Kurumi
  with the chosen model when it is Claude or the user's own (`ask.ts`
  imports the agent on demand)
- Browser tests stand in for both APIs by request interception, the real SDK
  running in the page ("agent: knows the vault…", "agent with Claude…")

### Safety net
- Snapshots (`db/snapshots.ts`, Settings → Data): a daily copy of the
  document in IndexedDB (7 kept, fewer for large vaults), plus manual
  ones and one before pairing a device that has notes. Restore is
  `restoreMissingRecords`: records the copy has and the document lacks
  come back; nothing existing changes, so it is safe with sync
- `storage-risk.ts` + `StorageNotice.svelte`: the home page warns when
  notes exist only in a browser tab without sync (`only-copy`), and when an
  installed app holds 25 or more with no sync and no backup or export in the
  last month (`one-device`; exports call `noteBackupMade`)
- `diagnostics.ts` + `ReportProblem.svelte`: version, browser, sync state
  and recent errors (scrubbed of addresses and long values), copied or
  opened as an issue; nothing is sent by the app
- `hooks.client.ts` runs before the app and may import only modules that
  import nothing of the app (`recent-errors.ts`, `desktop`). Importing the
  database or sync there made a cycle with SvelteKit's start-up that the
  dev server tolerates and the production build does not (blank page,
  "reading 'init'"). `npm run test:pwa` is the check: run it after
  touching start-up code
- Sync errors (`sync/explain.ts`, pure): transports throw what they got
  ("S3 PUT failed (403)…", "Failed to fetch"); `setSyncError` and
  `setGitSyncError` turn that into one of a few whole sentences (constants,
  translated where shown) and keep the raw text as `detail`. A sentence
  written for people passes through unchanged, so `isLockMessage` and
  friends still compare. **Check sync** (`sync/doctor.ts`,
  `SyncCheck.svelte`): online → storage answers → a test write
  (`kurumi-sync/check`) → the synced copy opens → a full sync; a failed
  step skips the rest. A new sync method adds its test to `tests` there
- Updates (`whats-new.ts`): the first start after a version change shows
  one notice with a link to that version's release notes
  (`kurumi-seen-version`, per device)
- Sync server devices (`/devices` in worker/src/index.ts,
  `sync/server-devices.ts`, `DeviceList.svelte`): each added device gets
  its own token; one can be removed. Older servers answer 404 and the
  app falls back to sharing this device's token
- No device left (docs/sync-server.md): the server keeps only hashes, so
  a lost key can't be shown. Ahead of time: a recovery link
  (`recoveryLink` in `sync/devices.ts`, a device token named
  `RECOVERY_NAME`; `DeviceList.svelte` warns while one device is the only
  way in). Afterwards: the owner sets a `SYNC_TOKEN` secret, and the
  server's page takes it (`POST /connect` → a pairing link with a token of
  the new device's own). The by-hand form completes the address
  (`sync/server-address.ts`: the server's page at `/` answers anyone, so
  without `/sync` a test looked connected)

### First-time guidance
- `$lib/guide.ts` (plain data, unit tested): the six **First steps** and
  the how-tos on `/help` ("Guide": sidebar footer, ⌘K *Help*, welcome
  screen). Steps tick off from the vault (`completedSteps`; the example
  vault doesn't count); the ones that leave no trace are remembered per
  device (`markStep`). Buttons run through `guide-actions.ts`
- `FirstSteps.svelte`: on the home page for newcomers only (under 25
  notes, not in the example vault, dismissible), always on `/help`
- A new feature a newcomer should meet gets a how-to there, linking to
  its page in docs/ (a unit test checks the file exists)

### Templates
- Parameterized markdown templates with `{title}`, `{date}`,
  `{weekday}`, etc.
- Starter templates seeded on first run (Meeting Notes, Daily
  Journal, Project Brief)
- `/templates` management page

### Export / Import
- Markdown export in three formats (vanilla, Hugo, Zola) with
  full front matter, transcripts, summaries, action items, open
  questions. Images, recordings and attachments go into `<vault>/assets/`
  in the ZIP, linked relatively (`collectAssets` / `linkAssets`)
- Notion import (`utils/notion-import.ts`): the "Markdown & CSV" ZIP
  (ZIPs inside are opened); ids stripped, page tree → folders, page links
  → [[wikilinks]] (`[[Title|text]]` when the link text differs), files stored
  as blob refs, databases (CSV + folder of row pages; `_all.csv` preferred) →
  Kurumi databases with typed properties, values matched to pages by title
- A second example, `Example: Home` (`createHomeExampleVault`: a trip, the
  household, a book, four templates); `isExampleVaultName` tells both apart
  from the person's own vaults
- Example vault (`src/lib/example-vault.ts`): welcome screen "explore an
  example" or ⌘K "Explore example vault"; a separate vault named
  `Example` with a project, meeting series, to-dos, decisions, questions,
  people and a note of toggles for Study, dated relative to today
- Single-memory download from memory detail page
- All-vaults ZIP export (one top-level folder per vault, named by
  `vaultDirNames` in `markdown-export.ts`, shared with the folder mirror)
- Obsidian vault import
- Full JSON backup / restore

### Organization
- Work section: Projects (/projects, /projects/[id]), Meetings
  (/meetings, /meetings/[id]), Decisions (/decisions), Questions
  (/questions). Notes link to projects via chips under the title; the
  note ⋯ menu logs decisions/questions and adds agenda items
  (`NoteRecordDialog`). Person pages show what's waiting on them
- To-dos: Active / Waiting for / Completed tabs; list or Kanban board (Open / In progress / Done, drag
  or arrows), filters by project (from the source note) and assignee
- Labs (`stores/labs.ts`, Settings → Labs, off by default): Habits,
  Flashcards, Timeline, Smart folders
- Canvas (`/canvas/[id]`, `$lib/canvas.ts`): a memory of type `canvas` whose
  body is JSON Canvas (Obsidian's format; note cards add `memoryId`). `addCanvas`,
  `notePath` (canvases open on their board; `/memory/<id>` redirects). Search
  indexes `canvasText`. Obsidian import reads `.canvas`; Markdown export writes it
- PDF viewer (`PdfViewer.svelte`, `stores/pdfViewer.ts`, pdf.js legacy build,
  loaded on first use; the worker is .mjs, hence `mjs` in the precache globs).
  Highlights: `doc.pdfHighlights` by file ref (CRDT sync and backups; not in git
  metadata). Page links: `[name, p. 3](blob:<id>#page=3)`
- Databases (`/database/[id]` wraps `components/database/DatabaseView.svelte`,
  also embedded in notes as ```database blocks: `editor/databaseBlock.svelte.ts`,
  `DatabaseBlock.svelte`; Read mode mounts them in place), `$lib/database.ts`:
  a folder whose notes are rows. Relation/rollup/formula properties: values via
  `propertyValue(memory, prop, properties, ctx)` with `ComputeContext`
  (`stores/compute.ts`); formulas are `$lib/formula.ts` (own parser, no eval).
  Views: table/list (grouped: `groupRows`), board, gallery, calendar, timeline
  (`dateField`/`endDateField`). Templates: `setDatabaseTemplates` (shared like
  properties), `addRowFromTemplate`. `DatabaseView`s (table/board/gallery/calendar, own columns, filters,
  sort) share one property schema per folder: change it only through
  `setDatabaseProperties`. Values are `MemoryObject.customProps` (by property
  key), written with `setMemoryCustomProp`, which stamps `propsChangedAt`: git
  sync carries values in metadata `notes[id].customProps` and merges them on
  that stamp, like favorites; views travel as `work.databaseViews`. Entry
  points: folder menu *Open as database*, ⌘K *New database*; rows show their
  properties on the note (`NoteProperties.svelte`). Notion CSVs import as
  databases (`readNotionDatabase`, `inferPropertyType`)

### Plugins (`src/lib/plugins/`, docs/plugins.md)
- One JS file with a `/* kurumi-plugin {manifest} */` header; installed per
  device (IndexedDB `kurumi-plugins`) from a URL or file after the user
  approves its permissions (`read`, `write`; commands/notices need none)
- Runs in `<iframe sandbox="allow-scripts">` (opaque origin) with CSP
  `default-src 'none'`; talks to `host.ts` by postMessage, which only answers
  that frame and checks `mayCall(permissions, method)`. Never add
  allow-same-origin, and keep the network blocked
- Settings → Plugins (`PluginSettings.svelte`; settings' `set-*` row styles
  are global so components can use them); commands show in ⌘K

### Desktop app (`desktop/`)
- Tauri 2, its own package (like `worker/`), Rust in `desktop/src-tauri/`.
  Embeds `build/` at compile time, served from `tauri://localhost`
  (`https://tauri.localhost` on Windows; fixed origin = the vault survives
  updates). `.dmg` (universal) / `.exe` / `.AppImage`; version from the root
  `package.json`. `.github/workflows/desktop.yml` builds + self-tests them,
  and attaches them to the release on a `v*` tag
- System web engine: WebKit on macOS/Linux, so it's Safari's feature set.
  `isTauri()` (`src/lib/desktop/`); `isDesktopApp()` in `pwa.ts` skips the
  service worker. Code relying on the worker or a Chromium-only API needs
  a fallback there
- Folder sync: `src/lib/desktop/folder-handle.ts` stands in for the File
  System Access API (installed as `window.showDirectoryPicker` by
  `hooks.client.ts`), backed by `src-tauri/src/folders.rs`, which only
  reaches picked folders. Stored handles come back from IndexedDB as plain
  data: read them through `storedHandle()` in `local-fs.ts`. A new handle
  method used by the sync must be added there too
- `npm test` in `desktop/` = debug build + `selftest.mjs` (the app checks
  itself from inside the webview, `KURUMI_SELFTEST`). Settings → Desktop app:
  downloads in a browser, an update check in the app (`desktop/release.ts`,
  the GitHub releases API). Prerendered pages use
  absolute asset paths (`paths.relative: false`) because Tauri answers
  unknown routes with `index.html`. Unsigned for now (ad-hoc on macOS)
- Linked folders (`src/lib/linked/`, `src-tauri/src/linked.rs`; plan in
  `.claude/plans/linked-folder-vault.md`): a folder of Markdown notes shown as
  a vault and read where it lies; read-only unless "Allow editing" is on in the
  vault's dialog. Its notes live in memory
  only (`backend.ts`; ids `lf.<vault>.<path>`, folders `lfd.…`, vault ids
  `lv-…`, config per device in localStorage) and are **never** in the document,
  IndexedDB, a backup or a sync upload. The rule in `store.ts`: `memoriesView()`,
  `getCurrentVaultId()` and everything that saves, syncs, exports or generates
  stay document-only; a reader that should show linked notes opts in
  (`memoryObjects`, `folders`, `getMemoryObject`, `findBacklinks`, tags, …), and
  the `doc…` exports (`docVaults`, `docCurrentVaultId`, `docMemoryObjects`, …)
  are for sync and settings. `updateMemoryObject` / `addMemoryObject` on linked
  ids go to the files (`saveLinkedNote`, `createLinkedNote`: hash-guarded
  `linked_write` / `linked_create`, never the document); other mutators refuse
  with a notice; capture entry points ask `canCreateNotes()` (`'capture'` for
  recordings and uploads, which need the document); the UI gates on
  `currentVaultCaps`. A long poll (`linked_changes`) applies outside changes.
  Saving: the note page maps the editor's text back onto the file's
  (`write-back.ts`, against the editor's serialisation of the untouched note
  from `onready`), so only edited lines change and an untouched note is never
  written; a file that changed meanwhile is merged by lines or held for the
  user (`linkedSaveIssues`, banner + `LinkedConflictDialog`). One frontmatter
  line may be edited (`setScalarField`: title, "updated"), nothing else.
  Kurumi never deletes a file there: a blank new note is a draft without a
  file until its first change (`isLinkedDraft`), and a note whose file was
  deleted outside stays open as `linkedGoneNote` until saved anew or discarded.
  Keyed links are drawn as titles by a decoration (`editor/wikilink.ts`).
  Images beside a note are read with `linked_read_bytes` into object URLs
  (`linkedFileUrl`, released with the note); `linked_reveal` shows a file.
  Browser tests fake the desktop app (`fakeDesktop` in `e2e/smoke.mjs`).
  `linked-isolation.test.ts` guards this: if it fails, fix the path that leaked.
  Links there resolve by key (`[[project.foo]]`, frontmatter `id`), then title,
  then filename: always through `vaultLinkResolver` / `$lib/linked/links`.
  Frontmatter is kept byte for byte (`frontmatter.ts`), never re-serialised.
  `src/lib/linked/` imports nothing of the folder sync

### Offline (PWA)
- `UpdateToast.svelte` registers the Workbox service worker (production
  builds only; `registerType: 'prompt'`), so new versions wait for the
  user to click Reload instead of reloading mid-edit
- The app shell and assets are precached. The ONNX runtime (jsdelivr)
  is cached CacheFirst and model weights sit in transformers.js's own
  cache, so local AI works offline after one online run (Settings →
  Local AI → Download all)
- `static/sw-notify.js` (imported into the generated worker) handles the
  share target POST (`/share-target` → stashed → `/?share=incoming`),
  notification Mark done / Snooze 1h, periodic due checks and the icon
  badge. It shares the `kurumi-sw` IndexedDB (`shared`, `pending`,
  `snoozed`) with `src/lib/pwa.ts`; keep store names in step
- `src/lib/pwa-boot.ts` (after DB init): asks for persistent storage,
  keeps the badge (your due/overdue to-dos), applies queued notification
  actions, and imports `.md` files opened with Kurumi (`launchQueue`)
- `src/lib/incoming.ts` turns shares and opened files into notes
  (recordings → transcribed memos, images inline, markdown parsed, other
  files as attachments)
- Manifest: share target with files, app icon shortcuts (`/?new=note`,
  `/?new=voice`, `/#/daily`, `/#/actions`), `.md` file handler, and
  `launch_handler: navigate-existing` so launches reuse the open window.
  Not focus-existing: that may never perform a share's POST. The window
  reloads, so editors save on `pagehide`; that IndexedDB write can be cut
  off by the unload, so the text is also stashed in localStorage
  (`src/lib/unsaved.ts`) and applied at the next start if missing
- `stores/notice.ts` + `NoticeToast.svelte`: one short app-wide message
  (`showNotice`), e.g. an attachment not synced to this device yet
- Settings → Offline & storage says what this browser can't do as an
  installed app (iOS: no share target, file handling or background checks)
- When sync runs (`setupVisibilitySync` / `setupAutoSync` in
  `sync/service.ts`): at start, 2 s after an edit, when the app is hidden
  or closed with unsynced changes (`flushSync`; phones put the app away
  without `pagehide`, so editors save on `visibilitychange` too), and when
  another device synced. That last one is the head marker: after a sync,
  `publishHead` writes the document heads to `kurumi-sync/head` through
  the object API (sealed when encryption is on); `watchRemote` reads it
  every 20 s while visible and runs a full sync only if it moved. A sync
  that only took changes in doesn't trigger another (`hasUnsyncedChanges`
  compares heads with what the last sync pushed: push through
  `binaryToPush()`)
- Sync skips network methods while offline and runs on `online`;
  SyncFab shows "Offline". Settings → Offline & storage shows status,
  space used, version (`__KURUMI_VERSION__`), and resets the offline copy

### Performance notes
- Speech to text runs in a worker too (`inference/speech.worker.ts`; on the
  main thread, setting Whisper up and running it froze the page, which looked
  like a model that had stopped loading). A recording the worker fails at is
  done on the page instead. `load-progress.ts` (pure) adds transformers.js's
  per-file reports up into one figure with megabytes and names the set-up
  phase after the last file; a watchdog in `local-models.ts` marks a load
  `stalled` when nothing was heard for longer than its phase allows, and
  `retryPipeline` starts it over (a superseded load must not report: `current()`).
  **Not covered by a browser test:** puppeteer can't reliably intercept a
  worker's first requests, and the real model is a 150 MB download
- Embeddings run in a Web Worker (`inference/embed.worker.ts`, wired
  through `loadPipeline('embed')`); vectors are cached in memory and
  searches don't wait for a big re-index
- The MiniSearch index updates incrementally (`syncIndex`)
- The tree renders 200 notes per folder level with "Show more"
- Keep heavy modules off the first load: the layout lazy-loads the agent
  pane, command palette and split pane; git sync loads isomorphic-git on
  first use (import `$lib/git/status`, not the `$lib/git` barrel, from eager
  code); JSZip loads on export. Don't import `$lib/editor/*` from components
  every page uses (MarkdownRenderer): it pulls in ProseMirror

### Back and forward
- `stores/history.ts` keeps the list of paths visited beside the browser's own
  history, only to know whether Back/Forward have anywhere to go (the buttons
  in the top bar; `history.back()` does the moving). It can't ask the browser:
  the hash router replaces the address after every navigation, and one step
  Back arrives as two navigations (the bare address, then the router's
  `goto(…, replaceState)`). So after a `popstate` only the router's aligning
  hop counts (`routerAligning()`, asked once per navigation). The hash now
  carries the query (`updateHashFromPath(pathname + search)`), or a page come
  back to lost its tab
- Lists remember their filter and tab for the visit (`lastFilters` in
  `$lib/references`, the chart's tab in sessionStorage): Back lands on the list
  as it was left. `filterPeople` / `matchesText` (pure) do the searching;
  `PeopleFilterBar.svelte` is the bar

### Undo (global)
- 30-entry, 5-minute in-memory undo stack
- `Cmd+Z` from anywhere pops the last destructive action
- Toast shows the latest entry for 6s with an Undo button
- The rule: **an action that removes or moves something either pushes an
  undo entry or asks first.** Wired into the list pages, the records
  (projects, decisions, questions, people, agenda items), the notes tree
  (delete, every kind of move incl. to another vault, tag), references,
  version restore and the assistant's changes. A folder's undo also puts
  its contents back (deleting moves them to the top level). What can't be
  undone asks first: empty trash, delete vault / template / snapshot,
  remove a device

## Project structure

```
src/
├── lib/
│   ├── ai/                  # Legacy AI config (OpenAI key, model choice)
│   ├── ask.ts               # Ask Kurumi orchestration (hybrid retrieval)
│   ├── components/          # Svelte components
│   │   ├── Editor.svelte
│   │   ├── FolderTree.svelte
│   │   ├── CommandPalette.svelte
│   │   ├── GitConflictModal.svelte
│   │   ├── UndoToast.svelte
│   │   ├── VoiceRecorder.svelte
│   │   └── ...
│   ├── db/                  # Automerge + IndexedDB + migrations + CRUD
│   │   ├── types.ts         # All entity types + KurumiDocument
│   │   ├── store.ts         # Derived stores, CRUD, pipeline, migrations
│   │   ├── blob-store.ts    # Raw blob storage for audio/media
│   │   └── index.ts
│   ├── embeddings.ts        # Semantic search via transformers.js
│   ├── git/                 # isomorphic-git sync service
│   │   ├── service.ts       # syncGit, conflict detection, push/pull
│   │   ├── convert.ts       # Memory ↔ markdown file conversion
│   │   ├── fs.ts            # LightningFS wrapper
│   │   └── status.ts        # Sync state store
│   ├── inference/           # Provider abstraction + router
│   │   ├── types.ts         # InferenceProvider interface + task types
│   │   ├── router.ts        # SimpleInferenceRouter
│   │   ├── local-models.ts  # transformers.js pipeline cache
│   │   ├── settings.ts      # Local model selection persistence
│   │   └── providers/       # WhisperLocal, TextLocal, TtsLocal, OpenAI
│   ├── notifications.ts     # Browser notification loop for due actions
│   ├── search/              # MiniSearch keyword index
│   ├── stores/
│   │   ├── snackbar.ts      # Cross-component UI signals
│   │   └── undo.ts          # Global undo stack
│   ├── sync/                # Sync orchestration (delegates to git or R2)
│   ├── utils/               # markdown-export, obsidian-import
│   └── voice.ts             # Push-to-talk + TTS with provider fallback
├── routes/
│   ├── +layout.svelte       # Sidebar, keyboard shortcuts, boot
│   ├── +page.svelte         # Home / Ask Kurumi + due-today strip
│   ├── actions/             # To-dos (ActionItem) list + board
│   ├── daily/[date]/        # Daily notes
│   ├── drafts/              # Email/calendar draft review
│   ├── graph/               # Graph view
│   ├── memory/[id]/         # Memory detail + editor
│   ├── people/              # People management + merge; [name]/ person page
│   ├── proposals/           # Reminder proposals review
│   ├── read/                # Blog-style reader with filters
│   ├── references/          # Tags / people / dates (+ due to-dos, meetings) / links
│   ├── review/              # Weekly review
│   ├── settings/[[section]]/ # One page per settings section (/settings/sync, …)
│   ├── tags/                # Tag normalization
│   ├── templates/           # Template management
│   ├── topics/              # Topic + project merge
│   └── trash/               # Soft-deleted memory restore
└── app.css                  # Theme variables
```

## Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd/Ctrl + K` | Command palette / search |
| `Cmd/Ctrl + O` / `P` | Quick switcher (recent notes first) |
| `Cmd/Ctrl + N` | New note |
| `Cmd/Ctrl + [` / `]` | Back to the previous page / forward again |
| `Cmd/Ctrl + D` | Today's daily note |
| `Cmd/Ctrl + G` | Graph view |
| `Cmd/Ctrl + R` | References |
| `Cmd/Ctrl + ,` | Settings |
| `Cmd/Ctrl + Z` | Undo last destructive action |
| `Cmd/Ctrl + Shift + R` | Read mode |
| `Cmd/Ctrl + Shift + A` | To-dos |
| `Cmd/Ctrl + Shift + V` | Voice assistant push-to-talk |
| `Cmd/Ctrl + Shift + I` | Inbox |
| `Cmd/Ctrl + Shift + C` | Calendar |
| `Cmd/Ctrl + Shift + F` | Toggle focus mode |
| `Cmd/Ctrl + \` | Collapse / expand sidebar |
| `Cmd/Ctrl + `` ` | Toggle agent pane |
| `Cmd/Ctrl + F` | Find in note |
| `Cmd/Ctrl + Option/Alt + F` | Find and replace |
| `Escape` | Close menu/modal/sidebar |

`Cmd/Ctrl + K`, `O`, `P`, `N`, `F`, `\` and `` ` `` also fire while typing in an input or the editor.

App shortcuts are defined in `src/lib/shortcuts.ts` and can be rebound
per device in Settings → Keyboard shortcuts.

On list pages (`/actions`, `/proposals`, `/drafts`):

| Shortcut | Action |
|----------|--------|
| `j` / `↓` | Next item |
| `k` / `↑` | Previous item |
| `Space` | Toggle selection (bulk) |
| `Enter` | Open source memory |
| `d` / `Delete` | Delete |
| `x` | Mark done (actions) |
| `e` | Edit (actions) |
| `a` | Approve (proposals) |
| `r` | Reject (proposals, drafts) |
| `s` | Snooze (proposals) |
| `c` | Copy (drafts) |
| `Escape` | Clear selection / unfocus |

## Development

```bash
npm install
npm run dev          # dev server
npm run build        # production build
npm run preview      # preview built app
npx svelte-check     # type + a11y + css check (should be 0/0)
npm test             # unit tests (Vitest)
npm run test:e2e     # browser smoke tests (e2e/smoke.mjs; starts vite dev,
                     # headless Chrome; set CHROME_PATH if needed)
npm run test:pwa     # production build + service worker checks (e2e/pwa.mjs)
npm run test:live    # needs OPENAI_API_KEY: reminder recurrence + Realtime session
                     # against the live API (e2e/live-openai.mjs; not in CI)
npm run screenshots  # production build + docs/images/*.webp from the example
                     # vault (e2e/screenshots.mjs; THEME=dark for *-dark.webp)
```

**Website** (`site/`, `scripts/site.mjs`, `scripts/site-lib.ts`; `npm run
site` after a build, run by the deploy): plain HTML and one stylesheet, no
script, written into `build/`. `/welcome` is the marketing page
(`site/welcome.html`: every claim is something the app does, and it says
what Kurumi is not; change it with the app). `/manual/` is the guides in
`docs/` as pages: `docs/README.md` is the contents (a guide not listed
there fails the build), links between guides and heading anchors work in
both places, `docs/tour.md` shows every screen. `site.test.ts` builds it
and fails on a dead link, a missing picture or a screenshot without its
dark twin. The service worker leaves `/welcome` and `/manual` to the
network. The app links there through `manualUrl()` / `SITE_URL`
(`$lib/guide.ts`). `manualSet` in `e2e/screenshots.mjs` takes the manual's
screens; a new screen in the tour gets a shot there.

**Docs:** README.md is the short overview; user and developer guides
live in `docs/` (index: `docs/README.md`). A user-visible change updates
the guide that covers it; a changed screen means re-running
`npm run screenshots` (and `THEME=dark npm run screenshots`); it also copies
the note shot to `static/about/` for Settings → About (`AboutKurumi.svelte`,
a landing page: keep it to the pitch, the feature tour lives in docs/). Images are
embedded with `<picture>` (light + dark). `static/llms.txt` links the
main guides.

Node: `engines` in package.json is the oldest Node supported and what the
pipelines install (`engine-strict`); `engines.test.ts` fails when a locked
dependency needs a newer one, whatever Node runs the test.

CI (`.github/workflows/ci.yml`) runs svelte-check, unit tests and the
build, plus a `browser` job with both browser suites: Chrome with
`--no-sandbox` when `CI` is set, in a window under `xvfb-run` with
`HEADFUL=1` (headless Chrome on Linux reports `(hover: none)`, which
hides the hover UI the tests use). Deploys don't wait for CI.

Windows signing (`sign-windows` in desktop.yml, setup in desktop/README.md):
SignPath Foundation signs the installer after the release is published and a
person approved it; nothing runs until the repository has
`SIGNPATH_ORGANIZATION_ID` and `SIGNPATH_API_TOKEN`. docs/code-signing.md is
the policy the Foundation requires (the term "Code signing policy" must stay on
the home page, the downloads and the release notes): keep it true.

Desktop installers are also attached under names without the version
(`Kurumi-macOS.dmg`, `Kurumi-Windows-setup.exe`, `Kurumi-Linux.AppImage`),
which the website's download buttons link through
`releases/latest/download/…`: keep those names.

**Releases:** bump `version` in package.json (`npm version X.Y.Z
--no-git-tag-version`, semver), commit, then tag that commit with an
annotated `vX.Y.Z` tag summarising the release and push it
(`git push origin vX.Y.Z`; origin pushes to GitHub and Codeberg). The
app shows `version · commit · build date` (`__KURUMI_VERSION__`) in
About and Settings → Offline & storage. The tag also builds the desktop
apps onto its GitHub release (`desktop.yml`) and publishes the sync
server image as `ghcr.io/raskell-io/kurumi-server:X.Y.Z` and `:latest`
(`server-image.yml`). Tag notes follow v0.9.0: a title line, then short
sections of what changed for the person using it.

**Invariant:** `npx svelte-check` should always return
`0 errors and 0 warnings`. CI and local pre-push runs enforce this.

## Design decisions

### Why Automerge CRDTs?
- Conflict-free sync across devices without a central merge server
- Binary format is compact
- Local-first architecture with optional sync

### Why SvelteKit over Next.js?
- 40% smaller bundle (critical for a PWA that preloads local ML models)
- Svelte 5 runes are ergonomic for reactive state
- Static adapter deploys cleanly to Pages/GitHub Pages

### Why git sync over a dedicated backend?
- User owns the data — any GitHub/GitLab/Codeberg repo works
- Markdown round-trip means the repo is human-readable and grep-able
- Zero ongoing infrastructure cost

### Why put inference behind a router?
- Lets us register local providers first and fall back to remote
  without touching caller code
- Enables "private-first" or "offline-only" policies later without
  rewriting extraction pipelines
- Same interface works for transcribe / summarize / TTS / Q&A

## Contributing

MIT licensed (`LICENSE`). Fork and adapt for your own setup. The original
phase plan is `.claude/plans/kurumi-roadmap.md` (largely done); what's
next is tracked in `.claude/plans/next-phase-roadmap.md`.
