<p align="center">
  <img src="brand/source/landscape.webp" width="640" alt="Hotaru, a cheerful old man in a night-blue robe, holds up a firefly lantern and sips tea while riding an open book through a night sky full of fireflies.">
</p>

<h1 align="center">Hotaru</h1>

<p align="center">
  <strong>A self-hosted feed reader that sorts the signal from the noise.</strong><br>
  Hotaru reads your feeds, scores every item for Signal, Facts and Hype, and learns what you care about.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-blue" alt="License: AGPL-3.0-or-later"></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-0.1.0-green" alt="Version 0.1.0"></a>
  <a href="https://github.com/kogakure/hotaru/actions/workflows/ci.yml"><img src="https://github.com/kogakure/hotaru/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
</p>

<p align="center">
  <a href="https://hotaru.rocks">Website</a> ·
  <a href="https://hotaru.rocks/docs/">Docs</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

**Hotaru (蛍)** means firefly: small signals of light in the dark. You run it yourself, on one small server, and bring your own AI key. There is no hosted version.

![The Hotaru stream at night, sorted "For you": cards with images, keywords, Signal, Facts and Hype bars, check icons and the reason for each card's rank.](docs/images/readme/stream-night.webp)

## Features

- **Every feed in one stream.** RSS and Atom, YouTube channels, GitHub releases, web pages without a feed, JSON APIs and single links. OPML import and export.
- **Smart polling.** Each source is checked as often as it posts, from every 15 minutes to once a week.
- **Three scores per item.** Every item gets a short summary and Signal (worth acting on), Facts (true, but not urgent) and Hype (marketing and noise) scores.
- **For you.** Ranks the stream by your keywords, sources, scores and freshness, and every card says why.
- **Checks.** Ask your own questions about every item, such as "Is this sponsored?", and see the answers as icons on the cards.
- **It learns from you.** Votes and labels feed a daily taste review that adjusts keyword and source weights. Every change can be undone.
- **An agent next to your feeds.** Chat about your items, change weights by asking ("more about typography"), and let it build views with charts and lists.
- **Stories.** One card when several sources report the same news, with a timeline of who reported it first and a claim check.
- **Send items on.** Raindrop.io, Readwise Reader and MyMind, by hand or by rules.
- **Cheap and transparent.** Every AI call is logged with its cost, under a hard monthly budget per user.
- **Push notifications and an app badge.** Opt-in, for every new item or only for the sources you mark **Notify me**, with the unread count on the installed app's icon ([docs/notifications.md](docs/notifications.md)).
- **Many clients.** Web app (installable as a PWA), CLI, terminal UI, MCP server for local agents, and a browser extension.
- **Day and night.** Keyboard shortcuts for everything, touch gestures on tablets and phones.

<table>
  <tr>
    <td width="33%"><img src="docs/images/readme/agent-view.webp" alt="The agent chat next to a view it built: a bar chart of items by topic and a keyword cloud."></td>
    <td width="33%"><img src="docs/images/readme/stats-night.webp" alt="The Stats page at night: items that arrived, were opened and starred, source health and AI spend against the budget."></td>
    <td width="33%"><img src="docs/images/readme/settings-ranking.webp" alt="Settings, Ranking: sliders for how much keywords, source weights, Signal and Facts count in the For you order."></td>
  </tr>
  <tr>
    <td align="center">Agent chat and views</td>
    <td align="center">Stats</td>
    <td align="center">For you settings</td>
  </tr>
</table>

## Quick start

Hotaru runs as one Docker container with two SQLite files on a volume. On a server with Docker Compose and a domain pointing to it:

```sh
git clone https://github.com/kogakure/hotaru.git && cd hotaru
cp .env.example .env    # set ORIGIN and BETTER_AUTH_SECRET (openssl rand -base64 32)
docker compose -f compose.yaml -f compose.caddy.yaml up -d --build
```

Caddy gets the HTTPS certificate. Then create the first admin and log in:

```sh
docker compose exec hotaru node /app/packages/core/scripts/user.ts create \
  --email you@example.com --name "Your Name" --username you --admin
```

The full guide, including Coolify, other proxies and trying it on localhost: [docs/self-hosting.md](docs/self-hosting.md) (also on [hotaru.rocks/docs](https://hotaru.rocks/docs/self-hosting/)).

## Requirements

- A small server with Docker and Docker Compose 2.24 or later. Hotaru needs about 1 GB of RAM while running and about 2 GB while it builds its image.
- A domain or subdomain for HTTPS (or just localhost to try it).
- Optional: an [OpenRouter](https://openrouter.ai) key for the AI features. Without one, Hotaru is a plain feed reader. Each user can bring their own key ([costs](docs/costs.md)).
- Optional: a proxy for YouTube (`YOUTUBE_PROXY_URL`), if YouTube blocks your server's address ([youtube](docs/youtube.md#asking-youtube-through-a-proxy)).
- Optional: a [Resend](https://resend.com) key for email ([email](docs/email.md)), and storage for backups ([backups](docs/backups.md)).

## Clients

- **Web app:** the full reader in any browser. Install it to your home screen as an app.

The other clients talk to your own server with an API token from **Settings → API tokens**:

- **CLI:** read, search, star, label and chat from a terminal, with `--json` on every command ([docs/cli.md](docs/cli.md)).

  ```sh
  npx @kogakure/hotaru --help
  ```

- **TUI:** `hotaru tui` is the full-screen terminal client: the live stream, a reader, search and the agent chat ([docs/tui.md](docs/tui.md)).
- **MCP server:** give a local agent such as Claude Code, Codex or Pi your Hotaru as a tool ([docs/agents.md](docs/agents.md)).

  ```sh
  claude mcp add hotaru -- npx -y @kogakure/hotaru mcp
  ```

- **Browser extension:** finds the feeds on the page you're on and follows them, in Chrome and Firefox. Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/hotaru/kgkepekhehnlmlbjgggobfjgcnoffham) or [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/hotaru_feeds/), or build it from source ([docs/extension.md](docs/extension.md)).

## Configuration

The server reads environment variables. Only `ORIGIN` and `BETTER_AUTH_SECRET` are required. [`.env.example`](.env.example) lists the rest with comments, and [docs/deployment.md](docs/deployment.md#environment-variables) explains each one. Everything else, such as feeds, weights, checks, rules and budgets, is set per user in the app.

## Documentation

The docs live in [`docs/`](docs/) and on [hotaru.rocks/docs](https://hotaru.rocks/docs/). Good places to start:

- [Self-hosting](docs/self-hosting.md), [deployment settings](docs/deployment.md) and [backups](docs/backups.md)
- [The stream](docs/stream.md), with all keyboard shortcuts
- [Scores](docs/scores.md), [For you ranking](docs/ranking.md) and [checks](docs/checks.md)
- [Agent chat](docs/chat.md) and [views](docs/views.md)
- [Costs and budgets](docs/costs.md)
- [Push notifications and the app badge](docs/notifications.md)
- [Accounts and registration](docs/accounts.md)
- [API](docs/api.md) and [architecture](docs/architecture/overview.md)

## Development

Needs Node 26 and pnpm 12 (`corepack enable`).

```sh
pnpm install
pnpm dev        # http://localhost:5173
pnpm dev:faux   # the same with a fake model: no API key, no costs
```

All commands, the workspace layout and how to contribute: [CONTRIBUTING.md](CONTRIBUTING.md#development).

## Contributing

Bug reports, ideas and pull requests are welcome. For anything larger than a small fix, please open an issue first. Contributions need a short Contributor License Agreement, which the pull request template asks you to confirm: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Please report security problems privately, not in an issue: see [SECURITY.md](SECURITY.md).

## License

Copyright © 2026 Stefan Imhoff.

Hotaru is free software under the [GNU Affero General Public License 3.0 or later](LICENSE). You may run, study, change and share it. If you run a changed version as a service for others, you must offer them its source too.

The name "Hotaru" and the artwork, including the mascot, are not covered by that license: see [TRADEMARKS.md](TRADEMARKS.md). Licenses of the software Hotaru ships with: [THIRD-PARTY.md](THIRD-PARTY.md).

## Credits

Made by [Stefan Imhoff](https://stefanimhoff.de). Built on [Pi Durable](https://earendil.com/posts/pi-durable/), and inspired by [disler/pi-durable-news-agent](https://github.com/disler/pi-durable-news-agent), which ranks stories as Hype, Facts and Signal.
