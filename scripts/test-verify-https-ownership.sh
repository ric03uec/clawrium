#!/usr/bin/env bash
# Exercises the real verifier through fake Docker/ss commands. These are
# control-flow tests: every assertion observes files, exit codes, or calls.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd); tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fake="$tmp/bin"; mkdir "$fake"; calls="$tmp/calls"
cat >"$fake/docker" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_CALLS"
if [ "$1" = compose ]; then
  case " $* " in *' up '*) exit "${FAKE_UP_EXIT:-0}";; *' down '*) exit "${FAKE_DOWN_EXIT:-0}";; esac
fi
n=0; [ -f "$FAKE_INVENTORY_COUNT_FILE" ] && n=$(cat "$FAKE_INVENTORY_COUNT_FILE"); n=$((n+1)); echo "$n" >"$FAKE_INVENTORY_COUNT_FILE"
[ "${FAKE_INVENTORY_FAIL_AT:-0}" = "$n" ] && exit 7
exit 0
EOF
cat >"$fake/ss" <<'EOF'
#!/bin/sh
test "${FAKE_SS_EXIT:-0}" = 0 || exit "$FAKE_SS_EXIT"
exit 0
EOF
chmod +x "$fake/docker" "$fake/ss"
run() { rm -f "$tmp/inventory-count"; PATH="$fake:$PATH" TMPDIR="$tmp" FAKE_CALLS="$calls" FAKE_INVENTORY_COUNT_FILE="$tmp/inventory-count" CLAWRIUM_HTTPS_VERIFY_RUN_ID="$1" "${@:2}" "$root/scripts/verify-https.sh"; }
artifact() { printf '%s/1100-https-%s.%s' "$root/docs/evidence" "$1" "$2"; }
must_fail() { set +e; "$@"; code=$?; set -e; test "$code" -ne 0; }

# Exact-path lease collision: no Docker call and winner evidence untouched.
id="lease-$RANDOM"; base="$tmp/clawrium1100-$id"; mkdir "$base.lease"; printf winner >"$base.owner"; printf log >"$(artifact "$id" log)"; printf exit >"$(artifact "$id" exit)"
must_fail run "$id" env; test "$(cat "$base.owner")" = winner; test "$(cat "$(artifact "$id" log)")" = log; test "$(cat "$(artifact "$id" exit)")" = exit; test ! -s "$calls"
rm -rf "$base.lease" "$base.owner" "$(artifact "$id" log)" "$(artifact "$id" exit)"

# Marker and each artifact collision is independent; symlinks are collisions.
for kind in marker log exit symlink; do
  id="$kind-$RANDOM"; base="$tmp/clawrium1100-$id"; target="$tmp/target-$id"; : >"$target"
  case "$kind" in marker) printf winner >"$base.owner";; log) printf winner >"$(artifact "$id" log)";; exit) printf winner >"$(artifact "$id" exit)";; symlink) ln -s "$target" "$base.owner";; esac
  : >"$calls"; must_fail run "$id" env; test ! -s "$calls"
  case "$kind" in marker|symlink) test -e "$base.owner" || test -L "$base.owner";; log) test "$(cat "$(artifact "$id" log)")" = winner;; exit) test "$(cat "$(artifact "$id" exit)")" = winner;; esac
  rm -rf "$base.lease" "$base.owner" "$(artifact "$id" log)" "$(artifact "$id" exit)"
done

# Host-listener and inventory errors happen before Compose mutation.
for mode in ss inventory; do
  id="$mode-$RANDOM"; : >"$calls"
  if [ "$mode" = ss ]; then must_fail run "$id" env FAKE_SS_EXIT=9; else must_fail run "$id" env FAKE_INVENTORY_FAIL_AT=1; fi
  ! grep -q 'compose .* up ' "$calls"; test ! -e "$tmp/clawrium1100-$id.lease"; test ! -e "$tmp/clawrium1100-$id.owner"; test -f "$(artifact "$id" exit)"; test "$(cat "$(artifact "$id" exit)")" -ne 0
  rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"
done

# compose up can create resources before failing: cleanup still calls down.
id="partial-$RANDOM"; : >"$calls"; must_fail run "$id" env FAKE_UP_EXIT=19; grep -q 'compose .* up ' "$calls"; grep -q 'compose .* down ' "$calls"; test "$(cat "$(artifact "$id" exit)")" -eq 19; rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"

# Source the guarded verifier and drive its real cleanup function.  This
# isolates cleanup precedence without faking acceptance runtime success.
cleanup_case() {
  local id=$1; shift
  : >"$calls"
  set +e
  PATH="$fake:$PATH" TMPDIR="$tmp" FAKE_CALLS="$calls" FAKE_INVENTORY_COUNT_FILE="$tmp/inventory-count" \
    CLAWRIUM_HTTPS_VERIFY_RUN_ID="$id" "$@" bash -c '
      source "$1/scripts/verify-https.sh"
      log="$1/docs/evidence/1100-https-$CLAWRIUM_HTTPS_VERIFY_RUN_ID.log"
      exit_file="$1/docs/evidence/1100-https-$CLAWRIUM_HTTPS_VERIFY_RUN_ID.exit"
      : >"$log"; : >"$exit_file"; exit_owned=1; compose_attempted=1
      project="clawrium1100-$CLAWRIUM_HTTPS_VERIFY_RUN_ID"; compose_files=()
      lease="$TMPDIR/$project.lease"; mkdir "$lease"; lease_owned=1
      true; cleanup
    ' _ "$root"
  code=$?
  set -e
  printf '%s' "$code"
}

id="cleanup-ok-$RANDOM"; rm -f "$tmp/inventory-count"; test "$(cleanup_case "$id" env)" -eq 0; test "$(cat "$(artifact "$id" exit)")" -eq 0; grep -q 'compose .* down ' "$calls"; rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"
id="cleanup-down-$RANDOM"; rm -f "$tmp/inventory-count"; test "$(cleanup_case "$id" env FAKE_DOWN_EXIT=23)" -ne 0; test "$(cat "$(artifact "$id" exit)")" -ne 0; rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"
id="cleanup-inventory-$RANDOM"; rm -f "$tmp/inventory-count"; test "$(cleanup_case "$id" env FAKE_INVENTORY_FAIL_AT=2)" -ne 0; test "$(cat "$(artifact "$id" exit)")" -ne 0; rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"
echo 'HTTPS verifier ownership fixtures passed'
