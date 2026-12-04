#!/bin/sh
# Fresh install with Docker Compose, from the example settings only: build, start, /health,
# create the first admin with the CLI, log in. Leaves nothing behind (containers and volume
# go at the end). Usage: scripts/compose-smoke.sh [settings file, default .env.example]
# docs/self-hosting.md
set -eu

cd "$(dirname "$0")/.."
example=${1:-.env.example}
project=hotaru-smoke
work=$(mktemp -d)
settings="$work/settings"
password='smoke-test-password-1'

# The example's values, plus what the guide tells people to fill in.
cp "$example" "$settings"
printf '\nBETTER_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" >> "$settings"
grep -q '^ORIGIN=' "$settings" || printf 'ORIGIN=https://hotaru.example.com\n' >> "$settings"
export HOTARU_ENV_FILE="$settings"

dc() { docker compose -p "$project" -f compose.yaml "$@"; }
cleanup() {
	status=$?
	[ "$status" -eq 0 ] || dc logs hotaru 2>&1 | tail -40
	dc down -v --remove-orphans > /dev/null 2>&1 || true
	rm -r "$work"
	exit "$status"
}
trap cleanup EXIT

echo '--- The overlays are valid'
ORIGIN=https://hotaru.example.com SCREENSHOT_BROWSER_PATH=x docker compose -p "$project" \
	-f compose.yaml -f compose.caddy.yaml -f compose.screenshots.yaml config --quiet

echo '--- Build and start'
dc up -d --build --wait --wait-timeout 180

echo '--- /health'
dc exec -T hotaru curl -fsS localhost:3000/health
echo

echo '--- First admin, with the command from the guide'
echo "$password" | dc exec -T hotaru node /app/packages/core/scripts/user.ts create \
	--email admin@example.com --name Admin --username admin --admin

echo '--- Log in, then the API knows the session'
dc exec -T -e PASSWORD="$password" hotaru sh -eu -c '
	login=$(curl -sS -o /dev/null -D - -w "%{http_code}" -X POST localhost:3000/api/auth/sign-in/email \
		-H "content-type: application/json" -H "origin: $ORIGIN" -H "x-real-ip: 203.0.113.5" \
		-d "{\"email\":\"admin@example.com\",\"password\":\"$PASSWORD\"}")
	echo "$login" | tail -1 | grep -qx 200 || { echo "login failed: $(echo "$login" | tail -1)"; exit 1; }
	cookie=$(echo "$login" | grep -i "^set-cookie:" | sed -E "s/^[^:]*: ([^;]*).*/\1/" | tr "\n" ";")
	curl -fsS localhost:3000/api/v1/me -H "cookie: $cookie" -H "x-real-ip: 203.0.113.5" \
		| grep -q "\"email\":\"admin@example.com\""
	test "$(curl -s -o /dev/null -w "%{http_code}" localhost:3000/api/v1/me)" = 401'

echo 'Smoke test passed.'
