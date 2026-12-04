import { error } from '@sveltejs/kit';

/** The part of a zod schema readBody() needs, so the web app doesn't depend on zod itself. */
interface Schema<T> {
	safeParse(
		value: unknown
	): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
}

/** Reads a JSON request body and validates it. Answers 400 with the first problem otherwise. */
export async function readBody<T>(request: Request, schema: Schema<T>): Promise<T> {
	const body = await request.json().catch(() => error(400, 'The request body must be JSON.'));
	const parsed = schema.safeParse(body);
	if (!parsed.success) error(400, parsed.error.issues[0]?.message ?? 'Invalid request body.');
	return parsed.data;
}
