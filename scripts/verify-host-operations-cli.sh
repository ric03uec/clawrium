#!/usr/bin/env bash
# The API harness owns the disposable stack; this command is intentionally a
# focused compiled-client contract and is invoked by test-cli when configured.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
go build -o "$tmp/clawctl" ./backend/client/cmd/clawctl
test -n "${CLAWRIUM_HOSTOPS_URL:-}" || { echo 'CLAWRIUM_HOSTOPS_URL required' >&2; exit 2; }
export CLAWRIUM_CONFIG_DIR="$tmp/config"
assert_probe_absent() {
  local stage=$1 file=$2
  if test -n "${CLAWRIUM_TEST_RAW_PROBE:-}" && grep -Fq -- "$CLAWRIUM_TEST_RAW_PROBE" "$file"; then
    echo "STAGE=$stage synthetic fixture probe reached clawctl output" >&2
    return 1
  fi
}
printf 'known-safe-sample\n' >"$tmp/probe-negative"
assert_probe_absent cli-probe-negative "$tmp/probe-negative"
if test -n "${CLAWRIUM_TEST_RAW_PROBE:-}"; then
  printf '%s\n' "$CLAWRIUM_TEST_RAW_PROBE" >"$tmp/probe-positive"
  if assert_probe_absent cli-probe-positive "$tmp/probe-positive"; then
    echo 'STAGE=cli-probe-positive failed to reject deliberate marker' >&2
    exit 1
  fi
fi
"$tmp/clawctl" server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
printf '%s' "${CLAWRIUM_HOSTOPS_PASSWORD:?}" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
"$tmp/clawctl" host initialize ssh-target >"$tmp/follow.out" 2>"$tmp/follow.err" & follower=$!
for _ in $(seq 1 20); do test -s "$tmp/follow.out" && grep -q 'workflow initialize' "$tmp/follow.out" && kill -0 "$follower" 2>/dev/null && break; sleep 1; done
test -s "$tmp/follow.out"; grep -q 'workflow initialize' "$tmp/follow.out"; kill -0 "$follower"; kill "$follower"; wait "$follower" || true
for _ in $(seq 1 20); do "$tmp/clawctl" host logs ssh-target >"$tmp/logs"; grep -q 'succeeded' "$tmp/logs" && break; sleep 1; done
grep -q 'succeeded' "$tmp/logs"; grep -q 'workflow initialize' "$tmp/logs"
assert_probe_absent cli-follow-stdout "$tmp/follow.out"
assert_probe_absent cli-follow-stderr "$tmp/follow.err"
assert_probe_absent cli-history "$tmp/logs"
echo 'compiled clawctl follow-detach/logs acceptance passed'
