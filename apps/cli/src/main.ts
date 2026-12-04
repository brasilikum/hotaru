#!/usr/bin/env node
/** The `hotaru` binary (SI-559). Everything else is in cli.ts, so tests can run it in-process. */
import { createInterface } from 'node:readline';
import { run } from './cli.ts';

const stop = new AbortController();
// The first Ctrl-C stops `watch` and `send` cleanly; a second one quits at once.
process.once('SIGINT', () => {
	stop.abort();
	process.once('SIGINT', () => process.exit(130));
});

async function readStdin() {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8');
}

// No top-level await: the single executable runs this as CommonJS.
void run(process.argv.slice(2), {
	env: process.env,
	stdout: (text) => process.stdout.write(text),
	stderr: (text) => process.stderr.write(text),
	readStdin,
	stdinLines: () => createInterface({ input: process.stdin, crlfDelay: Infinity }),
	stdinIsTTY: process.stdin.isTTY === true,
	signal: stop.signal
}).then((code) => {
	process.exitCode = code;
});
