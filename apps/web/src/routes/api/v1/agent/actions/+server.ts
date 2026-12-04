import { AGENT_ACTION_STATUSES, listAgentActions, runtime } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import { actionJson } from '#lib/server/chat.ts';
import type { RequestHandler } from './$types';

/**
 * The changes the agent made or asked to make (SI-549), newest first. `?status=pending` for
 * those waiting for you. docs/agent-tools.md
 */
export const GET: RequestHandler = ({ url, locals }) => {
	const status = AGENT_ACTION_STATUSES.find((s) => s === url.searchParams.get('status'));
	const limit = Number(url.searchParams.get('limit')) || 50;
	return json({
		actions: listAgentActions(runtime().db, locals.user!.id, { status, limit }).map(actionJson)
	});
};
