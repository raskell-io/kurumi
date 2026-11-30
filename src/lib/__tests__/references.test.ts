import { describe, it, expect } from 'vitest';
import { filesIn, unwrittenLinks } from '../references';

describe('files in notes', () => {
	const notes = [
		{ id: 'n1', title: 'Report', bodyMarkdown: 'See [report.pdf](blob:abc1) and [report.pdf, p. 3](blob:abc1#page=3).\n\n![chart|320](blob:img1)\n\n![audio:call.m4a](blob:aud1)' },
		{ id: 'n2', title: 'Plan', bodyMarkdown: '[data.csv](blob:csv1) and again ![chart](blob:img1)\n\n```\n[not.pdf](blob:zzz9)\n```' },
		{ id: 'n3', title: 'Standup', bodyMarkdown: '', rawAudioRef: 'rec1' },
		{ id: 'n4', title: 'Gone', bodyMarkdown: '[old.pdf](blob:old1)', deletedAt: 5 }
	];

	it('lists each file once, by kind, with the notes that hold it', () => {
		expect(filesIn(notes).map((f) => [f.kind, f.name, f.ref, f.notes.map((n) => n.title)])).toEqual([
			['pdf', 'report.pdf', 'blob:abc1', ['Report']],
			['file', 'data.csv', 'blob:csv1', ['Plan']],
			['audio', 'call.m4a', 'blob:aud1', ['Report']],
			['audio', 'Standup', 'blob:rec1', ['Standup']],
			['image', 'chart', 'blob:img1', ['Report', 'Plan']]
		]);
	});
});

describe('links to notes not written yet', () => {
	const targets = (body: string) => [...body.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1]);
	const notes = [
		{ id: 'a', title: 'Plan', bodyMarkdown: 'See [[Budget]], [[Risks]] and [[risks]]. ![[photo.png]]' },
		{ id: 'b', title: 'Budget', bodyMarkdown: 'Back to [[Plan]], also [[Risks]] and [[Hiring]].\n```\n[[In code]]\n```' },
		{ id: 'c', title: 'Trashed', bodyMarkdown: '[[Nowhere]]', deletedAt: 1 }
	];
	const exists = (t: string) => notes.some((n) => !n.deletedAt && n.title.toLowerCase() === t.toLowerCase());

	it('finds them, most wanted first, with who links there', () => {
		expect(unwrittenLinks(notes, targets, exists).map((l) => [l.target, l.notes.map((n) => n.title)])).toEqual([
			['Risks', ['Plan', 'Budget']],
			['Hiring', ['Budget']]
		]);
	});
});

import { relatedByStructure, type RelatableNote } from '../related';

describe('related notes, without a model', () => {
	const targets = (body: string) => [...body.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1]);
	const notes: RelatableNote[] = [
		{ id: 'plan', title: 'Falcon plan', projects: ['Falcon'], tags: ['work'], participants: ['Ana'], bodyMarkdown: 'See [[Budget]].' },
		{ id: 'kick', title: 'Kickoff', projects: ['falcon'], tags: ['work'], participants: ['Ana'], bodyMarkdown: '' },
		{ id: 'cost', title: 'Costs', tags: ['work'], bodyMarkdown: 'Numbers in [[Budget]].' },
		{ id: 'misc', title: 'Groceries', tags: ['work'], bodyMarkdown: '' },
		{ id: 'home', title: 'Garden', tags: ['home'], bodyMarkdown: '' },
		{ id: 'gone', title: 'Old', projects: ['Falcon'], deletedAt: 1 }
	];

	it('ranks by what is shared, rare things first, and says what', () => {
		const related = relatedByStructure(notes[0], notes, targets);
		expect(related.map((r) => r.memory.id)).toEqual(['kick', 'cost', 'misc']);
		expect(related[0].shared).toEqual(['falcon', '@ana', '#work']);
		expect(related[1].shared[0]).toBe('budget');
		expect(related[0].score).toBeGreaterThan(related[1].score);
	});

	it('leaves out what is excluded, and has nothing to say about a bare note', () => {
		expect(relatedByStructure(notes[0], notes, targets, { exclude: new Set(['kick']) }).map((r) => r.memory.id)).toEqual(['cost', 'misc']);
		expect(relatedByStructure({ id: 'x', bodyMarkdown: 'plain' }, notes, targets)).toEqual([]);
		expect(relatedByStructure(notes[0], notes, targets, { limit: 1 })).toHaveLength(1);
	});
});

import { tagName, withTag } from '$lib/db/store';

describe('a tag for several notes', () => {
	it('is written the way tags are: lower case, no spaces, starting with a letter', () => {
		expect(tagName('#Later Reading')).toBe('later-reading');
		expect(tagName('  ##falcon ')).toBe('falcon');
		expect(tagName('2026 goals!')).toBe('goals');
		expect(tagName('#')).toBeNull();
		expect(tagName('123')).toBeNull();
	});

	it('joins a last line of tags, else gets a line of its own', () => {
		expect(withTag('Some text.\n', 'later')).toBe('Some text.\n\n#later\n');
		expect(withTag('Some text.\n\n#falcon #launch\n\n', 'later')).toBe('Some text.\n\n#falcon #launch #later\n');
		expect(withTag('Ends in a sentence with #falcon in it.', 'later')).toBe('Ends in a sentence with #falcon in it.\n\n#later\n');
		expect(withTag('', 'later')).toBe('#later\n');
	});
});
