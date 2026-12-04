import { agentActionRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { actionJson, actionStatus, decideAction } from '#lib/server/chat.ts';
import type { RequestHandler } from './$types';

/** Confirm or cancel a change the agent asked for, or undo one it made (SI-549). */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { action } = await readBody(request, agentActionRequest);
	try {
		return json(actionJson(await decideAction(locals.user!.id, params.id, action)));
	} catch (cause) {
		const status = actionStatus(cause);
		if (status) error(status, (cause as Error).message);
		throw cause;
	}
};
