import { building } from '$app/env';
import { authSettings, startPipeline, startRuntime, stopRuntime } from '@hotaru/core';
import { sequence, type Handle, type ServerInit } from '@sveltejs/kit/hooks';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { getAuth } from '#lib/server/auth.ts';
import { guard, identity } from '#lib/server/guard.ts';

// The web server is the one process that runs the core runtime:
// docs/architecture/decisions/ADR-0001-one-process-runs-web-app-and-pipeline.md
export const init: ServerInit = async () => {
	// Fails the start (and so the deploy's health check) when the auth settings are missing.
	authSettings();
	// The scheduler fetches the sources that are due (SI-522). SCHEDULER_ENABLED=false turns it off.
	startRuntime({ scheduler: process.env.SCHEDULER_ENABLED !== 'false' });
	// The AI item pipeline on durable.db (SI-533). PIPELINE_ENABLED=false turns it off.
	if (process.env.PIPELINE_ENABLED !== 'false') await startPipeline();
	// adapter-node emits this on SIGTERM and SIGINT, after the server stopped taking requests.
	// Closing the pipeline aborts the running stage cleanly, so a deploy doesn't count as a crash
	// and its batch resumes at the next start (docs/pipeline.md).
	process.once('sveltekit:shutdown', () => void stopRuntime());
};

const FRAME_SOURCES = ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'];

const headers: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	// A personal instance: no page belongs in a search index (see also static/robots.txt).
	response.headers.set('x-robots-tag', 'noindex, nofollow');
	// Frames: only the video players that feed content may embed (EMBED_HOSTS in
	// packages/core/src/feeds/normalize.ts), and YouTube only from its no-cookie host.
	// Nothing else is restricted here yet.
	response.headers.set('content-security-policy', `frame-src ${FRAME_SOURCES.join(' ')}`);
	return response;
};

/** Better Auth's own endpoints under /api/auth. */
const authApi: Handle = ({ event, resolve }) =>
	svelteKitHandler({ auth: getAuth(), event, resolve, building });

export const handle = sequence(headers, authApi, identity, guard);
