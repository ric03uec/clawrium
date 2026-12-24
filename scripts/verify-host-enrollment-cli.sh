#!/usr/bin/env bash
# Compiled clawctl acceptance for #1121. The caller owns the disposable
# Compose project; this script never addresses a host outside that project.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT

: "${CLAWRIUM_HOSTOPS_URL:?CLAWRIUM_HOSTOPS_URL is required}"
: "${CLAWRIUM_HOSTOPS_PASSWORD:?CLAWRIUM_HOSTOPS_PASSWORD is required}"
: "${CLAWRIUM_HOSTOPS_PROJECT:?CLAWRIUM_HOSTOPS_PROJECT is required}"
CLAWRIUM_1121_SUPPORTED_TARGET=${CLAWRIUM_1121_SUPPORTED_TARGET:-ssh-target}
CLAWRIUM_1121_UNSUPPORTED_TARGET=${CLAWRIUM_1121_UNSUPPORTED_TARGET:-ssh-unsupported}
CLAWRIUM_1121_SKIPPED_ADDRESS=${CLAWRIUM_1121_SKIPPED_ADDRESS:-ssh-target-2:2222}
CLAWRIUM_1121_UNREACHABLE_ADDRESS=${CLAWRIUM_1121_UNREACHABLE_ADDRESS:-ssh-target:2223}
CLAWRIUM_1121_FAILURE_TARGET=${CLAWRIUM_1121_FAILURE_TARGET:-ssh-failing}
CLAWRIUM_1121_IDENTITY_TARGET=${CLAWRIUM_1121_IDENTITY_TARGET:-ssh-identity}

# These are service DNS names on the owned Compose network, not machine names
# from the caller's environment. A target can use a non-default SSH port by
# setting its matching *_ADDRESS variable.
supported_address=${CLAWRIUM_1121_SUPPORTED_ADDRESS:-"$CLAWRIUM_1121_SUPPORTED_TARGET:2222"}
unsupported_address=${CLAWRIUM_1121_UNSUPPORTED_ADDRESS:-"$CLAWRIUM_1121_UNSUPPORTED_TARGET:2222"}
failure_address=${CLAWRIUM_1121_FAILURE_ADDRESS:-"$CLAWRIUM_1121_FAILURE_TARGET:2222"}
identity_address=${CLAWRIUM_1121_IDENTITY_ADDRESS:-"$CLAWRIUM_1121_IDENTITY_TARGET:2222"}

compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then
  test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"
  compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
fi
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null)
bin="$tmp/clawctl"
config="$tmp/config"
go build -o "$bin" ./backend/client/cmd/clawctl
export CLAWRIUM_CONFIG_DIR="$config"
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

# create_setup prints the exact setup block rather than reconstructing it.
# Keeping the enrollment id in process memory avoids making a credential-like
# enrollment capability a durable artifact.
setup_block=""
enrollment_id=""
create_setup() {
  local name=$1 address=$2 user=${3:-clawrium}
  local out
  out=$(cli host create "$name" "$address" --user "$user" --label fixture=owned)
  if grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----' <<<"$out"; then fail create "kernel private key appeared in client output"; fi
  setup_block=$(awk '/^Run this setup script on / { in_block=1; next } in_block && /^Enrollment ID: / { exit } in_block { print }' <<<"$out")
  enrollment_id=$(sed -n 's/^Enrollment ID: //p' <<<"$out")
  test -n "$setup_block" || fail create "missing setup block"
  test -n "$enrollment_id" || fail create "missing enrollment id"
}
run_setup_on() {
  local stage=$1 target=$2
  # The fixture container is the operator-owned Ubuntu target. Feed exactly
  # the block emitted by clawctl to its shell; do not interpolate it locally.
  printf '%s\n' "$setup_block" | "${compose[@]}" exec -T "$target" bash -s || fail "$stage" "setup block failed on owned target"
}

# A supported Ubuntu host completes the normal create → setup → validate →
# initialize path and is visible through every CLI read surface.
create_setup ready-host "$supported_address"
run_setup_on supported-setup "$CLAWRIUM_1121_SUPPORTED_TARGET"
"${compose[@]}" exec -T "$CLAWRIUM_1121_SUPPORTED_TARGET" sh -ceu '
  test "$(stat -c %U:%G:%a /usr/local/libexec/clawrium-provision-sandbox)" = root:root:755
  test "$(stat -c %U:%G:%a /usr/local/libexec/clawrium-remove-sandbox)" = root:root:755
  visudo -cf /etc/sudoers.d/clawrium-sandbox-provisioner >/dev/null
  grep -Fx "clawrium ALL=(root) NOPASSWD: /usr/local/libexec/clawrium-provision-sandbox, /usr/local/libexec/clawrium-remove-sandbox" /etc/sudoers.d/clawrium-sandbox-provisioner
'
validated=$(cli host validate ready-host "$enrollment_id")
require_text validate 'Actual state: verified' "$validated"
initialized=$(cli host initialize ready-host "$enrollment_id")
require_text initialize 'workflow initialize' "$initialized"
listed=$(cli host list)
require_text list 'ready-host ubuntu/x86_64 ready ready' "$listed"
described=$(cli host describe ready-host)
require_text describe 'Name: ready-host' "$described"
require_text describe 'Desired state: ready' "$described"
require_text describe 'Actual state: ready' "$described"
logs=$(cli host logs ready-host)
require_text logs 'initialize succeeded' "$logs"

# Retrying an enrolled, ready host must preserve the desired result.
retry=$(cli host initialize ready-host)
require_text idempotent-retry 'workflow initialize' "$retry"
require_text idempotent-describe 'Actual state: ready' "$(cli host describe ready-host)"

# A host that fails validation stays saved and pending. The response text is part of
# the operator contract, so every expected rejection checks both exit status
# and a stable reason fragment supplied by the kernel fixture.
create_setup skipped-host "$CLAWRIUM_1121_SKIPPED_ADDRESS"
must_fail skipped-setup 'setup' host validate skipped-host "$enrollment_id"
create_setup unreachable-host "$CLAWRIUM_1121_UNREACHABLE_ADDRESS"
must_fail unreachable 'unreachable' host validate unreachable-host "$enrollment_id"

# An unsupported target can run the setup script, but validation rejects its
# discovered platform, names the unsupported fact and leaves the host pending.
create_setup unsupported-host "$unsupported_address"
run_setup_on unsupported-setup "$CLAWRIUM_1121_UNSUPPORTED_TARGET"
must_fail unsupported 'unsupported' host validate unsupported-host "$enrollment_id"
require_text unsupported-pending 'Actual state: pending' "$(cli host describe unsupported-host)"

# A second claim on a record name is rejected, even if it points elsewhere.
must_fail duplicate 'already' host create ready-host "$failure_address"

# The failure fixture permits setup and verification then deliberately fails
# preparation. Its service-specific image restores the succeeding behavior on
# the next attempt; the normal retry endpoint must then make the record ready.
create_setup failing-host "$failure_address"
run_setup_on failing-setup "$CLAWRIUM_1121_FAILURE_TARGET"
validated=$(cli host validate failing-host "$enrollment_id")
require_text failure-validate 'Actual state: verified' "$validated"
"$root/scripts/host-enrollment-fixture.sh" block-prepare "$CLAWRIUM_1121_FAILURE_TARGET" clawrium
must_fail postregistration-failure 'failed' host initialize failing-host "$enrollment_id"
failed_logs=$(cli host logs failing-host)
require_text failure-logs 'failed' "$failed_logs"
require_text failure-state 'Actual state: failed' "$(cli host describe failing-host)"
"$root/scripts/host-enrollment-fixture.sh" clear-prepare-block "$CLAWRIUM_1121_FAILURE_TARGET" clawrium
retry=$(cli host initialize failing-host)
require_text failure-retry 'workflow initialize' "$retry"
require_text failure-retry-state 'Actual state: ready' "$(cli host describe failing-host)"

# Changing the owned fixture's machine-id gives the same address a distinct
# identity. Kernel-owned pinning must refuse further work and explain why.
create_setup identity-host "$identity_address"
run_setup_on identity-setup "$CLAWRIUM_1121_IDENTITY_TARGET"
cli host validate identity-host "$enrollment_id" >/dev/null
cli host initialize identity-host "$enrollment_id" >/dev/null
"$root/scripts/host-enrollment-fixture.sh" set-machine-id "$CLAWRIUM_1121_IDENTITY_TARGET" fixture-machine-two
must_fail identity-mismatch 'identity' host initialize identity-host

echo 'compiled clawctl host enrollment acceptance passed'
