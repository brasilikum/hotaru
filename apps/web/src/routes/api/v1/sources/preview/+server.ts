import { previewApi, previewWebPage, runtime } from '@hotaru/core';
import { sourcePreviewRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { explainSourceError } from '#lib/server/sources.ts';
import type { RequestHandler } from './$types';

/**
 * What a JSON API with a field mapping (SI-557), or a web page with a recipe (SI-556), would
 * bring, without following it. A POST because the server fetches the address. 422 when the
 * address fails or the mapping or recipe finds nothing.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { url, mapping, recipe } = await readBody(request, sourcePreviewRequest);
	const { db } = runtime();
	const userId = locals.user!.id;
	try {
		return json(
			recipe
				? await previewWebPage(db, userId, { url, recipe })
				: await previewApi(db, userId, { url, mapping: mapping! })
		);
	} catch (e) {
		const message = explainSourceError(e);
		if (message) error(422, message);
		throw e;
	}
};
