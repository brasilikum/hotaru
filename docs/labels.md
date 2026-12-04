# Labels

Correct the AI's Signal, Facts and Hype directly on the card (SI-545). Your labels sit next to the AI's scores, so a disagreement is visible at once, and **Settings → Labels** lists them all, to tune the prompts. Code: [`services/labels.ts`](../packages/core/src/services/labels.ts), the toggles in [`ScoreBars.svelte`](../apps/web/src/lib/stream/ScoreBars.svelte), the page in `routes/(app)/settings/labels`.

## Labeling

The three scores on a card ([scores.md](scores.md)) are also buttons. Press one to label the item **Signal**, **Facts** or **Hype**; more than one is fine, and pressing again takes it back. A label you set fills its icon and rings its score. The reader has the same buttons under "Your label", also for items without scores.

**A labeled item is your verdict on all three.** A label you set says yes; a label you leave off says no. Labeling a launch post Signal says it's useful and that it isn't hype. Taking the last label back makes the item unlabeled again.

**The AI says yes at 50.** A score of 50 or more counts as the AI's yes. Where you and the AI differ on a labeled item, a small ember dot sits next to that score, and its tooltip says so ("Hype 90 · You: not Hype · you and the AI disagree"). A score the AI didn't give has nothing to compare.

Labels are stored per user and item on `user_items`: `labels` (a list of `signal`, `facts`, `hype`, in that order) and `labeled_at`, with a partial index for the user's labeled items (migration `0017_item_labels`). They don't change the order of the stream. The feedback loop sends them to the gate as examples, and tracks the agreement rate per week ([feedback.md](feedback.md)).

## Settings → Labels

- **How often the AI agrees with you:** the share of verdicts where you and the AI say the same, over all labeled items with scores, overall and per label ("82 %, 41 of 50").
- **Disagreements:** your labeled items where the AI differs on at least one label, most recently labeled first, 30 a page. Each shows your verdict and the AI's score per label, the differing ones in ember. A title opens the item, where its labels can be changed.

Items of paused or unfollowed sources stay in the list: a label is yours.

## API

| | |
| --- | --- |
| `PATCH /api/v1/items/:id` `{ labels }` | Replaces your labels: up to three of `signal`, `facts`, `hype`. `[]` takes them back. Needs a session or a write token |
| `GET /api/v1/labels` | `agreement` (`labeled`, `overall`, `byLabel`, each `{ total, agree, rate }`), `disagreements` (stream items with `verdicts`: `{ label, mine, ai, agrees }`), `nextCursor`. `?cursor=` and `?limit=` (≤ 100) |

Stream items carry `labels` and `labeledAt`. The SDK: `updateItem(id, { labels })` and `labels({ cursor })`.

## Not yet

- **Keyboard shortcuts** for the three labels.
- **A regression set** of your labels for prompt changes: the spike's labels are still Claude's.
