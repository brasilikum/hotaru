<script lang="ts">
	import ForwardSettings from '#lib/forwarding/ForwardSettings.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<ForwardSettings
	kind="mymind"
	connection={data.connection}
	raindropConnected={data.raindropConnected}
	spaces={data.spaces}
	spacesError={data.spacesError}
	recent={data.recent}
/>
