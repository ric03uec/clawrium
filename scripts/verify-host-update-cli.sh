#!/usr/bin/env bash
# Literal compiled-client coverage for host updates. Every host below is
# enrolled by this verifier into the caller-owned disposable Compose project.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT

: "${CLAWRIUM_HOSTOPS_URL:?CLAWRIUM_HOSTOPS_URL is required}"
: "${CLAWRIUM_HOSTOPS_PASSWORD:?CLAWRIUM_HOSTOPS_PASSWORD is required}"
: "${CLAWRIUM_HOSTOPS_PROJECT:?CLAWRIUM_HOSTOPS_PROJECT is required}"

compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then
  test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"
  compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
fi
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null)

bin="$tmp/clawctl"
go build -o "$bin" ./backend/client/cmd/clawctl
export CLAWRIUM_CONFIG_DIR="$tmp/config"
"$bin" server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | "$bin" sign-in --password-stdin >/dev/null

cli() { "$bin" "$@"; }
fail() { echo "STAGE=$1 $2" >&2; exit 1; }
require_text() { local stage=$1 want=$2 got=$3; grep -Fq -- "$want" <<<"$got" || fail "$stage" "expected output to contain: $want"; }
must_fail() {
  local stage=$1 want=$2; shift 2
  local output
  if output=$(cli "$@" 2>&1); then fail "$stage" "command unexpectedly succeeded"; fi
  require_text "$stage" "$want" "$output"
}
safe_log() {
  local stage=$1 body=$2
  if grep -Eq -- 'BEGIN [A-Z ]*PRIVATE KEY|ssh-ed25519 AAAA|/var/lib/clawrium' "$body"; then
    fail "$stage" 'unsafe credential or controller path reached the operator log'
  fi
}
retire_barrier_installed=0
remove_retire_barrier() {
  if (( retire_barrier_installed )); then
    "$root/scripts/host-enrollment-fixture.sh" remove-retire-barrier
    retire_barrier_installed=0
  fi
}

# Keep the one-time enrollment capability in process memory, not an artifact.
setup_block=""
enrollment_id=""
create_setup() {
  local name=$1 address=$2 service=$3 out
  out=$(cli host create "$name" "$address" --user clawrium --label fixture=owned)
  if grep -Eq -- 'BEGIN [A-Z ]*PRIVATE KEY' <<<"$out"; then fail create 'kernel private key appeared in client output'; fi
  setup_block=$(awk '/^Run this setup block on / { block=1; next } block && /^Enrollment ID: / { exit } block { print }' <<<"$out")
  enrollment_id=$(sed -n 's/^Enrollment ID: //p' <<<"$out")
  test -n "$setup_block" && test -n "$enrollment_id" || fail create 'missing setup material'
  printf '%s\n' "$setup_block" | "${compose[@]}" exec -T "$service" sh -s || fail setup 'literal setup block failed on owned Ubuntu fixture'
}
run_setup_on() {
  local service=$1
  printf '%s\n' "$setup_block" | "${compose[@]}" exec -T "$service" sh -s || fail setup 'literal setup block failed on owned Ubuntu fixture'
}
initialize() {
  local name=$1 out
  out=$(cli host initialize "$name" "$enrollment_id")
  require_text initialize 'workflow initialize' "$out"
}
describe_json() { cli host describe "$1" --json; }
assert_remote_managed_state() {
  local stage=$1 service=$2
  "${compose[@]}" exec -T "$service" sh -ceu '
    test "$(stat -c %a /home/clawrium/.config/clawrium)" = 700
    test "$(stat -c %a /home/clawrium/.config/clawrium/host-state.json)" = 600
    python3 -m json.tool /home/clawrium/.config/clawrium/host-state.json >/dev/null
  ' || fail "$stage" 'managed state was not restored on the owned target'
}
# SSH happens inside the owned kernel container, without exposing key material.
key_works() {
  local pattern=$1 service=$2 position=${3:-last}
  "${compose[@]}" exec -T server sh -ceu '
    keys=$(find /var/lib/clawrium/hosts -maxdepth 2 -type f -name "$1" ! -name "*.pub" | sort)
    case "$3" in first) key=$(printf "%s\\n" "$keys" | head -n 1) ;; last) key=$(printf "%s\\n" "$keys" | tail -n 1) ;; *) exit 2 ;; esac
    test -n "$key"
    ssh -i "$key" -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/var/lib/clawrium/hosts/update-host-known_hosts -p 2222 clawrium@"$2" "cat /etc/machine-id" >/dev/null
  ' sh "$pattern" "$service" "$position" || fail ssh "expected managed $pattern ($position) key to authenticate"
}
key_rejected() {
  local pattern=$1 service=$2 output
  if output=$("${compose[@]}" exec -T server sh -ceu '
    key=$(find /var/lib/clawrium/hosts -maxdepth 2 -type f -name "$1" ! -name "*.pub" | sort | tail -n 1)
    test -n "$key"
    ssh -i "$key" -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/var/lib/clawrium/hosts/update-host-known_hosts -p 2222 clawrium@"$2" true 2>&1
  ' sh "$pattern" "$service" 2>&1); then
    fail ssh "retired managed $pattern key still authenticated"
  fi
  require_text ssh 'Permission denied' "$output"
}

# create -> setup -> validate -> initialize is independent of legacy records.
create_setup update-host ssh-target:2222 ssh-target
# The move candidate needs the same enrolled public key before the kernel can
# observe its deliberately different machine identity.
run_setup_on ssh-identity
run_setup_on ssh-target-2
validated=$(cli host validate update-host "$enrollment_id")
require_text validate 'Actual state: verified' "$validated"
initialize update-host
require_text ready 'Actual state: ready' "$(cli host describe update-host)"
assert_remote_managed_state initial-state ssh-target

# Metadata edits and the legacy alias shortcut preserve the historic host ID.
edited=$(cli host edit update-host --name update-host-primary --label cli-update=present)
require_text edit-name 'Name: update-host-primary' "$edited"
require_text edit-label 'cli-update=present' "$edited"
describe_json update-host-primary | jq -e '.host.name=="update-host-primary" and .host.labels["cli-update"]=="present"' >/dev/null
primary_logs="$tmp/update-host-primary-logs.json"
cli host logs update-host-primary >"$primary_logs"
grep -Fq -- 'initialize succeeded' "$primary_logs" || fail primary-logs 'initialize did not succeed in client logs'
cleared=$(cli host edit update-host-primary --remove-label cli-update)
if grep -Fq 'cli-update=present' <<<"$cleared"; then fail clear-label 'removed label remained in client output'; fi
cli host alias update-host-primary update-host >/dev/null
describe_json update-host | jq -e '.host.name=="update-host" and (.host.labels|has("cli-update")|not)' >/dev/null
alias_logs="$tmp/update-host-alias-logs.json"
cli host logs update-host >"$alias_logs"
grep -Fq -- 'initialize succeeded' "$alias_logs" || fail alias-logs 'initialize did not succeed in client logs'

# ssh-identity has a different identity. Rejection preserves state, the
# explicit scripted confirmation moves there, then a literal pty moves to a
# second separately enrolled candidate.
before_move=$(describe_json update-host)
must_fail changed-identity 'host update rejected' host edit update-host --address ssh-identity:2222 --confirm-name wrong-name
after_rejection=$(describe_json update-host)
test "$(jq -c '.host|{name,address,platform,labels,machine_identity}' <<<"$before_move")" = "$(jq -c '.host|{name,address,platform,labels,machine_identity}' <<<"$after_rejection")" || fail changed-identity 'rejected update changed durable host state'
cli host edit update-host --address ssh-identity:2222 --confirm-name update-host >/dev/null
describe_json update-host | jq -e '.host.address=="ssh-identity:2222" and .host.name=="update-host"' >/dev/null
tty_transcript="$tmp/identity-tty.txt"
printf '%s\n' update-host | script -qefc "$(printf '%q ' "$bin" host edit update-host --address ssh-target-2:2222)" "$tty_transcript" >/dev/null
require_text identity-tty 'Machine identity changed. Type the host name "update-host"' "$(<"$tty_transcript")"
describe_json update-host | jq -e '.host.address=="ssh-target-2:2222" and .host.name=="update-host"' >/dev/null

# Keep remote repair and key rotation on a second dedicated enrollment rather
# than relying on the moved metadata record's historic connection snapshot.
create_setup repair-host ssh-target-2:2222 ssh-target-2
initialize repair-host
assert_remote_managed_state repair-initial ssh-target-2

# Reinitialization must repair remote filesystem state, not just print output.
"${compose[@]}" exec -T ssh-target-2 sh -ceu 'printf altered > /home/clawrium/.config/clawrium/host-state.json; chown clawrium:clawrium /home/clawrium/.config/clawrium/host-state.json; chmod 600 /home/clawrium/.config/clawrium/host-state.json'
must_fail altered-state-json host check repair-host
reinitialized=$(cli host reinitialize repair-host)
require_text reinitialize-altered 'workflow reinitialize' "$reinitialized"
assert_remote_managed_state reinitialize-altered ssh-target-2
"$root/scripts/host-enrollment-fixture.sh" remove-managed-state ssh-target-2
must_fail missing-state-json host check repair-host
reinitialized=$(cli host reinitialize repair-host)
require_text reinitialize-missing 'workflow reinitialize' "$reinitialized"
assert_remote_managed_state reinitialize-missing ssh-target-2

# Rotation uses the enrolled kernel key, not the harness's legacy credential.
key_works "$enrollment_id" ssh-target-2
rotated=$(cli host rotate-key repair-host)
require_text rotate 'new managed key works; prior managed key retired' "$rotated"
key_works 'managed-*' ssh-target-2
key_rejected "$enrollment_id" ssh-target-2
rotation_logs="$tmp/rotation-logs.json"
cli host logs repair-host >"$rotation_logs"
safe_log rotation-logs "$rotation_logs"
require_text rotation-log 'new managed key works; prior managed key retired' "$(<"$rotation_logs")"

# The shared barrier stops precisely before retirement.  While the compiled
# client follows the real operation, deny the remote write and then release it.
"$root/scripts/host-enrollment-fixture.sh" install-retire-barrier
retire_barrier_installed=1
partial_out="$tmp/partial-rotation.out"
( set +e; cli host rotate-key repair-host >"$partial_out" 2>&1; echo $? >"$tmp/partial-rotation.status" ) & partial_pid=$!
if "$root/scripts/host-enrollment-fixture.sh" wait-retire-barrier; then :; else
  barrier_status=$?
  # Preserve the failed barrier assertion as the verifier result. Cleanup is
  # best effort here and can run only after this invocation installed it.
  if ! remove_retire_barrier; then
    echo 'STAGE=retire-barrier-cleanup owned barrier cleanup failed' >&2
  fi
  exit "$barrier_status"
fi
"$root/scripts/host-enrollment-fixture.sh" block-authorized-key-writes ssh-target-2 clawrium
"$root/scripts/host-enrollment-fixture.sh" release-retire-barrier
wait "$partial_pid"
"$root/scripts/host-enrollment-fixture.sh" allow-authorized-key-writes ssh-target-2 clawrium
remove_retire_barrier
test "$(<"$tmp/partial-rotation.status")" -ne 0 || fail rotation-partial 'command unexpectedly succeeded'
require_text rotation-partial 'operation did not succeed' "$(<"$partial_out")"
key_works 'managed-*' ssh-target-2 last
key_works 'managed-*' ssh-target-2 first
partial_logs="$tmp/partial-rotation-logs.json"
cli host logs repair-host >"$partial_logs"
safe_log partial-rotation-logs "$partial_logs"
require_text rotation-partial-log 'new managed key works; prior managed key retirement is incomplete' "$(<"$partial_logs")"

echo 'compiled clawctl host update acceptance passed'
