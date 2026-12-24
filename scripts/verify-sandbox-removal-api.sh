#!/usr/bin/env bash
# Sourced in a subshell of the owned rotation fixture, after its authenticated
# controller is ready. This reuses that fixture and its second disposable host.
set -Eeuo pipefail
[[ $CLAWRIUM_HOSTOPS_PROJECT == clawrium-ops1120-* ]]
install_host=$host
tmp=$(mktemp -d "$tmp/sandbox-removal.XXXXXX")
code() { curl -sS -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
cleanup_removal_fixture() {
  local result=$? service
  for service in ssh-target ssh-target-2; do
    dc exec -T "$service" sh -ceu '
      helper=/usr/local/libexec/clawrium-remove-sandbox
      if test -f "$helper.real"; then
        touch /tmp/clawrium-remove-release
        mv "$helper.real" "$helper"
      fi
      rm -f /tmp/clawrium-remove-written /tmp/clawrium-remove-release
    ' >/dev/null || { test "$result" -ne 0 || result=1; }
  done
  if test -s "$tmp/ssh-target-machine-id"; then
    dc exec -T ssh-target sh -ceu 'printf "%s\n" "$1" >/etc/machine-id' sh "$(cat "$tmp/ssh-target-machine-id")" ||
      { test "$result" -ne 0 || result=1; }
  fi
  exit "$result"
}
trap cleanup_removal_fixture EXIT
trap 'rc=$?; printf "Removal acceptance failed at %s line %d (%d)\n" "$stage" "$LINENO" "$rc" >&2' ERR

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
dc exec -T ssh-target sh -ceu ' ! getent passwd claw-uninstall-api; test ! -e /var/lib/clawrium/sandbox-owners/uninstall-api'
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
dc exec -T ssh-target sh -ceu '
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
for _ in $(seq 1 100); do dc exec -T ssh-target test -e /tmp/clawrium-remove-written && break; sleep .1; done
dc exec -T ssh-target sh -ceu '! getent passwd claw-interrupted-remover; test ! -e /var/lib/clawrium/sandbox-owners/interrupted-remover'
dc restart server >/dev/null
dc exec -T ssh-target sh -ceu 'touch /tmp/clawrium-remove-release; mv /usr/local/libexec/clawrium-remove-sandbox.real /usr/local/libexec/clawrium-remove-sandbox'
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
dc exec -T db sh -ceu "psql -U clawrium -d clawrium -c \"INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) SELECT name,'$install_host','installed',key_fingerprint FROM sandboxes WHERE identifier='$unsafe_id'\""
dc exec -T ssh-target sh -ceu 'useradd --create-home --shell /bin/bash --comment unrelated claw-unsafe-remove; rm -f /var/lib/clawrium/sandbox-owners/unsafe-remove'
api -X POST -H 'Content-Type: application/json' --data "{\"host\":\"$install_host\"}" "$base/api/sandboxes/$unsafe_id/uninstall" >"$tmp/unsafe-op"
unsafe_op=$(jq -r .operation.id "$tmp/unsafe-op")
for _ in $(seq 1 45); do api "$base/api/sandboxes/$unsafe_id/logs?host=$install_host" >"$tmp/unsafe-logs"; test "$(jq -r --arg id "$unsafe_op" '.operations[]|select(.id==$id)|.status' "$tmp/unsafe-logs")" = failed && break; sleep 1; done
jq -e --arg id "$unsafe_op" '.operations[]|select(.id==$id and .reason=="sandbox ownership verification failed")' "$tmp/unsafe-logs" >/dev/null
dc exec -T ssh-target id -u claw-unsafe-remove >/dev/null
dc exec -T ssh-target userdel --remove claw-unsafe-remove
dc exec -T ssh-target cat /etc/machine-id >"$tmp/ssh-target-machine-id"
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
jq -r .setup "$tmp/delete-host-setup" | dc exec -T ssh-target-2 bash -s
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
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/$partial_id" >"$tmp/partial-rotated"
test "$(dc exec -T db psql -U clawrium -d clawrium -Atc "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier='$partial_id'")" = 1
partial_key_count=$(dc exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select count(*) from sandboxes where identifier='$partial_id' and private_key_ciphertext is not null\"")
test "$partial_key_count" = 1
dc exec -T ssh-target-2 sh -ceu 'helper=/usr/local/libexec/clawrium-remove-sandbox; mv "$helper" "$helper.real"; printf "#!/bin/sh\nexit 65\n" >"$helper"; chmod 755 "$helper"'
test "$(code -X DELETE -H 'Content-Type: application/json' --data "{\"confirm_name\":\"partial delete\",\"hosts\":[\"$install_host\",\"$delete_host\"]}" "$base/api/sandboxes/$partial_id")" = 422
grep -Fq "$delete_host" "$tmp/body"
api "$base/api/sandboxes/$partial_id" >"$tmp/partial-after-failure"
jq -e --arg host "$delete_host" '.sandbox.hosts|length==1 and .[0].name==$host and .[0].state=="failed"' "$tmp/partial-after-failure" >/dev/null
test "$(dc exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select count(*) from sandboxes where identifier='$partial_id' and private_key_ciphertext is not null\"")" = 1
dc exec -T ssh-target sh -ceu '! getent passwd claw-partial-delete'
dc exec -T ssh-target-2 sh -ceu 'mv /usr/local/libexec/clawrium-remove-sandbox.real /usr/local/libexec/clawrium-remove-sandbox'
api -X DELETE -H 'Content-Type: application/json' --data "{\"confirm_name\":\"partial delete\",\"hosts\":[\"$delete_host\"]}" "$base/api/sandboxes/$partial_id" | jq -e '.deleted==true' >/dev/null
test "$(code "$base/api/sandboxes/$partial_id")" = 404
test "$(dc exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_hosts where sandbox_name='partial delete'\"")" = 0
dc exec -T ssh-target-2 sh -ceu '! getent passwd claw-partial-delete'
test "$(dc exec -T db psql -U clawrium -d clawrium -Atc "SELECT count(*) FROM sandbox_retired_keys WHERE sandbox_identifier='$partial_id'")" = 0
test "$(dc exec -T db psql -U clawrium -d clawrium -Atc "SELECT count(*) FROM sandboxes WHERE identifier='$partial_id'")" = 0
printf 'sandbox removal HTTP acceptance passed\n'
