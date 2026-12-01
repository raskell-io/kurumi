# Kurumi documentation

Kurumi is a local-first second brain that runs in your browser. These
pages explain how to use it, how to sync it, and how it works inside.
The [project README](../README.md) is the short overview; the same guides
read as a website at [kurumi.raskell.io/manual](https://kurumi.raskell.io/manual/).

## Using Kurumi

| Guide | What's in it |
|-------|--------------|
| [Tour](tour.md) | Kurumi screen by screen: what every part of the sidebar and of a note is for, with a picture of each |
| [Getting started](getting-started.md) | Install the app, find your way around, try the example vault, bring in your notes |
| [Capture](capture.md) | Notes, voice memos, meetings, files, photos, sharing from other apps, daily notes |
| [Editor](editor.md) | Markdown syntax, links to headings and blocks, embeds and synced blocks, columns, math, live queries, themes and CSS, vim mode |
| [Organize & recall](organize-and-recall.md) | Vaults, folders, databases (relations, rollups, formulas, timelines), canvases, tags, people, search, Ask Kurumi, graph, read mode |
| [Study](study.md) | The toggles in your notes as cards: spaced repetition without setup, decks from your folders, points and streaks; practice exams as exercises, the most important type first |
| [Work](work.md) | To-dos, projects, recurring meetings, decisions, open questions, proposals, inbox |
| [AI](ai.md) | On-device models, remote providers, the agent, the MCP server for agents outside Kurumi, voice, what leaves your device |
| [Keyboard shortcuts](keyboard-shortcuts.md) | Every shortcut, and how to change them |
| [Labs](labs.md) | Habits, flashcards, timeline, smart folders and scheduled workflows (off by default) |
| [Plugins](plugins.md) | Installing plugins, what their sandbox allows, and writing one |

## Your data

| Guide | What's in it |
|-------|--------------|
| [Sync](sync.md) | Every sync method, how to pick one, what happens when two devices edit |
| [Your own sync server](sync-server.md) | The Kurumi server on your free Cloudflare account, step by step |
| [Self-hosting](self-hosting.md) | The sync server on your own machine, storage you already run, and hosting the app |
| [End-to-end encryption](encryption.md) | Sync passphrase: how it works, adding devices, turning it off |
| [Offline & storage](offline.md) | Installing the app, updates, storage space, optimizing a big vault |
| [Import & export](import-export.md) | Notion, Obsidian, Roam, Evernote; markdown, Hugo, Zola, JSON backups |
| [Translations](translations.md) | The interface in seven languages: how text is written so it can be translated, and adding a language |
| [Privacy & security](privacy-security.md) | Where your data lives, who can read it, what to watch out for |
| [Code signing policy](code-signing.md) | Who may sign the desktop app, how a signed installer comes about, and what the app sends where |
| [Troubleshooting](troubleshooting.md) | Sync errors, a locked device, a slow start, an app that won't update |

## Inside Kurumi

| Guide | What's in it |
|-------|--------------|
| [Architecture](architecture.md) | The Automerge document, persistence, merging, the vault format |
| [Development](development.md) | Running locally, tests, CI, releases, project layout |
| [Sync agent](../agent/README.md) | Keep the vaults in any git repo using your machine's own git |
| [Sync server](../worker/README.md) | The Cloudflare Worker's routes and manual setup |
| [Desktop app](../desktop/README.md) | The Tauri app: packaging, folder access, self-test, signing |
