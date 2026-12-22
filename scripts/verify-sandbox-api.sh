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
    remover=/usr/local/libexec/clawrium-remove-sandbox
    if test -f "$remover.real"; then
      touch /tmp/clawrium-remove-release
      mv "$remover.real" "$remover"
    fi
    rm -f /etc/clawrium-test-host-platform
    rm -f /usr/local/bin/mv /tmp/clawrium-sync-written /tmp/clawrium-sync-release /tmp/clawrium-remove-written /tmp/clawrium-remove-release
  '
	if test -f "$tmp/ssh-target-machine-id"; then
		"${compose[@]}" exec -T ssh-target sh -ceu 'printf "%s\\n" "$1" > /etc/machine-id' sh "$(cat "$tmp/ssh-target-machine-id")"
	fi
	"${compose[@]}" exec -T ssh-target-2 sh -ceu '
    remover=/usr/local/libexec/clawrium-remove-sandbox
    if test -f "$remover.real"; then
      touch /tmp/clawrium-remove-release
      mv "$remover.real" "$remover"
    fi
    rm -f /tmp/clawrium-remove-written /tmp/clawrium-remove-release
  '
}
cleanup() {
  local result=$?
  restore_fixture >/dev/null 2>&1 || { test "$result" -ne 0 || result=1; }
  rm -rf "$tmp"
  exit "$result"
}
trap cleanup EXIT
# A separate database begins at schema 11 inside this owned fixture, so the
# migration test cannot accidentally pass against the already-upgraded server.
"${compose[@]}" exec -T db createdb -U clawrium clawrium_sandbox_migration
# Run the database-backed kernel tests inside the owned database container.
# Rootless Docker deliberately does not guarantee that a host process can
# address a container's private IP, while loopback here is the real fixture DB.
sandbox_tests="$tmp/sandbox-kernel-tests"
CGO_ENABLED=0 go test -c -o "$sandbox_tests" ./backend/kernel/apps/sandboxes
"${compose[@]}" cp "$sandbox_tests" db:/tmp/sandbox-kernel-tests
"${compose[@]}" exec -T -e CLAWRIUM_SANDBOX_TEST_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium_sandbox_migration?sslmode=disable' db /tmp/sandbox-kernel-tests -test.run '^TestPostgres(EditMigrationAndRetirement|InstallReservations|SyncGenerationRecovery|UninstallReservationRecovery)$' -test.count=1
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
api(){ curl -fsS -b "$cookie" "$@"; }
code(){ curl -s -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
stage=hosts-before
api "$base/api/hosts" | jq -S '[.hosts[]|{id,name,address,labels,platform,desired_state,actual_state,readiness}]|sort_by(.id)' >"$tmp/hosts-before"
# Authentication and validation are literal HTTP contracts.
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/sandboxes")" = 401
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"bad","max_install_count":0}' "$base/api/sandboxes")" = 400
grep -Fq 'whole number of 1 or more' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"default_max_install_count":0}' "$base/api/settings")" = 400
api -X POST -H 'Content-Type: application/json' --data '{"name":"api alpha","description":"created through HTTP","labels":{"surface":"api"}}' "$base/api/sandboxes" >"$tmp/first"
jq -e '(.sandbox.identifier=="api-alpha") and (.sandbox.max_install_count==3) and (.sandbox.key_fingerprint|startswith("SHA256:"))' "$tmp/first" >/dev/null
fingerprint=$(jq -r .sandbox.key_fingerprint "$tmp/first")
api -X POST -H 'Content-Type: application/json' --data '{"name":"api beta","max_install_count":4}' "$base/api/sandboxes" >"$tmp/second"
test "$fingerprint" != "$(jq -r .sandbox.key_fingerprint "$tmp/second")"
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"api alpha"}' "$base/api/sandboxes")" = 400
grep -Fq 'already exists' "$tmp/body"
api -X PUT -H 'Content-Type: application/json' --data '{"default_max_install_count":5}' "$base/api/settings" | jq -e '.default_max_install_count==5' >/dev/null
api "$base/api/sandboxes/api-alpha" | jq -e '.sandbox.max_install_count==3' >/dev/null
api -X POST -H 'Content-Type: application/json' --data '{"name":"api later"}' "$base/api/sandboxes" | jq -e '.sandbox.max_install_count==5' >/dev/null
api "$base/api/sandboxes/api-alpha" >"$tmp/detail"
jq -e --arg fp "$fingerprint" '.sandbox.description=="created through HTTP" and .sandbox.labels.surface=="api" and .sandbox.hosts==[] and .sandbox.key_fingerprint==$fp' "$tmp/detail" >/dev/null
# #1146: edits retain the immutable host user/identifier; key replacement
# changes only key material and reports its replacement time.
"${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -c \"INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) SELECT name,host_name,'installed',key_fingerprint FROM sandboxes CROSS JOIN (VALUES ('ssh-target'),('ssh-target-2')) v(host_name) WHERE identifier='api-alpha'; INSERT INTO sandbox_logs(sandbox_name,host_name,line) VALUES('api alpha','ssh-target','rename fixture');\"" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"name":"api alpha renamed","description":"edited through HTTP","labels":{"surface":"edited"},"max_install_count":2}' "$base/api/sandboxes/api-alpha" >"$tmp/edited"
jq -e --arg fp "$fingerprint" '.sandbox.name=="api alpha renamed" and .sandbox.identifier=="api-alpha" and .sandbox.user=="claw-api-alpha" and .sandbox.description=="edited through HTTP" and .sandbox.labels.surface=="edited" and .sandbox.key_fingerprint==$fp' "$tmp/edited" >/dev/null
"${compose[@]}" exec -T db sh -ceu "test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_hosts where sandbox_name='api alpha renamed'\")\" = 2; test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_logs where sandbox_name='api alpha renamed'\")\" = 1"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"max_install_count":1}' "$base/api/sandboxes/api-alpha")" = 400
grep -Fq 'cannot be below the 2 hosts' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"name":"api beta"}' "$base/api/sandboxes/api-alpha")" = 400
grep -Fq 'already exists' "$tmp/body"
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/api-alpha" >"$tmp/rotated"
jq -e --arg fp "$fingerprint" '.sandbox.identifier=="api-alpha" and .sandbox.key_fingerprint!=$fp and (.sandbox.key_replaced_at|length>0)' "$tmp/rotated" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/api-alpha" >"$tmp/rotated-twice"
second_rotated_fingerprint=$(jq -r .sandbox.key_fingerprint "$tmp/rotated-twice")
"${compose[@]}" exec -T db sh -ceu "test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_retired_keys where sandbox_identifier='api-alpha' and key_fingerprint='$fingerprint'\")\" = 1; test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_hosts where sandbox_name='api alpha renamed' and state='configured' and key_fingerprint='$fingerprint'\")\" = 2"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"max_install_count":0}' "$base/api/sandboxes/api-alpha")" = 400
grep -Fq 'whole number of 1 or more' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"max_install_count":null}' "$base/api/sandboxes/api-alpha")" = 400
grep -Fq 'cannot be removed' "$tmp/body"
# The public name and identifier share one namespace even when a prior rename
# left a different identifier behind: both collision directions are rejected.
api -X POST -H 'Content-Type: application/json' --data '{"name":"other sandbox"}' "$base/api/sandboxes" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"name":"z"}' "$base/api/sandboxes/other-sandbox" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"name":"Z"}' "$base/api/sandboxes/api-alpha" >/dev/null
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"z!"}' "$base/api/sandboxes")" = 400
grep -Fq 'already exists' "$tmp/body"
api "$base/api/sandboxes" | jq -e '.sandboxes|length==4' >/dev/null
stage=hosts-after
api "$base/api/hosts" | jq -S '[.hosts[]|{id,name,address,labels,platform,desired_state,actual_state,readiness}]|sort_by(.id)' >"$tmp/hosts-after"
stage=no-host-mutation
cmp "$tmp/hosts-before" "$tmp/hosts-after"
# Database/backup inspection never emits key material: only a marker absence
# and encrypted row count, then a controlled server restart reads the same key.
"${compose[@]}" exec -T db sh -ceu 'pg_dump -U clawrium clawrium' >"$tmp/backup"
# The private material has no API projection. It must also be absent from the
# durable backup in its raw SSH form; do not print either operand on failure.
"${compose[@]}" restart server >/dev/null
for _ in $(seq 1 30); do if curl -fsS -b "$cookie" "$base/api/sandboxes/api-alpha" >"$tmp/restarted"; then break; fi; sleep 1; done
jq -e --arg fp "$second_rotated_fingerprint" '.sandbox.key_fingerprint==$fp' "$tmp/restarted" >/dev/null
umask 077
"${compose[@]}" exec -T server sh -ceu 'cat /var/lib/clawrium/key/encryption.key' >"$tmp/installation.key"
"${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select encode(private_key_ciphertext,'base64') from sandboxes where identifier='api-alpha'\"" | base64 -d >"$tmp/ciphertext"
test -s "$tmp/installation.key" && test -s "$tmp/ciphertext"
CLAWRIUM_SANDBOX_TEST_KEY_FILE="$tmp/installation.key" CLAWRIUM_SANDBOX_TEST_CIPHER_FILE="$tmp/ciphertext" CLAWRIUM_SANDBOX_TEST_DUMP_FILE="$tmp/backup" CLAWRIUM_SANDBOX_TEST_FINGERPRINT="$second_rotated_fingerprint" go test ./backend/kernel/apps/sandboxes -run '^TestRuntimeStoredSandboxKey$' -count=1
# #1147 uses the owned Ubuntu SSH fixture.  The operation creates the account
# with the enrolled host key, then proves access using only the sandbox key.
install_host=http-ready
host_ready_op=$(api -X POST "$base/api/hosts/$install_host/operations" | jq -r .id)
for _ in $(seq 1 45); do api "$base/api/hosts/$install_host/logs" >"$tmp/host-ready-logs"; test "$(jq -r --arg id "$host_ready_op" '.operations[]|select(.id==$id)|.status' "$tmp/host-ready-logs")" = succeeded && break; sleep 1; done
test "$(jq -r --arg id "$host_ready_op" '.operations[]|select(.id==$id)|.status' "$tmp/host-ready-logs")" = succeeded
for _ in $(seq 1 20); do
  api -X POST "$base/api/hosts/$install_host/check" >"$tmp/host-ready-check"
  jq -e '.host.readiness=="ready"' "$tmp/host-ready-check" >/dev/null && break
  sleep 1
done
jq -e '.host.readiness=="ready"' "$tmp/host-ready-check" >/dev/null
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
for _ in $(seq 1 45); do api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/install-logs"; test "$(jq -r --arg id "$op" '.operations[]|select(.id==$id)|.status' "$tmp/install-logs")" = succeeded && break; sleep 1; done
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
api "$base/api/sandboxes/$install_id" | jq -e --arg host "$install_host" '.sandbox.hosts[]|select(.name==$host and .state=="installed" and (.installed_at|length>0))' >/dev/null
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
for _ in $(seq 1 45); do api "$base/api/sandboxes/$conflict/logs?host=$install_host" >"$tmp/conflict-logs"; test "$(jq -r --arg id "$conflict_op" '.operations[]|select(.id==$id)|.status' "$tmp/conflict-logs")" = failed && break; sleep 1; done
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
for _ in $(seq 1 45); do api "$base/api/sandboxes/$restart_id/logs?host=$install_host" >"$tmp/retry-logs"; test "$(jq -r --arg id "$retry_op" '.operations[]|select(.id==$id)|.status' "$tmp/retry-logs")" = succeeded && break; sleep 1; done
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
for _ in $(seq 1 45); do api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/sync-logs"; test "$(jq -r --arg id "$sync_op" '.operations[]|select(.id==$id)|.status' "$tmp/sync-logs")" = succeeded && break; sleep 1; done
jq -e --arg id "$sync_op" '.operations[]|select(.id==$id and .type=="sync" and .status=="succeeded")|(.lines|index("sandbox sync succeeded"))' "$tmp/sync-logs" >/dev/null
api "$base/api/sandboxes/$install_id" | jq -e --arg host "$install_host" --arg fp "$sync_fp" '.sandbox.key_fingerprint==$fp and (.sandbox.hosts[]|select(.name==$host and .state=="installed" and (.installed_at|length>0)))' >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test -f /home/claw-install-api/sync-data; ! cmp -s /tmp/sync-keys-before /home/claw-install-api/.ssh/authorized_keys; grep -qxF "$(cat /tmp/clawrium-unrelated.pub)" /home/claw-install-api/.ssh/authorized_keys'
# A second sync is an operation but leaves an already-current authorized_keys
# inode and mtime untouched.
"${compose[@]}" exec -T ssh-target stat -c '%i:%Y' /home/claw-install-api/.ssh/authorized_keys >"$tmp/sync-stat-before"
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-idempotent-op"
sync_same=$(jq -r '.operation.id' "$tmp/sync-idempotent-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/sync-idempotent-logs"; test "$(jq -r --arg id "$sync_same" '.operations[]|select(.id==$id)|.status' "$tmp/sync-idempotent-logs")" = succeeded && break; sleep 1; done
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
for _ in $(seq 1 45); do api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/sync-retry-logs"; test "$(jq -r --arg id "$sync_retry" '.operations[]|select(.id==$id)|.status' "$tmp/sync-retry-logs")" = succeeded && break; sleep 1; done
jq -e --arg id "$sync_retry" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/sync-retry-logs" >/dev/null
api "$base/api/sandboxes/$install_id" | jq -e --arg host "$install_host" --arg fp "$sync_d" '.sandbox.key_fingerprint==$fp and (.sandbox.hosts[]|select(.name==$host and .state=="installed" and (.installed_at|length>0)))' >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test "$(cat /home/claw-install-api/sync-data)" = retained-data'
# Losing the account key makes sync fail non-destructively; the normal install
# retry uses the host identity to recover the key without touching user data.
"${compose[@]}" exec -T ssh-target sh -ceu ': > /home/claw-install-api/.ssh/authorized_keys; chown claw-install-api:claw-install-api /home/claw-install-api/.ssh/authorized_keys; chmod 600 /home/claw-install-api/.ssh/authorized_keys'
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/sync" >"$tmp/sync-lost-op"
sync_lost=$(jq -r '.operation.id' "$tmp/sync-lost-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/sync-lost-logs"; test "$(jq -r --arg id "$sync_lost" '.operations[]|select(.id==$id)|.status' "$tmp/sync-lost-logs")" = failed && break; sleep 1; done
jq -e --arg id "$sync_lost" '.operations[]|select(.id==$id and .status=="failed" and (.reason|contains("own key")))' "$tmp/sync-lost-logs" >/dev/null
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$install_id/install" >"$tmp/sync-reinstall-op"
sync_reinstall=$(jq -r '.operation.id' "$tmp/sync-reinstall-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$install_id/logs?host=$install_host" >"$tmp/sync-reinstall-logs"; test "$(jq -r --arg id "$sync_reinstall" '.operations[]|select(.id==$id)|.status' "$tmp/sync-reinstall-logs")" = succeeded && break; sleep 1; done
jq -e --arg id "$sync_reinstall" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/sync-reinstall-logs" >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'test "$(cat /home/claw-install-api/sync-data)" = retained-data'
# #1149: authenticated uninstall uses the enrolled host identity and a
# root-owned marker, releases capacity, retains a durable log, and permits an
# idempotent reinstall. An unauthenticated request is rejected first.
stage=sandbox-uninstall
api -X POST -H 'Content-Type: application/json' --data '{"name":"uninstall api","max_install_count":1}' "$base/api/sandboxes" >"$tmp/uninstall-create"
uninstall_id=$(jq -r .sandbox.identifier "$tmp/uninstall-create")
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$uninstall_id/uninstall")" = 401
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$uninstall_id/install" >"$tmp/uninstall-install"
uninstall_install=$(jq -r .operation.id "$tmp/uninstall-install")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$uninstall_id/logs?host=$install_host" >"$tmp/uninstall-install-logs"; test "$(jq -r --arg id "$uninstall_install" '.operations[]|select(.id==$id)|.status' "$tmp/uninstall-install-logs")" = succeeded && break; sleep 1; done
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$uninstall_id/uninstall" >"$tmp/uninstall-op"
uninstall_op=$(jq -r .operation.id "$tmp/uninstall-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$uninstall_id/logs?host=$install_host" >"$tmp/uninstall-logs"; test "$(jq -r --arg id "$uninstall_op" '.operations[]|select(.id==$id)|.status' "$tmp/uninstall-logs")" = succeeded && break; sleep 1; done
jq -e --arg id "$uninstall_op" '.operations[]|select(.id==$id and .type=="uninstall" and .status=="succeeded")|(.lines|index("sandbox uninstall succeeded"))' "$tmp/uninstall-logs" >/dev/null
api "$base/api/sandboxes/$uninstall_id" | jq -e '.sandbox.hosts==[]' >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu ' ! getent passwd claw-uninstall-api; test ! -e /var/lib/clawrium/sandbox-owners/uninstall-api'
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$uninstall_id/install" >"$tmp/uninstall-reinstall"
uninstall_reinstall=$(jq -r .operation.id "$tmp/uninstall-reinstall")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$uninstall_id/logs?host=$install_host" >"$tmp/uninstall-reinstall-logs"; test "$(jq -r --arg id "$uninstall_reinstall" '.operations[]|select(.id==$id)|.status' "$tmp/uninstall-reinstall-logs")" = succeeded && break; sleep 1; done
# Delete requires the exact inventory; a stale empty confirmation preserves the
# sandbox and key, then the actual inventory succeeds.
test "$(code -X DELETE -H 'Content-Type: application/json' --data '{"confirm_name":"uninstall api","hosts":[]}' "$base/api/sandboxes/$uninstall_id")" = 409
api "$base/api/sandboxes/$uninstall_id" | jq -e --arg host "$install_host" '.sandbox.hosts[]|select(.name==$host)' >/dev/null
api -X DELETE -H 'Content-Type: application/json' --data "{\"confirm_name\":\"uninstall api\",\"hosts\":[\"$install_host\"]}" "$base/api/sandboxes/$uninstall_id" | jq -e '.deleted==true' >/dev/null
test "$(code "$base/api/sandboxes/$uninstall_id")" = 404
# A zero-host sandbox has an empty, checked confirmation and is removed at once.
api -X POST -H 'Content-Type: application/json' --data '{"name":"zero host delete"}' "$base/api/sandboxes" >"$tmp/zero-delete"
zero_id=$(jq -r .sandbox.identifier "$tmp/zero-delete")
api -X DELETE -H 'Content-Type: application/json' --data '{"confirm_name":"zero host delete","hosts":[]}' "$base/api/sandboxes/$zero_id" | jq -e '.deleted==true' >/dev/null
# #1149 interruption recovery: the real root helper validates and removes the
# account first, then an owned wrapper holds the SSH command across a kernel
# restart. The retained operation must become Failed and a retry must accept
# the already-absent account as an idempotent success.
stage=uninstall-interruption
api -X POST -H 'Content-Type: application/json' --data '{"name":"interrupted remover","max_install_count":1}' "$base/api/sandboxes" >"$tmp/interrupted-create"
interrupted_id=$(jq -r .sandbox.identifier "$tmp/interrupted-create")
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$interrupted_id/install" >"$tmp/interrupted-install"
interrupted_install=$(jq -r .operation.id "$tmp/interrupted-install")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$interrupted_id/logs?host=$install_host" >"$tmp/interrupted-install-logs"; test "$(jq -r --arg id "$interrupted_install" '.operations[]|select(.id==$id)|.status' "$tmp/interrupted-install-logs")" = succeeded && break; sleep 1; done
jq -e --arg id "$interrupted_install" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/interrupted-install-logs" >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu '
  helper=/usr/local/libexec/clawrium-remove-sandbox
  mv "$helper" "$helper.real"
  cat >"$helper" <<"WRAPPER"
#!/bin/sh
set -eu
"/usr/local/libexec/clawrium-remove-sandbox.real" "$@"
touch /tmp/clawrium-remove-written
trap "" HUP
while test ! -e /tmp/clawrium-remove-release; do sleep .1; done
WRAPPER
  chmod 755 "$helper"
'
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$interrupted_id/uninstall" >"$tmp/interrupted-uninstall"
interrupted_op=$(jq -r .operation.id "$tmp/interrupted-uninstall")
for _ in $(seq 1 100); do "${compose[@]}" exec -T ssh-target test -e /tmp/clawrium-remove-written && break; sleep .1; done
"${compose[@]}" exec -T ssh-target sh -ceu '! getent passwd claw-interrupted-remover; test ! -e /var/lib/clawrium/sandbox-owners/interrupted-remover'
"${compose[@]}" restart server >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu 'touch /tmp/clawrium-remove-release; mv /usr/local/libexec/clawrium-remove-sandbox.real /usr/local/libexec/clawrium-remove-sandbox'
for _ in $(seq 1 45); do if api "$base/api/sandboxes/$interrupted_id/logs?host=$install_host" >"$tmp/interrupted-logs" && test "$(jq -r --arg id "$interrupted_op" '.operations[]|select(.id==$id)|.status' "$tmp/interrupted-logs")" = failed; then break; fi; sleep 1; done
jq -e --arg id "$interrupted_op" '.operations[]|select(.id==$id and .status=="failed" and .reason=="workflow interrupted by kernel restart")' "$tmp/interrupted-logs" >/dev/null
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$interrupted_id/uninstall" >"$tmp/interrupted-retry"
interrupted_retry=$(jq -r .operation.id "$tmp/interrupted-retry")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$interrupted_id/logs?host=$install_host" >"$tmp/interrupted-retry-logs"; test "$(jq -r --arg id "$interrupted_retry" '.operations[]|select(.id==$id)|.status' "$tmp/interrupted-retry-logs")" = succeeded && break; sleep 1; done
# The pinned machine identity is checked before the helper, and unsafe foreign
# accounts/markers are rejected without deleting that unrelated account.
stage=uninstall-safety
api -X POST -H 'Content-Type: application/json' --data '{"name":"unsafe remove"}' "$base/api/sandboxes" >"$tmp/unsafe-create"
unsafe_id=$(jq -r .sandbox.identifier "$tmp/unsafe-create")
"${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -c \"INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) SELECT name,'$install_host','installed',key_fingerprint FROM sandboxes WHERE identifier='$unsafe_id'\""
"${compose[@]}" exec -T ssh-target sh -ceu 'useradd --create-home --shell /bin/bash --comment unrelated claw-unsafe-remove; rm -f /var/lib/clawrium/sandbox-owners/unsafe-remove'
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$unsafe_id/uninstall" >"$tmp/unsafe-op"
unsafe_op=$(jq -r .operation.id "$tmp/unsafe-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$unsafe_id/logs?host=$install_host" >"$tmp/unsafe-logs"; test "$(jq -r --arg id "$unsafe_op" '.operations[]|select(.id==$id)|.status' "$tmp/unsafe-logs")" = failed && break; sleep 1; done
jq -e --arg id "$unsafe_op" '.operations[]|select(.id==$id and .reason=="sandbox ownership verification failed")' "$tmp/unsafe-logs" >/dev/null
"${compose[@]}" exec -T ssh-target id -u claw-unsafe-remove >/dev/null
"${compose[@]}" exec -T ssh-target userdel --remove claw-unsafe-remove
"${compose[@]}" exec -T ssh-target cat /etc/machine-id >"$tmp/ssh-target-machine-id"
CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" "$root/scripts/host-enrollment-fixture.sh" set-machine-id ssh-target not-the-owned-machine
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$unsafe_id/uninstall" >"$tmp/mismatch-op"
mismatch_op=$(jq -r .operation.id "$tmp/mismatch-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$unsafe_id/logs?host=$install_host" >"$tmp/mismatch-logs"; test "$(jq -r --arg id "$mismatch_op" '.operations[]|select(.id==$id)|.status' "$tmp/mismatch-logs")" = failed && break; sleep 1; done
jq -e --arg id "$mismatch_op" '.operations[]|select(.id==$id and .reason=="host machine identity mismatch")' "$tmp/mismatch-logs" >/dev/null
CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" "$root/scripts/host-enrollment-fixture.sh" set-machine-id ssh-target "$(cat "$tmp/ssh-target-machine-id")"
# A confirmed multi-host delete removes one owned account, then reports the
# failing host and preserves the catalogue/key. Retrying the remaining exact
# inventory after restoring that owned helper removes the final row and key.
stage=partial-sandbox-delete
delete_host=z-delete-ready
api -X POST -H 'Content-Type: application/json' --data "{\"name\":\"$delete_host\",\"address\":\"ssh-target-2:2222\",\"user\":\"clawrium\",\"labels\":{\"surface\":\"sandbox-delete\"}}" "$base/api/hosts/setup" >"$tmp/delete-host-setup"
jq -r .setup "$tmp/delete-host-setup" | "${compose[@]}" exec -T ssh-target-2 sh -s
delete_enrollment=$(jq -r .enrollment_id "$tmp/delete-host-setup")
api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$delete_enrollment\"}" "$base/api/hosts/$delete_host/validate" >"$tmp/delete-host-validate"
api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$delete_enrollment\"}" "$base/api/hosts/$delete_host/initialize" >"$tmp/delete-host-init"
delete_host_init=$(jq -r .operation.id "$tmp/delete-host-init")
for _ in $(seq 1 45); do api "$base/api/hosts/$delete_host/logs" >"$tmp/delete-host-logs"; test "$(jq -r --arg id "$delete_host_init" '.operations[]|select(.id==$id)|.status' "$tmp/delete-host-logs")" = succeeded && break; sleep 1; done
jq -e --arg id "$delete_host_init" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/delete-host-logs" >/dev/null
api -X POST -H 'Content-Type: application/json' --data '{"name":"partial delete","max_install_count":2}' "$base/api/sandboxes" >"$tmp/partial-create"
partial_id=$(jq -r .sandbox.identifier "$tmp/partial-create")
for host in "$install_host" "$delete_host"; do
  api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$host\"}" "$base/api/sandboxes/$partial_id/install" >"$tmp/partial-install-$host"
  partial_op=$(jq -r .operation.id "$tmp/partial-install-$host")
  for _ in $(seq 1 45); do api "$base/api/sandboxes/$partial_id/logs?host=$host" >"$tmp/partial-install-logs-$host"; test "$(jq -r --arg id "$partial_op" '.operations[]|select(.id==$id)|.status' "$tmp/partial-install-logs-$host")" = succeeded && break; sleep 1; done
  jq -e --arg id "$partial_op" '.operations[]|select(.id==$id and .status=="succeeded")' "$tmp/partial-install-logs-$host" >/dev/null
done
partial_key_count=$("${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select count(*) from sandboxes where identifier='$partial_id' and private_key_ciphertext is not null\"")
test "$partial_key_count" = 1
"${compose[@]}" exec -T ssh-target-2 sh -ceu 'helper=/usr/local/libexec/clawrium-remove-sandbox; mv "$helper" "$helper.real"; printf "#!/bin/sh\nexit 65\n" >"$helper"; chmod 755 "$helper"'
test "$(code -X DELETE -H 'Content-Type: application/json' --data "{\"confirm_name\":\"partial delete\",\"hosts\":[\"$install_host\",\"$delete_host\"]}" "$base/api/sandboxes/$partial_id")" = 422
grep -Fq "$delete_host" "$tmp/body"
api "$base/api/sandboxes/$partial_id" >"$tmp/partial-after-failure"
jq -e --arg host "$delete_host" '.sandbox.hosts|length==1 and .[0].name==$host and .[0].state=="failed"' "$tmp/partial-after-failure" >/dev/null
test "$("${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select count(*) from sandboxes where identifier='$partial_id' and private_key_ciphertext is not null\"")" = 1
"${compose[@]}" exec -T ssh-target sh -ceu '! getent passwd claw-partial-delete'
"${compose[@]}" exec -T ssh-target-2 sh -ceu 'mv /usr/local/libexec/clawrium-remove-sandbox.real /usr/local/libexec/clawrium-remove-sandbox'
api -X DELETE -H 'Content-Type: application/json' --data "{\"confirm_name\":\"partial delete\",\"hosts\":[\"$delete_host\"]}" "$base/api/sandboxes/$partial_id" | jq -e '.deleted==true' >/dev/null
test "$(code "$base/api/sandboxes/$partial_id")" = 404
test "$("${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_hosts where sandbox_name='partial delete'\"")" = 0
"${compose[@]}" exec -T ssh-target-2 sh -ceu '! getent passwd claw-partial-delete'
printf 'sandbox HTTP acceptance passed\n'
