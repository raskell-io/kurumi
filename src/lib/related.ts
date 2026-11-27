/**
 * Notes related to a note by what they share, with no model involved:
 * the same people, projects, topics, organisations and tags, and links to
 * the same places. Rare things count for more than common ones (two notes
 * that both mention the one person nobody else mentions are closer than
 * two that share the tag half the vault has).
 */

export interface RelatableNote {
	id: string;
	title?: string;
	bodyMarkdown?: string;
	tags?: string[];
	participants?: string[];
	projects?: string[];
	topics?: string[];
	organizations?: string[];
	deletedAt?: number | null;
	type?: string;
}

const WEIGHT = { projects: 3, participants: 2.5, organizations: 2.5, topics: 2, links: 2, tags: 1.5 } as const;
type Facet = keyof typeof WEIGHT;

function facets(note: RelatableNote, targetsOf: (body: string) => string[]): Record<Facet, Set<string>> {
	const lower = (list: string[] | undefined) => new Set((list ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean));
	return {
		projects: lower(note.projects),
		participants: lower(note.participants),
		organizations: lower(note.organizations),
		topics: lower(note.topics),
		tags: lower(note.tags),
		links: lower(targetsOf(note.bodyMarkdown ?? ''))
	};
}

export interface Related<N> {
	memory: N;
	score: number;
	/** What they have in common, strongest first, for a hint beside the title. */
	shared: string[];
}

export function relatedByStructure<N extends RelatableNote>(
	note: N,
	notes: N[],
	targetsOf: (body: string) => string[],
	options: { limit?: number; exclude?: Set<string> } = {}
): Related<N>[] {
	const others = notes.filter((n) => n.id !== note.id && !n.deletedAt && !options.exclude?.has(n.id));
	const mine = facets(note, targetsOf);
	if (Object.values(mine).every((set) => set.size === 0)) return [];
	const theirs = others.map((n) => ({ note: n, facets: facets(n, targetsOf) }));
	// How many notes have each thing: the rarer, the more it says.
	const seen = new Map<string, number>();
	for (const { facets: f } of theirs) for (const kind of Object.keys(WEIGHT) as Facet[]) for (const value of f[kind]) seen.set(`${kind}:${value}`, (seen.get(`${kind}:${value}`) ?? 0) + 1);
	const total = Math.max(1, others.length);
	const out: Related<N>[] = [];
	for (const { note: other, facets: f } of theirs) {
		const shared: { name: string; score: number }[] = [];
		for (const kind of Object.keys(WEIGHT) as Facet[]) {
			for (const value of mine[kind]) {
				if (!f[kind].has(value)) continue;
				const rarity = Math.log(1 + total / (seen.get(`${kind}:${value}`) ?? 1));
				shared.push({ name: (kind === 'tags' ? '#' : kind === 'participants' ? '@' : '') + value, score: WEIGHT[kind] * rarity });
			}
		}
		if (shared.length === 0) continue;
		shared.sort((a, b) => b.score - a.score);
		out.push({ memory: other, score: shared.reduce((sum, s) => sum + s.score, 0), shared: shared.slice(0, 3).map((s) => s.name) });
	}
	return out.sort((a, b) => b.score - a.score).slice(0, options.limit ?? 5);
}
