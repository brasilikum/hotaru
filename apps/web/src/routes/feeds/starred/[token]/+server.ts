import { createHash } from 'node:crypto';
import { runtime, starredAtom, starredFeedEntries, verifyFeedToken } from '@hotaru/core';
import type { RequestHandler } from './$types';

/**
 * The user's starred items as an Atom feed, for n8n and other feed readers (SI-529). Public: the
 * secret token in the URL is the only credential. A wrong token gets a plain 404, the same as a
 * URL that never existed. Settings → Starred feed creates, rotates and turns off the token.
 */
export const GET: RequestHandler = ({ params, url, request }) => {
	const db = runtime().db;
	const owner = verifyFeedToken(db, 'starred', params.token);
	if (!owner) {
		return new Response('Not found', {
			status: 404,
			headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
		});
	}

	const body = starredAtom(starredFeedEntries(db, owner.userId), {
		id: `urn:hotaru:${url.host}:starred:${owner.userId}`,
		selfUrl: url.href,
		viewUrl: new URL('/?show=starred', url).href,
		itemUrl: (id) => new URL(`/items/${encodeURIComponent(id)}`, url).href
	});

	// Feed readers poll; an unchanged feed costs them a 304 instead of the whole document.
	const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
	const headers = {
		etag,
		// Private: the URL is a secret, so no shared cache may keep the feed.
		'cache-control': 'private, no-cache',
		'referrer-policy': 'no-referrer'
	};
	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers });
	}
	return new Response(body, {
		headers: { ...headers, 'content-type': 'application/atom+xml; charset=utf-8' }
	});
};
