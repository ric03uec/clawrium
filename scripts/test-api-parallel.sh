#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
"$root/scripts/run-test-tier.sh" api "$root/scripts/verify-host-operations.sh" & hosts=$!
(
  "$root/scripts/run-test-tier.sh" api "$root/scripts/test-verify-https-ownership.sh"
  "$root/scripts/run-test-tier.sh" api "$root/scripts/test-https-entrypoint.sh"
  "$root/scripts/run-test-tier.sh" api "$root/scripts/verify-https.sh"
) & https=$!
set +e
wait "$hosts"; a=$?
wait "$https"; b=$?
set -e
test "$a" -eq 0 && test "$b" -eq 0
