<script lang="ts">
	/**
	 * How the people in the vault relate: the org chart (who reports to
	 * whom, as a tree) and the network (every connection, as nodes and
	 * links, with the people who merely turn up in the same notes if
	 * asked for). See $lib/people-links.
	 */
	import { onDestroy, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { ChevronDown, ChevronRight, Network, User } from 'lucide-svelte';
	import { getAllPeopleWithMetadata, memoryObjects, people, relations } from '$lib/db';
	import type { EntityType, Person } from '$lib/db/types';
	import { vaultGraph } from '$lib/stores/graph';
	import { kindOf } from '$lib/graph/model';
	import { t, msg } from '$lib/i18n';
	import { edges, orgChart, togetherIn, type OrgNode } from '$lib/people-links';

	let view = $state<'org' | 'network'>($page.url.searchParams.get('view') === 'network' ? 'network' : 'org');
	let focus = $derived(($page.url.searchParams.get('focus') ?? '').trim().toLowerCase());

	let all = $derived(edges($people, $relations));
	let chart = $derived(orgChart($people, $relations));
	let dotted = $derived.by(() => {
		const out = new Map<string, Person[]>();
		for (const e of all) if (e.kind === 'dotted-line') out.set(e.from.id, [...(out.get(e.from.id) ?? []), e.to]);
		return out;
	});

	// ------------------------------------------------------------ org chart

	// Large organisations start folded below the second level; a tap opens a branch.
	const FOLD_FROM = 40;
	let opened = $state(new Set<string>());
	let folded = $state(new Set<string>());
	let total = $derived(chart.roots.reduce((sum, r) => sum + 1 + r.size, 0));
	const isOpen = (node: OrgNode, depth: number) => (total > FOLD_FROM && depth >= 1 ? opened.has(node.person.id) : !folded.has(node.person.id));
	function toggle(node: OrgNode, depth: number) {
		const startsFolded = total > FOLD_FROM && depth >= 1;
		const set = new Set(startsFolded ? opened : folded);
		if (set.has(node.person.id)) set.delete(node.person.id);
		else set.add(node.person.id);
		if (startsFolded) opened = set;
		else folded = set;
	}

	// Arriving for one person: their branch is open and they are in view.
	let shown = '';
	$effect(() => {
		if (!focus || view !== 'org' || shown === focus || chart.roots.length === 0) return;
		shown = focus;
		const path: string[] = [];
		const walk = (node: OrgNode, trail: string[]): boolean => {
			if (node.person.name.toLowerCase() === focus) return path.push(...trail), true;
			return node.reports.some((r) => walk(r, [...trail, node.person.id]));
		};
		chart.roots.some((r) => walk(r, []));
		if (path.length) opened = new Set([...opened, ...path]);
		void tick().then(() => document.querySelector('.card.focus')?.scrollIntoView({ block: 'center', inline: 'center' }));
	});

	// ------------------------------------------------------------ network

	let together = $state(false);
	/** Organisations, projects and topics beside the people. */
	let everything = $state(false);
	let holder = $state<HTMLDivElement>();
	type GNode = { id: string; name: string; role: string; degree: number; type: EntityType; href: string; x?: number; y?: number };
	type GLink = { source: string | GNode; target: string | GNode; kind: string; weight: number };

	const COLORS: Record<string, string> = {
		'reports-to': '#1e66f5',
		'dotted-line': '#1e66f5',
		'works-with': '#40a02b',
		mentors: '#df8e1d',
		assists: '#8839ef',
		knows: '#179299',
		'works-at': '#7287fd',
		'member-of': '#04a5e5',
		owns: '#fe640b',
		'customer-of': '#d20f39',
		'supplier-of': '#ea76cb',
		'partner-of': '#209fb5',
		other: '#e64553',
		together: '#9ca0b0'
	};
	const colorOf = (kind: string) => COLORS[kind] ?? '#8c8fa1';
	// A thing that isn't a person is told apart by its colour.
	const TYPE_COLORS: Partial<Record<EntityType, string>> = { organization: '#df8e1d', project: '#40a02b', topic: '#8839ef', meeting: '#179299' };
	const TYPE_NAMES: Partial<Record<EntityType, string>> = { organization: msg('Organization'), project: msg('Project'), topic: msg('Topic'), meeting: msg('Meeting') };
	const WIDER: EntityType[] = ['person', 'organization', 'project', 'topic'];
	const hrefOf = (type: EntityType, name: string, id: string | null) =>
		type === 'person' ? `/people/${encodeURIComponent(name)}` : type === 'organization' ? `/organizations/${encodeURIComponent(name)}` : type === 'topic' ? `/topics/${encodeURIComponent(name)}` : `/projects/${id}`;

	let data = $derived.by(() => {
		const nodes = new Map<string, GNode>();
		const links: GLink[] = [];
		const node = (key: string, name: string, role = '', type: EntityType = 'person', id: string | null = null) => {
			let found = nodes.get(key);
			if (!found) nodes.set(key, (found = { id: key, name, role, degree: 0, type, href: hrefOf(type, name, id) }));
			return found;
		};
		const key = (name: string) => name.trim().toLowerCase();
		for (const e of all) {
			const a = node(key(e.from.name), e.from.name, e.from.title ?? '');
			const b = node(key(e.to.name), e.to.name, e.to.title ?? '');
			a.degree++;
			b.degree++;
			links.push({ source: a.id, target: b.id, kind: e.kind, weight: 1 });
		}
		if (everything) {
			// What was recorded and what the records say, between people, organisations, projects and topics.
			const { graph } = $vaultGraph;
			const seen = new Set(links.map((l) => `${l.source}|${l.target}|${l.kind}`));
			for (const e of graph.edges) {
				const from = graph.nodes.get(e.from);
				const to = graph.nodes.get(e.to);
				if (!from || !to || e.status !== 'confirmed' || !WIDER.includes(from.type) || !WIDER.includes(to.type)) continue;
				if (from.type === 'person' && to.type === 'person') continue; // already there
				if (from.type === 'project' && !from.id) continue;
				const id = (n: typeof from) => (n.type === 'person' ? key(n.name) : n.key);
				const once = `${id(from)}|${id(to)}|${e.kind}`;
				if (seen.has(once)) continue;
				seen.add(once);
				node(id(from), from.name, from.detail, from.type, from.id).degree++;
				node(id(to), to.name, to.detail, to.type, to.id).degree++;
				links.push({ source: id(from), target: id(to), kind: e.kind, weight: 1 });
			}
		}
		if (together) {
			void $memoryObjects;
			const mentions = new Map<string, Set<string>>();
			const names = new Map<string, string>();
			for (const p of getAllPeopleWithMetadata()) {
				if (p.mentioningMemories.length === 0) continue;
				mentions.set(key(p.name), new Set(p.mentioningMemories.map((m) => m.id)));
				names.set(key(p.name), p.name);
			}
			const written = new Set(links.map((l) => [l.source, l.target].sort().join('\u0000')));
			for (const pair of togetherIn(mentions)) {
				if (written.has([pair.a, pair.b].sort().join('\u0000'))) continue;
				node(pair.a, names.get(pair.a)!).degree++;
				node(pair.b, names.get(pair.b)!).degree++;
				links.push({ source: pair.a, target: pair.b, kind: 'together', weight: pair.notes });
			}
		}
		return { nodes: [...nodes.values()], links };
	});
	let kindsShown = $derived([...new Set(data.links.map((l) => l.kind))].filter((k) => k !== 'together'));
	let typesShown = $derived([...new Set(data.nodes.map((n) => n.type))].filter((type) => type !== 'person'));

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let graph: any = null;
	let resize: ResizeObserver | null = null;

	$effect(() => {
		const el = holder;
		const next = data;
		const wanted = focus;
		if (view !== 'network' || !el) return;
		let cancelled = false;
		void import('force-graph').then(({ default: ForceGraph }) => {
			if (cancelled) return;
			const style = getComputedStyle(document.documentElement);
			const text = style.getPropertyValue('--color-text').trim() || '#4c4f69';
			const faint = style.getPropertyValue('--color-text-faint').trim() || '#9ca0b0';
			const accent = style.getPropertyValue('--color-accent').trim() || '#7287fd';
			if (!graph) {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				graph = new (ForceGraph as any)(el)
					.backgroundColor('transparent')
					.nodeLabel(() => '')
					.nodeRelSize(4)
					.linkCurvature(0.12)
					.cooldownTicks(120)
					.onNodeClick((n: GNode) => goto(n.href))
					.onNodeHover((n: GNode | null) => (el.style.cursor = n ? 'pointer' : 'default'))
					.onEngineStop(() => graph?.zoomToFit(400, 60));
				graph.d3Force('link')?.distance?.(70);
				graph.d3Force('charge')?.strength?.(-160);
				resize = new ResizeObserver(() => graph?.width(el.clientWidth).height(el.clientHeight));
				resize.observe(el);
			}
			graph
				.width(el.clientWidth)
				.height(el.clientHeight)
				.nodeVal((n: GNode) => 1 + Math.min(8, n.degree) * 0.6)
				.nodeColor((n: GNode) => (n.id === wanted ? accent : (TYPE_COLORS[n.type] ?? faint)))
				.nodeCanvasObjectMode(() => 'after')
				.nodeCanvasObject((n: GNode, ctx: CanvasRenderingContext2D, scale: number) => {
					const size = Math.max(3, 11 / scale);
					ctx.font = `${n.id === wanted ? '600 ' : ''}${size}px system-ui, sans-serif`;
					ctx.textAlign = 'center';
					ctx.textBaseline = 'top';
					ctx.fillStyle = text;
					ctx.fillText(n.name, n.x ?? 0, (n.y ?? 0) + 7);
				})
				.linkColor((l: GLink) => colorOf(l.kind) + (l.kind === 'together' ? '66' : 'cc'))
				.linkWidth((l: GLink) => (l.kind === 'together' ? Math.min(4, 0.5 + l.weight * 0.4) : l.kind === 'reports-to' ? 2 : 1.4))
				.linkLineDash((l: GLink) => (l.kind === 'dotted-line' ? [4, 3] : l.kind === 'together' ? [1, 3] : null))
				.linkDirectionalArrowLength((l: GLink) => (l.kind === 'together' || kindOf(l.kind).symmetric ? 0 : 5))
				.linkDirectionalArrowRelPos(1)
				.graphData({ nodes: next.nodes.map((n) => ({ ...n })), links: next.links.map((l) => ({ ...l })) });
		});
		return () => {
			cancelled = true;
		};
	});

	// Leaving the network view takes its canvas with it.
	$effect(() => {
		if (view === 'network') return;
		resize?.disconnect();
		resize = null;
		graph?._destructor?.();
		graph = null;
	});
	onDestroy(() => {
		resize?.disconnect();
		graph?._destructor?.();
	});
</script>

<svelte:head><title>{$t('Org chart')} · Kurumi</title></svelte:head>

<div class="k-page wide" data-testid="people-chart">
	<header class="k-page-header !items-start">
		<div class="min-w-0 flex-1">
			<p class="crumb"><User class="h-3.5 w-3.5" /> <a href="/people">{$t('People')}</a> ›</p>
			<h1 class="k-page-title">{$t('Org chart')}</h1>
			<p class="mt-1 text-sm text-[var(--color-text-muted)]">
				{$t('Who reports to whom, and how people are connected otherwise. Connections are added on a person’s page.')}
			</p>
		</div>
		<div class="tabs" role="tablist">
			<button role="tab" aria-selected={view === 'org'} class:on={view === 'org'} onclick={() => (view = 'org')} data-view="org">{$t('Org chart')}</button>
			<button role="tab" aria-selected={view === 'network'} class:on={view === 'network'} onclick={() => (view = 'network')} data-view="network">{$t('Network')}</button>
		</div>
	</header>

	{#if view === 'org'}
		{#if chart.roots.length === 0}
			<section class="none">
				<Network class="h-8 w-8 text-[var(--color-text-faint)]" />
				<p class="text-[var(--color-text)]">{$t('No reporting lines yet.')}</p>
				<p class="max-w-md text-sm text-[var(--color-text-muted)]">
					{$t('Open a person, choose Add under Connections, and say who they report to. The chart builds up from there.')}
				</p>
				<a href="/people" class="k-btn k-btn-primary k-btn-sm mt-1 no-underline">{$t('Open People')}</a>
			</section>
		{:else}
			<div class="scroll">
				{#each chart.roots as root (root.person.id)}
					<div class="tree" data-testid="org-tree">
						<ul>
							{@render branch(root, 0)}
						</ul>
					</div>
				{/each}
			</div>
			{#if chart.unplaced.length > 0}
				<details class="unplaced">
					<summary>{$t.n(chart.unplaced.length, '{n} person in no reporting line', '{n} people in no reporting line')}</summary>
					<p>
						{#each chart.unplaced as person (person.id)}
							<a href="/people/{encodeURIComponent(person.name)}">{person.name}</a>
						{/each}
					</p>
				</details>
			{/if}
		{/if}
	{:else}
		<div class="network-tools">
			<label class="flex items-center gap-2 text-sm text-[var(--color-text)]">
				<input type="checkbox" class="k-switch" bind:checked={together} data-together />
				{$t('Also people who turn up in the same notes')}
			</label>
			<label class="flex items-center gap-2 text-sm text-[var(--color-text)]">
				<input type="checkbox" class="k-switch" bind:checked={everything} data-everything />
				{$t('Organizations, projects and topics too')}
			</label>
			<span class="flex-1"></span>
			<ul class="legend" aria-label={$t('Kinds of connection')}>
				{#each typesShown as type (type)}
					<li><span class="dot" style="background: {TYPE_COLORS[type]}"></span>{$t(TYPE_NAMES[type] ?? type)}</li>
				{/each}
				{#each kindsShown as kind (kind)}
					<li><span class="line" class:dashed={kind === 'dotted-line'} style="border-color: {colorOf(kind)}"></span>{$t(kindOf(kind).out)}</li>
				{/each}
				{#if data.links.some((l) => l.kind === 'together')}
					<li><span class="line dotted" style="border-color: {COLORS.together}"></span>{$t('In the same notes')}</li>
				{/if}
			</ul>
		</div>
		{#if data.nodes.length === 0}
			<section class="none">
				<Network class="h-8 w-8 text-[var(--color-text-faint)]" />
				<p class="text-[var(--color-text)]">{$t('No connections yet.')}</p>
				<p class="max-w-md text-sm text-[var(--color-text-muted)]">
					{$t('Add connections on a person’s page, or switch on the people who turn up in the same notes to see who you write about together.')}
				</p>
			</section>
		{/if}
		<div class="network" class:empty={data.nodes.length === 0} bind:this={holder} data-testid="people-network" data-nodes={data.nodes.length} data-links={data.links.length}></div>
	{/if}
</div>

{#snippet branch(node: OrgNode, depth: number)}
	{@const open = isOpen(node, depth)}
	{@const side = dotted.get(node.person.id) ?? []}
	<li>
		<div class="card" class:focus={node.person.name.toLowerCase() === focus} data-person={node.person.name}>
			<a href="/people/{encodeURIComponent(node.person.name)}" class="name">{node.person.name}</a>
			{#if node.person.title}<span class="role">{node.person.title}</span>{/if}
			{#if side.length}
				<span class="side" title={$t(kindOf('dotted-line').out)}>⋯ {side.map((p) => p.name).join(', ')}</span>
			{/if}
			{#if node.reports.length > 0}
				<button class="fold" onclick={() => toggle(node, depth)} aria-expanded={open} aria-label={open ? $t('Hide the people below {name}', { name: node.person.name }) : $t('Show the people below {name}', { name: node.person.name })}>
					{#if open}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}{node.size}
				</button>
			{/if}
		</div>
		{#if open && node.reports.length > 0}
			<ul>
				{#each node.reports as report (report.person.id)}
					{@render branch(report, depth + 1)}
				{/each}
			</ul>
		{/if}
	</li>
{/snippet}

<style>
	.wide {
		max-width: none;
	}

	.crumb {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.75rem;
		color: var(--color-text-faint);
	}

	.crumb a {
		color: inherit;
	}

	.tabs {
		display: flex;
		flex-shrink: 0;
		padding: 0.125rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.tabs button {
		padding: 0.25rem 0.75rem;
		border-radius: calc(var(--radius-md) - 2px);
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	.tabs button.on {
		background: var(--color-bg-secondary);
		font-weight: 500;
		color: var(--color-text);
	}

	.none {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		padding: 3rem 1rem;
		text-align: center;
	}

	/* The tree: each level a row, joined by lines drawn with the items' own edges. */
	.scroll {
		overflow-x: auto;
		padding-bottom: 1rem;
	}

	.tree {
		display: inline-block;
		min-width: 100%;
		margin-bottom: 1.5rem;
	}

	.tree ul {
		position: relative;
		display: flex;
		justify-content: center;
		margin: 0;
		padding: 1.25rem 0 0;
		list-style: none;
	}

	.tree > ul {
		padding-top: 0;
	}

	.tree li {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 1.25rem 0.375rem 0;
	}

	.tree > ul > li {
		padding-top: 0;
	}

	.tree li::before,
	.tree li::after {
		content: '';
		position: absolute;
		top: 0;
		right: 50%;
		width: 50%;
		height: 1.25rem;
		border-top: 1px solid var(--color-border-strong, var(--color-border));
	}

	.tree li::after {
		right: auto;
		left: 50%;
		border-left: 1px solid var(--color-border-strong, var(--color-border));
	}

	.tree li:first-child::before,
	.tree li:last-child::after {
		border-top: 0;
	}

	.tree li:only-child::before {
		display: none;
	}

	.tree > ul > li::before,
	.tree > ul > li::after {
		display: none;
	}

	.tree ul ul::before {
		content: '';
		position: absolute;
		top: 0;
		left: 50%;
		height: 1.25rem;
		border-left: 1px solid var(--color-border-strong, var(--color-border));
	}

	.card {
		display: grid;
		justify-items: center;
		gap: 0.0625rem;
		min-width: 7.5rem;
		max-width: 11rem;
		padding: 0.4375rem 0.625rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		text-align: center;
	}

	.card.focus {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 30%, transparent);
	}

	.card .name {
		font-size: 0.8125rem;
		font-weight: 500;
		color: var(--color-text);
		text-decoration: none;
	}

	.card .name:hover {
		text-decoration: underline;
	}

	.card .role,
	.card .side {
		font-size: 0.6875rem;
		line-height: 1.3;
		color: var(--color-text-muted);
	}

	.card .side {
		color: var(--color-text-faint);
	}

	.fold {
		display: inline-flex;
		align-items: center;
		gap: 0.125rem;
		margin-top: 0.1875rem;
		padding: 0 0.375rem;
		border-radius: 999px;
		background: var(--color-bg-secondary);
		font-size: 0.6875rem;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
	}

	.unplaced {
		margin-top: 0.5rem;
		font-size: 0.875rem;
		color: var(--color-text-muted);
	}

	.unplaced summary {
		cursor: pointer;
	}

	.unplaced p {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.875rem;
		margin-top: 0.5rem;
	}

	.unplaced a {
		color: var(--color-text);
	}

	.network-tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		margin-bottom: 0.5rem;
	}

	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.875rem;
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.legend li {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}

	.line {
		width: 1.25rem;
		border-top: 2px solid;
	}

	.dot {
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 999px;
	}

	.line.dashed {
		border-top-style: dashed;
	}

	.line.dotted {
		border-top-style: dotted;
	}

	.network {
		height: calc(100vh - 14rem);
		min-height: 22rem;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.network.empty {
		display: none;
	}
</style>
