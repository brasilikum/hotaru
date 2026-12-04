import {
	aiAccess,
	forwardConnected,
	listChecks,
	notificationSettings,
	raindropConnection,
	releaseForeignDevice,
	readingPreferences,
	runtime
} from '@hotaru/core';
import type { Check } from '@hotaru/sdk';
import { AGENT_COOKIE } from '#lib/agent/agent.ts';
import { RAIL_COOKIE } from '#lib/components/shell/rail.ts';
import { TIME_ZONE_COOKIE } from '#lib/date-settings.ts';
import { deviceFromCookie, PUSH_DEVICE_COOKIE } from '#lib/server/notifications.ts';
import { localeFromHeader, validTimeZone, type DateSettings } from '#lib/dates.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals, request, cookies }) => {
	// The browser takes these settings over as they are, so its first render matches the server's.
	// The locale comes from Accept-Language, the time zone from a cookie the browser sets.
	const dates: DateSettings = {
		format: readingPreferences(runtime().db, locals.user!.id).dateFormat,
		locale: localeFromHeader(request.headers.get('accept-language')),
		timeZone:
			validTimeZone(cookies.get(TIME_ZONE_COOKIE)) ??
			Intl.DateTimeFormat().resolvedOptions().timeZone
	};
	// The agent panel's state belongs to the device (SI-547). A cookie, so the first render has it.
	const agentOpen = cookies.get(AGENT_COOKIE) === 'open';
	// So does the rail's width on tablets and desktops: full, or collapsed to its icons.
	const railCollapsed = cookies.get(RAIL_COOKIE) === 'collapsed';
	// The user's checks (SI-567): cards everywhere show their answers. JSON, as the API sends them.
	const checks = JSON.parse(JSON.stringify(listChecks(runtime().db, locals.user!.id))) as Check[];
	// Save to Raindrop shows only once Raindrop is connected (SI-531). Connecting reloads this.
	const raindropConnected = raindropConnection(runtime().db, locals.user!.id) !== null;
	// So do the send buttons of Readwise Reader and MyMind (SI-562).
	const forwardTo = forwardConnected(runtime().db, locals.user!.id);
	// Whether the user may use AI at all (SI-578): admins on the instance's key, others only with a
	// key of their own. Saving or removing a key reloads this.
	const ai = aiAccess(runtime().db, locals.user!.id);
	// This browser's push device belongs to whoever signed in on it (SI-583). Signing out removes
	// it; this catches a session that ran out and another account signing in.
	const pushDevice = deviceFromCookie(cookies.get(PUSH_DEVICE_COOKIE));
	if (pushDevice && releaseForeignDevice(runtime().db, pushDevice, locals.user!.id))
		cookies.delete(PUSH_DEVICE_COOKIE, { path: '/' });
	// The unread count on the app icon (SI-583): the layout keeps it in step while the app is open.
	const badge = notificationSettings(runtime().db, locals.user!.id).badge;
	return {
		badge,
		user: locals.user!,
		aiAccess: ai,
		dates,
		agentOpen,
		railCollapsed,
		checks,
		raindropConnected,
		forwardTo
	};
};
