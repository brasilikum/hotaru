#!/bin/sh
# Starts Hotaru. With LITESTREAM_REPLICA_URL set, Litestream restores the
# database if it's missing, then runs the app and streams every change off-box.
# Migrations run when the app starts (packages/core runMigrations). server/index.ts is
# adapter-node's server plus headers that keep the service worker from going stale (SI-583).
set -eu

if [ -n "${LITESTREAM_REPLICA_URL:-}" ]; then
	exec litestream replicate -config /etc/litestream.yml -exec "node server/index.ts"
fi

echo "LITESTREAM_REPLICA_URL is not set: running without backups." >&2
exec node server/index.ts
