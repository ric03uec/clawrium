#!/usr/bin/env bash
# Literal compiled-clawctl acceptance for #1124. The caller owns the disposable
# Compose project and the two SSH fixtures; this script never reaches an owner
# runtime or exposes a generated host key outside the kernel container.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
delete_barrier=0
delete_pid=''
delete_reaped=0
fixture() { CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" "$root/scripts/host-enrollment-fixture.sh" "$@"; }
cleanup() {
  local original_status=$? cleanup_status=0
  trap - EXIT
  if test "$delete_barrier" = 1; then
    fixture release-retire-barrier >/dev/null 2>&1 || cleanup_status=1
    if test -n "$delete_pid" && test "$delete_reaped" = 0; then
      wait "$delete_pid" || true
      delete_reaped=1
    fi
    fixture remove-retire-barrier >/dev/null 2>&1 || cleanup_status=1
    printf 'DELETE_BARRIER_CLEANUP released=%s reaped=%s restored=%s\n' 1 "$delete_reaped" "$((1 - cleanup_status))" >&2
  fi
  rm -rf "$tmp"
  if test "$original_status" -ne 0; then exit "$original_status"; fi
  exit "$cleanup_status"
}
trap cleanup EXIT

: "${CLAWRIUM_HOSTOPS_URL:?CLAWRIUM_HOSTOPS_URL is required}"
: "${CLAWRIUM_HOSTOPS_PASSWORD:?CLAWRIUM_HOSTOPS_PASSWORD is required}"
: "${CLAWRIUM_HOSTOPS_PROJECT:?CLAWRIUM_HOSTOPS_PROJECT is required}"
compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"); fi
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null)

bin="$tmp/clawctl"
go build -o "$bin" ./backend/client/cmd/clawctl
export CLAWRIUM_CONFIG_DIR="$tmp/config"
"$bin" server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | "$bin" sign-in --password-stdin >/dev/null
cli() { "$bin" "$@"; }
fail() { echo "STAGE=$1 $2" >&2; exit 1; }
require_text() { grep -Fq -- "$2" <<<"$3" || fail "$1" "expected output to contain: $2"; }
must_fail() {
  local stage=$1 want=$2 output; shift 2
  if output=$(cli "$@" 2>&1); then fail "$stage" 'command unexpectedly succeeded'; fi
  require_text "$stage" "$want" "$output"
}

setup_block='' enrollment_id=''
create_ready() {
  local name=$1 service=$2 out
  out=$(cli host create "$name" "$service:2222" --user clawrium --label fixture=owned)
  setup_block=$(awk '/^Run this setup script on / { block=1; next } block && /^Enrollment ID: / { exit } block { print }' <<<"$out")
  enrollment_id=$(sed -n 's/^Enrollment ID: //p' <<<"$out")
  test -n "$setup_block" && test -n "$enrollment_id" || fail create 'missing setup material'
  printf '%s\n' "$setup_block" | "${compose[@]}" exec -T "$service" bash -s || fail setup 'literal setup block failed on owned fixture'
  cli host validate "$name" "$enrollment_id" >/dev/null
  cli host initialize "$name" "$enrollment_id" >/dev/null
}
snapshot_key() {
  # Keep the disposable key only in the disposable kernel container. The
  # snapshot lets this verifier prove the retired key is denied after delete.
  "${compose[@]}" exec -T server sh -ceu '
    key=$(find /var/lib/clawrium/hosts -maxdepth 2 -type f -name "$1" ! -name "*.pub" | head -n 1)
    test -n "$key"; cp "$key" /tmp/delete-fixture-key; chmod 600 /tmp/delete-fixture-key
  ' sh "$1"
}
assert_snapshot_denied() {
  local service=$1 output
  if output=$("${compose[@]}" exec -T server sh -ceu '
    ssh -i /tmp/delete-fixture-key -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/clawrium-test/known_hosts -p 2222 clawrium@"$1" true 2>&1
  ' sh "$service" 2>&1); then
    fail old-key 'retired kernel key still authenticated'
  fi
  require_text old-key 'Permission denied' "$output"
}
assert_snapshot_works() {
  local service=$1
  "${compose[@]}" exec -T server sh -ceu '
    ssh -i /tmp/delete-fixture-key -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/clawrium-test/known_hosts -p 2222 clawrium@"$1" true
  ' sh "$service" || fail old-key 'managed kernel key did not authenticate before cleanup'
}
assert_gone_everywhere() {
  local name=$1 listed
  listed=$(cli host list) || fail list 'host list failed'
  if grep -Fq -- "$name" <<<"$listed"; then fail list 'deleted host remained in list'; fi
  must_fail logs 'not found' host logs "$name"
  must_fail describe 'not found' host describe "$name"
}

# A declined typed confirmation must not make an HTTP request or change state.
create_ready normal-delete ssh-target
normal_enrollment=$enrollment_id
must_fail declined 'host deletion declined' host delete normal-delete --confirm-name wrong-name
require_text declined-state 'Name: normal-delete' "$(cli host describe normal-delete)"
snapshot_key "$normal_enrollment"
assert_snapshot_works ssh-target
delete_out="$tmp/normal-delete.out"
cli sandbox create retirement-observer >/dev/null
fixture install-retire-barrier
delete_barrier=1
(cli host delete normal-delete --confirm-name normal-delete >"$delete_out" 2>&1; echo $? >"$tmp/normal-delete.status") & delete_pid=$!
fixture wait-retire-barrier
# The confirmed inventory is fenced while retirement is waiting or running.
must_fail pending-install 'host deletion is already pending' sandbox install retirement-observer --host normal-delete
require_text pending-install-state 'Hosts: none' "$(cli sandbox describe retirement-observer)"
if test "${CLAWRIUM_DELETE_CLI_TEST_FAIL_AFTER_BARRIER:-}" = 1; then
  fail induced-barrier 'intentional failure after delete reached the selected cleanup step'
fi
# Read the whole output before matching. Piped into grep -q, clawctl takes
# SIGPIPE on the lines after the match and pipefail reports it as a miss.
logs=''
for _ in $(seq 1 30); do
  logs=$(cli host logs normal-delete 2>/dev/null) && grep -Fq 'workflow delete started' <<<"$logs" && break
  sleep 0.2
done
logs=$(cli host logs normal-delete) && grep -Fq 'workflow delete started' <<<"$logs" || fail normal-delete 'CLI logs did not expose the running delete operation'
fixture release-retire-barrier
wait "$delete_pid"
delete_reaped=1
fixture remove-retire-barrier
delete_barrier=0
test "$(<"$tmp/normal-delete.status")" = 0 || fail normal-delete "delete command failed: $(<"$delete_out")"
deleted=$(<"$delete_out")
require_text normal-delete 'Deleted host: normal-delete' "$deleted"
assert_gone_everywhere normal-delete
assert_snapshot_denied ssh-target

# The exact same name must be reusable from scratch after its history vanished.
create_ready normal-delete ssh-target
require_text name-reuse 'Name: normal-delete' "$(cli host describe normal-delete)"

# An unreachable target is preserved by default. Forced delete only forgets
# controller state, returns a command, and leaves the target untouched until an
# independent fixture administrator runs that exact returned command on it.
create_ready forced-delete ssh-target-2
forced_enrollment=$enrollment_id
snapshot_key "$forced_enrollment"
assert_snapshot_works ssh-target-2
"${compose[@]}" stop ssh-target-2 >/dev/null
must_fail unreachable 'unreachable' host delete forced-delete --confirm-name forced-delete
require_text unreachable-preserved 'Name: forced-delete' "$(cli host describe forced-delete)"
forced=$(cli host delete forced-delete --force --confirm-name forced-delete)
require_text forced 'Deleted host: forced-delete' "$forced"
cleanup_command=$(sed -n '/^Operator cleanup command:$/,$p' <<<"$forced" | tail -n +2)
test -n "$cleanup_command" || fail forced 'missing returned cleanup command'
assert_gone_everywhere forced-delete
"${compose[@]}" start ssh-target-2 >/dev/null
printf '%s\n' "$cleanup_command" | "${compose[@]}" exec -T ssh-target-2 sh -s || fail force-cleanup 'returned cleanup command failed for independent fixture admin'
assert_snapshot_denied ssh-target-2
"${compose[@]}" exec -T ssh-target-2 test ! -e /home/clawrium/.config/clawrium/host-state.json || fail force-cleanup 'returned cleanup command left Clawrium access on the target'

echo 'compiled clawctl host delete acceptance passed'
