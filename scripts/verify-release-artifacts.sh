#!/usr/bin/env bash
# Build release-shaped artifacts and install from a source-free Compose copy.
# Every Docker resource is uniquely named and removed only after ownership is
# established, so this cannot disturb an operator's running stack.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=${CLAWRIUM_RELEASE_VERSION:-26.12.1}
run_id=${CLAWRIUM_RELEASE_VERIFY_RUN_ID:-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')}
case "$version" in [0-9][0-9].[0-9][0-9].[0-9]) ;; *) echo 'CLAWRIUM_RELEASE_VERSION must be YY.MM.PATCH' >&2; exit 2;; esac
case "$run_id" in *[!a-zA-Z0-9-]*|'') echo 'CLAWRIUM_RELEASE_VERIFY_RUN_ID must be alphanumeric or hyphenated' >&2; exit 2;; esac
project="clawrium1099release-$run_id"
image="clawrium1099-release-$run_id"
port=${CLAWRIUM_RELEASE_VERIFY_PORT:-18099}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1099-release.XXXXXX")
owned=0
image_owned=0

resources_exist() {
  local result
  result=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  result=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  result=$(docker network ls -q --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  return 1
}
cleanup() {
  local status=$?
  if test "$owned" = 1; then docker compose -p "$project" -f "$tmp/compose.yaml" down -v --remove-orphans >/dev/null || status=1; fi
  if resources_exist; then status=1; else test "$?" -eq 1 || status=1; fi
  if test "$image_owned" = 1; then docker image rm -f "$image:$version" >/dev/null || status=1; fi
  rm -rf "$tmp" || status=1
  trap - EXIT; exit "$status"
}
trap cleanup EXIT

if resources_exist; then echo "refusing pre-existing Compose project $project" >&2; exit 1; else test "$?" -eq 1 || { echo 'Docker inventory failed' >&2; exit 1; }; fi
if docker image inspect "$image:$version" >/dev/null 2>&1; then echo "refusing pre-existing image $image:$version" >&2; exit 1; fi
cd "$root"
mkdir -p "$tmp/bin"
for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do
  os=${target%/*}; arch=${target#*/}
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags="-s -w -X github.com/ric03uec/clawrium/backend/system/version.Release=$version" -o "$tmp/bin/clawctl-${os}-${arch}" ./backend/client/cmd/clawctl
done
(cd "$tmp/bin" && sha256sum clawctl-* > checksums.txt)
test "$("$tmp/bin/clawctl-linux-amd64" version)" = "$version"
(cd "$tmp/bin" && sha256sum -c checksums.txt >/dev/null)
docker build --build-arg "CLAWRIUM_VERSION=$version" -t "$image:$version" .
image_owned=1
docker image inspect "$image:$version" >/dev/null

# The copied directory intentionally contains only the install Compose input;
# no Docker build context or source tree is available to this command.
cp compose.install.yaml "$tmp/compose.yaml"
cat >"$tmp/.env" <<EOF
CLAWRIUM_IMAGE=$image
CLAWRIUM_VERSION=$version
CLAWRIUM_PORT=$port
CLAWRIUM_DB_PASSWORD=release-verification-only-password
CLAWRIUM_ADMIN_PASSWORD=release-verification-admin-password
EOF
owned=1
docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" up -d --wait
actual=$(curl -fsS "http://127.0.0.1:$port/healthz" | jq -r .version)
test "$actual" = "$version"
echo "PASS: image, four CGO-disabled client artifacts, checksums, and source-free install Compose report $version"
