<script lang="ts">
	import ForwardSettings from '#lib/forwarding/ForwardSettings.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<ForwardSettings
	kind="readwise"
	connection={data.connection}
	raindropConnected={data.raindropConnected}
	recent={data.recent}
/>
