#!/usr/bin/env bash
# Each live branch creates its own random Compose project, database, ports,
# state, and output directory.  They reuse one immutable server/admin image,
# while compile-time client coverage runs beside its construction.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-cli-parallel.XXXXXX")
runtime_context="$tmp/runtime"
image="clawrium-cli-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
cleanup() {
  if test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$image" 2>/dev/null || true)" = cli-verifier; then
    docker image rm -f "$image" >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

wait_stage() {
  local stage=$1 pid=$2 status
  if wait "$pid"; then
    printf 'PASS: %s\n' "$stage"
    return 0
  else
    status=$?
  fi
  printf 'FAIL: %s (exit %s)\n' "$stage" "$status" >&2
  return "$status"
}

mkdir -p "$runtime_context"
cp "$root/Dockerfile.verifier" "$runtime_context/Dockerfile"
schema=$(sed -n 's/^var schemaVersion = "\([0-9]*\)".*/\1/p' "$root/backend/kernel/cmd/clawrium-server/main.go")
test -n "$schema"
GOOS=linux CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.schemaVersion=$schema" -o "$runtime_context/clawrium-server" ./backend/kernel/cmd/clawrium-server & verifier_server=$!
GOOS=linux CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$runtime_context/clawrium-admin" ./backend/kernel/cmd/clawrium-admin & verifier_admin=$!

"$root/scripts/run-test-tier.sh" cli go vet ./backend/client/... & vet=$!
"$root/scripts/run-test-tier.sh" cli go test ./backend/client/... & test=$!
"$root/scripts/run-test-tier.sh" cli go build ./backend/kernel/cmd/clawrium-server & kernel_build=$!
"$root/scripts/run-test-tier.sh" cli env CGO_ENABLED=0 go build ./backend/client/cmd/clawctl & client_build=$!

status=0
if ! wait_stage 'immutable verifier server build' "$verifier_server"; then status=1; fi
if ! wait_stage 'immutable verifier admin build' "$verifier_admin"; then status=1; fi
if test "$status" -eq 0 && docker build -q --label com.clawrium.owner=cli-verifier -t "$image" "$runtime_context" >/dev/null; then
  CLAWRIUM_VERIFIER_IMAGE="$image" "$root/scripts/run-test-tier.sh" cli "$root/scripts/verify-host-operations.sh" cli-operations & operations=$!
  CLAWRIUM_VERIFIER_IMAGE="$image" "$root/scripts/run-test-tier.sh" cli "$root/scripts/verify-host-operations.sh" cli-update & update=$!
  if ! wait_stage 'CLI operations fixture' "$operations"; then status=1; fi
  if ! wait_stage 'CLI update fixture' "$update"; then status=1; fi
  # Two complete Compose groups overlap on the critical path.  Releasing
  # those owned network pairs before enrollment prevents a third group from
  # consuming Docker's finite default subnet pool on dense hosted workers.
  CLAWRIUM_VERIFIER_IMAGE="$image" "$root/scripts/run-test-tier.sh" cli "$root/scripts/verify-host-operations.sh" cli-enrollment & enrollment=$!
  if ! wait_stage 'CLI enrollment fixture' "$enrollment"; then status=1; fi
else
  printf 'FAIL: immutable verifier image\n' >&2
  status=1
fi
if ! wait_stage 'client vet' "$vet"; then status=1; fi
if ! wait_stage 'client tests' "$test"; then status=1; fi
if ! wait_stage 'kernel server build' "$kernel_build"; then status=1; fi
if ! wait_stage 'static client build' "$client_build"; then status=1; fi
exit "$status"
