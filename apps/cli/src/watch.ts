/**
 * `hotaru watch`: how many new items arrive (SI-559), until Ctrl-C. The events carry a count, not
 * the items: `hotaru feed --unread` lists them. With --json, one JSON object
 * per line. After a dropped connection it asks how many arrived meanwhile, so none go uncounted.
 */
import { HotaruApiError } from '@hotaru/sdk';
import { formatDate, plural } from './format.ts';
import { noArgs } from './options.ts';
import type { Command } from './types.ts';

export const watch: Command = {
	name: 'watch',
	summary: 'Counts new items as they arrive, until Ctrl-C (--json: one object per line)',
	async run(ctx) {
		noArgs(ctx);
		const client = await ctx.client();
		const since = new Date();
		let total = 0;
		let opens = 0;
		let refused: HotaruApiError | undefined;

		const arrived = (count: number) => {
			if (count <= 0) return;
			total += count;
			const at = new Date();
			ctx.out(
				{ event: 'items', count, total, at: at.toISOString() },
				`${formatDate(at)}  ${plural(count, 'new item')} (${total} since ${formatDate(since)})`
			);
		};

		await client.events({
			on: { items: ({ count }) => arrived(count) },
			onOpen: () => {
				opens++;
				if (opens === 1) {
					ctx.note('Watching for new items. Ctrl-C stops.');
					return;
				}
				// Back after a dropped connection: count what came while it was down.
				client.newItems(since).then(
					({ count }) => arrived(count - total),
					() => {}
				);
			},
			onError: (error) => {
				const status = (error as { status?: number }).status;
				if (status === 401 || status === 403) {
					refused = new HotaruApiError(status, `The event stream answered HTTP ${status}`);
				} else {
					ctx.note(`Connection lost (${(error as Error).message}). Trying again…`);
				}
			},
			signal: ctx.io.signal
		});
		if (refused) throw refused;
	}
};
