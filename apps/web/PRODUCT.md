# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One primary user at first: the owner, a heavy feed reader who follows about 1,000 sources (RSS/Atom, YouTube, later web pages and GitHub releases). User management exists, but registration is off by default; the product may become open source or a paid service later, so nothing should assume a single user.

Reading situations, in order of weight:

1. **iPad, couch or evening.** Longer reading sessions, often in dim light. Touch first.
2. **Desktop, work triage.** Fast scanning of many items between tasks. Keyboard first.
3. **Phone, occasionally.** Quick checks. Must work, but it is not the main target.

## Product Purpose

Hotaru (蛍, firefly) is a personal news aggregator. It reads every feed the user follows, polls each source as often as it posts, and uses low-cost AI to sort signal from noise. It replaces Inoreader plus a chain of n8n workflows that did the sorting, bookmarking and forwarding (Raindrop.io, Readwise, MyMind).

Success: the user reads the items that matter, skips the rest without effort, and trusts the scores enough to stop scanning everything.

## Positioning

Each item gets a summary and three scores from 0 to 100: **Signal** (valuable and actionable), **Facts** (true, but not necessarily actionable) and **Hype** (overhyped, marketing, advertising). Feedback (votes, labels, weighted keywords and sources) tunes what shows up next. A durable agent sits next to the content: agent on the left, generative UI on the right. The user sends an item to the chat and acts on it ("increase the weight of Gemini").

## Operating Context

- Self-hosted: one SvelteKit process on a small VPS or localhost, SQLite storage.
- Many clients, one server: browser, TUI, CLI and local Pi agents use the same API.
- AI costs must stay below 10 € per month, with estimates shown up front.
- Current routes: stream (home), Sources (add by address with feed discovery, rename, tag, pause, unsubscribe, per-source polling status, manual refresh, sortable columns), Tags (create, rename, merge, delete), Import and export (OPML), API tokens, login/register/password reset.

## Capabilities and Constraints

- Planned layout: agent panel left, content right. The app shell must leave room for it.
- Must install as a PWA and work in iPad split view.
- Terminology: **source** (a feed), **subscription** (a user's link to a source), **item** (an entry), **stream** (the chronological item list), **Signal / Facts / Hype** (the three scores).
- Undecided: final stream card layout, how the agent panel collapses on narrow widths.

## Brand Commitments

- Name: Hotaru, 蛍, firefly. "Small signals of light in the dark."
- The firefly is the core metaphor and may shape identity, the mark and the interface: light in the dark, signal over noise.
- Simple and modern, with a touch of the mood of Grave of the Fireflies (atmosphere only, never its characters or scenes): moving firefly dots and a little glow.
- Dark first, so images look good. A light theme comes later.

## Evidence on Hand

- Real data: a 1,021-source Inoreader OPML import in the development database.
- The mark (a firefly light, "hotaru", 蛍), authored in SI-520, stays the identity inside the app.
- The character: a cheerful old man in a night-blue robe with a firefly lantern, riding an open book through a sky of fireflies. He is the app icon, the iOS launch screen and the social cards, never part of the interface. Source art and the generator live in brand/ (`node brand/generate.ts`).
- No testimonials or users to cite.

## Product Principles

1. **Signal first.** The interface exists to surface what matters and make skipping cheap.
2. **Calm over busy.** Long reading sessions in dim light; nothing should shout.
3. **Transparent machinery.** Scores, costs and polling are visible and explainable, never magic.
4. **One reader, many surfaces.** Touch, keyboard and API are equal citizens.

## Accessibility & Inclusion

- WCAG AA as the baseline (contrast, focus, reduced motion).
- Reading text size must be user-adjustable.
- Keyboard shortcuts (j/k style navigation) are expected on desktop.
