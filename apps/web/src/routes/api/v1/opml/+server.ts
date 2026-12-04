import { exportOpml, importJobView, OpmlError, runtime, startImport } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** The user's subscriptions as an OPML file. */
export const GET: RequestHandler = ({ locals }) => {
	const date = new Date().toISOString().slice(0, 10);
	return new Response(exportOpml(runtime().db, locals.user!.id), {
		headers: {
			'content-type': 'text/x-opml; charset=utf-8',
			'content-disposition': `attachment; filename="hotaru-subscriptions-${date}.opml"`
		}
	});
};

/**
 * Imports an OPML file, or YouTube subscriptions as Google Takeout's subscriptions.csv: the
 * request body itself, or a multipart field `file`.
 * `?tags=false` leaves out the folders, `?fetch=false` skips the first fetch.
 * Answers 202 with the import job; GET /api/v1/imports/:id follows its progress.
 */
export const POST: RequestHandler = async ({ request, url, locals }) => {
	let xml: string;
	let fileName: string | undefined;
	if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
		const file = (await request.formData()).get('file');
		if (!(file instanceof File)) error(400, 'Send the OPML file in the field "file".');
		xml = await file.text();
		fileName = file.name;
	} else {
		xml = await request.text();
		// A text body names its file in the query: a multipart upload without an Origin header,
		// as a CLI sends it, is refused by SvelteKit's CSRF check (SI-558).
		fileName = url.searchParams.get('name')?.slice(0, 200) || undefined;
	}
	if (!xml.trim()) error(400, 'The request has no OPML file.');

	try {
		const job = startImport(runtime().db, locals.user!.id, xml, {
			fileName,
			keepTags: url.searchParams.get('tags') !== 'false',
			fetch: url.searchParams.get('fetch') !== 'false'
		});
		return json(importJobView(job), {
			status: 202,
			headers: { location: `/api/v1/imports/${job.id}` }
		});
	} catch (e) {
		if (e instanceof OpmlError) error(400, e.message);
		throw e;
	}
};
