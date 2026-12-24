#!/usr/bin/env bash
# #1145 HTTP acceptance, run only against the caller's owned Compose project.
set -euo pipefail
# Keep failure evidence useful without exposing fixture values or command text.
trap 'status=$?; printf "VERIFY_SANDBOX_API_ERROR script=%s stage=%s line=%s status=%s\n" "${BASH_SOURCE[0]##*/}" "${stage:-setup}" "$LINENO" "$status" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d)
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null)
restore_fixture() {
  "${compose[@]}" exec -T ssh-target sh -ceu '
    provisioner=/usr/local/libexec/clawrium-provision-sandbox
    if test -f "$provisioner.real"; then
      touch /tmp/clawrium-provision-release
      mv "$provisioner.real" "$provisioner"
    fi
    rm -f /etc/clawrium-test-host-platform
    rm -f /usr/local/bin/mv /tmp/clawrium-sync-written /tmp/clawrium-sync-release
  '
}
cleanup() {
  local result=$?
  restore_fixture >/dev/null 2>&1 || { test "$result" -ne 0 || result=1; }
  rm -rf "$tmp"
  exit "$result"
}
trap cleanup EXIT
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
api(){ curl -fsS -b "$cookie" "$@"; }
code(){ curl -s -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
wait_sandbox_operation() {
  local sandbox=$1 host=$2 operation=$3 expected=$4 output=$5 status
  for _ in $(seq 1 225); do
    if api "$base/api/sandboxes/$sandbox/logs?host=$host" >"$output"; then
      status=$(jq -r --arg id "$operation" '.operations[]|select(.id==$id)|.status' "$output")
      test "$status" = "$expected" && return
    fi
    sleep .2
  done
  printf 'SANDBOX_OPERATION id=%s expected=%s actual=%s\n' "$operation" "$expected" "${status:-missing}" >&2
  return 1
}
# #1147 uses the owned Ubuntu SSH fixture.  The operation creates the account
# with the enrolled host key, then proves access using only the sandbox key.
install_host=http-ready
# The enrollment verifier already completed this exact host's initialization.
# Re-read its durable public projection instead of adding another workflow.
api "$base/api/hosts/$install_host" >"$tmp/host-ready-check"
jq -e '.host.actual_state=="ready" and .host.readiness=="ready"' "$tmp/host-ready-check" >/dev/null
# Platform drift on the owned machine is observed before provisioning, refused
# without a pair mutation, and restored immediately for later acceptance work.
"${compose[@]}" exec -T ssh-target sh -ceu 'printf "%s\n" ubuntu/arm64 > /etc/clawrium-test-host-platform'
api -X POST -H 'Content-Type: application/json' --data '{"name":"unsupported refusal"}' "$base/api/sandboxes" >"$tmp/unsupported-sandbox"
unsupported=$(jq -r .sandbox.identifier "$tmp/unsupported-sandbox")
test "$(code -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$unsupported/install")" = 422
grep -Fq 'unsupported platform found ubuntu/aarch64' "$tmp/body"
api "$base/api/sandboxes/$unsupported" | jq -e '.sandbox.hosts==[]' >/dev/null
"${compose[@]}" exec -T ssh-target rm -f /etc/clawrium-test-host-platform
api -X POST "$base/api/hosts/$install_host/check" >"$tmp/platform-restored"
api "$base/api/hosts/$install_host" | jq -e '.host.platform=="ubuntu/x86_64" and .host.readiness=="ready"' >/dev/null
api -X POST -H 'Content-Type: application/json' --data '{"name":"install api","max_install_count":1}' "$base/api/sandboxes" >"$tmp/install-sandbox"
install_id=$(jq -r .sandbox.identifier "$tmp/install-sandbox")
controller_fp=$(jq -er '.host.ssh_key_fingerprint' "$tmp/host-ready-check")
sandbox_fp=$(jq -er '.sandbox.key_fingerprint' "$tmp/install-sandbox")
auth_start=$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/install")" = 401
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/install" >"$tmp/install-op"
op=$(jq -r .operation.id "$tmp/install-op"); test -n "$op"
wait_sandbox_operation "$install_id" "$install_host" "$op" succeeded "$tmp/install-logs"
jq -e --arg id "$op" '.operations[]|select(.id==$id and .status=="succeeded")|(.lines|index("sandbox install succeeded"))' "$tmp/install-logs" >/dev/null
# OpenSSH records the authenticated account and public fingerprint on the target.
"${compose[@]}" logs --no-color --no-log-prefix --since "$auth_start" ssh-target >"$tmp/ssh-logins"
awk -v controller="$controller_fp" -v sandbox="$sandbox_fp" '
  { sub(/\r$/, "") }
  /Accepted publickey for clawrium from / && $NF == controller { bootstrap = NR }
  /Accepted publickey for claw-install-api from / && $NF == sandbox { verified = NR }
  END {
    if (!bootstrap || verified <= bootstrap) {
      printf "SSH identity verification failed (controller=%d, sandbox=%d)\n", !!bootstrap, !!verified > "/dev/stderr"
      exit 1
    }
  }
' "$tmp/ssh-logins"
api "$base/api/sandboxes/$install_id" | jq -e --slurpfile machine "$tmp/host-ready-check" '
  .sandbox.hosts[] | select(.name == $machine[0].host.id and .display_name == $machine[0].host.name
    and .address == $machine[0].host.address and .state == "installed" and (.installed_at | length > 0))
' >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test "$(id -Gn claw-install-api)" = claw-install-api; ! su -s /bin/sh claw-install-api -c "sudo -n true"'
"${compose[@]}" exec -T ssh-target sh -ceu 'id -u claw-install-api; ssh-keygen -lf /home/claw-install-api/.ssh/authorized_keys; stat -c "%Y" /home/claw-install-api/.ssh/authorized_keys; sha256sum /home/claw-install-api/.ssh/authorized_keys' >"$tmp/installed-identity-before"
test "$(code -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/install")" = 409
grep -Fq 'already installed' "$tmp/body"
# A foreign account is refused before the playbook changes its key or groups.
"${compose[@]}" exec -T ssh-target sh -ceu 'useradd -m -s /bin/bash claw-account-conflict'
"${compose[@]}" exec -T ssh-target sh -ceu 'install -d -m 700 -o claw-account-conflict -g claw-account-conflict /home/claw-account-conflict/.ssh; printf "%s\n" foreign-key > /home/claw-account-conflict/.ssh/authorized_keys; chown claw-account-conflict:claw-account-conflict /home/claw-account-conflict/.ssh/authorized_keys; chmod 600 /home/claw-account-conflict/.ssh/authorized_keys; sha256sum /home/claw-account-conflict/.ssh/authorized_keys' >"$tmp/conflict-key-before"
api -X POST -H 'Content-Type: application/json' --data '{"name":"account conflict"}' "$base/api/sandboxes" >"$tmp/conflict-sandbox"
conflict=$(jq -r .sandbox.identifier "$tmp/conflict-sandbox")
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$conflict/install" >"$tmp/conflict-op"
conflict_op=$(jq -r .operation.id "$tmp/conflict-op")
wait_sandbox_operation "$conflict" "$install_host" "$conflict_op" failed "$tmp/conflict-logs"
  jq -e --arg id "$conflict_op" '.operations[]|select(.id==$id and .status=="failed" and .reason=="sandbox user already exists")' "$tmp/conflict-logs" >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test "$(id -Gn claw-account-conflict)" = claw-account-conflict'
"${compose[@]}" exec -T ssh-target sh -ceu 'sha256sum /home/claw-account-conflict/.ssh/authorized_keys' >"$tmp/conflict-key-after"; cmp "$tmp/conflict-key-before" "$tmp/conflict-key-after"
# A failure on one pair cannot change the previously-installed account or key.
"${compose[@]}" exec -T ssh-target sh -ceu 'id -u claw-install-api; ssh-keygen -lf /home/claw-install-api/.ssh/authorized_keys; stat -c "%Y" /home/claw-install-api/.ssh/authorized_keys; sha256sum /home/claw-install-api/.ssh/authorized_keys' >"$tmp/installed-identity-after-failure"
cmp "$tmp/installed-identity-before" "$tmp/installed-identity-after-failure"
# A selected server restart never leaves Installing behind. The recovered pair
# is retryable and the fixed workflow's ownership marker makes the replay safe.
"${compose[@]}" exec -T ssh-target sh -se <<'INSTALL_BARRIER'
set -eu
provisioner=/usr/local/libexec/clawrium-provision-sandbox
mv "$provisioner" "$provisioner.real"
cat >"$provisioner" <<'WRAPPER'
#!/bin/sh
set -eu
/usr/local/libexec/clawrium-provision-sandbox.real "$@"
if test "$2" = restart-retry; then
  touch /tmp/clawrium-provision-ready
  for attempt in $(seq 1 300); do
    test ! -e /tmp/clawrium-provision-release || exit 0
    sleep 0.1
  done
  exit 75
fi
WRAPPER
chmod 755 "$provisioner"
INSTALL_BARRIER
api -X POST -H 'Content-Type: application/json' --data '{"name":"restart retry","max_install_count":1}' "$base/api/sandboxes" >"$tmp/restart-sandbox"
restart_id=$(jq -r .sandbox.identifier "$tmp/restart-sandbox")
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$restart_id/install" >"$tmp/restart-op"
restart_op=$(jq -r .operation.id "$tmp/restart-op")
for _ in $(seq 1 20); do api "$base/api/sandboxes/$restart_id/logs?host=$install_host" >"$tmp/restart-logs"; test "$(jq -r --arg id "$restart_op" '.operations[]|select(.id==$id)|.status' "$tmp/restart-logs")" = running && break; sleep .1; done
test "$(jq -r --arg id "$restart_op" '.operations[]|select(.id==$id)|.status' "$tmp/restart-logs")" = running
for _ in $(seq 1 50); do "${compose[@]}" exec -T ssh-target test -e /tmp/clawrium-provision-ready && break; sleep .1; done
"${compose[@]}" exec -T ssh-target test -e /tmp/clawrium-provision-ready
"${compose[@]}" exec -T ssh-target sh -ceu 'id -u claw-restart-retry; ssh-keygen -lf /home/claw-restart-retry/.ssh/authorized_keys; stat -c "%Y" /home/claw-restart-retry/.ssh/authorized_keys' >"$tmp/retry-provisioned-before"
"${compose[@]}" restart server >/dev/null
restore_fixture
for _ in $(seq 1 30); do if api "$base/api/sandboxes/$restart_id/logs?host=$install_host" >"$tmp/restarted-logs"; then break; fi; sleep 1; done
jq -e --arg id "$restart_op" '.operations[]|select(.id==$id and .status=="failed" and .reason=="workflow interrupted by kernel restart")' "$tmp/restarted-logs" >/dev/null
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$restart_id/install" >"$tmp/retry-op"
retry_op=$(jq -r .operation.id "$tmp/retry-op")
wait_sandbox_operation "$restart_id" "$install_host" "$retry_op" succeeded "$tmp/retry-logs"
jq -e --arg id "$retry_op" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/retry-logs" >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'id -u claw-restart-retry; ssh-keygen -lf /home/claw-restart-retry/.ssh/authorized_keys; stat -c "%Y" /home/claw-restart-retry/.ssh/authorized_keys' >"$tmp/retry-provisioned-after"
cmp "$tmp/retry-provisioned-before" "$tmp/retry-provisioned-after"
# A known-unready host is refused before a pair reservation or operation is
# written. Restart the owned target afterwards for later verifier phases.
"${compose[@]}" stop ssh-target >/dev/null
api -X POST "$base/api/hosts/$install_host/check" | jq -e '.host.readiness=="unreachable"' >/dev/null
api -X POST -H 'Content-Type: application/json' --data '{"name":"not ready refusal"}' "$base/api/sandboxes" >"$tmp/not-ready-sandbox"
not_ready=$(jq -r .sandbox.identifier "$tmp/not-ready-sandbox")
test "$(code -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$not_ready/install")" = 422
grep -Fq 'not ready' "$tmp/body"
api "$base/api/sandboxes/$not_ready" | jq -e '.sandbox.hosts==[]' >/dev/null
api "$base/api/sandboxes/$not_ready/logs" | jq -e '.operations==[]' >/dev/null
# Start the same container so its enrolled account, SSH keys and hostname
# aliases survive. Recreating it would leave the following update case with
# a different machine at the same address.
"${compose[@]}" start ssh-target >/dev/null
for _ in $(seq 1 20); do
  if api -X POST "$base/api/hosts/$install_host/check" >"$tmp/host-restored" &&
     jq -e '.host.readiness=="ready"' "$tmp/host-restored" >/dev/null; then
    break
  fi
  sleep 1
done
jq -e '.host.readiness=="ready"' "$tmp/host-restored" >/dev/null
# #1148: rotate a real installed account then follow the exact sync operation.
# The kernel must use the old sandbox key for the remote replacement, prove the
# current one afterwards, and retain the log for every client.
stage=sandbox-sync
old_sync_fp=$(api "$base/api/sandboxes/$install_id" | jq -r '.sandbox.key_fingerprint')
"${compose[@]}" exec -T ssh-target sh -ceu 'printf retained-data > /home/claw-install-api/sync-data; chown claw-install-api:claw-install-api /home/claw-install-api/sync-data; ssh-keygen -q -t ed25519 -N "" -f /tmp/clawrium-unrelated; cat /tmp/clawrium-unrelated.pub >> /home/claw-install-api/.ssh/authorized_keys; chown claw-install-api:claw-install-api /home/claw-install-api/.ssh/authorized_keys; cp /home/claw-install-api/.ssh/authorized_keys /tmp/sync-keys-before'
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/$install_id" >"$tmp/sync-rotated"
sync_fp=$(jq -r '.sandbox.key_fingerprint' "$tmp/sync-rotated")
test "$sync_fp" != "$old_sync_fp"
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync")" = 401
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-op"
sync_op=$(jq -r '.operation.id' "$tmp/sync-op"); test -n "$sync_op"
wait_sandbox_operation "$install_id" "$install_host" "$sync_op" succeeded "$tmp/sync-logs"
jq -e --arg id "$sync_op" '.operations[]|select(.id==$id and .type=="sync" and .status=="succeeded")|(.lines|index("sandbox sync succeeded"))' "$tmp/sync-logs" >/dev/null
api "$base/api/sandboxes/$install_id" | jq -e --arg host "$install_host" --arg fp "$sync_fp" '.sandbox.key_fingerprint==$fp and (.sandbox.hosts[]|select(.name==$host and .state=="installed" and (.installed_at|length>0)))' >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test -f /home/claw-install-api/sync-data; ! cmp -s /tmp/sync-keys-before /home/claw-install-api/.ssh/authorized_keys; grep -qxF "$(cat /tmp/clawrium-unrelated.pub)" /home/claw-install-api/.ssh/authorized_keys'
# A second sync is an operation but leaves an already-current authorized_keys
# inode and mtime untouched.
"${compose[@]}" exec -T ssh-target stat -c '%i:%Y' /home/claw-install-api/.ssh/authorized_keys >"$tmp/sync-stat-before"
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-idempotent-op"
sync_same=$(jq -r '.operation.id' "$tmp/sync-idempotent-op")
wait_sandbox_operation "$install_id" "$install_host" "$sync_same" succeeded "$tmp/sync-idempotent-logs"
jq -e --arg id "$sync_same" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/sync-idempotent-logs" >/dev/null
"${compose[@]}" exec -T ssh-target stat -c '%i:%Y' /home/claw-install-api/.ssh/authorized_keys >"$tmp/sync-stat-after"; cmp "$tmp/sync-stat-before" "$tmp/sync-stat-after"
# Interrupt precisely after the remote C key has replaced B but before the
# kernel can verify it. A following desired rotation C→D must retain C for the
# retry, and must not disturb this host's user data.
"${compose[@]}" exec -T ssh-target sh -ceu '
cat >/usr/local/bin/mv <<"WRAPPER"
#!/bin/sh
/bin/mv "$@"
case "$*" in *.ssh/authorized_keys)
  touch /tmp/clawrium-sync-written
  while test ! -e /tmp/clawrium-sync-release; do sleep .1; done
  ;;
esac
WRAPPER
chmod 755 /usr/local/bin/mv
'
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/$install_id" >"$tmp/sync-restart-rotated"
sync_c=$(jq -r '.sandbox.key_fingerprint' "$tmp/sync-restart-rotated")
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-restart-op"
sync_restart=$(jq -r '.operation.id' "$tmp/sync-restart-op")
for _ in $(seq 1 100); do "${compose[@]}" exec -T ssh-target test -e /tmp/clawrium-sync-written && break; sleep .1; done
"${compose[@]}" exec -T ssh-target test -e /tmp/clawrium-sync-written
"${compose[@]}" restart server >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'touch /tmp/clawrium-sync-release; rm -f /usr/local/bin/mv'
for _ in $(seq 1 45); do if api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/sync-restart-logs" && test "$(jq -r --arg id "$sync_restart" '.operations[]|select(.id==$id)|.status' "$tmp/sync-restart-logs")" = failed; then break; fi; sleep 1; done
jq -e --arg id "$sync_restart" '.operations[]|select(.id==$id and .status=="failed" and .reason=="workflow interrupted by kernel restart")' "$tmp/sync-restart-logs" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/$install_id" >"$tmp/sync-restart-rotated-again"
sync_d=$(jq -r '.sandbox.key_fingerprint' "$tmp/sync-restart-rotated-again"); test "$sync_d" != "$sync_c"
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-retry-op"
sync_retry=$(jq -r '.operation.id' "$tmp/sync-retry-op")
wait_sandbox_operation "$install_id" "$install_host" "$sync_retry" succeeded "$tmp/sync-retry-logs"
jq -e --arg id "$sync_retry" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/sync-retry-logs" >/dev/null
api "$base/api/sandboxes/$install_id" | jq -e --arg host "$install_host" --arg fp "$sync_d" '.sandbox.key_fingerprint==$fp and (.sandbox.hosts[]|select(.name==$host and .state=="installed" and (.installed_at|length>0)))' >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test "$(cat /home/claw-install-api/sync-data)" = retained-data'
# Losing the account key makes sync fail non-destructively; the normal install
# retry uses the host identity to recover the key without touching user data.
"${compose[@]}" exec -T ssh-target sh -ceu ': > /home/claw-install-api/.ssh/authorized_keys; chown claw-install-api:claw-install-api /home/claw-install-api/.ssh/authorized_keys; chmod 600 /home/claw-install-api/.ssh/authorized_keys'
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-lost-op"
sync_lost=$(jq -r '.operation.id' "$tmp/sync-lost-op")
wait_sandbox_operation "$install_id" "$install_host" "$sync_lost" failed "$tmp/sync-lost-logs"
jq -e --arg id "$sync_lost" '.operations[]|select(.id==$id and .status=="failed" and (.reason|contains("install the sandbox again")))' "$tmp/sync-lost-logs" >/dev/null
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/install" >"$tmp/sync-reinstall-op"
sync_reinstall=$(jq -r '.operation.id' "$tmp/sync-reinstall-op")
wait_sandbox_operation "$install_id" "$install_host" "$sync_reinstall" succeeded "$tmp/sync-reinstall-logs"
jq -e --arg id "$sync_reinstall" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/sync-reinstall-logs" >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test "$(cat /home/claw-install-api/sync-data)" = retained-data'
printf 'sandbox HTTP acceptance passed\n'
