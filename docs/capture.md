# Capture

Everything you save in Kurumi is a *memory*: a typed note, a voice memo,
a meeting, a file, a reference. They share one shape, so they all show up
in search, Ask Kurumi, the graph and the calendar.

## Notes

`Cmd/Ctrl+N` creates a note. It saves as you type; there is no save
button. A new note you never type into is discarded when you leave it.
The [editor](editor.md) page covers the syntax.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/editor-dark.webp">
  <img src="images/editor.webp" alt="A note with headings, a list, people, a date, links to other notes and tags">
</picture>

**Templates** (`/templates`): Markdown with placeholders, filled in when
you use them. Kurumi starts you off with *Meeting Notes*, *Daily Journal*
and *Project Brief*. Placeholders:

| Placeholder | Becomes |
|-------------|---------|
| `{title}` | The note's title |
| `{date}` | `2026-10-31` |
| `{weekday}` | `Saturday` |
| `{month}`, `{year}` | `October`, `2026` |
| `{time}` | `14:05` |
| `{datetime}` | Full ISO timestamp |
| `{vault}` | The current vault's name |

## Daily notes

`Cmd/Ctrl+D` opens today's note, creating it from the *Daily Journal*
template the first time. `/daily/2026-10-30` opens any other day. On the
first start each day Kurumi can also write a short digest of yesterday,
but only if something happened.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/daily-dark.webp">
  <img src="images/daily.webp" alt="Today's daily note, started from the Daily Journal template with its prompts">
</picture>

## Voice memos

Record from the capture button or the command palette. Recording can be
paused and resumed, and a waveform shows it's hearing you. You can record
the microphone, a browser tab's audio, or both.

When you stop, Kurumi transcribes the recording (on your device with
Whisper, or OpenAI as a fallback; see [AI](ai.md)) and then, in parallel:

- writes a title and short and long summaries;
- picks out people, projects and topics;
- proposes [reminders](work.md#suggested-reminders) and
  [email or calendar drafts](work.md#drafts) for you to review.

To get speech into a note you are already writing, type `/transcribe` in it:
see [slash commands](editor.md#slash-commands).

## Meetings

Meeting mode is a long recording with a structured summary: decisions,
to-dos with owners, open questions and participants. Decisions and open
questions land in the [decision log](work.md#decisions) and
[open questions](work.md#questions) by themselves; to-dos become real
[to-dos](work.md#to-dos). For recurring meetings, start the meeting from
its [series](work.md#meetings) so the agenda comes along.

## Existing recordings

Upload an audio or video file and Kurumi processes it like a voice memo.

## Files and images

Paste or drop any file into a note:

- **images** appear inline (click to enlarge). Point at one in the editor
  to change it: drag the handle on its right edge to make it smaller or
  larger (*Original size* undoes that), or press **Crop** and drag the
  frame to keep only part of it. **Crop** is also in the viewer that
  opens when you click or tap a picture in a note you're editing, which
  is the way to it on a touch screen. The size is kept in the note as
  `![name|320](…)`, as Obsidian writes it; resizing by dragging needs a
  mouse for now;
- **audio** becomes a player;
- **PDFs** open in Kurumi's viewer: select text and pick a color to
  highlight it. The highlights list (top right) jumps to each one, takes a
  comment, copies it as a quote with a link to its page, or adds them all to
  the note. Highlights belong to the file, so every note linking it sees
  them. The viewer's ↗ button opens the file in a browser tab;
- **anything else** (spreadsheet, …) becomes a chip you click to open in a
  tab or download.

Files live in the browser's storage next to the note and travel with
[sync](sync.md). If you open a note whose file hasn't reached this device
yet, Kurumi says so instead of showing a broken link.

**Photos:** `/photo` in the editor (or *Take photo*) uses your webcam or
phone camera.

## From other apps

- **Share into Kurumi** (installed app on Android, and Chrome/Edge on
  desktop): share text, links, images, recordings or files from any app.
  Text and links become a note, recordings are transcribed, images go
  inline, Markdown files are parsed, anything else is attached.
- **Open `.md` files** with Kurumi (installed app on desktop Chrome/Edge):
  each opens as a note.
- **App icon shortcuts:** long-press or right-click the icon for *New
  note*, *Voice memo*, *Today* and *To-dos*.
- **Web clipper:** Settings → Data has a bookmarklet. Drag it to your
  bookmarks bar; on any page it saves the title, address and the text
  you've selected.
- **Pasting from ChatGPT, web pages or Google Docs** keeps headings,
  lists, tables, code and links (see [Editor](editor.md#pasting)).
