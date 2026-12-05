import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The MCP server (agent/kurumi-mcp.mjs) run as a client would run it: a
// process over stdin/stdout, on a folder laid out the way Kurumi syncs one.

let dir: string;
let server: ChildProcessWithoutNullStreams;
let nextId = 1;
const waiting = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();

function start(args: string[] = []): ChildProcessWithoutNullStreams {
	const child = spawn(process.execPath, ['agent/kurumi-mcp.mjs', dir, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
	let buffer = '';
	child.stdout.on('data', (chunk: Buffer) => {
		buffer += chunk.toString();
		for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
			const message = JSON.parse(buffer.slice(0, at));
			buffer = buffer.slice(at + 1);
			waiting.get(message.id)?.(message);
			waiting.delete(message.id);
		}
	});
	return child;
}

function request(method: string, params: unknown = {}, to = server): Promise<{ result?: any; error?: { message: string } }> {
	const id = nextId++;
	return new Promise((resolve) => {
		waiting.set(id, resolve);
		to.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
	});
}

const call = async (name: string, args: Record<string, unknown>, to = server) => {
	const { result } = await request('tools/call', { name, arguments: args }, to);
	return { text: result.content[0].text as string, isError: !!result.isError };
};

const metadata = () => JSON.parse(readFileSync(join(dir, '.kurumi', 'metadata.json'), 'utf8'));

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'kurumi-mcp-'));
	mkdirSync(join(dir, '.kurumi'), { recursive: true });
	mkdirSync(join(dir, 'projects'), { recursive: true });
	const stamp = { vaultId: 'v1', createdAt: 1793870000000, updatedAt: 1793870000000 };
	writeFileSync(
		join(dir, '.kurumi', 'metadata.json'),
		JSON.stringify({
			version: 2,
			vault: { id: 'v1', name: 'Work' },
			folders: {},
			noteIds: {},
			notes: { n2: { about: { projects: ['Launch'], topics: ['Pricing'] } } },
			people: {
				p1: { id: 'p1', name: 'Dana Reyes', title: 'CTO', company: 'Example Co', vaultId: 'v1', created: 1, modified: 1 },
				p2: { id: 'p2', name: 'Ada Park', vaultId: 'v1', created: 1, modified: 1 },
				p3: { id: 'p3', name: 'Removed Person', deleted: true, vaultId: 'v1', created: 1, modified: 1 }
			},
			events: {},
			actionItems: { a1: { id: 'a1', text: 'Send the plan to Acme', status: 'open', assignee: 'Dana Reyes', dueDate: '2026-11-01', projectId: 'pr1', memoryObjectId: 'n1', ...stamp } },
			work: {
				projects: [{ id: 'pr1', name: 'Launch', status: 'active', owner: 'Dana Reyes', dueDate: null, description: 'Ship in December.', ...stamp }],
				decisions: [{ id: 'd1', text: 'Launch in December', rationale: 'Before the fair', decidedOn: '2026-11-20', decidedBy: ['Ada Park'], memoryId: 'n1', projectId: 'pr1', ...stamp }],
				questions: [],
				meetingSeries: [],
				entities: [{ id: 'e1', type: 'organization', name: 'Acme', description: 'Largest customer.', ...stamp }],
				relations: [
					{ id: 'r1', from: { type: 'person', id: 'p1' }, to: { type: 'person', id: 'p2' }, kind: 'reports-to', source: 'user', status: 'confirmed', ...stamp },
					{ id: 'r2', from: { type: 'organization', id: 'e1' }, to: { type: 'project', id: 'pr1' }, kind: 'pilots', source: 'agent', by: 'Someone', ...stamp }
				]
			}
		})
	);
	writeFileSync(join(dir, 'projects', 'kickoff.md'), '---\nid: n1\nname: "Kickoff"\ncreated: 2026-11-20T09:00:00.000Z\nmodified: 2026-11-20T09:00:00.000Z\ntags: ["launch"]\n---\nMet @Dana Reyes and @Sam Okafor about [[Roadmap]]. Acme wants a pilot.\n');
	writeFileSync(join(dir, 'roadmap.md'), '---\nid: n2\nname: "Roadmap"\nmodified: 2026-11-10T09:00:00.000Z\ntags: []\n---\nThe plan for next year.\n');
	writeFileSync(join(dir, 'gone.md'), '---\nid: n3\nname: "Gone"\ndeleted: true\n---\nSecret pilot plans.\n');
	writeFileSync(join(dir, '.kurumi', 'AGENTS.md'), '# Kurumi folder: guide for coding agents\n');
	server = start();
	await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Test Client', version: '1' } });
});

afterAll(() => {
	server?.kill();
	rmSync(dir, { recursive: true, force: true });
});

describe('MCP server for a synced folder', () => {
	it('introduces itself and lists its tools', async () => {
		const { result } = await request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'Test Client' } });
		expect(result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'kurumi' } });
		expect(result.instructions).toContain('proposed');
		const { result: listed } = await request('tools/list');
		expect(listed.tools.map((t: { name: string }) => t.name)).toEqual(['search', 'about', 'read_note', 'list', 'neighbours', 'guide', 'propose_relation', 'add_cards', 'add_note']);
		expect(listed.tools.find((t: { name: string }) => t.name === 'about').annotations.readOnlyHint).toBe(true);
		expect((await request('ping')).result).toEqual({});
		expect((await request('nothing/like/this')).error?.message).toContain('Method not found');
	});

	it('searches notes and things, and never a deleted note', async () => {
		const found = await call('search', { query: 'pilot' });
		expect(found.text).toContain('### Kickoff (note n1)');
		expect(found.text).toContain('Acme wants a pilot');
		expect(found.text).not.toContain('Gone');
		expect((await call('search', { query: 'acme' })).text).toContain('- organization: Acme (Largest customer.)');
		expect((await call('search', { query: 'zebra' })).text).toContain('Nothing in the vault matches');
		expect((await call('read_note', { note: 'roadmap' })).text).toContain('The plan for next year.');
		expect((await call('read_note', { note: 'Gone' })).text).toContain('No note called');
	});

	it('gives everything about a thing as a context pack, with sources', async () => {
		const pack = (await call('about', { type: 'project', name: 'launch' })).text;
		expect(pack).toContain('# Launch');
		expect(pack).toContain('- In the hands of: Dana Reyes (person), CTO · Example Co');
		expect(pack).toContain('- Send the plan to Acme (due 2026-11-01, overdue) · Dana Reyes [n1]');
		expect(pack).toContain('Launch in December Why: Before the fair [n1]');
		expect(pack).toContain('- [n1] Kickoff, 2026-11-20 (note n1)');
		// What an agent wrote without the person's yes is shown as that, not as a fact
		expect(pack).toContain('## Proposed, not confirmed\n\n- pilots: Acme (organisation) (proposed by Someone)');
		const dana = (await call('about', { type: 'person', name: 'Dana Reyes' })).text;
		expect(dana).toContain('- Reports to: Ada Park');
		expect(dana).toContain('- Works at: Example Co (organisation)');
		expect(dana).toContain('### Kickoff [n1]');
		// What a note is filed under in the app comes along in the folder's metadata
		expect(pack).toContain('### Roadmap [n2]');
		expect((await call('about', { type: 'topic', name: 'pricing' })).text).toContain('### Roadmap [n1]');
		expect((await call('about', { type: 'person', name: 'Nobody' })).text).toContain('Nothing in this vault is known as person "Nobody"');
	});

	it('lists and walks', async () => {
		const people = (await call('list', { type: 'person' })).text;
		expect(people).toContain('- Dana Reyes (CTO · Example Co)');
		expect(people).toContain('- Sam Okafor [only named in notes]');
		expect(people).not.toContain('Removed Person');
		const around = (await call('neighbours', { type: 'person', name: 'Ada Park' })).text;
		expect(around).toContain('- Dana Reyes — reports to → Ada Park');
		expect(around).toContain('- Launch in December — decided by → Ada Park');
		expect((await call('guide', {})).text).toContain('guide for coding agents');
	});

	it('proposes a relation for the person to confirm, giving a mentioned name its record', async () => {
		const done = await call('propose_relation', { from_type: 'person', from: 'Sam Okafor', kind: 'works-at', to_type: 'organization', to: 'Acme', source_note: 'Kickoff' });
		expect(done.text).toContain('Proposed: Sam Okafor — works at → Acme. Added a record for person Sam Okafor.');
		const meta = metadata();
		const sam = Object.values(meta.people as Record<string, { id: string; name: string }>).find((p) => p.name === 'Sam Okafor')!;
		expect(meta.work.relations.at(-1)).toMatchObject({ from: { type: 'person', id: sam.id }, to: { type: 'organization', id: 'e1' }, kind: 'works-at', source: 'agent', by: 'Test Client', sourceMemoryId: 'n1', status: 'proposed', vaultId: 'v1' });
		// Said twice, refused; a kind that doesn't fit, refused; nothing invented for a project
		expect((await call('propose_relation', { from_type: 'organization', from: 'Acme', kind: 'works-at', to_type: 'person', to: 'Sam Okafor' })).text).toContain("doesn't run from a organization to a person");
		expect((await call('propose_relation', { from_type: 'person', from: 'Sam Okafor', kind: 'works-at', to_type: 'organization', to: 'acme' })).text).toContain('already proposed');
		expect((await call('propose_relation', { from_type: 'person', from: 'Ada Park', kind: 'owns', to_type: 'project', to: 'Moonbase' })).text).toContain('There is no project "Moonbase"');
		expect((await call('propose_relation', { from_type: 'person', from: 'Ada Park', kind: 'other', to_type: 'project', to: 'Launch' })).text).toContain('needs a label');
		expect((await call('propose_relation', { from_type: 'person', from: 'Ada Park', kind: 'sponsors', to_type: 'project', to: 'Launch' })).text).toContain('Ada Park — sponsors → Launch');
		expect(metadata().work.relations.at(-1)).toMatchObject({ kind: 'other', label: 'sponsors', status: 'proposed' });
		expect((await call('propose_relation', { from_type: 'person', from: 'Ada Park', kind: 'knows' })).isError).toBe(true);
	});

	it('adds a note as a file Kurumi takes in, and never over another', async () => {
		const done = await call('add_note', { title: 'Pilot findings', body: 'Acme liked it. See [[Kickoff]].', folder: 'projects/../Launch Notes', tags: ['#pilot'] });
		// ".." is dropped: a note can't be written outside the vault
		expect(done.text).toContain('file projects/launch-notes/pilot-findings.md');
		const written = readFileSync(join(dir, 'projects', 'launch-notes', 'pilot-findings.md'), 'utf8');
		expect(written).toMatch(/^---\nid: [0-9a-f]{16}\nname: "Pilot findings"\ncreated: .+\nmodified: .+\ntags: \["pilot"\]\n---\nAcme liked it\. See \[\[Kickoff\]\]\.\n$/);
		expect((await call('add_note', { title: 'pilot findings', body: 'again' })).text).toContain('There already is a note called');
		expect((await call('search', { query: 'liked' })).text).toContain('### Pilot findings');
	});

	it('adds study cards as toggles, to a note that exists or a new one', async () => {
		const done = await call('add_cards', { note: 'roadmap', cards: [{ question: 'When do we <b>launch</b>?', answer: 'In **December**.' }, { question: '', answer: 'dropped' }] });
		expect(done.text).toBe('Added 1 card to the note "Roadmap". They show up under Study once Kurumi has synced.');
		const roadmap = readFileSync(join(dir, 'roadmap.md'), 'utf8');
		expect(roadmap).toMatch(/^---\nid: n2\nname: "Roadmap"\nmodified: 20\d\d-.+Z\ntags: \[\]\n---\nThe plan for next year\.\n\n<details>\n<summary>When do we launch\?<\/summary>\n\nIn \*\*December\*\*\.\n\n<\/details>\n$/);
		expect(roadmap).not.toContain('2026-11-10T09:00:00.000Z');
		const fresh = await call('add_cards', { note: 'Systems cards', folder: 'reading', cards: [{ question: 'What is a stock?', answer: 'An accumulation.' }, { question: 'What is a flow?', answer: 'A rate of change.' }] });
		expect(fresh.text).toContain('file reading/systems-cards.md');
		expect(fresh.text).toContain('It holds 2 cards, which show up under Study.');
		expect(readFileSync(join(dir, 'reading', 'systems-cards.md'), 'utf8').match(/<details>\n<summary>/g)).toHaveLength(2);
		expect((await call('add_cards', { note: 'x', cards: [] })).text).toContain('No cards');
	});

	it('writes nothing when started read-only', async () => {
		const quiet = start(['--read-only']);
		try {
			await request('initialize', { clientInfo: { name: 'Reader' } }, quiet);
			const { result } = await request('tools/list', {}, quiet);
			expect(result.tools.map((t: { name: string }) => t.name)).toEqual(['search', 'about', 'read_note', 'list', 'neighbours', 'guide']);
			expect((await request('tools/call', { name: 'add_cards', arguments: { note: 'x', cards: [] } }, quiet)).error?.message).toContain('Unknown tool');
			expect((await request('tools/call', { name: 'add_note', arguments: { title: 'x', body: 'y' } }, quiet)).error?.message).toContain('Unknown tool');
		} finally {
			quiet.kill();
		}
	});
});
