#!/usr/bin/env bash
# Run independent host HTTP acceptance groups against separate owned stacks.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/hostops-fixture-images.sh
source "$root/scripts/hostops-fixture-images.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-api-hosts.XXXXXX")
image="clawrium-api-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
ssh_image="clawrium-api-ssh-fixture-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
cleanup() {
  hostops_remove_fixture_image "$image" hostops-verifier
  hostops_remove_fixture_image "$ssh_image" hostops-fixture
  rm -rf "$tmp"
}
trap cleanup EXIT
wait_stage() {
  local stage=$1 pid=$2 rc
  if wait "$pid"; then printf 'PASS: %s\n' "$stage"; return 0; fi
  rc=$?; printf 'FAIL: %s (exit %s)\n' "$stage" "$rc" >&2; return "$rc"
}
hostops_build_fixture_images "$root" "$tmp" "$image" "$ssh_image"
override=$(hostops_write_image_override "$tmp" "$ssh_image" api)
run_fixture() {
  local mode=$1
  env CLAWRIUM_VERIFIER_IMAGE="$image" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="$override" "$root/scripts/run-test-tier.sh" api "$root/scripts/verify-host-operations.sh" "$mode"
}
status=0
run_fixture api-enrollment-update & enrollment_update=$!
run_fixture api-rotation & rotation=$!
run_fixture api-operations & operations=$!
if ! wait_stage 'API enrollment and update fixture' "$enrollment_update"; then status=1; fi
if ! wait_stage 'API rotation fixture' "$rotation"; then status=1; fi
if ! wait_stage 'API operations fixture' "$operations"; then status=1; fi
exit "$status"
