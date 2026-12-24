#!/usr/bin/env bash
# Execute the same release guard used by CI against isolated, temporary history.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1099-release-guard.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
release_version=26.12.5
git -C "$tmp" init -q -b main
git -C "$tmp" config user.email release-guard@example.invalid
git -C "$tmp" config user.name release-guard
printf 'main\n' >"$tmp/source"
git -C "$tmp" add source
git -C "$tmp" commit -qm main
main_sha=$(git -C "$tmp" rev-parse HEAD)
git -C "$tmp" checkout -qb side
printf 'side\n' >"$tmp/source"
git -C "$tmp" commit -qam side
side_sha=$(git -C "$tmp" rev-parse HEAD)
git -C "$tmp" tag -a "v$release_version" "$main_sha" -m fixture
# The guard reads the tag from origin, so each tag change is published there.
git init -q --bare "$tmp/origin.git"
git -C "$tmp" remote add origin "$tmp/origin.git"
publish_tag() { git -C "$tmp" push -qf origin "refs/tags/v$release_version"; }
flatten_local_tag() { git -C "$tmp" update-ref "refs/tags/v$release_version" "$main_sha"; }
publish_tag
run_guard() {
  local ref_type=$1 ref_name=$2 sha=$3
  (cd "$tmp" && GITHUB_EVENT_NAME=push GITHUB_REF_TYPE="$ref_type" GITHUB_REF_NAME="$ref_name" GITHUB_SHA="$sha" CLAWRIUM_RELEASE_MAIN_REF=main "$root/scripts/release-gate-guard.sh")
}
run_guard tag "v$release_version" "$main_sha"
if run_guard branch "v$release_version" "$main_sha"; then echo 'branch ref was accepted' >&2; exit 1; fi
if run_guard tag v26.12.1 "$main_sha"; then echo 'wrong release version was accepted' >&2; exit 1; fi
if run_guard tag "v$release_version" "$side_sha"; then echo 'non-main commit was accepted' >&2; exit 1; fi
run_retry() {
  local branch=$1 tag=$2 expected=$3 workflow_sha=$4
  (cd "$tmp" && GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF_TYPE=branch GITHUB_REF_NAME="$branch" GITHUB_SHA="$workflow_sha" RETRY_TAG="$tag" RETRY_SHA="$expected" CLAWRIUM_RELEASE_MAIN_REF=main "$root/scripts/release-gate-guard.sh")
}
test "$(run_retry main "v$release_version" "$main_sha" "$main_sha")" = "$main_sha"
# actions/checkout leaves a pushed tag as a plain commit; origin keeps the tag object.
flatten_local_tag
test "$(run_guard tag "v$release_version" "$main_sha")" = "$main_sha" ||
  { echo "push with a flattened local tag was refused" >&2; exit 1; }
flatten_local_tag
test "$(run_retry main "v$release_version" "$main_sha" "$main_sha")" = "$main_sha" ||
  { echo "retry with a flattened local tag was refused" >&2; exit 1; }
if run_retry side "v$release_version" "$main_sha" "$side_sha"; then echo 'retry from side branch accepted' >&2; exit 1; fi
if run_retry main "v$release_version" "$side_sha" "$main_sha"; then echo 'retry SHA mismatch accepted' >&2; exit 1; fi
if run_retry main v26.12.1 "$main_sha" "$main_sha"; then echo 'retry of different tag accepted' >&2; exit 1; fi
if run_retry main "v$release_version" "$main_sha" "$side_sha"; then echo 'unreviewed retry workflow accepted' >&2; exit 1; fi
git -C "$tmp" tag -d "v$release_version" >/dev/null
git -C "$tmp" push -q origin ":refs/tags/v$release_version"
if run_retry main "v$release_version" "$main_sha" "$main_sha"; then echo 'retry without existing tag accepted' >&2; exit 1; fi
git -C "$tmp" tag "v$release_version" "$main_sha"
publish_tag
if run_retry main "v$release_version" "$main_sha" "$main_sha"; then echo 'lightweight retry tag accepted' >&2; exit 1; fi
# A lightweight tag on origin is refused even when the local one is annotated.
git -C "$tmp" tag -a -f "v$release_version" "$main_sha" -m local-only >/dev/null
if run_guard tag "v$release_version" "$main_sha"; then echo 'lightweight tag on origin accepted' >&2; exit 1; fi
git -C "$tmp" tag -a -f "v$release_version" "$side_sha" -m side-fixture >/dev/null
publish_tag
if run_guard tag "v$release_version" "$side_sha"; then echo 'tag outside main accepted' >&2; exit 1; fi
# This is structural review of GitHub scheduling, not a local simulation.
workflow="$root/.github/workflows/release.yml"
grep -Fq 'ref: ${{ needs.gate.outputs.sha }}' "$workflow"
grep -Fq 'gh release create "$RELEASE_TAG" dist/*' "$workflow"
grep -Fq -- '--verify-tag' "$workflow"
grep -Fq 'make NPM_CI=: test-unit test-api test-cli' "$workflow"
grep -Fq 'make NPM_CI=: test-ui-frontend test-ui-hosts-initialize test-ui-hosts-update test-ui-hosts-delete test-ui-hosts-other' "$workflow"
grep -Fq 'make NPM_CI=: test-release' "$workflow"

grep -Fq 'needs: gate' "$root/.github/workflows/release.yml"
if grep -A3 '^  publish:' "$root/.github/workflows/release.yml" | grep -Eq 'always\(|continue-on-error'; then
  echo 'publish dependency override found' >&2; exit 1
fi
grep -Fq "ARG CLAWRIUM_VERSION=$release_version" "$root/Dockerfile"
grep -Fq "CLAWRIUM_VERSION: \${CLAWRIUM_VERSION:-$release_version}" "$root/build/docker-compose.yml"
grep -Fq "CLAWRIUM_VERSION:-$release_version" "$root/build/docker-compose.install.yml"
grep -Fq -- '- clawrium-key:/var/lib/clawrium/key' "$root/build/docker-compose.install.yml"
grep -Fq -- '- clawrium-hosts:/var/lib/clawrium/hosts' "$root/build/docker-compose.install.yml"
grep -Fq '  clawrium-hosts:' "$root/build/docker-compose.install.yml"
grep -Fq "var Release = \"$release_version\"" "$root/backend/system/version/version.go"
grep -Fq "?? \"$release_version\"" "$root/src/lib/release.ts"
grep -Fq "test \"\$version\" = \"$release_version\"" "$root/.github/workflows/release.yml"
schema=$(sed -n 's/^var schemaVersion = "\([0-9]*\)".*/\1/p' "$root/backend/kernel/cmd/clawrium-server/main.go")
test -n "$schema"
grep -Fqx "ARG KERNEL_SCHEMA_VERSION=$schema" "$root/Dockerfile"
# The schema belongs to the source. An operator's build/.env must not select it.
if grep -q KERNEL_SCHEMA_VERSION "$root/build/docker-compose.yml" "$root/build/.env.example"; then
  echo 'schema version must not be configurable through Compose' >&2; exit 1
fi
install_root="$tmp/source-free"
mkdir -p "$install_root/build" "$install_root/deploy/https"
cp "$root/build/docker-compose.install.yml" "$root/build/docker-compose.https.yml" "$root/build/docker-compose.https.internal.yml" "$root/build/docker-compose.https.supplied.yml" "$install_root/build/"
cp "$root/deploy/https/Caddyfile.managed" "$root/deploy/https/Caddyfile.internal" "$root/deploy/https/Caddyfile.supplied" "$root/deploy/https/validate-and-run.sh" "$install_root/deploy/https/"
for overlay in "$install_root"/build/docker-compose.https*.yml; do
  while IFS= read -r input; do test -f "$(dirname "$overlay")/$input"; done < <(sed -n 's|^[[:space:]]*- \(\.\./deploy/https/[^:]*\):.*|\1|p' "$overlay")
done
grep -Fq "v$release_version/build/docker-compose.install.yml" "$root/docs/release.md"
grep -Fq -- "-f build/docker-compose.install.yml -f build/docker-compose.https.yml" "$root/docs/release.md"
grep -Fq 'rm -s -f server' "$root/scripts/verify-release-artifacts.sh"
grep -Fq 'persisted controller host identities' "$root/scripts/verify-release-artifacts.sh"
echo 'release guard fixtures: valid main tag accepted; branch, wrong-version, and non-main refs rejected; active client/server/Compose/schema pins, host-identity persistence, and source-free overlay layout reviewed'
