# Work

Kurumi keeps the things that come out of notes and meetings (to-dos,
decisions, open questions, agendas) as records of their own, linked back
to where they came from. The **Work** section of the sidebar holds them.

## Projects

`/projects`: each project has a status, owner, due date and description,
and one page with everything that belongs to it:

- notes that name the project (the chips under a note's title);
- to-dos, from those notes or added directly;
- open questions and decisions;
- its recurring meetings.

Project names your notes already use but that aren't projects yet are
suggested at the top of `/projects`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark.webp">
  <img src="images/project.webp" alt="A project page with status, owner and due date, five to-dos (two waiting on other people), two open questions and two decisions">
</picture>

## To-dos

`/actions` (`Cmd/Ctrl+Shift+A`). To-dos come from meeting summaries,
approved suggested reminders, or you. Each has a status (open, in
progress, done, canceled), an optional due date, recurrence and
assignee. Add one with `@Name` in the text to assign it.

- **Tabs:** Active, Waiting for, Completed, All.
- **Views:** a list, or a board with Open / In progress / Done columns
  (drag cards, or use the arrows).
- **Filters:** by project (through the note it came from) and assignee.
- **Keyboard:** `j`/`k` to move, `Space` to select several, `x` done,
  `e` edit, `d` delete, `Enter` opens the source note.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/todos-board-dark.webp">
  <img src="images/todos-board.webp" alt="To-dos as a board with the columns Open, In progress and Done">
</picture>

**Checkboxes in notes are to-dos.** Every `- [ ]` line in any note shows
here, linked to its note, and the two stay in step: tick the box in the
note or mark the to-do done, and the other follows. Write the due date
and the person on the line:

```markdown
- [ ] Send the draft to the team @Alice //2026-11-12
```

Changing the due date or assignee here writes it into the line, and
deleting the to-do removes the line (Undo puts it back). Settings →
Profile turns this off on a device.

Today's and overdue to-dos are also on the home page and in the app icon
badge.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/todos-dark.webp">
  <img src="images/todos.webp" alt="The To-dos page in list view: three open to-dos, one overdue and one due today">
</picture>

### Waiting for

A to-do assigned to someone else is something you're waiting for. Put
your own name(s) in **Settings → Profile** so Kurumi can tell the
difference. The *Waiting for* tab groups them by person, and each
[person page](organize-and-recall.md#people) shows what's waiting on
them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/todos-waiting-dark.webp">
  <img src="images/todos-waiting.webp" alt="The Waiting for tab: to-dos grouped by the person they are assigned to">
</picture>

## Meetings

`/meetings` (recurring meetings): a 1:1 or weekly sync with its people, rhythm, project and a
running **agenda**. Add agenda items between meetings, from the meeting
page or from any note (⋯ → *Add to a meeting agenda*). *Start meeting* creates the
meeting note with:

- the open agenda;
- open to-dos and questions for its people and project.

Past meetings are listed below.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/meeting-series-dark.webp">
  <img src="images/meeting-series.webp" alt="A recurring meeting page with people, weekly rhythm, project, the agenda for next time and past meetings">
</picture>

## Decisions

`/decisions`: what was decided, when and why, with a link to the note.
Meeting summaries add their decisions here by themselves; from any note,
⋯ → *Log a decision*.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/decisions-dark.webp">
  <img src="images/decisions.webp" alt="The decision log, each decision with its reason, date and the meeting it came from">
</picture>

## Questions

`/questions`: questions stay open until answered or dropped. Meetings
add their unresolved questions by themselves; from any note, ⋯ → *Add an
open question*.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/questions-dark.webp">
  <img src="images/questions.webp" alt="Open questions, one of them assigned to a person in a project">
</picture>

## Suggested reminders

`/proposals`: when Kurumi processes a recording (or you choose ⋯ → *Find
reminders & drafts* on a note), it suggests follow-ups with a time ("send the deck to Ana on
Friday"). Nothing happens until you review them:

- **Approve** (`a`) creates a to-do with that due date.
- **Reject** (`r`), **Snooze** (`s`), reopen or delete.

## Drafts

`/drafts`: email and calendar-event drafts Kurumi found in a recording
("I'll email the summary to the team"). Copy one (`c`) into your mail or
calendar app; Kurumi never sends anything itself.

## Inbox

`/inbox` (`Cmd/Ctrl+Shift+I`): one list of what needs you: overdue
and due to-dos, suggested reminders and drafts to review. Housekeeping
(recordings without a summary, new notes without tags) is folded away
under *Tidy up* and isn't counted. Tags does the same with its clean-up
suggestions (possible duplicates, tags used once). On list pages the
keyboard keys are behind the keyboard button beside the title (or `?`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/inbox-dark.webp">
  <img src="images/inbox.webp" alt="The inbox: an overdue to-do and one due today">
</picture>

## Notifications

Settings → **Notifications** turns on browser alerts for to-dos as they
come due. Each alert has **Mark done** and **Snooze 1h**; clicking it
opens To-dos. With the app installed (Chrome/Edge), Kurumi can also check
in the background. See [Offline & storage](offline.md#what-each-platform-supports).

## Focus timer

A Pomodoro timer you can link to a to-do; it shows a thin progress bar
across the app, with pause, resume and a chime.

## Undo

Almost everything that removes or moves something can be undone for 5
minutes, from the toast or with `Cmd/Ctrl+Z` anywhere: deleting or
changing a to-do, proposal, draft, project, decision, question, person
or agenda item; moving notes and folders (also to another vault);
deleting a folder, which comes back with what was in it; tagging,
renaming and merging across notes; restoring an old version of a note;
and what the assistant changes. Deleted notes also wait in the Trash.

A few things can't be undone, and ask first: emptying the Trash,
deleting a vault, a template or a snapshot, and removing a device from
sync.
