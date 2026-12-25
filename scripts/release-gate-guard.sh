#!/usr/bin/env bash
# Return the commit to test and publish. A retry selects an existing annotated
# release tag from reviewed main; it cannot create a tag or substitute a branch.
set -euo pipefail
main_ref=${CLAWRIUM_RELEASE_MAIN_REF:-origin/main}
case "${GITHUB_EVENT_NAME:?}" in
  push)
    test "${GITHUB_REF_TYPE:?}" = tag
    tag=${GITHUB_REF_NAME:?}
    expected=${GITHUB_SHA:?}
    ;;
  workflow_dispatch)
    test "${GITHUB_REF_TYPE:?}" = branch
    test "${GITHUB_REF_NAME:?}" = main
    git merge-base --is-ancestor "${GITHUB_SHA:?}" "$main_ref"
    tag=${RETRY_TAG:?}
    expected=${RETRY_SHA:?}
    ;;
  *) exit 1 ;;
esac
test "$tag" = v26.12.6
[[ "$expected" =~ ^[[:xdigit:]]{40}$ ]]
# actions/checkout writes a pushed tag as its commit, so read the tag object again.
git fetch --quiet --force origin "refs/tags/$tag:refs/tags/$tag"
git show-ref --verify --quiet "refs/tags/$tag"
test "$(git cat-file -t "refs/tags/$tag")" = tag
source_sha=$(git rev-parse --verify "refs/tags/$tag^{commit}")
test "$source_sha" = "$expected"
git merge-base --is-ancestor "$source_sha" "$main_ref"
printf '%s\n' "$source_sha"
