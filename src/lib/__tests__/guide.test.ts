import { describe, it, expect } from 'vitest';
import { FIRST_STEPS, completedSteps, guides, type StepFacts } from '../guide';

const note = (over: Partial<StepFacts['notes'][number]> = {}): StepFacts['notes'][number] => ({
	type: 'note',
	bodyMarkdown: '',
	tags: [],
	participants: [],
	deletedAt: null,
	...over
});
const facts = (over: Partial<StepFacts> = {}): StepFacts => ({ notes: [], syncConfigured: false, marked: [], ...over });

describe('first steps', () => {
	it('starts with nothing done', () => {
		expect([...completedSteps(facts())]).toEqual([]);
	});

	it('ticks steps off from what is in the vault', () => {
		expect([...completedSteps(facts({ notes: [note()] }))]).toEqual(['note']);
		expect(completedSteps(facts({ notes: [note({ bodyMarkdown: 'See [[Roadmap|the plan]].' })] })).has('link')).toBe(true);
		expect(completedSteps(facts({ notes: [note({ tags: ['idea'] })] })).has('tag')).toBe(true);
		expect(completedSteps(facts({ notes: [note({ bodyMarkdown: 'Ask @Sam about it' })] })).has('tag')).toBe(true);
		expect(completedSteps(facts({ notes: [note({ type: 'voice-memo' })] })).has('voice')).toBe(true);
		expect(completedSteps(facts({ syncConfigured: true })).has('devices')).toBe(true);
	});

	it('does not mistake ordinary text for a link or a mention', () => {
		const done = completedSteps(facts({ notes: [note({ bodyMarkdown: 'mail me@example.org, a [single] bracket and [[\n]]' })] }));
		expect(done.has('link')).toBe(false);
		expect(done.has('tag')).toBe(false);
	});

	it('ignores notes in the trash', () => {
		expect(completedSteps(facts({ notes: [note({ deletedAt: 1, tags: ['x'] })] })).size).toBe(0);
	});

	it('remembers steps that leave no trace, and only known ones', () => {
		expect([...completedSteps(facts({ marked: ['search', 'nonsense'] }))]).toEqual(['search']);
	});

	it('is complete when every step is done', () => {
		const done = completedSteps(
			facts({
				notes: [note({ type: 'meeting', bodyMarkdown: '[[A]] #x', tags: ['x'] })],
				syncConfigured: true,
				marked: ['search']
			})
		);
		expect(done.size).toBe(FIRST_STEPS.length);
	});
});

describe('guides', () => {
	it('each has steps, a button and a full guide that exists', async () => {
		const { existsSync } = await import('node:fs');
		const list = guides('⌘');
		expect(new Set(list.map((g) => g.id)).size).toBe(list.length);
		for (const guide of list) {
			expect(guide.steps.length).toBeGreaterThan(1);
			expect(guide.actions.length).toBeGreaterThan(0);
			expect(existsSync(`docs/${guide.doc}`), `docs/${guide.doc}`).toBe(true);
		}
	});

	it('names shortcuts the way this keyboard does', () => {
		expect(guides('Ctrl+')[0].steps[0]).toContain('Ctrl+N');
	});
});
