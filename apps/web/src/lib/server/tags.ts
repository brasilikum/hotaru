import { TagError } from '@hotaru/core';
import { json } from '@sveltejs/kit';

const STATUS = { not_found: 404, invalid: 422, conflict: 409, too_many: 422 } as const;

/**
 * Runs a tag change and answers with the tag, or with the TagError as JSON. A 409 carries
 * `conflict`: the tag that already has the name, so the client can offer to merge.
 */
export function tagChange(change: () => unknown, status = 200): Response {
	try {
		return json({ tag: change() }, { status });
	} catch (e) {
		if (!(e instanceof TagError)) throw e;
		return json(
			{ error: e.kind, message: e.message, ...(e.conflict ? { conflict: e.conflict } : {}) },
			{ status: STATUS[e.kind] }
		);
	}
}
