import {
	getImportJob,
	importJobView,
	latestImportJob,
	listSubscriptions,
	runtime
} from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The import shown (?job=, else the latest) and the export. Imports go through /api/v1/opml. */
export const load: PageServerLoad = ({ locals, url }) => {
	const userId = locals.user!.id;
	const requested = url.searchParams.get('job');
	const job = requested ? getImportJob(userId, requested) : latestImportJob(userId);
	return {
		job: job ? importJobView(job) : null,
		subscriptions: listSubscriptions(runtime().db, userId).length
	};
};
