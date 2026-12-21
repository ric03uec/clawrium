#!/usr/bin/env bash
# The API harness owns the disposable stack; this command is intentionally a
# focused compiled-client contract and is invoked by test-cli when configured.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
go build -o "$tmp/clawctl" ./backend/client/cmd/clawctl
test -n "${CLAWRIUM_HOSTOPS_URL:-}" || { echo 'CLAWRIUM_HOSTOPS_URL required' >&2; exit 2; }
export CLAWRIUM_CONFIG_DIR="$tmp/config"
"$tmp/clawctl" server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
printf '%s' "${CLAWRIUM_HOSTOPS_PASSWORD:?}" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
"$tmp/clawctl" host initialize ssh-target >"$tmp/follow" 2>&1 & follower=$!
for _ in $(seq 1 20); do test -s "$tmp/follow" && break; sleep 1; done
test -s "$tmp/follow"; kill "$follower" 2>/dev/null || true; wait "$follower" || true
sleep 5
"$tmp/clawctl" host logs ssh-target >"$tmp/logs"
grep -q 'succeeded' "$tmp/logs"; grep -q 'workflow initialize' "$tmp/logs"
echo 'compiled clawctl follow-detach/logs acceptance passed'
