# Tour: Kurumi screen by screen

This page walks through every part of Kurumi once: what it is for, how
you get there, and where the guide with the details is. The pictures are
taken from the example vault, a small project you can open yourself: on
the welcome screen choose **explore an example**, or press
`Cmd/Ctrl+K` and run *Explore example vault*.

## The window

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/note-dark.webp">
  <img src="images/note.webp" alt="The Kurumi window: the sidebar on the left, tabs along the top, a note in the middle">
</picture>

Three parts, the same on every screen:

- **The sidebar** on the left. From the top: the vault you are in (click
  it to switch vaults or make a new one), *Search*, the places you go
  every day (*Home*, *Today*, *Inbox*, *To-dos*, *Study*, and *More*),
  the *Work* section, your *Tags*, and the tree of your **Notes** and
  folders. `Cmd/Ctrl+\` hides and shows it.
- **Tabs** along the top. Every note you open gets one. Pin a tab to
  keep it, and drag tabs to reorder them.
- **The page** in the middle: a note, or one of the screens below.

At the foot of the sidebar are *Settings*, the *Guide*, the assistant,
the light and dark switch, and a **⋯** menu with *Graph*, *Read mode*,
*References* and *Trash*.

Everything can also be reached from the keyboard: `Cmd/Ctrl+K` opens the
command palette, which finds notes and runs every command by name.

## Home

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-dark.webp">
  <img src="images/home.webp" alt="The home page: a field to capture a thought, buttons for a new note, voice memo, meeting and today's note, the to-dos that are due, and Ask Kurumi">
</picture>

The page you start on, built for the two things you do most: put a
thought down, and see what needs you today.

- **Capture a thought…** Type and press Enter: it is saved as a note.
  The buttons below start a *New note*, a *Voice memo*, a *Meeting*
  recording, or open *Today's note*.
- **To-dos** shows what is overdue and due today. The chips under it
  count what you are *waiting for* from others, your *open questions*,
  and the next recurring meeting.
- **Ask Kurumi** answers a question from your notes and links to the
  notes it used. It needs a model: one on this device or a service you
  connect ([AI](ai.md)).
- **Recent** lists the notes you last worked on.

More: [Capture](capture.md) · [Ask Kurumi](organize-and-recall.md#ask-kurumi)

## A note

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/editor-dark.webp">
  <img src="images/editor.webp" alt="A note: its title, the project it belongs to, headings, a list, people, a date, links and tags">
</picture>

A note is a title and text. You write Markdown, and it is shown
formatted as you type.

- Under the title are the **projects** and **topics** the note belongs
  to. Point at the title to get the row of buttons that add an icon, a
  project, a topic, an image, a recording, or start *Study* on this
  note's cards.
- In the text, `[[` links another note, `@` mentions a person, `#` adds a
  tag and `//` a date. Each is drawn in its own color and can be clicked.
- `/` at the start of a line opens the menu of blocks: headings, lists,
  checkboxes, tables, callouts, toggles, columns, code, diagrams and
  formulas.
- At the top right: the word count, when the note was last edited, the
  star that makes it a favorite, its **history**, and the **⋯** menu
  (move, export, log a decision or a question, delete).

Notes save themselves; there is no save button.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/note-links-dark.webp">
  <img src="images/note-links.webp" alt="The foot of a note: the notes that link to it, and related notes with what they share">
</picture>

At the foot of every note, **Linked from** lists the notes that link
here, and **Related** lists notes that share people, projects, tags or
links with this one, and says what they share. Neither needs any setup.

More: [Editor](editor.md) · [Related notes](organize-and-recall.md#related-notes)

### Two notes at once

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/split-dark.webp">
  <img src="images/split.webp" alt="Two notes side by side">
</picture>

Hold `Alt` (`Option` on a Mac) and click a note in the tree or a link:
it opens in a pane beside the one you have. Both can be edited.

## Search and the quick switcher

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/command-palette-dark.webp">
  <img src="images/command-palette.webp" alt="The command palette with the notes that match a search">
</picture>

`Cmd/Ctrl+K` searches every note as you type and runs commands (*New
voice memo*, *Add a device*, *Export*, …). With a model for search by
meaning loaded, it also finds notes that say the same thing in other
words.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/quick-switcher-dark.webp">
  <img src="images/quick-switcher.webp" alt="The quick switcher listing recently opened notes">
</picture>

`Cmd/Ctrl+O` is the quick switcher: the notes you opened last, first.
Type a few letters and press Enter to jump.

More: [Search](organize-and-recall.md#search) · [Keyboard shortcuts](keyboard-shortcuts.md)

## Today

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/daily-dark.webp">
  <img src="images/daily.webp" alt="Today's daily note with its journal prompts">
</picture>

*Today* (`Cmd/Ctrl+D`) opens the note for the day, and makes it from the
*Daily Journal* template the first time. Use it as a journal, a log, or
the place where everything lands before it has a home.

More: [Daily notes](capture.md#daily-notes)

## Inbox

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/inbox-dark.webp">
  <img src="images/inbox.webp" alt="The inbox with an overdue to-do and one due today">
</picture>

One list of everything that wants a decision from you: to-dos that are
overdue or due, reminders Kurumi suggested from your notes, and drafts
it prepared. Housekeeping, such as a recording without a summary or a
new note without tags, is folded away under *Tidy up*.

More: [Inbox](work.md#inbox)

## To-dos

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/todos-dark.webp">
  <img src="images/todos.webp" alt="To-dos as a list, with tabs for Active, Waiting for and Completed">
</picture>

Every checkbox you write in a note (`- [ ]`) is a to-do here, with the
note it came from. Add a person with `@` and a date with `//` and it has
an owner and a due date.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/todos-board-dark.webp">
  <img src="images/todos-board.webp" alt="To-dos as a board with the columns Open, In progress and Done">
</picture>

- **List** or **Board**: the board has the columns Open, In progress and
  Done; drag a card to move it.
- **Waiting for** shows what you asked of others, grouped by person.
- Filter by project or by person.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/todos-waiting-dark.webp">
  <img src="images/todos-waiting.webp" alt="The Waiting for tab: to-dos grouped by the person they are assigned to">
</picture>

More: [To-dos](work.md#to-dos)

## Study

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/study-dark.webp">
  <img src="images/study.webp" alt="The Study page: streak, today's goal, level, and the cards sorted by folder, note and heading">
</picture>

Every toggle in your notes is a card: its title is the question, what is
inside is the answer. *Study* lists them the way your notes are sorted
and asks you about each one shortly before you would forget it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/study-card-dark.webp">
  <img src="images/study-card.webp" alt="A card with its answer shown and the buttons Again, Hard, Good and Easy">
</picture>

Say the answer to yourself, show it, and tell Kurumi how well you knew
it. The number in the sidebar is how many cards are due.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/practice-exams-dark.webp">
  <img src="images/practice-exams.webp" alt="Practice exams: the exercise types with how many exams each comes up in, and the exams">
</picture>

*Practice exams*, at the top of Study, is for what you have to be able to
do, not only remember. Add the PDFs of old exams: Kurumi marks their
exercises, sorts them by the type that comes up most, and has you solve them
on paper, most important first.

More: [Study](study.md) · [Practice exams](study.md#practice-exams)

## Calendar, suggested reminders and drafts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/calendar-dark.webp">
  <img src="images/calendar.webp" alt="The calendar for the month with notes and due to-dos on their days">
</picture>

Under **More** in the sidebar:

- **Calendar**: the notes, recordings and due to-dos of each day.
- **Suggested reminders**: follow-ups Kurumi found in your notes and
  recordings ("send the summary by Friday"). Approve one and it becomes
  a to-do with a date; skip the rest.
- **Drafts**: emails and calendar invitations prepared from what was
  said. Copy one into your mail or calendar; Kurumi sends nothing itself.

More: [Suggested reminders](work.md#suggested-reminders) · [Drafts](work.md#drafts)

## Work: projects, meetings, decisions, questions

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark.webp">
  <img src="images/project.webp" alt="A project page with its to-dos, open questions and decisions">
</picture>

A **project** gathers what belongs to it: notes, to-dos, decisions and
open questions, with a status, an owner and a due date. Add a note to a
project with the chip under its title.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/meeting-series-dark.webp">
  <img src="images/meeting-series.webp" alt="A recurring meeting with its agenda for next time and its past meetings">
</picture>

A **recurring meeting** keeps a running agenda. *Start meeting* makes
the note for today with the agenda, and with the open to-dos and
questions of the people in it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/decisions-dark.webp">
  <img src="images/decisions.webp" alt="The decision log">
</picture>

**Decisions** is a log of what was decided, when, why, and in which
meeting. **Questions** holds what is still open, and who should answer.
Meetings add to both by themselves; you can also log one from any note's
**⋯** menu.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/questions-dark.webp">
  <img src="images/questions.webp" alt="Open questions, with tabs for open, answered and dropped">
</picture>

More: [Work](work.md)

## People

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/person-dark.webp">
  <img src="images/person.webp" alt="A person's page: contact details, what you are waiting for from them, shared meetings and the notes that mention them">
</picture>

Click an `@name` anywhere to open that person's page: their contact
details, what you are waiting for from them, the questions they should
answer, your meetings together and every note that mentions them.
*People* in the command palette lists everyone and merges duplicates.

Under *Connections* you say how people relate: who reports to whom, who
works where, whose customer a company is. Organisations, topics and
projects have the same section, and *Context pack* beside it gathers all
the vault says about one of them into a single text.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/org-chart-dark.webp">
  <img src="images/org-chart.webp" alt="The org chart: one person at the top and the two who report to her below">
</picture>

*Org chart*, a button on People, draws the reporting lines as a tree.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/network-dark.webp">
  <img src="images/network.webp" alt="The network: people, organisations and a project as nodes, joined by coloured links">
</picture>

Its *Network* tab shows every connection as a graph, with organisations,
projects and topics if you switch them on.

More: [Tags, people and topics](organize-and-recall.md#tags-people-and-topics) · [Connections](organize-and-recall.md#connections-how-things-relate)

## References

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/references-dark.webp">
  <img src="images/references.webp" alt="References, on the Tags tab">
</picture>

Everything your notes refer to, in tabs: tags, people, topics, projects,
organizations, dates, links, files, and links to notes that don't exist
yet. Rename or merge a tag, a topic or a project right in its row, or
remove it from every note at once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/references-dates-dark.webp">
  <img src="images/references-dates.webp" alt="References, on the Dates tab: everything dated, from overdue to later">
</picture>

The **Dates** tab is an agenda: every `//date` in your notes, events,
to-dos by due date and the next occurrence of each recurring meeting.

More: [References](organize-and-recall.md#references)

## Graph, Read mode and the weekly review

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/graph-dark.webp">
  <img src="images/graph.webp" alt="The graph: notes as dots, links as lines">
</picture>

- **Graph** (`Cmd/Ctrl+G`) draws your notes as dots and their links as
  lines. Click a dot to open the note.
- **Read mode** (`Cmd/Ctrl+Shift+R`) shows your notes as pages to scroll
  through, without the editor, filtered by folder, tag, date or person.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/read-dark.webp">
  <img src="images/read.webp" alt="Read mode: the notes of a vault as a list to read">
</picture>

- **Weekly review** (`/review`, or *Weekly review* in the command
  palette) counts the week, lists what is overdue, and writes a review
  note.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/review-dark.webp">
  <img src="images/review.webp" alt="The weekly review: counts for the week and what is overdue">
</picture>

More: [Graph](organize-and-recall.md#graph) · [Other ways in](organize-and-recall.md#other-ways-in)

## Databases

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/database-dark.webp">
  <img src="images/database.webp" alt="A folder opened as a database: its notes as rows of a table">
</picture>

Any folder can be opened as a database (right-click it, *Open as
database*): its notes become rows, and you give them properties such as
a status, a date or a number. Show the same rows as a table, a board, a
gallery, a calendar or a timeline.

More: [Databases](organize-and-recall.md#databases)

## Templates

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/templates-dark.webp">
  <img src="images/templates.webp" alt="The templates page with the starter templates">
</picture>

A template is a note to start from, with placeholders such as the date
filled in when you use it. *Manage templates* in the command palette opens
them; the starter set has meeting notes, a daily journal and a project
brief.

More: [Notes](capture.md#notes)

## The assistant

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/assistant-dark.webp">
  <img src="images/assistant.webp" alt="A note with the assistant pane beside it, offering starting prompts">
</picture>

``Cmd/Ctrl+` `` opens the assistant beside what you are doing. It knows
the note you have open and the text you have selected, can read and
search your notes, edit them, file them into folders and add to-dos.
Every change is shown with what it replaced and an **Undo**. It needs a
model of your choosing: Claude, OpenAI, or one of your own such as a
local Ollama.

More: [The agent](ai.md#the-agent)

## Settings

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/settings-appearance-dark.webp">
  <img src="images/settings-appearance.webp" alt="Settings, Appearance: language, theme, color theme, accent color and editor font">
</picture>

`Cmd/Ctrl+,` opens the settings, one page per section:

| Section | What you set there |
|---------|--------------------|
| Appearance | Language, light or dark, color theme, accent color, the note typeface and width, your own CSS |
| Profile | Your names, so Kurumi knows which to-dos are yours |
| Sync | Where your notes are kept in step, adding devices, encryption, a way back in ([Sync](sync.md)) |
| Local AI | The models that run on this device ([AI](ai.md)) |
| AI assistant | A key for Claude, OpenAI or your own model |
| Notifications | Reminders for due to-dos while Kurumi is open |
| Keyboard shortcuts | Every shortcut, and changing them |
| Data | Snapshots, backups, export, and imports from other apps ([Import & export](import-export.md)) |
| Offline & storage | The installed app, space used, the version ([Offline & storage](offline.md)) |
| Desktop app | Downloads for macOS, Windows and Linux |
| Plugins | Small add-ons that run in a sandbox ([Plugins](plugins.md)) |
| Labs | Features that are still rough, off by default ([Labs](labs.md)) |
| About | What Kurumi is, and the version you run |

Settings are kept per device, so your phone and your laptop can differ.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/settings-sync-dark.webp">
  <img src="images/settings-sync.webp" alt="Settings, Sync: connect to another device, or set up your own server">
</picture>

## On a phone

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-phone-dark.webp">
  <img src="images/home-phone.webp" alt="Kurumi on a phone: capture a thought, new note, voice memo, meeting, and today's to-dos">
</picture>

The same app, laid out for a narrow screen. The sidebar is behind the
menu button at the top left; next to it are the assistant, search and a
new note. Add Kurumi to the Home Screen and it opens like any app and
works offline.

More: [Getting started](getting-started.md) · [Offline & storage](offline.md)

## The Guide

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/help-dark.webp">
  <img src="images/help.webp" alt="The Guide inside Kurumi: first steps and how-tos">
</picture>

The lifebuoy at the foot of the sidebar opens the Guide inside the app:
six first steps that tick themselves off as you do them, and short
how-tos with buttons that take you to the right place.
