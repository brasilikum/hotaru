import {
	DEFAULT_SUMMARY_LANGUAGE,
	runtime,
	summarySettings,
	updateSummarySettings
} from '@hotaru/core';
import { summarySettingsRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** Your summary settings (SI-536): the language summaries are written in. */
export const GET: RequestHandler = ({ locals }) =>
	json({
		...summarySettings(runtime().db, locals.user!.id),
		defaultLanguage: DEFAULT_SUMMARY_LANGUAGE
	});

/** Changes your summary language. It applies to items summarized from then on. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const patch = await readBody(request, summarySettingsRequest);
	const settings = updateSummarySettings(runtime().db, locals.user!.id, patch);
	return json({ ...settings, defaultLanguage: DEFAULT_SUMMARY_LANGUAGE });
};
