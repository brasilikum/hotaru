# hotaru.rocks

## What it is

The public website of Hotaru, a self-hosted feed reader. Hotaru reads every source you follow and scores each item for Signal, Facts and Hype. It keeps only the true lights in your stream and leaves the rest one tap away, never deleted.

The site has three parts:

- the one-pager at `/`;
- the docs at `/docs`, built from the repository's `docs/`;
- the changelog at `/changelog`, built from `git log`.

## Who it is for

Developers and heavy feed readers who would run their own reader. They are used to too many unread items and wary of black-box AI. They want to see what Hotaru does with an item and why.

## What the site must do

- Explain in seconds what Hotaru does. Every item is scored, the stream shows only the lights, and nothing is hidden for good.
- Show that it is calm and transparent:
  - scores with floors and a ceiling;
  - questions you ask yourself (Checks);
  - an agent whose every change is logged and can be undone.
- Lead to one of three actions: host your own, open GitHub, install the browser extension.

## What it must not do

- No sign-up, invite or waitlist. Hotaru is self-hosted.
- No link to a particular Hotaru installation, and no personal host names in the source.
- No invented claims. Sample data on the page is labeled as sample data, and placeholders (the repository URL, the store listings) are marked as such in `src/lib/links.mjs`.

## Voice

Plain, short sentences in a calm voice, with a little night-walk story. Hotaru (the mascot, an old man with a firefly lantern) carries the story, and the product facts carry the page.
