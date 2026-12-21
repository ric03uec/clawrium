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
test -s "$tmp/follow.out"; grep -q 'workflow initialize' "$tmp/follow.out"; kill -0 "$follower"
# A separate stored session must be able to sign in and observe health, its
# own signed-in status, the enrolled host collection, and the same live work.
second_config="$tmp/second-config"
CLAWRIUM_CONFIG_DIR="$second_config" "$tmp/clawctl" server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
printf '%s' "${CLAWRIUM_HOSTOPS_PASSWORD:?}" | CLAWRIUM_CONFIG_DIR="$second_config" "$tmp/clawctl" sign-in --password-stdin >/dev/null
CLAWRIUM_CONFIG_DIR="$second_config" "$tmp/clawctl" status >"$tmp/second-status"
grep -q 'Server:' "$tmp/second-status"; grep -q 'Session: signed in' "$tmp/second-status"
CLAWRIUM_CONFIG_DIR="$second_config" "$tmp/clawctl" host get >"$tmp/second-hosts"
grep -q '^ssh-target ubuntu/x86_64$' "$tmp/second-hosts"; grep -q '^ssh-target-2 ubuntu/x86_64$' "$tmp/second-hosts"
CLAWRIUM_CONFIG_DIR="$second_config" "$tmp/clawctl" host logs ssh-target >"$tmp/second-live-logs"
grep -q 'running' "$tmp/second-live-logs"
kill "$follower"; wait "$follower" || true
for _ in $(seq 1 20); do "$tmp/clawctl" host logs ssh-target >"$tmp/logs"; grep -q 'succeeded' "$tmp/logs" && break; sleep 1; done
grep -q 'succeeded' "$tmp/logs"; grep -q 'workflow initialize' "$tmp/logs"
test -n "${CLAWRIUM_HOSTOPS_PROJECT:-}" || { echo 'CLAWRIUM_HOSTOPS_PROJECT required' >&2; exit 2; }
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null)
"${compose[@]}" stop ssh-target-2 >/dev/null
if "$tmp/clawctl" host initialize ssh-target-2 >"$tmp/failure.out" 2>"$tmp/failure.err"; then
  echo 'unavailable host unexpectedly succeeded' >&2; exit 1
fi
"$tmp/clawctl" host logs ssh-target-2 >"$tmp/failure.logs"
grep -q 'failed' "$tmp/failure.logs"; grep -q 'workflow initialize failed' "$tmp/failure.logs"
"${compose[@]}" up -d --wait ssh-target-2 >/dev/null
"$tmp/clawctl" host initialize ssh-target >"$tmp/restart.out" 2>"$tmp/restart.err" & interrupted=$!
for _ in $(seq 1 20); do test -s "$tmp/restart.out" && kill -0 "$interrupted" 2>/dev/null && break; sleep 1; done
kill -0 "$interrupted"
"${compose[@]}" kill server >/dev/null
"${compose[@]}" up -d server >/dev/null
for _ in $(seq 1 20); do curl -fsS "$CLAWRIUM_HOSTOPS_URL/healthz" >/dev/null && break; sleep 1; done
printf '%s' "$CLAWRIUM_HOSTOPS_PASSWORD" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
if wait "$interrupted"; then echo 'interrupted follow unexpectedly succeeded' >&2; exit 1; fi
for _ in $(seq 1 20); do "$tmp/clawctl" host logs ssh-target >"$tmp/interrupted.logs" && grep -q 'workflow interrupted by kernel restart' "$tmp/interrupted.logs" && break; sleep 1; done
grep -q 'interrupted' "$tmp/interrupted.logs"; grep -q 'workflow interrupted by kernel restart' "$tmp/interrupted.logs"
assert_probe_absent cli-follow-stdout "$tmp/follow.out"
assert_probe_absent cli-follow-stderr "$tmp/follow.err"
assert_probe_absent cli-history "$tmp/logs"
echo 'compiled clawctl follow-detach/logs acceptance passed'
