#!/usr/bin/env bash
# Validate the complete CI test-job set before suite-budget measures it.
set -euo pipefail

expected='["test-api","test-cli","test-ui","test-ui-frontend","test-ui-hosts-delete","test-ui-hosts-initialize","test-ui-hosts-other","test-ui-hosts-update","test-unit"]'
jobs=$(jq '[.jobs[] | select(.name | startswith("test-")) | {name, started_at, completed_at, conclusion}]')
test "$(jq -r '[.[].name] | sort' <<<"$jobs")" = "$(jq -r 'sort' <<<"$expected")"
jq -e 'all(.[]; .conclusion == "success" and .started_at != null and .completed_at != null)' <<<"$jobs" >/dev/null
printf '%s\n' "$jobs"
