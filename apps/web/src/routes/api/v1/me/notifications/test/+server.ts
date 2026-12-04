import { pushTargets, runtime } from '@hotaru/core';
import { pushTestRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { notifier } from '#lib/server/notifications.ts';
import type { RequestHandler } from './$types';

/** A test notification to your devices, or one of them. Gone subscriptions are removed. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { deviceId } = await readBody(request, pushTestRequest);
	const userId = locals.user!.id;
	if (!pushTargets(runtime().db, userId, deviceId).length)
		error(
			404,
			deviceId
				? 'That device doesn’t get your notifications.'
				: 'No device gets your notifications yet.'
		);
	return json(await notifier().test(userId, deviceId));
};
