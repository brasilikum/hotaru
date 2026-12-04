import { openApiDocument } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** This API as an OpenAPI 3.1 document, made from the SDK's capability list (SI-558). */
export const GET: RequestHandler = ({ url }) => json(openApiDocument({ serverUrl: url.origin }));
