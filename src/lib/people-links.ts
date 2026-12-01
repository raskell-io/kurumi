/**
 * The people side of the graph ($lib/graph): the org chart that the
 * "reports to" relations make, the line of managers above someone, and
 * the people who turn up in the same notes. Pure, for tests.
 */

import type { Person, Relation } from '$lib/db/types';

export interface Edge {
	from: Person;
	to: Person;
	kind: string;
	label: string;
}

/** Every confirmed relation between two people who both exist. */
export function edges(people: Person[], relations: Relation[]): Edge[] {
	const byId = new Map(people.map((p) => [p.id, p]));
	const out: Edge[] = [];
	for (const r of relations) {
		if (r.status !== 'confirmed' || r.from.type !== 'person' || r.to.type !== 'person') continue;
		const from = byId.get(r.from.id);
		const to = byId.get(r.to.id);
		if (from && to && from.id !== to.id) out.push({ from, to, kind: r.kind, label: r.label ?? '' });
	}
	return out;
}

/** Who someone reports to (the solid line), if anyone. */
export function managerOf(personId: string, people: Person[], relations: Relation[]): Person | null {
	return edges(people, relations).find((e) => e.kind === 'reports-to' && e.from.id === personId)?.to ?? null;
}

/** The line of managers above someone, nearest first. Stops if the line comes back on itself. */
export function chainAbove(personId: string, people: Person[], relations: Relation[]): Person[] {
	const all = edges(people, relations).filter((e) => e.kind === 'reports-to');
	const chain: Person[] = [];
	const seen = new Set([personId]);
	for (let boss = all.find((e) => e.from.id === personId)?.to; boss && !seen.has(boss.id); boss = all.find((e) => e.from.id === boss!.id)?.to) {
		seen.add(boss.id);
		chain.push(boss);
	}
	return chain;
}

/** Whether making `fromId` report to `toId` would close a circle (A reports to B reports to A). */
export function wouldLoop(fromId: string, toId: string, people: Person[], relations: Relation[]): boolean {
	return fromId === toId || chainAbove(toId, people, relations).some((p) => p.id === fromId);
}

export interface OrgNode {
	person: Person;
	reports: OrgNode[];
	/** Everyone below, at any depth. */
	size: number;
}

export interface OrgChart {
	/** The people at the top of a reporting line, largest organisation first. */
	roots: OrgNode[];
	/** People in no reporting line at all. */
	unplaced: Person[];
}

/** The reporting lines as trees. A circle in the data (two devices, two edits) is cut where it closes. */
export function orgChart(people: Person[], relations: Relation[]): OrgChart {
	const reportsOf = new Map<string, Person[]>();
	const hasManager = new Set<string>();
	for (const edge of edges(people, relations)) {
		if (edge.kind !== 'reports-to' || hasManager.has(edge.from.id)) continue;
		hasManager.add(edge.from.id);
		reportsOf.set(edge.to.id, [...(reportsOf.get(edge.to.id) ?? []), edge.from]);
	}
	const placed = new Set<string>();
	const build = (person: Person): OrgNode => {
		placed.add(person.id);
		const reports = (reportsOf.get(person.id) ?? [])
			.filter((p) => !placed.has(p.id))
			.sort((a, b) => a.name.localeCompare(b.name))
			.map(build);
		return { person, reports, size: reports.reduce((sum, r) => sum + 1 + r.size, 0) };
	};
	const roots = people
		.filter((p) => !hasManager.has(p.id) && reportsOf.has(p.id))
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(build);
	// A circle has no top: start it at whoever comes first by name.
	for (const person of [...people].sort((a, b) => a.name.localeCompare(b.name))) {
		if (!placed.has(person.id) && reportsOf.has(person.id)) roots.push(build(person));
	}
	return { roots: roots.sort((a, b) => b.size - a.size), unplaced: people.filter((p) => !placed.has(p.id)).sort((a, b) => a.name.localeCompare(b.name)) };
}

/**
 * People who turn up in the same notes, as pairs with how many notes
 * they share: the connections nobody wrote down. `mentions`: for each
 * person (by lower-cased name), the ids of the notes that mention them.
 */
export function togetherIn(mentions: Map<string, Set<string>>, atLeast = 2): { a: string; b: string; notes: number }[] {
	const names = [...mentions.keys()];
	const out: { a: string; b: string; notes: number }[] = [];
	for (let i = 0; i < names.length; i++) {
		for (let j = i + 1; j < names.length; j++) {
			const [small, large] = mentions.get(names[i])!.size < mentions.get(names[j])!.size ? [names[i], names[j]] : [names[j], names[i]];
			let shared = 0;
			for (const id of mentions.get(small)!) if (mentions.get(large)!.has(id)) shared++;
			if (shared >= atLeast) out.push({ a: names[i], b: names[j], notes: shared });
		}
	}
	return out.sort((x, y) => y.notes - x.notes);
}
