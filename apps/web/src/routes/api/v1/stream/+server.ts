import {
	cursorAfter,
	decodeCursor,
	decodeStarredCursor,
	encodeCursor,
	encodeStarredCursor,
	filteredCount,
	runtime,
	starred,
	starredCount,
	stream,
	unreadCount,
	withoutSortKey
} from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import { scoreParams } from '#lib/server/score-params.ts';
import { keywordParam, tagParam, topicParam } from '#lib/server/tag-param.ts';
import type { RequestHandler } from './$types';

const MAX_PAGE = 100;

const flag = (value: string | null) => ['true', '1'].includes(value ?? '');

/**
 * A page of the user's stream, newest first, with cursor paging. With `starred=true`: the starred
 * items, most recently starred first; the cursor is then a position in that list. With
 * `filtered=true`: the items the AI gate filtered out (SI-539), newest first. With `tag=<id>`,
 * only the items of sources with that tag, and the unread count of those; with `keyword=<id>`,
 * only the items with that keyword (SI-537); with `topic=<id>`, only the items with a keyword
 * in that topic (SI-552). With `sort=signal`,
 * `facts` or `hype`: by that score, best first; `minSignal`, `minFacts` and `maxHype` (0–1) keep
 * only items with scores in those bounds, also in the unread count (SI-541). With `check=<id>`,
 * one of your checks (SI-567): `sort=check_high` or `check_low` sorts by its answer, and
 * `checkMin`, `checkMax` (0–1) or `checkChoice` keep only items whose answer is in those bounds.
 * Starred and Filtered take neither.
 */
export const GET: RequestHandler = ({ url, locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	const cursorParam = url.searchParams.get('cursor');
	const limit = Math.min(MAX_PAGE, Math.max(1, Number(url.searchParams.get('limit')) || 30));

	if (flag(url.searchParams.get('starred'))) {
		const after = cursorParam ? decodeStarredCursor(cursorParam) : undefined;
		if (cursorParam && !after) error(400, 'Invalid cursor.');
		const items = starred(db, userId, { after, limit });
		const last = items.at(-1);
		return json({
			items,
			nextCursor: last && items.length === limit ? encodeStarredCursor(last) : null,
			unreadCount: unreadCount(db, userId),
			starredCount: starredCount(db, userId)
		});
	}

	const after = cursorParam ? decodeCursor(cursorParam) : undefined;
	if (cursorParam && !after) error(400, 'Invalid cursor.');
	const filteredOnly = flag(url.searchParams.get('filtered'));
	// The Filtered view shows every filtered item, like Starred: no tag, no unread filter, no
	// score sort or bounds.
	const tagId = filteredOnly ? undefined : tagParam(url);
	const keywordId = filteredOnly ? undefined : keywordParam(url);
	const topicId = filteredOnly ? undefined : topicParam(url);
	const { sort, scores } = filteredOnly
		? { sort: 'newest' as const, scores: undefined }
		: scoreParams(url.searchParams, { db, userId });
	if (after && (after.score === undefined) !== (sort === 'newest'))
		error(400, 'The cursor belongs to a stream in another order.');
	const items = stream(db, userId, {
		after,
		limit,
		unreadOnly: !filteredOnly && flag(url.searchParams.get('unread')),
		tagId,
		keywordId,
		topicId,
		scores,
		sort,
		filteredOnly
	});
	const last = items.at(-1);
	return json({
		items: withoutSortKey(items),
		nextCursor: last && items.length === limit ? encodeCursor(cursorAfter(last, sort)) : null,
		unreadCount: unreadCount(db, userId, { tagId, keywordId, topicId, scores }),
		...(filteredOnly ? { filteredCount: filteredCount(db, userId) } : {})
	});
};
