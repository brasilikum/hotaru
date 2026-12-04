import {
	listDevices,
	PushDeviceConflict,
	PushEndpointError,
	registerDevice,
	runtime
} from '@hotaru/core';
import { registerPushDeviceRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import {
	deviceCookieValue,
	deviceFromCookie,
	PUSH_DEVICE_COOKIE
} from '#lib/server/notifications.ts';
import type { RequestHandler } from './$types';

/** The devices that get your pushes. Their push addresses and keys never leave the server. */
export const GET: RequestHandler = ({ locals }) =>
	json({ devices: listDevices(runtime().db, locals.user!.id) });

/**
 * Registers this browser's push subscription, or updates it. The browser keeps the device's id in
 * a cookie, so signing out removes the device and the next account doesn't get these pushes.
 */
export const POST: RequestHandler = async ({ request, locals, cookies }) => {
	const input = await readBody(request, registerPushDeviceRequest);
	try {
		const device = registerDevice(
			runtime().db,
			locals.user!.id,
			input,
			deviceFromCookie(cookies.get(PUSH_DEVICE_COOKIE))
		);
		cookies.set(PUSH_DEVICE_COOKIE, deviceCookieValue(device.id), {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			maxAge: 60 * 60 * 24 * 400
		});
		return json({ device }, { status: 201 });
	} catch (e) {
		if (e instanceof PushEndpointError) error(422, e.message);
		if (e instanceof PushDeviceConflict) error(409, e.message);
		throw e;
	}
};
