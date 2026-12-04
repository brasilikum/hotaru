import { exportAccount, runtime } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import { chatJson } from '#lib/server/chat.ts';
import type { RequestHandler } from './$types';

/**
 * Everything Hotaru keeps for you as one JSON file (SI-563, GDPR): your account, the sources you
 * follow, your items with your state on them, every row you own, and your agent chat's messages.
 * Tokens and connections come without their secrets. docs/accounts.md#export
 */
export const GET: RequestHandler = async ({ locals }) => {
	const { db, chat } = runtime();
	const userId = locals.user!.id;
	const now = new Date();
	const messages = chat ? chatJson(await chat.view(userId)).messages : [];
	const day = now.toISOString().slice(0, 10);
	return json(
		{ ...exportAccount(db, userId, now), chat: messages },
		{ headers: { 'content-disposition': `attachment; filename="hotaru-export-${day}.json"` } }
	);
};
