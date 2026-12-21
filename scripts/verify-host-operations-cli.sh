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
# Status is deliberately a separate, literal client action. Its later reads
# must project the same observation instead of sampling the machine again.
"$tmp/clawctl" host check ssh-target >"$tmp/status-ready.out"
grep -q 'Readiness: ready' "$tmp/status-ready.out"; grep -q 'cpu=' "$tmp/status-ready.out"; grep -q 'memory=' "$tmp/status-ready.out"; grep -q 'disk ' "$tmp/status-ready.out"
"$tmp/clawctl" host describe ssh-target --json >"$tmp/status-describe.json"
"$tmp/clawctl" host list --json >"$tmp/status-list.json"
observed=$(jq -r '.host.last_observed_at' "$tmp/status-describe.json")
test "$observed" != null
test "$(jq -r '.hosts[] | select(.name == "ssh-target") | .last_observed_at' "$tmp/status-list.json")" = "$observed"
"$tmp/clawctl" host describe ssh-target --json >"$tmp/status-read-again.json"
test "$(jq -r '.host.last_observed_at' "$tmp/status-read-again.json")" = "$observed"
test -n "${CLAWRIUM_HOSTOPS_PROJECT:-}" || { echo 'CLAWRIUM_HOSTOPS_PROJECT required' >&2; exit 2; }
compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then
  compose_files+=(-f "$root/build/docker-compose.verifier.yml")
fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then
  test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"
  compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
fi
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null)
assert_verifier_server_image() {
  test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" && return 0
  local expected actual container
  expected=$(docker image inspect -f '{{.Id}}' "$CLAWRIUM_VERIFIER_IMAGE")
  container=$("${compose[@]}" ps -q server)
  test -n "$container"
  actual=$(docker inspect -f '{{.Image}}' "$container")
  if test "$actual" != "$expected"; then
    printf 'STAGE=verifier-image expected=%s actual=%s\n' "$expected" "$actual" >&2
    return 1
  fi
  printf 'PASS: immutable verifier server image\n'
}
# The literal client starts two independent hosts and a same-host successor.
# The fixture-only remote observation delay keeps this state inspectable.
"$tmp/clawctl" host initialize ssh-target >"$tmp/overlap-a.out" 2>"$tmp/overlap-a.err" & overlap_a=$!
"$tmp/clawctl" host initialize ssh-target-2 >"$tmp/overlap-b.out" 2>"$tmp/overlap-b.err" & overlap_b=$!
sleep 1
"$tmp/clawctl" host initialize ssh-target >"$tmp/serial.out" 2>"$tmp/serial.err" & serial=$!
for _ in $(seq 1 20); do
  "$tmp/clawctl" host logs ssh-target >"$tmp/overlap-a.logs"
  "$tmp/clawctl" host logs ssh-target-2 >"$tmp/overlap-b.logs"
  overlap_a_id=$(awk '$2 == "initialize" && $3 == "running" { print $1; exit }' "$tmp/overlap-a.logs")
  overlap_b_id=$(awk '$2 == "initialize" && $3 == "running" { print $1; exit }' "$tmp/overlap-b.logs")
  serial_id=$(awk '$2 == "initialize" && $3 == "waiting" { print $1; exit }' "$tmp/overlap-a.logs")
  test -n "$overlap_a_id" && test -n "$overlap_b_id" && test -n "$serial_id" && break
  sleep 1
done
test -n "$overlap_a_id"; test -n "$overlap_b_id"; test -n "$serial_id"
grep -q "^$overlap_a_id initialize running .* [0-9]*ms$" "$tmp/overlap-a.logs"
grep -q "^$serial_id initialize waiting .* 0ms$" "$tmp/overlap-a.logs"
grep -q "^$overlap_b_id initialize running .* [0-9]*ms$" "$tmp/overlap-b.logs"
wait "$overlap_a"; wait "$overlap_b"; wait "$serial"
"$tmp/clawctl" host logs ssh-target >"$tmp/serial-complete.logs"
"$tmp/clawctl" host logs ssh-target-2 >"$tmp/overlap-complete.logs"
grep -q "^$overlap_a_id initialize succeeded .* [1-9][0-9]*ms$" "$tmp/serial-complete.logs"
grep -q "^$serial_id initialize succeeded .* [1-9][0-9]*ms$" "$tmp/serial-complete.logs"
grep -q "^$overlap_b_id initialize succeeded .* [1-9][0-9]*ms$" "$tmp/overlap-complete.logs"
test "$(grep -n "^$overlap_a_id initialize succeeded" "$tmp/serial-complete.logs" | cut -d: -f1)" -lt "$(grep -n "^$serial_id initialize succeeded" "$tmp/serial-complete.logs" | cut -d: -f1)"
"${compose[@]}" stop ssh-target-2 >/dev/null
if "$tmp/clawctl" host initialize ssh-target-2 >"$tmp/failure.out" 2>"$tmp/failure.err"; then
  echo 'unavailable host unexpectedly succeeded' >&2; exit 1
fi
"$tmp/clawctl" host logs ssh-target-2 >"$tmp/failure.logs"
grep -q 'failed' "$tmp/failure.logs"; grep -q 'workflow initialize failed' "$tmp/failure.logs"
if "$tmp/clawctl" host check ssh-target-2 >"$tmp/status-unreachable.out" 2>"$tmp/status-unreachable.err"; then
  echo 'unreachable host check unexpectedly succeeded' >&2; exit 1
fi
grep -q 'host unreachable' "$tmp/status-unreachable.out" "$tmp/status-unreachable.err"
"${compose[@]}" up -d --wait ssh-target-2 >/dev/null
# At an explicit global limit of one, different hosts are visible as running
# and waiting through clawctl.  Restart interrupts exactly the running work;
# the persisted waiting operation resumes and completes afterwards.
export CLAWRIUM_OPERATION_LIMIT=1
"${compose[@]}" kill server >/dev/null
"${compose[@]}" up -d server >/dev/null
assert_verifier_server_image
for _ in $(seq 1 20); do curl -fsS "$CLAWRIUM_HOSTOPS_URL/healthz" >/dev/null && break; sleep 1; done
printf '%s' "$CLAWRIUM_HOSTOPS_PASSWORD" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
"$tmp/clawctl" host initialize ssh-target >"$tmp/restart.out" 2>"$tmp/restart.err" & interrupted=$!
for _ in $(seq 1 20); do test -s "$tmp/restart.out" && kill -0 "$interrupted" 2>/dev/null && break; sleep 1; done
kill -0 "$interrupted"
"$tmp/clawctl" host initialize ssh-target-2 >"$tmp/global-wait.out" 2>"$tmp/global-wait.err" & global_wait=$!
for _ in $(seq 1 20); do
  "$tmp/clawctl" host logs ssh-target >"$tmp/restart-running.logs"
  "$tmp/clawctl" host logs ssh-target-2 >"$tmp/global-wait.logs"
  interrupted_id=$(awk '$2 == "initialize" && $3 == "running" { print $1; exit }' "$tmp/restart-running.logs")
  global_wait_id=$(awk '$2 == "initialize" && $3 == "waiting" { print $1; exit }' "$tmp/global-wait.logs")
  test -n "$interrupted_id" && test -n "$global_wait_id" && break
  sleep 1
done
test -n "$interrupted_id"; test -n "$global_wait_id"
grep -q "^$interrupted_id initialize running .* [0-9]*ms$" "$tmp/restart-running.logs"
grep -q "^$global_wait_id initialize waiting .* 0ms$" "$tmp/global-wait.logs"
"${compose[@]}" kill server >/dev/null
"${compose[@]}" up -d server >/dev/null
assert_verifier_server_image
for _ in $(seq 1 20); do curl -fsS "$CLAWRIUM_HOSTOPS_URL/healthz" >/dev/null && break; sleep 1; done
printf '%s' "$CLAWRIUM_HOSTOPS_PASSWORD" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
if wait "$interrupted"; then echo 'interrupted follow unexpectedly succeeded' >&2; exit 1; fi
wait "$global_wait" || true
for _ in $(seq 1 20); do "$tmp/clawctl" host logs ssh-target >"$tmp/interrupted.logs" && "$tmp/clawctl" host logs ssh-target-2 >"$tmp/global-complete.logs" && grep -q "^$interrupted_id initialize interrupted" "$tmp/interrupted.logs" && grep -q "^$global_wait_id initialize succeeded" "$tmp/global-complete.logs" && break; sleep 1; done
grep -q "^$interrupted_id initialize interrupted .* [1-9][0-9]*ms$" "$tmp/interrupted.logs"; grep -q 'workflow interrupted by kernel restart' "$tmp/interrupted.logs"
grep -q "^$global_wait_id initialize succeeded .* [1-9][0-9]*ms$" "$tmp/global-complete.logs"
assert_probe_absent cli-follow-stdout "$tmp/follow.out"
assert_probe_absent cli-follow-stderr "$tmp/follow.err"
assert_probe_absent cli-history "$tmp/logs"
echo 'compiled clawctl follow-detach/logs acceptance passed'
