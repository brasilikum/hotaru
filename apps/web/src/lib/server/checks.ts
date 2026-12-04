import { CheckError } from '@hotaru/core';
import { json } from '@sveltejs/kit';

const STATUS = { not_found: 404, invalid: 422, too_many: 422 } as const;

/** Runs a check change and answers with its result, or with the CheckError as JSON (SI-567). */
export function checkChange(change: () => unknown, status = 200): Response {
	try {
		return json(change(), { status });
	} catch (e) {
		if (!(e instanceof CheckError)) throw e;
		return json({ error: e.kind, message: e.message }, { status: STATUS[e.kind] });
	}
}
