import { KeywordError } from '@hotaru/core';
import { json } from '@sveltejs/kit';

const STATUS = { not_found: 404, invalid: 422, conflict: 409, too_many: 422 } as const;

/**
 * Runs a keyword change and answers with the keyword, or with the KeywordError as JSON. A 409
 * carries `conflict`: the keyword that already has the name, so the client can offer to merge.
 */
export function keywordChange(change: () => unknown, status = 200): Response {
	try {
		return json({ keyword: change() }, { status });
	} catch (e) {
		if (!(e instanceof KeywordError)) throw e;
		return json(
			{ error: e.kind, message: e.message, ...(e.conflict ? { conflict: e.conflict } : {}) },
			{ status: STATUS[e.kind] }
		);
	}
}
