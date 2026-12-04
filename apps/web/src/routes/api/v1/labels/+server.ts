import {
	decodeCursor,
	encodeCursor,
	labelAgreement,
	labelDisagreements,
	runtime
} from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

const MAX_PAGE = 100;

/**
 * Your labeled items where the AI disagrees, most recently labeled first, and how often the AI
 * agrees with your labels (SI-545). The cursor is "<labeledAt ms>_<itemId>". docs/labels.md
 */
export const GET: RequestHandler = ({ url, locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	const cursorParam = url.searchParams.get('cursor');
	const cursor = cursorParam ? decodeCursor(cursorParam) : undefined;
	if (cursorParam && (!cursor || cursor.score !== undefined)) error(400, 'Invalid cursor.');
	const limit = Math.min(MAX_PAGE, Math.max(1, Number(url.searchParams.get('limit')) || 30));
	const disagreements = labelDisagreements(db, userId, {
		limit,
		after: cursor && { labeledAt: cursor.publishedAt, itemId: cursor.itemId }
	});
	const last = disagreements.at(-1);
	return json({
		agreement: labelAgreement(db, userId),
		disagreements,
		nextCursor:
			last && disagreements.length === limit
				? encodeCursor({ publishedAt: last.labeledAt!, itemId: last.itemId })
				: null
	});
};
