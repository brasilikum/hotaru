import { feedToken, revokeFeedToken, rotateFeedToken, runtime, starredCount } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The starred feed (SI-529): a public RSS feed of your starred items, opened by the secret in
// its address. Making or dropping that secret is for a logged-in browser only. docs/stream.md

/** Whether the feed is on (without its secret), and how many starred items it has. */
export const GET: RequestHandler = ({ locals }) => {
	const db = runtime().db;
	const feed = feedToken(db, locals.user!.id, 'starred');
	return json({
		feed: feed && { prefix: feed.prefix, lastUsedAt: feed.lastUsedAt, createdAt: feed.createdAt },
		starredCount: starredCount(db, locals.user!.id)
	});
};

/** Turns the feed on, or gives it a new address: the old one stops working at once. */
export const POST: RequestHandler = ({ url, locals }) => {
	const { token } = rotateFeedToken(runtime().db, locals.user!.id, 'starred');
	return json({ url: new URL(`/feeds/starred/${token}`, url).href });
};

/** Turns the feed off. */
export const DELETE: RequestHandler = ({ locals }) => {
	revokeFeedToken(runtime().db, locals.user!.id, 'starred');
	return new Response(null, { status: 204 });
};
