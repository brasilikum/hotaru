import { AGENT_TOOLS, listAgentActions, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * The agent's tools (SI-549): every tool it has, and every change it made or asked to make, with
 * undo. Decisions go through /api/v1/agent/actions, from the page. docs/agent-tools.md
 */
export const load: PageServerLoad = ({ locals }) => ({
	tools: AGENT_TOOLS.map(({ name, description, kind }) => ({ name, description, kind })),
	actions: listAgentActions(runtime().db, locals.user!.id, { limit: 100 })
});
