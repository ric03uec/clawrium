#!/usr/bin/env bash
# Authenticated rotation acceptance inside the owned host-operations fixture.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}"; : "${CLAWRIUM_HOSTOPS_PROJECT:?}"; : "${CLAWRIUM_HOSTOPS_PASSWORD:?}"
: "${CLAWRIUM_TEST_SSH_KEY_PATH:?}"; : "${CLAWRIUM_TEST_SSH_PORT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"; compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"); fi
dc() { docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null "$@"; }
api() { curl -fsS -b "$cookie" "$@"; }
ssh_opts=(-o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" -p "$CLAWRIUM_TEST_SSH_PORT")
host=rotation-http
wait_op() { local id=$1 want=${2:-succeeded} got; for _ in $(seq 1 40); do got=$(api "$base/api/hosts/$host/logs" | jq -r ".operations[] | select(.id==\"$id\") | .status"); test "$got" = "$want" && return; sleep 1; done; echo "rotation $id status=$got" >&2; return 1; }
active_path() { dc exec -T db psql -U clawrium -d clawrium -Atqc "SELECT ssh_identity_path FROM hosts WHERE id='$host'"; }
key_works() { local path=$1; dc exec -T -e KEY_PATH="$path" server sh -ceu 'ssh -i "$KEY_PATH" -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/clawrium-test/known_hosts -p 2222 clawrium@ssh-target true'; }
key_rejected() { local path=$1; ! key_works "$path" >"$tmp/rejected.out" 2>"$tmp/rejected.err" && grep -q 'Permission denied' "$tmp/rejected.err"; }
old_rejected() { key_rejected "$old_path"; }
signin() { printf '{"username":"admin","password":"%s"}' "$CLAWRIUM_HOSTOPS_PASSWORD" | curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data @- "$base/api/auth/sign-in" >/dev/null; }

ssh-keyscan -p "$CLAWRIUM_TEST_SSH_PORT" 127.0.0.1 >"$tmp/known_hosts" 2>/dev/null
ssh-keygen -q -t ed25519 -N '' -f "$tmp/unrelated"
signin
api -H 'Content-Type: application/json' --data '{"name":"rotation-http","address":"ssh-target:2222","user":"clawrium"}' "$base/api/hosts/setup" >"$tmp/setup.json"
jq -r .setup "$tmp/setup.json" | dc exec -T ssh-target bash -s
enrollment=$(jq -r .enrollment_id "$tmp/setup.json")
api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$enrollment\"}" "$base/api/hosts/$host/validate" >/dev/null
initial=$(api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$enrollment\"}" "$base/api/hosts/$host/initialize" | jq -r .operation.id); wait_op "$initial"
old_path=$(active_path); test -n "$old_path"
"$root/scripts/host-enrollment-fixture.sh" add-authorized-key ssh-target clawrium <"$tmp/unrelated.pub"
ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawrium@127.0.0.1 true
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "$base/api/hosts/$host/rotate-key")" = 401

# Rotation one retires precisely the enrolled credential without disturbing an unrelated key.
first=$(api -X POST -H 'Content-Type: application/json' --data '{}' "$base/api/hosts/$host/rotate-key" | jq -r .id); wait_op "$first"
api "$base/api/hosts/$host/logs" >"$tmp/first.json"
jq -e ".operations[] | select(.id==\"$first\" and .status==\"succeeded\") | .actual_state.new_key == \"works\" and .actual_state.old_key == \"retired\"" "$tmp/first.json" >/dev/null
old_rejected; key_works "$(active_path)"; ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawrium@127.0.0.1 true

# Remote write denial happens after authorizing the next key; the history must be safe and truthful.
"$root/scripts/host-enrollment-fixture.sh" install-retire-barrier
partial=$(api -X POST -H 'Content-Type: application/json' --data '{}' "$base/api/hosts/$host/rotate-key" | jq -r .id)
"$root/scripts/host-enrollment-fixture.sh" wait-retire-barrier
"$root/scripts/host-enrollment-fixture.sh" block-authorized-key-writes ssh-target clawrium
"$root/scripts/host-enrollment-fixture.sh" release-retire-barrier
wait_op "$partial" failed
"$root/scripts/host-enrollment-fixture.sh" allow-authorized-key-writes ssh-target clawrium
"$root/scripts/host-enrollment-fixture.sh" remove-retire-barrier
api "$base/api/hosts/$host/logs" >"$tmp/partial.json"
jq -e ".operations[] | select(.id==\"$partial\" and .status==\"failed\") | .actual_state.new_key == \"works\" and .actual_state.rotation == \"incomplete\"" "$tmp/partial.json" >/dev/null
if grep -Eq '/var/lib/clawrium|BEGIN OPENSSH PRIVATE KEY|ssh-ed25519 AAAA' "$tmp/partial.json"; then
  echo 'partial rotation history exposed key material or a private path' >&2
  exit 1
fi
key_works "$(active_path)"; ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawrium@127.0.0.1 true
intermediate_path=$(active_path); test -n "$intermediate_path"

# Restart, then a second successful rotation must retain the active key and clean stale managed credentials.
dc kill server >/dev/null; dc up -d server >/dev/null
for _ in $(seq 1 30); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
signin
retry=$(api -X POST -H 'Content-Type: application/json' --data '{}' "$base/api/hosts/$host/rotate-key" | jq -r .id); wait_op "$retry"
api "$base/api/hosts/$host/logs" >"$tmp/retry.json"
jq -e ".operations[] | select(.id==\"$retry\" and .status==\"succeeded\") | .actual_state.new_key == \"works\" and .actual_state.old_key == \"retired\"" "$tmp/retry.json" >/dev/null
old_rejected; key_rejected "$intermediate_path"; key_works "$(active_path)"; ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawrium@127.0.0.1 true
echo 'host rotation API acceptance passed'

(source "$root/scripts/verify-sandbox-removal-api.sh")
