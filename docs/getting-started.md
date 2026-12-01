# Getting started

## Open or install Kurumi

Kurumi runs at [kurumi.raskell.io](https://kurumi.raskell.io). There is
no account: what you write is stored in this browser on this device.

Installing it as an app gives it its own window, an icon and some extras
(sharing into it, opening `.md` files, a badge with your due to-dos):

- **Chrome / Edge:** the install icon in the address bar, or menu → *Install Kurumi*.
- **Safari on Mac:** File → *Add to Dock*.
- **iPhone / iPad:** Share → *Add to Home Screen*.
- **Android:** menu → *Install app*.
- **Desktop app:** the `.dmg` (Mac), `.exe` (Windows) or `.AppImage`
  (Linux) from **Settings → Desktop app**, which picks the right one for your
  computer, or the [releases page](https://github.com/raskell-io/kurumi/releases).
  It keeps its own vault, separate from the browser's, and can show a folder
  of Markdown notes you already have as a vault
  ([linked folders](sync.md#linked-folders-desktop-app)). The builds aren't
  signed yet: on a Mac, allow the first launch in System Settings →
  Privacy & Security → *Open Anyway*; on Windows, *More info* → *Run anyway*.

What each platform supports is in [Offline & storage](offline.md#what-each-platform-supports).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/welcome-dark.webp">
  <img src="images/welcome.webp" alt="Kurumi's welcome screen with “Create your first note” and “Or explore an example first”">
</picture>

## Look around first

On the welcome screen choose **explore an example**, or press `Cmd/Ctrl+K`
and run *Explore example vault*. Kurumi creates a separate vault called
`Example` with a project, a recurring meeting, to-dos, decisions, open
questions, people and a note of [Study](study.md) cards, all dated
relative to today. Your own notes stay in
their vault; switch between vaults in the sidebar, and delete `Example`
when you're done.

There is a second one for life outside work: *Explore home example vault*
in `Cmd/Ctrl+K` (or *…or one for home* in Settings → About) creates
`Example: Home` with a trip being planned, the household's contracts and
contacts, a book with cards to remember it by, and four templates: *Trip
plan*, *Recipe*, *Book notes* and *Household record*.

## Find your way around

- **Sidebar:** vaults, favorites, the folder tree, and the main sections
  (Home, Inbox, To-dos, Projects, Meetings, Decisions, Questions, …).
- **Back and forward:** the two arrows at the left of the top bar (on a
  phone, the arrow beside the menu) go back to the page you came from and
  forward again, like a browser's: `Cmd/Ctrl+[` and `Cmd/Ctrl+]`. Lists come
  back on the tab and with the filter you left them with.
- **`Cmd/Ctrl+K`:** search everything and run any command. With an empty
  query it shows the notes you opened recently.
- **`Cmd/Ctrl+N`:** a new note. **`Cmd/Ctrl+D`:** today's daily note.
- **Home:** Ask Kurumi (a question answered from your notes, with
  citations) and what's due today.
- **Settings (`Cmd/Ctrl+,`):** one page per section: Appearance, Profile,
  Sync, Local AI, AI assistant, Notifications, Keyboard shortcuts, Data,
  Offline & storage, Desktop app, Labs, About, Danger zone.

Put your name in **Settings → Profile**. Kurumi uses it to tell your
to-dos from the ones you're [waiting for](work.md#waiting-for).

## Bring your notes

Settings → **Data** imports Notion, Obsidian, Roam Research and Evernote
exports, or a JSON backup from another Kurumi. See
[Import & export](import-export.md).

## Finding your way

- The home screen shows **First steps** while you're new: six things worth
  doing once, each with a button that starts it. They tick themselves off;
  the ✕ hides the list.
- **Guide** (the lifebuoy at the bottom of the sidebar, or ⌘K → *Help*)
  has the first steps and short how-tos: writing, capturing fast, phone
  and laptop together, finding things, meetings and to-dos, where your
  notes live, AI. Each ends in a button that does the thing and a link to
  the full guide here.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/help-dark.webp">
  <img src="images/help.webp" alt="The Guide: the first steps, ticked off as you do them, and how-tos">
</picture>

## Use it on more than one device

Data stays on each device until you set up [sync](sync.md). The easiest
option is [your own Kurumi sync server](sync-server.md): one click on a
free Cloudflare account. Every further device, your phone for instance,
then [scans a code](sync.md#add-your-phone-or-another-computer) from one
that already syncs.

## Next

- [Capture](capture.md) and the [editor](editor.md) for writing.
- [Work](work.md) if you use Kurumi for meetings and projects.
- [AI](ai.md) to choose what runs on your device and what doesn't.
