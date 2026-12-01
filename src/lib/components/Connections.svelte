<script lang="ts">
	/**
	 * How one thing relates to others: a person, an organisation, a
	 * topic or a project. Shows what was recorded and what the records
	 * themselves say, proposals waiting for a yes, and adds a relation by
	 * saying how the two relate. The context pack (everything known about
	 * the thing, as Markdown) opens from here. See $lib/graph.
	 */
	import { Check, ClipboardCopy, FileText, Network, Plus, X } from 'lucide-svelte';
	import { dialog } from '$lib/actions/overlay';
	import { portal } from '$lib/actions/portal';
	import { addRelation, confirmRelation, entities, people, projects, refFor, relations, removeRelation, restoreRelations } from '$lib/db';
	import type { EntityType } from '$lib/db/types';
	import { formatDay } from '$lib/dates/format';
	import { findNode, linksOf, type Link } from '$lib/graph/build';
	import { KINDS, choicesFor } from '$lib/graph/model';
	import { contextPack } from '$lib/graph/pack';
	import { t, msg } from '$lib/i18n';
	import { fadeOut } from '$lib/motion';
	import { chainAbove, wouldLoop } from '$lib/people-links';
	import { vaultGraph } from '$lib/stores/graph';
	import { showNotice } from '$lib/stores/notice';
	import { pushUndo } from '$lib/stores/undo';

	let { type, name }: { type: EntityType; name: string } = $props();

	const TYPE_NAMES: Partial<Record<EntityType, string>> = { person: msg('Person'), organization: msg('Organization'), topic: msg('Topic'), project: msg('Project') };
	/** The types a relation can be added to from here. */
	const NAMED: EntityType[] = ['person', 'organization', 'topic', 'project'];
	const href = (kind: EntityType, value: { name: string; id: string | null }) =>
		kind === 'person'
			? `/people/${encodeURIComponent(value.name)}`
			: kind === 'organization'
				? `/organizations/${encodeURIComponent(value.name)}`
				: kind === 'topic'
					? `/topics/${encodeURIComponent(value.name)}`
					: kind === 'project'
						? `/projects/${value.id}`
						: kind === 'meeting'
							? `/meetings/${value.id}`
							: null;

	let node = $derived(findNode($vaultGraph.graph, type, name));
	let links = $derived(node ? linksOf($vaultGraph.graph, node.key, { proposed: true }) : []);
	// Notes, decisions and questions have their own lists on the page.
	let shown = $derived(links.filter((l) => !['note', 'decision', 'question'].includes(l.other.type)));
	let proposed = $derived(shown.filter((l) => l.edge.status === 'proposed'));
	let groups = $derived.by(() => {
		const out: { wording: string; custom: boolean; items: Link[] }[] = [];
		// What was said before what was read off the records; the kinds in their own order (the reporting line first).
		const rank = (l: Link) => KINDS.findIndex((k) => k.kind === l.edge.kind) * 2 + (l.outward ? 0 : 1);
		const sorted = shown.filter((l) => l.edge.status === 'confirmed').sort((a, b) => Number(a.edge.origin === 'derived') - Number(b.edge.origin === 'derived') || rank(a) - rank(b) || a.other.name.localeCompare(b.other.name));
		for (const link of sorted) {
			const group = out.find((g) => g.wording === link.wording && g.custom === link.custom);
			if (group) group.items.push(link);
			else out.push({ wording: link.wording, custom: link.custom, items: [link] });
		}
		return out;
	});
	let chain = $derived(type === 'person' && node?.id ? chainAbove(node.id, $people, $relations) : []);

	/** Who said so, for the chip's tooltip. */
	function origin(link: Link): string {
		const { edge } = link;
		if (edge.origin === 'derived') return edge.source === 'notes' ? $t('Read from your notes') : $t('From the record itself');
		const on = edge.at ? formatDay(edge.at) : '';
		if (edge.source === 'user') return $t('Added by you on {date}', { date: on });
		return $t('Added by {who} on {date}', { who: edge.by || (edge.source === 'agent' ? $t('an AI agent') : edge.source === 'extracted' ? $t('Kurumi, from a note') : $t('an import')), date: on });
	}

	// ------------------------------------------------------------ adding

	let adding = $state(false);
	let choices = $derived(choicesFor(type));
	let choiceId = $state('');
	let choice = $derived(choices.find((c) => c.id === choiceId) ?? choices[0]);
	let otherTypes = $derived((choice.others.length ? choice.others : NAMED).filter((o) => NAMED.includes(o)));
	let otherType = $state<EntityType>('person');
	let other = $derived(otherTypes.includes(otherType) ? otherType : otherTypes[0]);
	let otherName = $state('');
	let label = $state('');
	let suggestions = $derived.by(() => {
		if (!adding) return [];
		const names = other === 'person' ? $people.map((p) => p.name) : other === 'project' ? $projects.map((p) => p.name) : $entities.filter((e) => e.type === other).map((e) => e.name);
		const mentioned = [...$vaultGraph.graph.nodes.values()].filter((n) => n.type === other).map((n) => n.name);
		return [...new Set([...names, ...mentioned])].filter((n) => !(other === type && n.toLowerCase() === name.toLowerCase())).sort((a, b) => a.localeCompare(b));
	});

	function add() {
		const wanted = otherName.trim().replace(/^@/, '');
		if (!wanted || (other === type && wanted.toLowerCase() === name.toLowerCase())) return;
		// A relation needs both ends recorded: a name only mentioned in notes gets its record now.
		const self = refFor(type, name);
		const target = refFor(other, wanted);
		if (!self) return;
		if (!target) return showNotice($t('There is no project called “{name}”.', { name: wanted }));
		const [from, to] = choice.outward ? [self, target] : [target, self];
		if (choice.kind === 'reports-to' && wouldLoop(from.id, to.id, $people, $relations)) {
			const [a, b] = choice.outward ? [wanted, name] : [name, wanted];
			return showNotice($t('{a} already reports up to {b}: that would make a circle.', { a, b }));
		}
		const done = addRelation({ from, to, kind: choice.kind, label: choice.kind === 'other' ? label : '' });
		if (done) pushUndo({ label: $t('Connected {a} and {b}', { a: name, b: wanted }), undo: () => restoreRelations([done.added.id], done.replaced) });
		otherName = '';
		label = '';
		adding = false;
	}

	function remove(link: Link) {
		const removed = link.edge.relationId ? removeRelation(link.edge.relationId) : null;
		if (removed) pushUndo({ label: $t('Removed the connection to {name}', { name: link.other.name }), undo: () => restoreRelations([], [removed]) });
	}

	function confirm(link: Link) {
		if (!link.edge.relationId) return;
		const done = confirmRelation(link.edge.relationId);
		if (done) pushUndo({ label: $t('Confirmed the connection to {name}', { name: link.other.name }), undo: () => restoreRelations([], [done.before, ...done.replaced]) });
	}

	// ------------------------------------------------------------ context pack

	let showPack = $state(false);
	let pack = $derived(showPack ? contextPack($vaultGraph.graph, $vaultGraph.input, type, name) : null);
	async function copyPack() {
		if (!pack) return;
		await navigator.clipboard?.writeText(pack.markdown);
		showNotice($t('Copied'));
	}
</script>

<section class="connections" data-testid="connections">
	<h2 class="k-section-title !mt-0">
		<Network class="h-3.5 w-3.5" />
		{$t('Connections')}
		{#if groups.length}<span class="font-normal tabular-nums">{groups.reduce((sum, g) => sum + g.items.length, 0)}</span>{/if}
		<span class="flex-1"></span>
		<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => (showPack = true)} title={$t('Everything known about {name}, as one text to read or hand to an AI', { name })} data-open-pack><FileText class="h-3.5 w-3.5" />{$t('Context pack')}</button>
		{#if type === 'person' && groups.length}
			<a href="/people/chart?focus={encodeURIComponent(name)}" class="k-btn k-btn-ghost k-btn-sm no-underline">{$t('Show in the chart')}</a>
		{/if}
		<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => (adding = !adding)} aria-expanded={adding} data-add-connection><Plus class="h-3.5 w-3.5" />{$t('Add')}</button>
	</h2>

	{#if chain.length > 0}
		<p class="chain" data-testid="reporting-line">
			{$t('Reporting line:')}
			{#each [...chain].reverse() as boss (boss.id)}
				<a href="/people/{encodeURIComponent(boss.name)}">{boss.name}</a>{' › '}
			{/each}
			<strong>{name}</strong>
		</p>
	{/if}

	{#if adding}
		<form class="add" onsubmit={(e) => { e.preventDefault(); add(); }}>
			<span class="who">{name}</span>
			<select class="k-input" value={choice.id} onchange={(e) => (choiceId = e.currentTarget.value)} aria-label={$t('How they relate')} data-connection-kind>
				{#each choices as c (c.id)}
					<option value={c.id}>{c.kind === 'other' ? $t('Other…') : $t(c.label).toLowerCase()}</option>
				{/each}
			</select>
			{#if choice.kind === 'other'}
				<input class="k-input" bind:value={label} placeholder={$t('In your words: client, neighbour …')} aria-label={$t('How they relate')} data-connection-label />
			{/if}
			{#if otherTypes.length > 1}
				<select class="k-input" value={other} onchange={(e) => (otherType = e.currentTarget.value as EntityType)} aria-label={$t('What kind of thing')} data-connection-type>
					{#each otherTypes as o (o)}<option value={o}>{$t(TYPE_NAMES[o] ?? o)}</option>{/each}
				</select>
			{/if}
			<!-- svelte-ignore a11y_autofocus -->
			<input class="k-input grow" bind:value={otherName} list="connection-names" placeholder={$t('Name')} aria-label={$t('Name')} autofocus data-connection-name />
			<datalist id="connection-names">
				{#each suggestions as suggestion (suggestion)}<option value={suggestion}></option>{/each}
			</datalist>
			<button class="k-btn k-btn-primary k-btn-sm" type="submit" disabled={!otherName.trim()}>{$t('Add')}</button>
		</form>
	{/if}

	{#if proposed.length > 0}
		<ul class="proposed" data-testid="proposed-connections">
			{#each proposed as link (link.edge.relationId)}
				<li>
					<span class="min-w-0 flex-1">
						<span class="text-[var(--color-text-muted)]">{link.custom ? link.wording : $t(link.wording)}</span>
						<strong>{link.other.name}</strong>
						<span class="by">{$t('proposed by {who}', { who: link.edge.by || $t('an AI agent') })}</span>
					</span>
					<button class="k-btn k-btn-sm" onclick={() => confirm(link)} data-confirm-connection><Check class="h-3.5 w-3.5" />{$t('Confirm')}</button>
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => remove(link)}>{$t('Dismiss')}</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if groups.length > 0}
		<dl class="groups">
			{#each groups as group (group.wording + group.custom)}
				<div class="group">
					<dt>{group.custom ? group.wording : $t(group.wording)}</dt>
					<dd>
						{#each group.items as link (link.edge.relationId ?? link.other.key + link.edge.kind)}
							{@const to = href(link.other.type, link.other)}
							<span class="chip" class:derived={link.edge.origin === 'derived'} title={origin(link)} data-connection={link.other.name}>
								{#if to}<a href={to}>{link.other.name}</a>{:else}<span>{link.other.name}</span>{/if}
								{#if link.other.type === 'person' && link.other.detail}<span class="role">{link.other.detail}</span>{/if}
								{#if link.edge.origin === 'stored' && link.edge.source !== 'user'}<span class="role">{link.edge.by || $t('AI')}</span>{/if}
								{#if link.edge.origin === 'stored'}
									<button class="x" onclick={() => remove(link)} title={$t('Remove')} aria-label={$t('Remove the connection to {name}', { name: link.other.name })}><X class="h-3 w-3" /></button>
								{/if}
							</span>
						{/each}
					</dd>
				</div>
			{/each}
		</dl>
	{:else if !adding && proposed.length === 0}
		<p class="text-sm text-[var(--color-text-muted)]">
			{type === 'person' ? $t('Say who {name} reports to, works with or knows, and the org chart draws itself.', { name }) : $t('Say how {name} relates to people, organizations, projects and topics.', { name })}
		</p>
	{/if}
</section>

{#if pack}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div use:portal class="k-dialog-backdrop" out:fadeOut|global onclick={() => (showPack = false)} role="presentation">
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="k-dialog pack" use:dialog={{ onClose: () => (showPack = false) }} onclick={(e) => e.stopPropagation()} role="dialog" aria-label={$t('Context pack')} tabindex="-1">
			<header>
				<h2>{$t('Context pack')}</h2>
				<span class="flex-1"></span>
				<button class="k-btn k-btn-primary k-btn-sm" onclick={copyPack} data-copy-pack><ClipboardCopy class="h-3.5 w-3.5" />{$t('Copy')}</button>
				<button class="k-icon-btn" onclick={() => (showPack = false)} aria-label={$t('Close')}><X class="h-4 w-4" /></button>
			</header>
			<p class="hint">{$t('What this vault says about {name}, with the notes it comes from. Paste it into a chat with an AI, or read it before a meeting.', { name })}</p>
			<pre data-testid="context-pack">{pack.markdown}</pre>
		</div>
	</div>
{/if}

<style>
	.connections {
		margin-bottom: 1.5rem;
	}

	.connections h2 {
		display: flex;
		align-items: center;
	}

	.chain {
		margin-bottom: 0.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.chain strong {
		font-weight: 500;
		color: var(--color-text);
	}

	.add {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		margin-bottom: 0.75rem;
		padding: 0.5rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.add .who {
		padding: 0 0.25rem;
		font-size: 0.875rem;
		font-weight: 500;
		color: var(--color-text);
	}

	.add .k-input {
		width: auto;
		height: 2rem;
	}

	.add .grow {
		flex: 1;
		min-width: 9rem;
	}

	.proposed {
		display: grid;
		margin: 0 0 0.75rem;
		padding: 0;
		list-style: none;
		border: 1px dashed var(--color-accent);
		border-radius: var(--radius-md);
		font-size: 0.875rem;
		color: var(--color-text);
	}

	.proposed li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		padding: 0.375rem 0.625rem;
	}

	.proposed li + li {
		border-top: 1px dashed var(--color-border);
	}

	.proposed strong {
		font-weight: 500;
	}

	.by {
		margin-left: 0.25rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.groups {
		display: grid;
		gap: 0.375rem;
		margin: 0;
	}

	.group {
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
	}

	dt {
		flex-shrink: 0;
		width: 9.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	dd {
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
		margin: 0;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.125rem 0.25rem 0.125rem 0.5rem;
		border: 1px solid var(--color-border);
		border-radius: 999px;
		font-size: 0.8125rem;
		color: var(--color-text);
	}

	/* Read off the records, not said by anyone: there is nothing to remove. */
	.chip.derived {
		padding-right: 0.5rem;
		border-style: dashed;
	}

	.chip a {
		color: var(--color-text);
		text-decoration: none;
	}

	.chip a:hover {
		text-decoration: underline;
	}

	.role {
		color: var(--color-text-faint);
	}

	.x {
		display: grid;
		place-items: center;
		width: 1.125rem;
		height: 1.125rem;
		border-radius: 999px;
		color: var(--color-text-faint);
	}

	.x:hover {
		background: var(--color-hover);
		color: var(--color-danger);
	}

	.pack {
		display: grid;
		grid-template-rows: auto auto 1fr;
		gap: 0.5rem;
		width: min(46rem, calc(100vw - 2rem));
		max-height: min(80vh, 48rem);
		padding: 1rem 1.25rem 1.25rem;
	}

	.pack header {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.pack h2 {
		font-size: 1rem;
		font-weight: 600;
		color: var(--color-text);
	}

	.pack .hint {
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.pack pre {
		min-height: 0;
		overflow: auto;
		margin: 0;
		padding: 0.75rem 0.875rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.75rem;
		line-height: 1.55;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		color: var(--color-text);
	}

	@media (max-width: 640px) {
		.group {
			flex-direction: column;
			gap: 0.125rem;
		}

		dt {
			width: auto;
		}
	}
</style>
