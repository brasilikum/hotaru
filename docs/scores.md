# Scores

Every item in the stream gets three scores from 0 to 100 (SI-541):

- **Signal:** you can act on it, and it's valuable.
- **Facts:** its claims are checkable: a primary source, release notes, numbers, named sources.
- **Hype:** overhyped, probably marketing or advertising.

Cards show them as three small bars. The stream can be sorted and filtered by them. Code: the questions in [`pipeline/stages/triage.ts`](../packages/core/src/pipeline/stages/triage.ts), sorting and filtering in [`services/items.ts`](../packages/core/src/services/items.ts), the bars in [`ScoreBars.svelte`](../apps/web/src/lib/stream/ScoreBars.svelte).

## Where they come from

From the gate's jev call ([gate.md](gate.md)). The call asks four questions at once (worth, Hype, Facts, Signal), and jev bills the state once, not per question. So the scores cost nothing on top of the gate: no extra stage and no extra call. The SI-513 spike measured them against hand labels: Signal ranks best (Spearman ρ 0.77), Hype 0.68, Facts 0.55.

jev answers each score on four levels (0–3) as a probability-weighted position between them, so a score is continuous: 1.5 of 3 is 50. The fallback, GPT-6 Luna, answers whole levels only: 0, 33, 67 or 100.

**The text.** jev reads the extracted text (the full article or the video's transcript, [extraction.md](extraction.md)), not just the feed's excerpt. It reads the first 2,400 characters, as in the spike. The feed's text is used only when nothing could be extracted.

**The prompt.** The questions and their levels are in `triage.ts`, versioned with the code. They are the spike's Hotaru prompts word for word (`spikes/jev-bench/commands/hotaru/triage`), and a test fails when the two drift apart. Each answer stores the model that gave it (`gate_model`, such as `typesafe/jev-1.14-20261014`), since `jev-latest` moves.

### Which items have scores

| Item | Scores |
| --- | --- |
| Judged by jev (or the fallback) | Yes |
| Of a source marked **Always show**, with at least 50 characters of text | Yes. The gate still calls jev, only for the scores, and the item passes whatever its worth |
| With less than 50 characters of text: a video with no transcript or description, a teaser | No. There's nothing to judge. Its card has no bars |
| Not judged yet: it arrived seconds ago | Not yet |
| Arrived before the gate existed | No, unless it's run again (**Run again** in Executions) |

Scoring Always show items costs one call each, as for any other item: about $0.06 per 1,000.

## On the card

Three bars under the excerpt, each behind an icon instead of its name, to save space and reading: a bolt for Signal, a checked badge for Facts, a megaphone for Hype. Signal takes the firefly light, Hype the lantern amber (it needs a look), Facts plain ink. Hovering a score shows its name, its number and what it means. Screen readers hear "Signal 72, Facts 40, Hype 10". A card without scores shows no bars. On a filtered card, the bars sit above the reason it was filtered out.

## Sorting and filtering

The order in the stream's count line ("12 unread · **Newest first**") opens the order and the bounds. It reads as what's in force: "Most Signal first · Hype ≤ 50". They apply to Unread and All. Starred and Filtered stay as they are.

- **Sort by:** Newest (the default), For you (the scores weighed with your keywords, sources and freshness: [ranking.md](ranking.md)), Signal or Facts (highest first), or Least hype (lowest Hype first). Items without that score come last. Among equal scores, the newest comes first.
- **Signal at least**, **Facts at least:** Any, 25+, 50+, 75+.
- **Hype at most:** Any, ≤ 75, ≤ 50, ≤ 25.

A bound leaves out every item without scores, including new ones the gate hasn't reached yet. The choice is in the address (`/?sort=signal&minSignal=0.5&maxHype=0.5`), so it can be bookmarked. Switching between Unread and All, or choosing a tag, keeps it. 

The bounds apply to everything the stream counts: the unread count, the "new items" pill and **Mark all as read**, which marks only the items in the bounds. In a stream sorted by a score, the first card isn't the newest. **Mark all as read** then marks every unread item the stream shows (its tag and bounds) that had arrived when the page loaded.

A sort by score isn't served by an index: SQLite sorts the user's items in the view. Newest first still pages along the stream's index (`user_items_stream_idx`).

## API

| | |
| --- | --- |
| `GET /api/v1/stream?sort=signal` | `sort`: `newest` (default), `signal`, `facts` or `hype` (least first) |
| `GET /api/v1/stream?minSignal=0.5&minFacts=&maxHype=` | Bounds from 0 to 1. Also on `/api/v1/stream/new` |
| `POST /api/v1/stream/read` | `{ minSignal?, minFacts?, maxHype? }`, and `upTo` may be left out: every unread item |

Stream items carry `signal`, `facts` and `hype`, from 0 to 1, or null. A bad sort or bound is a 400.

In a stream sorted by a score, the cursor is `<key>:<publishedAt ms>_<itemId>`: the key is the score in thousandths (negated for Hype). A cursor of one order doesn't work in another (400).

The SDK: `stream({ sort: 'signal', minSignal: 0.5 })`, `newItems(since, { maxHype: 0.5 })`, `markAllRead(null, loadedAt, { minSignal: 0.5 })`.

Your own labels (SI-545) use the same three buttons: see [labels.md](labels.md). Your own questions about every item, such as "Is this sponsored?", come as checks, icons next to the bars, asked in the same call: see [checks.md](checks.md).

## Not yet

- **Regression set:** the spike's labels are Claude's. Real labels from SI-545 become the set for checking prompt changes.
