import { runtime, searchItems } from '@hotaru/core';
import { searchQuery } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Full-text search over all of the user's items (SI-530). Offset paging. */
export const GET: RequestHandler = ({ url, locals }) => {
	const parsed = searchQuery.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) error(400, parsed.error.issues[0]?.message ?? 'Invalid search.');
	const { q, source, from, to, limit, offset, ...filters } = parsed.data;

	const results = searchItems(runtime().db, locals.user!.id, {
		...filters,
		query: q,
		sourceId: source,
		from: from ? new Date(from) : undefined,
		to: to ? new Date(to) : undefined,
		limit,
		offset
	});
	return json({
		results,
		nextOffset: results.length === limit ? offset + limit : null
	});
};
