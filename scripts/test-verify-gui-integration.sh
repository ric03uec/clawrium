#!/usr/bin/env bash
# Bounded fault fixtures for verifier ownership: no Docker daemon is touched.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1098-verifier-fixture.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

fake="$tmp/fake"
mkdir "$fake"
cat >"$fake/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if test "$1" = ps || test "$1" = volume || test "$1" = network; then
  test -z "${FAKE_DOCKER_PROOF:-}" || : >"$FAKE_DOCKER_PROOF"
  test "${FAKE_INVENTORY_FAIL:-0}" = 0 || exit 71
  exit 0
fi
if test "$1" = compose; then
  shift
  while test "$#" -gt 0 && test "$1" != up && test "$1" != down; do shift; done
  if test "$1" = up; then exit 72; fi
  if test "$1" = down; then : >"$FAKE_DOWN_PROOF"; exit 0; fi
fi
exit 73
EOF
chmod +x "$fake/docker"

run_partial_up() {
  local proof="$tmp/partial-down" log="$tmp/partial.log" outcome="$tmp/partial.exit"
  if PATH="$fake:$PATH" FAKE_DOWN_PROOF="$proof" CLAWRIUM_GUI_VERIFY_RUN_ID=fixture-partial CLAWRIUM_GUI_VERIFY_LOG="$log" CLAWRIUM_GUI_VERIFY_EXIT="$outcome" "$root/scripts/verify-gui-integration.sh"; then
    echo 'partial-up fixture unexpectedly passed' >&2; return 1
  fi
  test -f "$proof" && test "$(cat "$outcome")" != 0
}

run_inventory_failure() {
  local proof="$tmp/inventory-down" log="$tmp/inventory.log" outcome="$tmp/inventory.exit"
  if PATH="$fake:$PATH" FAKE_INVENTORY_FAIL=1 FAKE_DOWN_PROOF="$proof" CLAWRIUM_GUI_VERIFY_RUN_ID=fixture-inventory CLAWRIUM_GUI_VERIFY_LOG="$log" CLAWRIUM_GUI_VERIFY_EXIT="$outcome" "$root/scripts/verify-gui-integration.sh"; then
    echo 'inventory-failure fixture unexpectedly passed' >&2; return 1
  fi
  test ! -e "$proof" && test "$(cat "$outcome")" != 0
}

run_existing_evidence_collision() {
  local log="$tmp/collision.log" outcome="$tmp/collision.exit" docker_proof="$tmp/collision-docker"
  printf 'prior-log-bytes\n' >"$log"
  printf 'prior-exit-bytes\n' >"$outcome"
  if PATH="$fake:$PATH" FAKE_DOCKER_PROOF="$docker_proof" CLAWRIUM_GUI_VERIFY_RUN_ID=fixture-evidence CLAWRIUM_GUI_VERIFY_LOG="$log" CLAWRIUM_GUI_VERIFY_EXIT="$outcome" "$root/scripts/verify-gui-integration.sh"; then
    echo 'evidence-collision fixture unexpectedly passed' >&2; return 1
  fi
  test "$(cat "$log")" = 'prior-log-bytes' && test "$(cat "$outcome")" = 'prior-exit-bytes' && test ! -e "$docker_proof"
}

run_existing_exit_collision() {
  local log="$tmp/exit-only.log" outcome="$tmp/exit-only.exit" docker_proof="$tmp/exit-only-docker"
  printf 'prior-exit-only-bytes\n' >"$outcome"
  if PATH="$fake:$PATH" FAKE_DOCKER_PROOF="$docker_proof" CLAWRIUM_GUI_VERIFY_RUN_ID=fixture-exit-only CLAWRIUM_GUI_VERIFY_LOG="$log" CLAWRIUM_GUI_VERIFY_EXIT="$outcome" "$root/scripts/verify-gui-integration.sh"; then
    echo 'exit-collision fixture unexpectedly passed' >&2; return 1
  fi
  test ! -e "$log" && test "$(cat "$outcome")" = 'prior-exit-only-bytes' && test ! -e "$docker_proof"
}

run_existing_marker_collision() {
  local log="$tmp/marker.log" outcome="$tmp/marker.exit" docker_proof="$tmp/marker-docker"
  local marker="${TMPDIR:-/tmp}/clawrium1098gui-fixture-marker.owner"
  printf 'prior-marker-bytes\n' >"$marker"
  if PATH="$fake:$PATH" FAKE_DOCKER_PROOF="$docker_proof" CLAWRIUM_GUI_VERIFY_RUN_ID=fixture-marker CLAWRIUM_GUI_VERIFY_LOG="$log" CLAWRIUM_GUI_VERIFY_EXIT="$outcome" "$root/scripts/verify-gui-integration.sh"; then
    echo 'marker-collision fixture unexpectedly passed' >&2; rm -f "$marker"; return 1
  fi
  test "$(cat "$marker")" = 'prior-marker-bytes' && test ! -e "$docker_proof"
  rm -f "$marker"
}

run_partial_up
run_inventory_failure
run_existing_evidence_collision
run_existing_exit_collision
run_existing_marker_collision
echo 'verify-gui-integration ownership fixtures: partial up cleans; inventory and collision failures preserve prior artifacts and refuse mutation'
