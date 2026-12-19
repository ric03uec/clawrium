#!/usr/bin/env bash
# Prove stale generated trees cannot cross the Docker build-context boundary.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
marker=".clawrium-1098-stale-context-marker"
context=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1098-context.XXXXXX")
image="clawrium1098-context-proof-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
created_image=0
cleanup() {
  local status=$?
  if test "$created_image" = 1; then docker image rm -f "$image" >/dev/null || status=1; fi
  rm -rf "$context" || status=1
  exit "$status"
}
trap cleanup EXIT

# This deliberately contains no checkout files except the real ignore rules,
# two required build inputs, and stale markers in the generated output paths.
mkdir -p "$context/out" "$context/backend/kernel/apps/gui/web" "$context/src/app/sign-in"
test ! -e "$context/out/$marker" && test ! -e "$context/backend/kernel/apps/gui/web/$marker" || { echo 'fixture marker already exists' >&2; exit 1; }
touch "$context/out/$marker" "$context/backend/kernel/apps/gui/web/$marker" "$context/package.json" "$context/src/app/sign-in/page.tsx"
cp "$root/.dockerignore" "$context/.dockerignore"
cat >"$context/Dockerfile.context-proof" <<EOF
FROM busybox:1.36
WORKDIR /src
COPY . .
RUN test ! -e out/$marker && test ! -e backend/kernel/apps/gui/web/$marker && test -f package.json && test -f src/app/sign-in/page.tsx
EOF
docker build --no-cache -t "$image" -f "$context/Dockerfile.context-proof" "$context" >/dev/null
created_image=1
echo 'Docker context proof: stale generated markers excluded; frontend source remains available for its in-image build'
