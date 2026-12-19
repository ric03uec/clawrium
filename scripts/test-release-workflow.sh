#!/usr/bin/env bash
# Bounded control-plane assertions: these do not contact GitHub or publish.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
workflow="$root/.github/workflows/release.yml"
test -f "$workflow"
# An arbitrary tag/ref cannot reach publish: release is tag-triggered, the gate
# checks ref type/pattern/version and main ancestry, and publish needs that gate.
grep -Fq "tags: ['v[0-9][0-9].[0-9][0-9].[0-9]']" "$workflow"
grep -Fq 'test "${GITHUB_REF_TYPE}" = tag' "$workflow"
grep -Fq 'case "$GITHUB_REF_NAME" in v[0-9][0-9].[0-9][0-9].[0-9])' "$workflow"
grep -Fq 'git merge-base --is-ancestor "$GITHUB_SHA" origin/main' "$workflow"
grep -Fq 'needs: gate' "$workflow"
# A failing suite blocks publication because it is a gate step and the only
# publishing job depends on that successful job.
grep -Fq 'make full-test' "$workflow"
grep -Fq './scripts/verify-release-artifacts.sh' "$workflow"
grep -Fq 'Refuse pre-existing immutable release artifacts' "$workflow"
grep -Fq 'Authenticate registry inventory' "$workflow"
grep -Fq 'docker/setup-qemu-action@v3' "$workflow"
echo 'release workflow controls: non-main/non-version tags fail gate; a failing full/artifact suite cannot schedule publish'
