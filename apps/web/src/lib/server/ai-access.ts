import { NO_MODEL_KEY_MESSAGE } from '@hotaru/core';
import { json } from '@sveltejs/kit';

/**
 * The answer to an AI request from someone who may not use AI (SI-578): no admin, and no OpenRouter
 * key of their own. 403 with `error: 'no_key'`, which the app turns into a link to Settings → Costs.
 */
export const noModelKey = () =>
	json({ error: 'no_key', message: NO_MODEL_KEY_MESSAGE }, { status: 403 });
