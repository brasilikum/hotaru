import { listDevices, runtime } from '@hotaru/core';
import {
	deviceFromCookie,
	notificationSettingsJson,
	PUSH_DEVICE_COOKIE
} from '#lib/server/notifications.ts';
import type { PageServerLoad } from './$types';

/** The app badge and push settings, the devices, and which one is this browser (SI-583). */
export const load: PageServerLoad = ({ locals, cookies }) => {
	const userId = locals.user!.id;
	return {
		settings: notificationSettingsJson(userId),
		devices: listDevices(runtime().db, userId),
		thisDevice: deviceFromCookie(cookies.get(PUSH_DEVICE_COOKIE))
	};
};
