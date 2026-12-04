# Feedback loop

Hotaru gets better the more you use it (SI-546). Your votes ([stream.md](stream.md#votes), SI-544) and labels ([labels.md](labels.md), SI-545) flow back in two ways. They become examples for the gate, and they nudge your keyword and source weights. Every weight change is logged and can be undone. The agreement rate between the AI and your labels shows whether it's working. Code: [`services/taste.ts`](../packages/core/src/services/taste.ts). In the app: **Settings → Taste** (`/settings/taste`).

## Examples for the gate

The gate's jev call has a slot for the reader's taste, `taste_examples`, which was empty until now ([gate.md](gate.md)). It now gets up to **eight items you liked or disliked**: four of each, from your last 90 days of votes and labels.

- **Liked:** an upvote, or labeled Signal without a downvote. **Disliked:** a downvote, or labeled Hype without an upvote.
- **Recent and varied:** the most recent first, and at most one per source on each side, so one feed doesn't make your taste. Liked and disliked alternate, so both sides are there.
- Each example has the title, the source and the verdict, and why when you said: your labels ("Signal, Facts") or the reason of a downvote ("clickbait").

jev weighs them for `worth` and for Hype (its question names them as hints), so the gate and the scores lean your way. The fallback, GPT-6 Luna, gets the same examples as lines in its instructions. About 250 more tokens per call: the gate costs about 20 % more, still under $0.07 per 1,000 items.

## Taste reviews

Once a day, a **taste review** looks at your votes since the last review. The scheduler checks every hour and runs a review for each user with new votes or labels whose last review is a day old. **Review now** in Settings → Taste runs one at once. A review with nothing new isn't stored.

**What a vote says:**

| Vote | Keywords of the item | Its source |
| --- | --- | --- |
| More of this | +1 each | +1 |
| Less of this | −1 each | −1 |
| Less of this: Not my topic | −1 each | 0 |
| Less of this: Bad source | 0 | −2 |
| Less of this: Clickbait | 0 | −1 |

Paused keywords and unfollowed sources are left out.

**Small changes are applied:**

- A **keyword** moves 5 per net vote, at most 10 per review, within −100 … +100.
- A **source** moves 0.1 per review once it has two net votes, within 0.1 … 2.

**Larger changes are proposed**, never applied silently. From four net votes on, the review also proposes a keyword 30 further, or a source at the next step of the Sources scale (Much less 0.25, Less 0.5, Neutral 1, More 1.5, Much more 2). A proposal waits in Settings → Taste for **Apply** or **Dismiss**.

Each review stores a summary of what changed and why: "6 votes and 1 label since 2026-11-14. Adjusted: Svelte 0 → +10, Crypto 0 → −5, Coin news 1 → 0.9. Proposed: Svelte +10 → +40. The AI agreed with 80 % of your labels (4 of 5)."

It isn't a pi-durable task: it makes no model calls, and it runs in one `IMMEDIATE` transaction that reviews the votes since the last review's end. So a crash, or two processes at once, can't apply the same votes twice. It runs in the scheduler's loop, like content pruning ([ADR-0004](architecture/decisions/ADR-0004-feed-fetches-run-in-a-plain-loop-not-durable-tasks.md)).

## The change log

Every change is a row in `taste_changes`: the keyword or source, its name then, the weight before and after, the net votes behind it, and its status. **Settings → Taste** lists them:

- **Applied** changes have **Undo**: the weight goes back to where it was before the change.
- **Proposed** changes have **Apply** and **Dismiss**. Applying starts from the weight as it is then, so a weight you changed meanwhile isn't lost, and Undo goes back there.
- **Undone** and **dismissed** changes stay in the log, struck through.

Reviews are in `taste_reviews`: the period, how many votes and labels, the agreement rate of the period's labels, and the summary. Migration `0018_taste_reviews`.

## Agreement over time

Settings → Taste shows the AI's agreement with your labels overall, and **per week** for the last eight weeks (Monday to Sunday, UTC, by when you labeled): a column per week. Weeks without labels are empty. Settings → Labels lists the disagreements behind it.

## API

| | |
| --- | --- |
| `GET /api/v1/taste` | `reviews` (the last 10), `proposals`, `changes` (each with `text`, such as "Svelte 0 → +10"), `agreementByWeek`, `agreement` |
| `POST /api/v1/taste/review` | Reviews now: `{ review }`, or `{ review: null }` when there's nothing new. Needs a write token |
| `POST /api/v1/taste/changes/:id` | `{ "action": "undo" \| "apply" \| "dismiss" }`. `409` when the change isn't in a state for it, `404` when it isn't yours. Needs a write token |

The SDK has `taste()`, `runTasteReview()` and `decideTasteChange()`.

## Not yet

- **Learning the ranking factors** (Settings → Ranking) from votes.
- **Labels as weight signals.** Labels go to the gate as examples and into the agreement rate. They don't move weights.
- **The agent** (SI-549) will change weights through the same log, so its changes can be undone too.
