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
"$tmp/clawctl" host initialize ssh-target >"$tmp/follow.out" 2>"$tmp/follow.err" & follower=$!
for _ in $(seq 1 20); do test -s "$tmp/follow.out" && grep -q 'workflow initialize' "$tmp/follow.out" && kill -0 "$follower" 2>/dev/null && break; sleep 1; done
test -s "$tmp/follow.out"; grep -q 'workflow initialize' "$tmp/follow.out"; kill -0 "$follower"; kill "$follower"; wait "$follower" || true
for _ in $(seq 1 20); do "$tmp/clawctl" host logs ssh-target >"$tmp/logs"; grep -q 'succeeded' "$tmp/logs" && break; sleep 1; done
grep -q 'succeeded' "$tmp/logs"; grep -q 'workflow initialize' "$tmp/logs"
test -z "${CLAWRIUM_TEST_RAW_CANARY:-}" || ! grep -F "$CLAWRIUM_TEST_RAW_CANARY" "$tmp/follow.out" "$tmp/follow.err" "$tmp/logs"
echo 'compiled clawctl follow-detach/logs acceptance passed'
