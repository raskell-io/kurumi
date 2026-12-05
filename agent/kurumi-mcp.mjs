#!/usr/bin/env node
/**
 * kurumi-mcp — a Kurumi vault for AI agents, over the Model Context Protocol.
 *
 * Point it at the folder Kurumi syncs to (Settings → Sync → Local folder, or a
 * git-synced checkout) and any MCP client (Claude Code, Claude Desktop, Cursor,
 * your own agent) can search the notes, read them, look up a person, a project
 * or an organisation with everything connected to it, and walk the graph.
 *
 *   node agent/kurumi-mcp.mjs <folder> [--vault <name>] [--read-only]
 *
 * It runs on your machine and talks to the client over stdin/stdout: nothing
 * is sent anywhere by this program. It reads the folder as it is at each
 * call, so it is always as current as the last sync.
 *
 * Writing is narrow on purpose. An agent can add a note, and it can propose
 * a relation between two things; the proposal shows in Kurumi with Confirm
 * and Dismiss and counts for nothing until the person says yes. Everything
 * else the folder allows is described in its own guide (the `guide` tool),
 * for agents that edit files.
 *
 * The graph and the context pack are the app's own code (src/lib/graph),
 * imported as TypeScript: Node 22.18 or newer. See agent/README.md.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { buildGraph, emptyInput, findNode, neighbourhood } from '../src/lib/graph/build.ts';
import { ENTITY_TYPES, STORED_KINDS, isKnownKind, kindFits, kindOf } from '../src/lib/graph/model.ts';
import { contextPack } from '../src/lib/graph/pack.ts';
import { toggleMarkdown } from '../src/lib/editor/paste-toggles.ts';

const NAME = 'kurumi';
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// ---------------------------------------------------------------- the folder

const args = process.argv.slice(2);
const flag = (name) => {
	const at = args.indexOf(name);
	return at === -1 ? null : (args.splice(at, 2)[1] ?? '');
};
const wantedVault = flag('--vault');
const readOnly = args.includes('--read-only') && !!args.splice(args.indexOf('--read-only'), 1);
const root = args[0] ? resolve(args[0]) : null;

function fail(message) {
	process.stderr.write(`kurumi-mcp: ${message}\n`);
	process.exit(1);
}
if (!root) fail('usage: kurumi-mcp <folder> [--vault <name>] [--read-only]');
if (!existsSync(join(root, '.kurumi'))) fail(`${root} is not a Kurumi folder (no .kurumi/ in it). Use the folder Kurumi syncs to.`);

const readJson = (path) => {
	try {
		return JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		return null;
	}
};

/** The vaults in the folder: `{ dir, metadata }` each. One, or one per directory when all vaults are written. */
function vaults() {
	const index = readJson(join(root, '.kurumi', 'vaults.json'))?.vaults;
	const dirs = index && typeof index === 'object' ? Object.values(index).map((d) => join(root, String(d))) : [root];
	return dirs
		.map((dir) => ({ dir, metadata: readJson(join(dir, '.kurumi', 'metadata.json')) }))
		.filter((v) => v.metadata)
		.map((v) => ({ ...v, name: v.metadata.vault?.name || relative(root, v.dir) || 'vault' }));
}

function pickVault(asked) {
	const all = vaults();
	if (all.length === 0) throw new Error('No vault found in the folder yet. Open Kurumi and let it sync once.');
	const wanted = (asked ?? wantedVault ?? '').toLowerCase();
	if (!wanted) return all[0];
	const found = all.find((v) => v.name.toLowerCase() === wanted || relative(root, v.dir).toLowerCase() === wanted || v.metadata.vault?.id === asked);
	if (!found) throw new Error(`No vault called "${asked ?? wantedVault}". There ${all.length === 1 ? 'is' : 'are'}: ${all.map((v) => v.name).join(', ')}.`);
	return found;
}

/** A note file: its frontmatter (one `key: value` per line) and body. */
function parseNote(text) {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
	const front = {};
	if (match) {
		for (const line of match[1].split(/\r?\n/)) {
			const at = line.indexOf(':');
			if (at < 1) continue;
			const raw = line.slice(at + 1).trim();
			let value = raw;
			try {
				if (/^["[{]/.test(raw) || raw === 'true' || raw === 'false') value = JSON.parse(raw);
			} catch {
				// kept as written
			}
			front[line.slice(0, at).trim()] = value;
		}
	}
	return { front, body: match ? text.slice(match[0].length) : text };
}

function noteFiles(dir, out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name.startsWith('.')) continue;
		const path = join(dir, entry.name);
		// With all vaults written, another vault's directory is not this vault's notes.
		if (entry.isDirectory()) {
			if (!existsSync(join(path, '.kurumi'))) noteFiles(path, out);
		} else if (entry.name.endsWith('.md')) out.push(path);
	}
	return out;
}

const list = (value) => (Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : []).filter((r) => r && typeof r === 'object' && !r.deleted);

/** The vault as the graph builder wants it, read from the files as they are now. */
function load(asked) {
	const vault = pickVault(asked);
	const meta = vault.metadata;
	const work = meta.work ?? {};
	const input = emptyInput();
	for (const path of noteFiles(vault.dir)) {
		const { front, body } = parseNote(readFileSync(path, 'utf8'));
		if (front.deleted === true) continue;
		const rel = relative(vault.dir, path).split(sep).join('/');
		const id = String(front.id ?? meta.noteIds?.[rel] ?? rel);
		const stamp = (value) => (value ? Date.parse(String(value)) || 0 : 0);
		// What the note is filed under in the app (its chips), which the Markdown doesn't say.
		const about = meta.notes?.[id]?.about ?? {};
		input.notes.push({ id, projects: about.projects, topics: about.topics, organizations: about.organizations, participants: about.participants, seriesId: about.seriesId, type: about.type, title: String(front.name ?? rel.replace(/\.md$/, '').split('/').pop()), bodyMarkdown: body, tags: Array.isArray(front.tags) ? front.tags.map(String) : [], updatedAt: stamp(front.modified) || statSync(path).mtimeMs, createdAt: stamp(front.created), path: rel });
	}
	input.people = list(meta.people).filter((p) => p.id && p.name);
	input.entities = list(work.entities).filter((e) => e.id && e.name && (e.type === 'organization' || e.type === 'topic'));
	input.projects = list(work.projects).filter((p) => p.id && p.name);
	input.decisions = list(work.decisions).filter((d) => d.id && d.text);
	input.questions = list(work.questions).filter((q) => q.id && q.text);
	input.meetings = list(work.meetingSeries).filter((m) => m.id && m.name);
	input.actionItems = list(meta.actionItems).filter((a) => a.id && a.text);
	input.relations = list(work.relations)
		.filter((r) => r.id && r.from?.id && r.to?.id && r.kind)
		.map((r) => ({ ...r, kind: isKnownKind(r.kind) ? r.kind : 'other', label: r.label ?? (isKnownKind(r.kind) ? undefined : r.kind), status: r.status === 'confirmed' ? 'confirmed' : 'proposed', source: r.source ?? 'agent' }));
	return { vault, input, graph: buildGraph(input) };
}

// ---------------------------------------------------------------- tools

const TYPES = ENTITY_TYPES;
const typeProp = { type: 'string', enum: TYPES, description: 'What kind of thing: person, organization, topic, project, note, decision, question or meeting (a recurring meeting).' };
const nameProp = { type: 'string', description: 'Its name as written in the vault (a note: its title or id; a decision or question: its text or id).' };
const vaultProp = { type: 'string', description: 'Which vault, by name, when the folder holds several. Leave out for the default.' };

const words = (query) => query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

function excerptAround(body, terms, length = 280) {
	const lower = body.toLowerCase();
	const hits = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0);
	const from = hits.length ? Math.max(0, Math.min(...hits) - 80) : 0;
	return (from > 0 ? '… ' : '') + body.slice(from, from + length).replace(/\s+/g, ' ').trim() + (from + length < body.length ? ' …' : '');
}

const describe = (node) => `${node.type}: ${node.name}${node.detail ? ` (${node.detail})` : ''}${node.id ? '' : ' [only named in notes, no record]'}`;

const TOOLS = [
	{
		name: 'search',
		description: 'Search the vault: notes by their title and text, and people, organisations, topics and projects by name. Start here when you do not know what exists. Returns matching things with an excerpt; use `about` or `read_note` for the whole.',
		inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words to look for.' }, limit: { type: 'number', description: 'How many notes at most (default 10).' }, vault: vaultProp }, required: ['query'] },
		run({ query, limit = 10, vault }) {
			const { input, graph } = load(vault);
			const terms = words(String(query));
			if (terms.length === 0) return 'Give at least one word to search for.';
			const things = [...graph.nodes.values()].filter((n) => n.type !== 'note' && terms.every((t) => n.name.toLowerCase().includes(t))).slice(0, 15);
			const scored = input.notes
				.map((note) => {
					const title = note.title.toLowerCase();
					const body = note.bodyMarkdown.toLowerCase();
					let score = 0;
					for (const term of terms) {
						if (title.includes(term)) score += 5;
						const hits = body.split(term).length - 1;
						if (hits === 0 && !title.includes(term)) return null; // every word has to be there
						score += Math.min(hits, 5);
					}
					return { note, score };
				})
				.filter(Boolean)
				.sort((a, b) => b.score - a.score || (b.note.updatedAt ?? 0) - (a.note.updatedAt ?? 0))
				.slice(0, Math.max(1, Math.min(50, Number(limit) || 10)));
			const out = [];
			if (things.length) out.push('## People, organisations, topics, projects', '', ...things.map((n) => `- ${describe(n)}`), '');
			if (scored.length) out.push('## Notes', '', ...scored.flatMap(({ note }) => [`### ${note.title} (note ${note.id})`, excerptAround(note.bodyMarkdown, terms), '']));
			return out.length ? out.join('\n') : `Nothing in the vault matches "${query}".`;
		}
	},
	{
		name: 'about',
		description:
			'Everything the vault knows about one thing, as a context pack: what it is, how it relates to people, organisations and projects, open to-dos, decisions, open questions, and the notes about it with excerpts, each with its source. The best single call before answering a question about a person, a project, a customer or a topic.',
		inputSchema: { type: 'object', properties: { type: typeProp, name: nameProp, notes: { type: 'number', description: 'How many notes to quote from (default 8).' }, vault: vaultProp }, required: ['type', 'name'] },
		run({ type, name, notes, vault }) {
			const { input, graph } = load(vault);
			return contextPack(graph, input, type, String(name), { notes: notes ? Number(notes) : undefined }).markdown;
		}
	},
	{
		name: 'read_note',
		description: 'The full Markdown of one note, by its title or id.',
		inputSchema: { type: 'object', properties: { note: { type: 'string', description: 'The title or id of the note.' }, vault: vaultProp }, required: ['note'] },
		run({ note, vault }) {
			const { input } = load(vault);
			const wanted = String(note).trim().toLowerCase();
			const found = input.notes.find((n) => n.id === note) ?? input.notes.find((n) => n.title.toLowerCase() === wanted);
			if (!found) return `No note called "${note}". Use search to find it.`;
			return `# ${found.title}\n\n(note ${found.id}, file ${found.path}${found.tags.length ? `, tags: ${found.tags.join(', ')}` : ''})\n\n${found.bodyMarkdown}`;
		}
	},
	{
		name: 'list',
		description: 'Every thing of one kind in the vault: all people, all organisations, all projects, and so on, each with a line about it.',
		inputSchema: { type: 'object', properties: { type: typeProp, vault: vaultProp }, required: ['type'] },
		run({ type, vault }) {
			const { graph } = load(vault);
			const found = [...graph.nodes.values()].filter((n) => n.type === type).sort((a, b) => a.name.localeCompare(b.name));
			return found.length ? found.map((n) => `- ${n.name}${n.detail ? ` (${n.detail})` : ''}${n.id ? '' : ' [only named in notes]'}`).join('\n') : `The vault has no ${type} yet.`;
		}
	},
	{
		name: 'neighbours',
		description: 'What is connected to a thing, and what is connected to that: the part of the graph around it, as a list of things and of relations between them. Use it to see how two things hang together, or who and what surrounds a project.',
		inputSchema: { type: 'object', properties: { type: typeProp, name: nameProp, depth: { type: 'number', description: 'How many steps out: 1 (default) or 2.' }, vault: vaultProp }, required: ['type', 'name'] },
		run({ type, name, depth = 1, vault }) {
			const { graph } = load(vault);
			const node = findNode(graph, type, String(name));
			if (!node) return `Nothing in this vault is known as ${type} "${name}".`;
			const part = neighbourhood(graph, node.key, Math.max(1, Math.min(2, Number(depth) || 1)), { limit: 80 });
			const nameOf = (key) => graph.nodes.get(key)?.name ?? key;
			return [`## Things (${part.nodes.length})`, '', ...part.nodes.map((n) => `- ${describe(n)}`), '', `## Relations (${part.edges.length})`, '', ...part.edges.map((e) => `- ${nameOf(e.from)} — ${e.label || kindOf(e.kind).out.toLowerCase()} → ${nameOf(e.to)}${e.origin === 'derived' ? '' : e.source === 'user' ? '' : ` [added by ${e.by || e.source}]`}`)].join('\n');
		}
	},
	{
		name: 'guide',
		description: 'The folder\'s own guide for agents that edit its files: how to add a to-do, a decision, a question, a person, a project. Read it before writing anything this server has no tool for.',
		inputSchema: { type: 'object', properties: { vault: vaultProp } },
		run({ vault }) {
			const path = join(pickVault(vault).dir, '.kurumi', 'AGENTS.md');
			return existsSync(path) ? readFileSync(path, 'utf8') : 'This folder has no guide yet. Let Kurumi sync once.';
		}
	},
	{
		name: 'propose_relation',
		write: true,
		description:
			`Propose that two things relate, for the person to confirm in Kurumi. It is shown on both pages as a suggestion and counts for nothing until they say yes. Kinds, read from the first thing to the second: ${STORED_KINDS.filter((k) => k.kind !== 'other').map((k) => `${k.kind} ("${k.out}")`).join(', ')}, or other with a label in the person's words. Propose only what a note or the person told you, and name the note.`,
		inputSchema: {
			type: 'object',
			properties: {
				from_type: typeProp,
				from: nameProp,
				kind: { type: 'string', description: 'How the first relates to the second, e.g. works-at, reports-to, customer-of, depends-on, other.' },
				to_type: typeProp,
				to: nameProp,
				label: { type: 'string', description: 'For kind "other": the relation in a few words.' },
				source_note: { type: 'string', description: 'Title or id of the note this was read in, if any.' },
				vault: vaultProp
			},
			required: ['from_type', 'from', 'kind', 'to_type', 'to']
		},
		run({ from_type, from, kind, to_type, to, label, source_note, vault }, client) {
			const { vault: v, graph, input } = load(vault);
			if (!TYPES.includes(from_type) || !TYPES.includes(to_type)) return `Types are: ${TYPES.join(', ')}.`;
			const known = isKnownKind(String(kind));
			if (known && !kindFits(kind, from_type, to_type)) return `"${kind}" doesn't run from a ${from_type} to a ${to_type}. Use another kind, or other with a label.`;
			if ((!known || kind === 'other') && !String(label ?? (known ? '' : kind)).trim()) return 'Kind "other" needs a label: the relation in a few words.';
			const metaPath = join(v.dir, '.kurumi', 'metadata.json');
			const meta = readJson(metaPath);
			if (!meta) return 'The vault\'s metadata.json can\'t be read right now. Try again after Kurumi has synced.';
			const now = Date.now();
			const vaultId = meta.vault?.id;
			const newId = () => randomBytes(8).toString('hex');
			const created = [];
			// A relation runs between records: a name that is only mentioned in notes gets its record here.
			const refOf = (type, name) => {
				const node = findNode(graph, type, String(name));
				if (node?.id) return { type, id: node.id };
				const clean = String(name).trim().replace(/^@/, '');
				if (!clean) return null;
				if (type === 'person') {
					const id = newId();
					(meta.people ??= {})[id] = { id, name: node?.name ?? clean, vaultId, created: now, modified: now };
					created.push(`person ${node?.name ?? clean}`);
					return { type, id };
				}
				if (type === 'organization' || type === 'topic') {
					const id = newId();
					((meta.work ??= {}).entities ??= []).push({ id, type, name: node?.name ?? clean, description: '', vaultId, createdAt: now, updatedAt: now });
					created.push(`${type} ${node?.name ?? clean}`);
					return { type, id };
				}
				return null;
			};
			const a = refOf(from_type, from);
			const b = refOf(to_type, to);
			if (!a) return `There is no ${from_type} "${from}" in the vault. Use search or list to find the right name.`;
			if (!b) return `There is no ${to_type} "${to}" in the vault. Use search or list to find the right name.`;
			if (a.type === b.type && a.id === b.id) return 'A thing can\'t relate to itself.';
			const relations = ((meta.work ??= {}).relations ??= []);
			const same = (r) => r.kind === (known ? kind : 'other') && ((r.from?.id === a.id && r.to?.id === b.id) || (r.from?.id === b.id && r.to?.id === a.id));
			const already = relations.find((r) => !r.deleted && same(r));
			if (already) return `That is already ${already.status === 'confirmed' ? 'recorded' : 'proposed and waiting for the person'}.`;
			const note = source_note ? (input.notes.find((n) => n.id === source_note) ?? input.notes.find((n) => n.title.toLowerCase() === String(source_note).trim().toLowerCase())) : null;
			const relation = { id: newId(), from: a, to: b, kind: known ? kind : 'other', source: 'agent', by: client || 'an AI agent', sourceMemoryId: note?.id ?? null, status: 'proposed', vaultId, createdAt: now, updatedAt: now };
			const word = String(label ?? (known ? '' : kind)).trim();
			if (relation.kind === 'other') relation.label = word;
			relations.push(relation);
			writeFileSync(`${metaPath}.tmp`, JSON.stringify(meta, null, 2) + '\n');
			renameSync(`${metaPath}.tmp`, metaPath);
			return `Proposed: ${from} — ${relation.label || kindOf(relation.kind).out.toLowerCase()} → ${to}. ${created.length ? `Added a record for ${created.join(' and ')}. ` : ''}It shows in Kurumi for the person to confirm once the folder has synced; until then it is not a fact.`;
		}
	},
	{
		name: 'add_cards',
		write: true,
		description:
			'Add study cards to the vault. Each card is a question and its answer; in Kurumi it becomes a toggle in a note (the question as its title, the answer inside) and shows up under Study by itself, scheduled by spaced repetition. Give the title of the note to put them in: an existing note gets them appended, a new title makes a new note. Write questions that ask for one thing, and answers the person could check themselves against. Answers are Markdown (formulas as $…$).',
		inputSchema: {
			type: 'object',
			properties: {
				note: { type: 'string', description: 'Title (or id) of the note the cards go into. A title that doesn\'t exist yet makes a new note.' },
				cards: { type: 'array', description: 'The cards.', items: { type: 'object', properties: { question: { type: 'string', description: 'One line of plain text.' }, answer: { type: 'string', description: 'Markdown.' } }, required: ['question', 'answer'] } },
				folder: { type: 'string', description: 'For a new note: the folder to put it in. Leave out for the top.' },
				vault: vaultProp
			},
			required: ['note', 'cards']
		},
		run({ note, cards, folder = '', vault }) {
			const { vault: v, input } = load(vault);
			const usable = (Array.isArray(cards) ? cards : []).filter((c) => c && String(c.question ?? '').trim() && String(c.answer ?? '').trim());
			if (usable.length === 0) return 'No cards: each needs a question and an answer.';
			const toggles = usable.map((c) => toggleMarkdown(String(c.question), String(c.answer))).join('\n\n');
			const wanted = String(note).trim();
			const found = input.notes.find((n) => n.id === wanted) ?? input.notes.find((n) => n.title.toLowerCase() === wanted.toLowerCase());
			if (!found) {
				const made = TOOLS.find((t) => t.name === 'add_note').run({ title: wanted, body: toggles, folder, vault });
				return made.startsWith('Added') ? `${made} It holds ${usable.length} ${usable.length === 1 ? 'card' : 'cards'}, which show up under Study.` : made;
			}
			const path = join(v.dir, found.path);
			const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
			// Git sync takes a file's change only with a newer "modified".
			const stamped = text.replace(/^(---\n[\s\S]*?\n)modified: .*\n/, `$1modified: ${new Date().toISOString()}\n`);
			writeFileSync(path, `${stamped.trimEnd()}\n\n${toggles}\n`);
			return `Added ${usable.length} ${usable.length === 1 ? 'card' : 'cards'} to the note "${found.title}". They show up under Study once Kurumi has synced.`;
		}
	},
	{
		name: 'add_note',
		write: true,
		description: 'Add a note to the vault: findings, a summary, a write-up the person asked for or would clearly want kept. Markdown; link other notes with [[Title]], people with @Name. For study cards use add_cards instead. Search first, so you extend what is there instead of adding a second note on the same thing.',
		inputSchema: {
			type: 'object',
			properties: { title: { type: 'string' }, body: { type: 'string', description: 'The note in Markdown, without the title.' }, folder: { type: 'string', description: 'Folder to put it in, e.g. "projects/launch". Leave out for the top.' }, tags: { type: 'array', items: { type: 'string' } }, vault: vaultProp },
			required: ['title', 'body']
		},
		run({ title, body, folder = '', tags = [], vault }) {
			const { vault: v, input } = load(vault);
			const name = String(title).trim();
			if (!name) return 'A note needs a title.';
			if (input.notes.some((n) => n.title.toLowerCase() === name.toLowerCase())) return `There already is a note called "${name}". Read it and say what should change, or choose another title.`;
			const slug = (text) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'note';
			const parts = String(folder).split('/').map((p) => p.trim()).filter((p) => p && p !== '.' && p !== '..' && !p.startsWith('.')).map(slug);
			const dir = join(v.dir, ...parts);
			const path = join(dir, `${slug(name)}.md`);
			if (existsSync(path)) return `A file ${relative(v.dir, path)} already exists.`;
			const id = randomBytes(8).toString('hex');
			const now = new Date().toISOString();
			const clean = (Array.isArray(tags) ? tags : []).map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean);
			mkdirSync(dir, { recursive: true });
			writeFileSync(path, `---\nid: ${id}\nname: ${JSON.stringify(name)}\ncreated: ${now}\nmodified: ${now}\ntags: ${JSON.stringify(clean)}\n---\n${String(body).replace(/\r\n/g, '\n').trimEnd()}\n`);
			return `Added the note "${name}" (note ${id}, file ${relative(v.dir, path).split(sep).join('/')}). Kurumi takes it in at its next sync.`;
		}
	}
].filter((tool) => !(readOnly && tool.write));

// ---------------------------------------------------------------- the protocol (JSON-RPC 2.0, one message per line)

let client = '';
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');

function handle(message) {
	const { id, method, params } = message;
	const reply = (result) => id !== undefined && send({ jsonrpc: '2.0', id, result });
	const refuse = (code, text) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message: text } });
	switch (method) {
		case 'initialize':
			client = params?.clientInfo?.name ?? '';
			return reply({
				protocolVersion: params?.protocolVersion ?? '2025-06-18',
				capabilities: { tools: {} },
				serverInfo: { name: NAME, version: VERSION },
				instructions:
					'This is the user\'s Kurumi vault: their notes, people, organisations, projects, decisions and how these relate. Use `search` to find things, `about` for everything known about one of them (with sources), `read_note` for a whole note. Say which note a claim comes from. Don\'t state as fact what is marked proposed. ' +
					(readOnly ? 'This server is read-only.' : 'Add to it only what the user asked for or would clearly want; relations you add are proposals they confirm in Kurumi.')
			});
		case 'ping':
			return reply({});
		case 'tools/list':
			return reply({ tools: TOOLS.map(({ name, description, inputSchema, write }) => ({ name, description, inputSchema, annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: false } })) });
		case 'tools/call': {
			const tool = TOOLS.find((t) => t.name === params?.name);
			if (!tool) return refuse(-32602, `Unknown tool: ${params?.name}`);
			try {
				const input = params.arguments ?? {};
				const missing = (tool.inputSchema.required ?? []).filter((key) => input[key] === undefined || input[key] === null || input[key] === '');
				if (missing.length) return reply({ content: [{ type: 'text', text: `Missing: ${missing.join(', ')}.` }], isError: true });
				return reply({ content: [{ type: 'text', text: String(tool.run(input, client)) }] });
			} catch (err) {
				return reply({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true });
			}
		}
		default:
			// Notifications (no id) need no answer; an unknown request gets told so.
			if (id !== undefined) refuse(-32601, `Method not found: ${method}`);
	}
}

createInterface({ input: process.stdin }).on('line', (line) => {
	if (!line.trim()) return;
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
	}
	for (const one of Array.isArray(message) ? message : [message]) handle(one);
});
