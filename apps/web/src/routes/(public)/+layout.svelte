<script lang="ts">
	import DuskBand from '#lib/components/shell/DuskBand.svelte';
	import Mark from '#lib/components/shell/Mark.svelte';
	import UpdatePrompt from '#lib/components/shell/UpdatePrompt.svelte';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<div class="public">
	<DuskBand class="sky">
		<div class="sky-inner">
			<Mark size="lg" />
			<p>Small signals of light in the dark.</p>
		</div>
	</DuskBand>
	<main class="auth">
		{@render children()}
	</main>
	<UpdatePrompt rail={false} />
</div>

<style>
	.public {
		min-height: 100dvh;
		display: grid;
		grid-template-rows: auto 1fr;
	}

	.public :global(.sky) {
		height: clamp(200px, 34vh, 320px);
		padding-top: env(safe-area-inset-top);
	}

	.sky-inner {
		display: grid;
		place-content: center;
		justify-items: center;
		gap: var(--space-3);
		height: 100%;
		padding-bottom: var(--space-5);
		text-align: center;
	}

	.sky-inner p {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.auth {
		width: 100%;
		max-width: 24rem;
		margin: 0 auto;
		padding: var(--space-6) var(--space-4) var(--space-8);
		display: grid;
		gap: var(--space-5);
		align-content: start;
	}

	.auth :global(h1) {
		font-size: var(--text-xl);
	}

	.auth :global(form) {
		display: grid;
		gap: var(--space-4);
	}

	.auth :global(form .button) {
		margin-top: var(--space-2);
	}

	.auth :global(.links) {
		display: grid;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--ink-2);
	}
</style>
