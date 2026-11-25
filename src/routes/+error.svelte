<script lang="ts">
	import { t } from '$lib/i18n';
	import { page } from '$app/stores';
	import NotFound from '$lib/components/NotFound.svelte';
</script>

<svelte:head>
	<title>{$page.status === 404 ? $t('Not found') : $t('Something went wrong')} - Kurumi</title>
</svelte:head>

{#if $page.status === 404}
	<NotFound />
{:else}
	<NotFound
		title={$t('Something went wrong')}
		detail={$page.error?.message ? $t('This page couldn’t be shown: {message}', { message: $page.error.message }) : $t('This page couldn’t be shown.')}
	/>
{/if}
