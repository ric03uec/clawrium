#!/usr/bin/env bash
# Trusted-release identity guard shared by the hosted workflow and its bounded
# local history fixtures. It intentionally performs no publication.
set -euo pipefail
: "${GITHUB_REF_TYPE:?GITHUB_REF_TYPE is required}"
: "${GITHUB_REF_NAME:?GITHUB_REF_NAME is required}"
: "${GITHUB_SHA:?GITHUB_SHA is required}"
main_ref=${CLAWRIUM_RELEASE_MAIN_REF:-origin/main}
test "$GITHUB_REF_TYPE" = tag
case "$GITHUB_REF_NAME" in v[0-9][0-9].[0-9][0-9].[0-9]) ;; *) exit 1;; esac
test "${GITHUB_REF_NAME#v}" = "26.12.2"
git merge-base --is-ancestor "$GITHUB_SHA" "$main_ref"
