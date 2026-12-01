/**
 * What References lists that isn't a name on a note: the files notes
 * hold, and the links that lead nowhere yet. Pure: notes in, lists out.
 */

export interface RefNote {
	id: string;
	title?: string;
	bodyMarkdown?: string;
	rawAudioRef?: string | null;
	deletedAt?: number | null;
}

export type FileKind = 'image' | 'audio' | 'pdf' | 'file';

export interface FileRef {
	/** `blob:<id>`. */
	ref: string;
	name: string;
	kind: FileKind;
	/** The notes it is in. */
	notes: { id: string; title: string }[];
}

const FILE = /(!?)\[([^\]]*)\]\((blob:[0-9A-Za-z]+)(?:#[^)\s]*)?\)/g;
const FENCE = /```[\s\S]*?(?:```|$)/g;

function kindOf(embedded: boolean, label: string): FileKind {
	if (/^audio:/i.test(label)) return 'audio';
	if (/\.pdf$/i.test(label.split(',')[0].trim())) return 'pdf';
	if (/\.(mp3|m4a|wav|ogg|webm|aac|flac)$/i.test(label)) return 'audio';
	return embedded ? 'image' : 'file';
}

/** Every stored file the notes link or show, once each, with the notes that use it. */
export function filesIn(notes: RefNote[]): FileRef[] {
	const byRef = new Map<string, FileRef>();
	const add = (ref: string, name: string, kind: FileKind, note: RefNote) => {
		let file = byRef.get(ref);
		if (!file) byRef.set(ref, (file = { ref, name, kind, notes: [] }));
		if (!file.notes.some((n) => n.id === note.id)) file.notes.push({ id: note.id, title: note.title || '' });
	};
	for (const note of notes) {
		if (note.deletedAt) continue;
		if (note.rawAudioRef) add(note.rawAudioRef.startsWith('blob:') ? note.rawAudioRef : `blob:${note.rawAudioRef}`, note.title || '', 'audio', note);
		const body = (note.bodyMarkdown ?? '').replace(FENCE, '');
		for (const match of body.matchAll(FILE)) {
			const embedded = match[1] === '!';
			// The label without what isn't its name: "audio:", a width ("photo|320"), a page ("report.pdf, p. 3").
			const label = match[2];
			const name = label.replace(/^audio:/i, '').replace(/\|\d+(x\d+)?$/, '').replace(/,\s*p\.\s*\d+$/i, '').trim();
			add(match[3], name, kindOf(embedded, label.replace(/,\s*p\.\s*\d+$/i, '')), note);
		}
	}
	const order: FileKind[] = ['pdf', 'file', 'audio', 'image'];
	return [...byRef.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name));
}

export interface UnwrittenLink {
	/** What the link names. */
	target: string;
	/** The notes that link to it. */
	notes: { id: string; title: string }[];
}

/**
 * `[[links]]` to notes that don't exist yet: what was meant to be
 * written. `targetsOf` reads a note's link targets, `exists` says whether
 * one leads somewhere (both come from the store, which knows the vault's
 * rules for resolving links).
 */
export function unwrittenLinks(notes: RefNote[], targetsOf: (body: string) => string[], exists: (target: string) => boolean): UnwrittenLink[] {
	const byTarget = new Map<string, UnwrittenLink>();
	for (const note of notes) {
		if (note.deletedAt) continue;
		for (const raw of targetsOf((note.bodyMarkdown ?? '').replace(FENCE, ''))) {
			const target = raw.trim();
			// An embedded file (`![[photo.png]]`) is not a note someone meant to write.
			if (!target || /\.(png|jpe?g|gif|webp|svg|pdf|mp3|m4a|wav|webm|mp4|mov|canvas)$/i.test(target) || exists(target)) continue;
			const key = target.toLowerCase();
			let link = byTarget.get(key);
			if (!link) byTarget.set(key, (link = { target, notes: [] }));
			if (!link.notes.some((n) => n.id === note.id)) link.notes.push({ id: note.id, title: note.title || '' });
		}
	}
	return [...byTarget.values()].sort((a, b) => b.notes.length - a.notes.length || a.target.localeCompare(b.target));
}

// ------------------------------------------------------------ finding one in a long list

/** Lower-cased, accents removed: "Müller" is found by "muller". */
const fold = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Whether every word typed is somewhere in what is known of the thing (its name, and whatever else is given). */
export function matchesText(query: string, ...fields: (string | null | undefined)[]): boolean {
	const words = fold(query).split(/\s+/).filter(Boolean);
	if (words.length === 0) return true;
	const hay = fold(fields.filter(Boolean).join(' \n '));
	return words.every((word) => hay.includes(word));
}

export interface ListedPerson {
	name: string;
	/** Notes that mention them. */
	count: number;
	/** Their profile, if they have one. */
	person: { company?: string; title?: string; email?: string } | null;
}

export interface PeopleFilter {
	text: string;
	/** A company's name; '' for everyone, `NO_COMPANY` for those without one. */
	company: string;
	/** `saved`: with a profile. `mentioned`: only named in notes. */
	kind: 'all' | 'saved' | 'mentioned';
	/** Their place in the reporting lines; ignored when no `placed` set is given. */
	chart: 'all' | 'placed' | 'unplaced';
	sort: 'notes' | 'name';
}

export const NO_COMPANY = '\u0000none';
export const NO_FILTER: PeopleFilter = { text: '', company: '', kind: 'all', chart: 'all', sort: 'notes' };

/** The companies people are with, the ones with the most people first. */
export function companiesOf(people: ListedPerson[]): { name: string; people: number }[] {
	const counts = new Map<string, { name: string; people: number }>();
	for (const p of people) {
		const company = p.person?.company?.trim();
		if (!company) continue;
		const found = counts.get(fold(company)) ?? { name: company, people: 0 };
		found.people++;
		counts.set(fold(company), found);
	}
	return [...counts.values()].sort((a, b) => b.people - a.people || a.name.localeCompare(b.name));
}

/** The people that fit: the text in their name, role, company or email, and the facets chosen. `placed`: names (lower case) of people in a reporting line. */
export function filterPeople<T extends ListedPerson>(people: T[], filter: PeopleFilter, placed?: Set<string>): T[] {
	const company = filter.company && filter.company !== NO_COMPANY ? fold(filter.company) : '';
	const out = people.filter((p) => {
		if (!matchesText(filter.text, p.name, p.person?.title, p.person?.company, p.person?.email)) return false;
		if (filter.kind === 'saved' && !p.person) return false;
		if (filter.kind === 'mentioned' && p.person) return false;
		const theirs = p.person?.company?.trim() ?? '';
		if (filter.company === NO_COMPANY ? !!theirs : company && fold(theirs) !== company) return false;
		if (placed && filter.chart !== 'all' && placed.has(p.name.toLowerCase()) !== (filter.chart === 'placed')) return false;
		return true;
	});
	return filter.sort === 'name' ? [...out].sort((a, b) => a.name.localeCompare(b.name)) : [...out].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export const isFiltered = (filter: PeopleFilter) => !!filter.text.trim() || !!filter.company || filter.kind !== 'all' || filter.chart !== 'all';

/** The filters last set, while the app is open: a list one comes back to is as one left it. */
export const lastFilters: { people: PeopleFilter; tab?: string } = { people: { ...NO_FILTER } };
