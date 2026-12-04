<!--
	@component
	Why an AI feature is off (SI-578): only admins may use this instance's OpenRouter key, so a
	reader without a key of their own gets this note, with the way to Settings → Costs, in place of
	the feature's button.
-->
<script lang="ts">
	import { KeyRound } from '@lucide/svelte';
	import { resolve } from '$app/paths';

	type Props = {
		/** What is off, as a sentence: "Claim checks are off." */
		lead?: string;
	};

	let { lead = 'AI features are off.' }: Props = $props();
</script>

<p class="ai-off" role="note">
	<KeyRound aria-hidden="true" />
	<span>
		{lead} Only admins may use this instance’s OpenRouter key.
		<a href="{resolve('/(app)/settings/costs')}#own-key">Add your own key under Settings → Costs</a
		>.
	</span>
</p>

<style>
	.ai-off {
		display: flex;
		gap: var(--space-2);
		align-items: flex-start;
		margin: 0;
		padding: var(--space-3);
		color: var(--ink-2);
		font-size: var(--text-sm);
		background: var(--night-1);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
	}

	.ai-off :global(svg) {
		flex: none;
		width: 16px;
		height: 16px;
		margin-top: 2px;
		color: var(--ink-3);
	}
</style>
