// Fills the development database with a user, a few sources and items, without network access.
// Usage: pnpm db:seed (from the repo root). Uses DATABASE_PATH, else apps/web/data/hotaru.db.
// Running it again adds nothing new: users, sources and items are matched by email, URL and guid.
//
//   pnpm db:seed --opml <file.opml>
//       Real feeds instead of the made-up ones: follows every feed of the file (folders become
//       tags, a feed in several folders gets them all) and fetches them, so it needs the network.
//   pnpm db:seed --opml <file.opml> --demo
//       Also what the AI and a reader would have made of them, for screenshots: summaries,
//       scores, keywords, stories, rules, checks, a chat, more accounts, costs (demo-data.ts).
//       Best in a database of its own: DATABASE_PATH=$PWD/apps/web/data/demo/hotaru.db
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createAuth } from '../src/auth/auth.ts';
import { createAccount } from '../src/auth/users.ts';
import { seedDemo } from './demo-data.ts';
import { users } from '../src/db/schema.ts';
import { refreshSources } from '../src/feeds/refresh.ts';
import { startRuntime, stopRuntime } from '../src/runtime.ts';
import { addItems, type NewItem } from '../src/services/items.ts';
import { importSubscriptions, readOpml } from '../src/services/opml.ts';
import { subscribe, type SubscribeInput } from '../src/services/sources.ts';

if (process.env.NODE_ENV === 'production') {
	console.error('Refusing to seed in production.');
	process.exit(1);
}

const { values } = parseArgs({
	options: { opml: { type: 'string' }, demo: { type: 'boolean', default: false } }
});
if (values.demo && !values.opml) {
	console.error('--demo needs real feeds: pass --opml <file.opml> too.');
	process.exit(1);
}

// pnpm runs the script in packages/core: relative paths are meant from where it was called.
const fromCaller = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);
const databasePath = process.env.DATABASE_PATH
	? fromCaller(process.env.DATABASE_PATH)
	: fileURLToPath(new URL('../../../apps/web/data/hotaru.db', import.meta.url));
const { db } = startRuntime({ databasePath });

const email = 'dev@hotaru.local';
// Development only (see the production check above). Log in as "dev" with this password.
const password = 'hotaru-dev-password';
const auth = createAuth({ db });
let userId = db.select({ id: users.id }).from(users).where(eq(users.email, email)).get()?.id;
if (!userId) {
	userId = (
		await createAccount(auth, { email, name: 'Dev', username: 'dev', password, role: 'admin' })
	).id;
}

if (values.opml) {
	const { entries, invalid } = readOpml(readFileSync(fromCaller(values.opml), 'utf8'));
	const { added, skipped, refused } = importSubscriptions(db, userId, entries);
	const results = await refreshSources(
		db,
		added.map((a) => a.sourceId)
	);
	const failed = results.filter((r) => r.outcome === 'failed');
	console.log(
		`Seeded ${databasePath}: user dev / ${password}, ${added.length} new sources ` +
			`(${skipped.length} already followed), ` +
			`${results.reduce((n, r) => n + r.newItems, 0)} new items.`
	);
	for (const r of failed) console.error(`  Failed: ${r.url} (${r.error?.message})`);
	for (const r of refused) console.error(`  Refused: ${r.url} (${r.reason})`);
	for (const e of invalid) console.error(`  Invalid in the file: ${JSON.stringify(e)}`);
	if (values.demo) await seedDemo({ db, auth, userId, databasePath });
	stopRuntime();
	process.exit(0);
}

const hour = 3_600_000;
const sample = (source: string, count: number, everyHours: number): NewItem[] =>
	Array.from({ length: count }, (_, i) => ({
		guid: `${source}-${i + 1}`,
		url: `https://${source}.example/posts/${i + 1}`,
		title: `${source} post ${i + 1}`,
		excerpt: `A short excerpt of post ${i + 1} from ${source}.`,
		content: `<p>The full text of post ${i + 1} from ${source}.</p>`,
		publishedAt: new Date(Date.now() - i * everyHours * hour)
	}));

const seeds: { input: SubscribeInput; items: NewItem[] }[] = [
	{
		input: { type: 'rss', url: 'https://tech.example/feed.xml', tags: ['Tech'] },
		items: sample('tech', 20, 3)
	},
	{
		input: { type: 'rss', url: 'https://design.example/rss', tags: ['Art & Design'] },
		items: sample('design', 8, 12)
	},
	{
		input: {
			type: 'youtube',
			url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCexample',
			title: 'Example Channel',
			tags: ['Video']
		},
		items: sample('video', 5, 24)
	}
];

let added = 0;
for (const seed of seeds) {
	const { source } = subscribe(db, userId, seed.input);
	added += addItems(db, source.id, seed.items);
}
console.log(
	`Seeded ${databasePath}: user dev / ${password}, ${seeds.length} sources, ${added} new items.`
);
stopRuntime();
