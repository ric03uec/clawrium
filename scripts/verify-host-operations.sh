#!/usr/bin/env bash
# Disposable authenticated HTTP acceptance for #1120.  It deliberately owns a
# fresh Compose project, volume set, ephemeral SSH key, and no host resources.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
mode=${1:-}
case "$mode" in
  ''|api-enrollment-update|api-rotation|api-operations|api-delete|api-agent-hosts|cli-agent-hosts|cli|cli-operations|cli-update|cli-enrollment|cli-delete|browser) ;;
  *) echo "unknown host operations verifier mode: $mode" >&2; exit 2 ;;
esac
id="ops1120-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
tmp=$(mktemp -d); project="clawrium-${id}"; sandbox_tests_pid=
compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then
  test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"
  compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
fi
dc(){ docker compose -p "$project" "${compose_files[@]}" --env-file /dev/null "$@"; }
# Fixtures that run side by side each own a fixed host port pair (the server and
# the first SSH target), so no two can ever choose the same one.
fixture=${CLAWRIUM_HOSTOPS_FIXTURE:-${mode:-api}}
case "$fixture" in
  api) port=21000 ;;
  api-enrollment-update) port=21010 ;;
  api-rotation) port=21020 ;;
  api-operations) port=21030 ;;
  api-delete) port=21040 ;;
  api-agent-hosts) port=21050 ;;
  cli) port=21100 ;;
  cli-operations) port=21110 ;;
  cli-update) port=21120 ;;
  cli-enrollment) port=21130 ;;
  cli-delete) port=21140 ;;
  cli-agent-hosts) port=21150 ;;
  browser) port=21200 ;;
  browser-initialize) port=21210 ;;
  browser-update) port=21220 ;;
  browser-sandbox) port=21230 ;;
  browser-delete) port=21240 ;;
  browser-other) port=21250 ;;
  browser-agent-hosts) port=21260 ;;
  *) echo "no host ports are reserved for fixture: $fixture" >&2; exit 2 ;;
esac
ssh_port=$((port + 1))
cleanup(){ test -z "$sandbox_tests_pid" || wait "$sandbox_tests_pid" >/dev/null 2>&1 || true; test "${CLAWRIUM_KEEP_HOSTOPS:-0}" = 1 || dc --profile test-host down -v --remove-orphans >/dev/null 2>&1 || true; test "${CLAWRIUM_KEEP_HOSTOPS:-0}" = 1 || rm -rf "$tmp"; }; trap cleanup EXIT
ssh-keygen -q -t ed25519 -N '' -f "$tmp/id_ed25519"
export CLAWRIUM_TEST_SSH_AUTHORIZED_KEY CLAWRIUM_TEST_SSH_KEY_PATH CLAWRIUM_TEST_SSH_KNOWN_HOSTS
CLAWRIUM_TEST_SSH_AUTHORIZED_KEY=$(<"$tmp/id_ed25519.pub"); CLAWRIUM_TEST_SSH_KEY_PATH="$tmp/id_ed25519"; CLAWRIUM_TEST_SSH_KNOWN_HOSTS="$tmp/known_hosts"; : >"$tmp/known_hosts"
export CLAWRIUM_TEST_MODEL_STUB="$tmp/clawrium-model-stub"
CGO_ENABLED=0 go build -trimpath -o "$CLAWRIUM_TEST_MODEL_STUB" ./backend/kernel/cmd/clawrium-model-stub
# Outside the disposable directory: fetched once and reused by later runs.
export CLAWRIUM_TEST_PACKAGES="${CLAWRIUM_TEST_PACKAGES:-${XDG_CACHE_HOME:-$HOME/.cache}/clawrium-test/packages}"
mkdir -p "$CLAWRIUM_TEST_PACKAGES"
export CLAWRIUM_PORT="$port" CLAWRIUM_TEST_SSH_PORT="$ssh_port" CLAWRIUM_ADMIN_PASSWORD='isolated-operations-password' CLAWRIUM_TEST_RAW_PROBE='fixture-raw-probe-1120-7f9a'
assert_probe_absent() {
  local stage=$1 file=$2
  if grep -Fq -- "$CLAWRIUM_TEST_RAW_PROBE" "$file"; then
    echo "STAGE=$stage synthetic fixture probe reached a public surface" >&2
    return 1
  fi
}
printf 'known-safe-sample\n' >"$tmp/probe-negative"
assert_probe_absent probe-negative "$tmp/probe-negative"
printf '%s\n' "$CLAWRIUM_TEST_RAW_PROBE" >"$tmp/probe-positive"
if assert_probe_absent probe-positive "$tmp/probe-positive"; then
  echo 'STAGE=probe-positive failed to reject deliberate marker' >&2
  exit 1
fi
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then build_flag=(); else build_flag=(--build); fi
fixture_services=()
ssh_targets=(ssh-target ssh-target-2)
if test "$mode" = browser && test "${CLAWRIUM_SANDBOX_BROWSER_ONLY:-0}" = 1; then
  fixture_services=(server db ssh-target)
  ssh_targets=(ssh-target)
elif test "$mode" = api-operations || test "$mode" = api-rotation; then
  # The rejection and identity-change machines belong to enrollment. These
  # two projects exercise both primary SSH targets, including the delete flow.
  fixture_services=(server db "${ssh_targets[@]}")
fi
# Agents on hosts need only the test host, which the harness creates itself.
if test "$mode" = api-agent-hosts || test "$mode" = cli-agent-hosts; then fixture_services=(server db); fi
dc up -d "${build_flag[@]}" --wait "${fixture_services[@]}"
if [[ "$mode" = *-agent-hosts ]]; then
  verifier=$root/scripts/verify-sandbox-agents-${mode%-agent-hosts}.sh
  CLAWRIUM_HOSTOPS_URL="http://127.0.0.1:$port" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$verifier"
  exit 0
fi
if test -z "$mode" || test "$mode" = api-operations; then
  # Reuse this binary in the independent sandbox core verifier below.
  sandbox_tests="$tmp/sandbox-kernel-tests"
  CGO_ENABLED=0 go test -c -o "$sandbox_tests" ./backend/kernel/apps/sandboxes & sandbox_tests_pid=$!
fi
for _ in $(seq 1 20); do
  if dc exec -T server sh -ec 'for host do ssh-keyscan -p 2222 "$host"; done' sh "${ssh_targets[@]}" >"$tmp/known_hosts" 2>/dev/null && test -s "$tmp/known_hosts"; then break; fi
  sleep 1
done
test -s "$tmp/known_hosts" || { echo 'STAGE=pin-internal-ssh-target failed' >&2; exit 1; }
base=http://127.0.0.1:$port; cookie="$tmp/cookie"
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/hosts/ssh-target/logs")" = 401
for target in "${ssh_targets[@]}"; do
  curl -fsS -b "$cookie" -H 'Content-Type: application/json' --data "$(jq -nc --arg id "$target" '{id:$id,platform:"ubuntu/x86_64"}')" "$base/api/hosts/enroll" >/dev/null
done
run_sandbox_core() {
  wait "$sandbox_tests_pid"
  sandbox_tests_pid=
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_SANDBOX_TEST_BINARY="$sandbox_tests" "$root/scripts/verify-sandbox-api-core.sh"
}
if test "$mode" = api-delete; then
  (source "$root/scripts/verify-host-delete-api.sh")
  exit 0
fi
if test -z "$mode"; then
  run_sandbox_core
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-sandbox-agents-api.sh"
fi
if test -z "$mode" || test "$mode" = api-enrollment-update; then
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-host-enrollment-api.sh"
	CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-sandbox-api.sh"
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_HOSTOPS_COOKIE="$cookie" CLAWRIUM_HOSTOPS_TMP="$tmp" "$root/scripts/verify-host-update-api.sh"
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-provider-remove-api.sh"
fi
if test -z "$mode" || test "$mode" = api-rotation; then
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' "$root/scripts/verify-host-rotation-api.sh"
  # Provider acceptance runs here because this group finishes well before the
  # others. Its contract binary is built late so dependencies are cached.
  CGO_ENABLED=0 go test -c -o "$tmp/provider-kernel-tests" ./backend/kernel/apps/providers
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_PROVIDER_TEST_BINARY="$tmp/provider-kernel-tests" "$root/scripts/verify-provider-api.sh"
  CGO_ENABLED=0 go test -c -o "$tmp/agent-kernel-tests" ./backend/kernel/apps/agents
  CGO_ENABLED=0 go test -c -o "$tmp/server-kernel-tests" ./backend/kernel/cmd/clawrium-server
  CGO_ENABLED=0 go test -c -o "$tmp/activity-kernel-tests" ./backend/kernel/apps/activity
  CGO_ENABLED=0 go test -c -o "$tmp/operations-kernel-tests" ./backend/kernel/apps/operations
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_AGENT_TEST_BINARY="$tmp/agent-kernel-tests" CLAWRIUM_SERVER_TEST_BINARY="$tmp/server-kernel-tests" CLAWRIUM_ACTIVITY_TEST_BINARY="$tmp/activity-kernel-tests" CLAWRIUM_OPERATIONS_TEST_BINARY="$tmp/operations-kernel-tests" "$root/scripts/verify-agent-api.sh"
  # Run alone, rotation leaves provider update to the operations fixture,
  # which has more room in its step budget.
  test "$mode" = api-rotation || CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_PROVIDER_TEST_BINARY="$tmp/provider-kernel-tests" "$root/scripts/verify-provider-update-api.sh"
fi
if test "$mode" = api-enrollment-update || test "$mode" = api-rotation; then exit 0; fi
if [[ "$mode" = cli* ]]; then
  if test "$mode" = cli || test "$mode" = cli-operations; then
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-host-operations-cli.sh"
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-provider-cli.sh"
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-agent-cli.sh"
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-provider-update-cli.sh"
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-provider-remove-cli.sh"
  fi
  if test "$mode" = cli || test "$mode" = cli-update; then
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-host-update-cli.sh"
  fi
  if test "$mode" = cli || test "$mode" = cli-enrollment; then
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-host-enrollment-cli.sh"
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-sandbox-cli.sh"
  fi
  if test "$mode" = cli || test "$mode" = cli-delete; then
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-host-delete-cli.sh"
    # Last, in the same project: no further networks for the shared fixtures.
    CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" "$root/scripts/verify-test-host.sh"
  fi
  exit $?
fi
if test "$mode" = browser; then
  go build -o "$tmp/clawctl" ./backend/client/cmd/clawctl
  if test -n "${CLAWRIUM_HOSTOPS_BROWSER_READY_FILE:-}"; then
    for _ in $(seq 1 1200); do
      if test -f "$CLAWRIUM_HOSTOPS_BROWSER_READY_FILE"; then
        test "$(cat "$CLAWRIUM_HOSTOPS_BROWSER_READY_FILE")" = ready || { echo 'STAGE=frontend-deps failed before browser fixture' >&2; exit 1; }
        break
      fi
      sleep 0.1
    done
    test -f "$CLAWRIUM_HOSTOPS_BROWSER_READY_FILE" || { echo 'STAGE=frontend-deps readiness timed out' >&2; exit 1; }
  fi
  browser_args=(tests/live-http.browser.spec.ts tests/sandboxes.browser.spec.ts tests/host-routes.browser.spec.ts tests/providers.browser.spec.ts tests/agents.browser.spec.ts tests/agent-hosts.browser.spec.ts tests/gui-pages.browser.spec.ts --grep "${CLAWRIUM_HOSTOPS_BROWSER_GREP:-follows host history|host queue|@host-initialize|@host-status|@host-update|@host-delete|@provider-1173|@provider-1176|@provider-1177|@agent-1174|@agent-1175|@agent-1178|@agent-1204|@agent-1205|@gui-1179|@gui-1209|@gui-1211|@gui-1212|@gui-1213}")
  # The history case restarts the server every case here shares, so a selection
  # that includes it runs one worker; so does an unselected run.
  workers=${CLAWRIUM_HOSTOPS_BROWSER_WORKERS:-}
  test -n "${CLAWRIUM_HOSTOPS_BROWSER_GREP:-}" || workers=${workers:-1}
  test -z "$workers" || browser_args+=("--workers=$workers")
  if test -n "${CLAWRIUM_HOSTOPS_BROWSER_GREP_INVERT:-}"; then browser_args+=(--grep-invert "$CLAWRIUM_HOSTOPS_BROWSER_GREP_INVERT"); fi
  PLAYWRIGHT_OUTPUT_DIR="$tmp/playwright-results" CLAWRIUM_LIVE_BASE_URL="$base" CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' CLAWRIUM_HOSTOPS_CLAWCTL="$tmp/clawctl" CLAWRIUM_HOSTOPS_CONFIG_DIR="$tmp/clawctl-config" CLAWRIUM_HOSTOPS_PROJECT="$project" npx playwright test "${browser_args[@]}"
  exit $?
fi
if test "$mode" = api-operations; then
  run_sandbox_core
  CGO_ENABLED=0 go test -c -o "$tmp/provider-kernel-tests" ./backend/kernel/apps/providers
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PROJECT="$project" CLAWRIUM_PROVIDER_TEST_BINARY="$tmp/provider-kernel-tests" "$root/scripts/verify-provider-update-api.sh"
fi
curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target/operations" >"$tmp/op1" & p1=$!
curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target-2/operations" >"$tmp/op2" & p2=$!
wait "$p1" "$p2"; op=$(jq -r .id "$tmp/op1"); op2=$(jq -r .id "$tmp/op2")
queued=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target/operations" | jq -r .id)
for _ in $(seq 1 20); do
  a=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$op\").status"); b=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$op2\").status"); q=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$queued\").status"); test "$a" = running && test "$b" = running && test "$q" = waiting && break; sleep 1
done
test "$a" = running; test "$b" = running; test "$q" = waiting
second="$tmp/second-cookie"
curl --max-time 3 -fsS -c "$second" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
curl --max-time 3 -fsS "$base/healthz" >/dev/null
curl --max-time 3 -fsS -b "$second" "$base/api/hosts" >"$tmp/hosts.json"
jq -e '.hosts | map(.id) | index("ssh-target") and index("ssh-target-2")' "$tmp/hosts.json" >/dev/null
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$op\").status")" = running
for url in "$base/api/hosts" "$base/api/hosts/ssh-target/logs" "$base/api/hosts/ssh-target/logs/$op/follow"; do test "$(curl --max-time 3 -s -o /dev/null -w '%{http_code}' "$url")" = 401; test "$(curl --max-time 3 -s -o /dev/null -w '%{http_code}' -H 'Cookie: clawrium_session=invalid' "$url")" = 401; done
test "$(curl --max-time 3 -s -o /dev/null -w '%{http_code}' -X POST "$base/api/hosts/ssh-target/operations")" = 401
test "$(curl --max-time 3 -s -o /dev/null -w '%{http_code}' -X POST -H 'Cookie: clawrium_session=invalid' "$base/api/hosts/ssh-target/operations")" = 401
curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" >"$tmp/first-history.json"
jq -e '.operations[] | select(.id != null) | .actual_state // {}' "$tmp/first-history.json" >/dev/null
assert_probe_absent http-running-history "$tmp/first-history.json"
# Close one literal live SSE follower before terminal state, then prove the
# same operation remains durable and completes through a later follower.
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target/logs/$op/follow" >"$tmp/live-follow.sse" & live_follow=$!
for _ in $(seq 1 20); do grep -q 'workflow initialize started' "$tmp/live-follow.sse" && kill -0 "$live_follow" 2>/dev/null && break; sleep 1; done
grep -q 'workflow initialize started' "$tmp/live-follow.sse"; kill "$live_follow"; wait "$live_follow" || true
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target/logs/$op/follow" >"$tmp/follow.sse"
assert_probe_absent sse-success "$tmp/follow.sse"
grep -q 'complete' "$tmp/follow.sse"
curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" >"$tmp/completed-history.json"
jq -e ".operations[] | select(.id==\"$op\" and .status==\"succeeded\") | .actual_state.platform == \"ubuntu/x86_64\" and .actual_state.health == \"observed\"" "$tmp/completed-history.json" >/dev/null
assert_probe_absent http-success-history "$tmp/completed-history.json"
# Finish the independent target before making it unreachable for the dedicated
# failure case.  Persist followers before inspecting them: piping curl to grep
# can turn a successful stream into a pipefail SIGPIPE.
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target-2/logs/$op2/follow" >"$tmp/op2-follow.sse"
grep -q 'complete' "$tmp/op2-follow.sse"
curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" >"$tmp/op2-completed-history.json"
jq -e ".operations[] | select(.id==\"$op2\" and .status==\"succeeded\")" "$tmp/op2-completed-history.json" >/dev/null
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target/logs/$queued/follow" >"$tmp/queued-follow.sse"
grep -q 'complete' "$tmp/queued-follow.sse"
curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" >"$tmp/queued-completed-history.json"
jq -e ".operations[] | select(.id==\"$queued\" and .status==\"succeeded\")" "$tmp/queued-completed-history.json" >/dev/null
# Make one owned target unreachable to prove that the public failure history
# contains the safe failure state, not raw SSH/Ansible diagnostics or canaries.
dc stop ssh-target-2 >/dev/null
failed=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target-2/operations" | jq -r .id)
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target-2/logs/$failed/follow" >"$tmp/failure.sse"
curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" >"$tmp/failed-history.json"
jq -e ".operations[] | select(.id==\"$failed\" and .status==\"failed\") | .lines | index(\"remote platform or health check failed\")" "$tmp/failed-history.json" >/dev/null
assert_probe_absent sse-failure "$tmp/failure.sse"
assert_probe_absent http-failure-history "$tmp/failed-history.json"
dc up -d --wait ssh-target-2 >/dev/null
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$queued\").status")" = succeeded
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r '.operations[0].status')" = succeeded
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r '.operations[0].status')" = succeeded
dc kill server >/dev/null
export CLAWRIUM_OPERATION_LIMIT=1
dc up -d --wait server >/dev/null
for _ in $(seq 1 20); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
cookie="$tmp/cookie-limit"; curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
running=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target/operations" | jq -r .id)
waiting=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target-2/operations" | jq -r .id)
for _ in $(seq 1 20); do a=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$running\").status"); b=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$waiting\").status"); test "$a" = running && test "$b" = waiting && break; sleep 1; done
test "$a" = running; test "$b" = waiting
dc kill server >/dev/null
dc up -d --wait server >/dev/null
for _ in $(seq 1 20); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
cookie="$tmp/cookie-restart"; curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$running\").status")" = interrupted
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$running\").finished_at")" != null
for _ in $(seq 1 20); do test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$waiting\").status")" = succeeded && break; sleep 1; done
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$waiting\").status")" = succeeded
echo 'host operations API acceptance passed'

(source "$root/scripts/verify-host-delete-api.sh")
