import { removeDevice, runtime } from '@hotaru/core';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Stops pushes to one of your devices. Its browser subscribes again when push is turned on there. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	if (!removeDevice(runtime().db, locals.user!.id, params.id))
		error(404, 'That device doesn’t get your notifications.');
	return new Response(null, { status: 204 });
};
