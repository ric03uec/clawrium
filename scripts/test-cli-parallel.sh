#!/usr/bin/env bash
# Each live branch creates its own random Compose project, database, ports,
# state, and output directory.  They reuse one immutable server/admin image,
# while compile-time client coverage runs beside its construction.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-cli-parallel.XXXXXX")
runtime_context="$tmp/runtime"
image="clawrium-cli-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
ssh_image="clawrium-cli-ssh-fixture-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
cleanup() {
  if test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$image" 2>/dev/null || true)" = cli-verifier; then
    docker image rm -f "$image" >/dev/null 2>&1 || true
  fi
  if test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$ssh_image" 2>/dev/null || true)" = cli-fixture; then
    docker image rm -f "$ssh_image" >/dev/null 2>&1 || true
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

# The default Docker pool can be fully assigned on a developer machine even
# when this verifier owns none of those networks.  Give each concurrent group
# two distinct private subnets instead of inspecting or altering that runtime.
write_group_override() {
  local name=$1 second_octet=$2 edge_third=$3 database_third=$4 service file
  file="$tmp/$name.compose.yml"
  {
    printf 'services:\n'
    for service in ssh-target ssh-target-2 ssh-unsupported ssh-failing ssh-identity; do
      printf '  %s:\n    image: %s\n    pull_policy: never\n' "$service" "$ssh_image"
    done
    printf 'networks:\n'
    printf '  edge:\n    ipam:\n      config:\n        - subnet: 10.%s.%s.0/24\n' "$second_octet" "$edge_third"
    printf '  database:\n    ipam:\n      config:\n        - subnet: 10.%s.%s.0/24\n' "$second_octet" "$database_third"
  } >"$file"
  printf '%s\n' "$file"
}

run_fixture() {
  local mode=$1 override=$2
  env "CLAWRIUM_VERIFIER_IMAGE=$image" "CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE=$override" "$root/scripts/run-test-tier.sh" cli "$root/scripts/verify-host-operations.sh" "$mode"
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
if test "$status" -eq 0 && docker build -q --label com.clawrium.owner=cli-verifier -t "$image" "$runtime_context" >/dev/null && docker build -q --label com.clawrium.owner=cli-fixture -t "$ssh_image" "${CLAWRIUM_TEST_SSH_FIXTURE_CONTEXT:-$root/tests/ssh-target}" >/dev/null; then
  network_octet=$(( ($(od -An -N2 -tu2 /dev/urandom) % 128) + 64 ))
  operations_override=$(write_group_override operations "$network_octet" 10 11)
  update_override=$(write_group_override update "$network_octet" 20 21)
  enrollment_override=$(write_group_override enrollment "$network_octet" 30 31)
  run_fixture cli-operations "$operations_override" & operations=$!
  run_fixture cli-update "$update_override" & update=$!
  if ! wait_stage 'CLI operations fixture' "$operations"; then status=1; fi
  if ! wait_stage 'CLI update fixture' "$update"; then status=1; fi
  # Two complete Compose groups overlap on the critical path.  Releasing
  # those owned network pairs before enrollment prevents a third group from
  # consuming Docker's finite default subnet pool on dense hosted workers.
  run_fixture cli-enrollment "$enrollment_override" & enrollment=$!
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
