import { getImportJob, importJobView } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** An OPML import and the progress of its first fetch. Jobs are kept in memory until a restart. */
export const GET: RequestHandler = ({ params, locals }) => {
	const job = getImportJob(locals.user!.id, params.id);
	if (!job) error(404, 'No such import.');
	return json(importJobView(job));
};
