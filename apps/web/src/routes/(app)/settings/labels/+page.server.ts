import {
	decodeCursor,
	encodeCursor,
	labelAgreement,
	labelDisagreements,
	runtime
} from '@hotaru/core';
import type { PageServerLoad } from './$types';

const PAGE = 30;

/**
 * Your labels against the AI's scores (SI-545): how often the AI agrees, and the items where it
 * doesn't, most recently labeled first. docs/labels.md
 */
export const load: PageServerLoad = ({ locals, url }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	const cursor = decodeCursor(url.searchParams.get('after'));
	const items = labelDisagreements(db, userId, {
		limit: PAGE,
		after: cursor && { labeledAt: cursor.publishedAt, itemId: cursor.itemId }
	});
	const last = items.at(-1);
	return {
		agreement: labelAgreement(db, userId),
		items: items.map((item) => ({
			itemId: item.itemId,
			title: item.title,
			sourceTitle: item.sourceTitle,
			labeledAt: item.labeledAt!,
			verdicts: item.verdicts
		})),
		next:
			last && items.length === PAGE
				? encodeCursor({ publishedAt: last.labeledAt!, itemId: last.itemId })
				: null,
		paged: Boolean(cursor)
	};
};
