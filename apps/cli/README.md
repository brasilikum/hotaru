# @kogakure/hotaru

Hotaru on the command line: your stream, search, stars, labels, the agent chat and live updates, a full-screen terminal client, and an MCP server that gives a local agent your Hotaru as a tool.

[Hotaru](https://hotaru.rocks) is a self-hosted feed reader. This CLI talks to your own Hotaru server through its API, with an API token you create under **Settings → API tokens**.

## Try it

No install needed, with Node 22 or newer:

```sh
npx @kogakure/hotaru --help
pnpm dlx @kogakure/hotaru --help
```

Or install the `hotaru` command:

```sh
npm install -g @kogakure/hotaru
```

## Use it

```sh
echo hotaru_… | hotaru server add home https://hotaru.example.com --token-stdin
hotaru status
hotaru feed --unread
hotaru search fireflies
hotaru star <item-id>
hotaru label <item-id> signal facts
hotaru send "What's new about fireflies?"
hotaru watch          # counts new items as they arrive
hotaru doctor
hotaru tui            # full screen: the stream, live, night or day
```

Every command takes `--json`: stdout is then JSON only, errors included. Exit codes: 0 worked, 1 failed, 2 a usage mistake. `hotaru --help` and `hotaru <command> --help` list the options.

Without a config: `HOTARU_URL` and `HOTARU_TOKEN`.

## MCP server for local agents

`hotaru mcp` serves Hotaru's tools over the Model Context Protocol. Add it to your agent once a server is set up (above):

```sh
claude mcp add hotaru -- npx -y @kogakure/hotaru mcp
```

With the CLI installed globally, `hotaru mcp` is enough: `claude mcp add hotaru -- hotaru mcp`, `codex mcp add hotaru -- hotaru mcp` or `pi mcp add hotaru -- hotaru mcp`. `hotaru mcp --read-only` offers only the tools that look.

## More

- The full guide: [docs/cli.md](https://github.com/kogakure/hotaru/blob/master/docs/cli.md), the terminal client: [docs/tui.md](https://github.com/kogakure/hotaru/blob/master/docs/tui.md), local agents: [docs/agents.md](https://github.com/kogakure/hotaru/blob/master/docs/agents.md).
- Issues: [github.com/kogakure/hotaru/issues](https://github.com/kogakure/hotaru/issues).
- License: AGPL-3.0-or-later.
