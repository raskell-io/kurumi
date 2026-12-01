/**
 * Reading relations out of a text with a language model: the request
 * and the reading of its answer. What comes back is never a fact: the
 * store keeps each as a proposal the person confirms (see model.ts).
 */

import { ENTITY_TYPES, STORED_KINDS, isKnownKind, kindFits, type EntityType } from './model.ts';

export interface ExtractedRelation {
	fromType: EntityType;
	from: string;
	kind: string;
	toType: EntityType;
	to: string;
	/** The relation in a few words, for kind `other`. */
	label?: string;
}

/** The most relations taken from one text: a long meeting names many people, few of them relate in a way worth recording. */
export const MAX_RELATIONS = 8;

const NAMED: EntityType[] = ['person', 'organization', 'project', 'topic'];

/** What the model is told. In English whatever the text's language: the kinds are identifiers. */
export const RELATIONS_PROMPT = [
	'You read a note or a transcript and list how the people, organizations, projects and topics named in it relate to each other.',
	'List only what the text states outright ("Dana is the CTO of Acme", "Sam reports to Dana", "Acme is our customer").',
	'Do NOT infer a relation from two names appearing together, from someone attending a meeting, or from your own knowledge.',
	'Use names exactly as written, the full name when the text gives one. Leave out the author ("I", "we", "our team") unless named.',
	'',
	'Each relation reads from `from` to `to`. `kind` is one of:',
	...STORED_KINDS.filter((k) => k.kind !== 'other').map((k) => `- ${k.kind}: "${k.out}" (${k.from.length ? k.from.join(' or ') : 'anything'} to ${k.to.length ? k.to.join(' or ') : 'anything'})`),
	'- other: anything else worth keeping, with `label` saying it in two to four words',
	'',
	'Respond with strict JSON of shape:',
	'{"relations": [{"from": string, "from_type": "person" | "organization" | "project" | "topic",',
	'                "kind": string, "to": string, "to_type": "person" | "organization" | "project" | "topic",',
	'                "label": string | null}]}',
	`At most ${MAX_RELATIONS}, the most certain first. If the text states none, return {"relations": []}.`
].join('\n');

/** The relations in a model's answer that can be used: known types, a kind that fits them, two different names. */
export function readRelations(answer: unknown): ExtractedRelation[] {
	let parsed = answer;
	if (typeof answer === 'string') {
		try {
			parsed = JSON.parse(answer);
		} catch {
			return [];
		}
	}
	const list = (parsed as { relations?: unknown } | null)?.relations;
	if (!Array.isArray(list)) return [];
	const out: ExtractedRelation[] = [];
	const seen = new Set<string>();
	for (const raw of list) {
		if (!raw || typeof raw !== 'object') continue;
		const item = raw as Record<string, unknown>;
		const text = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/^@/, '') : '');
		const from = text(item.from);
		const to = text(item.to);
		const fromType = text(item.from_type) as EntityType;
		const toType = text(item.to_type) as EntityType;
		if (!from || !to || !ENTITY_TYPES.includes(fromType) || !ENTITY_TYPES.includes(toType) || !NAMED.includes(fromType) || !NAMED.includes(toType)) continue;
		if (fromType === toType && from.toLowerCase() === to.toLowerCase()) continue;
		const given = text(item.kind);
		const known = isKnownKind(given) && given !== 'other';
		const label = text(item.label) || (known || given === 'other' ? '' : given);
		// A kind that doesn't run between these types is kept in its own words, not dropped: the model saw something.
		const kind = known && kindFits(given, fromType, toType) ? given : 'other';
		const word = kind === 'other' ? label || (known ? given.replace(/-/g, ' ') : '') : '';
		if (kind === 'other' && !word) continue;
		const once = [kind, word, fromType, from, toType, to].join('|').toLowerCase();
		if (seen.has(once)) continue;
		seen.add(once);
		out.push({ fromType, from, kind, toType, to, ...(word ? { label: word.slice(0, 60) } : {}) });
		if (out.length >= MAX_RELATIONS) break;
	}
	return out;
}
