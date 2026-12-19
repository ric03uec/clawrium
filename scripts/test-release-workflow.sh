#!/usr/bin/env bash
# Execute the same release guard used by CI against isolated, temporary history.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1099-release-guard.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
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
run_guard() {
  local ref_type=$1 ref_name=$2 sha=$3
  (cd "$tmp" && GITHUB_REF_TYPE="$ref_type" GITHUB_REF_NAME="$ref_name" GITHUB_SHA="$sha" CLAWRIUM_RELEASE_MAIN_REF=main "$root/scripts/release-gate-guard.sh")
}
run_guard tag v26.12.2 "$main_sha"
if run_guard branch v26.12.2 "$main_sha"; then echo 'branch ref was accepted' >&2; exit 1; fi
if run_guard tag v26.12.1 "$main_sha"; then echo 'wrong release version was accepted' >&2; exit 1; fi
if run_guard tag v26.12.2 "$side_sha"; then echo 'non-main commit was accepted' >&2; exit 1; fi
# This is structural review of GitHub scheduling, not a local simulation.
grep -Fq 'needs: gate' "$root/.github/workflows/release.yml"
if grep -A3 '^  publish:' "$root/.github/workflows/release.yml" | grep -Eq 'always\(|continue-on-error'; then
  echo 'publish dependency override found' >&2; exit 1
fi
echo 'release guard fixtures: valid main tag accepted; branch, wrong-version, and non-main refs rejected; publish dependency structurally reviewed'
