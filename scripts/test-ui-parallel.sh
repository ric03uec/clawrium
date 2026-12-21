#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
"$root/scripts/run-test-tier.sh" ui "$root/scripts/verify-host-operations.sh" browser & fixture=$!
(
  "$root/scripts/run-test-tier.sh" ui npm run lint
  "$root/scripts/run-test-tier.sh" ui npm run test
  "$root/scripts/run-test-tier.sh" ui npm run build
  # These need the generated export, but not the long-lived host fixture.
  # Keep them on the frontend branch so their results overlap its tail.
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-docker-context.sh
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-verify-gui-integration.sh
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-browser-export.sh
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
