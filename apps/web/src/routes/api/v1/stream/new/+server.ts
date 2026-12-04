import { arrivedSince, runtime } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import { scoreParams } from '#lib/server/score-params.ts';
import { keywordParam, tagParam, topicParam } from '#lib/server/tag-param.ts';
import type { RequestHandler } from './$types';

/**
 * How many items reached the stream after `since` (ISO 8601): the "new items" pill. With
 * `tag=<id>`, only items of sources with that tag; with `keyword=<id>`, only items with that
 * keyword (SI-537); with `topic=<id>`, only items with a keyword in that topic (SI-552); with
 * `minSignal`, `minFacts` or `maxHype`,
 * only items with scores in those bounds (SI-541); with `check` and its bounds, only items whose
 * answer is in them (SI-567).
 */
export const GET: RequestHandler = ({ url, locals }) => {
	const since = new Date(url.searchParams.get('since') ?? '');
	if (Number.isNaN(since.getTime())) error(400, 'Pass since as an ISO 8601 date.');
	const tagId = tagParam(url);
	const keywordId = keywordParam(url);
	const topicId = topicParam(url);
	const db = runtime().db;
	const userId = locals.user!.id;
	const { scores } = scoreParams(url.searchParams, { db, userId });
	return json({ count: arrivedSince(db, userId, since, { tagId, keywordId, topicId, scores }) });
};
