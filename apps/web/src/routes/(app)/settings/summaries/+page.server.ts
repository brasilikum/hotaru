import {
	DEFAULT_SUMMARY_LANGUAGE,
	SUMMARY_LANGUAGES,
	runtime,
	summarySettings
} from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The language of AI summaries (SI-536). Saved through /api/v1/summaries, from the page. */
export const load: PageServerLoad = ({ locals }) => ({
	settings: summarySettings(runtime().db, locals.user!.id),
	defaultLanguage: DEFAULT_SUMMARY_LANGUAGE,
	languages: Object.entries(SUMMARY_LANGUAGES).map(([code, name]) => ({
		code,
		name: code === 'original' ? 'Same as the item' : name
	}))
});
