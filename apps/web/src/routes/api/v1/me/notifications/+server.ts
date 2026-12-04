import { runtime, updateNotificationSettings } from '@hotaru/core';
import { notificationSettingsRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { notificationSettingsJson } from '#lib/server/notifications.ts';
import type { RequestHandler } from './$types';

// The app badge and push notifications (SI-583). docs/notifications.md

/** The settings, with the server's VAPID public key to subscribe a browser with. */
export const GET: RequestHandler = ({ locals }) => json(notificationSettingsJson(locals.user!.id));

/** Changes some of them; unsent ones stay. A minSignal of 0 or null means any. */
export const PATCH: RequestHandler = async ({ request, locals }) => {
	const { minSignal, ...rest } = await readBody(request, notificationSettingsRequest);
	updateNotificationSettings(runtime().db, locals.user!.id, {
		...rest,
		...(minSignal === undefined ? {} : { minSignal: minSignal || null })
	});
	return json(notificationSettingsJson(locals.user!.id));
};
