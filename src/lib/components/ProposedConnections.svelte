<script lang="ts">
	/**
	 * Every connection waiting for a yes, in one list: what the assistant,
	 * an outside agent or Kurumi itself (from a recording or note) suggests
	 * about how things relate. Confirm makes it a fact; Dismiss removes it.
	 * See $lib/graph and Connections.svelte, which shows the same per page.
	 */
	import { Check, Network } from 'lucide-svelte';
	import { confirmRelation, getMemoryObject, relations, removeRelation, restoreRelations } from '$lib/db';
	import type { EntityType, Relation } from '$lib/db/types';
	import { kindOf } from '$lib/graph/model';
	import { t } from '$lib/i18n';
	import { vaultGraph } from '$lib/stores/graph';
	import { pushUndo } from '$lib/stores/undo';

	const href = (type: EntityType, name: string, id: string | null) =>
		type === 'person' ? `/people/${encodeURIComponent(name)}` : type === 'organization' ? `/organizations/${encodeURIComponent(name)}` : type === 'topic' ? `/topics/${encodeURIComponent(name)}` : type === 'project' ? `/projects/${id}` : type === 'note' ? `/memory/${id}` : type === 'meeting' ? `/meetings/${id}` : null;

	let proposed = $derived.by(() => {
		const { graph } = $vaultGraph;
		const out = [];
		for (const relation of $relations) {
			if (relation.status !== 'proposed') continue;
			const edge = graph.edges.find((e) => e.relationId === relation.id);
			const from = edge && graph.nodes.get(edge.from);
			const to = edge && graph.nodes.get(edge.to);
			// One whose end is gone can't be judged: it stays out of sight, as everywhere.
			if (!from || !to) continue;
			const note = relation.sourceMemoryId ? getMemoryObject(relation.sourceMemoryId) : undefined;
			out.push({ relation, from, to, wording: relation.label || kindOf(relation.kind).out, custom: !!relation.label, note });
		}
		return out.sort((a, b) => b.relation.createdAt - a.relation.createdAt);
	});

	const who = (relation: Relation) => relation.by || (relation.source === 'extracted' ? $t('Kurumi, from a note') : $t('an AI agent'));

	function confirm(relation: Relation, name: string) {
		const done = confirmRelation(relation.id);
		if (done) pushUndo({ label: $t('Confirmed the connection to {name}', { name }), undo: () => restoreRelations([], [done.before, ...done.replaced]) });
	}

	function dismiss(relation: Relation, name: string) {
		const removed = removeRelation(relation.id);
		if (removed) pushUndo({ label: $t('Removed the connection to {name}', { name }), undo: () => restoreRelations([], [removed]) });
	}

	function confirmAll() {
		const before: Relation[] = [];
		for (const item of proposed) {
			const done = confirmRelation(item.relation.id);
			if (done) before.push(done.before, ...done.replaced);
		}
		if (before.length) pushUndo({ label: $t.n(proposed.length, 'Confirmed {n} connection', 'Confirmed {n} connections'), undo: () => restoreRelations([], before) });
	}
</script>

{#if proposed.length > 0}
	<section class="proposed" data-testid="proposed-overview">
		<h2 class="k-section-title !mt-0">
			<Network class="h-3.5 w-3.5" />
			{$t('Suggested connections')}
			<span class="font-normal tabular-nums">{proposed.length}</span>
			<span class="flex-1"></span>
			{#if proposed.length > 1}
				<button class="k-btn k-btn-ghost k-btn-sm" onclick={confirmAll} data-confirm-all><Check class="h-3.5 w-3.5" />{$t('Confirm all')}</button>
			{/if}
		</h2>
		<p class="hint">{$t('How things relate, as suggested from your notes or by an AI agent. Nothing here counts until you confirm it.')}</p>
		<ul>
			{#each proposed as item (item.relation.id)}
				{@const a = href(item.from.type, item.from.name, item.from.id)}
				{@const b = href(item.to.type, item.to.name, item.to.id)}
				<li data-proposal={`${item.from.name}|${item.relation.kind}|${item.to.name}`}>
					<span class="what">
						{#if a}<a href={a}>{item.from.name}</a>{:else}<strong>{item.from.name}</strong>{/if}
						<span class="kind">{item.custom ? item.wording : $t(item.wording).toLowerCase()}</span>
						{#if b}<a href={b}>{item.to.name}</a>{:else}<strong>{item.to.name}</strong>{/if}
						<span class="by">
							{$t('proposed by {who}', { who: who(item.relation) })}{#if item.note}, <a href="/memory/{item.note.id}">{item.note.title || $t('Untitled')}</a>{/if}
						</span>
					</span>
					<button class="k-btn k-btn-sm" onclick={() => confirm(item.relation, item.to.name)} data-confirm-connection><Check class="h-3.5 w-3.5" />{$t('Confirm')}</button>
					<button class="k-btn k-btn-ghost k-btn-sm" onclick={() => dismiss(item.relation, item.to.name)} data-dismiss-connection>{$t('Dismiss')}</button>
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	.proposed {
		margin-bottom: 1.5rem;
	}

	.proposed h2 {
		display: flex;
		align-items: center;
	}

	.hint {
		margin-bottom: 0.5rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	ul {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		border: 1px dashed var(--color-accent);
		border-radius: var(--radius-md);
	}

	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		padding: 0.4375rem 0.625rem;
		font-size: 0.875rem;
		color: var(--color-text);
	}

	li + li {
		border-top: 1px dashed var(--color-border);
	}

	.what {
		flex: 1;
		min-width: 12rem;
	}

	.what a,
	.what strong {
		font-weight: 500;
		color: var(--color-text);
		text-decoration: none;
	}

	.what a:hover {
		text-decoration: underline;
	}

	.kind {
		color: var(--color-text-muted);
	}

	.by {
		margin-left: 0.375rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.by a {
		font-weight: 400;
		color: inherit;
		text-decoration: underline;
	}
</style>
