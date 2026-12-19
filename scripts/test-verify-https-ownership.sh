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
# A teardown failure and a post-cleanup inventory failure override an otherwise
# successful test path and are recorded as nonzero, distinct from absence.
id="down-$RANDOM"; : >"$calls"; must_fail run "$id" env CLAWRIUM_HTTPS_VERIFY_TEST_STOP_AFTER_UP=1 FAKE_DOWN_EXIT=23; grep -q 'compose .* down ' "$calls"; test "$(cat "$(artifact "$id" exit)")" -ne 0; rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"
id="cleanup-inventory-$RANDOM"; : >"$calls"; must_fail run "$id" env CLAWRIUM_HTTPS_VERIFY_TEST_STOP_AFTER_UP=1 FAKE_INVENTORY_FAIL_AT=4; grep -q 'compose .* down ' "$calls"; test "$(cat "$(artifact "$id" exit)")" -ne 0; rm -f "$(artifact "$id" log)" "$(artifact "$id" exit)"
echo 'HTTPS verifier ownership fixtures passed'
