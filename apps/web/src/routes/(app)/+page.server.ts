import {
	cursorAfter,
	encodeCursor,
	encodeStarredCursor,
	filteredCount,
	gateSettings,
	getKeyword,
	getTopic,
	listSubscriptions,
	listTagCounts,
	readingPreferences,
	runtime,
	starred,
	starredCount,
	stream,
	streamTagIds,
	unreadCount,
	withoutSortKey
} from '@hotaru/core';
import type { StreamItem } from '@hotaru/sdk';
import { apiScores, scoreParams } from '#lib/server/score-params.ts';
import { TAG_ID } from '#lib/server/tag-param.ts';
import type { StreamView } from '#lib/stream/stream.svelte.ts';
import type { PageServerLoad } from './$types';

const PAGE_SIZE = 30;

const viewOf = (show: string | null): StreamView =>
	show === 'all' || show === 'starred' || show === 'filtered' ? show : 'unread';

/**
 * The first page of the stream. Further pages come from /api/v1/stream as the reader scrolls.
 * `?tag=<id>` keeps the items of the sources with that tag (Unread and All; Starred and Filtered
 * show every item of theirs). `?keyword=<id>` keeps the items with that keyword (SI-537), also in
 * Unread and All only; a keyword that no longer exists shows the whole stream. `?topic=<id>`
 * keeps the items with any keyword of the AI's topic (SI-552), the same way. The filter offers only the tags with items in the view (unread
 * ones in Unread, within the score bounds). A tag that no longer exists shows the whole stream. `?sort=` and
 * the score bounds (SI-541) apply to Unread and All; a bad value is left out.
 */
export const load: PageServerLoad = ({ url, locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	const view = viewOf(url.searchParams.get('show'));
	const loadedAt = new Date();
	const tags = listTagCounts(db, userId).map(({ id, name }) => ({ id, name }));
	const tagParam = url.searchParams.get('tag') ?? '';
	const tag =
		view === 'starred' || view === 'filtered' || !TAG_ID.test(tagParam)
			? null
			: (tags.find((t) => t.id === tagParam) ?? null);
	const tagId = tag?.id;
	const keywordParam = url.searchParams.get('keyword') ?? '';
	const found =
		view === 'starred' || view === 'filtered' || !TAG_ID.test(keywordParam)
			? undefined
			: getKeyword(db, userId, keywordParam);
	const keyword = found ? { id: found.id, name: found.name } : null;
	const keywordId = keyword?.id;
	const topicParam = url.searchParams.get('topic') ?? '';
	const topic =
		view === 'starred' || view === 'filtered' || !TAG_ID.test(topicParam)
			? null
			: (getTopic(db, userId, topicParam) ?? null);
	const topicId = topic?.id;
	const listView = view === 'starred' || view === 'filtered';
	const { sort, scores } = listView
		? { sort: 'newest' as const, scores: undefined }
		: scoreParams(url.searchParams, { db, userId }, { strict: false });
	// The filter offers only the tags with something to show in this view, and the chosen one.
	const offered = listView
		? null
		: new Set(streamTagIds(db, userId, { unreadOnly: view === 'unread', scores }));
	const tagOptions = offered ? tags.filter((t) => offered.has(t.id) || t.id === tagId) : tags;

	let items, nextCursor: string | null;
	if (view === 'starred') {
		items = starred(db, userId, { limit: PAGE_SIZE });
		const last = items.at(-1);
		nextCursor = last && items.length === PAGE_SIZE ? encodeStarredCursor(last) : null;
	} else {
		const entries = stream(db, userId, {
			limit: PAGE_SIZE,
			unreadOnly: view === 'unread',
			filteredOnly: view === 'filtered',
			tagId,
			keywordId,
			topicId,
			sort,
			scores
		});
		const last = entries.at(-1);
		nextCursor =
			last && entries.length === PAGE_SIZE ? encodeCursor(cursorAfter(last, sort)) : null;
		items = withoutSortKey(entries);
	}

	return {
		stream: {
			// The same shape as the API's JSON (dates as strings), so pages loaded later match.
			items: JSON.parse(JSON.stringify(items)) as StreamItem[],
			nextCursor,
			unreadCount: unreadCount(db, userId, { tagId, keywordId, topicId, scores }),
			starredCount: starredCount(db, userId),
			filteredCount: filteredCount(db, userId),
			view,
			tag,
			keyword,
			topic,
			sort,
			// Flat, as the SDK's calls and the page's links take it.
			scores: apiScores(scores),
			loadedAt: loadedAt.toISOString()
		},
		tags: tagOptions,
		markReadOn: readingPreferences(db, userId).markReadOn,
		/** For the Filtered view's reasons: "worth 21 %, below 35 %". */
		gateThreshold: gateSettings(db, userId).threshold,
		hasSources: listSubscriptions(db, userId).length > 0
	};
};
