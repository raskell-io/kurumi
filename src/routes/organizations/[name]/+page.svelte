<script lang="ts">
	import { page } from '$app/stores';
	import EntityPage from '$lib/components/EntityPage.svelte';
</script>

{#key $page.params.name}
	<EntityPage type="organization" name={decodeURIComponent($page.params.name ?? '')} />
{/key}
