/**
 * The OpenAPI 3.1 document of the Hotaru API (SI-558), made from the capability list and its zod
 * schemas, so it can't drift from what the server checks and the client sends.
 */
import { z } from 'zod';
import { capabilities, type Capability } from './capabilities.ts';

type JsonSchema = Record<string, unknown>;

const jsonSchema = (schema: z.ZodType, io: 'input' | 'output'): JsonSchema => {
	const result = z.toJSONSchema(schema, {
		io,
		target: 'draft-2020-12',
		// Transforms and refinements have no JSON Schema; they are left open, not dropped.
		unrepresentable: 'any'
	}) as JsonSchema;
	// Each operation is part of one document, which says its dialect once.
	delete result.$schema;
	return result;
};

const SCOPE_TEXT: Record<Capability['scope'], string> = {
	read: 'Any token, or a logged-in browser.',
	cron: 'A `cron` or `write` token, or a logged-in browser.',
	subscribe: 'A `subscribe` or `write` token, or a logged-in browser.',
	write: 'A `write` token, or a logged-in browser.',
	session: 'A logged-in browser only. Tokens get 403.'
};

function parameters(capability: Capability) {
	const params: JsonSchema[] = [...capability.path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({
		name,
		in: 'path',
		required: true,
		schema: { type: 'string' }
	}));
	if (capability.query) {
		const schema = jsonSchema(capability.query, 'input');
		const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
		const required = new Set((schema.required ?? []) as string[]);
		for (const [name, property] of Object.entries(properties)) {
			const { description, ...rest } = property;
			params.push({
				name,
				in: 'query',
				required: required.has(name),
				...(description ? { description } : {}),
				schema: rest
			});
		}
	}
	return params;
}

function requestBody(capability: Capability) {
	const { body } = capability;
	if (!body) return undefined;
	if ('text' in body) {
		return { required: true, content: { [body.text as string]: { schema: { type: 'string' } } } };
	}
	return {
		required: true,
		content: { 'application/json': { schema: jsonSchema(body as z.ZodType, 'input') } }
	};
}

function responses(capability: Capability) {
	const { response } = capability;
	const status = String(capability.status ?? 200);
	const problem = {
		description: 'An error, with a message for people',
		content: {
			'application/json': {
				schema: {
					type: 'object',
					properties: { message: { type: 'string' }, error: { type: 'string' } }
				}
			}
		}
	};
	let success: JsonSchema;
	if (response === null) success = { description: 'Done, no body' };
	else if ('events' in response) {
		const events = Object.entries(response.events as Record<string, z.ZodType>);
		success = {
			description: `Server-sent events: ${events.map(([name]) => `\`${name}\``).join(', ')}. Each event's data is JSON.`,
			content: {
				'text/event-stream': {
					schema: { type: 'string' },
					'x-events': Object.fromEntries(
						events.map(([name, schema]) => [name, jsonSchema(schema, 'output')])
					)
				}
			}
		};
	} else if ('text' in response) {
		success = {
			description: 'OK',
			content: { [response.text as string]: { schema: { type: 'string' } } }
		};
	} else {
		success = {
			description: 'OK',
			content: { 'application/json': { schema: jsonSchema(response as z.ZodType, 'output') } }
		};
	}
	const limited = {
		...problem,
		description: capability.expensive
			? 'Too many requests, or too many fetches, AI calls or jobs: wait `Retry-After` seconds'
			: 'Too many requests: wait `Retry-After` seconds',
		headers: { 'Retry-After': { schema: { type: 'integer' } } }
	};
	// Only the API is rate limited, not /health.
	return capability.path.startsWith('/api/')
		? { [status]: success, '429': limited, default: problem }
		: { [status]: success, default: problem };
}

/** The OpenAPI document. `serverUrl` is where the API is served, if known. */
export function openApiDocument(options: { serverUrl?: string; version?: string } = {}) {
	const paths: Record<string, Record<string, unknown>> = {};
	for (const capability of capabilities as readonly Capability[]) {
		const operation: Record<string, unknown> = {
			operationId: capability.id,
			summary: capability.summary,
			description: `Who may call it: ${capability.admin ? 'An admin’s logged-in browser only. Tokens and other users get 403.' : SCOPE_TEXT[capability.scope]} SDK: \`client.${capability.id}()\`.`,
			tags: [capability.tag],
			'x-scope': capability.scope,
			...(capability.expensive ? { 'x-expensive': true } : {}),
			...(capability.admin ? { 'x-admin': true } : {}),
			responses: responses(capability)
		};
		const params = parameters(capability);
		if (params.length) operation.parameters = params;
		const body = requestBody(capability);
		if (body) operation.requestBody = body;
		if (capability.path === '/health') operation.security = [];
		(paths[capability.path] ??= {})[capability.method.toLowerCase()] = operation;
	}
	return {
		openapi: '3.1.0',
		info: {
			title: 'Hotaru API',
			version: options.version ?? '1',
			description:
				'Everything the Hotaru web app can do, for the CLI, the TUI, cron jobs and agents. Send a personal API token as `Authorization: Bearer hotaru_…`. Tokens are `read`, `cron` (read, and start work such as fetching a source) or `write`. The typed client is `@hotaru/sdk`.'
		},
		...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
		security: [{ token: [] }, { session: [] }],
		components: {
			securitySchemes: {
				token: { type: 'http', scheme: 'bearer', description: 'A personal API token, hotaru_…' },
				session: {
					type: 'apiKey',
					in: 'cookie',
					name: 'better-auth.session_token',
					description: 'A logged-in browser'
				}
			}
		},
		paths
	};
}
