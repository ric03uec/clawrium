#!/usr/bin/env bash
# Shared immutable fixture-image preparation for the parallel HTTP and CLI tiers.

hostops_build_fixture_images() {
  local root=$1 tmp=$2 image=$3 ssh_image=$4 runtime_context schema server admin runtime ssh_build runtime_build postgres_pull verifier_owner ssh_owner runtime_owner server_status admin_status runtime_status ssh_status postgres_status
  verifier_owner=${HOSTOPS_VERIFIER_OWNER:-hostops-verifier}
  ssh_owner=${HOSTOPS_SSH_OWNER:-hostops-fixture}
  runtime_owner=${HOSTOPS_RUNTIME_OWNER:-hostops-runtime}
  runtime_context="$tmp/runtime"
  runtime="$image-runtime"
  HOSTOPS_RUNTIME_IMAGE=$runtime
  mkdir -p "$runtime_context"
  cp "$root/Dockerfile.verifier" "$runtime_context/Dockerfile"
  schema=$(sed -n 's/^var schemaVersion = "\([0-9]*\)".*/\1/p' "$root/backend/kernel/cmd/clawrium-server/main.go")
  test -n "$schema"
  # Cold image layers, the SSH fixture, Postgres, and both Go binaries have no
  # dependencies on one another. Start them together, then reap every child
  # before deciding whether the immutable verifier can be assembled.
  docker build --target runtime-dependencies -q --label "com.clawrium.owner=$runtime_owner" -t "$runtime" "$runtime_context" >/dev/null & runtime_build=$!
  docker build -q --label "com.clawrium.owner=$ssh_owner" -t "$ssh_image" "${CLAWRIUM_TEST_SSH_FIXTURE_CONTEXT:-$root/tests/ssh-target}" >/dev/null & ssh_build=$!
  docker pull pgvector/pgvector:pg17 >/dev/null & postgres_pull=$!
  GOOS=linux CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.schemaVersion=$schema" -o "$runtime_context/clawrium-server" ./backend/kernel/cmd/clawrium-server & server=$!
  GOOS=linux CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$runtime_context/clawrium-admin" ./backend/kernel/cmd/clawrium-admin & admin=$!
  if wait "$server"; then server_status=0; else server_status=$?; fi
  if wait "$admin"; then admin_status=0; else admin_status=$?; fi
  if wait "$runtime_build"; then runtime_status=0; else runtime_status=$?; fi
  if wait "$ssh_build"; then ssh_status=0; else ssh_status=$?; fi
  if wait "$postgres_pull"; then postgres_status=0; else postgres_status=$?; fi
  test "$server_status" -eq 0 && test "$admin_status" -eq 0 && test "$runtime_status" -eq 0 && test "$ssh_status" -eq 0 && test "$postgres_status" -eq 0 || return 1
  docker build -q --label "com.clawrium.owner=$verifier_owner" -t "$image" "$runtime_context" >/dev/null
}

hostops_remove_fixture_image() {
  local image=$1 owner=$2
  if test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$image" 2>/dev/null || true)" = "$owner"; then
    docker image rm -f "$image" >/dev/null 2>&1 || true
  fi
}

hostops_write_image_override() {
  local tmp=$1 ssh_image=$2 name=$3 prefix=${4:-} edge_third=${5:-} database_third=${6:-} file service
  file="$tmp/$name.compose.yml"
  {
    printf 'services:\n'
    for service in ssh-target ssh-target-2 ssh-unsupported ssh-failing ssh-identity model-service test-host; do
      printf '  %s:\n    image: %s\n    pull_policy: never\n' "$service" "$ssh_image"
    done
    if test -n "$prefix"; then
      printf 'networks:\n'
      printf '  edge:\n    ipam:\n      config:\n        - subnet: %s.%s.0/24\n' "$prefix" "$edge_third"
      printf '  database:\n    ipam:\n      config:\n        - subnet: %s.%s.0/24\n' "$prefix" "$database_third"
    fi
  } >"$file"
  printf '%s\n' "$file"
}

hostops_validate_network_prefix() {
  local prefix=$1 inventory=$2 variable=$3; shift 3
  ip -o route show table all 2>/dev/null | awk '$1 != "default" { print $1 }' >"$inventory"
  docker network ls -q | xargs -r docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{"\n"}}{{end}}' >>"$inventory"
  python3 - "$prefix" "$inventory" "$variable" "$@" <<'PY'
import ipaddress
import sys

prefix, inventory, variable, *thirds = sys.argv[1:]
parts = prefix.split(".")
try:
    first, second = (int(part) for part in parts)
except ValueError:
    first = second = -1
if len(parts) != 2 or not all(0 <= part <= 255 for part in (first, second)) or not (
    first == 10 or (first == 172 and 16 <= second <= 31) or (first == 192 and second == 168)
):
    raise SystemExit(f"{variable} must be a private two-octet prefix such as 10.250 or 172.30")
candidates = [ipaddress.ip_network(f"{prefix}.{third}.0/24") for third in thirds]
for raw in open(inventory, encoding="utf-8"):
    try:
        existing = ipaddress.ip_network(raw.strip(), strict=False)
    except ValueError:
        continue
    for candidate in candidates:
        if candidate.overlaps(existing):
            raise SystemExit(f"{variable} overlaps existing route or Docker network: {candidate} and {existing}")
PY
}
