#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-ui-parallel.XXXXXX")
deps_status="$tmp/frontend-deps.status"
verifier_image_file="$tmp/verifier-image"
cleanup() { if test -f "$verifier_image_file"; then image=$(<"$verifier_image_file"); test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$image" 2>/dev/null || true)" = ui-verifier && docker image rm -f "$image" >/dev/null 2>&1 || true; fi; rm -rf "$tmp"; }
trap cleanup EXIT

# The owned Compose build can run while frontend dependencies are restored.
# The fixture waits for this marker only at its eventual Playwright boundary,
# so npm's dependency work is no longer a serial prelude to image readiness.
fixture_env=("CLAWRIUM_HOSTOPS_BROWSER_READY_FILE=$deps_status")
browser_executable=${PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:-}
if test -z "$browser_executable" && test -x /usr/bin/google-chrome; then
  browser_executable=/usr/bin/google-chrome
fi
if test -n "$browser_executable"; then
  fixture_env+=("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=$browser_executable")
fi
build_verifier() {
  local image="clawrium-ui-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')" context="$tmp/runtime"
  mkdir -p "$context"
  cp "$root/Dockerfile.verifier" "$context/Dockerfile"
  schema=$(sed -n 's/^var schemaVersion = "\([0-9]*\)".*/\1/p' "$root/backend/kernel/cmd/clawrium-server/main.go")
  CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.schemaVersion=$schema" -o "$context/clawrium-server" ./backend/kernel/cmd/clawrium-server
  CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$context/clawrium-admin" ./backend/kernel/cmd/clawrium-admin
  docker build -q -t "$image" "$context" >/dev/null
  printf '%s\n' "$image" >"$verifier_image_file"
  printf '%s\n' "$image"
}
publish_deps_status() {
  local value=$1 staged="$deps_status.$$.new"
  printf '%s\n' "$value" >"$staged"
  mv "$staged" "$deps_status"
}
prepare_frontend() {
  local status
  "$root/scripts/run-test-tier.sh" ui make frontend-deps || {
    status=$?
    return "$status"
  }
  if test -z "$browser_executable"; then
    "$root/scripts/run-test-tier.sh" ui npx playwright install --with-deps chromium || {
      status=$?
      return "$status"
    }
  fi
}
(
  if prepare_frontend; then
    publish_deps_status ready
  else
    status=$?
    publish_deps_status failed
    exit "$status"
  fi
  "$root/scripts/run-test-tier.sh" ui npm run lint
  "$root/scripts/run-test-tier.sh" ui npm run test
  "$root/scripts/run-test-tier.sh" ui npm run build
  rm -rf "$root/backend/kernel/apps/gui/web"/*
  cp -a "$root/out"/. "$root/backend/kernel/apps/gui/web"/
  image=$(build_verifier)
  fixture_env+=("CLAWRIUM_VERIFIER_IMAGE=$image")
  env "${fixture_env[@]}" "$root/scripts/run-test-tier.sh" ui "$root/scripts/verify-host-operations.sh" browser & fixture=$!
  # These need the generated export, but not the long-lived host fixture.
  # Keep them on the frontend branch so their results overlap its tail.
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-docker-context.sh
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-verify-gui-integration.sh
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-browser-export.sh
  wait "$fixture"
) & frontend=$!
if wait "$frontend"; then frontend_status=0; else frontend_status=$?; fi
test "$frontend_status" -eq 0
