#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
"$root/scripts/run-test-tier.sh" api "$root/scripts/verify-host-operations.sh" & hosts=$!
(
  "$root/scripts/run-test-tier.sh" api "$root/scripts/test-verify-https-ownership.sh"
  "$root/scripts/run-test-tier.sh" api "$root/scripts/test-https-entrypoint.sh"
  "$root/scripts/run-test-tier.sh" api "$root/scripts/verify-https.sh"
) & https=$!
if wait "$hosts"; then
  hosts_status=0
else
  hosts_status=$?
fi
if wait "$https"; then
  https_status=0
else
  https_status=$?
fi
test "$hosts_status" -eq 0 && test "$https_status" -eq 0
