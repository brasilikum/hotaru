import { json } from '@sveltejs/kit';
import { runtime } from '@hotaru/core';
import type { HealthResponse } from '@hotaru/sdk';
import type { RequestHandler } from './$types';

const headers = { 'cache-control': 'no-store' };

/** Liveness check: the server runs and the app database answers. */
export const GET: RequestHandler = () => {
	try {
		const { sqlite, startedAt } = runtime();
		sqlite.prepare('select 1').get();
		return json({ status: 'ok', startedAt: startedAt.toISOString() } satisfies HealthResponse, {
			headers
		});
	} catch {
		return json({ status: 'error' } satisfies HealthResponse, { status: 503, headers });
	}
};
