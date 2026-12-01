import { describe, expect, it } from 'vitest';
import type { Person, Relation } from '$lib/db/types';
import { chainAbove, edges, managerOf, orgChart, togetherIn, wouldLoop } from '$lib/people-links';

const person = (id: string): Person => ({ id, name: id, vaultId: 'v', created: 1, modified: 1 });
let n = 0;
const rel = (from: string, to: string, kind = 'reports-to', extra: Partial<Relation> = {}): Relation => ({
	id: `r${++n}`,
	from: { type: 'person', id: from },
	to: { type: 'person', id: to },
	kind,
	source: 'user',
	status: 'confirmed',
	vaultId: 'v',
	createdAt: 1,
	updatedAt: 1,
	...extra
});

describe('the people side of the graph', () => {
	const staff = ['Ada', 'Ben', 'Cleo', 'Dev', 'Eve', 'Finn'].map(person);
	const relations = [
		rel('Ben', 'Ada'),
		rel('Cleo', 'Ada'),
		rel('Cleo', 'Ben', 'dotted-line'),
		rel('Cleo', 'Gone', 'knows'),
		rel('Dev', 'Ben'),
		rel('Dev', 'Cleo', 'works-with'),
		rel('Eve', 'Dev', 'mentors'),
		rel('Finn', 'Ada', 'reports-to', { status: 'proposed' }),
		{ ...rel('Eve', 'Ada', 'works-at'), to: { type: 'organization' as const, id: 'Ada' } }
	];

	it('reads the confirmed relations between people who exist', () => {
		expect(edges(staff, relations).map((e) => `${e.from.name} ${e.kind} ${e.to.name}`)).toEqual(['Ben reports-to Ada', 'Cleo reports-to Ada', 'Cleo dotted-line Ben', 'Dev reports-to Ben', 'Dev works-with Cleo', 'Eve mentors Dev']);
	});

	it('knows the line above someone and refuses a circle', () => {
		expect(managerOf('Dev', staff, relations)?.name).toBe('Ben');
		expect(chainAbove('Dev', staff, relations).map((p) => p.name)).toEqual(['Ben', 'Ada']);
		expect(wouldLoop('Ada', 'Dev', staff, relations)).toBe(true);
		expect(wouldLoop('Finn', 'Dev', staff, relations)).toBe(false);
		expect(wouldLoop('Ada', 'Ada', staff, relations)).toBe(true);
	});

	it('builds the org chart, largest organisation first', () => {
		const chart = orgChart([...staff, person('Gus'), person('Hal')], [...relations, rel('Hal', 'Gus')]);
		expect(chart.roots.map((r) => [r.person.name, r.size])).toEqual([
			['Ada', 3],
			['Gus', 1]
		]);
		expect(chart.roots[0].reports.map((r) => r.person.name)).toEqual(['Ben', 'Cleo']);
		expect(chart.roots[0].reports[0].reports.map((r) => r.person.name)).toEqual(['Dev']);
		// A proposed line places nobody
		expect(chart.unplaced.map((p) => p.name)).toEqual(['Eve', 'Finn']);
	});

	it('cuts a circle instead of going round it', () => {
		const circle = ['A', 'B', 'C'].map(person);
		const round = [rel('A', 'B'), rel('B', 'C'), rel('C', 'A')];
		expect(chainAbove('A', circle, round).map((p) => p.name)).toEqual(['B', 'C']);
		const chart = orgChart(circle, round);
		expect(chart.roots).toHaveLength(1);
		expect(chart.roots[0].size).toBe(2);
		expect(chart.unplaced).toEqual([]);
	});

	it('finds people who turn up in the same notes', () => {
		const mentions = new Map([
			['ada', new Set(['n1', 'n2', 'n3'])],
			['ben', new Set(['n1', 'n2'])],
			['cleo', new Set(['n3'])],
			['dev', new Set(['n2', 'n3', 'n1'])]
		]);
		expect(togetherIn(mentions)).toEqual([
			{ a: 'ada', b: 'dev', notes: 3 },
			{ a: 'ada', b: 'ben', notes: 2 },
			{ a: 'ben', b: 'dev', notes: 2 }
		]);
		expect(togetherIn(mentions, 4)).toEqual([]);
	});
});
