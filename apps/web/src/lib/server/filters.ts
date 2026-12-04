import { FilterError, type FilterRuleInput } from '@hotaru/core';
import type { CreateFilterRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';

const STATUS = { not_found: 404, invalid: 422, too_many: 422 } as const;

/** Runs a filter rule change and answers with its result, or with the FilterError as JSON. */
export function filterChange(change: () => unknown, status = 200): Response {
	try {
		return json(change(), { status });
	} catch (e) {
		if (!(e instanceof FilterError)) throw e;
		return json({ error: e.kind, message: e.message }, { status: STATUS[e.kind] });
	}
}

/** The API's rule (ISO dates) as core takes it. */
export function ruleInput<T extends Partial<CreateFilterRequest>>(
	input: T
): Omit<T, 'expiresAt'> & Pick<Partial<FilterRuleInput>, 'expiresAt'> {
	const { expiresAt, ...rest } = input;
	return {
		...rest,
		...(expiresAt !== undefined
			? { expiresAt: expiresAt === null ? null : new Date(expiresAt) }
			: {})
	};
}
