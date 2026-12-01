import { describe, expect, it } from 'vitest';
import { buildGraph, emptyInput, findNode, linksOf, mentionsIn, neighbourhood, nodeKey, type GraphInput } from '$lib/graph/build';
import { KINDS, choicesFor, kindFits, type Relation } from '$lib/graph/model';
import { contextPack } from '$lib/graph/pack';

const relation = (id: string, from: [Relation['from']['type'], string], kind: string, to: [Relation['to']['type'], string], extra: Partial<Relation> = {}): Relation => ({
	id,
	from: { type: from[0], id: from[1] },
	to: { type: to[0], id: to[1] },
	kind,
	source: 'user',
	status: 'confirmed',
	vaultId: 'v',
	createdAt: 1,
	updatedAt: 1,
	...extra
});

function vault(): GraphInput {
	return {
		...emptyInput(),
		people: [
			{ id: 'p1', name: 'Dana Reyes', title: 'CTO', company: 'Example Co', email: 'dana@example.com' },
			{ id: 'p2', name: 'Ada Park', title: 'CEO' }
		],
		entities: [{ id: 'e1', type: 'organization', name: 'Acme', description: 'Our largest customer.\nSince 2024.', website: 'https://acme.example', vaultId: 'v', createdAt: 1, updatedAt: 1 }],
		projects: [{ id: 'pr1', name: 'Launch', status: 'active', owner: 'Dana Reyes', dueDate: '2026-12-20', description: 'Ship it.' }],
		notes: [
			{ id: 'n1', title: 'Kickoff', bodyMarkdown: 'Met @Dana Reyes and @Sam about [[Roadmap]].\n\nDana wants the launch in December.', projects: ['Launch', 'Not a project'], organizations: ['Acme'], topics: ['Pricing'], updatedAt: Date.UTC(2026, 10, 20) },
			{ id: 'n2', title: 'Roadmap', bodyMarkdown: 'Plan. `@nobody` and me@example.com are not mentions.', updatedAt: Date.UTC(2026, 10, 10) },
			{ id: 'n3', title: 'Gone', bodyMarkdown: '@Dana Reyes', deletedAt: 5 }
		],
		decisions: [{ id: 'd1', text: 'Launch in December', rationale: 'Before the fair', decidedOn: '2026-11-20', decidedBy: ['Ada Park'], memoryId: 'n1', projectId: 'pr1' }],
		questions: [{ id: 'q1', text: 'Who signs the contract?', status: 'open', assignee: 'Dana Reyes', memoryId: 'n1', projectId: 'pr1' }],
		meetings: [{ id: 'm1', name: 'Weekly', people: ['Dana Reyes', 'Ada Park'], cadence: 'weekly', projectId: 'pr1' }],
		actionItems: [
			{ id: 'a1', text: 'Send the plan', status: 'open', assignee: 'Dana Reyes', dueDate: '2026-11-01', projectId: 'pr1', memoryObjectId: 'n1' },
			{ id: 'a2', text: 'Done thing', status: 'done', assignee: 'Dana Reyes', projectId: 'pr1' }
		],
		relations: [
			relation('r1', ['person', 'p1'], 'reports-to', ['person', 'p2']),
			relation('r2', ['organization', 'e1'], 'customer-of', ['person', 'p2'], { source: 'agent', by: 'Claude Code', status: 'proposed' }),
			relation('r3', ['organization', 'e1'], 'other', ['project', 'pr1'], { label: 'pilot customer' }),
			relation('r4', ['person', 'p1'], 'knows', ['person', 'missing'])
		]
	};
}

describe('the vault as a graph', () => {
	it('reads stored relations and what notes and records say into one graph', () => {
		const graph = buildGraph(vault());
		const dana = findNode(graph, 'person', 'dana reyes')!;
		expect(dana.id).toBe('p1');
		const read = linksOf(graph, dana.key).map((l) => `${l.wording} ${l.other.type}:${l.other.name}`).sort();
		expect(read).toEqual([
			'Asked question:Who signs the contract?',
			'Attends meeting:Weekly',
			'Mentioned in note:Kickoff',
			'Reports to person:Ada Park',
			'Responsible for project:Launch',
			'Works at organization:Example Co'
		]);
		// A name that only appears in a note is a thing too, without a record
		expect(findNode(graph, 'person', 'Sam')).toMatchObject({ id: null, name: 'Sam' });
		expect(findNode(graph, 'topic', 'pricing')).toMatchObject({ id: null });
		// The note of a project that doesn't exist, the deleted note, code and email addresses: nothing
		expect(graph.nodes.has(nodeKey('project', 'Not a project'))).toBe(false);
		expect(graph.nodes.has(nodeKey('note', 'n3'))).toBe(false);
		expect(findNode(graph, 'person', 'nobody')).toBeNull();
		expect(findNode(graph, 'person', 'example')).toBeNull();
		// A relation whose other end is gone waits, unseen
		expect(graph.edges.some((e) => e.relationId === 'r4')).toBe(false);
	});

	it('keeps proposals apart from facts, and a custom word as it was written', () => {
		const graph = buildGraph(vault());
		const acme = findNode(graph, 'organization', 'Acme')!;
		expect(linksOf(graph, acme.key).map((l) => l.wording).sort()).toEqual(['Notes', 'pilot customer']);
		const all = linksOf(graph, acme.key, { proposed: true });
		expect(all.find((l) => l.edge.status === 'proposed')).toMatchObject({ wording: 'Customer of', outward: true, edge: { by: 'Claude Code', source: 'agent' } });
		expect(linksOf(graph, acme.key, { stored: true })).toHaveLength(1);
		expect(buildGraph(vault(), { derived: false }).edges).toHaveLength(3);
	});

	it('walks outward from a thing, not on through notes', () => {
		const graph = buildGraph(vault());
		const near = neighbourhood(graph, nodeKey('person', 'Ada Park'), 1).nodes.map((n) => n.name).sort();
		expect(near).toEqual(['Ada Park', 'Dana Reyes', 'Launch in December', 'Weekly']);
		const two = neighbourhood(graph, nodeKey('person', 'Sam'), 2).nodes.map((n) => n.name);
		expect(two).toEqual(['Sam', 'Kickoff']);
		expect(neighbourhood(graph, nodeKey('person', 'Sam'), 2, { throughNotes: true }).nodes.length).toBeGreaterThan(5);
		expect(neighbourhood(graph, 'person:nobody')).toEqual({ nodes: [], edges: [] });
	});

	it('finds @names, whole when known', () => {
		expect(mentionsIn('@Dana Reyes said, and @Dana too. @sam.', ['Dana Reyes', 'Dana'])).toEqual(['Dana Reyes', 'Dana', 'sam']);
		expect(mentionsIn('```\n@code\n```\nmail me@x.org', [])).toEqual([]);
	});

	it('offers each kind from the ends it fits', () => {
		const person = choicesFor('person').map((c) => c.label);
		expect(person.slice(0, 4)).toEqual(['Reports to', 'Manages', 'Dotted line to', 'Dotted-line manager of']);
		expect(person).toContain('Works at');
		expect(person).not.toContain('Employs');
		expect(choicesFor('organization').map((c) => c.label)).toEqual(expect.arrayContaining(['Employs', 'Customer of', 'Has as customer', 'Part of', 'Includes', 'Other']));
		expect(choicesFor('organization').map((c) => c.label)).not.toContain('Reports to');
		expect(kindFits('reports-to', 'person', 'person')).toBe(true);
		expect(kindFits('reports-to', 'person', 'project')).toBe(false);
		expect(kindFits('related-to', 'note', 'decision')).toBe(true);
		expect(new Set(KINDS.map((k) => k.kind)).size).toBe(KINDS.length);
	});
});

describe('context pack', () => {
	it('says what is known about a project, with its sources', () => {
		const input = vault();
		const pack = contextPack(buildGraph(input), input, 'project', 'launch', { today: '2026-12-01' });
		expect(pack.found).toBe(true);
		expect(pack.markdown).toContain('# Launch\n\nProject · active');
		expect(pack.markdown).toContain('- Owner: Dana Reyes');
		expect(pack.markdown).toContain('- In the hands of: Dana Reyes (person), CTO · Example Co');
		expect(pack.markdown).toContain('- pilot customer: Acme (organisation)');
		expect(pack.markdown).toContain('- Send the plan (due 2026-11-01, overdue) · Dana Reyes [n1]');
		expect(pack.markdown).not.toContain('Done thing');
		expect(pack.markdown).toContain('- 2026-11-20: Launch in December Why: Before the fair [n1]');
		expect(pack.markdown).toContain('- Who signs the contract? (for Dana Reyes) [n1]');
		expect(pack.markdown).toContain('### Kickoff [n1]');
		expect(pack.markdown).toContain('- [n1] Kickoff, 2026-11-20 (note n1)');
		expect(pack.sources).toEqual([{ n: 1, id: 'n1', title: 'Kickoff', date: '2026-11-20' }]);
	});

	it('quotes the part of a note that names the person, and marks proposals as such', () => {
		const input = vault();
		const graph = buildGraph(input);
		const dana = contextPack(graph, input, 'person', 'Dana Reyes', { today: '2026-12-01' }).markdown;
		expect(dana).toContain('- Email: dana@example.com');
		expect(dana).toContain('- Reports to: Ada Park, CEO');
		expect(dana).toContain('## Open to-dos assigned to them');
		expect(dana).toContain('Met @Dana Reyes and @Sam about [[Roadmap]].');
		const ada = contextPack(graph, input, 'person', 'Ada Park').markdown;
		expect(ada).toContain('## Proposed, not confirmed\n\n- Has as customer: Acme (organisation) (proposed by Claude Code)');
		expect(ada).not.toMatch(/## Connections[\s\S]*Has as customer[\s\S]*## Proposed/);
		expect(contextPack(graph, input, 'person', 'Nobody')).toMatchObject({ found: false, sources: [] });
	});
});

describe('relations a model reads out of a text', () => {
	it('keeps what can be used and puts the rest in its own words', async () => {
		const { RELATIONS_PROMPT, readRelations, MAX_RELATIONS } = await import('$lib/graph/extract');
		expect(RELATIONS_PROMPT).toContain('- works-at: "Works at" (person to organization)');
		expect(RELATIONS_PROMPT).toContain('Do NOT infer');
		const read = readRelations(
			JSON.stringify({
				relations: [
					{ from: '@Dana Reyes', from_type: 'person', kind: 'works-at', to: 'Acme', to_type: 'organization', label: null },
					{ from: 'Dana Reyes', from_type: 'person', kind: 'works-at', to: 'acme', to_type: 'organization' },
					{ from: 'Acme', from_type: 'organization', kind: 'reports-to', to: 'Dana Reyes', to_type: 'person' },
					{ from: 'Sam', from_type: 'person', kind: 'sponsors', to: 'Launch', to_type: 'project' },
					{ from: 'Sam', from_type: 'person', kind: 'other', to: 'Launch', to_type: 'project', label: null },
					{ from: 'Sam', from_type: 'person', kind: 'knows', to: 'sam', to_type: 'person' },
					{ from: 'Sam', from_type: 'starship', kind: 'knows', to: 'Ada', to_type: 'person' },
					{ from: 'Kickoff', from_type: 'note', kind: 'related-to', to: 'Ada', to_type: 'person' },
					{ from: '', from_type: 'person', kind: 'knows', to: 'Ada', to_type: 'person' },
					'nonsense'
				]
			})
		);
		expect(read).toEqual([
			{ fromType: 'person', from: 'Dana Reyes', kind: 'works-at', toType: 'organization', to: 'Acme' },
			{ fromType: 'organization', from: 'Acme', kind: 'other', toType: 'person', to: 'Dana Reyes', label: 'reports to' },
			{ fromType: 'person', from: 'Sam', kind: 'other', toType: 'project', to: 'Launch', label: 'sponsors' }
		]);
		expect(readRelations('not json')).toEqual([]);
		expect(readRelations({ relations: 'no' })).toEqual([]);
		const many = { relations: Array.from({ length: 20 }, (_, i) => ({ from: `P${i}`, from_type: 'person', kind: 'knows', to: 'Ada', to_type: 'person' })) };
		expect(readRelations(many)).toHaveLength(MAX_RELATIONS);
	});
});
