/**
 * `pnpm dev:faux`: the whole app on this machine with a fake model, so it needs no API key and
 * costs nothing (SI-561). It starts the e2e tests' fake OpenRouter (e2e/fake-openrouter.ts), which
 * answers the gate, scores, keywords, topics, summaries, same-story and claim checks and the
 * agent chat with made-up but well-formed answers, then the dev server pointed at it.
 *
 * Its own database (data/faux/), so the fake summaries and scores never mix with real ones.
 * Feeds are still fetched from the internet. Arguments go to `vite dev`, such as --port.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.FAKE_OPENROUTER_PORT) || 4197;
const fakeUrl = `http://127.0.0.1:${port}`;

const env: NodeJS.ProcessEnv = {
	...process.env,
	FAKE_OPENROUTER_PORT: String(port),
	OPENROUTER_BASE_URL: fakeUrl,
	// Never sent anywhere but the fake. It only has to be there: without a key the stages don't run.
	OPENROUTER_API_KEY: 'faux-local-only',
	// The fake streams the chat in OpenAI's format, which this model uses on OpenRouter.
	CHAT_MODEL: 'deepseek/deepseek-v4.1-flash',
	DATABASE_PATH: process.env.DATABASE_PATH || './data/faux/hotaru.db'
};

const children: ChildProcess[] = [];
let stopping = false;
const stop = (code: number) => {
	stopping = true;
	for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
	process.exit(code);
};
process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));

const fake = spawn(process.execPath, ['e2e/fake-openrouter.ts'], {
	cwd: root,
	env,
	stdio: 'inherit'
});
children.push(fake);
fake.on('exit', (code) => {
	if (stopping) return;
	console.error(
		`The fake model stopped (exit ${code}). Is port ${port} taken? FAKE_OPENROUTER_PORT picks another.`
	);
	stop(1);
});

// The fake answers GET with 200 once it listens.
for (let tries = 0; ; tries++) {
	try {
		if ((await fetch(fakeUrl)).ok) break;
	} catch {
		// Not listening yet.
	}
	if (tries === 50) {
		console.error(`The fake model didn't start on ${fakeUrl}.`);
		stop(1);
	}
	await new Promise((resolve) => setTimeout(resolve, 100));
}

console.error(
	`Fake model on ${fakeUrl}. Database: ${env.DATABASE_PATH} (in apps/web). No API key, no costs.`
);
// `pnpm dev:faux -- --port 5199` passes the `--` along; vite would ignore what follows it.
const args = process.argv.slice(2).filter((arg, i) => !(i === 0 && arg === '--'));
const dev = spawn('pnpm', ['exec', 'vite', 'dev', ...args], {
	cwd: root,
	env,
	stdio: 'inherit'
});
children.push(dev);
dev.on('exit', (code) => stop(code ?? 0));
