#!/usr/bin/env bash
# Exercise the exported operator surface in Chromium without making the PR
# path pay for the separate, full Compose interoperability acceptance gate.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
port=${CLAWRIUM_BROWSER_TEST_PORT:-31802}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-browser.XXXXXX")
server_pid=''
cleanup() {
  status=$?
  test -z "$server_pid" || kill "$server_pid" 2>/dev/null || true
  test -z "$server_pid" || wait "$server_pid" 2>/dev/null || true
  rm -rf -- "$tmp"
  exit "$status"
}
trap cleanup EXIT

node "$root/scripts/serve-export.mjs" "$root/out" "$port" >"$tmp/server.log" 2>&1 &
server_pid=$!
for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$port/sign-in" >/dev/null && break; sleep 0.1; done
curl -fsS "http://127.0.0.1:$port/sign-in" >/dev/null
PLAYWRIGHT_OUTPUT_DIR="$tmp/playwright-results" CLAWRIUM_LIVE_BASE_URL="http://127.0.0.1:$port" npm run test:browser
echo 'browser export acceptance passed'
