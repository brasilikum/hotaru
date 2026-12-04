import { SavedViewError, ViewSpecError } from '@hotaru/core';
import { json } from '@sveltejs/kit';

/**
 * Runs a views call (SI-548) and answers with its result: 422 with every problem for an invalid
 * spec, 404 for another reader's view, 409 over the limit of pinned views. docs/views.md
 */
export function viewCall(call: () => unknown, status = 200): Response {
	try {
		return json(call(), { status });
	} catch (e) {
		if (e instanceof ViewSpecError)
			return json({ error: 'invalid', message: e.message, problems: e.problems }, { status: 422 });
		if (e instanceof SavedViewError)
			return json(
				{ error: e.kind, message: e.message },
				{ status: e.kind === 'not_found' ? 404 : 409 }
			);
		throw e;
	}
}
