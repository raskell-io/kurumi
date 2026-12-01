/**
 * "Explore an example": a separate vault with a small, realistic work
 * setup (a project, a recurring meeting, to-dos, decisions, questions,
 * a person, linked notes) so a newcomer sees what Kurumi does before
 * writing anything. It never touches the user's own vault and can be
 * deleted like any vault.
 */

import {
	addVault,
	addStarterTemplates,
	setCurrentVault,
	addFolder,
	addMemoryObject,
	updateMemoryObject,
	addProject,
	setMemoryInProject,
	addMeetingSeries,
	addAgendaItem,
	startSeriesMeeting,
	addActionItem,
	noteTasksEnabled,
	reconcileNoteTasks,
	addDecision,
	addQuestion,
	addPerson,
	addRelation,
	addTemplate,
	ensureEntity,
	refFor,
	updateEntity,
	batchUpdates,
	todayIso
} from '$lib/db';

export const EXAMPLE_VAULT_NAME = 'Example';
export const HOME_EXAMPLE_VAULT_NAME = 'Example: Home';
/** Whether a vault is one of the examples (its notes aren't the person's own). */
export const isExampleVaultName = (name: string) => name === EXAMPLE_VAULT_NAME || name === HOME_EXAMPLE_VAULT_NAME;

/** Say how two things relate, by name, as the person would on a page. */
function relate(fromType: 'person' | 'organization' | 'project' | 'topic', from: string, kind: string, toType: 'person' | 'organization' | 'project' | 'topic', to: string, label = '') {
	const a = refFor(fromType, from);
	const b = refFor(toType, to);
	if (a && b) addRelation({ from: a, to: b, kind, label });
}

const day = (offset: number) => {
	const d = new Date(`${todayIso()}T12:00:00`);
	d.setDate(d.getDate() + offset);
	return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

/** Create the example vault, switch to it, and return the note to open first. */
export function createExampleVault(): string {
	const first = batchUpdates(() => {
		const vault = addVault(EXAMPLE_VAULT_NAME, '🌰');
		setCurrentVault(vault.id);
		// Templates belong to a vault: without these the Templates page is empty here
		addStarterTemplates();

		const projects = addFolder('Projects');
		const meetings = addFolder('Meetings');

		addPerson('Ana Ruiz', { email: 'ana@example.com', company: 'Northwind', title: 'Design lead' });
		addPerson('Sam Okafor', { company: 'Northwind', title: 'Engineering' });
		addPerson('Maya Chen', { company: 'Northwind', title: 'VP Product' });
		addPerson('Jonas Weber', { company: 'Contoso', title: 'Head of IT' });

		const falcon = addProject('Falcon launch', {
			owner: 'Ana Ruiz',
			dueDate: day(21),
			description: 'Ship the new onboarding to every customer by the end of the quarter.'
		});

		const brief = addMemoryObject(
			'Falcon launch brief',
			[
				'## Goal',
				'',
				'New customers finish onboarding in under five minutes. Today it takes **23** on average.',
				'',
				'## Scope',
				'',
				'- Guided setup with sample data',
				'- Single sign-on for teams',
				'- Drop the 12-field signup form to 3 fields',
				'',
				'## People',
				'',
				'@Ana Ruiz owns the design, @Sam Okafor the SSO work. Launch review on //' + day(14) + '.',
				'',
				'Background: [[Customer interviews]] · weekly sync: [[Falcon weekly]]',
				'',
				'#falcon #launch'
			].join('\n'),
			projects.id
		);
		setMemoryInProject(brief.id, falcon.name, true);

		const interviews = addMemoryObject(
			'Customer interviews',
			[
				'Five calls this week. What came up most:',
				'',
				'1. "I didn\'t know what to do after signing up." (4 of 5)',
				'2. SSO is a must for anyone over 50 seats.',
				'3. Sample data helped people more than the tour video.',
				'',
				'> The empty dashboard made me think it was broken. (Ana\'s favorite quote)',
				'',
				'Feeds into the [[Falcon launch brief]]. #research #falcon'
			].join('\n'),
			projects.id
		);
		setMemoryInProject(interviews.id, falcon.name, true);

		// Toggles are cards: Study has something to ask from the first visit
		const card = (question: string, ...answer: string[]) => ['<details>', `<summary>${question}</summary>`, '', ...answer, '', '</details>', ''];
		addMemoryObject(
			'Launch review prep',
			[
				'What to have at hand in the launch review. Every toggle here is a card: **Study** in the sidebar asks you about them.',
				'',
				'## Numbers',
				'',
				...card('How long does onboarding take today, on average?', '**23 minutes.** The goal is under five.'),
				...card('How many fields does the signup form drop to?', 'Three, down from 12.'),
				...card('What share of signups is left after 9 extra fields that each lose 4%?', '$0.96^9 \\approx 0.69$, so almost a third is lost.'),
				'## Customers',
				'',
				...card('What did four of five customers say in the interviews?', '"I didn\'t know what to do after signing up." See [[Customer interviews]].'),
				...card('From what team size is single sign-on a must?', 'Over 50 seats.'),
				...card('What helped people more than the tour video?', 'Sample data in the setup.'),
				'#falcon'
			].join('\n'),
			projects.id
		);

		// Recurring meeting with a running agenda, and its last meeting note
		const weekly = addMeetingSeries({ name: 'Falcon weekly', people: ['Ana Ruiz', 'Sam Okafor'], cadence: 'weekly', projectId: falcon.id });
		addAgendaItem(weekly.id, 'SSO vendor shortlist');
		const lastMeeting = startSeriesMeeting(weekly.id);
		addAgendaItem(weekly.id, 'Launch review prep');
		if (lastMeeting) {
			updateMemoryObject(lastMeeting.id, {
				folderId: meetings.id,
				bodyMarkdown: [
					'Attendees: @Ana Ruiz, @Sam Okafor',
					'',
					'## Notes',
					'',
					'- Sample data in setup is a go; it was the clearest signal from the [[Customer interviews]].',
					'- SSO: two vendors left, pricing differs by 3×.',
					'',
					'## Decisions',
					'',
					'- Signup form drops to three fields.',
					'',
					'## To-dos',
					'',
					`- [ ] Final setup screens @Ana Ruiz //${day(4)}`,
					`- [ ] SSO vendor comparison @Sam Okafor //${day(6)}`,
					'',
					'#falcon'
				].join('\n')
			});
			setMemoryInProject(lastMeeting.id, falcon.name, true);
		}

		// To-dos: yours (today, overdue, later) and ones you're waiting for
		const from = lastMeeting?.id ?? brief.id;
		addActionItem({ text: 'Write the launch announcement', dueDate: day(0), projectId: falcon.id, memoryObjectId: brief.id });
		addActionItem({ text: 'Send interview summary to the team', dueDate: day(-2), memoryObjectId: interviews.id });
		addActionItem({ text: 'Book the launch review room', dueDate: day(10), projectId: falcon.id });
		// The meeting's checkboxes are to-dos themselves; without that, add them.
		if (!lastMeeting || !noteTasksEnabled()) {
			addActionItem({ text: 'Final setup screens', assignee: 'Ana Ruiz', dueDate: day(4), memoryObjectId: from });
			addActionItem({ text: 'SSO vendor comparison', assignee: 'Sam Okafor', dueDate: day(6), memoryObjectId: from });
		}

		addDecision({ text: 'Signup form drops to three fields', rationale: 'Every extra field lost us ~4% of signups.', decidedOn: day(-3), decidedBy: ['Ana Ruiz'], memoryId: from, projectId: falcon.id });
		addDecision({ text: 'Ship sample data in setup', rationale: 'Clearest signal from the customer interviews.', decidedOn: day(-3), memoryId: from, projectId: falcon.id });
		addQuestion({ text: 'Which SSO vendor fits our budget?', assignee: 'Sam Okafor', projectId: falcon.id });
		addQuestion({ text: 'Do we need a tour video at all?', projectId: falcon.id });

		// Connections: who reports to whom, and who the customer is. People → Org chart draws them.
		relate('person', 'Ana Ruiz', 'reports-to', 'person', 'Maya Chen');
		relate('person', 'Sam Okafor', 'reports-to', 'person', 'Maya Chen');
		relate('person', 'Sam Okafor', 'works-with', 'person', 'Ana Ruiz');
		relate('organization', 'Contoso', 'customer-of', 'organization', 'Northwind');
		relate('organization', 'Contoso', 'other', 'project', 'Falcon launch', 'pilot customer');
		relate('person', 'Maya Chen', 'member-of', 'project', 'Falcon launch');
		updateEntity(ensureEntity('organization', 'Contoso').id, { description: 'Pilot customer for the new onboarding. 120 seats, needs single sign-on.', website: 'contoso.example' });

		const start = addMemoryObject(
			'Start here',
			[
				'This vault is an example: a small work project, set up the way Kurumi is meant to be used. Click around, change anything, or delete the vault when you\'re done (vault menu, top left).',
				'',
				'## What to look at',
				'',
				'- **To-dos** in the sidebar: one due today, one overdue, and two you\'re *waiting for* from Ana and Sam.',
				'- **Projects → Falcon launch**: notes, to-dos, decisions and open questions in one place.',
				'- **Meetings → Falcon weekly**: a running agenda. *Start meeting* creates the note with the open agenda and everyone\'s open to-dos.',
				'- **@Ana Ruiz**: click the name for her page: what you\'re waiting for from her, questions, shared meetings, and her *Connections*: who she reports to and works with.',
				'- **People → Org chart**: the reporting lines as a tree; the *Network* tab adds the customer and the project.',
				'- **Links**: [[Falcon launch brief]] links to [[Customer interviews]]; each shows its backlinks at the bottom.',
				'- **Ask Kurumi** (home page): ask "what did we decide about signup?"',
				'- **Study** in the sidebar: the toggles in [[Launch review prep]] are cards. Press *Study* and answer a few.',
				'',
				'## Try',
				'',
				'- Type `/` in a note for headings, to-dos, tables and more.',
				'- Type `[[` to link a note, `@` for a person, `//` for a date.',
				'- Press ⌘K / Ctrl+K to search everything.',
				'- Paste a screenshot or drop a PDF into a note.',
				'',
				'Your own notes live in your other vault; switching vaults is in the menu at the top left.'
			].join('\n'),
			null
		);
		return start.id;
	});
	// The meeting's checkboxes become to-dos now, not after the usual pause.
	reconcileNoteTasks();
	return first;
}

const HOME_TEMPLATES: [string, string, string][] = [
	['Trip plan', 'Dates, bookings, what to pack and what to do', '# {title}\n\n**When:** \n**Who:** \n\n## Bookings\n\n- [ ] Travel\n- [ ] Place to stay\n\n## To see and do\n\n- \n\n## Packing\n\n- [ ] Passports\n- [ ] Chargers\n\n## Money\n\n| What | Cost |\n|---|---|\n|  |  |\n'],
	['Recipe', 'Ingredients, steps, and what you would change next time', '# {title}\n\nServes:  · Time: \n\n## Ingredients\n\n- \n\n## Steps\n\n1. \n\n## Next time\n\n- \n'],
	['Book notes', 'What it says, what stays with you, and toggles to remember it by', '# {title}\n\nBy:  · Finished: {date}\n\n## In one paragraph\n\n\n## What stays with me\n\n- \n\n## To remember\n\n<details>\n<summary>A question this book answers</summary>\n\nIts answer.\n\n</details>\n'],
	['Household record', 'A contract, an appliance, a repair: the facts to find again', '# {title}\n\n**Provider:** \n**Customer number:** \n**Renews / ends:** //\n**Contact:** @\n\n## Notes\n\n- \n\n## History\n\n- {date}: \n']
];

/** A second example: life outside work. A trip, the household, a book. Creates the vault, switches to it, returns the note to open first. */
export function createHomeExampleVault(): string {
	const first = batchUpdates(() => {
		const vault = addVault(HOME_EXAMPLE_VAULT_NAME, '🏡');
		setCurrentVault(vault.id);
		for (const [name, description, content] of HOME_TEMPLATES) addTemplate(name, content, description);

		const trips = addFolder('Trips');
		const household = addFolder('Household');
		const reading = addFolder('Reading');

		addPerson('Noor Haddad');
		addPerson('Leo Haddad');
		addPerson('Carla Alvarez', { phone: '+351 21 000 0000', title: 'Landlady' });
		addPerson('Tom Becker', { company: 'Becker Heating', title: 'Heating engineer' });

		const lisbon = addProject('Lisbon in May', { dueDate: day(40), description: 'Five days with Noor and Leo. Flights are booked; the rest is open.' });
		const plan = addMemoryObject(
			'Lisbon in May',
			[
				'**When:** //' + day(40) + ' for five days · **Who:** @Noor Haddad, @Leo Haddad and me',
				'',
				'## Bookings',
				'',
				'- [x] Flights (booked, confirmation in the mail)',
				`- [ ] Place to stay in Alfama //${day(6)}`,
				`- [ ] Train tickets to Sintra @Noor Haddad //${day(20)}`,
				'',
				'## To see and do',
				'',
				'- Tram 28 early, before the queues',
				'- Oceanário for Leo',
				'- A day in Sintra: see [[Sintra day trip]]',
				'',
				'## Money',
				'',
				'| What | Cost |',
				'|---|---|',
				'| Flights | 420 |',
				'| Place to stay | ~600 |',
				'',
				'Packing: [[Packing list]] #trip'
			].join('\n'),
			trips.id
		);
		setMemoryInProject(plan.id, lisbon.name, true);
		const sintra = addMemoryObject('Sintra day trip', ['Train from Rossio, about 40 minutes. Pena Palace needs timed tickets: book a week ahead.', '', 'Noor wants the gardens, Leo the castle walls. Both fit if we start by nine.', '', 'Part of [[Lisbon in May]]. #trip'].join('\n'), trips.id);
		setMemoryInProject(sintra.id, lisbon.name, true);
		addMemoryObject('Packing list', ['- [ ] Passports', '- [ ] Chargers and the travel adapter', '- [ ] Leo\'s headphones', '- [ ] Sun cream', '', 'Reused for every trip: copy it, tick it off. #trip'].join('\n'), trips.id);
		addDecision({ text: 'Fly, don\'t take the night train', rationale: 'The train costs two days of five.', decidedOn: day(-6), memoryId: plan.id, projectId: lisbon.id });
		addQuestion({ text: 'Rent a car for Sintra, or take the train?', assignee: 'Noor Haddad', projectId: lisbon.id });

		const boiler = addMemoryObject(
			'Boiler and heating',
			[
				'**Provider:** Becker Heating · **Contact:** @Tom Becker',
				'**Service due:** //' + day(25),
				'',
				'## Notes',
				'',
				'- Pressure should read between 1 and 1.5 bar. Top up with the black tap under the unit.',
				'- The flat is rented: repairs go through @Carla Alvarez first.',
				'',
				'## History',
				'',
				'- Last winter: pump replaced, paid by the landlady.',
				'',
				'#household'
			].join('\n'),
			household.id
		);
		addMemoryObject('Electricity contract', ['**Provider:** City Energy · **Customer number:** 48-221-907', '**Renews:** //' + day(120), '', 'Fixed price until the renewal date. Compare offers a month before. #household'].join('\n'), household.id);
		addActionItem({ text: 'Book the boiler service', dueDate: day(3), memoryObjectId: boiler.id });
		addActionItem({ text: 'Renew Leo\'s passport', dueDate: day(-1), projectId: lisbon.id });

		const card = (question: string, ...answer: string[]) => ['<details>', `<summary>${question}</summary>`, '', ...answer, '', '</details>', ''];
		addMemoryObject(
			'Thinking in Systems',
			[
				'By Donella Meadows. Read on the train, a chapter a day.',
				'',
				'## What stays with me',
				'',
				'- A system is more than its parts: the connections do the work.',
				'- Fixing the visible number often moves the problem somewhere else.',
				'',
				'## To remember',
				'',
				...card('What are the three parts of any system?', 'Elements, interconnections, and a function or purpose.'),
				...card('What is a balancing feedback loop?', 'One that pushes a stock back toward a goal: a thermostat, hunger.'),
				...card('Why do delays make systems oscillate?', 'You react to old information, so you overshoot, then overcorrect.'),
				'#reading'
			].join('\n'),
			reading.id
		);

		// How people and companies relate: on each page under Connections
		relate('person', 'Carla Alvarez', 'other', 'person', 'Noor Haddad', 'landlady of');
		relate('person', 'Tom Becker', 'works-at', 'organization', 'Becker Heating');
		relate('organization', 'Becker Heating', 'supplier-of', 'person', 'Carla Alvarez');
		relate('person', 'Noor Haddad', 'member-of', 'project', 'Lisbon in May');
		relate('person', 'Leo Haddad', 'member-of', 'project', 'Lisbon in May');
		updateEntity(ensureEntity('organization', 'City Energy').id, { description: 'Electricity. Fixed-price contract, see the note.' });

		const start = addMemoryObject(
			'Start here',
			[
				'This vault is an example of Kurumi outside work: a trip being planned, the household\'s paperwork, a book. Click around, change anything, or delete the vault when you\'re done (vault menu, top left).',
				'',
				'## What to look at',
				'',
				'- **Projects → Lisbon in May**: the plan, what is still to book, a decision and an open question in one place.',
				'- **To-dos**: one overdue, one this week, and one you\'re *waiting for* from Noor.',
				'- **[[Boiler and heating]]**: the facts you look up once a year, with who to call. @Tom Becker and @Carla Alvarez have pages of their own.',
				'- **@Carla Alvarez → Connections**: how the people and companies around the flat relate.',
				'- **Study**: the toggles in [[Thinking in Systems]] are cards.',
				'- **Templates**: *Trip plan*, *Recipe*, *Book notes* and *Household record* start a note with its structure.',
				'- **Calendar** and **References → Dates**: the renewal and service dates written as `//date` in the notes.',
				'',
				'Your own notes live in your other vault; switching vaults is in the menu at the top left.'
			].join('\n'),
			null
		);
		return start.id;
	});
	reconcileNoteTasks();
	return first;
}
