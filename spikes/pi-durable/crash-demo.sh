#!/usr/bin/env bash
# Crash-recovery demo for SI-512.
#
# 1. Start the server on a fresh database and submit the 3-URL digest.
# 2. As soon as the SECOND fetch_url starts, kill -9 the server (no cleanup, no close).
# 3. Start a new server on the same database. It finds the unfinished run and continues it.
# 4. Wait for the original submission (same ID) and print the answer.
#
# Needs OPENROUTER_API_KEY in the environment for a real model.
set -euo pipefail
cd "$(dirname "$0")"

DB=data/crash-demo.sqlite
PORT=${SPIKE_PORT:-4711}
BASE="http://127.0.0.1:$PORT"
mkdir -p data logs
rm -f "$DB" "$DB-wal" "$DB-shm"

wait_for_health() {
	for _ in $(seq 1 50); do
		curl -sf "$BASE/health" >/dev/null && return 0
		sleep 0.2
	done
	echo "server did not start" >&2
	exit 1
}

echo "── Run 1: start, submit, kill -9 mid-task ─────────────────────────────"
SPIKE_DB=$DB node src/server.ts >logs/run1.log 2>&1 &
PID=$!
wait_for_health

SUBMISSION=$(curl -sf -X POST "$BASE/digest" -H 'content-type: application/json' \
	-d '{"requestId":"crash-demo-1"}' | sed -n 's/.*"submissionId": *"\{0,1\}\([^",}]*\).*/\1/p')
echo "submitted: $SUBMISSION"

# Wait until the second fetch_url has started executing.
for _ in $(seq 1 600); do
	[ "$(grep -c 'fetch_url EXECUTING' logs/run1.log || true)" -ge 2 ] && break
	if grep -q '\[run\] root failed' logs/run1.log; then
		echo "the run failed before the second fetch:" >&2
		grep '\[run\]' logs/run1.log >&2
		kill -INT "$PID"
		exit 1
	fi
	sleep 0.2
done
kill -9 "$PID"
wait "$PID" 2>/dev/null || true
echo "killed pid $PID with SIGKILL after:"
grep '\[tool\]' logs/run1.log | sed 's/^/  /' || true

echo
echo "── Run 2: restart on the same database ────────────────────────────────"
SPIKE_DB=$DB node src/server.ts >logs/run2.log 2>&1 &
PID=$!
wait_for_health
grep -E 'Opened|  task' logs/run2.log | sed 's/^/  /'

# Re-submitting with the same requestId returns the same submission, not a second run.
AGAIN=$(curl -sf -X POST "$BASE/digest" -H 'content-type: application/json' \
	-d '{"requestId":"crash-demo-1"}' | sed -n 's/.*"submissionId": *"\{0,1\}\([^",}]*\).*/\1/p')
echo "re-submitted with the same requestId → $AGAIN (same as before: $([ "$AGAIN" = "$SUBMISSION" ] && echo yes || echo NO))"

echo "waiting for the answer…"
curl -sf "$BASE/wait/$SUBMISSION"
echo
echo "tool executions in run 2:"
grep -E '\[tool\]|\[run\]' logs/run2.log | sed 's/^/  /' || true

curl -sf "$BASE/status" | grep -A3 '"total"' | head -8 || true
kill -INT "$PID"
wait "$PID" 2>/dev/null || true
echo "done. Full logs: logs/run1.log, logs/run2.log"
