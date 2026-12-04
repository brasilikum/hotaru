// Checks the cost ledger against OpenRouter's own numbers for the API key (SI-534).
//
//   pnpm costs check
//       Compares this month's ledger (UTC) with OpenRouter's `usage_monthly` for
//       OPENROUTER_API_KEY, and today's with `usage_daily`. Exits 1 when they differ by more
//       than 5 % (and more than a cent). Only meaningful when the key is used by Hotaru alone.
//
// Uses DATABASE_PATH, else apps/web/data/hotaru.db, like the app.
import { parseArgs } from 'node:util';
import { startOfDay, startOfMonth } from '../src/ai/calendar.ts';
import { instanceSpentSince } from '../src/ai/ledger.ts';
import { openRouterKeyUsage } from '../src/ai/openrouter.ts';
import { startRuntime, stopRuntime } from '../src/runtime.ts';

const TOLERANCE = 0.05;

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: { help: { type: 'boolean', short: 'h', default: false } }
});

if (values.help || positionals[0] !== 'check') {
	console.log('Usage:\n  costs check');
	process.exit(values.help ? 0 : 1);
}

const { db } = startRuntime();
try {
	const now = new Date();
	const key = await openRouterKeyUsage();
	let ok = true;
	for (const [label, since, theirs] of [
		['This month (UTC)', startOfMonth(now, 'UTC'), key.monthlyUsd],
		['Today (UTC)', startOfDay(now, 'UTC'), key.dailyUsd]
	] as const) {
		const ours = instanceSpentSince(db, since);
		const diff = ours.costUsd - theirs;
		const share = theirs ? Math.abs(diff) / theirs : ours.costUsd ? 1 : 0;
		const within = share <= TOLERANCE || Math.abs(diff) < 0.01;
		ok &&= within;
		console.log(
			`${label}: ledger $${ours.costUsd.toFixed(4)} in ${ours.calls} calls, ` +
				`OpenRouter $${theirs.toFixed(4)}, ` +
				`${within ? 'within' : 'NOT within'} ${TOLERANCE * 100} % (${(share * 100).toFixed(1)} %)`
		);
	}
	if (key.limitUsd !== null)
		console.log(`Key limit: $${key.limitUsd}, $${(key.limitRemainingUsd ?? 0).toFixed(2)} left.`);
	process.exitCode = ok ? 0 : 1;
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
} finally {
	await stopRuntime();
}
