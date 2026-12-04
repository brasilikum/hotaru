import { readwiseSendRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { saveResponse, sendResponse } from '#lib/server/forwarding.ts';
import type { RequestHandler } from './$types';

/** Whether the item went to Readwise Reader, and how (SI-562). */
export const GET: RequestHandler = ({ params, locals }) =>
	saveResponse(locals.user!.id, params.id, 'readwise');

/** Sends the item to Readwise Reader now, whatever the routing says. 502 with the reason on failure. */
export const POST: RequestHandler = async ({ params, request, locals }) =>
	sendResponse(
		locals.user!.id,
		params.id,
		'readwise',
		await readBody(request, readwiseSendRequest)
	);
