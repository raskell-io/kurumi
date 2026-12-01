/**
 * The current vault as a graph ($lib/graph): its things and how they
 * relate, rebuilt when the vault changes. Built only while something is
 * looking (a person's page, the chart), and a note is parsed again only
 * when its text is another.
 */

import { derived, type Readable } from 'svelte/store';
import { actionItems, decisions, entities, extractPeople, extractWikilinks, meetingSeries, memoryObjects, people, projects, questions, relations, vaultLinkResolver } from '$lib/db';
import type { MemoryObject } from '$lib/db/types';
import { buildGraph, type Graph, type GraphInput, type NoteLike } from '$lib/graph/build';

const parsed = new Map<string, { body: string; people: string[]; targets: string[] }>();

function noteLike(note: MemoryObject, resolve: (target: string) => string | undefined): NoteLike {
	const body = note.bodyMarkdown ?? '';
	let known = parsed.get(note.id);
	if (!known || known.body !== body) parsed.set(note.id, (known = { body, people: extractPeople(body), targets: extractWikilinks(body) }));
	return {
		id: note.id,
		title: note.title,
		bodyMarkdown: body,
		type: note.type,
		participants: note.participants,
		projects: note.projects,
		topics: note.topics,
		organizations: note.organizations,
		seriesId: (note as { seriesId?: string | null }).seriesId ?? null,
		updatedAt: note.updatedAt,
		createdAt: note.createdAt,
		people: known.people,
		links: known.targets.map(resolve).filter((id): id is string => !!id)
	};
}

export interface VaultGraph {
	graph: Graph;
	input: GraphInput;
}

export const vaultGraph: Readable<VaultGraph> = derived(
	[memoryObjects, people, entities, projects, decisions, questions, meetingSeries, actionItems, relations],
	([$notes, $people, $entities, $projects, $decisions, $questions, $meetings, $todos, $relations]) => {
		const links = vaultLinkResolver($notes);
		const resolve = (target: string) => links.resolve(target)?.id;
		const input: GraphInput = {
			notes: $notes.map((n) => noteLike(n, resolve)),
			people: $people,
			entities: $entities,
			projects: $projects,
			decisions: $decisions,
			questions: $questions,
			meetings: $meetings,
			actionItems: $todos,
			relations: $relations
		};
		return { graph: buildGraph(input), input };
	}
);
