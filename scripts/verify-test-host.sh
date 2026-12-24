#!/usr/bin/env bash
# #1172 acceptance for the shared fixtures, run inside an owned Compose project:
# one test host used one test at a time, clean before and after; a change and an
# interruption at chosen steps of a sandbox install and sync; and the model
# service stand-in answering for the real service from the kernel and the host.
set -Eeuo pipefail
trap 'printf "VERIFY_TEST_HOST_ERROR line=%s\n" "$LINENO" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
base=$CLAWRIUM_HOSTOPS_URL
harness=$root/scripts/test-host.sh
tmp=$(mktemp -d); cookie=$tmp/cookie; waiter=
finish() {
  local status=$?
  test ! -d "$tmp/held" || "$harness" release || status=1
  test -z "$waiter" || wait "$waiter" || status=1
  rm -rf "$tmp"
  exit "$status"
}
trap finish EXIT
sign_in() {
  curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
}
api() { curl -fsS -b "$cookie" "$@"; }
json() { api -H 'Content-Type: application/json' "$@"; }
start() { json --data '{"host":"test-host"}' "$base/api/sandboxes/$id/$1" | jq -er .operation.id; }
record() { api "$base/api/sandboxes/$id/logs?host=test-host" | jq -c --arg op "$1" '.operations[]|select(.id==$op)'; }
finished() {
  local status=
  for _ in $(seq 1 300); do
    status=$(record "$1" | jq -r .status)
    test "$status" = running || break
    sleep 0.2
  done
  test "$status" = "$2" || { echo "operation $1: expected $2, got $status" >&2; return 1; }
}
replace_keys() { json -X PUT --data '{"replace_keys":true}' "$base/api/sandboxes/$id" >/dev/null; }
pair_state() { api "$base/api/sandboxes/$id" | jq -r '.sandbox.hosts[]|select(.name=="test-host").state'; }

"$harness" acquire
mkdir "$tmp/held"
sign_in
# A second test waits for the host and then gets a new, clean machine.
"$harness" exec touch /root/first-test-was-here
"$harness" run -- sh -c ': >"$1" && "$2" exec test ! -e /root/first-test-was-here' sh "$tmp/second-acquired" "$harness" & waiter=$!
sleep 2
test ! -e "$tmp/second-acquired"

# The model service: the kernel and the host reach the stand-in by the real
# name, and it refuses and records on request.
model=$("$harness" model-url)
curl -fsS -H 'Content-Type: application/json' --data '{"credential":"fixture-refused","reason":"fixture refusal"}' "$model/refuse"
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
"${compose[@]}" --env-file /dev/null exec -T server sh -ceu '
  test "$(printf "Authorization: Bearer fixture-refused\n" | curl -s -o /dev/null -w "%{http_code}" -H @- https://api.openai.com/v1/models)" = 401
  printf "Authorization: Bearer fixture-kernel\n" | curl -fsS -H @- https://api.openai.com/v1/models >/dev/null'
model_request='import urllib.request as u
for name in ("api.openai.com", "chatgpt.com", "auth.openai.com", "api.anthropic.com", "openrouter.ai"):
    u.urlopen(u.Request("https://%s/v1/responses" % name, b"{}", {"Authorization": "Bearer fixture-host"}), timeout=60).read()'
printf '%s\n' "$model_request" | "$harness" exec python3 - >/dev/null
curl -fsS "$model/requests" | jq -e '[.requests[]|.credential+" "+.host] as $seen
  | all("fixture-refused api.openai.com","fixture-kernel api.openai.com","fixture-host api.openai.com","fixture-host chatgpt.com","fixture-host auth.openai.com","fixture-host api.anthropic.com","fixture-host openrouter.ai"; . as $want | $seen|index($want))' >/dev/null
# A model request is a step that can be held like any other.
"$harness" hold-model /responses
printf '%s\n' "$model_request" | "$harness" exec python3 - >/dev/null & request=$!
"$harness" model-reached
kill -0 "$request"
"$harness" release-model
wait "$request"

# Change the sandbox while its install is held. Later issues change a provider
# or an agent at this same point.
id=$(json --data '{"name":"test host harness"}' "$base/api/sandboxes" | jq -er .sandbox.identifier)
"$harness" hold /usr/local/libexec/clawrium-provision-sandbox
operation=$(start install)
"$harness" reached
json -X PUT --data '{"description":"changed during install"}' "$base/api/sandboxes/$id" >/dev/null
record "$operation" | jq -e '.status=="running"' >/dev/null
"$harness" unhold
finished "$operation" succeeded

# The server restarts after the host applied a sync and before it was recorded.
replace_keys
"$harness" hold mv '*.ssh/authorized_keys'
operation=$(start sync)
"$harness" reached
"$harness" interrupt restart
sign_in
record "$operation" | jq -e '.status=="failed" and .reason=="workflow interrupted by kernel restart"' >/dev/null
"$harness" unhold
finished "$(start sync)" succeeded

# The connection drops while the server stays up, before the host applies it.
replace_keys
"$harness" hold --before mv '*.ssh/authorized_keys'
operation=$(start sync)
"$harness" reached
"$harness" interrupt disconnect
finished "$operation" failed
test "$(pair_state)" = failed
"$harness" unhold
finished "$(start sync)" succeeded
test "$(pair_state)" = installed

# Handing the host back uninstalls what is left; the waiting test proves the
# next machine is clean.
rmdir "$tmp/held"
"$harness" release
wait "$waiter"; waiter=
api "$base/api/hosts" | jq -e 'all(.hosts[]; .name!="test-host")' >/dev/null
api "$base/api/sandboxes/$id" | jq -e '.sandbox.hosts==[]' >/dev/null
json -X DELETE --data '{"confirm_name":"test host harness"}' "$base/api/sandboxes/$id" >/dev/null
printf 'test host and model service fixture acceptance passed\n'
