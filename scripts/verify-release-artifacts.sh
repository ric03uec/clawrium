#!/usr/bin/env bash
# Build release-shaped artifacts and install them from a source-free Compose
# copy. Names are not ownership: an exclusive lease and token label prove that
# cleanup can affect only resources made by this invocation.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=${CLAWRIUM_RELEASE_VERSION:-26.12.4}
run_id=${CLAWRIUM_RELEASE_VERIFY_RUN_ID:-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')}
case "$version" in [0-9][0-9].[0-9][0-9].[0-9]) ;; *) echo 'CLAWRIUM_RELEASE_VERSION must be YY.MM.PATCH' >&2; exit 2;; esac
case "$run_id" in *[!a-zA-Z0-9-]*|'') echo 'CLAWRIUM_RELEASE_VERIFY_RUN_ID must be alphanumeric or hyphenated' >&2; exit 2;; esac
project="clawrium1099release-$run_id"
image="clawrium1099-release-$run_id"
image_ref="$image:$version"
port=${CLAWRIUM_RELEASE_VERIFY_PORT:-18099}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1099-release.XXXXXX")
source_short=$(git -C "$root" rev-parse --short HEAD)
log=${CLAWRIUM_RELEASE_VERIFY_LOG:-$root/docs/evidence/1099-artifacts-${source_short}-${run_id}.log}
exit_file=${CLAWRIUM_RELEASE_VERIFY_EXIT:-$root/docs/evidence/1099-artifacts-${source_short}-${run_id}.exit}
lease_dir="${TMPDIR:-/tmp}/${project}.lease"
ownership_sentinel="${TMPDIR:-/tmp}/${project}.owner"
owned=0; lease_acquired=0; log_owned=0; exit_owned=0; lease_token=

project_resources_exist() {
  local result
  result=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  result=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  result=$(docker network ls -q --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  return 1
}
assert_no_project_resources() {
  local inventory_status
  if project_resources_exist; then inventory_status=0; else inventory_status=$?; fi
  case "$inventory_status" in
    1) return 0 ;;
    0) echo "Compose resources remain for $project" >&2 ;;
    *) echo "failed to inventory Compose resources for $project" >&2 ;;
  esac
  return 1
}
# Do not use image inspect to decide absence: daemon or permission failures are
# not proof that a tag is free.
image_exists() {
  local inventory
  inventory=$(docker image ls --format '{{.Repository}}:{{.Tag}}') || return 2
  printf '%s\n' "$inventory" | grep -Fqx -- "$image_ref"
}
image_is_ours() {
  test -n "$lease_token" || return 1
  test "$(docker image inspect --format '{{ index .Config.Labels "org.clawrium.release-verifier" }}' "$image_ref" 2>/dev/null)" = "$lease_token"
}
remove_owned_image() {
  local image_status label
  if image_exists; then image_status=0; else image_status=$?; fi
  case "$image_status" in
    1) return 0 ;; # no image was produced
    2) echo "failed to inventory image during cleanup: $image_ref" >&2; return 2 ;;
  esac
  if ! label=$(docker image inspect --format '{{ index .Config.Labels "org.clawrium.release-verifier" }}' "$image_ref"); then
    echo "failed to inspect image ownership during cleanup: $image_ref" >&2; return 2
  fi
  if test "$label" != "$lease_token"; then
    echo "refusing to remove image without verifier ownership label: $image_ref" >&2; return 1
  fi
  docker image rm "$image_ref" >/dev/null || return 2
  if image_exists; then echo "image remains after cleanup: $image_ref" >&2; return 2; else image_status=$?; fi
  test "$image_status" -eq 1 || { echo "failed to inventory image after cleanup: $image_ref" >&2; return 2; }
}
cleanup() {
  local status=$?
  if test "$owned" = 1; then
    if ! test -f "$ownership_sentinel" || ! grep -qx "lease=$lease_token" "$ownership_sentinel"; then
      echo "refusing teardown without ownership sentinel for $project" >&2; status=1
    elif ! docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" down -v --remove-orphans; then
      status=1
    elif ! assert_no_project_resources; then
      status=1
    else
      echo 'PASS: cleanup proof confirmed owned containers, volumes, and networks are absent'
    fi
  fi
  # A failed build can leave a tag. Absence is fine; a mismatched label or an
  # inventory error is a failed cleanup, never silently treated as absence.
  remove_owned_image || status=1
  if test "$lease_acquired" = 1; then rm -f "$ownership_sentinel" && rmdir "$lease_dir" || status=1; fi
  rm -rf "$tmp" || status=1
  if test "$exit_owned" = 1; then printf '%s\n' "$status" >"$exit_file"
  elif test "$log_owned" = 1; then rm -f "$log" || status=1; fi
  trap - EXIT; exit "$status"
}
trap cleanup EXIT

if ! (set -o noclobber; : >"$log"); then echo 'refusing existing log evidence artifact' >&2; exit 1; fi
log_owned=1
if ! (set -o noclobber; : >"$exit_file"); then echo 'refusing existing exit evidence artifact' >&2; exit 1; fi
exit_owned=1
test ! -e "$lease_dir" && test ! -e "$ownership_sentinel" || { echo "refusing existing ownership marker for $project" >&2; exit 1; }
if ! mkdir "$lease_dir"; then echo "refusing unable to acquire ownership lease for $project" >&2; exit 1; fi
lease_acquired=1
lease_token=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
if ! (set -o noclobber; printf 'project=%s\nlease=%s\n' "$project" "$lease_token" >"$ownership_sentinel"); then echo "refusing existing ownership marker for $project" >&2; exit 1; fi
chmod 600 "$ownership_sentinel"
if project_resources_exist; then echo "refusing pre-existing Compose project $project" >&2; exit 1; else inventory_status=$?; test "$inventory_status" -ne 2 || { echo "failed to inventory Compose project $project" >&2; exit 1; }; fi
if image_exists; then echo "refusing pre-existing image $image_ref" >&2; exit 1; else inventory_status=$?; test "$inventory_status" -ne 2 || { echo "failed to inventory image tags" >&2; exit 1; }; fi
# Covers a partial compose-up as well as a successful start.
owned=1
exec >>"$log" 2>&1
echo '1099 release artifact acceptance (sanitized)'
echo "source=$(git -C "$root" rev-parse HEAD)"
echo "project=$project image=$image_ref port=$port"
cd "$root"
mkdir -p "$tmp/bin"
for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do
  os=${target%/*}; arch=${target#*/}
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags="-s -w -X github.com/ric03uec/clawrium/backend/system/version.Release=$version" -o "$tmp/bin/clawctl-${os}-${arch}" ./backend/client/cmd/clawctl
done
(cd "$tmp/bin" && sha256sum clawctl-* > checksums.txt)
test "$("$tmp/bin/clawctl-linux-amd64" version)" = "$version"
(cd "$tmp/bin" && sha256sum -c checksums.txt >/dev/null)
docker build --label "org.clawrium.release-verifier=$lease_token" --build-arg "CLAWRIUM_VERSION=$version" -t "$image_ref" .
image_is_ours || { echo 'built image lacks verifier ownership label' >&2; exit 1; }
cp "$root/build/docker-compose.install.yml" "$tmp/compose.yaml"
cat >"$tmp/.env" <<EOF
CLAWRIUM_IMAGE=$image
CLAWRIUM_VERSION=$version
CLAWRIUM_PORT=$port
CLAWRIUM_DB_PASSWORD=releaseverificationonlypassword
CLAWRIUM_ADMIN_PASSWORD=release-verification-admin-password
EOF
docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" up -d --wait
base="http://127.0.0.1:$port"
actual=$(curl -fsS "$base/healthz" | jq -r .version)
test "$actual" = "$version"
cookie="$tmp/cookie"
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"release-verification-admin-password"}' "$base/api/auth/sign-in" >/dev/null
curl -fsS -b "$cookie" "$base/settings" | grep -Fq "$version"
setup_before="$tmp/release-host-setup.before.sha256"
setup_after="$tmp/release-host-setup.after.sha256"
identities_before="$tmp/release-host-identities.before.sha256"
identities_after="$tmp/release-host-identities.after.sha256"
request_setup() {
  printf '%s' '{"name":"release-verifier-host","address":"release-verifier-host:2222","user":"clawrium","labels":{"fixture":"release-artifact"}}' |
    curl -fsS -b "$cookie" -H 'Content-Type: application/json' --data @- "$base/api/hosts/setup"
}
request_setup | jq -er '.setup | strings' | sha256sum >"$setup_before"
docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" exec -T server sh -ceu '
  cd /var/lib/clawrium/hosts
  set -- *
  test "$#" -ge 2
  for path in "$@"; do test -f "$path"; done
  sha256sum -- "$@" | LC_ALL=C sort
' >"$identities_before"
docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" rm -s -f server
docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" up -d --wait server
actual=$(curl -fsS "$base/healthz" | jq -r .version)
test "$actual" = "$version"
docker compose -p "$project" -f "$tmp/compose.yaml" --env-file "$tmp/.env" exec -T server sh -ceu '
  cd /var/lib/clawrium/hosts
  set -- *
  test "$#" -ge 2
  for path in "$@"; do test -f "$path"; done
  sha256sum -- "$@" | LC_ALL=C sort
' >"$identities_after"
cmp -s "$identities_before" "$identities_after"
request_setup | jq -er '.setup | strings' | sha256sum >"$setup_after"
cmp -s "$setup_before" "$setup_after"
echo "PASS: image, four CGO-disabled client artifacts, checksums, health, authenticated GUI footer, and persisted controller host identities report $version"
