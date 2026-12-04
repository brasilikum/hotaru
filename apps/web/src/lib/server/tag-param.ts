import { error } from '@sveltejs/kit';

/** A tag's id as the stream's endpoints take it: word characters and dashes. */
export const TAG_ID = /^[\w-]{1,64}$/;

/**
 * The `tag` parameter of a stream request: the id of the tag to filter by. Undefined when
 * absent; a malformed one answers 400.
 */
export function tagParam(url: URL): string | undefined {
	const tag = url.searchParams.get('tag');
	if (tag === null || tag === '') return undefined;
	if (!TAG_ID.test(tag)) error(400, 'Invalid tag.');
	return tag;
}

/**
 * The `keyword` parameter of a stream request (SI-537): the id of the keyword to filter by.
 * Undefined when absent; a malformed one answers 400. Ids look like a tag's.
 */
export function keywordParam(url: URL): string | undefined {
	const keyword = url.searchParams.get('keyword');
	if (keyword === null || keyword === '') return undefined;
	if (!TAG_ID.test(keyword)) error(400, 'Invalid keyword.');
	return keyword;
}

/**
 * The `topic` parameter of a stream request (SI-552): the id of the topic to filter by, its
 * items those with any of its keywords. Undefined when absent; a malformed one answers 400.
 */
export function topicParam(url: URL): string | undefined {
	const topic = url.searchParams.get('topic');
	if (topic === null || topic === '') return undefined;
	if (!TAG_ID.test(topic)) error(400, 'Invalid topic.');
	return topic;
}
