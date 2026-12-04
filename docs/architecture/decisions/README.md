# Architecture decisions

Decisions that hold across Hotaru, with the alternatives that were rejected and why. Rules that follow from them are in [../conventions.md](../conventions.md).

<!-- ADR-INDEX:START -->
| ADR | Decision | Status | Date | Decided by |
| --- | --- | --- | --- | --- |
| [ADR-0001](./ADR-0001-one-process-runs-web-app-and-pipeline.md) | One process runs the web app and the durable pipeline | accepted | 2026-11-12 | Stefan Imhoff |
| [ADR-0002](./ADR-0002-app-data-and-pi-durable-in-separate-sqlite-files.md) | App data and pi-durable data live in separate SQLite files | accepted | 2026-11-12 | Stefan Imhoff |
| [ADR-0003](./ADR-0003-better-auth-for-authentication.md) | Better Auth handles authentication | accepted | 2026-11-12 | Stefan Imhoff |
| [ADR-0004](./ADR-0004-feed-fetches-run-in-a-plain-loop-not-durable-tasks.md) | Feed fetches run in a plain loop, not as durable tasks | accepted | 2026-11-12 | Stefan Imhoff |
| [ADR-0005](./ADR-0005-one-durable-task-per-batch-one-phase-per-stage.md) | The item pipeline runs one durable task per batch, with one phase per stage | accepted | 2026-11-14 | Stefan Imhoff |
| [ADR-0006](./ADR-0006-one-capability-list-drives-api-sdk-and-scopes.md) | One capability list drives the API, the SDK and token scopes | accepted | 2026-11-18 | Stefan Imhoff |
<!-- ADR-INDEX:END -->
