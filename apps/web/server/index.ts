// The production server (SI-583): adapter-node's own server (port, socket activation, graceful
// shutdown, the `sveltekit:shutdown` event hooks.server.ts listens for), with one change: the
// files in fresh.ts get headers that keep browsers and CDNs from serving them stale. Started by
// docker-entrypoint.sh and the e2e tests. Node runs the TypeScript as it is.
import { server } from '../build/index.js';
import { neverStale } from './fresh.ts';

// Before adapter-node's own listener, which answers static files without these headers.
server.prependListener('request', neverStale);
