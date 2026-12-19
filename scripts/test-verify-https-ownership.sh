#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fake="$tmp/bin"; mkdir "$fake"
cat >"$fake/docker" <<'EOF'
#!/bin/sh
case "$1" in ps|volume|network) exit "${FAKE_INVENTORY_EXIT:-0}";; *) exit "${FAKE_DOCKER_EXIT:-0}";; esac
EOF
cat >"$fake/ss" <<'EOF'
#!/bin/sh
test "${FAKE_SS_EXIT:-0}" = 0 || exit "$FAKE_SS_EXIT"
exit 0
EOF
chmod +x "$fake/docker" "$fake/ss"
run_id=fixture-$RANDOM; base="$tmp/$run_id"; mkdir "$base.lease"; printf winner >"$base.owner"; printf log >"$root/docs/evidence/1100-https-$run_id.log"; printf exit >"$root/docs/evidence/1100-https-$run_id.exit"
set +e; PATH="$fake:$PATH" TMPDIR="$tmp" CLAWRIUM_HTTPS_VERIFY_RUN_ID="$run_id" "$root/scripts/verify-https.sh"; code=$?; set -e
test "$code" -ne 0; test "$(cat "$base.owner")" = winner; test "$(cat "$root/docs/evidence/1100-https-$run_id.log")" = log; test "$(cat "$root/docs/evidence/1100-https-$run_id.exit")" = exit
rm -rf "$base.lease" "$base.owner" "$root/docs/evidence/1100-https-$run_id.log" "$root/docs/evidence/1100-https-$run_id.exit"
run_id=inventory-$RANDOM; set +e; PATH="$fake:$PATH" TMPDIR="$tmp" CLAWRIUM_HTTPS_VERIFY_RUN_ID="$run_id" FAKE_INVENTORY_EXIT=7 "$root/scripts/verify-https.sh"; code=$?; set -e
test "$code" -ne 0; test -f "$root/docs/evidence/1100-https-$run_id.exit"; test ! -e "$tmp/$run_id.lease"; test ! -e "$tmp/$run_id.owner"
rm -f "$root/docs/evidence/1100-https-$run_id.log" "$root/docs/evidence/1100-https-$run_id.exit"
echo 'HTTPS verifier ownership fixtures passed'
