<!--
	@component
	The agent chat (SI-547): your one durable conversation with the agent, next to the page. Every
	open page follows it live through /api/v1/chat/events (client.chatEvents), so two tabs show the same chat, and it's
	still there after the server restarts. The agent's tool calls show folded in the transcript, and
	changes it asks to make wait here for Confirm (SI-549). docs/chat.md, docs/agent-tools.md
-->
<script lang="ts">
	import { HotaruApiError, reduceChatEvent, type ChatResponse } from '@hotaru/sdk';
	import { Check, LayoutDashboard, MessageSquareQuote, Send, Wrench, X } from '@lucide/svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { onMount, tick } from 'svelte';
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { keepDraft, readDraft } from './draft.ts';
	import { quotes } from './quote.svelte.ts';
	import { api } from '#lib/stream/stream.svelte.ts';

	type Props = {
		/** Closes the panel. */
		onclose: () => void;
	};

	let { onclose }: Props = $props();

	/** The same as MAX_CHAT_MESSAGE_LENGTH in @hotaru/core's chat.ts. */
	const MAX_LENGTH = 4000;

	let chat = $state<ChatResponse | null>(null);
	let draft = $state('');
	let sending = $state(false);
	let problem = $state('');
	let list = $state<HTMLElement>();
	let input = $state<HTMLTextAreaElement>();

	/** Keeps the newest message in view while the reader is at the bottom. */
	async function follow() {
		const element = list;
		if (!element) return;
		const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
		await tick();
		if (atBottom || !chat?.messages.length) element.scrollTop = element.scrollHeight;
	}

	/**
	 * The Markdown renderer (SI-584), loaded with the panel: sanitize-html is too big for every
	 * page. Until it's here, answers show as plain text.
	 */
	let renderMarkdown = $state<typeof import('./markdown.ts').renderMarkdown>();

	onMount(() => {
		// The answers change height when it's here: keep the newest in view. If it can't load (an
		// old page after a deploy), they stay plain text.
		import('./markdown.ts').then(
			(module) => {
				renderMarkdown = module.renderMarkdown;
				void follow();
			},
			() => {}
		);
		// A message half written before a reload (SI-581).
		draft ||= readDraft(page.data.user.id);
		restored = true;
		input?.focus();
		// The first event carries the whole chat; until it comes, ask once.
		api.chat().then(
			(view) => {
				chat ??= view;
				void follow();
			},
			() => {}
		);
		const events = new AbortController();
		void api.chatEvents({
			on: {
				chat: (view) => {
					chat = reduceChatEvent(chat, view);
					showNewView(chat);
					void follow();
				}
			},
			signal: events.signal
		});
		return () => events.abort();
	});

	// Only once the kept message is back, so the empty start doesn't erase it.
	let restored = $state(false);
	$effect(() => {
		if (restored) keepDraft(page.data.user.id, draft);
	});

	/**
	 * A view the agent shows (SI-548) opens next to the chat, in the page. Only one that arrives
	 * while the panel is open: opening the panel on an old chat doesn't take the reader anywhere.
	 */
	let newestSeen: number | null = null;
	function showNewView(view: ChatResponse) {
		const newest = view.messages.at(-1)?.id ?? 0;
		if (newestSeen === null) {
			newestSeen = newest;
			return;
		}
		const shown = view.messages.findLast((m) => m.view && m.id > newestSeen!);
		newestSeen = Math.max(newestSeen, newest);
		if (shown) void goto(viewHref(shown.id));
	}

	const viewHref = (id: number) => resolve('/(app)/views/chat/[message]', { message: String(id) });

	// An item sent here while the panel is open: the reader writes about it next.
	let seenRequests = quotes.requests;
	$effect(() => {
		if (quotes.requests === seenRequests) return;
		seenRequests = quotes.requests;
		input?.focus();
	});

	async function send(event?: SubmitEvent) {
		event?.preventDefault();
		const text = draft.trim();
		if (!text || sending) return;
		sending = true;
		problem = '';
		try {
			const sent = quotes.items.map((q) => q.itemId);
			await api.sendChat(text, crypto.randomUUID(), sent.length ? sent : undefined);
			draft = '';
			// Only what went out; an item sent meanwhile stays for the next message.
			for (const itemId of sent) quotes.remove(itemId);
		} catch (e) {
			problem =
				e instanceof HotaruApiError
					? (e.detail ?? e.message)
					: 'Couldn’t send that. Check the connection and try again.';
		} finally {
			sending = false;
			input?.focus();
		}
	}

	/** A tool's name for people: update_keyword → "Update keyword". */
	const toolLabel = (name = '') =>
		name.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

	let deciding = $state<string | null>(null);

	/** Confirm or cancel a change the agent asked for. The next event shows the outcome. */
	async function decide(id: string, action: 'confirm' | 'cancel') {
		deciding = id;
		problem = '';
		try {
			await api.decideAgentAction(id, action);
		} catch (e) {
			problem =
				e instanceof HotaruApiError
					? (e.detail ?? e.message)
					: 'Couldn’t do that. Check the connection and try again.';
		} finally {
			deciding = null;
		}
	}

	function keydown(event: KeyboardEvent) {
		// Enter sends; Shift+Enter starts a new line.
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			void send();
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			onclose();
		}
	}

	const id = $props.id();
</script>

<!-- The agent's answer as a little Markdown (SI-584); the same while it's written, so it doesn't jump when done. -->
{#snippet answer(text: string)}
	{#if renderMarkdown}
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized with sanitize-html in renderMarkdown (markdown.ts) -->
		<div class="md">{@html renderMarkdown(text, page.url.origin)}</div>
	{:else}
		<div class="md plain">{text}</div>
	{/if}
{/snippet}

<section class="chat" aria-labelledby="{id}-title">
	<header>
		<h2 id="{id}-title">Agent</h2>
		<Button
			variant="ghost"
			size="sm"
			aria-label="Close the agent"
			title="Close (a)"
			onclick={onclose}
		>
			{#snippet icon()}<X />{/snippet}
		</Button>
	</header>

	<ol class="messages" aria-label="Messages" aria-live="polite" bind:this={list}>
		{#if chat && !chat.messages.length && !chat.busy}
			<li class="hint">
				Ask about your items, or tell the agent what you want more or less of: it changes keywords,
				sources and filters for you. Every change can be undone under Settings → Tools.
			</li>
		{/if}
		{#each chat?.messages ?? [] as message (message.id)}
			{#if message.role === 'tool'}
				<li class={['tool', message.isError && 'error']}>
					<details>
						<summary>
							<Wrench aria-hidden="true" />
							{toolLabel(message.tool)}{#if message.isError}: failed{/if}
						</summary>
						<p>{message.text}</p>
					</details>
					{#if message.view}
						<a class="open-view" href={viewHref(message.id)}>
							<LayoutDashboard aria-hidden="true" />
							Open “{message.view.title}”
						</a>
					{/if}
				</li>
			{:else if message.role === 'event'}
				<li class="event">{message.text}</li>
			{:else}
				<!-- The text right after the label: white-space is kept, so no line break in between. -->
				<li class={['message', message.role]}>
					{#if message.quotes?.length}
						<ul class="quoted" aria-label="Items sent">
							{#each message.quotes as quote (quote.itemId)}
								<li>
									<a href={resolve('/(app)/items/[id]', { id: quote.itemId })}>{quote.title}</a>
									<span>{quote.source}</span>
								</li>
							{/each}
						</ul>
					{/if}
					{#if message.role === 'user'}
						<span class="visually-hidden">You: </span>{message.text}
					{:else}
						<span class="visually-hidden">Agent: </span>{@render answer(message.text)}
					{/if}
				</li>
			{/if}
		{/each}
		{#if chat?.busy}
			<li class="message assistant pending" aria-busy="true">
				<span class="visually-hidden">Agent is writing:</span>
				{#if chat.pending}{@render answer(chat.pending)}{:else}<span class="dots" aria-hidden="true"
						><span></span><span></span><span></span></span
					>{/if}
			</li>
		{/if}
	</ol>

	{#if chat?.actions.length}
		<ul class="actions" aria-label="Changes to confirm">
			{#each chat.actions as action (action.id)}
				<li>
					<p>{action.summary}?</p>
					<div class="buttons">
						<Button
							variant="primary"
							size="sm"
							loading={deciding === action.id}
							onclick={() => decide(action.id, 'confirm')}
						>
							{#snippet icon()}<Check />{/snippet}
							Confirm
						</Button>
						<Button
							variant="ghost"
							size="sm"
							disabled={deciding === action.id}
							onclick={() => decide(action.id, 'cancel')}>Cancel</Button
						>
					</div>
				</li>
			{/each}
		</ul>
	{/if}

	{#if chat?.keyRefused}
		<!-- Your own OpenRouter key was refused (SI-576): what to do, and where. -->
		<p class="failure key" role="alert">
			{chat.failure}
			<a href={resolve('/(app)/settings/costs')}>Open Settings → Costs</a>
		</p>
	{:else if chat?.failure}
		<p class="failure" role="alert">No answer: {chat.failure}</p>
	{/if}
	{#if problem}
		<p class="failure" role="alert">{problem}</p>
	{/if}

	{#if quotes.items.length}
		<ul class="chips" aria-label="Items to send">
			{#each quotes.items as quote (quote.itemId)}
				<li>
					<MessageSquareQuote aria-hidden="true" />
					<span class="title">{quote.title}</span>
					<button
						type="button"
						aria-label="Don’t send {quote.title}"
						onclick={() => quotes.remove(quote.itemId)}
					>
						<X aria-hidden="true" />
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if aiOff()}
		<div class="off"><AiOff lead="The agent is off." /></div>
	{:else}
		<form onsubmit={send}>
			<label class="field">
				<span class="visually-hidden">Message to the agent</span>
				<textarea
					bind:this={input}
					bind:value={draft}
					onkeydown={keydown}
					rows="2"
					maxlength={MAX_LENGTH}
					placeholder={quotes.items.length ? 'Ask about these items' : 'Message the agent'}
				></textarea>
			</label>
			<Button variant="primary" aria-label="Send" title="Send (Enter)" loading={sending}>
				{#snippet icon()}<Send />{/snippet}
			</Button>
		</form>
	{/if}
</section>

<style>
	.off {
		padding: var(--space-3);
		border-top: 1px solid var(--line);
	}

	.chat {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--line);
	}

	h2 {
		margin: 0;
		font-size: var(--text-md, 1rem);
	}

	.messages {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: var(--space-3);
		min-height: 0;
		margin: 0;
		padding: var(--space-4);
		overflow-y: auto;
		list-style: none;
	}

	.hint {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.message {
		max-width: 92%;
		padding: var(--space-2) var(--space-3);
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		border-radius: var(--radius-l);
	}

	.user {
		align-self: flex-end;
		color: var(--ink);
		background: var(--night-3);
	}

	.assistant {
		align-self: flex-start;
		color: var(--ink-2);
		background: var(--night-1);
		border: 1px solid var(--line);
	}

	/* An answer's Markdown (SI-584): compact, in the bubble's type. */
	/* The answer keeps its own breaks; the bubble's pre-wrap would add the template's. */
	.assistant {
		white-space: normal;
	}

	.plain {
		white-space: pre-wrap;
	}

	.md :global(ul) {
		list-style: disc;
	}

	.md :global(ol) {
		list-style: decimal;
	}

	.md :global(:is(p, ul, ol, pre)) {
		margin: 0 0 var(--space-2);
	}

	.md :global(:is(p, ul, ol, pre):last-child) {
		margin-bottom: 0;
	}

	.md :global(:is(ul, ol)) {
		padding-left: 1.25em;
	}

	.md :global(li + li) {
		margin-top: 2px;
	}

	.md :global(strong) {
		color: var(--ink);
		font-weight: var(--weight-semibold);
	}

	.md :global(pre) {
		max-width: 100%;
		padding: var(--space-2);
		overflow-x: auto;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		white-space: pre;
		overflow-wrap: normal;
		background: var(--night-0);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
	}

	.md :global(pre code) {
		padding: 0;
		font-size: inherit;
		background: none;
	}

	/* The items a message sent (SI-550): small cards above its text. */
	.quoted {
		display: grid;
		gap: var(--space-1);
		margin: 0 0 var(--space-2);
		padding: 0;
		white-space: normal;
		list-style: none;
	}

	.quoted li {
		display: grid;
		padding-left: var(--space-2);
		border-left: 2px solid var(--line-strong);
	}

	.quoted a {
		color: var(--ink);
		font-weight: var(--weight-medium, 500);
	}

	.quoted span {
		color: var(--ink-3);
		font-size: var(--text-xs);
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin: 0;
		padding: var(--space-3) var(--space-4) 0;
		list-style: none;
		border-top: 1px solid var(--line);
	}

	.chips li {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		max-width: 100%;
		padding: 2px 2px 2px var(--space-2);
		color: var(--ink-2);
		font-size: var(--text-xs);
		background: var(--night-2);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-m);
	}

	.chips :global(svg) {
		flex: none;
		width: 12px;
		height: 12px;
	}

	.chips .title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chips button {
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 22px;
		height: 22px;
		padding: 0;
		color: var(--ink-3);
		background: none;
		border: 0;
		border-radius: var(--radius-s, 4px);
		cursor: pointer;
	}

	.chips button:hover,
	.chips button:focus-visible {
		color: var(--ink);
		background: var(--night-3);
	}

	.tool {
		align-self: flex-start;
		max-width: 92%;
		color: var(--ink-3);
		font-size: var(--text-xs);
	}

	/* A quiet line in the transcript, not a section: no rule above, a small hit area. */
	.tool details {
		padding-top: 0;
		border-top: 0;
	}

	.tool summary {
		display: inline-flex;
		gap: var(--space-1);
		align-items: center;
		min-height: 0;
		color: var(--ink-3);
		font-size: var(--text-xs);
		font-weight: var(--weight-regular);
	}

	.tool summary :global(svg) {
		width: 0.9em;
		height: 0.9em;
	}

	.tool.error summary {
		color: var(--ember);
	}

	/* A view the agent showed (SI-548): opens it in the page again. */
	.open-view {
		display: inline-flex;
		gap: var(--space-1);
		align-items: center;
		margin-top: var(--space-1);
		padding: var(--space-1) var(--space-2);
		color: var(--ink);
		font-size: var(--text-xs);
		text-decoration: none;
		background: var(--night-3);
		border-radius: var(--radius-s);
	}

	.open-view:hover,
	.open-view:focus-visible {
		background: var(--night-4);
	}

	.open-view :global(svg) {
		width: 0.9em;
		height: 0.9em;
	}

	.tool p {
		margin: var(--space-1) 0 0;
		padding: var(--space-2) var(--space-3);
		color: var(--ink-2);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		background: var(--night-1);
		border-radius: var(--radius-m);
	}

	.event {
		align-self: center;
		color: var(--ink-3);
		font-size: var(--text-xs);
		text-align: center;
	}

	.actions {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: var(--space-3) var(--space-4) 0;
		list-style: none;
		border-top: 1px solid var(--line);
	}

	.actions li {
		padding: var(--space-3);
		background: var(--night-2);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-l);
	}

	.actions p {
		margin: 0 0 var(--space-2);
		font-size: var(--text-sm);
	}

	.buttons {
		display: flex;
		gap: var(--space-2);
	}

	.dots {
		display: inline-flex;
		gap: 4px;
	}

	.dots span {
		width: 5px;
		height: 5px;
		background: var(--ink-3);
		border-radius: 50%;
		animation: blink 1.2s infinite ease-in-out;
	}

	.dots span:nth-child(2) {
		animation-delay: 0.2s;
	}

	.dots span:nth-child(3) {
		animation-delay: 0.4s;
	}

	@keyframes blink {
		0%,
		80%,
		100% {
			opacity: 0.25;
		}
		40% {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dots span {
			animation: none;
		}
	}

	.failure {
		margin: 0 var(--space-4) var(--space-2);
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.failure.key {
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--ember);
		border-radius: var(--radius-m);
		color: var(--ink);
	}

	.failure.key a {
		display: inline-block;
		margin-top: var(--space-1);
	}

	form {
		display: flex;
		align-items: flex-end;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4) var(--space-4);
		border-top: 1px solid var(--line);
	}

	.field {
		flex: 1;
	}

	textarea {
		width: 100%;
		margin-top: 0;
		resize: none;
	}
</style>
