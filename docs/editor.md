# Editor

Notes are Markdown, edited in place: what you type is formatted as you
go, and what's stored is plain Markdown you can export or read in any
editor.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/note-dark.webp">
  <img src="images/note.webp" alt="A note in the Kurumi editor with headings, bold text, a person mention and links to other notes">
</picture>

Settings → Appearance sets the color theme (Catppuccin, Nord, Gruvbox,
Solarized, Rosé Pine or Plain, each light and dark), the accent color (by
default the color theme's own, or one of seven that stay the same in every
theme), the editor font, its size, and the content width: Narrow (the default), Wide or
Full. Notes, Read mode and the daily note are narrowest, at a width that reads
well; lists and other pages (References, People, To-dos, Study, projects) are
somewhat wider, between that and the whole window. Each device keeps its own. There are four **editor fonts**, each for
something: iA Writer Quattro (the default, a writer's duospace), Geist (the
interface's plain sans), Newsreader (a book serif with true italics) and
Atkinson Hyperlegible (drawn so no two characters look alike). They set the
text of notes everywhere; the interface keeps its own. The last two are
downloaded when you choose them and then work offline. All are open fonts
(SIL Open Font License); text in a script a face lacks falls back to your
device's font. **Your own CSS** (under *Advanced* there) styles anything
else: `:root { --color-bg: #fcfcf9; }` changes a theme color, any selector
works, and you can load a `.css` file. The interface's transitions are short
and follow three variables: `:root { --motion-scale: 0; }` turns them off
(as does your system's "reduce motion" setting), `0.5` halves them; `--motion-fast`
and `--motion-base` set the two durations directly.

**Vim keys in the editor** (Settings → Keyboard shortcuts) gives the editor Normal, Insert
and Visual modes: motions (`h j k l`, `w b e`, `0 ^ $`, `gg G`, with counts),
`i a I A o O`, `x r ~ J`, operators `d c y` with a motion or `iw`/`aw`, `dd yy
cc D C`, `p P`, `u` and `Ctrl+R`. A badge in the corner shows the mode.

Code blocks are colored by language (about 40 common ones, from Bash to
TypeScript), in the editor and in Read mode. Type the language after the
opening fence (```` ```python ````), or set it in the box in the block's
corner, which also has a **Copy** button.

A code block with the language `mermaid` shows a
[Mermaid](https://mermaid.js.org) diagram, in the note's colors. Click the
diagram to edit its source, and click outside to see the result:

````markdown
```mermaid
graph LR
  Capture --> Process --> Recall
```
````

## Links and references

| Type | You get |
|------|---------|
| `[[` | A link to another note. Suggestions appear as you type; `Enter` or `Tab` picks one, `Esc` closes the list. Hover a link for a preview; Alt+click opens it beside the current note. The brackets show only while the cursor is in the link. Dragging a note from the sidebar onto the text links it too |
| `[[Title\|text]]` | The same link, showing *text* instead of the title. While the cursor isn't in it, the link reads *text* |
| `[[Title#Heading]]` | A link to a heading: the note opens there. Type `#` after a title for its headings |
| `[[Title#^a1b2c3]]` | A link to one block. A block's id is ` ^a1b2c3` at its end; the block menu's *Copy link to block* adds one |
| `![[Title]]` | The other note shown live inside this one. `![[Title#Heading]]` shows just that section, `![[Title#^id]]` just that block. The `![[…]]` line shows only while the cursor is in it: click the card's title row, or arrow into it |
| `@` | A person. Click the name for their [person page](organize-and-recall.md#people) |
| `#` | A tag |
| `//` | A date, like `//2026-11-04`; it reads "Nov 4" unless the cursor is at it. Dates show up in the calendar and under References → Dates |

Every note lists the notes it is **linked from** and its **unlinked
mentions** (notes using its title without linking) at the bottom, plus
**related** notes when local AI is on: only ones close enough in meaning,
and only under a note long enough to compare.

A note with three headings or more shows its **outline** at the right edge on
a wide window: a mark per heading that opens into the list on hover; click one
to go there. The note's ⋯ menu hides it (on this device).

## Formatting

Markdown shortcuts work as you type: `#` + space for a heading, `-` for
a list, `1.` for a numbered list, `>` for a quote, ```` ``` ```` for code.
Selected text takes `Cmd/Ctrl+B` / `I`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/toggles-dark.webp">
  <img src="images/toggles.webp" alt="A note with toggles: one is open and shows its answer, the others show only their title">
</picture>

| Syntax | Result |
|--------|--------|
| `[] ` or `/checkbox` | A to-do checkbox you can click |
| `==text==` | Highlight. `Cmd/Ctrl+Shift+H` highlights the selection |
| `> [!info] Title` (also `note`, `tip`, `success`, `warning`, `danger`, `quote`) | A callout: a tinted box with an icon and the title, in the editor as in Read mode. Click the icon to change its type; Backspace at the start of the title makes it a plain quote |
| `<details><summary>Title</summary> … </details>` | A toggle: a title with a caret, the content inside. The caret opens and closes it (it starts closed unless written `<details open>`); Enter in the title goes inside, Backspace at its start unwraps it. To leave it: Shift+Enter (or ⌘/Ctrl+Enter) from anywhere inside, or Enter on a second empty line at its end; a single empty line stays inside. Toggles are also [study cards](study.md) |
| ```` ```mermaid ```` | A diagram, rendered |
| `::::columns` | Side-by-side columns; `/columns` adds them. Type in each, any blocks |
| `$x^2$`, `$$ … $$` | Math (LaTeX), typeset by KaTeX. Typing the closing `$` turns `$…$` into a formula; click it to edit. `$$` then Enter starts a block, which shows its source while the cursor is in it. A `$` with a space after it, or a digit after the closing one, stays text: `$5 and $10` is safe |
| Tables | Pipe tables, edited in place. `Tab` / `Shift+Tab` move between cells (`Tab` in the last cell adds a row). With the cursor in a table, a bar above it inserts rows and columns, aligns the column, and sorts the table by it (numbers by value); its ⋯ menu moves or deletes rows and columns, or the whole table |

## Suggestions while writing

When you mention another note's title without linking it, the mention gets a
dotted underline after a short pause. Click it to **Link** it (it becomes
`[[Title]]`, or `[[Title|your words]]` when the wording differs) or
**Dismiss** it for this note. One-word titles are only suggested where the
word is capitalized, so a note called *Garden* isn't offered for "the garden".

When the note you're writing is nearly the same as another one, a bar above
the text says so, with **Compare** (opens it beside this one). This uses the
semantic search model (Settings → Local AI) and never starts a download on its
own. Settings → Local AI → *Suggestions while writing* turns both off.

## Slash commands

Type `/` for blocks: headings, lists, checkbox, quote, divider, code
block, table, two or three columns, callouts, highlight, toggle, image,
*Take photo*, *Transcribe*, embed another note, math, a date, a person, a
tag, a link, a **database** (a new one, shown in the note) and a **live
query**.

**`/transcribe`** dictates into the note: a small recorder opens and starts
at once; speak, press stop, and what you said is put as text where the cursor
is. It uses the speech-to-text you have set up ([AI](ai.md)): on your device,
or a remote one. The recording isn't kept; for a recording with its summary
and follow-ups, use a [voice memo](capture.md#voice-memos).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/slash-menu-dark.webp">
  <img src="images/slash-menu.webp" alt="The slash menu open in a note, listing headings, lists, checkbox and quote">
</picture>

**Toggle headings:** hover a heading for the caret in the margin; it folds the
section below it. Folds are kept per note on this device and don't change the
note.

**Synced blocks:** an embedded note, section or block (`![[…]]`) has *Edit*:
change it right there and it's saved in the note it comes from, so every note
showing it updates. The block menu's *Copy as synced block* gives you the
`![[Title#^id]]` to paste.

**Databases in a note:** a ```` ```database ```` block (from `/database`, or a
database's ⋯ → *Copy embed for a note*) shows a database inside the note,
with its views, filters and editing.

### Live queries

A `kurumi` code block lists notes that match a search and keeps the list
up to date:

````markdown
```kurumi
tag:falcon type:meeting after:2026-10-01
view: table
sort: updated
limit: 20
```
````

The first line is a search (same filters as `Cmd/Ctrl+K`, see
[Search filters](organize-and-recall.md#search-filters)). Options:
`view` (`list`, `table`, `board`), `group`, `sort` (`updated`, `created`,
`title`, or a property, then `asc`/`desc`) and `limit` (up to 200). For
[databases](organize-and-recall.md#databases):

````markdown
```kurumi
from: Reading list
where: Status = Done
where: Rating >= 4
sort: Rating desc
show: Status, Rating
view: table
```
````

`from` is a database (or folder) by name. `where` lines all have to hold:
`=`, `!=`, `>`, `<`, `>=`, `<=`, `before`, `after`, `contains`, `is empty`,
`is not empty`, a checkbox's name alone (`where: Fiction`) or `not Fiction`;
`today` stands for today's date. `show` picks the table's columns and
`group` can be a property. In the editor the results show live; click them
to edit the query.

## Blocks

Hover a block to get two handles in the margin:

- **`+`** adds a block below.
- **`⋮⋮`** drags the block somewhere else, or opens a menu: *Turn into*
  (paragraph, heading, list, quote, code, …), *Copy link to block*, *Copy as
  synced block*, *Duplicate*, *Delete*.

### Getting out of a block

A code block, quote, callout, list, table, toggle or set of columns
holds the cursor until you leave it:

- **`Cmd/Ctrl+Enter`** from anywhere inside continues on a line below
  the block.
- **`↓`** on the last line does the same when the block is the last
  thing in the note; so does a click below it.
- **`Enter` on an empty line** leaves a list, a quote, a code block and
  the last column. A toggle keeps one empty line and leaves on the
  second (or with `Shift+Enter`).

## Find and replace

- `Cmd/Ctrl+F` finds in the current note.
- `Cmd/Ctrl+Option/Alt+F` replaces, in this note or **across all notes**.
  Replacing across notes can be undone with `Cmd/Ctrl+Z`.

## Pasting

- **From ChatGPT, web pages, Google Docs:** headings, lists, tables, code
  and links are kept, the page's styling isn't.
- **Formulas** arrive as formulas. Select an answer in ChatGPT or Claude
  and paste it, or use the chat's *Copy* button: both work. Rendered
  formulas are taken from the LaTeX they were drawn from, and LaTeX
  written as `\( … \)` or `\[ … \]` becomes `$…$` and a `$$` block.
- **From a Markdown editor:** the Markdown is used as is.
- **From VS Code:** code stays a code block.
- **A URL over selected text** turns the text into a link.
- **Images and files:** see [Files and images](capture.md#files-and-images).

## Two notes side by side

Alt+click a note in the tree or a `[[link]]` to open it in a split pane.
Both panes reload when the note changes elsewhere, unless you're typing
in it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/split-dark.webp">
  <img src="images/split.webp" alt="Two notes open side by side, the second in a pane on the right">
</picture>

## History

Every note keeps its earlier versions: the clock icon in the note header
lists them, and you can restore any of them.

## On a phone

A formatting bar sits above the on-screen keyboard: headings, lists,
checkboxes, bold, links and more.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/note-phone-dark.webp">
  <img src="images/note-phone.webp" alt="A note on a phone, with the row of buttons for icon, project, topic, image, photo, voice and meeting">
</picture>
