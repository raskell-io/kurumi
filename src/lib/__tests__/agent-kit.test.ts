import { describe, it, expect } from 'vitest';
import { applyEdit, diffLines, diffStat, outline, readPart, sectionRange, READ_CHARS } from '../agent/notes';
import { argumentProblem } from '../agent/validate';
import { briefText, openNoteBrief, vaultBrief, type BriefData } from '../agent/context';
import { compact, openNoteIdFrom, transcriptFromMessages, transcriptSize, userItem, withoutNative } from '../agent/transcript';
import { toChatMessages } from '../agent/providers/openai';
import { toMessages } from '../agent/providers/anthropic';
import type { TranscriptItem } from '../agent/providers/types';

const note = ['# Plan', '', 'Intro line.', '', '## Goals', '', '- ship it', '- keep it small', '', '```md', '## not a heading', '```', '', '## Risks', '', 'None yet.', ''].join('\n');

describe('reading a note', () => {
	it('lists headings, outside code', () => {
		expect(outline(note).map((h) => [h.level, h.text, h.line])).toEqual([
			[1, 'Plan', 1],
			[2, 'Goals', 5],
			[2, 'Risks', 14]
		]);
	});

	it('reads one section, or says which headings there are', () => {
		const goals = readPart(note, { section: 'goals' });
		expect('text' in goals && goals.text).toContain('- keep it small');
		expect('text' in goals && goals.text).not.toContain('None yet');
		expect(sectionRange(note, '## Plan')).toEqual({ start: 0, end: 17, level: 1 });
		expect(readPart(note, { section: 'Budget' })).toEqual({ error: 'No heading "Budget" in this note. Its headings: Plan | Goals | Risks' });
	});

	it('reads a long note in pieces that join up', () => {
		const long = Array.from({ length: 2000 }, (_, i) => `line ${i + 1} ${'x'.repeat(20)}`).join('\n');
		const first = readPart(long);
		if (!('text' in first)) throw new Error('no text');
		expect(first.text.length).toBeLessThanOrEqual(READ_CHARS);
		expect(first.next).toBe(first.to + 1);
		const second = readPart(long, { from: first.next });
		if (!('text' in second)) throw new Error('no text');
		expect(`${first.text}\n${second.text}`).toBe(long.split('\n').slice(0, second.to).join('\n'));
		expect(readPart('one line', { from: 5 })).toEqual({ error: 'The note has 1 lines.' });
	});
});

describe('editing a note', () => {
	it('replaces text that is there once, and nothing else', () => {
		const result = applyEdit(note, { kind: 'replace', find: '- ship it', replace: '- ship it in March' });
		expect(result.ok && result.body).toBe(note.replace('- ship it', '- ship it in March'));
	});

	it('refuses an edit that could land in the wrong place', () => {
		const twice = 'todo\n\nmore\n\ntodo\n';
		const refused = applyEdit(twice, { kind: 'replace', find: 'todo', replace: 'done' });
		expect(refused.ok).toBe(false);
		expect(!refused.ok && refused.error).toMatch(/2 times/);
		const all = applyEdit(twice, { kind: 'replace', find: 'todo', replace: 'done', all: true });
		expect(all.ok && all.body).toBe('done\n\nmore\n\ndone\n');
		expect(applyEdit(note, { kind: 'replace', find: 'not there', replace: 'x' }).ok).toBe(false);
		expect(applyEdit(note, { kind: 'replace', find: '', replace: 'x' }).ok).toBe(false);
	});

	it('takes replacement text literally', () => {
		const result = applyEdit('price: X', { kind: 'replace', find: 'X', replace: '$& and $1' });
		expect(result.ok && result.body).toBe('price: $& and $1');
	});

	it('rewrites one section and leaves the others byte for byte', () => {
		const result = applyEdit(note, { kind: 'section', heading: 'Goals', content: 'Just one: ship.' });
		if (!result.ok) throw new Error(result.error);
		expect(result.body).toBe(['# Plan', '', 'Intro line.', '', '## Goals', '', 'Just one: ship.', '', '## Risks', '', 'None yet.', ''].join('\n'));
		const last = applyEdit(note, { kind: 'section', heading: 'Risks', content: 'Weather.' });
		expect(last.ok && last.body.endsWith('## Risks\n\nWeather.\n')).toBe(true);
		expect(applyEdit(note, { kind: 'section', heading: 'Nope', content: 'x' }).ok).toBe(false);
	});

	it('appends and prepends with one blank line between', () => {
		const added = applyEdit('First.\n', { kind: 'append', content: 'Second.' });
		expect(added.ok && added.body).toBe('First.\n\nSecond.');
		const empty = applyEdit('', { kind: 'append', content: 'Only.' });
		expect(empty.ok && empty.body).toBe('Only.');
		const before = applyEdit('Body.', { kind: 'prepend', content: 'Top.\n' });
		expect(before.ok && before.body).toBe('Top.\n\nBody.');
	});

	it('shows an edit as changed lines with a little context', () => {
		const after = note.replace('- ship it', '- ship it in March').replace('None yet.', 'Weather.');
		const diff = diffLines(note, after, 1);
		expect(diffStat(diff)).toEqual({ added: 2, removed: 2 });
		expect(diff.map((l) => `${l.kind === 'add' ? '+' : l.kind === 'remove' ? '-' : ' '}${l.text}`)).toEqual([' ', '-- ship it', '+- ship it in March', ' - keep it small', ' …', ' ', '-None yet.', '+Weather.', ' ']);
		expect(diffLines(note, note)).toEqual([]);
	});
});

describe('checking tool arguments', () => {
	const schema = {
		type: 'object',
		properties: { noteId: { type: 'string' }, depth: { type: 'number' }, tags: { type: 'array', items: { type: 'string' } }, mode: { type: 'string', enum: ['a', 'b'] } },
		required: ['noteId']
	};

	it('passes what fits and names what does not', () => {
		expect(argumentProblem({ noteId: 'n1', depth: 2, tags: ['x'], mode: 'a' }, schema)).toBeNull();
		expect(argumentProblem({}, schema)).toBe('noteId is required');
		expect(argumentProblem({ noteId: 5 }, schema)).toBe('noteId must be text');
		expect(argumentProblem({ noteId: 'n', tags: ['x', 3] }, schema)).toBe('tags[1] must be text');
		expect(argumentProblem({ noteId: 'n', mode: 'c' }, schema)).toBe('mode must be one of: a, b');
		expect(argumentProblem('text', schema)).toBe('arguments must be an object');
	});
});

describe('what the agent knows before it is asked', () => {
	const data: BriefData = {
		vaultName: 'Work',
		notes: [
			{ id: 'n1', title: 'Falcon plan', folderId: 'f2', updatedAt: 30 },
			{ id: 'n2', title: 'Budget', folderId: 'f1', updatedAt: 20 },
			{ id: 'n3', title: 'Loose thought', updatedAt: 10 }
		],
		folders: [
			{ id: 'f1', name: 'Projects' },
			{ id: 'f2', name: 'Falcon', parentId: 'f1' }
		],
		projects: [{ name: 'Falcon', status: 'active' }, { name: 'Old', status: 'done' }],
		people: [{ name: 'Alice', count: 4 }, { name: 'Bob', count: 9 }],
		tags: [{ name: 'idea', count: 3 }],
		todos: [
			{ text: 'Send the draft', status: 'open', dueDate: '2026-11-25' },
			{ text: 'Later thing', status: 'open', dueDate: '2026-12-24' },
			{ text: 'Finished', status: 'done' }
		],
		openQuestions: 2,
		study: { due: 3, fresh: 5, total: 20 },
		writable: true,
		today: '2026-11-26'
	};

	it('maps the vault: folders with counts, projects, people, recent notes, what is due', () => {
		const text = briefText(vaultBrief(data));
		expect(text).toContain('Vault "Work": 3 notes in 2 folders. Today is 2026-11-26.');
		expect(text).toContain('- Projects/ (2)\n  - Falcon/ (1)\n- (no folder) (1)');
		expect(text).toContain('Projects: Falcon');
		expect(text).not.toContain('Old');
		expect(text).toContain('People mentioned most: Bob, Alice');
		expect(text).toContain('- Falcon plan [n1]\n- Budget [n2]');
		expect(text).toContain('2 open to-dos, 1 due or overdue: Send the draft; 2 open questions; 20 study cards (3 due, 5 new).');
		expect(briefText(vaultBrief({ ...data, writable: false }))).toContain('read-only');
	});

	it('describes the open note: place, headings, links, and how it starts', () => {
		const part = openNoteBrief({ id: 'n1', title: 'Falcon plan', path: ['Projects', 'Falcon'], tags: ['idea'], body: note, linksTo: ['Budget'], linkedFrom: [] });
		expect(part.text).toContain('"Falcon plan" [n1] in Projects / Falcon');
		expect(part.text).toContain('Headings: # Plan, ## Goals, ## Risks');
		expect(part.text).toContain('Links to: Budget');
		expect(part.text).toContain('In full:\n# Plan');
		const long = openNoteBrief({ id: 'n', title: 'Long', path: [], tags: [], body: 'x'.repeat(5000), linksTo: [], linkedFrom: [] });
		expect(long.text).toContain('read_note has the rest');
		expect(long.text.length).toBeLessThan(2000);
	});

	it('stays within its budget, keeping the vault line and the newest part', () => {
		const parts = [...vaultBrief(data), openNoteBrief({ id: 'n1', title: 'T', path: [], tags: [], body: 'short', linksTo: [], linkedFrom: [] })];
		const text = briefText(parts, 300);
		expect(text.length).toBeLessThanOrEqual(300 + parts[parts.length - 1].text.length);
		expect(text).toContain('Vault "Work"');
		expect(text).toContain('looking at the note "T"');
	});
});

describe('the transcript', () => {
	const turn: TranscriptItem[] = [
		userItem('What is in the plan?', 'Vault "Work": 3 notes.'),
		{ kind: 'assistant', text: 'Let me read it.', calls: [{ id: 'c1', name: 'read_note', args: { note: 'n1' } }], native: { provider: 'anthropic', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Let me read it.' }, { type: 'tool_use', id: 'c1', name: 'read_note', input: { note: 'n1' } }] } },
		{ kind: 'results', results: [{ id: 'c1', name: 'read_note', content: '{"text":"# Plan"}' }] },
		{ kind: 'assistant', text: 'It has two goals.', calls: [] }
	];

	it('puts what Kurumi adds in front of what the user wrote, once', () => {
		expect(turn[0]).toEqual({ kind: 'user', text: '<kurumi-context>\nVault "Work": 3 notes.\n</kurumi-context>\n\nWhat is in the plan?' });
		expect(userItem('Hi', '')).toEqual({ kind: 'user', text: 'Hi' });
		expect(userItem('Look', '', ['data:image/png;base64,AAAA']).kind === 'user' && userItem('Look', '', ['data:image/png;base64,AAAA']).images).toEqual(['data:image/png;base64,AAAA']);
	});

	it('speaks OpenAI: tool calls and one message per result', () => {
		expect(toChatMessages('Be brief.', turn)).toEqual([
			{ role: 'system', content: 'Be brief.' },
			{ role: 'user', content: turn[0].kind === 'user' ? turn[0].text : '' },
			{ role: 'assistant', content: 'Let me read it.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"note":"n1"}' } }] },
			{ role: 'tool', tool_call_id: 'c1', content: '{"text":"# Plan"}' },
			{ role: 'assistant', content: 'It has two goals.' }
		]);
	});

	it('speaks Claude: its own turn goes back as it came, another model gets text and calls', () => {
		const same = toMessages(turn, 'claude-opus-5-5');
		expect(same[1]).toEqual({ role: 'assistant', content: (turn[1] as { native: { content: unknown } }).native.content });
		expect(same[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{"text":"# Plan"}' }] });
		const other = toMessages(turn, 'claude-haiku-5-5');
		expect(other[1]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'Let me read it.' }, { type: 'tool_use', id: 'c1', name: 'read_note', input: { note: 'n1' } }] });
		const image = toMessages([userItem('What is this?', '', ['data:image/png;base64,AAAA'])], 'claude-opus-5-5');
		expect(image[0].content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'What is this?' }]);
		const failed = toMessages([{ kind: 'results', results: [{ id: 'c9', name: 'edit_note', content: 'no', isError: true }] }], 'claude-opus-5-5');
		expect(failed[0].content).toEqual([{ type: 'tool_result', tool_use_id: 'c9', content: 'no', is_error: true }]);
	});

	it('leaves a short conversation alone, and shortens old tool results in a long one', () => {
		expect(compact(turn)).toBe(turn);
		const big = 'x'.repeat(5000);
		const long: TranscriptItem[] = [];
		for (let i = 0; i < 10; i++) {
			long.push({ kind: 'user', text: `q${i}` }, { kind: 'assistant', text: '', calls: [{ id: `c${i}`, name: 'read_note', args: {} }], native: { provider: 'anthropic', model: 'm', content: [] } }, { kind: 'results', results: [{ id: `c${i}`, name: 'read_note', content: big }] });
		}
		const small = compact(long, 20_000);
		expect(small.length).toBe(long.length);
		expect(transcriptSize(small)).toBeLessThan(transcriptSize(long) / 2);
		const results = small.filter((i) => i.kind === 'results');
		expect(results[0].kind === 'results' && results[0].results[0].content).toMatch(/^x{400}… \[shortened to save space; call read_note again/);
		expect(results[9].kind === 'results' && results[9].results[0].content).toBe(big);
		// Reasoning blocks don't survive a rewritten history: they go, all of them
		expect(small.some((i) => i.kind === 'assistant' && i.native)).toBe(false);
		expect(small.filter((i) => i.kind === 'user')).toEqual(long.filter((i) => i.kind === 'user'));
	});

	it('is stored without the native copies, and rebuilt from an old conversation', () => {
		expect(withoutNative(turn).some((i) => i.kind === 'assistant' && i.native)).toBe(false);
		expect(withoutNative(turn)[3]).toBe(turn[3]);
		expect(transcriptFromMessages([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: '', toolCalls: [{}] }, { role: 'assistant', content: 'Hello' }])).toEqual([
			{ kind: 'user', text: 'Hi' },
			{ kind: 'assistant', text: 'Hello', calls: [] }
		]);
	});

	it('knows which note is open from the address', () => {
		expect(openNoteIdFrom('#/memory/abc123')).toBe('abc123');
		expect(openNoteIdFrom('#/memory/lf.v1.notes%2Fa.md?x=1')).toBe('lf.v1.notes/a.md');
		expect(openNoteIdFrom('#/study')).toBeNull();
		expect(openNoteIdFrom('')).toBeNull();
	});
});

import { forSpeech, pressEnd } from '../agent/speech';

describe('talking to the agent', () => {
	it('reads a reply as words, not markup', () => {
		const reply = ['## Falcon', '', 'It ships in **March**, see [[Falcon plan|the plan]] and [the budget](https://x.test/b) [1].', '', '- first `thing`', '- [ ] second thing', '', '```js', 'const hidden = 1;', '```', '', '| a | b |', '| - | - |', '', 'More at https://example.com/long/path'].join('\n');
		expect(forSpeech(reply)).toBe('Falcon. It ships in March, see the plan and the budget. first thing. second thing. More at');
	});

	it('keeps plain sentences as they are, and stops a long reply at a sentence', () => {
		expect(forSpeech('Yes. It is done.')).toBe('Yes. It is done.');
		expect(forSpeech('See [[Budget]] and [[Plan#Goals]].')).toBe('See Budget and Plan.');
		const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
		const spoken = forSpeech(long, 300);
		expect(spoken.length).toBeLessThanOrEqual(300);
		expect(spoken.endsWith('here.')).toBe(true);
		expect(forSpeech('')).toBe('');
	});

	it('knows what letting go of the talk button means', () => {
		expect(pressEnd({ heldMs: 1500, movedPx: 4, handsFree: false })).toBe('send');
		expect(pressEnd({ heldMs: 120, movedPx: 2, handsFree: false })).toBe('keep-recording');
		expect(pressEnd({ heldMs: 100, movedPx: 0, handsFree: true })).toBe('send');
		expect(pressEnd({ heldMs: 2000, movedPx: 140, handsFree: false })).toBe('cancel');
	});
});
