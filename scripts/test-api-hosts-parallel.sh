#!/usr/bin/env bash
# Run independent host HTTP acceptance groups against separate owned stacks.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/hostops-fixture-images.sh
source "$root/scripts/hostops-fixture-images.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-api-hosts.XXXXXX")
image="clawrium-api-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
ssh_image="clawrium-api-ssh-fixture-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
network_prefix=${CLAWRIUM_API_NETWORK_PREFIX:-}
owns_images=1
cleanup() {
  if test "$owns_images" = 1; then
    hostops_remove_fixture_image "$image" hostops-verifier
    hostops_remove_fixture_image "$ssh_image" hostops-fixture
    hostops_remove_fixture_image "${HOSTOPS_RUNTIME_IMAGE:-}" hostops-runtime
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
wait_stage() {
  local stage=$1 pid=$2 rc
  if wait "$pid"; then
    printf 'PASS: %s\n' "$stage"
    return 0
  else
    rc=$?
  fi
  printf 'FAIL: %s (exit %s)\n' "$stage" "$rc" >&2
  return "$rc"
}
if test -n "${CLAWRIUM_API_VERIFIER_IMAGE:-}"; then
  : "${CLAWRIUM_API_SSH_IMAGE:?CLAWRIUM_API_SSH_IMAGE is required with CLAWRIUM_API_VERIFIER_IMAGE}"
  image=$CLAWRIUM_API_VERIFIER_IMAGE
  ssh_image=$CLAWRIUM_API_SSH_IMAGE
  owns_images=0
fi
if test -z "${CLAWRIUM_API_TEST_RUNNER:-}"; then
  if test "$owns_images" = 1; then
    hostops_build_fixture_images "$root" "$tmp" "$image" "$ssh_image"
  fi
  if test -n "$network_prefix"; then
    hostops_validate_network_prefix "$network_prefix" "$tmp/network-inventory" CLAWRIUM_API_NETWORK_PREFIX 10 11 20 21 30 31 40 41
  fi
  enrollment_update_override=$(hostops_write_image_override "$tmp" "$ssh_image" enrollment-update "$network_prefix" 10 11)
  rotation_override=$(hostops_write_image_override "$tmp" "$ssh_image" rotation "$network_prefix" 20 21)
  operations_override=$(hostops_write_image_override "$tmp" "$ssh_image" operations "$network_prefix" 30 31)
  agent_hosts_override=$(hostops_write_image_override "$tmp" "$ssh_image" agent-hosts "$network_prefix" 40 41)
else
  enrollment_update_override= rotation_override= operations_override= agent_hosts_override=
fi
run_fixture() {
  local mode=$1 override=$2
  if test "${CLAWRIUM_API_TEST_FAIL_MODE:-}" = "$mode"; then return 23; fi
  if test -n "${CLAWRIUM_API_TEST_RUNNER:-}"; then "$CLAWRIUM_API_TEST_RUNNER" "$mode"; return; fi
  env CLAWRIUM_VERIFIER_IMAGE="$image" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="$override" "$root/scripts/run-test-tier.sh" api "$root/scripts/verify-host-operations.sh" "$mode"
}
status=0
run_fixture api-enrollment-update "$enrollment_update_override" & enrollment_update=$!
run_fixture api-rotation "$rotation_override" & rotation=$!
run_fixture api-operations "$operations_override" & operations=$!
run_fixture api-agent-hosts "$agent_hosts_override" & agent_hosts=$!
if ! wait_stage 'API enrollment and update fixture' "$enrollment_update"; then status=1; fi
if ! wait_stage 'API rotation fixture' "$rotation"; then status=1; fi
if ! wait_stage 'API operations fixture' "$operations"; then status=1; fi
if ! wait_stage 'API agents on hosts fixture' "$agent_hosts"; then status=1; fi
exit "$status"
