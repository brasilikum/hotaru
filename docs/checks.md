# Checks

Your own questions about every item, next to Signal, Facts and Hype (SI-567): "Is this a sponsored post?", "Does it lean left or right?", "Which camp is the author in?". The AI answers them when it judges a new item, and each card shows each answer as an icon in a color. Code: [`services/checks.ts`](../packages/core/src/services/checks.ts), the questions in [`stages/triage.ts`](../packages/core/src/pipeline/stages/triage.ts), the preview and the cost estimate in [`services/check-preview.ts`](../packages/core/src/services/check-preview.ts), the icons in [`lib/checks/`](../apps/web/src/lib/checks/). In the app: **Settings → Checks** (`/settings/checks`).

## A check

A check has a name, an icon from a set of 28 [Lucide](https://lucide.dev) icons, a question, and one of three kinds:

| Kind          | Asks                                                                  | The answer, 0–1                                               |
| ------------- | --------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Yes or no** | "Is this sponsored?" What a no and a yes read as (No, Yes by default) | The probability of yes                                        |
| **Scale**     | "Left or right?" between two ends, on 2 to 10 levels (5 by default)   | The position between the ends: 0 is the left end, 1 the right |
| **Choice**    | "Which camp?" with 2 to 8 options                                     | The chosen option, and how sure the AI is                     |

Every user has up to 10 checks. They are per user: one user's checks never show on another's items, and never go into another's calls.

The settings offer four to start from: Sponsored, Politics, AI stance and Depth (how deep the reasoning is, a fairer check than guessing an author's intelligence).

### "Doesn't apply"

An article about camera lenses is neither left nor right. A scale alone would put it in the middle and show a misleading neutral color. So a scale or a choice is asked twice: does the question fit the item at all, and if so, what's the answer. When it fits less than 50 % likely, the card shows no icon for it, and a bound on the check leaves the item out. A yes or no always fits: "Is this sponsored?" has an answer for every item.

### Wording decides the result

Subjective checks depend on how the question and the ends are put. **Try on recent items** asks the AI the draft on your 10 newest items the gate let through, the way the gate will ask it, and shows each answer. Nothing is saved. A preview costs about $0.0006, from your AI budget, and you can run 50 in 24 hours.

### Changing a check

A new name, icon, colors or place in the order, or turning it off, keeps its answers. Changing what it asks (its kind, question, ends, levels or options) drops them: they answered another question. Deleting a check deletes its answers. Turned off, a check isn't asked, and cards hide its answers.

## Where the answers come from

The gate's jev call asks your checks after its four fixed questions ([gate.md](gate.md)). jev bills only the input, and the item's text is billed once per call, so a check costs only its own question: about 40 to 160 tokens per item, well under a cent a month at a few hundred items a day. When jev fails, GPT-6 Luna answers the same questions ([scores.md](scores.md)); it answers whole levels and a plain yes or no.

So an item has answers when the gate judged it with a model:

- **New items** get them. A new check applies to items judged from then on.
- **Older items** have none for a check added later. **Run again** in Executions asks every check for that one item ([pipeline.md](pipeline.md)).
- **Items with too little text** (under 50 characters), **muted items**, and items of a user who turned the gate off get none.
- **Items of an "Always show" source** get them: the gate calls jev for their scores anyway.

The answers are keyed by position in the call (`check_1`, `check_1_applies`; a choice's options `o1`, `o2`…), and each stores the model that gave it. Each answer also carries a fingerprint of the question it answered: when a check changes while its call runs, or a crashed batch replays an older call from its memo, the stale answer isn't stored.

## On the card

One icon per check that applies, after the score bars, in the checks' order. The color comes from the answer:

- **Neither end is bad** (left ↔ right): sky toward the left end, ember toward the right, neutral grey in the middle. Green-to-red would say one side is bad.
- **The right end is good**, **the left end is good** (for a yes or no: a yes is good or bad): green at the good end, ember at the bad one, lantern between.
- **A choice:** one color per option.

Color is never the only signal. Each icon's tooltip and accessible name says the check and the value in words ("Politics: Mostly “Left” · 25 of 100", "Sponsored: Yes · 92 % Yes", "Camp: Optimists · 80 %"), and a tap shows it under the icons with the question, for touch screens. The reader shows them under the keywords.

The colors are the chart series (`--chart-1` to `--chart-3`, SI-548) and the lantern, mixed toward `--ink-3` in OKLCH for the steps between.

## Sorting and filtering

The stream's order menu ([scores.md](scores.md#sorting-and-filtering)) has a row per check that's on:

- **A bound:** a scale's left or right end (the outer 35 %), a yes or a no, or a choice's option. Items without an answer, or where the check doesn't apply, are left out. One check's bound at a time.
- **A sort** (yes/no and scale): most "Right" first, or most "Left" first. Items without an answer come last. A choice has no order.

Like the score bounds, a check's bound applies to the unread count, the "new items" pill and **Mark all as read**, and it's in the address: `/?check=<id>&checkMin=0.65&sort=check_low`. A check that no longer exists is left out of the page's address, like a deleted tag.

Muting by a check isn't possible: filter rules mute items before the pipeline, when no check has answered yet ([filters.md](filters.md)).

## Costs

The checks ride in the gate's call, so the cost ledger records that call as a whole, under the Gate ([costs.md](costs.md)). The cost of one check is an estimate: its questions' tokens, times what your gate calls paid per token over the last 30 days (jev's list price, $0.042 per million, without a history), times the items the gate judged per day. **Settings → Checks** shows it per check, and **Settings → Costs** lists it under **Your checks**. Previews are recorded on their own, as **Check previews** (stage `check_preview`).

## Storage

Migration `0026_checks`:

- `checks`: per user. `name`, `icon`, `type` (`yesno`, `scale`, `choice`), `question`, `low` and `high` (the ends), `levels`, `options` (JSON), `colors` (`sides`, `high_good`, `low_good`), `enabled`, `position`.
- `check_answers`: one row per user, item and check. `applies` (null for yes/no), `value`, `choice` (the option's index), `model`, `checked_at`. Deleted with its check, item or user.

## API

|                                             |                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/checks`                        | `{ checks }`, in their order. Each has `id`, `name`, `icon`, `type`, `question`, `low`, `high`, `levels`, `options`, `scaleLabels` (the levels as jev is asked them), `colors`, `enabled`, `position`                                                                                                                    |
| `POST /api/v1/checks`                       | `{ name, icon, type, question, low?, high?, levels?, options?, colors?, enabled? }` → 201 `{ check }`. 422 when it's invalid or one too many                                                                                                                                                                             |
| `GET`, `PATCH`, `DELETE /api/v1/checks/:id` | Read, change (also `position`), delete (204). 404 for a check that isn't yours                                                                                                                                                                                                                                           |
| `POST /api/v1/checks/preview`               | A draft, as for POST → `{ check, items: [{ itemId, title, sourceTitle, publishedAt, answer }], costUsd, model }`. 402 over the budget, 403 (`no_key`) without the right to use AI ([costs.md](costs.md#who-may-use-ai)), 422 invalid, 429 after 50 in 24 hours, 503 without the pipeline                                                                                                                   |
| `GET /api/v1/stream?check=<id>`             | With `checkMin`, `checkMax` (0–1) or `checkChoice` (an option's index): only items whose answer is in them. `sort=check_high` or `check_low` sorts by the check. 400 for a bound that doesn't fit the check's kind, 404 for an unknown check. Also on `/api/v1/stream/new` and in the body of `POST /api/v1/stream/read` |

Stream, search and item answers carry `checks: [{ checkId, applies, value, choice }]`, the answers of the checks that are on. Writing needs a session or a write token.

The SDK: `checks()`, `createCheck()`, `updateCheck()`, `deleteCheck()`, `previewCheck()`, and `check`, `checkMin`, `checkMax`, `checkChoice` on `stream()`, `newItems()` and `markAllRead()`. `CHECK_APPLIES_THRESHOLD` (0.5) says when a card hides an answer.

## Not yet

- **Re-checking older items** in bulk, with a cost estimate first. One item at a time works through Run again.
- **The agent** creating checks from the chat ("add a check for pro- or anti-AI"), through its tools (SI-549), with the preview as a view (SI-548).
- **A built-in Sponsored check** for every new user.
- **Icons in the agent's views** (SI-548): their cards show the scores, not the checks yet. The stream, search and the reader show them.
- **Muting by a check**: it would need a rule that runs after the gate, not before the pipeline.
