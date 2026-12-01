# Organize & recall

Folders are for browsing; links, tags and people are how Kurumi connects
things. You don't have to file a note to find it again.

## Vaults

A vault is a separate set of notes, folders, people and to-dos: work and
personal, say. Switch, create, rename or delete vaults from the menu at
the top of the sidebar, and give each an icon or your own logo. Sync
carries every vault.

- **Order:** drag a vault up or down in that menu, or open *Edit vault*
  (the pencil) and use *Move up* / *Move down*. The order syncs; a new
  vault goes to the end.
- **Delete:** *Edit vault* → *Delete this vault…*. A vault that still has
  notes or folders in use can't be deleted: the dialog says how many, and
  they have to be moved to another vault or to the trash first. What is
  in the vault's trash is deleted with it, as are its to-dos and other
  records. Your only vault can't be deleted; create another one first.
- Each device stays in the vault it is showing, whatever other devices
  have open.

## Folders and the tree

Folders nest without limit. In the sidebar tree:

- drag notes and folders to move them;
- hover a row for `+` (new note inside) and `⋯` (rename, copy
  `[[link]]`, move, delete); right-click works too;
- swipe a row left on touch screens to delete it;
- pick several notes as in a file manager: `Cmd/Ctrl`+click adds or
  removes one, `Shift`+click takes everything in between. A bar appears
  with what to do with them: *Move to…* a folder (or drag them there),
  *Tag* (the tag is written into each note that doesn't have it yet), or
  *Trash* (also the `Delete` key). Each is one step to undo; `Escape`
  lets go of the notes. On a touch screen,
  *Select* in a note's `⋯` menu starts it, and a tap then picks further
  notes;
- Alt+click a note to open it beside the current one.

Large folders show 200 notes and a *Show more* button.

## Databases

Any folder can be a database: right-click it → *Open as database*, or
⌘K → *New database*. Its notes are the rows, and you add properties:
text, number, select, multi-select, date, checkbox, URL, person, and:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/database-dark.webp">
  <img src="images/database.webp" alt="A folder opened as a database: its notes as rows of a table, with filter, sort and properties">
</picture>

- **Relation:** links to rows of another database (or any note). Pick them
  from a list; typing a new name adds a row there.
- **Rollup:** sums up a relation: count, sum, average, min, max, earliest or
  latest date, percent checked, or the values themselves.
- **Formula:** worked out per row, e.g. `prop("Points") * 2`,
  `if(prop("Done"), "✓", "")`, `dateBetween(prop("Due"), today(), "days")`.
  Text, maths, logic and date functions; the editor shows the result for
  the first row as you type.

- **Views:** table and list (both can be grouped by any property), board
  (grouped by a select property; drag cards between columns), gallery,
  calendar (by a date property; drag to another day) and timeline (from a
  start to an end date; drag a bar to move it, its end to change its length).
  Add views as tabs; each keeps its own filters, sort and shown properties,
  and all share the properties.
- **Templates:** the arrow next to *New* adds rows from a template (a title,
  where `{date}` is today, a body and property values).
- **In a note:** `/database`, or the database's ⋯ → *Copy embed for a note*.
- **Editing:** click a cell. In a select, type a new option to add it.
  *New* adds a row (a note in the folder); a row passing a view's
  filters keeps their values.
- **On the note:** a row's properties sit under its title, editable.
- A database folder has a database icon in the tree; click it to open
  the database. *Turn back into a folder* (view ⋯ menu) removes the
  views; the values stay on the notes.

Properties sync with every method. In git sync they're merged per note,
the side that changed them last winning.

## Canvas

A canvas is a board for thinking spatially: ⌘K → *New canvas*, or a folder's
menu → *New canvas*. Double-click the board for a text card (Markdown), or add
a note, a link or a group from the toolbar. Select a card to resize or color
it, and drag one of its side dots onto another card to connect them; a
connection can have a label and an arrow. Drag the board to pan, scroll or
pinch to zoom. Canvases use Obsidian's open JSON Canvas format: Obsidian's
`.canvas` files import with the vault, and the Markdown export writes them
back.

## Favorites, icons and tabs

- **Favorites:** the star in a note's header pins it to the top of the
  sidebar.
- **Icons:** give a note an emoji or an image; it shows in the tree, tabs,
  the switcher and link previews.
- **Tabs:** the notes you open line up as tabs above the editor. Drag to
  reorder, middle-click to close. **Pin** the ones you're working on (the
  pin on a tab, right-click, or ⌘K *Pin this note as a tab*): pinned tabs
  stay on the left, come back after a restart and are never pushed out
  by newer tabs. Pins are kept per device. Tabs share the top bar with the
  open note's controls (word count, edited time, favorite, history, menu);
  when they no longer fit, the rest wait behind a small stack with a count:
  click it, or press ↓ on it, for the list.

## Tags, people and topics

- **Tags** come from `#hashtags`. `/tags` finds duplicates, merges and
  renames them (every note is updated) and points out tags used only once.
- **People** are everyone you `@mention`. `/people` lists them, finds
  likely duplicates (`@Ana` and `@Ana Ruiz`) and merges them across all
  notes, meeting participants and to-dos.
- **Topics and projects** found in recordings can be deduplicated the
  same way in `/topics`.

Long lists have a search field: *References* shows one on every tab with
more than a handful of entries. For people there are filters too: by company,
by whether they have a profile or are only mentioned in notes, by whether
they are in the org chart, sorted by name or by how many notes mention them.
The field searches names, roles, companies and e-mail addresses, whatever
the accents. What you set stays while the app is open, so opening a person
and coming back finds the list as you left it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/people-dark.webp">
  <img src="images/people.webp" alt="The People list with two people, their role and company">
</picture>

### People

Each person has a page (click any `@mention`): contact details (with a
vCard download), what you're [waiting for](work.md#waiting-for) from
them, open questions, the recurring meetings you share, and every note
that mentions them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/person-dark.webp">
  <img src="images/person.webp" alt="A person page with contact details, a to-do Kurumi is waiting for from them, a shared meeting and notes that mention them">
</picture>

## Connections: how things relate

Notes already connect things: a `[[link]]` joins two notes, an `@mention`
joins a note and a person, a note's project and topics say what it is about.
*Connections* adds what no note says in so many words: who reports to whom,
who works where, which company is whose customer, what depends on what.

People, organisations, topics and projects each have a page with a
**Connections** section. Choose *Add*, say how the two relate, and name the
other one:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/connections-dark.webp">
  <img src="images/connections.webp" alt="A person's page with their connections: the reporting line, who they report to and work with, the meeting they attend and where they work">
</picture>

| Kind | Read from the other end | Between |
|------|-------------------------|---------|
| Reports to | Manages | People. The solid line of the org chart: one per person, a new one replaces the old |
| Dotted line to | Dotted-line manager of | People. A second, functional or project line |
| Works with · Knows | the same | People |
| Mentors · Assists | Mentored by · Assisted by | People |
| Works at | Employs | A person and an organisation |
| Member of | Has as member | A person and a project, organisation, topic or recurring meeting |
| Responsible for | In the hands of | A person or organisation and a project or topic |
| Customer of · Supplier of | Has as customer · Supplied by | People and organisations |
| Partner of | the same | People and organisations |
| Part of | Includes | An organisation, topic or project inside another |
| Depends on | Needed by | Projects and topics, on each other or on a person or organisation |
| Replaces | Replaced by | Projects and topics |
| Related to | the same | Anything |
| Other… | the same word | Anything, in your own words: *landlord*, *pilot customer* |

Each connection can be said from either end ("Acme *employs* Dana" is "Dana
*works at* Acme") and shows on both pages. A name that so far only appears in
your notes gets its record at that moment. Removing a connection can be
undone.

A chip with a dashed outline was not said by anyone: Kurumi read it off a
record, such as the company on a person's profile, a project's owner, or who
attends a recurring meeting. Change it there. Point at any chip to see where
it came from: added by you and when, read from a record, or added by an AI
agent.

**Proposals.** A connection that wasn't said by you appears above the others
with *Confirm* and *Dismiss*. Until you confirm it, it counts for nothing: it
is not in the org chart and not stated as a fact anywhere. Proposals come
from three places:

- **Kurumi itself**, when a recording or meeting is processed, or when you
  press the bell on a note, if a [remote model](ai.md#remote-providers-settings--ai-assistant)
  is set up: it lists what the text states outright ("Dana is the CTO of
  Acme", "Sam reports to Dana"), not what it could guess from two names
  appearing together. Without a model nothing is proposed.
- **The assistant**, when you ask it to.
- **An agent** working through the [MCP server](ai.md#agents-outside-kurumi-the-mcp-server).

All of them are also listed in one place, under *Suggested reminders* in
the sidebar and on the org chart's page, with *Confirm all*.

### Organisations and topics

An organisation or a topic has a page of its own: a description, for an
organisation its website, its connections, and the notes about it. Open it
from *References → Organizations* or *Topics* (the arrow on each row), or
from any connection that names it. Renaming or merging one in References
carries its page and connections along.


<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/organization-dark.webp">
  <img src="images/organization.webp" alt="An organisation's page: its description and website, how it relates to another organisation and a project, and the notes about it">
</picture>

### People and the org chart

On a person's page, *Connections* also shows the **reporting line** above
them, up to the top. A line that would close a circle (the manager reporting
to their own report) is refused.

**Org chart** (`/people/chart`: the button on *People* and on *References →
People*, *Show in the chart* on a person, or `Cmd/Ctrl+K` → *Org chart*)
draws the reporting lines as a tree, one tree per organisation, the largest
first. Each card opens the person; the number on a card folds the branch
below it, and charts of more than forty people start folded below the second
level. Dotted lines are named on the card.

The chart is put together and changed on that page:

- **A line at a time:** above the chart, type who reports to whom and press
  *Add*. Both fields suggest the people you have; a new name gets its profile.
  Someone has one manager, so adding a line for a person who already has one
  moves them, with everyone below them.
- **Drag** a card onto another card: the first now reports to the second.
  People in no reporting line are listed underneath and can be dragged in
  from there. While dragging, a field appears to drop someone on who reports
  to nobody.
- **+** on a card puts that person in the "reports to" field, ready for the
  name of someone below them. **×** takes a person out from under their
  manager; the people below them stay with them.
- **Find someone in the chart** opens their branch and scrolls to them.

A change that would make a circle is refused, and every change can be undone
(`Cmd/Ctrl+Z`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/org-chart-dark.webp">
  <img src="images/org-chart.webp" alt="The org chart: one person at the top and the two who report to her below">
</picture>

**Network**, the second tab, shows the connections as a graph of nodes
and links, one colour per kind, with arrows where a connection has a
direction. Two switches widen it:

- *Also people who turn up in the same notes* adds the ties nobody wrote
  down: two people mentioned together in at least two notes are joined by a
  dotted line, thicker the more notes they share.
- *Organizations, projects and topics too* adds them as coloured nodes, with
  who works where, who is responsible for what and how organisations relate.

Click a node to open its page.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/network-dark.webp">
  <img src="images/network.webp" alt="The network: people, two organisations and a project as nodes, joined by coloured links for reports to, works at, customer of and more">
</picture>

### Context pack

*Context pack*, in every Connections section, gathers what the vault says
about that person, organisation, topic or project into one text: what it is,
its connections, open to-dos, decisions, open questions, and the notes about
it with the passages that name it. Each line that comes from a note carries
its number, and the sources are listed at the end. Read it before a meeting,
or *Copy* it into a chat with an AI as the background for a question. It
contains only what is written down, and marks what is merely proposed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/context-pack-dark.webp">
  <img src="images/context-pack.webp" alt="A context pack: a text with a person's connections, open to-dos, decisions and the notes that mention them, with a Copy button">
</picture>

Connections and the records of organisations and topics sync, export and
back up with the rest of the vault.

## Search

`Cmd/Ctrl+K` searches titles and text as you type, and runs commands
(*New voice memo*, *Explore example vault*, …). With an empty query it
shows recently opened notes. `Cmd/Ctrl+O` / `P` is a quick switcher.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/command-palette-dark.webp">
  <img src="images/command-palette.webp" alt="The command palette searching for “falcon” and listing four matching notes">
</picture>

With local AI on, search also finds notes by **meaning**: "budget
worries" finds the note that says "we can't afford the second vendor".

### Search filters

These work in search, in [live queries](editor.md#live-queries) and in
smart folders. Repeating one means *either*; different ones must all
match.

| Filter | Matches |
|--------|---------|
| `tag:work` | Notes tagged `#work` |
| `person:"Ana Ruiz"` | Notes mentioning or attended by Ana |
| `folder:projects` | Notes in a folder whose name contains *projects* |
| `type:meeting` | `note`, `voice-memo`, `meeting`, … |
| `after:2026-10-01`, `before:2026-11-01` | Created after / before that day |
| `has:audio`, `has:transcript`, `has:summary`, `has:meeting` | Notes with that part |

## Ask Kurumi

On the home page, ask a question in plain words. Kurumi finds the
relevant notes (keyword and meaning search together), answers from them
and cites each source as `[1]`, `[2]`, … linking to the note. Follow-up
questions keep the conversation. It needs an AI model: a text model on
this device (Settings → Local AI) or an AI service (Settings → AI
assistant); until one is set up, the home page offers both. See
[AI](ai.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-dark.webp">
  <img src="images/home.webp" alt="The home page: quick capture, today's to-dos with one overdue and one due today, waiting-for and open-question chips, Ask Kurumi and recent notes">
</picture>

## References

`/references` (`Cmd/Ctrl+R`) gathers what your notes point at: **tags**,
**people**, **topics**, **projects**, **organizations**, **links** to
the web, **files**, and **dates**: every `//date`, event, open to-do by
due date and the next date of each recurring meeting, grouped into
overdue, today, next week and later.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/references-dark.webp">
  <img src="images/references.webp" alt="References on the Tags tab, with the tabs for people, topics, projects, organizations, dates, links, files and unwritten links">
</picture>

- **Files** lists every PDF, attachment, recording and image your notes
  hold, with the notes each is in. A PDF or attachment opens from there.
- **Unwritten** lists every `[[link]]` to a note that doesn't exist yet,
  most-linked first. *Write it* creates the note and opens it.
- **Organizations** are companies named in recordings. A topic that is
  really a company moves over with the building icon on its row.

**Tidy it where you see it.** Point at a tag, topic or project (on a
phone the buttons are always there):

- **Rename** (pencil): type the new name and press Enter. Every note
  that uses it follows. Renaming onto a name that already exists merges
  the two.
- **Merge into another** (branch icon): pick the one to keep from the
  list, or type to narrow it. People merge the same way, and their
  `@mentions` are rewritten.
- **Remove from all notes** (bin): takes a topic, project name or
  organization off every note. For a tag, the `#` goes and the word
  stays, so no sentence loses a word.
- **Add person** and **Add event** put in someone or something no note
  mentions yet.

Topics can be added to a note by hand too: *Topic* in the row of buttons
under a note's title, and the × on a chip removes it.

Each change is one **Undo** (`Cmd/Ctrl+Z`). A tag is found whatever its
capitals: `#Falcon` and `#falcon` are one tag. *Manage* still opens the
pages that suggest likely duplicates. In a read-only linked folder you
can browse but not change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/references-dates-dark.webp">
  <img src="images/references-dates.webp" alt="References, Dates tab: an overdue to-do, one due today, next week's to-dos and meeting, and later dates">
</picture>

## Related notes

Under every note, **Related** lists the notes that share the most with
it: the same people, projects, topics, organizations and tags, and links
to the same places. Rare things count for more than common ones, and the
line beside each title says what they have in common. It needs no AI and
no download. When the on-device search model is loaded, notes that are
close in meaning are listed first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/note-links-dark.webp">
  <img src="images/note-links.webp" alt="The foot of a note: the notes that link to it, and related notes with what they share">
</picture>

## Note history

The clock button at the top of a note opens its earlier versions.
*Changes since* shows what has been added and removed since the version
you are looking at, line by line; *Restore* takes the note back to it.

## Graph

`/graph` (`Cmd/Ctrl+G`) draws notes as dots and links as lines. Click a
dot to preview the note, `/` to search, scroll to zoom.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/graph-dark.webp">
  <img src="images/graph.webp" alt="The graph view with four linked notes">
</picture>

## Other ways in

- **Read mode** (`/read`, `Cmd/Ctrl+Shift+R`): notes as a blog to scroll
  through, filtered by folder, tag, date, person or topic.
- **Highlights** (`/read/highlights`, or *Highlights* on the Read page,
  ⌘K *Study highlights*): every `==highlighted==` passage across your
  notes, and every PDF highlight, in one document grouped by note, with
  the sentence around it and the heading it's under. Filter by words or
  tag, shuffle, or turn on **Quiz** to hide each highlight in its sentence
  until you click it. *Save as note* keeps the collection as quotes.
- **Calendar** (`Cmd/Ctrl+Shift+C`): notes, memos, meetings and due
  to-dos per day.
- **Weekly review** (`/review`): what you captured, what's overdue, what
  still needs a decision, and an AI summary of the week. The first time
  you open Kurumi in a new week it also writes a **review note** for the
  week before (Monday to Sunday): meetings, decisions, what got done,
  projects you worked on, what's still open (overdue, waiting for others,
  open questions) and what's due the week after, with a short AI recap
  when an AI provider is set up. Quiet weeks get no note. `/review` links
  it or writes it for the week shown; ⌘K *Write weekly review* and the
  agent chat can write it too. Writing it again replaces it.
- **Trash:** deleted notes wait here until you restore or empty them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/calendar-dark.webp">
  <img src="images/calendar.webp" alt="The calendar for the month, with notes and due to-dos on their days">
</picture>
