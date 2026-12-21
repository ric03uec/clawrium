#!/usr/bin/env bash
# Disposable authenticated HTTP acceptance for #1120.  It deliberately owns a
# fresh Compose project, volume set, ephemeral SSH key, and no host resources.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
id="ops1120-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
tmp=$(mktemp -d); project="clawrium-${id}"; port=18121; ssh_port=18221
cleanup(){ test "${CLAWRIUM_KEEP_HOSTOPS:-0}" = 1 || docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" --env-file /dev/null down -v --remove-orphans >/dev/null 2>&1 || true; test "${CLAWRIUM_KEEP_HOSTOPS:-0}" = 1 || rm -rf "$tmp"; }; trap cleanup EXIT
ssh-keygen -q -t ed25519 -N '' -f "$tmp/id_ed25519"
export CLAWRIUM_TEST_SSH_AUTHORIZED_KEY CLAWRIUM_TEST_SSH_KEY_PATH CLAWRIUM_TEST_SSH_KNOWN_HOSTS
CLAWRIUM_TEST_SSH_AUTHORIZED_KEY=$(<"$tmp/id_ed25519.pub"); CLAWRIUM_TEST_SSH_KEY_PATH="$tmp/id_ed25519"; CLAWRIUM_TEST_SSH_KNOWN_HOSTS="$tmp/known_hosts"; : >"$tmp/known_hosts"
export CLAWRIUM_PORT="$port" CLAWRIUM_TEST_SSH_PORT="$ssh_port" CLAWRIUM_ADMIN_PASSWORD='isolated-operations-password' CLAWRIUM_TEST_RAW_CANARY='fixture-raw-probe-1120-7f9a'
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null up -d --build --wait
for _ in $(seq 1 20); do
  if docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null exec -T server sh -c 'ssh-keyscan -p 2222 ssh-target; ssh-keyscan -p 2222 ssh-target-2' >"$tmp/known_hosts" 2>/dev/null && test -s "$tmp/known_hosts"; then break; fi
  sleep 1
done
test -s "$tmp/known_hosts" || { echo 'STAGE=pin-internal-ssh-target failed' >&2; exit 1; }
base=http://127.0.0.1:$port; cookie="$tmp/cookie"
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/hosts/ssh-target/logs")" = 401
curl -fsS -b "$cookie" -H 'Content-Type: application/json' --data '{"id":"ssh-target","platform":"ubuntu/x86_64"}' "$base/api/hosts/enroll" >/dev/null
curl -fsS -b "$cookie" -H 'Content-Type: application/json' --data '{"id":"ssh-target-2","platform":"ubuntu/x86_64"}' "$base/api/hosts/enroll" >/dev/null
if test "${1:-}" = cli; then
  CLAWRIUM_HOSTOPS_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' "$root/scripts/verify-host-operations-cli.sh"
  exit $?
fi
if test "${1:-}" = browser; then
  CLAWRIUM_LIVE_BASE_URL="$base" CLAWRIUM_HOSTOPS_PASSWORD='isolated-operations-password' npx playwright test tests/live-http.browser.spec.ts --grep 'follows host history'
  exit $?
fi
curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target/operations" >"$tmp/op1" & p1=$!
curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target-2/operations" >"$tmp/op2" & p2=$!
wait "$p1" "$p2"; op=$(jq -r .id "$tmp/op1"); op2=$(jq -r .id "$tmp/op2")
queued=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target/operations" | jq -r .id)
for _ in $(seq 1 20); do
  a=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$op\").status"); b=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$op2\").status"); q=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$queued\").status"); test "$a" = running && test "$b" = running && test "$q" = waiting && break; sleep 1
done
test "$a" = running; test "$b" = running; test "$q" = waiting
first_history=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs")
printf '%s' "$first_history" | jq -e '.operations[] | select(.id != null) | .actual_state // {}' >/dev/null
! printf '%s' "$first_history" | grep -F "$CLAWRIUM_TEST_RAW_CANARY"
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target/logs/$op/follow" >"$tmp/follow.sse"
! grep -F "$CLAWRIUM_TEST_RAW_CANARY" "$tmp/follow.sse"
grep -q 'complete' "$tmp/follow.sse"
completed_history=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs")
printf '%s' "$completed_history" | jq -e ".operations[] | select(.id==\"$op\" and .status==\"succeeded\") | .actual_state.platform == \"ubuntu/x86_64\" and .actual_state.health == \"observed\"" >/dev/null
! printf '%s' "$completed_history" | grep -F "$CLAWRIUM_TEST_RAW_CANARY"
# Make one owned target unreachable to prove that the public failure history
# contains the safe failure state, not raw SSH/Ansible diagnostics or canaries.
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null stop ssh-target-2 >/dev/null
failed=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target-2/operations" | jq -r .id)
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target-2/logs/$failed/follow" >"$tmp/failure.sse"
failed_history=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs")
printf '%s' "$failed_history" | jq -e ".operations[] | select(.id==\"$failed\" and .status==\"failed\") | .lines | index(\"remote platform or health check failed\")" >/dev/null
! grep -F "$CLAWRIUM_TEST_RAW_CANARY" "$tmp/failure.sse"
! printf '%s' "$failed_history" | grep -F "$CLAWRIUM_TEST_RAW_CANARY"
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null up -d --wait ssh-target-2 >/dev/null
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target-2/logs/$op2/follow" | grep -q 'complete'
curl -fsSN -b "$cookie" "$base/api/hosts/ssh-target/logs/$queued/follow" | grep -q 'complete'
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$queued\").status")" = succeeded
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r '.operations[0].status')" = succeeded
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r '.operations[0].status')" = succeeded
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null kill server >/dev/null
export CLAWRIUM_OPERATION_LIMIT=1
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null up -d server >/dev/null
for _ in $(seq 1 20); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
cookie="$tmp/cookie-limit"; curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
running=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target/operations" | jq -r .id)
waiting=$(curl -fsS -b "$cookie" -X POST "$base/api/hosts/ssh-target-2/operations" | jq -r .id)
for _ in $(seq 1 20); do a=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$running\").status"); b=$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$waiting\").status"); test "$a" = running && test "$b" = waiting && break; sleep 1; done
test "$a" = running; test "$b" = waiting
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null kill server >/dev/null
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null up -d server >/dev/null
for _ in $(seq 1 20); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
cookie="$tmp/cookie-restart"; curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$running\").status")" = interrupted
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$running\").finished_at")" != null
for _ in $(seq 1 20); do test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$waiting\").status")" = succeeded && break; sleep 1; done
test "$(curl -fsS -b "$cookie" "$base/api/hosts/ssh-target-2/logs" | jq -r ".operations[] | select(.id==\"$waiting\").status")" = succeeded
echo 'host operations API acceptance passed'
