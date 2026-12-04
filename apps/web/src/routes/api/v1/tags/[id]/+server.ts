import { deleteTag, getTag, renameTag, runtime } from '@hotaru/core';
import { renameTagRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { tagChange } from '#lib/server/tags.ts';
import type { RequestHandler } from './$types';

const notFound = () => error(404, 'No such tag.');

/** One tag with its source count. */
export const GET: RequestHandler = ({ params, locals }) => {
	const tag = getTag(runtime().db, locals.user!.id, params.id);
	return tag ? json({ tag }) : notFound();
};

/** Renames the tag. 409 with `conflict` when another tag has the name, unless `merge` is true. */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const { name, merge } = await readBody(request, renameTagRequest);
	return tagChange(() => renameTag(runtime().db, locals.user!.id, params.id, name, { merge }));
};

/** Removes the tag from every source. The sources stay. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	if (!deleteTag(runtime().db, locals.user!.id, params.id)) notFound();
	return new Response(null, { status: 204 });
};
