// A pipeline process for the kill -9 test in pipeline.spec.ts. Run as
// `node crash-worker.ts <hotaru.db> <durable.db> <calls.log> <hang-on-item-id>`: it takes the
// queued items through one paid stage, logs every paid call, and hangs on the given item until
// it is killed.
import { appendFileSync } from 'node:fs';
import { openDatabase } from '../../db/client.ts';
import { Pipeline } from '../pipeline.ts';
import { eachUnit, type PipelineStage } from '../stage.ts';

/** One paid call per item, logged to `log`. Hangs forever on `hangOn`. */
export function loggingStage(log: string, hangOn?: string): PipelineStage {
	return {
		name: 'summarize',
		label: 'Summarize',
		scope: 'item',
		paid: true,
		defaultEnabled: true,
		run: (context, units) =>
			eachUnit(
				units,
				async (unit) => {
					const summary = await context.once(unit, 'summary', async () => {
						appendFileSync(log, `${unit.itemId}\n`);
						if (unit.itemId === hangOn) await new Promise(() => {});
						return `summary of ${unit.itemId}`;
					});
					return { status: 'done', note: summary };
				},
				1
			)
	};
}

if (import.meta.main) {
	const [hotaruPath, durablePath, log, hangOn] = process.argv.slice(2) as [
		string,
		string,
		string,
		string
	];
	const { db } = openDatabase(hotaruPath);
	const pipeline = await Pipeline.open(db, {
		stages: [loggingStage(log, hangOn)],
		durablePath,
		now: () => new Date(0),
		log: () => {}
	});
	await pipeline.tick();
	// Keep running until killed.
	setInterval(() => {}, 1_000);
}
