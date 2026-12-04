import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, userItems } from '../db/schema.ts';
import { addItems, stream, updateItemState } from './items.ts';
import { labelAgreement, labelDisagreements, labelVerdicts } from './labels.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let ids: string[];
const NOW = new Date(Date.UTC(2026, 10, 15, 12));

/** Items with the gate's scores: [signal, facts, hype]. */
function scored(scores: ([number, number, number] | null)[]) {
	const sourceId = subscribe(db, alice, { type: 'rss', url: 'https://labels.test/feed' }).source.id;
	addItems(
		db,
		sourceId,
		scores.map((_, i) => ({
			guid: `g${i}`,
			title: `Item ${i}`,
			publishedAt: new Date(NOW.getTime() - i * 60_000)
		}))
	);
	return scores.map((score, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `g${i}`))
			.get()!.id;
		if (score) {
			const [signal, facts, hype] = score;
			db.update(userItems)
				.set({ signal, facts, hype })
				.where(and(eq(userItems.userId, alice), eq(userItems.itemId, id)))
				.run();
		}
		return id;
	});
}

const label = (id: string, labels: ('signal' | 'facts' | 'hype')[], minutesAgo = 0) =>
	updateItemState(db, alice, id, { labels }, new Date(NOW.getTime() - minutesAgo * 60_000));

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	ids = scored([
		[0.9, 0.8, 0.1], // agrees with Signal + Facts
		[0.2, 0.7, 0.6], // AI: Facts, Hype
		[0.6, 0.4, 0.2],
		null
	]);
});

describe('labels', () => {
	it('stores known labels once, in order, with when; none takes them back', () => {
		label(ids[0]!, ['hype', 'signal', 'signal']);
		const entry = stream(db, alice).find((e) => e.itemId === ids[0])!;
		expect(entry.labels).toEqual(['signal', 'hype']);
		expect(entry.labeledAt).toEqual(NOW);

		label(ids[0]!, []);
		expect(stream(db, alice).find((e) => e.itemId === ids[0])!).toMatchObject({
			labels: [],
			labeledAt: null
		});
	});

	it('reads a labeled item as a verdict on all three', () => {
		expect(labelVerdicts({ labels: ['signal'], signal: 0.2, facts: 0.7, hype: null })).toEqual([
			{ label: 'signal', mine: true, ai: 0.2, agrees: false },
			{ label: 'facts', mine: false, ai: 0.7, agrees: false },
			{ label: 'hype', mine: false, ai: null, agrees: null }
		]);
	});

	it('lists the items where the AI disagrees, most recently labeled first', () => {
		label(ids[0]!, ['signal', 'facts'], 3); // agrees on all three
		label(ids[1]!, ['signal'], 2); // disagrees on all three
		label(ids[2]!, ['signal', 'hype'], 1); // disagrees on Hype
		label(ids[3]!, ['facts'], 0); // no scores: nothing to compare

		const list = labelDisagreements(db, alice);
		expect(list.map((e) => e.itemId)).toEqual([ids[2], ids[1]]);
		expect(list[0]!.verdicts.filter((v) => v.agrees === false).map((v) => v.label)).toEqual([
			'hype'
		]);

		const page = labelDisagreements(db, alice, {
			limit: 1,
			after: { labeledAt: list[0]!.labeledAt!, itemId: list[0]!.itemId }
		});
		expect(page.map((e) => e.itemId)).toEqual([ids[1]]);
	});

	it('counts the agreement rate, per label and overall, and since a time', () => {
		label(ids[0]!, ['signal', 'facts'], 60 * 48);
		label(ids[1]!, ['signal'], 2);
		label(ids[3]!, ['facts'], 1);

		const all = labelAgreement(db, alice);
		expect(all.labeled).toBe(3);
		expect(all.byLabel.signal).toEqual({ total: 2, agree: 1, rate: 0.5 });
		expect(all.byLabel.hype).toEqual({ total: 2, agree: 1, rate: 0.5 });
		expect(all.overall).toEqual({ total: 6, agree: 3, rate: 0.5 });

		const recent = labelAgreement(db, alice, { since: new Date(NOW.getTime() - 3_600_000) });
		expect(recent.labeled).toBe(2);
		expect(recent.overall).toEqual({ total: 3, agree: 0, rate: 0 });

		expect(labelAgreement(db, createUser(db, 'bob')).overall.rate).toBeNull();
	});
});
