#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
workflow="$root/.github/workflows/ci.yml"
grep -Fq 'CLAWRIUM_UI_PART=all ./scripts/test-ui-parallel.sh' "$root/Makefile"
grep -Fq 'test-ui-frontend' "$workflow"
grep -Fq 'test-ui-hosts' "$workflow"
if ! grep -F -A8 'if ((${#host_groups[@]})); then' "$root/scripts/test-ui-parallel.sh" | grep -Fq 'image_failure=$?'; then
  echo 'verifier-image failure is not captured inside host guard' >&2; exit 1
fi
echo 'CI workflow contract: UI shards are hosted; full local UI target forces all shards'
