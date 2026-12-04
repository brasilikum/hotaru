import { decodeCursor, markAllRead, runtime } from '@hotaru/core';
import { markAllReadRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { checkFilter } from '#lib/server/score-params.ts';
import { TAG_ID } from '#lib/server/tag-param.ts';
import type { RequestHandler } from './$types';

/**
 * "Mark all as read": everything up to and including the given stream position, or without
 * `upTo` every unread item. With `arrivedBy`, only items that had arrived by then. With `tag`,
 * only items of sources with that tag; with `keyword`, only items with that keyword (SI-537); with `topic`, only items with a
 * keyword in that topic (SI-552);
 * with `minSignal`, `minFacts` or `maxHype`, only items with
 * scores in those bounds (SI-541); with `check` and `checkMin`, `checkMax` or `checkChoice`, only
 * items whose answer to that check is in them (SI-567): the filtered stream the user is looking at.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { upTo, arrivedBy, tag, keyword, topic, minSignal, minFacts, maxHype, ...checkParams } =
		await readBody(request, markAllReadRequest);
	const db = runtime().db;
	const userId = locals.user!.id;
	const cursor = upTo === undefined ? undefined : decodeCursor(upTo);
	if (upTo !== undefined && (!cursor || cursor.score !== undefined))
		error(400, 'Invalid cursor in upTo.');
	if (tag !== undefined && !TAG_ID.test(tag)) error(400, 'Invalid tag.');
	if (keyword !== undefined && !TAG_ID.test(keyword)) error(400, 'Invalid keyword.');
	if (topic !== undefined && !TAG_ID.test(topic)) error(400, 'Invalid topic.');
	const check = checkFilter({ db, userId }, checkParams)?.filter;
	const scores =
		minSignal === undefined && minFacts === undefined && maxHype === undefined && !check
			? undefined
			: { minSignal, minFacts, maxHype, check };
	const updated = markAllRead(db, userId, cursor, {
		arrivedBy: arrivedBy ? new Date(arrivedBy) : undefined,
		tagId: tag,
		keywordId: keyword,
		topicId: topic,
		scores
	});
	return json({ updated });
};
