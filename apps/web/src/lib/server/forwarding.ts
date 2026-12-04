// The Readwise Reader and MyMind routes share these (SI-562): the connection's body, connecting,
// and sending an item. docs/forwarding.md
import {
	forwardConnection,
	forwardSave,
	getItem,
	IntegrationError,
	runtime,
	sendItem,
	type ForwardConnection,
	type ForwardKind,
	type SendInput
} from '@hotaru/core';
import { error, json } from '@sveltejs/kit';

/** The connection as the API shows it. The token or key is never in it. */
export const connectionBody = (connection: ForwardConnection | null) => {
	if (!connection) return { connected: false };
	const { kind, ...rest } = connection;
	void kind;
	return { connected: true, ...rest };
};

export const connectionResponse = (userId: string, kind: ForwardKind) =>
	json(connectionBody(forwardConnection(runtime().db, userId, kind)));

/** Connects, or answers 422 when the service rejects the credentials (502 when unreachable). */
export async function connectResponse(connect: () => Promise<ForwardConnection>) {
	try {
		return json(connectionBody(await connect()));
	} catch (caught) {
		if (!(caught instanceof IntegrationError)) throw caught;
		const status = caught.kind === 'unauthorized' || caught.kind === 'invalid' ? 422 : 502;
		return json({ error: 'integration', message: caught.message }, { status });
	}
}

/** GET /api/v1/items/:id/<kind>: whether the item went there. */
export function saveResponse(userId: string, itemId: string, kind: ForwardKind) {
	const { db } = runtime();
	if (!getItem(db, userId, itemId)) error(404, 'That item isn’t in your stream.');
	return json({ save: forwardSave(db, userId, itemId, kind) });
}

/**
 * POST /api/v1/items/:id/<kind>: sends the item now. 502 with the reason when the service fails;
 * the stored save says whether Hotaru tries again.
 */
export async function sendResponse(
	userId: string,
	itemId: string,
	kind: ForwardKind,
	input: SendInput
) {
	const { db } = runtime();
	const result = await sendItem(db, userId, itemId, kind, input);
	if (result.ok) return json({ save: result.save });
	if (result.reason === 'not_found') error(404, result.message);
	if (result.reason === 'not_connected') error(409, result.message);
	if (result.reason === 'no_link') error(422, result.message);
	return json(
		{ error: 'save_failed', message: result.message, save: forwardSave(db, userId, itemId, kind) },
		{ status: 502 }
	);
}
