#!/usr/bin/env bash
# Bounded ownership/failure fixtures; no Docker daemon or image is touched.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1099-artifact-fixture.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
fake="$tmp/fake"; mkdir "$fake"
cat >"$fake/go" <<'EOF'
#!/usr/bin/env bash
while test "$#" -gt 0; do if test "$1" = -o; then shift; printf '#!/bin/sh\necho 26.12.1\n' >"$1"; chmod +x "$1"; fi; shift || true; done
EOF
cat >"$fake/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "$1 ${2:-}" in
  "ps -aq"|"volume ls"|"network ls") test "${FAKE_INVENTORY_FAIL:-0}" = 0 || exit 71; test "${FAKE_PROJECT_EXISTS:-0}" = 0 || { test "$1" = ps && printf 'prior\n'; }; exit 0 ;;
  "image ls") test "${FAKE_IMAGE_INVENTORY_FAIL:-0}" = 0 || exit 72; test "${FAKE_IMAGE_EXISTS:-0}" = 0 && test ! -f "$FAKE_TOKEN_FILE" || printf 'clawrium1099-release-fixture-image:26.12.1\n'; exit 0 ;;
  "image inspect") test "${FAKE_IMAGE_INSPECT_FAIL:-0}" = 0 || exit 75; cat "$FAKE_TOKEN_FILE" 2>/dev/null || exit 1; exit 0 ;;
  "image rm") : >"$FAKE_IMAGE_REMOVE"; rm -f "$FAKE_TOKEN_FILE"; exit 0 ;;
  build\ *) for x in "$@"; do case "$x" in org.clawrium.release-verifier=*) printf '%s' "${x#*=}" >"$FAKE_TOKEN_FILE";; esac; done; exit 0 ;;
  compose\ *)
    for x in "$@"; do test "$x" != up && test "$x" != down || { test "$x" = up && exit "${FAKE_UP_EXIT:-73}"; : >"$FAKE_DOWN_PROOF"; exit "${FAKE_DOWN_EXIT:-0}"; }; done
    ;;
esac
exit 74
EOF
chmod +x "$fake/go" "$fake/docker"
invoke() { local id=$1; shift; export CLAWRIUM_RELEASE_VERIFY_RUN_ID="$id" CLAWRIUM_RELEASE_VERIFY_LOG="$tmp/$id.log" CLAWRIUM_RELEASE_VERIFY_EXIT="$tmp/$id.exit" PATH="$fake:$PATH" FAKE_TOKEN_FILE="$tmp/$id.token" FAKE_IMAGE_REMOVE="$tmp/$id.image-remove"; "$@" "$root/scripts/verify-release-artifacts.sh"; }
partial_up() { local id=fixture-partial; if invoke "$id" env FAKE_DOWN_PROOF="$tmp/down" FAKE_UP_EXIT=73; then return 1; fi; test -f "$tmp/down" && test "$(cat "$tmp/$id.exit")" != 0; }
inventory_failure() { local id=fixture-inventory; if invoke "$id" env FAKE_INVENTORY_FAIL=1; then return 1; fi; test "$(cat "$tmp/$id.exit")" != 0; }
existing_project() { local id=fixture-project; if invoke "$id" env FAKE_PROJECT_EXISTS=1; then return 1; fi; test ! -e "$tmp/$id.image-remove"; }
existing_image() { local id=fixture-image; if invoke "$id" env FAKE_IMAGE_EXISTS=1; then return 1; fi; test ! -e "$tmp/$id.image-remove"; }
marker_collision() { local id=fixture-marker; local marker="${TMPDIR:-/tmp}/clawrium1099release-$id.owner"; printf 'prior-marker\n' >"$marker"; if invoke "$id" env; then rm -f "$marker"; return 1; fi; test "$(cat "$marker")" = prior-marker; rm -f "$marker"; }
cleanup_inventory_failure() { local id=fixture-cleanup-inventory; if invoke "$id" env FAKE_IMAGE_INSPECT_FAIL=1; then return 1; fi; test "$(cat "$tmp/$id.exit")" != 0 && test ! -e "$tmp/$id.image-remove"; }
partial_up
inventory_failure
existing_project
existing_image
marker_collision
cleanup_inventory_failure
echo 'release-artifact ownership fixtures: collisions and inventory failures preserve prior resources; partial startup requests owned teardown'
