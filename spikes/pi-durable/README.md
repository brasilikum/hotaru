# Spike: pi-durable hello world (SI-512)

Throwaway code to learn [pi-durable](https://earendil.com/posts/pi-durable/) before building Hotaru on it. **Read [NOTES.md](NOTES.md) for what I learned.**

One server process owns a durable harness on SQLite. It has one tool (`fetch_url`) and one subagent (`summarize`), and serves the harness over HTTP to any number of clients.

## Run

Requires Node 24+ and pnpm.

```bash
pnpm install
export OPENROUTER_API_KEY=sk-or-...          # without it, a scripted faux model answers the first request

pnpm server                                  # terminal 1: the server on http://127.0.0.1:4711
pnpm client                                  # terminal 2: follow the live event stream
pnpm client digest                           # terminal 3: submit the 3-URL digest and wait for it
curl -X POST localhost:4711/ask -H 'content-type: application/json' -d '{"text":"Hi"}'  # …or with curl
```

| Endpoint | What it does |
| --- | --- |
| `POST /digest` `{urls?, requestId?}` | Submit a digest of URLs (defaults to 3). Returns `submissionId`. |
| `POST /ask` `{text, requestId?}` | Submit any input. |
| `GET /wait/:id` | Block until the submission is answered. |
| `GET /events` | Server-sent events: entries, tool status, run failures, subagent transcripts. |
| `GET /transcript` | The newest root transcript entries. |
| `GET /status` | `pi.live` state and usage/cost. |

## Crash demo

```bash
pnpm crash-demo
```

This starts the server, submits a digest, waits until the second `fetch_url` runs, and kills the server with `kill -9`. Then it starts a new server on the same database and waits for the original submission. Logs are written to `logs/`.

## Settings

| Variable | Default |
| --- | --- |
| `SPIKE_MODEL` | `deepseek/deepseek-v4.1-flash` |
| `SPIKE_DB` | `data/spike.sqlite` |
| `SPIKE_PORT` | `4711` |
| `SPIKE_FETCH_DELAY_MS` | `3000` (artificial delay so there's time to kill the process) |
