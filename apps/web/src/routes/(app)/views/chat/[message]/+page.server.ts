import { resolveView, runtime } from '@hotaru/core';
import type { ResolvedView } from '@hotaru/sdk';
import { error } from '@sveltejs/kit';
import { chat } from '#lib/server/chat.ts';
import type { PageServerLoad } from './$types';

/**
 * The view the agent showed in a chat message (SI-548), with the items as they are now. Only the
 * chat's newest messages are kept in its view: pin a view to keep it.
 */
export const load: PageServerLoad = async ({ params, locals }) => {
	const id = Number(params.message);
	const userId = locals.user!.id;
	const message = Number.isSafeInteger(id)
		? (await chat().view(userId)).messages.find((m) => m.id === id)
		: undefined;
	if (!message?.view)
		error(
			404,
			'That view is no longer in the chat. Ask the agent again, and pin views to keep them.'
		);
	return {
		message: id,
		spec: message.view,
		view: JSON.parse(
			JSON.stringify(resolveView(runtime().db, userId, message.view))
		) as ResolvedView
	};
};
