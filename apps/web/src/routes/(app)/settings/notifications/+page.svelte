<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { BellRing, Trash2 } from '@lucide/svelte';
	import type { NotificationSettingsRequest } from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Tag from '#lib/components/ui/Tag.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { dateTime } from '#lib/dates.ts';
	import { badgeSupported } from '#lib/notifications/badge.ts';
	import {
		currentSubscription,
		deviceLabel,
		isInstalled,
		pushSupport,
		subscribe,
		subscribedWith,
		subscribeProblem,
		testSummary,
		unsubscribe,
		type PushSupport
	} from '#lib/notifications/push.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const dates = dateSettings();
	const date = (d: Date | string | null) => (d ? dateTime(new Date(d), dates()) : 'Never');

	// What this browser can do is known only after hydration: until then, nothing is offered.
	let mounted = $state(false);
	let support = $state<PushSupport>('unsupported');
	let canBadge = $state(false);
	let installed = $state(false);

	/** Push on this device: the browser has a subscription with the server's key, and it's a device. */
	let pushOn = $state(false);
	let pushBusy = $state(false);
	let pushMessage = $state('');
	let testMessage = $state('');
	let testing = $state(false);
	let removing = $state<string | null>(null);

	const thisDeviceListed = $derived(data.devices.some((d) => d.id === data.thisDevice));

	onMount(async () => {
		support = pushSupport();
		canBadge = badgeSupported();
		installed = isInstalled();
		mounted = true;
		const subscription = await currentSubscription();
		if (!subscription || !thisDeviceListed) return;
		if (subscribedWith(subscription, data.settings.vapidPublicKey)) {
			pushOn = true;
			return;
		}
		// The server has a new key (docs/notifications.md): subscribe again, permission is given.
		try {
			await register();
			pushOn = true;
		} catch {
			pushOn = false;
		}
	});

	async function register() {
		const subscription = (await subscribe(data.settings.vapidPublicKey)).toJSON();
		if (!subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys.auth)
			throw new Error('The browser gave no push address.');
		const device = await api.registerPushDevice({
			endpoint: subscription.endpoint,
			keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
			label: deviceLabel()
		});
		// A new subscription (a new server key) is a new address: the old device would only fail.
		if (data.thisDevice && thisDeviceListed && data.thisDevice !== device.id)
			await api.removePushDevice(data.thisDevice).catch(() => {});
		await invalidateAll();
	}

	async function togglePush(event: Event & { currentTarget: HTMLInputElement }) {
		const on = event.currentTarget.checked;
		pushMessage = '';
		testMessage = '';
		if (on) {
			// First, in the click itself: Safari asks only from a user's gesture.
			const permission = await Notification.requestPermission();
			if (permission !== 'granted') {
				pushOn = false;
				support = pushSupport();
				if (support === 'supported')
					pushMessage = 'Notifications weren’t allowed. Turn push on again to be asked once more.';
				return;
			}
		}
		pushBusy = true;
		try {
			if (on) {
				await register();
				pushMessage = 'Push is on for this device.';
			} else {
				if (data.thisDevice && thisDeviceListed) await api.removePushDevice(data.thisDevice);
				await unsubscribe();
				await invalidateAll();
				pushMessage = 'Push is off for this device.';
			}
			pushOn = on;
		} catch (e) {
			pushOn = !on;
			pushMessage =
				subscribeProblem(e) ??
				apiMessage(
					e,
					e instanceof Error && e.message
						? e.message
						: 'Couldn’t change push for this device. Try again.'
				);
		} finally {
			pushBusy = false;
		}
	}

	async function sendTest() {
		testing = true;
		testMessage = '';
		// The service worker says when it showed the test on this device: then a missing banner is
		// the system's doing (Focus, Do Not Disturb, the browser's notification setting).
		let shownHere = false;
		const onShown = (event: MessageEvent) => {
			if ((event.data as { type?: unknown } | null)?.type !== 'hotaru:push-shown') return;
			shownHere = true;
			testMessage =
				`${testMessage} This device showed it. No banner? Check Focus or Do Not Disturb, and the system’s notification settings for this browser or app.`.trim();
		};
		navigator.serviceWorker?.addEventListener('message', onShown);
		setTimeout(() => navigator.serviceWorker?.removeEventListener('message', onShown), 30_000);
		try {
			const result = await api.testPush();
			const summary = testSummary(result);
			testMessage = shownHere ? `${summary} ${testMessage}` : summary;
			// "Last notified" and removed devices change with every test.
			await invalidateAll();
		} catch (e) {
			testMessage = apiMessage(e, 'Couldn’t send the test. Try again.');
		} finally {
			testing = false;
		}
	}

	async function removeDevice(id: string) {
		removing = id;
		try {
			await api.removePushDevice(id);
			if (id === data.thisDevice) {
				await unsubscribe();
				pushOn = false;
			}
			await invalidateAll();
		} catch (e) {
			pushMessage = apiMessage(e, 'Couldn’t remove that device. Try again.');
		} finally {
			removing = null;
		}
	}

	// The account's settings: one form per control, so a quick second change isn't dropped while
	// the first saves. Each says "Saved." for itself.
	const sourcesForm = new Submission();
	const signalForm = new Submission();
	const badgeForm = new Submission();
	const save = async (patch: NotificationSettingsRequest) => {
		await api.updateNotificationSettings(patch);
		return true as const;
	};

	const SIGNAL_OPTIONS = [
		{ value: '', label: 'Any Signal' },
		{ value: '0.25', label: 'Signal 25 or more' },
		{ value: '0.5', label: 'Signal 50 or more' },
		{ value: '0.75', label: 'Signal 75 or more' }
	];
	const signalValue = $derived(
		data.settings.minSignal === null ? '' : String(data.settings.minSignal)
	);
</script>

<svelte:head>
	<title>Notifications · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Notifications</h1>
		<p class="lede">
			New items can reach you while Hotaru is closed. Everything here is off until you turn it on,
			and several new items within a minute or two come as one notification.
		</p>
	</header>

	<section class="group" aria-labelledby="push">
		<div class="page-head">
			<h2 id="push">Push notifications</h2>
			<p class="lede">For this device. Each device you turn it on for is listed below.</p>
		</div>
		<Card class="settings">
			{#if !mounted}
				<p class="note">Checking what this browser can do…</p>
			{:else if support === 'install'}
				<div class="explain" role="note">
					<p class="label">Add Hotaru to your Home Screen first</p>
					<p class="note">
						On iPhone and iPad, notifications work only for web apps on the Home Screen (iOS 16.4 or
						later). Tap the Share button, choose <strong>Add to Home Screen</strong>, open Hotaru
						from there and come back to this page.
					</p>
				</div>
			{:else if support === 'insecure'}
				<div class="explain" role="note">
					<p class="label">Push needs a secure connection</p>
					<p class="note">
						Browsers allow notifications only on https addresses. Open Hotaru through its https
						address.
					</p>
				</div>
			{:else if support === 'denied'}
				<div class="explain" role="note">
					<p class="label">Notifications are blocked for this site</p>
					<p class="note">
						Allow them in the browser’s site settings (the icon next to the address, or the system
						settings for an installed app), then reload this page.
					</p>
				</div>
			{:else if support === 'unsupported'}
				<div class="explain" role="note">
					<p class="label">This browser can’t receive push notifications</p>
					<p class="note">
						Use a current Chrome, Edge, Firefox or Safari, or turn push on from another device.
					</p>
				</div>
			{:else}
				<Toggle
					bind:checked={pushOn}
					disabled={pushBusy}
					label="Push notifications on this device"
					hint="Your browser asks for permission the first time."
					onchange={togglePush}
				/>
			{/if}
			{#if pushMessage}<p class="status" role="status">{pushMessage}</p>{/if}
			{#if data.devices.length}
				<hr />
				<div class="test">
					<Button size="sm" loading={testing} onclick={sendTest}>
						{#snippet icon()}<BellRing />{/snippet}
						Send a test notification
					</Button>
					{#if testMessage}<p class="status" role="status">{testMessage}</p>{/if}
				</div>
			{/if}
		</Card>
	</section>

	{#if data.devices.length}
		<section class="group" aria-labelledby="devices">
			<div class="page-head">
				<h2 id="devices">Devices</h2>
				<p class="lede">These get your push notifications. Removing one turns push off there.</p>
			</div>
			<ul class="devices" aria-labelledby="devices">
				{#each data.devices as device (device.id)}
					<li>
						<span class="text">
							<span class="label">
								{device.label}
								{#if device.id === data.thisDevice}<Tag tone="signal">This device</Tag>{/if}
							</span>
							<span class="hint">
								Added {date(device.createdAt)} · Last notified {date(device.lastUsedAt)}
							</span>
						</span>
						<Button
							variant="ghost"
							size="sm"
							loading={removing === device.id}
							aria-label="Remove {device.label}"
							title="Remove"
							onclick={() => removeDevice(device.id)}
						>
							{#snippet icon()}<Trash2 />{/snippet}
						</Button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section class="group" aria-labelledby="what">
		<div class="page-head">
			<h2 id="what">What sends a push</h2>
			<p class="lede">
				For your account, on every device. Only unread items your stream shows count: nothing the
				gate filtered out or a filter muted.
			</p>
		</div>
		<Card class="settings">
			<form
				onsubmit={sourcesForm.handle((fields) =>
					save({ onlyChosenSources: fields.get('onlyChosenSources') === 'on' })
				)}
			>
				<Toggle
					name="onlyChosenSources"
					checked={data.settings.onlyChosenSources}
					label="Only for chosen sources"
					hint="Only sources you marked “Notify me”, in each source’s settings."
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				/>
				<p class="note">
					<a href={resolve('/(app)/sources')}>Choose sources</a>
				</p>
				{#if sourcesForm.message}<p role="alert">{sourcesForm.message}</p>{/if}
				{#if sourcesForm.saved}<p class="status" role="status">Saved.</p>{/if}
			</form>
			<hr />
			<form
				onsubmit={signalForm.handle((fields) => {
					const min = String(fields.get('minSignal') ?? '');
					return save({ minSignal: min ? Number(min) : null });
				})}
			>
				<label class="field">
					<span class="label">Minimum Signal</span>
					<span class="hint"
						>Only strong items notify. Items without scores don’t, with a minimum.</span
					>
					<select
						name="minSignal"
						value={signalValue}
						onchange={(event) => event.currentTarget.form?.requestSubmit()}
					>
						{#each SIGNAL_OPTIONS as option (option.value)}
							<option value={option.value}>{option.label}</option>
						{/each}
					</select>
				</label>
				{#if signalForm.message}<p role="alert">{signalForm.message}</p>{/if}
				{#if signalForm.saved}<p class="status" role="status">Saved.</p>{/if}
			</form>
		</Card>
	</section>

	<section class="group" aria-labelledby="badge">
		<div class="page-head">
			<h2 id="badge">App badge</h2>
			<p class="lede">The number of unread items on the installed app’s icon, on every device.</p>
		</div>
		<Card class="settings">
			<form onsubmit={badgeForm.handle((fields) => save({ badge: fields.get('badge') === 'on' }))}>
				<Toggle
					name="badge"
					checked={data.settings.badge}
					label="Unread count on the app icon"
					hint="It updates while Hotaru is open, and with each push notification."
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				/>
				{#if mounted && !canBadge}
					<p class="note" role="note">
						This browser can’t show a badge. Installed apps in Chrome, Edge and Safari, and Hotaru
						on the iPhone or iPad Home Screen, can.
					</p>
				{:else if mounted && !installed}
					<p class="note" role="note">The badge shows on the icon of the installed app.</p>
				{/if}
				{#if badgeForm.message}<p role="alert">{badgeForm.message}</p>{/if}
				{#if badgeForm.saved}<p class="status" role="status">Saved.</p>{/if}
			</form>
		</Card>
	</section>
</main>

<style>
	:global(.settings) {
		max-width: 36rem;
	}

	.group {
		display: grid;
		gap: var(--space-4);
	}

	hr {
		margin: var(--space-1) 0;
	}

	form {
		display: grid;
		gap: var(--space-2);
	}

	.explain {
		display: grid;
		gap: var(--space-1);
	}

	.label {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-base);
		font-weight: var(--weight-medium);
		color: var(--ink);
	}

	.hint,
	.note,
	.status {
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.test {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}

	.field {
		display: grid;
		gap: 2px;
	}

	.field select {
		margin-top: var(--space-2);
		max-width: 16rem;
	}

	.devices {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		max-width: 36rem;
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
		overflow: hidden;
	}

	.devices li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 64px;
		padding: var(--space-3) var(--space-4);
	}

	.devices li + li {
		border-top: 1px solid var(--line);
	}

	.devices .text {
		display: grid;
		flex: 1;
		gap: 2px;
		min-width: 0;
	}
</style>
