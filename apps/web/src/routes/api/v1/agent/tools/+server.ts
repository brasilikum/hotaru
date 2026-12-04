import { AGENT_TOOLS } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** The agent's tools (SI-549): name, what it does, and whether it changes anything. */
export const GET: RequestHandler = () =>
	json({
		tools: AGENT_TOOLS.map(({ name, description, kind }) => ({ name, description, kind }))
	});
