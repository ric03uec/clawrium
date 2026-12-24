#!/usr/bin/env bash
# Each live branch creates its own random Compose project, database, ports,
# state, and output directory.  They reuse one immutable server/admin image,
# while compile-time client coverage runs beside its construction.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/hostops-fixture-images.sh
source "$root/scripts/hostops-fixture-images.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-cli-parallel.XXXXXX")
image="clawrium-cli-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
ssh_image="clawrium-cli-ssh-fixture-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
cleanup() {
  hostops_remove_fixture_image "$image" cli-verifier
  hostops_remove_fixture_image "$ssh_image" cli-fixture
  hostops_remove_fixture_image "${HOSTOPS_RUNTIME_IMAGE:-}" cli-runtime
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

# Docker-managed networking is the default.  A developer whose Docker pool is
# already exhausted may opt in to one explicit private /16 prefix; that prefix
# is rejected before Compose starts if it overlaps a host route or Docker IPAM.
network_prefix=${CLAWRIUM_CLI_NETWORK_PREFIX:-}
validate_network_prefix() {
  local prefix=$1 inventory="$tmp/network-inventory"
  ip -o route show table all 2>/dev/null | awk '$1 != "default" { print $1 }' >"$inventory"
  docker network ls -q | xargs -r docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{"\n"}}{{end}}' >>"$inventory"
  python3 - "$prefix" "$inventory" <<'PY'
import ipaddress
import sys

prefix, inventory = sys.argv[1:]
parts = prefix.split(".")
try:
    first, second = (int(part) for part in parts)
except ValueError:
    first = second = -1
if len(parts) != 2 or not all(0 <= part <= 255 for part in (first, second)) or not (
    first == 10 or (first == 172 and 16 <= second <= 31) or (first == 192 and second == 168)
):
    raise SystemExit("CLAWRIUM_CLI_NETWORK_PREFIX must be a private two-octet prefix such as 10.250 or 172.30")
candidates = [ipaddress.ip_network(f"{prefix}.{third}.0/24") for third in (10, 11, 20, 21, 30, 31, 40, 41, 50, 51)]
for raw in open(inventory, encoding="utf-8"):
    try:
        existing = ipaddress.ip_network(raw.strip(), strict=False)
    except ValueError:
        continue
    for candidate in candidates:
        if candidate.overlaps(existing):
            raise SystemExit(f"CLAWRIUM_CLI_NETWORK_PREFIX overlaps existing route or Docker network: {candidate} and {existing}")
PY
}

write_group_override() {
  local name=$1 edge_third=$2 database_third=$3 service file
  file="$tmp/$name.compose.yml"
  {
    printf 'services:\n'
    for service in ssh-target ssh-target-2 ssh-unsupported ssh-failing ssh-identity model-service test-host; do
      printf '  %s:\n    image: %s\n    pull_policy: never\n' "$service" "$ssh_image"
    done
    if test -n "$network_prefix"; then
      printf 'networks:\n'
      printf '  edge:\n    ipam:\n      config:\n        - subnet: %s.%s.0/24\n' "$network_prefix" "$edge_third"
      printf '  database:\n    ipam:\n      config:\n        - subnet: %s.%s.0/24\n' "$network_prefix" "$database_third"
    fi
  } >"$file"
  printf '%s\n' "$file"
}

run_fixture() {
  local mode=$1 override=$2
  env "CLAWRIUM_VERIFIER_IMAGE=$image" "CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE=$override" "$root/scripts/run-test-tier.sh" cli "$root/scripts/verify-host-operations.sh" "$mode"
}

"$root/scripts/run-test-tier.sh" cli go vet ./backend/client/... & vet=$!
"$root/scripts/run-test-tier.sh" cli go test -exec 'env HTTPS_PROXY=http://127.0.0.1:9' ./backend/client/... & test=$!
"$root/scripts/run-test-tier.sh" cli go build ./backend/kernel/cmd/clawrium-server & kernel_build=$!
"$root/scripts/run-test-tier.sh" cli env CGO_ENABLED=0 go build ./backend/client/cmd/clawctl & client_build=$!

status=0
if HOSTOPS_VERIFIER_OWNER=cli-verifier HOSTOPS_SSH_OWNER=cli-fixture HOSTOPS_RUNTIME_OWNER=cli-runtime hostops_build_fixture_images "$root" "$tmp" "$image" "$ssh_image"; then
  if test -n "$network_prefix"; then validate_network_prefix "$network_prefix"; fi
  operations_override=$(write_group_override operations 10 11)
  update_override=$(write_group_override update 20 21)
  enrollment_override=$(write_group_override enrollment 30 31)
  delete_override=$(write_group_override delete 40 41)
  agent_hosts_override=$(write_group_override agent-hosts 50 51)
  run_fixture cli-operations "$operations_override" & operations=$!
  run_fixture cli-update "$update_override" & update=$!
  run_fixture cli-enrollment "$enrollment_override" & enrollment=$!
  run_fixture cli-delete "$delete_override" & delete=$!
  run_fixture cli-agent-hosts "$agent_hosts_override" & agent_hosts=$!
  if ! wait_stage 'CLI operations fixture' "$operations"; then status=1; fi
  if ! wait_stage 'CLI update fixture' "$update"; then status=1; fi
  if ! wait_stage 'CLI enrollment fixture' "$enrollment"; then status=1; fi
  if ! wait_stage 'CLI delete fixture' "$delete"; then status=1; fi
  if ! wait_stage 'CLI agents on hosts fixture' "$agent_hosts"; then status=1; fi
else
  printf 'FAIL: immutable verifier image\n' >&2
  status=1
fi
if ! wait_stage 'client vet' "$vet"; then status=1; fi
if ! wait_stage 'client tests' "$test"; then status=1; fi
if ! wait_stage 'kernel server build' "$kernel_build"; then status=1; fi
if ! wait_stage 'static client build' "$client_build"; then status=1; fi
exit "$status"
