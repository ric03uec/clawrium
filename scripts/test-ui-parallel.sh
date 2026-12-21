#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
"$root/scripts/run-test-tier.sh" ui "$root/scripts/verify-host-operations.sh" browser & fixture=$!
(
  "$root/scripts/run-test-tier.sh" ui npm run lint
  "$root/scripts/run-test-tier.sh" ui npm run test
  "$root/scripts/run-test-tier.sh" ui npm run build
) & frontend=$!
if wait "$fixture"; then
  fixture_status=0
else
  fixture_status=$?
fi
if wait "$frontend"; then
  frontend_status=0
else
  frontend_status=$?
fi
test "$fixture_status" -eq 0 && test "$frontend_status" -eq 0
