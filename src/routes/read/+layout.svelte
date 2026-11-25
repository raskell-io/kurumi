<script lang="ts">
	import { t } from '$lib/i18n';

	let { children } = $props();
</script>

<svelte:head>
	<title>{$t('Kurumi - Read')}</title>
</svelte:head>

<div class="read-layout">
	{@render children()}
</div>

<style>
	.read-layout {
		min-height: 100%;
		background: var(--color-bg);
		max-width: 100%;
		/* clip, not hidden: hidden would make this a scroll container and
		   break the sticky top bar and the article's scroll tracking */
		overflow-x: clip;
	}
</style>
