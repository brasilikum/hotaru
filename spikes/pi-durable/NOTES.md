# pi-durable: learning notes (SI-512)

Written after building the spike in this folder against `@earendil-works/pi-durable` **1.5.2** (Node 26, SQLite storage, OpenRouter). Everything here was either run in the spike or read in the package README, its spec and its examples. Things I only read about are marked *(docs)*.

## The mental model

pi-durable is a **library, not a server**. One process opens a `Harness` over a storage backend, and everything (transcripts, model turns, tool calls, your own state) goes through one line of atomic commits. Nothing is shown before it is stored. That's the whole trick: after a crash, the storage holds everything needed to continue.

```
Harness (one process, one writer)
 └─ Storage (SQLite file)
     ├─ Conversations ── Entries (immutable transcript records)
     ├─ Documents (typed JSON state, per conversation or global)
     └─ Tasks (durable state machines with checkpoints)
```

## Concepts

| Concept | What it is | Seen in the spike |
| --- | --- | --- |
| **Harness** | One open storage plus the machinery that runs agents on it. `Harness.open(storage, { models, registry, settings })`. | `src/server.ts` opens it on `data/*.sqlite`. |
| **Conversation** | A transcript of immutable entries. `harness.root()` creates/returns the root one; tools can create child conversations. | Root conversation plus one child per `summarize` call. |
| **Entry** | One transcript record: `pi.user`, `pi.assistant`, `pi.tool-result`, `pi.system`, `pi.reset`, `pi.compaction`, or your own kind. | `/transcript` lists them. |
| **Commit** | Atomic write of entries, documents and tasks together. All or nothing. | `api.commit(tx => …)` in the subagent tool. |
| **Document** | Typed JSON state next to the transcript (`defineDoc`). Built-ins: `pi.agent`, `pi.live`, `pi.inbox`, `pi.usage`, `pi.provider`. | `/status` reads `pi.live` and `harness.usage()`. |
| **Task** | A durable state machine that checkpoints every step. Built-in: `pi.generation` (one model turn) and `pi.tool` (one tool call). Custom: `defineTask` with phases. | After `kill -9`: `pi.generation waiting`, `pi.tool pending`. |
| **Checkpoint** | The stored state of a task between phases. A phase reruns **from its top** after a crash, so work after a checkpoint goes in the next phase. | The interrupted `fetch_url` reran from its start. |
| **Submission** | Something handed to a conversation (input or write). `submit()` → `wait()` → `done` or `unanswered`. `requestId` makes it idempotent. | `crash-demo-1` returned the same submission after restart. |
| **Run / turn** | A turn is one model response plus its tool calls; a run is all turns from an input to the final answer. A conversation is *busy* during a run. | One digest = 7 turns. |
| **Extension / Registry** | Named bundle of tools, prompt sections, hooks and tasks, installed in a per-process registry. Only extension *names* are stored, so the code must be installed again after a restart. | `Spike` extension with `fetch_url` and `summarize`. |
| **Agent** | Per-conversation choices: model, extensions, tools, instructions, `maxTurns`, `cwd`. Stored in `pi.agent`. | Root gets digest instructions; the child gets no tools. |
| **Watch** | A live view of a conversation (or document, or task graph): first the value, then ops for every commit. This is the multi-client primitive. | `/events` fans one watch per conversation out to SSE clients. |
| **Shared state** | Your own documents (`defineDoc`) with `scope: "conversation"` or global. Watched like conversations. | Not used in the spike *(docs)*. |

## What the spike demonstrated

1. **Harness on SQLite**: `openNodeSqliteStorage("data/spike.sqlite")`. Uses Node's built-in `node:sqlite` (WAL mode). No native module to build.
2. **Multi-step durable task**: a digest of 3 URLs is one run with 7 model turns and 6 tool calls. Every turn and tool call is its own durable task.
3. **Crash recovery** (`./crash-demo.sh`): `kill -9` while the second `fetch_url` runs. The new process opens the same file and logs `2 live task(s)`: the generation waiting on its tool, and the tool `pending`. `harness.resume()` continues. Only the interrupted call reran; the first fetch and the first summary were **not** repeated. The final digest was complete and correct.
4. **Idempotent submit**: posting the same `requestId` again after the restart returned the existing submission (ID 8), not a second run.
5. **One tool and one subagent**: `fetch_url` (replay-safe GET) and `summarize`, which creates a child conversation owned by the tool call's task (pattern from the package's example 21).
6. **Two clients at once**: `node src/client.ts` follows the SSE stream while `curl` or `node src/client.ts digest` submits. Both see the same live state, including the subagent's transcript.
7. **Cost**: one digest with `deepseek/deepseek-v4.1-flash` cost **$0.0012 to $0.0018** (≈18k tokens, mostly cached input). `pi.usage` tracks it per model, and OpenRouter returns the real charge (`totalFromProvider: true`).

## Experimental: what to expect

- The README says it plainly: **"The API changes without notice between releases."** It went from 1.2.0 (the tutorial video) to 1.5.2 in about six weeks. **Pin exact versions** of all `@earendil-works/*` packages and upgrade them together; they release in lockstep.
- *(docs)* Agent events, code mode, tool search and the Cloudflare adapters are newer and move faster than the core.
- The docs are excellent but dense. The runnable examples in the [pi repo](https://github.com/earendil-works/pi/tree/main/packages/durable/test/examples) (46 of them) are the fastest way to learn a pattern. They are **not** in the npm tarball.

## Gotchas

1. **Tool replay safety is opt-in.** A tool call cut off by a crash reruns only if the tool says `replay: "safe"`. Otherwise the model gets an `interrupted` error result *(docs)*. Mark only idempotent tools as safe (GETs, lookups). A tool with side effects (send to Raindrop, write to the DB) needs its own idempotency key, or must stay non-replay-safe.
2. **A phase reruns from its top.** No sleeping or waiting in the middle of a phase. Put the effect, then commit the next checkpoint. Use `runtime.memo()` to avoid repeating an effect between "done" and "checkpoint saved" (example 12).
3. **Failed runs are quiet.** A model error (here: an upstream HTTP 429 rate limit) ends the run with `pi.live.runFailure` and settles the submission `unanswered`. It does **not** go to `onReport`. The server must watch `runFailure` itself, or a run just stops silently. The spike logs it now.
4. **One writer per storage.** No cross-process locking. Exactly one process may open the SQLite file for writing. Other processes can open it `readOnly: true`. Multi-client therefore means: one server process owns the harness, clients talk to it (HTTP/SSE). This matches the news-agent architecture (cron → API → durable → SQLite → clients).
5. **The registry is not stored.** After a restart, install the same extensions again *before* `resume()`, or tasks block on a "missing definition".
6. **IDs are global sequences.** Entry, task and submission IDs share one counter per storage (the first submission was ID 8, not 1). They are numbers, not strings.
7. **pi-schema fields are required by default.** An optional parameter I added made the model's call fail validation. Check how `pi-schema` expresses optional fields before adding one.
8. **Model choice matters more than the harness.** Same code, three models:
   - `qwen/qwen3.7-flash`: rate-limited upstream (429) at test time.
   - `openai/gpt-oss-20b`: passed the subagent text truncated with "…", the subagent made up a summary of the wrong *Firefly*, and the final answer was empty.
   - `deepseek/deepseek-v4.1-flash`: correct on every run.

   Feed this into SI-514 (model choice) and SI-513 (jev).
9. **Attribution header.** `HarnessOptions.identity` defaults to naming "pi" in OpenRouter attribution headers. Set your own app name.
10. **A URL-fetching tool is an SSRF risk.** The model (or a prompt-injected page) chooses the URL. The spike resolves the host and blocks loopback, private and link-local addresses, re-checks every redirect, and rejects non-JSON POSTs so a website can't drive the local server from the browser. Use `net.BlockList` rather than string checks: Node normalizes `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, which a hand-rolled check missed. Still open, and fine for a local spike: DNS rebinding (the host is resolved for the check, then again by `fetch`). Hotaru's feed fetcher (SI-521) needs the full guard from day one, including pinning the connection to the checked IP (an undici `Agent` with a custom `connect.lookup`).
11. **Context passing.** Every async call takes a Chord `Context` (cancellation + telemetry). `BACKGROUND_CONTEXT` is fine for scripts. Cancelling a context cancels the *wait*, never the work.

## What this means for Hotaru

- **Layering** (input for SI-516): one long-running server process owns the Harness and the SQLite file. Cron, the browser, the TUI and the CLI are all clients of that process. Never let two processes open the harness for writing.
- **Durable item pipeline** (SI-533): either one `defineTask` per item with phases (`extract → summarize → gate → dedupe → score`) and child tasks, or one agent run per item. Custom tasks give tighter control and cost no model calls for the plumbing. Prefer them for the pipeline, and keep agent runs for the chat.
- **Separate databases or a prefix**: the harness can share a SQLite file with our own tables using `{ prefix: "pi_" }`, but keeping app data (Drizzle) and harness data in separate files is simpler to back up and migrate.
- **Budget**: `harness.usage()` gives per-model costs for free. That covers most of the cost ledger (SI-534).

## Not covered (yet)

- Custom `defineTask` with phases, sleeps and child tasks *(docs, examples 11, 12, 23)*.
- Compaction for long conversations *(docs, example 24)*.
- Crashing in the middle of a subagent call. By design the replay-safe tool finds its child conversation again via `scanConversations({ ownerTaskId })`, but I didn't kill the process at that point.
- Shared global documents and watching the task graph from a UI.
