import { decideTasteChange, describeChange, runtime, TasteChangeError } from '@hotaru/core';
import { tasteChangeRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** Undo an applied weight change, or apply or dismiss a proposal (SI-546). */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { action } = await readBody(request, tasteChangeRequest);
	try {
		const change = decideTasteChange(runtime().db, locals.user!.id, params.id, action);
		return json({ ...change, text: describeChange(change) });
	} catch (cause) {
		if (cause instanceof TasteChangeError)
			error(cause.code === 'not_found' ? 404 : 409, cause.message);
		throw cause;
	}
};
