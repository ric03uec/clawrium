#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
# The API tier owns this single immutable verifier across all independent
# host and HTTPS projects, including the full HTTPS lifecycle below.
source "$root/scripts/hostops-fixture-images.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-api-parallel.XXXXXX")
image="clawrium-api-suite-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
ssh_image="clawrium-api-suite-ssh-fixture-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
cleanup() {
  hostops_remove_fixture_image "$image" api-suite-verifier
  hostops_remove_fixture_image "$ssh_image" api-suite-fixture
  hostops_remove_fixture_image "${HOSTOPS_RUNTIME_IMAGE:-}" api-suite-runtime
  rm -rf "$tmp"
}
trap cleanup EXIT

docker pull caddy:2.11.9-alpine >/dev/null & caddy_pull=$!
build_status=0
if HOSTOPS_VERIFIER_OWNER=api-suite-verifier HOSTOPS_SSH_OWNER=api-suite-fixture HOSTOPS_RUNTIME_OWNER=api-suite-runtime hostops_build_fixture_images "$root" "$tmp" "$image" "$ssh_image"; then :; else build_status=$?; fi
caddy_status=0
if wait "$caddy_pull"; then :; else caddy_status=$?; fi
test "$build_status" -eq 0 && test "$caddy_status" -eq 0
env CLAWRIUM_API_VERIFIER_IMAGE="$image" CLAWRIUM_API_SSH_IMAGE="$ssh_image" "$root/scripts/test-api-hosts-parallel.sh" & hosts=$!
(
  "$root/scripts/run-test-tier.sh" api "$root/scripts/test-verify-https-ownership.sh"
  "$root/scripts/run-test-tier.sh" api "$root/scripts/test-https-entrypoint.sh"
  env CLAWRIUM_VERIFIER_IMAGE="$image" "$root/scripts/run-test-tier.sh" api "$root/scripts/verify-https.sh"
) & https=$!
if wait "$hosts"; then
  hosts_status=0
else
  hosts_status=$?
fi
if wait "$https"; then
  https_status=0
else
  https_status=$?
fi
test "$hosts_status" -eq 0 && test "$https_status" -eq 0
