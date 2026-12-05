# AI

Kurumi uses AI to transcribe recordings, summarize them, pull out
to-dos and follow-ups, answer questions about your notes, and talk back.
Each task runs **on your device first** and only goes to a remote API if
you've added a key and the device can't do it. All AI is optional:
without it, Kurumi is a notes app with search.

## On your device (Settings → Local AI)

Models run in the browser with [transformers.js](https://huggingface.co/docs/transformers.js).
They download once, are cached, and then work offline. **Download all**
fetches every model you've enabled in one go, for example before a
flight.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/settings-local-ai-dark.webp">
  <img src="images/settings-local-ai.webp" alt="Settings, Local AI: switches for AI on this device, the speech model and search by meaning">
</picture>

| What for | Model | Default |
|----------|-------|---------|
| Transcription | Whisper tiny / base / small | On, *tiny* |
| Search by meaning, similar notes | all-MiniLM-L6 (English) or multilingual-e5-small | On, MiniLM (~25 MB) |
| Summaries, titles, Ask Kurumi | SmolLM2 360M, Qwen2 0.5B, Llama 3.2 1B / 3B, Qwen2.5 3B | Off (≥ 360 MB download) |
| Speech | MMS text-to-speech | Used when no remote voice is set up |

*Load the models when Kurumi starts* (under *Advanced*) downloads the
models that are on in the background when the app opens, so the first
recording doesn't wait. Small local text models
are useful offline but noticeably weaker than remote ones.

## Remote providers (Settings → AI assistant)

Add an API key and Kurumi uses that provider for what the device can't
do, or does less well. Keys are stored in this browser and sent only to
that provider.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/settings-ai-dark.webp">
  <img src="images/settings-ai.webp" alt="Settings, AI assistant: the service, a field for the API key and the model">
</picture>

| Provider | Used for |
|----------|----------|
| **OpenAI** | Transcription, summaries, meeting summaries, extraction of people/to-dos/reminders/drafts, Ask Kurumi, the agent, voice (TTS and realtime conversation) |
| **Anthropic** or OpenAI | The agent (Claude); editor actions on selected text: improve, expand, summarize, simplify, translate |
| **Your own model** | The agent, through any OpenAI-compatible address (Ollama, LM Studio, a gateway): set in the agent pane's model menu |
| Mistral, Perplexity, Grok (xAI), Qwen (DashScope), Azure OpenAI, Groq | Text tasks (summaries, extraction, Ask Kurumi) |

## What runs where

Kurumi tries providers in this order: on-device Whisper, the on-device
text model (if on), OpenAI, the other providers, on-device speech. The
first that can do the task and succeeds wins. Offline, only on-device
models run, and tasks that need a remote provider wait.

| Task | On-device | Remote fallback |
|------|-----------|-----------------|
| Transcribe a recording | Whisper | OpenAI |
| Title and summaries | Local text model | OpenAI, others |
| Meeting summary, reminders, drafts | (needs a capable model) | OpenAI, others |
| Search by meaning | MiniLM / e5 | none needed |
| Ask Kurumi | Local text model | OpenAI, others |
| Agent chat | Your own model (Ollama, LM Studio) | Claude, OpenAI |
| Realtime voice | none | OpenAI |
| Read answers aloud | MMS | OpenAI |

**What leaves your device:** with only local models, nothing. With a
key, the text of the task (a transcript, a note, a question and the
notes found for it) goes to that provider under your account.

## Ask Kurumi

The home page question box. It searches your notes (keyword and meaning
together), passes the best matches to the model, and answers with `[1]`
citations linking to the notes. It keeps the conversation for follow-up
questions, and each answer has a speaker button to read it aloud. See
[Organize & recall](organize-and-recall.md#ask-kurumi).

## The agent

`Cmd/Ctrl+`` ` opens a chat pane that works inside your vault: it reads
and searches notes, edits them, adds to-dos, decisions and questions,
proposes reminders and writes study cards. Type `[[`, `@`, `#` or `//`
to point it at a note, person, tag or date. Save the conversation, or a
single answer, as a note.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/assistant-dark.webp">
  <img src="images/assistant.webp" alt="A note with the assistant pane beside it, offering starting prompts">
</picture>

**It knows where it is.** With your first message Kurumi tells the model
how the vault is laid out (folders, projects, people, tags, what you
edited lately, what is due) and which note is on screen, so "tidy up
this note" or "what's left on Falcon?" needs no explaining. The line
above the message box (*Kurumi sees: …*) shows exactly what was sent;
everything else the agent has to look up, and each lookup is a card in
the chat.

**It reads before it writes, and changes one place.** The agent reads
whole notes, or one section of a long one, and edits by replacing an
exact passage, rewriting one section or appending. The rest of the note
stays byte for byte. An edit that could land in the wrong place (the
passage occurs twice, or not at all) is refused and the model has to
look again.

**You see every change, and can take it back.** Each edit shows as a
diff under its card with an **Undo** button (`Cmd/Ctrl+Z` works too).
Undo only applies while the note still reads as the agent left it, so it
never overwrites what you wrote since. That is why the agent doesn't ask
before each step. Reminders remain proposals for you to approve.
**Stop** (the square where Send was) ends a reply where it is.

**Pick the model.** The chip at the top of the pane:

| Model | Needs |
|-------|-------|
| Claude Opus 5.5, Sonnet 5.5, Haiku 5.5 | An Anthropic key (Settings → AI assistant) |
| GPT-4o, GPT-4.1 and their smaller versions | An OpenAI key |
| **Your own model…** | An address and a model name: Ollama (`http://localhost:11434/v1`), LM Studio, or any OpenAI-compatible gateway. Nothing leaves your machine with a local one |

Requests go from your browser straight to the provider you chose; Kurumi
has no server in between. You can switch models mid-conversation. The
same line above the message box shows the tokens the conversation has
used and how much of that was read from the provider's cache (the
instructions and earlier turns are sent in a form providers can cache,
which makes long conversations cheaper and faster).

A local model has to support tool calling to do more than chat, and its
server has to accept requests from the page (for Ollama: `OLLAMA_ORIGINS`).

**Point at a passage.** Select text in a note, then open the assistant
(`Cmd/Ctrl+`` ` works from inside the editor): the passage shows above
the message box and "this" in your message means it. Before you type,
the pane offers prompts that fit: about the selection, about the open
note, or general ones.

**It can reorganise.** Ask it to file notes and it moves them, making
folders on the way. Up to five notes move at once, with Undo on the
card. A larger batch is shown as a plan first: nothing moves until you
press *Move them*, and one Undo takes the whole batch back. In a folder
that is a database it can fill in a note's properties.

**Ask Kurumi uses the same model.** When the model chosen in the pane is
Claude or your own, the question box on the home page answers with it
too. Scheduled workflows follow the same choice.

**Talk to it on your phone.** The robot icon in the top bar opens the
agent with a large microphone button under your thumb. Hold it, speak,
and let go: what you said is sent, and the answer is read aloud. Slide
your finger away before letting go to cancel. For a longer thought, tap
once instead of holding and tap again when you are done. A press while
Kurumi is answering or speaking stops it, so you can cut in. The speaker
icon beside the button turns reading aloud off and on (remembered on
that device). Speech is turned into text on the device when the local
speech model is downloaded (Settings → Local AI), otherwise by OpenAI;
the same goes for the voice that reads the answer.

**Study cards from a note.** "Make study cards from this note" appends
toggles to it (question as the title, answer inside), which are then on
the [Study](study.md) page.

**It remembers across conversations.** Tell it something lasting ("I
prefer summaries as bullet points", "remember that Ana leads design") or
ask it to remember, and it adds the fact to a note called **Kurumi
memory**, which it reads at the start of every chat. Ask it to forget
and it removes it. The note is an ordinary note (⋯ → *What Kurumi
remembers* opens it): edit or empty it to change what it knows. It
syncs with your vault. The agent can also look through your earlier
conversations on this device when you refer back to one.

**It follows connections.** Ask about a person, project or topic ("what do
we know about Ana's priorities?", "what's going on with Falcon?") and the
agent walks your notes from there: links in both directions, who's
mentioned, the project's notes, and the to-dos, decisions and open
questions attached, then one step further. It answers from what it found,
and the chat shows the path it took as a small graph; click a node to open
it.

### When the model refuses

A wrong API key, a model name that doesn't exist, a key without credit,
too many requests, a conversation that has grown too long for the model,
or a service that is down: each is said as that, with what to do. Anything
else shows the service's own reply.

## Agents outside Kurumi: the MCP server

The assistant above lives inside Kurumi. For the agents you use elsewhere
(Claude Code, Claude Desktop, Cursor, an agent of your own), Kurumi comes
with an [MCP](https://modelcontextprotocol.io) server that gives them your
vault as tools: search it, read a note, get everything about a person or a
project, walk the connections.

It needs [folder sync](sync.md) (or a git-synced checkout), since it reads the
files Kurumi writes there, and Node 22.18 or newer. It runs on your machine and
sends nothing anywhere itself; what your agent does with what it reads is up
to the agent and its provider.

```bash
node agent/kurumi-mcp.mjs ~/kurumi-notes            # the folder Kurumi syncs to
node agent/kurumi-mcp.mjs ~/kurumi-notes --read-only
node agent/kurumi-mcp.mjs ~/kurumi-notes --vault Work
```

In Claude Code:

```bash
claude mcp add kurumi -- node /path/to/kurumi/agent/kurumi-mcp.mjs ~/kurumi-notes
```

In a client configured by a JSON file (Claude Desktop, Cursor):

```json
{
  "mcpServers": {
    "kurumi": { "command": "node", "args": ["/path/to/kurumi/agent/kurumi-mcp.mjs", "/Users/you/kurumi-notes"] }
  }
}
```

| Tool | What it gives the agent |
|------|-------------------------|
| `search` | Notes by title and text, and people, organisations, topics and projects by name |
| `about` | The [context pack](organize-and-recall.md#context-pack) of one thing: connections, to-dos, decisions, questions, notes with excerpts, sources |
| `read_note` | One note in full |
| `list` | Every person, organisation, project, … |
| `neighbours` | The part of the graph around a thing, one or two steps out |
| `guide` | The folder's own guide for agents that edit its files |
| `propose_relation` | Suggests a [connection](organize-and-recall.md#connections-how-things-relate). You confirm or dismiss it in Kurumi; until then it is not a fact |
| `add_cards` | Adds [study cards](study.md#cards-without-writing-them-one-by-one) to a note, new or existing, as toggles |
| `add_note` | Adds a note as a file, which Kurumi takes in at its next sync |

Writing is narrow on purpose: a new note, study cards, and proposals. `--read-only` leaves
both out. It reads the folder at each call, so it is as current as the last
sync, and it never reads a note in the Trash.

What the folder doesn't carry, the server can't see: recordings and their
transcripts, and PDF highlights. Notes with their links, @mentions and the
projects, topics and organisations they are filed under, people, projects,
decisions, questions, to-dos, meetings and connections are all there.

## Living notes

A living note keeps itself up to date. On a note, ⌘K *Make this a living
note*: it follows a topic (its tags, or its title as words; click the topic
in the bar above the note to change it, to anything search understands:
`tag:falcon`, `person:"Ana Ruiz"`, words). When notes on that topic change,
Kurumi rewrites it, at most every six hours, or when you click
**Update now**: a short summary and sections such as *Current state*,
*Decisions*, *Open questions*, *Next steps*, with `[[links]]` to the notes
each point comes from.

The rewrite starts from the note as it is now, so what you write in it
yourself is kept. Every rewrite is an ordinary edit: version history has
the earlier text. Needs an AI provider (Settings → AI assistant); it never
starts a local model download. *Stop* (×) keeps it as an ordinary note.
The living setting travels with the database (Kurumi server, S3, WebDAV,
local folder), not through git sync's markdown files.

## Voice

- **Push to talk:** hold `Cmd/Ctrl+Shift+V` anywhere, speak, release.
  Kurumi transcribes, then answers or acts: "create a note about the
  roadmap call", "remind me to call Ana tomorrow", "what's due today".
- **Voice mode** on the home page keeps the conversation hands-free.
- **Realtime conversation** (OpenAI): a live two-way voice session that
  can look things up in your notes while it talks.

## Daily digest

On the first start each day, Kurumi can write a short note about what
happened (captures, to-dos done and due). It skips days with nothing in
them.
