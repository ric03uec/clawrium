#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
"$root/scripts/run-test-tier.sh" ui "$root/scripts/verify-host-operations.sh" browser & fixture=$!
(
  "$root/scripts/run-test-tier.sh" ui npm run lint
  "$root/scripts/run-test-tier.sh" ui npm run test
  "$root/scripts/run-test-tier.sh" ui npm run build
) & frontend=$!
set +e
wait "$fixture"; a=$?
wait "$frontend"; b=$?
set -e
test "$a" -eq 0 && test "$b" -eq 0
