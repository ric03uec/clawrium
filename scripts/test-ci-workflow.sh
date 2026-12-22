#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
checker="$root/scripts/check-ci-suite-jobs.sh"
workflow="$root/.github/workflows/ci.yml"
full='{"jobs":[
 {"name":"test-unit","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-api","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-cli","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-ui-frontend","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-ui-hosts-initialize","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-ui-hosts-update","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-ui-hosts-delete","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-ui-hosts-other","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"},
 {"name":"test-ui","started_at":"2030-01-01T00:00:01Z","completed_at":"2030-01-01T00:00:02Z","conclusion":"success"}]}'
printf '%s' "$full" | "$checker" >/dev/null
if printf '%s' "$full" | jq 'del(.jobs[0])' | "$checker" >/dev/null 2>&1; then echo 'accepted missing test job' >&2; exit 1; fi
if printf '%s' "$full" | jq '.jobs += [{"name":"test-extra","started_at":"2030-01-01T00:00:00Z","completed_at":"2030-01-01T00:00:01Z","conclusion":"success"}]' | "$checker" >/dev/null 2>&1; then echo 'accepted extra test job' >&2; exit 1; fi
grep -Fq 'CLAWRIUM_UI_PART=all ./scripts/test-ui-parallel.sh' "$root/Makefile"
grep -Fq 'scripts/check-ci-suite-jobs.sh' "$workflow"
grep -A8 '^  suite-budget:' "$workflow" | grep -Fq 'actions/checkout@v4'
grep -Fq 'test-ui-frontend' "$workflow"
grep -Fq 'test-ui-hosts' "$workflow"
if ! grep -F -A8 'if ((${#host_groups[@]})); then' "$root/scripts/test-ui-parallel.sh" | grep -Fq 'image_failure=$?'; then
  echo 'verifier-image failure is not captured inside host guard' >&2; exit 1
fi
echo 'CI workflow contract: complete test-job set is fail-closed; full local UI target forces all shards'
