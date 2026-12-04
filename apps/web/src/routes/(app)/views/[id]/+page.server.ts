import {
	getSavedView,
	listKeywords,
	listTagCounts,
	listTopics,
	resolveView,
	runtime
} from '@hotaru/core';
import type { ResolvedView } from '@hotaru/sdk';
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Keyword names offered while editing: those on most items first. */
const KEYWORD_OPTIONS = 300;

/**
 * A pinned view (SI-548), with today's items, and what editing it by hand chooses from: the
 * reader's tags, topics and keywords, by name. docs/views.md
 */
export const load: PageServerLoad = ({ params, locals }) => {
	const { db } = runtime();
	const userId = locals.user!.id;
	const saved = getSavedView(db, userId, params.id);
	if (!saved) error(404, 'No such view.');
	const resolved = saved.spec ? resolveView(db, userId, saved.spec) : null;
	return {
		id: saved.id,
		title: saved.title,
		spec: saved.spec,
		problems: saved.problems,
		// As the API sends it: dates as ISO strings. The pinned title, which a rename changes.
		view: resolved
			? (JSON.parse(JSON.stringify({ ...resolved, title: saved.title })) as ResolvedView)
			: null,
		tags: listTagCounts(db, userId).map((t) => t.name),
		topics: listTopics(db, userId)
			.map((t) => t.name)
			.sort((a, b) => a.localeCompare(b)),
		keywords: listKeywords(db, userId)
			.filter((k) => k.itemCount > 0)
			.sort((a, b) => b.itemCount - a.itemCount)
			.slice(0, KEYWORD_OPTIONS)
			.map((k) => k.name)
	};
};
