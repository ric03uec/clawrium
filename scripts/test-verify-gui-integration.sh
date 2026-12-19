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

run_partial_up
run_inventory_failure
echo 'verify-gui-integration ownership fixtures: partial up cleans; inventory failure refuses mutation'
