<script lang="ts">
	import Stream from '#lib/stream/Stream.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Stream · Hotaru</title>
</svelte:head>

<main>
	<!-- A new filter is a new stream: start over with the page's first load. -->
	{#key data.stream}
		<Stream
			init={data.stream}
			tags={data.tags}
			markReadOn={data.markReadOn}
			hasSources={data.hasSources}
			gateThreshold={data.gateThreshold}
		/>
	{/key}
</main>

<style>
	/* The grid and the masonry use the full width of the page column. */
	:global(html:is([data-stream-layout='grid'], [data-stream-layout='masonry'])) main {
		max-width: none;
	}
</style>
