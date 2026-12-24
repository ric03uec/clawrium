#!/usr/bin/env bash
# Print a stable per-step duration and warn when it passes the CI tier budget.
# Only the command's own result fails the step. Commands are passed as argv, so
# no test input is evaluated as shell source.
set -euo pipefail

tier=${1:?tier required}
shift
start=$(date +%s)
set +e
"$@"
result=$?
set -e
elapsed=$(( $(date +%s) - start ))
budget=${CLAWRIUM_TEST_STEP_BUDGET_SECONDS:-180}
printf 'TEST_DURATION tier=%s step=%q seconds=%s budget=%s\n' "$tier" "$1" "$elapsed" "$budget"
if (( elapsed > budget )); then
  printf 'WARNING: TEST_BUDGET_EXCEEDED tier=%s step=%q seconds=%s budget=%s (not a failure)\n' "$tier" "$1" "$elapsed" "$budget" >&2
fi
exit "$result"
