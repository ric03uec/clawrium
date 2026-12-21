#!/usr/bin/env bash
# Authenticated rotation acceptance inside the owned host-operations fixture.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}"; : "${CLAWRIUM_HOSTOPS_PROJECT:?}"; : "${CLAWRIUM_HOSTOPS_PASSWORD:?}"
: "${CLAWRIUM_TEST_SSH_KEY_PATH:?}"; : "${CLAWRIUM_TEST_SSH_PORT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
dc() { local override=(); test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || override=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"); docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" "${override[@]}" --env-file /dev/null "$@"; }
api() { curl -fsS -b "$cookie" "$@"; }
ssh_opts=(-o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" -p "$CLAWRIUM_TEST_SSH_PORT")
wait_op() { local id=$1 want=${2:-succeeded} got; for _ in $(seq 1 40); do got=$(api "$base/api/hosts/ssh-target/logs" | jq -r ".operations[] | select(.id==\"$id\") | .status"); test "$got" = "$want" && return; sleep 1; done; echo "rotation $id status=$got" >&2; return 1; }
new_works() { dc exec -T server sh -ceu 'key=$(find /var/lib/clawrium/hosts/ssh-target -maxdepth 1 -type f -name "managed-*" ! -name "*.pub" | sort | tail -n 1); test -n "$key"; ssh -i "$key" -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/clawrium-test/known_hosts -p 2222 clawtest@ssh-target true'; }
old_rejected() { ! ssh -i "$CLAWRIUM_TEST_SSH_KEY_PATH" "${ssh_opts[@]}" clawtest@127.0.0.1 true >"$tmp/old.out" 2>"$tmp/old.err" && grep -q 'Permission denied' "$tmp/old.err"; }
signin() { curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"'"$CLAWRIUM_HOSTOPS_PASSWORD"'"}' "$base/api/auth/sign-in" >/dev/null; }

ssh-keyscan -p "$CLAWRIUM_TEST_SSH_PORT" 127.0.0.1 >"$tmp/known_hosts" 2>/dev/null
ssh-keygen -q -t ed25519 -N '' -f "$tmp/unrelated"
"$root/scripts/host-enrollment-fixture.sh" add-authorized-key ssh-target clawtest <"$tmp/unrelated.pub"
ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawtest@127.0.0.1 true
signin
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/hosts/ssh-target/rotate-key")" = 401

# Rotation one retires precisely the enrolled credential without disturbing an unrelated key.
first=$(api -X POST "$base/api/hosts/ssh-target/rotate-key" | jq -r .id); wait_op "$first"
api "$base/api/hosts/ssh-target/logs" >"$tmp/first.json"
jq -e ".operations[] | select(.id==\"$first\" and .status==\"succeeded\") | .actual_state.new_key == \"works\" and .actual_state.old_key == \"retired\"" "$tmp/first.json" >/dev/null
old_rejected; new_works; ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawtest@127.0.0.1 true

# Remote write denial happens after authorizing the next key; the history must be safe and truthful.
"$root/scripts/host-enrollment-fixture.sh" fail-retire-after-next-key ssh-target clawtest
partial=$(api -X POST "$base/api/hosts/ssh-target/rotate-key" | jq -r .id); wait_op "$partial" failed
"$root/scripts/host-enrollment-fixture.sh" set-authorized-keys-mode ssh-target clawtest 600
api "$base/api/hosts/ssh-target/logs" >"$tmp/partial.json"
jq -e ".operations[] | select(.id==\"$partial\" and .status==\"failed\") | .actual_state.new_key == \"works\" and .actual_state.rotation == \"incomplete\"" "$tmp/partial.json" >/dev/null
! grep -Eq '/var/lib/clawrium|BEGIN OPENSSH PRIVATE KEY|ssh-ed25519 AAAA' "$tmp/partial.json"
new_works; ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawtest@127.0.0.1 true

# Restart, then a second successful rotation must retain the active key and clean stale managed credentials.
dc kill server >/dev/null; dc up -d server >/dev/null
for _ in $(seq 1 30); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
signin
retry=$(api -X POST "$base/api/hosts/ssh-target/rotate-key" | jq -r .id); wait_op "$retry"
api "$base/api/hosts/ssh-target/logs" >"$tmp/retry.json"
jq -e ".operations[] | select(.id==\"$retry\" and .status==\"succeeded\") | .actual_state.new_key == \"works\" and .actual_state.old_key == \"retired\"" "$tmp/retry.json" >/dev/null
old_rejected; new_works; ssh -i "$tmp/unrelated" "${ssh_opts[@]}" clawtest@127.0.0.1 true
echo 'host rotation API acceptance passed'
